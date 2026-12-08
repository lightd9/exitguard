import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@solana/web3.js';
import {
  Direction, OrderFlags, Side, getCancelConditionalOrderDecoder, getCancelOrdersByIdDecoder,
  getCancelStopLossDecoder, getPlaceMarketOrderDecoder, getPhoenixConditionalOrdersAddress,
  getPhoenixGlobalConfigurationAddress, getPhoenixLogAuthorityAddress, getPhoenixSplineCollectionAddress,
  getPhoenixStopLossAddress, getPhoenixTraderSubaccountAddress,
  getPlacePositionConditionalOrderDecoder, StopLossOrderKind,
} from '@ellipsis-labs/rise';
import type { ResolvedPlaceOrderContext } from '@ellipsis-labs/rise';
import {
  LOCAL_PHOENIX_PROGRAM, buildPhoenixCancelAction, buildPhoenixCloseAction,
  buildPhoenixProtectionAction, phoenixReductionLots,
} from '../server/phoenix-actions';
import type { PhoenixActionContext, PhoenixActionRequest, PhoenixNativeOrder } from '../server/phoenix-actions';

const key = (seed: number) => Keypair.fromSeed(new Uint8Array(32).fill(seed)).publicKey.toBase58();

test('partial sizing uses bigint floor, enforces one native-lot minimum and never rounds to full close', () => {
  assert.equal(phoenixReductionLots(9_007_199_254_740_993n, { percentageBps: 2500 }), 2_251_799_813_685_248n);
  assert.equal(phoenixReductionLots(-101n, { percentageBps: 7500 }), 75n);
  assert.equal(phoenixReductionLots(101n, { baseLots: '33' }), 33n);
  for (const request of [{ percentageBps: 0 }, { percentageBps: 10000 }, { percentageBps: 1.5 }, { baseLots: '101' }, { baseLots: '0' }, { baseLots: '-1' }, { baseLots: '1.5' }, {}, { percentageBps: 2500, baseLots: '25' }]) {
    assert.throws(() => phoenixReductionLots(101n, request), /Phoenix local action/);
  }
  assert.throws(() => phoenixReductionLots(1n, { percentageBps: 2500 }), /reduction size/);
});
const owner = key(1);
const other = key(2);
const marketAddress = key(3) as ResolvedPlaceOrderContext['market']['marketAddress'];
const program = LOCAL_PHOENIX_PROGRAM as ResolvedPlaceOrderContext['exchange']['phoenixProgramAddress'];

async function fixture(subaccountIndex = 0) {
  const trader = await getPhoenixTraderSubaccountAddress({ authority: owner as ResolvedPlaceOrderContext['trader']['authority'], traderPdaIndex: 0, subaccountIndex, phoenixProgramAddress: program });
  const [globalConfig, log, spline, conditional, legacy] = await Promise.all([
    getPhoenixGlobalConfigurationAddress(program), getPhoenixLogAuthorityAddress(program), getPhoenixSplineCollectionAddress(marketAddress, program),
    getPhoenixConditionalOrdersAddress({ traderAccount: trader, phoenixProgramAddress: program }),
    getPhoenixStopLossAddress({ traderAccount: trader, assetId: 0n, phoenixProgramAddress: program }),
  ]);
  const context: PhoenixActionContext = { protocol: 'Phoenix', network: 'localnet', programId: LOCAL_PHOENIX_PROGRAM,
    owner, traderPdaIndex: 0, subaccountIndex, market: 'BTC', assetId: 0, snapshotSlot: 123n,
    resolved: { exchange: { phoenixProgramAddress: program, globalConfigurationAddress: globalConfig, logAuthorityAddress: log,
      perpAssetMap: key(4), globalTraderIndex: [key(5)], activeTraderBuffer: [key(6)] },
      market: { marketAddress, splineCollection: spline }, trader: { authority: owner, traderAccount: trader } } as unknown as ResolvedPlaceOrderContext,
    position: { id: 'position-btc', signedBaseLots: 1_234n, markPriceTicks: 100_001n }, orders: [] };
  const scope = { owner, traderAccount: trader, subaccountIndex, market: 'BTC', active: true, verified: true };
  context.orders = [
    { ...scope, id: 'conditional-tp', kind: 'conditional', account: conditional, index: 7, disableFirst: true, disableSecond: false },
    { ...scope, id: 'conditional-sl', kind: 'conditional', account: conditional, index: 7, disableFirst: false, disableSecond: true },
    { ...scope, id: 'legacy-sl', kind: 'stop-loss', account: legacy, direction: 'less' },
    { ...scope, id: 'limit-one', kind: 'limit', priceInTicks: 92_000n, orderSequenceNumber: 123n, nodePointer: 42 },
    { ...scope, id: 'limit-two', kind: 'limit', priceInTicks: 93_000n, orderSequenceNumber: 124n },
  ];
  const request: PhoenixActionRequest = { owner, traderAccount: trader, subaccountIndex, market: 'BTC', targetId: 'position-btc' };
  return { context, request };
}

test('Phoenix close uses exact integer lots, opposite side, reduce-only and full-fill minimum', async () => {
  const { context, request } = await fixture();
  // This quantity is beyond floating-point integer precision.
  context.position!.signedBaseLots = 9_007_199_254_740_993n;
  const result = await buildPhoenixCloseAction(context, { ...request, expectedBaseLots: context.position!.signedBaseLots, slippageBps: 100 });
  const packet = getPlaceMarketOrderDecoder().decode(result.instruction.data);
  assert.equal(packet.side, Side.Ask);
  assert.equal(packet.numBaseLots, 9_007_199_254_740_993n);
  assert.equal(packet.minBaseLotsToFill, packet.numBaseLots);
  assert.equal(packet.orderFlags, OrderFlags.ReduceOnly);
  assert.equal(packet.priceInTicks, 99_000n);
  assert.equal(packet.cancelExisting, false);
  assert.equal(result.instruction.programAddress, LOCAL_PHOENIX_PROGRAM);
  assert.ok(result.instruction.accounts.some(account => account.address === request.traderAccount));
  assert.deepEqual(result.review, { protocol: 'Phoenix', network: 'localnet', programId: LOCAL_PHOENIX_PROGRAM,
    action: 'close', targetId: request.targetId, owner, traderAccount: request.traderAccount, subaccountIndex: 0,
    market: 'BTC', snapshotSlot: '123', exactBaseLots: '9007199254740993', side: 'ask', reduceOnly: true, priceLimitTicks: '99000' });
  assert.doesNotThrow(() => JSON.stringify(result.review));
});

test('Phoenix short close buys only its current size and rounds its price cap upward', async () => {
  const { context, request } = await fixture(2);
  context.position!.signedBaseLots = -987n;
  const result = await buildPhoenixCloseAction(context, { ...request, expectedBaseLots: -987n, slippageBps: 100 });
  const packet = getPlaceMarketOrderDecoder().decode(result.instruction.data);
  assert.equal(packet.side, Side.Bid); assert.equal(packet.numBaseLots, 987n);
  assert.equal(packet.minBaseLotsToFill, 987n); assert.equal(packet.priceInTicks, 101_002n);
  assert.equal(packet.orderFlags, OrderFlags.ReduceOnly); assert.equal(result.review.subaccountIndex, 2);
});

test('partial reductions preserve exact approved lots, full fill and reduce-only for both directions', async () => {
  const { context, request } = await fixture();
  for (const signed of [1234n, -1234n]) {
    context.position!.signedBaseLots = signed;
    const result = await buildPhoenixCloseAction(context, { ...request, expectedBaseLots: signed, reductionBaseLots: 308n });
    const packet = getPlaceMarketOrderDecoder().decode(result.instruction.data);
    assert.equal(packet.numBaseLots, 308n); assert.equal(packet.minBaseLotsToFill, 308n);
    assert.equal(packet.side, signed > 0n ? Side.Ask : Side.Bid);
    assert.equal(packet.orderFlags, OrderFlags.ReduceOnly); assert.equal(packet.cancelExisting, false);
    assert.equal(result.review.action, 'reduce');
    await assert.rejects(buildPhoenixCloseAction(context, { ...request, expectedBaseLots: signed, reductionBaseLots: 1235n }), /exceeds/);
  }
});

test('native position protection encodes fixed lot stages separately from full remaining-position conditionals', async () => {
  const { context, request } = await fixture();
  const base = { ...request, expectedBaseLots: 1234n, kind: 'take-profit' as const, triggerPriceTicks: 110000n, executionPriceTicks: 108900n };
  const fixed = await buildPhoenixProtectionAction(context, { ...base, sizing: 'fixed', sizeBaseLots: 300n });
  const fixedData = getPlacePositionConditionalOrderDecoder().decode(fixed.instruction.data);
  assert.equal(fixedData.sizeBaseLots, 300n); assert.equal(fixedData.sizePercent, null);
  assert.equal(fixedData.greaterTriggerOrder!.tradeSide, Side.Ask);
  assert.equal(fixedData.greaterTriggerOrder!.orderKind, StopLossOrderKind.IOC);
  assert.equal(fixedData.lessTriggerOrder, null);
  const full = getPlacePositionConditionalOrderDecoder().decode((await buildPhoenixProtectionAction(context, { ...base, sizing: 'full-position' })).instruction.data);
  assert.equal(full.sizeBaseLots, null); assert.equal(full.sizePercent, 100);
  await assert.rejects(buildPhoenixProtectionAction(context, { ...base, sizing: 'fixed', sizeBaseLots: 1235n }), /exceeds/);
  await assert.rejects(buildPhoenixProtectionAction(context, { ...base, sizing: 'full-position', sizeBaseLots: 1n }), /cannot also/);
  await assert.rejects(buildPhoenixProtectionAction(context, { ...base, expectedBaseLots: -1234n, sizing: 'full-position' }), /changed/);
});

test('short protection uses native buy direction and rejects crossed trigger or execution limits', async () => {
  const { context, request } = await fixture(2); context.position!.signedBaseLots = -1234n;
  const base = { ...request, expectedBaseLots: -1234n, kind: 'stop-loss' as const, triggerPriceTicks: 110000n, executionPriceTicks: 111100n, sizing: 'full-position' as const };
  const packet = getPlacePositionConditionalOrderDecoder().decode((await buildPhoenixProtectionAction(context, base)).instruction.data);
  assert.equal(packet.greaterTriggerOrder!.tradeSide, Side.Bid);
  assert.equal(packet.greaterTriggerOrder!.triggerDirection, Direction.GreaterThan);
  await assert.rejects(buildPhoenixProtectionAction(context, { ...base, executionPriceTicks: 109000n }), /IOC execution/);
  await assert.rejects(buildPhoenixProtectionAction(context, { ...base, triggerPriceTicks: 90000n }), /already crossed/);
});

test('Phoenix rejects changed, closed or incorrectly selected positions and invalid sizing controls', async () => {
  const { context, request } = await fixture();
  for (const expectedBaseLots of [1n, -1_234n]) await assert.rejects(buildPhoenixCloseAction(context, { ...request, expectedBaseLots }), /size or direction changed/);
  await assert.rejects(buildPhoenixCloseAction(context, { ...request, targetId: 'another-position', expectedBaseLots: 1_234n }), /no longer present/);
  for (const slippageBps of [-1, 1_001, 0.5, NaN]) await assert.rejects(buildPhoenixCloseAction(context, { ...request, expectedBaseLots: 1_234n, slippageBps }), /slippage/);
  context.position!.signedBaseLots = 0n;
  await assert.rejects(buildPhoenixCloseAction(context, { ...request, expectedBaseLots: 0n }), /no longer present/);
  context.position!.signedBaseLots = 1n; context.position!.markPriceTicks = 0n;
  await assert.rejects(buildPhoenixCloseAction(context, { ...request, expectedBaseLots: 1n }), /reference price/);
  context.position!.signedBaseLots = 1n << 64n;
  await assert.rejects(buildPhoenixCloseAction(context, { ...request, expectedBaseLots: 1n << 64n }), /position size/);
});

test('Phoenix validates local protocol, wallet, subaccount and market identities before building actions', async () => {
  const { context, request } = await fixture();
  for (const patch of [{ network: 'mainnet-beta' }, { protocol: 'GMTrade' }, { programId: other }]) {
    await assert.rejects(buildPhoenixCancelAction({ ...context, ...patch } as PhoenixActionContext, { ...request, targetId: 'limit-one' }), /configured local Phoenix/);
  }
  for (const patch of [{ owner: other }, { traderAccount: other }, { subaccountIndex: 1 }, { market: 'ETH' }]) {
    await assert.rejects(buildPhoenixCancelAction(context, { ...request, ...patch, targetId: 'limit-one' }), /owner|subaccount|market/);
  }
  const wrongPda = structuredClone(context); wrongPda.resolved.trader.traderAccount = other as typeof wrongPda.resolved.trader.traderAccount;
  await assert.rejects(buildPhoenixCancelAction(wrongPda, { ...request, traderAccount: other, targetId: 'limit-one' }), /trader PDA/);
  const wrongGlobal = structuredClone(context); wrongGlobal.resolved.exchange.globalConfigurationAddress = other as typeof wrongGlobal.resolved.exchange.globalConfigurationAddress;
  await assert.rejects(buildPhoenixCancelAction(wrongGlobal, { ...request, targetId: 'limit-one' }), /account identities/);
  const delegated = structuredClone(context); delegated.resolved.trader.positionAuthority = other as typeof delegated.resolved.trader.authority;
  await assert.rejects(buildPhoenixCancelAction(delegated, { ...request, targetId: 'limit-one' }), /delegated/);
});

test('Phoenix conditional cancellation only disables the exact selected direction', async () => {
  const { context, request } = await fixture();
  for (const [targetId, disableFirst, disableSecond] of [['conditional-tp', true, false], ['conditional-sl', false, true]] as const) {
    const result = await buildPhoenixCancelAction(context, { ...request, targetId });
    const data = getCancelConditionalOrderDecoder().decode(result.instruction.data);
    assert.deepEqual(data, { conditionalOrderIndex: 7, disableFirst, disableSecond });
    assert.equal(result.review.targetId, targetId); assert.equal(result.review.orderKind, 'conditional');
    assert.equal(result.instruction.accounts.at(-1)!.address, context.orders[0].kind === 'conditional' ? context.orders[0].account : '');
  }
});

test('Phoenix legacy stop cancellation retains its exact market account and direction', async () => {
  const { context, request } = await fixture();
  const result = await buildPhoenixCancelAction(context, { ...request, targetId: 'legacy-sl' });
  assert.equal(getCancelStopLossDecoder().decode(result.instruction.data).executionDirection, Direction.LessThan);
  assert.equal(result.review.orderKind, 'stop-loss');
  assert.ok(result.instruction.accounts.some(account => account.address === context.resolved.trader.authority));
});

test('Phoenix limit cancellation encodes one native FIFO identity and preserves other orders', async () => {
  const { context, request } = await fixture();
  const result = await buildPhoenixCancelAction(context, { ...request, targetId: 'limit-one' });
  assert.deepEqual(getCancelOrdersByIdDecoder().decode(result.instruction.data).orderIds,
    [{ nodePointer: 42, orderId: { priceInTicks: 92_000n, orderSequenceNumber: 123n } }]);
  assert.equal(context.orders.length, 5); assert.equal(result.review.targetId, 'limit-one');
});

test('Phoenix refuses ambiguous, inactive, unverified or foreign cancellation targets', async () => {
  const { context, request } = await fixture();
  await assert.rejects(buildPhoenixCancelAction(context, { ...request, targetId: 'missing' }), /missing or ambiguous/);
  const one = context.orders[0];
  await assert.rejects(buildPhoenixCancelAction({ ...context, orders: [one, one] }, { ...request, targetId: one.id }), /missing or ambiguous/);
  for (const patch of [{ active: false }, { verified: false }, { owner: other }, { traderAccount: other }, { subaccountIndex: 1 }, { market: 'ETH' }]) {
    await assert.rejects(buildPhoenixCancelAction({ ...context, orders: [{ ...one, ...patch } as PhoenixNativeOrder] }, { ...request, targetId: one.id }), /verified active|another wallet/);
  }
  for (const patch of [{ account: other }, { index: 0 }, { index: 192 }, { disableFirst: false, disableSecond: false }, { disableFirst: true, disableSecond: true }]) {
    await assert.rejects(buildPhoenixCancelAction({ ...context, orders: [{ ...one, ...patch } as PhoenixNativeOrder] }, { ...request, targetId: one.id }), /conditional/);
  }
});
