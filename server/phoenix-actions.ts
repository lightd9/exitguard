import { PublicKey } from '@solana/web3.js';
import {
  Direction, OrderFlags, SelfTradeBehavior, Side, StopLossOrderKind, baseLots, quoteLots, ticks,
  buildCancelConditionalOrderIx, buildCancelOrdersByIdIxResolved, buildCancelStopLossIxResolved,
  buildPlaceMarketOrderIxResolved, buildPlacePositionConditionalOrderIx, getPhoenixConditionalOrdersAddress,
  getPhoenixGlobalConfigurationAddress, getPhoenixLogAuthorityAddress, getPhoenixSplineCollectionAddress,
  getPhoenixStopLossAddress, getPhoenixTraderSubaccountAddress,
} from '@ellipsis-labs/rise';
import type { ResolvedPlaceOrderContext } from '@ellipsis-labs/rise';

export const LOCAL_PHOENIX_PROGRAM = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const U64_MAX = (1n << 64n) - 1n;
const BPS = 10_000n;

interface NativeOrderScope {
  id: string; owner: string; traderAccount: string; subaccountIndex: number; market: string;
  active: boolean; verified: boolean;
}
/** Each conditional direction is a distinct selectable order. Cancellation flags
 * come from verified VM account decoding, never from the browser's request. */
export type PhoenixNativeOrder = NativeOrderScope & (
  | { kind: 'conditional'; account: string; index: number; disableFirst: boolean; disableSecond: boolean }
  | { kind: 'stop-loss'; account: string; direction: 'greater' | 'less' }
  | { kind: 'limit'; priceInTicks: bigint; orderSequenceNumber: bigint; nodePointer?: number | null }
);

/** Trusted input produced by the local service from its current VM accounts.
 * The public mainnet indexer and browser-supplied snapshots must not construct
 * this context. These functions build instructions; they neither sign nor relay. */
export interface PhoenixActionContext {
  protocol: 'Phoenix'; network: 'localnet'; programId: string;
  owner: string; traderPdaIndex: number; subaccountIndex: number;
  market: string; assetId: number; snapshotSlot: bigint;
  resolved: ResolvedPlaceOrderContext;
  position?: { id: string; signedBaseLots: bigint; markPriceTicks: bigint };
  orders: readonly PhoenixNativeOrder[];
}
export interface PhoenixActionRequest {
  owner: string; traderAccount: string; subaccountIndex: number; market: string; targetId: string;
}
export interface PhoenixCloseRequest extends PhoenixActionRequest {
  /** Signed lots pin both the reviewed size and direction to the current read. */
  expectedBaseLots: bigint;
  slippageBps?: number;
  /** Omit only for a full close. Positive lots, always bounded by current exposure. */
  reductionBaseLots?: bigint;
}
export interface PhoenixActionReview {
  protocol: 'Phoenix'; network: 'localnet'; programId: string;
  action: 'close' | 'cancel' | 'reduce' | 'protection'; targetId: string; owner: string; traderAccount: string;
  subaccountIndex: number; market: string; snapshotSlot: string;
  exactBaseLots?: string; side?: 'bid' | 'ask'; reduceOnly?: true; priceLimitTicks?: string;
  orderKind?: PhoenixNativeOrder['kind']; conditionalIndex?: number;
  disableFirst?: boolean; disableSecond?: boolean;
}

function fail(message: string): never { throw new Error(`Phoenix local action: ${message}`); }
function uint(value: bigint, label: string, positive = false) {
  if (typeof value !== 'bigint' || value < (positive ? 1n : 0n) || value > U64_MAX) fail(`${label} must be ${positive ? 'a positive' : 'an unsigned'} u64 integer.`);
}
function index(value: number, label: string, max = 255) {
  if (!Number.isInteger(value) || value < 0 || value > max) fail(`${label} is invalid.`);
}
function key(value: string, label: string) {
  try { if (new PublicKey(value).toBase58() !== value) fail(`${label} is invalid.`); }
  catch { fail(`${label} is invalid.`); }
}

async function validateScope(context: PhoenixActionContext, request: PhoenixActionRequest) {
  if (context.protocol !== 'Phoenix' || context.network !== 'localnet' || context.programId !== LOCAL_PHOENIX_PROGRAM || context.resolved.exchange.phoenixProgramAddress !== context.programId) fail('only the configured local Phoenix program is supported.');
  key(context.owner, 'owner'); key(request.owner, 'requested owner');
  key(context.resolved.trader.traderAccount, 'trader account'); key(context.resolved.market.marketAddress, 'market account');
  if (request.owner !== context.owner || context.resolved.trader.authority !== context.owner) fail('owner does not match the verified trader authority.');
  if (context.resolved.trader.positionAuthority && context.resolved.trader.positionAuthority !== context.owner) fail('delegated position authorities are not supported in this local workflow.');
  if (context.resolved.trader.funder && context.resolved.trader.funder !== context.owner) fail('a different funder is not supported in this local workflow.');
  if (request.traderAccount !== context.resolved.trader.traderAccount || request.subaccountIndex !== context.subaccountIndex) fail('trader subaccount does not match the reviewed account.');
  if (!context.market || request.market !== context.market || !request.targetId) fail('market or action target does not match the reviewed snapshot.');
  index(context.traderPdaIndex, 'trader portfolio index'); index(context.subaccountIndex, 'subaccount index');
  index(context.assetId, 'asset ID', 65_535); uint(context.snapshotSlot, 'snapshot slot');
  const program = context.resolved.exchange.phoenixProgramAddress;
  const [trader, globalConfig, logAuthority, spline] = await Promise.all([
    getPhoenixTraderSubaccountAddress({ authority: context.resolved.trader.authority, traderPdaIndex: context.traderPdaIndex, subaccountIndex: context.subaccountIndex, phoenixProgramAddress: program }),
    getPhoenixGlobalConfigurationAddress(program), getPhoenixLogAuthorityAddress(program),
    getPhoenixSplineCollectionAddress(context.resolved.market.marketAddress, program),
  ]);
  if (trader !== context.resolved.trader.traderAccount) fail('trader PDA does not match the wallet and subaccount indices.');
  if (globalConfig !== context.resolved.exchange.globalConfigurationAddress || logAuthority !== context.resolved.exchange.logAuthorityAddress || spline !== context.resolved.market.splineCollection) fail('Phoenix account identities do not match the configured program and market.');
}
function review(context: PhoenixActionContext, request: PhoenixActionRequest, action: PhoenixActionReview['action']): PhoenixActionReview {
  return { protocol: 'Phoenix', network: 'localnet', programId: context.programId, action, targetId: request.targetId,
    owner: context.owner, traderAccount: context.resolved.trader.traderAccount, subaccountIndex: context.subaccountIndex,
    market: context.market, snapshotSlot: context.snapshotSlot.toString() };
}

/** A full-size opposite-side FOK order with ReduceOnly always set. All sizing
 * uses native integer lots: no USD/float round trip can increase the exposure. */
export async function buildPhoenixCloseAction(context: PhoenixActionContext, request: PhoenixCloseRequest) {
  await validateScope(context, request);
  const position = context.position;
  if (!position || position.id !== request.targetId || typeof position.signedBaseLots !== 'bigint' || position.signedBaseLots === 0n) fail('the reviewed open position is no longer present.');
  if (request.expectedBaseLots !== position.signedBaseLots) fail('position size or direction changed; review the current position again.');
  const positionSize = position.signedBaseLots < 0n ? -position.signedBaseLots : position.signedBaseLots;
  uint(positionSize, 'position size', true);
  const size = request.reductionBaseLots ?? positionSize;
  uint(size, 'reduction size', true);
  if (size > positionSize) fail('reduction exceeds the reviewed position.');
  uint(position.markPriceTicks, 'reference price', true);
  const slippageBps = request.slippageBps ?? 100;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 1_000) fail('slippage must be an integer from 0 to 1000 bps.');
  const side = position.signedBaseLots > 0n ? Side.Ask : Side.Bid;
  const priceLimit = side === Side.Bid
    ? (position.markPriceTicks * (BPS + BigInt(slippageBps)) + BPS - 1n) / BPS
    : position.markPriceTicks * (BPS - BigInt(slippageBps)) / BPS;
  uint(priceLimit, 'execution price limit', true);
  const instruction = buildPlaceMarketOrderIxResolved({ ...context.resolved, orderPacket: {
    side, priceInTicks: ticks(priceLimit), numBaseLots: baseLots(size), numQuoteLots: null,
    minBaseLotsToFill: baseLots(size), minQuoteLotsToFill: quoteLots(1n), selfTradeBehavior: SelfTradeBehavior.Abort,
    matchLimit: null, clientOrderId: 0n, lastValidSlot: null, orderFlags: OrderFlags.ReduceOnly, cancelExisting: false,
  } });
  return { instruction, review: { ...review(context, request, size === positionSize ? 'close' : 'reduce'), exactBaseLots: size.toString(), side: side === Side.Bid ? 'bid' as const : 'ask' as const, reduceOnly: true as const, priceLimitTicks: priceLimit.toString() } };
}

/** Integer percentage sizing floors toward zero. Dust smaller than one lot is
 * rejected, never promoted to a full close or rounded up past approval. */
export function phoenixReductionLots(signedPositionLots: bigint, request: { percentageBps?: number; baseLots?: string }): bigint {
  const absolute = signedPositionLots < 0n ? -signedPositionLots : signedPositionLots;
  uint(absolute, 'position size', true);
  if ((request.percentageBps === undefined) === (request.baseLots === undefined)) fail('choose either percentage or exact native lots.');
  let result: bigint;
  if (request.percentageBps !== undefined) {
    if (!Number.isInteger(request.percentageBps) || request.percentageBps < 1 || request.percentageBps > 9_999) fail('partial percentage must be 1 to 9999 basis points.');
    result = absolute * BigInt(request.percentageBps) / BPS;
  } else {
    if (!/^[1-9]\d*$/.test(request.baseLots ?? '')) fail('exact reduction must be positive integer native lots.');
    result = BigInt(request.baseLots!);
  }
  uint(result, 'reduction size', true);
  if (result >= absolute) fail('partial reduction must leave at least one native lot; use full close instead.');
  return result;
}

export interface PhoenixProtectionRequest extends PhoenixActionRequest {
  expectedBaseLots: bigint;
  kind: 'stop-loss' | 'take-profit';
  triggerPriceTicks: bigint;
  executionPriceTicks: bigint;
  sizing: 'full-position' | 'fixed';
  sizeBaseLots?: bigint;
  executionStyle?: 'ioc' | 'limit';
}

/** Native position conditional, which binds the current position sequence and
 * closing side in the program. It cannot become an opening order after a flip.
 * Fixed sizing is native sizeBaseLots; full sizing is native sizePercent=100.
 * This is deliberately separate from attached entry-order conditionals. */
export async function buildPhoenixProtectionAction(context: PhoenixActionContext, request: PhoenixProtectionRequest) {
  await validateScope(context, request);
  const position = context.position;
  if (!position || position.id !== request.targetId || position.signedBaseLots === 0n) fail('the reviewed open position is no longer present.');
  if (position.signedBaseLots !== request.expectedBaseLots) fail('position size or direction changed; review the current position again.');
  if (!['stop-loss', 'take-profit'].includes(request.kind) || !['full-position', 'fixed'].includes(request.sizing)) fail('unsupported protection kind or sizing.');
  const absolute = position.signedBaseLots < 0n ? -position.signedBaseLots : position.signedBaseLots;
  if (request.sizing === 'fixed') {
    if (request.sizeBaseLots === undefined) fail('fixed protection requires exact native lots.');
    uint(request.sizeBaseLots!, 'protection size', true);
    if (request.sizeBaseLots! > absolute) fail('fixed protection exceeds current position size.');
  } else if (request.sizeBaseLots !== undefined) fail('full-position protection cannot also specify a fixed quantity.');
  uint(request.triggerPriceTicks, 'trigger price', true); uint(request.executionPriceTicks, 'execution price', true);
  const executionStyle = request.executionStyle ?? 'ioc';
  if (!['ioc', 'limit'].includes(executionStyle)) fail('unsupported execution style.');
  const long = position.signedBaseLots > 0n;
  const greater = (request.kind === 'take-profit') === long;
  if (greater ? request.triggerPriceTicks <= position.markPriceTicks : request.triggerPriceTicks >= position.markPriceTicks) fail('trigger is already crossed; review a price on the correct side of the current mark.');
  const tradeSide = long ? Side.Ask : Side.Bid;
  if (executionStyle === 'ioc' && (long ? request.executionPriceTicks > request.triggerPriceTicks : request.executionPriceTicks < request.triggerPriceTicks)) fail('IOC execution limit must permit the closing direction from its trigger.');
  const resolved = context.resolved;
  const conditional = await getPhoenixConditionalOrdersAddress({ traderAccount: resolved.trader.traderAccount, phoenixProgramAddress: resolved.exchange.phoenixProgramAddress });
  const trigger = { triggerDirection: greater ? Direction.GreaterThan : Direction.LessThan, tradeSide,
    orderKind: executionStyle === 'ioc' ? StopLossOrderKind.IOC : StopLossOrderKind.Limit,
    triggerPrice: ticks(request.triggerPriceTicks), executionPrice: ticks(request.executionPriceTicks) };
  const instruction = buildPlacePositionConditionalOrderIx({ programAddress: resolved.exchange.phoenixProgramAddress,
    logAuthorityAddress: resolved.exchange.logAuthorityAddress, globalConfigurationAddress: resolved.exchange.globalConfigurationAddress,
    payer: resolved.trader.authority, traderWallet: resolved.trader.authority, traderAccount: resolved.trader.traderAccount,
    perpAssetMap: resolved.exchange.perpAssetMap, globalTraderIndex: resolved.exchange.globalTraderIndex,
    activeTraderBuffer: resolved.exchange.activeTraderBuffer, orderbook: resolved.market.marketAddress,
    splineCollection: resolved.market.splineCollection, traderConditionalOrders: conditional,
    assetId: context.assetId, greaterTriggerOrder: greater ? trigger : null, lessTriggerOrder: greater ? null : trigger,
    sizeBaseLots: request.sizing === 'fixed' ? baseLots(request.sizeBaseLots!) : null,
    sizePercent: request.sizing === 'full-position' ? 100 : null });
  return { instruction, review: { ...review(context, request, 'protection'), reduceOnly: true as const,
    exactBaseLots: request.sizing === 'fixed' ? request.sizeBaseLots!.toString() : undefined,
    side: long ? 'ask' as const : 'bid' as const, priceLimitTicks: request.executionPriceTicks.toString() } };
}

/** Cancel one verified native order. This never substitutes a cancel-all
 * instruction or infers a conditional/legacy/limit identifier from a UI label. */
export async function buildPhoenixCancelAction(context: PhoenixActionContext, request: PhoenixActionRequest) {
  await validateScope(context, request);
  const matches = context.orders.filter(order => order.id === request.targetId);
  if (matches.length !== 1) fail('the exact order is missing or ambiguous; refresh before canceling.');
  const order = matches[0];
  if (!order.active || !order.verified) fail('order state is not verified active.');
  if (order.owner !== context.owner || order.traderAccount !== request.traderAccount || order.subaccountIndex !== context.subaccountIndex || order.market !== context.market) fail('order belongs to another wallet, subaccount, or market.');
  const resolved = context.resolved;
  if (order.kind === 'conditional') {
    if (!Number.isInteger(order.index) || order.index < 1 || order.index > 191 || typeof order.disableFirst !== 'boolean' || typeof order.disableSecond !== 'boolean' || order.disableFirst === order.disableSecond) fail('conditional order index or single selected direction is invalid.');
    const expected = await getPhoenixConditionalOrdersAddress({ traderAccount: resolved.trader.traderAccount, phoenixProgramAddress: resolved.exchange.phoenixProgramAddress });
    if (order.account !== expected) fail('conditional account does not belong to this trader.');
    const instruction = buildCancelConditionalOrderIx({ programAddress: resolved.exchange.phoenixProgramAddress, logAuthorityAddress: resolved.exchange.logAuthorityAddress,
      globalConfigurationAddress: resolved.exchange.globalConfigurationAddress, traderAccount: resolved.trader.traderAccount,
      traderWallet: resolved.trader.authority, orderbook: resolved.market.marketAddress, traderConditionalOrders: expected,
      conditionalOrderIndex: order.index as Parameters<typeof buildCancelConditionalOrderIx>[0]['conditionalOrderIndex'],
      disableFirst: order.disableFirst, disableSecond: order.disableSecond });
    return { instruction, review: { ...review(context, request, 'cancel'), orderKind: order.kind, conditionalIndex: order.index, disableFirst: order.disableFirst, disableSecond: order.disableSecond } };
  }
  if (order.kind === 'stop-loss') {
    if (!['greater', 'less'].includes(order.direction)) fail('legacy stop-loss direction is invalid.');
    const expected = await getPhoenixStopLossAddress({ traderAccount: resolved.trader.traderAccount, assetId: BigInt(context.assetId), phoenixProgramAddress: resolved.exchange.phoenixProgramAddress });
    if (order.account !== expected) fail('stop-loss account does not belong to this trader and market.');
    const instruction = buildCancelStopLossIxResolved({ exchange: resolved.exchange,
      trader: { authority: resolved.trader.authority, traderAccount: resolved.trader.traderAccount, stopLossAccount: expected },
      executionDirection: order.direction === 'greater' ? Direction.GreaterThan : Direction.LessThan });
    return { instruction, review: { ...review(context, request, 'cancel'), orderKind: order.kind } };
  }
  if (order.kind === 'limit') {
    uint(order.priceInTicks, 'limit order price', true); uint(order.orderSequenceNumber, 'limit order sequence');
    if (order.nodePointer !== undefined && order.nodePointer !== null) index(order.nodePointer, 'limit order node pointer', 0xffff_ffff);
    const instruction = buildCancelOrdersByIdIxResolved({ ...resolved,
      orderIds: [{ nodePointer: order.nodePointer ?? null, orderId: { priceInTicks: ticks(order.priceInTicks), orderSequenceNumber: order.orderSequenceNumber } }] });
    return { instruction, review: { ...review(context, request, 'cancel'), orderKind: order.kind } };
  }
  fail('unsupported native order kind.');
}
