import assert from 'node:assert/strict';
import test from 'node:test';
import { decimalUnits, exactUnsigned, orderRevision, protectionRevision, reductionSize, rawDecimal } from '../server/protocol.ts';
import { gmManagementReceipt, gmPositionReview, gmOrderReview, observeGmManagement, usd20Decimal, usd20FromDecimal, type GmManagementJournal } from '../src/gm-management.ts';
import type { Order, Portfolio, Position } from '../src/types.ts';

const rawPosition = { id: 'position', owner: 'owner', marketToken: 'market', collateralToken: 'collateral', side: 'long' as const, sizeUsd: 100_000_000_000_000_000_000n, sizeInTokens: 2_000_000_000n, collateralAmount: 3n, createdAt: null, updatedSlot: 10n };
const protection = (id: string, kindRaw = 8) => ({ id, store: 'store', owner: 'owner', marketAddress: 'market', marketToken: 'market', collateralToken: 'collateral', positionId: 'position', side: 'long' as const, kindRaw, state: 0, sizeUsd: 100_000_000_000_000_000_000n, triggerPrice: 50n, acceptablePrice: 49n, updatedAt: null, receiver: 'owner', rentReceiver: 'owner', unwrapNative: false, builderFeeAmount: 0n, builderFeeFactor: 0n });

test('partial reductions use exact USD20 native values and reject close/reversal or minimum-size dust', () => {
  const size = 100_000_000_000_000_000_000n;
  assert.equal(reductionSize(size, { bps: 2500 }, 1n, 1_000_000n), 25_000_000_000_000_000_000n);
  assert.equal(reductionSize(size, { bps: 5000 }, 1n, 1_000_000n), 50_000_000_000_000_000_000n);
  assert.equal(reductionSize(size, { bps: 7500 }, 1n, 1_000_000n), 75_000_000_000_000_000_000n);
  assert.throws(() => reductionSize(size, { bps: 7500 }, 30_000_000_000_000_000_000n, 1_000_000n), /below the native market minimum/);
  assert.throws(() => reductionSize(size, { bps: 10000 }, 1n, 1n), /0.01% to 99.99%/);
  assert.throws(() => reductionSize(size, { sizeUsdRaw: size.toString() }, 1n, 1n), /smaller than/);
  assert.throws(() => reductionSize(size, { bps: 2500, sizeUsdRaw: '1' }, 1n, 1n), /either a percentage or an exact/);
});

test('native trigger/decimal parsing is exact and never accepts exponent or truncating precision', () => {
  assert.equal(decimalUnits('0.00000123', 8), 123n);
  assert.equal(rawDecimal(123n, 8), '0.00000123');
  assert.throws(() => decimalUnits('1e-8', 8), /decimal without exponent/);
  assert.throws(() => decimalUnits('0.000000001', 8), /exceeds the market/);
  assert.throws(() => exactUnsigned('1.2', 'Size'), /exact unsigned/);
});

test('order revisions bind size, side, trigger, acceptable price and exact position link', () => {
  const a = protection('order'), b = protection('order');
  assert.equal(orderRevision(a), orderRevision(b));
  assert.notEqual(orderRevision(a), orderRevision({ ...b, triggerPrice: 51n }));
  assert.notEqual(orderRevision(a), orderRevision({ ...b, sizeUsd: b.sizeUsd - 1n }));
  assert.notEqual(protectionRevision('position', [a]), protectionRevision('position', [b, { ...b, id: 'second' }]));
});

test('native unit formatting round-trips without binary floats', () => {
  const raw = '12345678901234567890123';
  assert.equal(usd20FromDecimal(usd20Decimal(raw)), raw);
  assert.throws(() => usd20FromDecimal('1e-20'), /at most 20 decimal places/);
});

const baseOrder: Order = { id: 'tp', positionId: 'position', market: 'SOL/USD', marketToken: 'market', collateralToken: 'collateral', side: 'long', kind: 'take-profit', triggerPrice: 75, triggerPriceRaw: '75000000000000000000', acceptablePrice: 74, acceptablePriceRaw: '74000000000000000000', sizeUsd: 50, sizeUsdRaw: '50000000000000000000', revision: 'r', sizing: 'fixed', status: 'active', orphaned: false, createdAt: null };
const position: Position = { id: 'position', market: 'SOL/USD', marketToken: 'market', collateralToken: 'collateral', collateralSymbol: 'USDC', side: 'long', sizeUsd: 100, sizeUsdRaw: '100000000000000000000', sizeInTokensRaw: '2000000000', sizeDecimals: 20, indexDecimals: 9, collateralUsd: null, entryPrice: 50, markPrice: 60, liquidationPrice: null, pnlUsd: 20, updatedAt: '', updatedSlot: '10', protectionRevision: 'revision', linkedOrderIds: ['tp'] };
const makePortfolio = (remaining: string, orders: Order[] = [baseOrder]): Portfolio => ({ owner: 'owner', network: 'devnet', source: 'onchain', protocol: 'GMTrade', positions: remaining === '0' ? [] : [{ ...position, sizeUsdRaw: remaining, sizeUsd: Number(BigInt(remaining)) / 1e20 }], orders, updatedAt: '', slot: 50, warnings: [] });
const journal = (inputKind: 'reduce' | 'protect' = 'reduce'): GmManagementJournal => ({ id: 'journal', input: { owner: 'owner', network: 'devnet', kind: inputKind, targetId: 'position', expectedPosition: { sizeUsdRaw: position.sizeUsdRaw!, side: 'long', updatedSlot: '10', marketToken: 'market', collateralToken: 'collateral', protectionRevision: 'revision' }, reduction: inputKind === 'reduce' ? { sizeUsdRaw: '25000000000000000000' } : undefined, protection: inputKind === 'protect' ? { operation: 'add', kind: 'take-profit', sizeUsdRaw: '50000000000000000000', triggerPrice: '75' } : undefined }, approvedPreview: { positionId: 'position', side: 'long', accountId: 'position', marginMode: 'isolated', sizeUnit: 'USD20', initialSizeUsdRaw: position.sizeUsdRaw!, requestedSizeUsdRaw: inputKind === 'reduce' ? '25000000000000000000' : '50000000000000000000', expectedRemainingSizeUsdRaw: '75000000000000000000', operation: inputKind === 'reduce' ? 'reduce' : 'add', estimatedTradingPnlUsd: null, feesUsd: null, collateralWithdrawalRaw: '0', priceSource: 'oracle', nativeMayCloseFully: inputKind === 'reduce', triggerPrice: inputKind === 'protect' ? '75' : undefined, triggerPriceRaw: inputKind === 'protect' ? '75000000000000000000' : undefined, acceptablePrice: inputKind === 'protect' ? '74' : undefined, acceptablePriceRaw: inputKind === 'protect' ? '74000000000000000000' : undefined }, preview: { positionId: 'position', side: 'long', accountId: 'position', marginMode: 'isolated', sizeUnit: 'USD20', initialSizeUsdRaw: position.sizeUsdRaw!, requestedSizeUsdRaw: inputKind === 'reduce' ? '25000000000000000000' : '50000000000000000000', expectedRemainingSizeUsdRaw: '75000000000000000000', operation: inputKind === 'reduce' ? 'reduce' : 'add', estimatedTradingPnlUsd: null, feesUsd: null, collateralWithdrawalRaw: '0', priceSource: 'oracle', nativeMayCloseFully: inputKind === 'reduce', triggerPrice: inputKind === 'protect' ? '75' : undefined, triggerPriceRaw: inputKind === 'protect' ? '75000000000000000000' : undefined, acceptablePrice: inputKind === 'protect' ? '74' : undefined, acceptablePriceRaw: inputKind === 'protect' ? '74000000000000000000' : undefined },
  submission: { signature: 'sig', requestAddress: 'request' }, setupSubmissions: [], phase: 'accepted', error: null, createdAt: '' });

test('actual reduction is reconciled from the fresh exact position; remaining TP stays untouched', () => {
  const current = journal(); const observation = observeGmManagement(current, makePortfolio('75000000000000000000'), 'completed');
  assert.equal(observation.complete, true); assert.equal(observation.actualReductionUsdRaw, '25000000000000000000'); assert.equal(observation.remainingSizeUsdRaw, '75000000000000000000');
  assert.deepEqual(observation.reconciliationOrderIds, []);
  assert.equal(gmManagementReceipt(current, makePortfolio('75000000000000000000'), observation).preservedOrderIds[0], 'tp');
});

test('fixed TP larger than remaining size is reported for explicit reconciliation, not auto-cancelled', () => {
  const current = journal(); const remaining = '40000000000000000000';
  const observation = observeGmManagement(current, makePortfolio(remaining), 'completed');
  assert.deepEqual(observation.reconciliationOrderIds, ['tp']);
  assert.equal(makePortfolio(remaining).orders.length, 1);
});

test('reduction with concurrent exposure increase pauses instead of claiming a fill', () => {
  assert.throws(() => observeGmManagement(journal(), makePortfolio('101000000000000000000'), 'completed'), /Exposure increased concurrently/);
});

test('a pending keeper request is not a completed reduction receipt', () => {
  const observation = observeGmManagement(journal(), makePortfolio('100000000000000000000'), 'pending');
  assert.equal(observation.complete, false); assert.equal(observation.phase, 'pending');
  assert.throws(() => gmManagementReceipt(journal(), makePortfolio('100000000000000000000'), observation), /pending management action/);
});

test('an already-triggered native protection add is only complete when the exact order remains active', () => {
  const current = journal('protect');
  const planOrder = { ...baseOrder, id: 'request', triggerPriceRaw: '75000000000000000000', acceptablePriceRaw: '74000000000000000000' };
  const observation = observeGmManagement(current, makePortfolio(position.sizeUsdRaw!, [planOrder]), 'pending');
  assert.equal(observation.complete, true); assert.equal(observation.remainingSizeUsdRaw, position.sizeUsdRaw);
  assert.deepEqual(gmPositionReview(position), { sizeUsdRaw: position.sizeUsdRaw, side: 'long', updatedSlot: '10', marketToken: 'market', collateralToken: 'collateral', protectionRevision: 'revision' });
  assert.equal(gmOrderReview(baseOrder).expectedOrderRevision, 'r');
});
