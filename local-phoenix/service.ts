import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { address, getSignatureFromTransaction, getTransactionEncoder, type Transaction } from '@solana/kit';
import { FailedTransactionMetadata } from 'litesvm';
import {
  Direction, Side, StopLossOrderKind, buildCreateConditionalOrdersAccountIx,
  buildMarketOrderPacketFromMarketParams, buildPlaceMarketOrderIxResolved,
  buildPlacePositionConditionalOrderIx, buildRegisterTraderIxResolved,
  buildSyncParentToChildIxResolved, buildTransferCollateralIxResolved,
  decodeConditionalOrderCollection, decodePerpAssetMap, getPhoenixConditionalOrdersAddress,
  getPhoenixTraderSubaccountAddress, priceUsdToTicksWithMarketParams, ticksToUsdWithMarketParams,
} from '@ellipsis-labs/rise';
import type { Authority, TraderAddress, PhoenixProgramAddress, LogAuthorityAddress, GlobalConfigurationAddress } from '@ellipsis-labs/rise';
import {
  buildSdkLocalnetMarketParams, buildSdkLocalnetPlaceOrderContext, createSdkLocalnetContext,
  readSdkLocalnetEffectiveTraderPosition, readSdkLocalnetEffectiveTraderState,
  type SdkLocalnetContext, type SdkLocalnetInstruction,
} from './vendor/litesvm';
import { verifyLocalPhoenixTransition } from '../server/phoenix-local-verification';
import { buildPhoenixCancelAction, buildPhoenixCloseAction, buildPhoenixProtectionAction, phoenixReductionLots, type PhoenixActionContext, type PhoenixNativeOrder } from '../server/phoenix-actions';
import type {
  LocalPhoenixOrder, LocalPhoenixPosition, LocalPhoenixPrepared, LocalPhoenixPrepareRequest,
  LocalPhoenixReceipt, LocalPhoenixSnapshot, LocalPhoenixStatus, LocalPhoenixSubmitted,
} from '../server/phoenix-local-types';

const HOST = process.env.PHOENIX_LOCAL_HOST ?? '127.0.0.1';
const PORT = Number(process.env.PHOENIX_LOCAL_PORT ?? 4320);
const actorName = 'taker0';
const ledgerDirectory = resolve(process.env.PHOENIX_LOCAL_LEDGER ?? './receipts');
mkdirSync(ledgerDirectory, { recursive: true });

type TraderScope = { account: TraderAddress; subaccountIndex: number };
type Pending = { value: LocalPhoenixPrepared; instructions: readonly SdkLocalnetInstruction[]; revision: number; request: LocalPhoenixPrepareRequest };
let context: SdkLocalnetContext;
let scopes: TraderScope[] = [];
let revision = 0;
let ready = false;
let startupError = '';
const pending = new Map<string, Pending>();
const completed = new Map<string, LocalPhoenixSubmitted>();
const executedNeedsReview = new Map<string, { signature: string; messageHash: string; error: string }>();
let mutation: Promise<unknown> = Promise.resolve();
const serialized = <T>(work: () => Promise<T>): Promise<T> => {
  const next = mutation.then(work, work); mutation = next.catch(() => {}); return next;
};
const hash = (bytes: ArrayLike<number>) => createHash('sha256').update(Uint8Array.from(bytes)).digest('hex');
const owner = () => context.getActor(actorName).pubkey;
const positionId = (account: string, symbol: string) => `phoenix-local:${account}:${symbol}`;

function resolved(scope: TraderScope, symbol: string) {
  const base = buildSdkLocalnetPlaceOrderContext(context, { actorName, symbol });
  return { ...base, trader: { ...base.trader, traderAccount: scope.account } };
}
function commonAccounts() {
  return {
    programAddress: context.fixture.programs.phoenixEternal as PhoenixProgramAddress,
    logAuthorityAddress: context.fixture.addresses.logAuthority as LogAuthorityAddress,
    globalConfigurationAddress: context.fixture.addresses.globalConfig as GlobalConfigurationAddress,
  };
}
async function send(instructions: readonly SdkLocalnetInstruction[], label: string) {
  const result = await context.sendInstructions(instructions, { feePayerSeed: context.getActor(actorName).seed, label });
  return result.metadata;
}
function accountData(account: string) {
  const value = context.vm.getAccount(address(account));
  return value && 'data' in value ? value.data : null;
}

async function reset(): Promise<LocalPhoenixSnapshot> {
  ready = false; startupError = ''; pending.clear(); completed.clear(); executedNeedsReview.clear();
  context = await createSdkLocalnetContext();
  const actor = context.getActor(actorName);
  scopes = [{ account: actor.traderAccount as TraderAddress, subaccountIndex: 0 }];
  const base = buildSdkLocalnetPlaceOrderContext(context, { actorName, symbol: 'BTC' });
  for (const subaccountIndex of [1, 2, 3]) {
    const account = await getPhoenixTraderSubaccountAddress({ authority: actor.pubkey as Authority, traderPdaIndex: 0, subaccountIndex, phoenixProgramAddress: base.exchange.phoenixProgramAddress });
    await send([buildRegisterTraderIxResolved({ exchange: base.exchange, trader: { payer: actor.pubkey as Authority, authority: actor.pubkey as Authority, traderAccount: account }, maxPositions: 1n, traderPdaIndex: 0, traderSubaccountIndex: subaccountIndex })], `seed:register:${subaccountIndex}`);
    await send([buildSyncParentToChildIxResolved({ exchange: base.exchange, trader: { authority: actor.pubkey as Authority, parentTraderAccount: actor.traderAccount as TraderAddress, childTraderAccount: account } })], `seed:sync:${subaccountIndex}`);
    await send([buildTransferCollateralIxResolved({ exchange: base.exchange, trader: { authority: actor.pubkey as Authority, srcTraderAccount: actor.traderAccount as TraderAddress, dstTraderAccount: account }, amount: 2_000_000_000n })], `seed:collateral:${subaccountIndex}`);
    scopes.push({ account, subaccountIndex });
  }
  const quantities: Record<string, string> = { BTC: '0.01', ETH: '0.2', SOL: '2' };
  for (const scope of scopes) {
    const symbols = scope.subaccountIndex === 0 ? ['BTC', 'ETH', 'SOL'] : [['BTC'], ['ETH'], ['SOL']][scope.subaccountIndex - 1];
    for (const symbol of symbols) {
      const market = context.getMarket(symbol);
      const mark = market.initialMarkPriceAtoms / 1000;
      const side = symbol === 'ETH' ? Side.Ask : Side.Bid;
      const priceLimitUsd = (mark * (side === Side.Bid ? 1.02 : .98)).toString();
      await send([buildPlaceMarketOrderIxResolved({ ...resolved(scope, symbol), orderPacket: buildMarketOrderPacketFromMarketParams({ side, priceLimitUsd, baseUnits: quantities[symbol], minBaseUnitsToFill: quantities[symbol] }, buildSdkLocalnetMarketParams(context, symbol)) })], `seed:open:${scope.subaccountIndex}:${symbol}`);
    }
    const conditionalAccount = await getPhoenixConditionalOrdersAddress({ traderAccount: scope.account, phoenixProgramAddress: base.exchange.phoenixProgramAddress });
    await send([buildCreateConditionalOrdersAccountIx({ ...commonAccounts(), payer: actor.pubkey as Authority, traderWallet: actor.pubkey as Authority, traderAccount: scope.account, traderConditionalOrders: conditionalAccount, capacity: 8 })], `seed:conditionals:${scope.subaccountIndex}`);
    for (const symbol of symbols) {
      const market = context.getMarket(symbol);
      const mark = market.initialMarkPriceAtoms / 1000;
      const params = buildSdkLocalnetMarketParams(context, symbol);
      const tradeSide = symbol === 'ETH' ? Side.Bid : Side.Ask;
      const greaterPrice = mark * 1.1;
      const lessPrice = mark * .9;
      const order = (direction: Direction, trigger: number) => ({ triggerDirection: direction, tradeSide, orderKind: StopLossOrderKind.IOC, triggerPrice: priceUsdToTicksWithMarketParams(trigger.toString(), params), executionPrice: priceUsdToTicksWithMarketParams((trigger * (tradeSide === Side.Bid ? 1.01 : .99)).toString(), params) });
      await send([buildPlacePositionConditionalOrderIx({ ...commonAccounts(), payer: actor.pubkey as Authority, traderWallet: actor.pubkey as Authority, traderAccount: scope.account, perpAssetMap: base.exchange.perpAssetMap, globalTraderIndex: base.exchange.globalTraderIndex, activeTraderBuffer: base.exchange.activeTraderBuffer, orderbook: market.orderbook as never, splineCollection: market.spline as never, traderConditionalOrders: conditionalAccount, assetId: context.fixture.markets.findIndex(value => value.symbol === symbol), greaterTriggerOrder: order(Direction.GreaterThan, greaterPrice), lessTriggerOrder: order(Direction.LessThan, lessPrice), sizeBaseLots: null, sizePercent: 100 })], `seed:protection:${scope.subaccountIndex}:${symbol}`);
    }
  }
  revision++;
  ready = true;
  return snapshot();
}

async function snapshot(): Promise<LocalPhoenixSnapshot> {
  const positions: LocalPhoenixPosition[] = [];
  const orders: LocalPhoenixOrder[] = [];
  const accounts: LocalPhoenixSnapshot['accounts'] = [];
  const mapData = accountData(context.fixture.addresses.perpAssetMap);
  if (!mapData) throw new Error('The local Phoenix asset map is unavailable.');
  const assetMap = decodePerpAssetMap(mapData);
  const markFor = (symbol: string, assetId: number): number => {
    const entry = assetMap.metadata.entries.find(value => value.value.staticMarketParams.assetId === assetId);
    if (!entry) throw new Error(`Missing local Phoenix price for ${symbol}.`);
    const value = Number(ticksToUsdWithMarketParams(entry.value.oraclePrice.markPrice.price.ticks, buildSdkLocalnetMarketParams(context, symbol)));
    if (!Number.isFinite(value) || value <= 0) throw new Error(`Invalid local Phoenix price for ${symbol}.`);
    return value;
  };
  for (const scope of scopes) {
    const state = readSdkLocalnetEffectiveTraderState(context, scope.account);
    const collateral = Number(state.state.quoteLotCollateral) / 1_000_000;
    const marginMode = scope.subaccountIndex === 0 ? 'cross' as const : 'isolated' as const;
    accounts.push({ id: scope.account, subaccountIndex: scope.subaccountIndex, marginMode, collateralUsd: collateral });
    for (let assetId = 0; assetId < context.fixture.markets.length; assetId++) {
      const market = context.fixture.markets[assetId];
      const position = readSdkLocalnetEffectiveTraderPosition(context, scope.account, assetId)?.position;
      if (!position || position.baseLotPosition === 0n) continue;
      const signedBase = Number(position.baseLotPosition) / 10 ** market.baseLotDecimals;
      const markPrice = markFor(market.symbol, assetId);
      const entryPrice = Math.abs(Number(position.virtualQuoteLotPosition) / 1_000_000 / signedBase);
      positions.push({ id: positionId(scope.account, market.symbol), accountId: scope.account, subaccountIndex: scope.subaccountIndex, marginMode, assetId, market: `${market.symbol}/USD`, symbol: market.symbol, side: signedBase > 0 ? 'long' : 'short', baseLots: position.baseLotPosition.toString(), baseLotDecimals: market.baseLotDecimals, tickSizeUsd: ticksToUsdWithMarketParams(1n as never, buildSdkLocalnetMarketParams(context, market.symbol)).toString(), baseQuantity: Math.abs(signedBase), sizeUsd: Math.abs(signedBase) * markPrice, collateralUsd: marginMode === 'isolated' ? collateral : null, entryPrice, markPrice, pnlUsd: (markPrice - entryPrice) * signedBase, linkedOrderIds: [], protection: 'unprotected' });
    }
    const conditionalAccount = await getPhoenixConditionalOrdersAddress({ traderAccount: scope.account, phoenixProgramAddress: context.fixture.programs.phoenixEternal as PhoenixProgramAddress });
    const data = accountData(conditionalAccount);
    if (!data) continue;
    const collection = decodeConditionalOrderCollection(data);
    if (collection.header.traderKey !== scope.account) throw new Error('Conditional account owner does not match the fixture trader.');
    for (const nativeIndex of collection.activeOrderIndices) {
      const conditional = collection.orders[nativeIndex];
      if (!conditional?.isActive) continue;
      const market = context.fixture.markets[conditional.assetId];
      if (!market) throw new Error('Unknown asset in the conditional account.');
      const current = positions.find(position => position.accountId === scope.account && position.assetId === conditional.assetId);
      const currentState = readSdkLocalnetEffectiveTraderPosition(context, scope.account, conditional.assetId)?.position;
      for (const [direction, trigger] of [['greater', conditional.greaterTriggerOrder], ['less', conditional.lessTriggerOrder]] as const) {
        if (!trigger.isActive) continue;
        const side = trigger.tradeSide === Side.Ask ? 'long' as const : 'short' as const;
        const kind = (side === 'long') === (direction === 'greater') ? 'take-profit' as const : 'stop-loss' as const;
        const linked = current && currentState?.positionSequenceNumber === trigger.positionSequenceNumber ? current : null;
        const id = `phoenix-local:${conditionalAccount}:${nativeIndex}:${conditional.sequenceNumber}:${direction}`;
        const params = buildSdkLocalnetMarketParams(context, market.symbol);
        const positionLots = linked ? (BigInt(linked.baseLots) < 0n ? -BigInt(linked.baseLots) : BigInt(linked.baseLots)) : 0n;
        const fixedRemaining = conditional.maxSize > conditional.filledSize ? conditional.maxSize - conditional.filledSize : 0n;
        const sizedLots = conditional.usePercent ? positionLots * BigInt(conditional.percent) / 100n : fixedRemaining;
        const effectiveLots = linked && sizedLots > positionLots ? positionLots : sizedLots;
        const baseQuantity = Number(effectiveLots) / 10 ** market.baseLotDecimals;
        orders.push({ id, accountId: scope.account, subaccountIndex: scope.subaccountIndex, marginMode, assetId: conditional.assetId, market: `${market.symbol}/USD`, symbol: market.symbol, side, positionId: linked?.id ?? null, kind, triggerPrice: Number(ticksToUsdWithMarketParams(trigger.triggerPrice, params)), executionPrice: Number(ticksToUsdWithMarketParams(trigger.executionPrice, params)), baseQuantity, baseLots: conditional.usePercent ? effectiveLots.toString() : fixedRemaining.toString(), sizing: conditional.usePercent ? conditional.percent === 100 ? 'full-position' : 'percentage' : 'fixed', sizePercent: conditional.usePercent ? conditional.percent : undefined, parentId: `${conditionalAccount}:${nativeIndex}:${conditional.sequenceNumber}`, executionStyle: trigger.orderKind === StopLossOrderKind.IOC ? 'ioc' : 'limit', triggerPriceSource: 'Phoenix composite mark', positionSequenceNumber: trigger.positionSequenceNumber, sizeUsd: baseQuantity * markFor(market.symbol, conditional.assetId), status: 'active', reduceOnly: true, fullPosition: conditional.usePercent && conditional.percent === 100, nativeAccount: conditionalAccount, nativeIndex });
        if (linked) { linked.linkedOrderIds.push(id); if (kind === 'stop-loss') linked.protection = 'protected'; }
      }
    }
  }
  return { owner: owner(), network: 'localnet', runtime: 'litesvm', programId: context.fixture.programs.phoenixEternal, slot: Number(context.vm.getClock().slot), revision, updatedAt: new Date().toISOString(), positions, orders, accounts };
}

function actionContext(scope: TraderScope, symbol: string, before: LocalPhoenixSnapshot): PhoenixActionContext {
  const assetId = context.fixture.markets.findIndex(market => market.symbol === symbol);
  const current = before.positions.find(position => position.accountId === scope.account && position.symbol === symbol);
  const params = buildSdkLocalnetMarketParams(context, symbol);
  const orders: PhoenixNativeOrder[] = before.orders.filter(order => order.accountId === scope.account && order.symbol === symbol).map(order => ({ id: order.id, owner: owner(), traderAccount: scope.account, subaccountIndex: scope.subaccountIndex, market: symbol, active: true, verified: true, kind: 'conditional', account: order.nativeAccount, index: order.nativeIndex, disableFirst: order.id.endsWith(':greater'), disableSecond: order.id.endsWith(':less') }));
  return { protocol: 'Phoenix', network: 'localnet', programId: before.programId, owner: owner(), traderPdaIndex: 0, subaccountIndex: scope.subaccountIndex, market: symbol, assetId, snapshotSlot: context.vm.getClock().slot, resolved: resolved(scope, symbol), position: current ? { id: current.id, signedBaseLots: BigInt(current.baseLots), markPriceTicks: priceUsdToTicksWithMarketParams(current.markPrice.toString(), params) } : undefined, orders };
}

async function prepare(request: LocalPhoenixPrepareRequest): Promise<LocalPhoenixPrepared> {
  if (!['close', 'cancel', 'reduce', 'protection'].includes(request.action)) throw new Error('Choose a supported native management action.');
  if (request.venue && !['phoenix', 'solflare'].includes(request.venue)) throw new Error('Unknown venue.');
  const before = await snapshot();
  const targetIds = request.action === 'cancel' ? request.orderIds : [request.positionId];
  if (!Array.isArray(targetIds) || targetIds.length < 1 || targetIds.length > 2 || targetIds.some(id => typeof id !== 'string') || new Set(targetIds).size !== targetIds.length) throw new Error('Select one position or one/two exact protection orders.');
  const targets = targetIds.map(id => request.action === 'cancel' ? before.orders.find(order => order.id === id) : before.positions.find(position => position.id === id));
  if (targets.some(target => !target)) throw new Error('The reviewed target is no longer present. Refresh and review again.');
  const first = targets[0]!;
  if ((request.action === 'reduce' || request.action === 'protection') && typeof request.expectedBaseLots !== 'string') throw new Error('The reviewed signed native position lots are required.');
  if (targets.some(target => target!.accountId !== first.accountId || target!.symbol !== first.symbol)) throw new Error('Review one trader subaccount and market at a time.');
  if (request.venue === 'solflare' && first.marginMode !== 'isolated') throw new Error('Solflare Perps uses isolated Phoenix accounts.');
  const scope = scopes.find(value => value.account === first.accountId)!;
  const trusted = actionContext(scope, first.symbol, before);
  const instructions: SdkLocalnetInstruction[] = [];
  let reduction: LocalPhoenixPrepared['summary']['reduction'];
  let protection: LocalPhoenixPrepared['summary']['protection'];
  if (request.action !== 'cancel') {
    const position = first as LocalPhoenixPosition;
    if ((request.action === 'reduce' || request.action === 'protection') && request.expectedBaseLots !== position.baseLots) throw new Error('Position size or direction changed; refresh and review again.');
    if (request.expectedBaseLots !== undefined && request.expectedBaseLots !== position.baseLots) throw new Error('Position size or direction changed; refresh and review again.');
  }
  if (request.action === 'protection') {
    if (!request.protection || !Array.isArray(request.protection.changes) || request.protection.changes.length > 6) throw new Error('Review up to six exact protection changes.');
    const changes = request.protection.changes;
    const removed = [...(request.protection.cancelOrderIds ?? []), ...changes.flatMap(change => change.orderId ? [change.orderId] : [])];
    if (removed.length > 12 || new Set(removed).size !== removed.length || changes.length + removed.length === 0) throw new Error('Select unique protection changes or cancellations.');
    const linkedOrders = before.orders.filter(order => order.positionId === first.id);
    for (const id of removed) {
      const selected = linkedOrders.find(order => order.id === id);
      if (!selected) throw new Error('A protection order changed or belongs to another position; refresh and review again.');
      const replacement = changes.find(change => change.orderId === id);
      if (replacement && replacement.kind !== selected.kind) throw new Error('Replacement protection kind must match the selected native order.');
      instructions.push((await buildPhoenixCancelAction(trusted, { owner: owner(), traderAccount: scope.account, subaccountIndex: scope.subaccountIndex, market: first.symbol, targetId: id })).instruction);
    }
    const params = buildSdkLocalnetMarketParams(context, first.symbol);
    protection = { removedOrderIds: removed, addedOrders: [], priceSource: 'Phoenix composite mark', atomic: true, breakEven: 'Entry price only; excludes fees, funding and slippage; no guaranteed fill' };
    for (const change of changes) {
      if (typeof change.triggerPrice !== 'string' || !/^\d+(?:\.\d+)?$/.test(change.triggerPrice) || !Number.isFinite(Number(change.triggerPrice)) || Number(change.triggerPrice) <= 0) throw new Error('A positive decimal trigger price is required.');
      const triggerTicks = priceUsdToTicksWithMarketParams(change.triggerPrice, params);
      if (Number(ticksToUsdWithMarketParams(triggerTicks, params)) !== Number(change.triggerPrice)) throw new Error('Trigger price must align exactly to the market tick.');
      const tradeSide = BigInt((first as LocalPhoenixPosition).baseLots) > 0n ? Side.Ask : Side.Bid;
      const style = change.executionStyle ?? 'ioc';
      const slippage = request.slippageBps ?? 100;
      if (!Number.isInteger(slippage) || slippage < 0 || slippage > 1_000) throw new Error('Execution slippage must be 0 to 1000 bps.');
      const executionTicks = change.executionPrice !== undefined ? priceUsdToTicksWithMarketParams(change.executionPrice, params)
        : style === 'limit' ? triggerTicks : tradeSide === Side.Bid ? (triggerTicks * BigInt(10_000 + slippage) + 9_999n) / 10_000n : triggerTicks * BigInt(10_000 - slippage) / 10_000n;
      if (change.executionPrice !== undefined && (!/^\d+(?:\.\d+)?$/.test(change.executionPrice) || Number(ticksToUsdWithMarketParams(executionTicks as never, params)) !== Number(change.executionPrice))) throw new Error('Execution price must align exactly to the market tick.');
      if (change.sizing === 'fixed' && !/^[1-9]\d*$/.test(change.baseLots ?? '')) throw new Error('Fixed protection requires positive integer native lots.');
      const built = await buildPhoenixProtectionAction(trusted, { owner: owner(), traderAccount: scope.account, subaccountIndex: scope.subaccountIndex, market: first.symbol, targetId: first.id,
        expectedBaseLots: BigInt((first as LocalPhoenixPosition).baseLots), kind: change.kind, triggerPriceTicks: triggerTicks,
        executionPriceTicks: executionTicks, sizing: change.sizing, sizeBaseLots: change.baseLots === undefined ? undefined : BigInt(change.baseLots), executionStyle: style });
      instructions.push(built.instruction);
      protection.addedOrders.push({ ...change, executionStyle: style, triggerPrice: ticksToUsdWithMarketParams(triggerTicks, params).toString(), executionPrice: ticksToUsdWithMarketParams(executionTicks as never, params).toString(), triggerPriceTicks: triggerTicks.toString(), executionPriceTicks: executionTicks.toString() });
    }
    // Never silently add a full-position TP for every ladder stage. Fixed lots
    // across each side of protection are reviewed against the current exposure.
    for (const kind of ['stop-loss', 'take-profit'] as const) {
      const kept = linkedOrders.filter(order => order.kind === kind && !removed.includes(order.id));
      const added = changes.filter(change => change.kind === kind);
      const full = kept.filter(order => order.fullPosition).length + added.filter(change => change.sizing === 'full-position').length;
      if (full && kept.length + added.length > 1) throw new Error('A full-position trigger cannot also be a staged quantity ladder of the same kind.');
      const fixed = kept.filter(order => !order.fullPosition).reduce((sum, order) => sum + BigInt(order.baseLots ?? '0'), 0n) + added.filter(change => change.sizing === 'fixed').reduce((sum, change) => sum + BigInt(change.baseLots!), 0n);
      const signed = BigInt((first as LocalPhoenixPosition).baseLots);
      if (fixed > (signed < 0n ? -signed : signed)) throw new Error('Total fixed protection quantities exceed the reviewed position.');
    }
  } else for (const target of targets) {
    const base = { owner: owner(), traderAccount: scope.account, subaccountIndex: scope.subaccountIndex, market: first.symbol, targetId: target!.id };
    const position = target as LocalPhoenixPosition;
    const reductionLots = request.action === 'reduce' ? phoenixReductionLots(BigInt(position.baseLots), request.reduction ?? {}) : undefined;
    const built = request.action === 'cancel' ? await buildPhoenixCancelAction(trusted, base)
      : await buildPhoenixCloseAction(trusted, { ...base, expectedBaseLots: BigInt(position.baseLots), reductionBaseLots: reductionLots, slippageBps: request.slippageBps ?? 100 });
    instructions.push(built.instruction);
    if (request.action === 'reduce' || request.action === 'close') {
      const signed = BigInt(position.baseLots);
      const size = reductionLots ?? (signed < 0n ? -signed : signed);
      const remaining = signed > 0n ? signed - size : signed + size;
      reduction = { requestedBaseLots: size.toString(), expectedRemainingBaseLots: remaining.toString(), requestedPercentageBps: request.reduction?.percentageBps,
        estimatedTradingPnlUsd: (position.markPrice - position.entryPrice) * Number(size) / 10 ** (position.baseLotDecimals ?? 0) * (signed > 0n ? 1 : -1), knownTradingFeesUsd: null, collateralWithdrawalUsd: null };
    }
  }
  // Signing here is confined to read-only VM preflight. Submission signs the exact message again after approval.
  const simulatedTransaction = await context.buildTransaction(instructions, { feePayerSeed: context.getActor(actorName).seed });
  const simulation = context.vm.simulateTransaction(simulatedTransaction);
  if (simulation instanceof FailedTransactionMetadata) throw new Error(`Local simulation failed: ${simulation.err().toString()}\n${simulation.meta().logs().join('\n')}`);
  const unsigned: Transaction = { ...simulatedTransaction, signatures: Object.fromEntries(Object.keys(simulatedTransaction.signatures).map(key => [key, null])) };
  const value: LocalPhoenixPrepared = { id: randomUUID(), network: 'localnet', runtime: 'litesvm', messageHash: hash(simulatedTransaction.messageBytes), transactionBase64: Buffer.from(getTransactionEncoder().encode(unsigned)).toString('base64'), expiresAt: new Date(Date.now() + 120_000).toISOString(), summary: { action: request.action, targetIds: targetIds as string[], market: first.market, marginMode: first.marginMode, reduceOnly: true, before, expectedAfter: { positionIdsRemoved: request.action === 'close' ? targetIds as string[] : [], orderIdsRemoved: request.action === 'cancel' ? targetIds as string[] : protection?.removedOrderIds ?? [] }, reduction, protection, simulation: { ok: true, logs: simulation.meta().logs(), computeUnits: Number(simulation.meta().computeUnitsConsumed()) } } };
  pending.set(value.id, { value, instructions, revision, request });
  return value;
}

async function submit(input: { id?: string; messageHash?: string }): Promise<LocalPhoenixSubmitted> {
  if (typeof input.id !== 'string' || typeof input.messageHash !== 'string') throw new Error('A prepared transaction ID and exact message hash are required.');
  const unresolved = executedNeedsReview.get(input.id);
  if (unresolved) throw new Error(`Transaction ${unresolved.signature} already executed locally, but its account read requires review: ${unresolved.error}. No transaction was repeated.`);
  const previous = completed.get(input.id);
  if (previous) {
    if (previous.receipt.messageHash !== input.messageHash) throw new Error('Prepared message hash changed.');
    if (!previous.receipt.verified) throw new Error(`Transaction ${previous.signature} already executed but its receipt requires review. No transaction was repeated.`);
    return { ...previous, workspace: await snapshot() };
  }
  const item = pending.get(input.id);
  if (!item || item.value.messageHash !== input.messageHash) throw new Error('Prepared transaction is missing or the message hash changed.');
  if (Date.now() > Date.parse(item.value.expiresAt) || item.revision !== revision) throw new Error('Local state changed or the review expired. Refresh and review again.');
  // Re-read live accounts immediately before signing. Revision protects this
  // process; this fingerprint additionally binds exposure, sequence and exact
  // order identities if an external VM actor has changed native accounts.
  const live = await snapshot();
  const stateFingerprint = (value: LocalPhoenixSnapshot) => JSON.stringify({ owner: value.owner,
    positions: value.positions.map(position => [position.id, position.baseLots, position.side, position.linkedOrderIds]),
    orders: value.orders.map(order => [order.id, order.positionId, order.triggerPrice, order.executionPrice, order.baseLots, order.sizing, order.positionSequenceNumber]) });
  if (stateFingerprint(live) !== stateFingerprint(item.value.summary.before)) throw new Error('Native position or protection changed since review; no transaction was executed.');
  const transaction = await context.buildTransaction(item.instructions, { feePayerSeed: context.getActor(actorName).seed });
  if (hash(transaction.messageBytes) !== item.value.messageHash) throw new Error('Prepared transaction message changed; no transaction was executed.');
  const preflight = context.vm.simulateTransaction(transaction);
  if (preflight instanceof FailedTransactionMetadata) throw new Error(`Reviewed transaction no longer simulates; no transaction was executed: ${preflight.err().toString()}`);
  const metadata = context.vm.sendTransaction(transaction);
  if (metadata instanceof FailedTransactionMetadata) throw new Error(`Local execution failed: ${metadata.err().toString()}\n${metadata.meta().logs().join('\n')}`);
  const signature = getSignatureFromTransaction(transaction);
  revision++;
  let after: LocalPhoenixSnapshot;
  try { after = await snapshot(); }
  catch (error) {
    const message = error instanceof Error ? error.message : 'The VM account read failed.';
    executedNeedsReview.set(input.id, { signature, messageHash: input.messageHash, error: message });
    pending.delete(input.id);
    appendFileSync(resolve(ledgerDirectory, 'transactions.jsonl'), JSON.stringify({ id: input.id, network: 'localnet', runtime: 'litesvm', signature, messageHash: input.messageHash, verified: false, readError: message, logs: metadata.logs(), createdAt: new Date().toISOString() }) + '\n');
    throw new Error(`Transaction ${signature} executed locally, but its account read failed: ${message}. Refresh the local accounts before another action.`);
  }
  const before = item.value.summary.before;
  const verified = verifyLocalPhoenixTransition(before, after, item.request.action, item.value.summary.targetIds, item.value.summary);
  const reviewedReduction = item.value.summary.reduction;
  const previousPosition = before.positions.find(position => position.id === item.value.summary.targetIds[0]);
  const resultingPosition = after.positions.find(position => position.id === item.value.summary.targetIds[0]);
  const absolute = (value: bigint) => value < 0n ? -value : value;
  const actualLots = previousPosition && reviewedReduction ? absolute(BigInt(previousPosition.baseLots)) - absolute(BigInt(resultingPosition?.baseLots ?? '0')) : 0n;
  const fillStatus = reviewedReduction && actualLots === BigInt(reviewedReduction.requestedBaseLots) ? 'filled' as const : actualLots > 0n ? 'partially-filled' as const : 'pending' as const;
  const receipt: LocalPhoenixReceipt = { id: `phoenix-local-receipt:${randomUUID()}`, network: 'localnet', runtime: 'litesvm', action: item.request.action, targetIds: item.value.summary.targetIds, signature, programId: after.programId, messageHash: item.value.messageHash, logs: metadata.logs(), computeUnits: Number(metadata.computeUnitsConsumed()), before, after, verified, createdAt: new Date().toISOString(),
    phases: ['submitted', 'accepted', ...(reviewedReduction ? [fillStatus === 'filled' ? 'filled' as const : 'partially-filled' as const] : []), verified ? 'verified' : 'needs-review'],
    reduction: reviewedReduction ? { ...reviewedReduction, actualBaseLots: actualLots.toString(), remainingBaseLots: resultingPosition?.baseLots ?? '0', fillStatus } : undefined,
    protection: item.value.summary.protection };
  const result = { signature, receipt, workspace: after };
  completed.set(input.id, result); pending.delete(input.id);
  appendFileSync(resolve(ledgerDirectory, 'transactions.jsonl'), JSON.stringify(receipt) + '\n');
  if (!verified) throw new Error(`Transaction ${signature} executed, but exact post-state checks did not pass. Inspect the local receipt; do not repeat blindly.`);
  return result;
}

function json(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(value));
}
async function body(request: IncomingMessage): Promise<any> {
  let text = '';
  for await (const chunk of request) { text += chunk; if (text.length > 16_384) throw new Error('Request body is too large.'); }
  return text ? JSON.parse(text) : {};
}
const server = createServer(async (request, response) => {
  try {
    if (request.headers['sec-fetch-site'] === 'cross-site') return json(response, 403, { error: 'Cross-site local VM access is disabled.' });
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (request.method === 'GET' && path === '/status') {
      const status: LocalPhoenixStatus = { ready, network: 'localnet', runtime: 'litesvm', owner: context ? owner() : '', programId: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', markets: ['BTC', 'ETH', 'SOL'], capabilities: { read: true, close: true, cancel: true, partialReduce: true, protectionManagement: true, fixedSizeProtection: true, publicNetworkWrites: false, nativeLocalExecution: true }, ...(startupError ? { message: startupError } : {}) };
      return json(response, 200, status);
    }
    if (request.method === 'POST' && path === '/reset') return json(response, 200, await serialized(reset));
    if (!ready) return json(response, 503, { error: startupError || 'Phoenix local VM is initializing.' });
    if (request.method === 'GET' && path === '/workspace') return json(response, 200, await serialized(snapshot));
    if (request.method === 'GET' && path === '/receipts') return json(response, 200, await serialized(async () => [...completed.values()].map(value => value.receipt).reverse()));
    if (request.method === 'POST' && path === '/prepare') return json(response, 200, await serialized(async () => prepare(await body(request))));
    if (request.method === 'POST' && path === '/submit') return json(response, 200, await serialized(async () => submit(await body(request))));
    return json(response, 404, { error: 'Unknown local VM route.' });
  } catch (error) { json(response, 400, { error: error instanceof Error ? error.message : 'Local VM request failed.' }); }
});
server.listen(PORT, HOST, () => console.log(`Phoenix local LiteSVM service listening on http://${HOST}:${PORT}`));
serialized(reset).then(value => console.log(`Phoenix local VM ready: ${value.positions.length} positions, ${value.orders.length} TP/SL directions, owner ${value.owner}`)).catch(error => { startupError = error instanceof Error ? error.message : String(error); console.error(startupError); });
