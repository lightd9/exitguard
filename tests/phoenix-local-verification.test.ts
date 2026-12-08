import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyLocalPhoenixTransition } from '../server/phoenix-local-verification';
import type { LocalPhoenixOrder, LocalPhoenixPosition, LocalPhoenixSnapshot } from '../server/phoenix-local-types';

const programId = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const position = (id: string, accountId: string, subaccountIndex: number, linkedOrderIds: string[]): LocalPhoenixPosition => ({
  id, accountId, subaccountIndex, marginMode: subaccountIndex ? 'isolated' : 'cross', market: 'BTC/USD', symbol: 'BTC', side: 'long',
  assetId: 0, baseQuantity: .01, baseLots: '100', sizeUsd: 1_000, collateralUsd: 100, entryPrice: 100_000, markPrice: 100_000,
  pnlUsd: 0, linkedOrderIds, protection: linkedOrderIds.some(id => id.endsWith('-sl')) ? 'protected' : 'unprotected',
});
const order = (id: string, p: LocalPhoenixPosition, nativeIndex: number): LocalPhoenixOrder => ({
  id, positionId: p.id, market: p.market, symbol: p.symbol, side: p.side, marginMode: p.marginMode, accountId: p.accountId,
  subaccountIndex: p.subaccountIndex, assetId: p.assetId, kind: id.endsWith('-sl') ? 'stop-loss' : 'take-profit',
  triggerPrice: id.endsWith('-sl') ? 90_000 : 110_000, executionPrice: id.endsWith('-sl') ? 89_000 : 109_000,
  baseQuantity: .01, sizeUsd: 1_000, status: 'active', reduceOnly: true, fullPosition: true,
  nativeAccount: `conditional-${p.accountId}`, nativeIndex,
});
function fixture(): LocalPhoenixSnapshot {
  const a = position('position-a', 'account-a', 0, ['a-tp', 'a-sl']);
  const b = position('position-b', 'account-b', 1, ['b-tp', 'b-sl']);
  return { owner: 'local-fixture-owner', network: 'localnet', runtime: 'litesvm', programId, slot: 123, revision: 4,
    updatedAt: '2026-12-07T20:00:00.000Z', positions: [a, b], orders: [order('a-tp', a, 1), order('a-sl', a, 1), order('b-tp', b, 1), order('b-sl', b, 1)],
    accounts: [a, b].map(p => ({ id: p.accountId, subaccountIndex: p.subaccountIndex, marginMode: p.marginMode, collateralUsd: 100 })) };
}
function after(before: LocalPhoenixSnapshot) { return { ...structuredClone(before), revision: before.revision + 1 }; }
function close(before: LocalPhoenixSnapshot, removeLinked = false) {
  const current = after(before); current.positions = current.positions.filter(p => p.id !== 'position-a');
  current.orders = removeLinked ? current.orders.filter(order => order.positionId !== 'position-a') : current.orders.map(order => order.positionId === 'position-a' ? { ...order, positionId: null, baseQuantity: 0, sizeUsd: 0 } : order);
  return current;
}
function cancel(before: LocalPhoenixSnapshot, ids: string[]) {
  const current = after(before); current.orders = current.orders.filter(order => !ids.includes(order.id));
  current.positions.forEach(position => { position.linkedOrderIds = position.linkedOrderIds.filter(id => !ids.includes(id)); position.protection = position.linkedOrderIds.some(id => id.endsWith('-sl')) ? 'protected' : 'unprotected'; });
  return current;
}

test('local close verifies when its own triggers remain detached or are removed by Phoenix', () => {
  const before = fixture();
  assert.equal(verifyLocalPhoenixTransition(before, close(before), 'close', ['position-a']), true);
  assert.equal(verifyLocalPhoenixTransition(before, close(before, true), 'close', ['position-a']), true);
});

test('local close cannot verify deletion or mutation of another account’s protection', () => {
  const before = fixture(); const current = close(before);
  current.orders = current.orders.filter(order => order.id !== 'b-tp');
  current.positions[0].linkedOrderIds = ['b-sl'];
  assert.equal(verifyLocalPhoenixTransition(before, current, 'close', ['position-a']), false);
  const changed = close(before); changed.orders.find(order => order.id === 'b-sl')!.triggerPrice = 80_000;
  assert.equal(verifyLocalPhoenixTransition(before, changed, 'close', ['position-a']), false);
});

test('local cancellation removes exactly the selected direction and recomputes its links', () => {
  const before = fixture(); const current = cancel(before, ['a-sl']);
  assert.equal(verifyLocalPhoenixTransition(before, current, 'cancel', ['a-sl']), true);
  assert.equal(verifyLocalPhoenixTransition(before, cancel(before, ['a-sl', 'a-tp']), 'cancel', ['a-sl']), false);
  assert.equal(verifyLocalPhoenixTransition(before, current, 'cancel', ['a-tp']), false);
  const staleCoverage = structuredClone(current); staleCoverage.positions[0].protection = 'protected';
  assert.equal(verifyLocalPhoenixTransition(before, staleCoverage, 'cancel', ['a-sl']), false);
});

test('local post-state rejects new positions/orders, reversed lots and changes to another subaccount', () => {
  const before = fixture();
  const altered = [close(before), close(before), close(before), close(before)];
  altered[0].positions[0].baseLots = '99';
  altered[1].positions[0].baseLots = '-100'; altered[1].positions[0].side = 'short';
  altered[2].positions[0].accountId = 'another-account';
  altered[3].orders.push({ ...altered[3].orders[0], id: 'new-trigger' });
  for (const snapshot of altered) assert.equal(verifyLocalPhoenixTransition(before, snapshot, 'close', ['position-a']), false);
});

test('local post-state pins owner, program, environment, revision and snapshot order', () => {
  const before = fixture();
  for (const patch of [{ owner: 'another-owner' }, { programId: 'another-program' }, { network: 'devnet' }, { runtime: 'mock' }, { revision: before.revision }, { slot: before.slot - 1 }]) {
    assert.equal(verifyLocalPhoenixTransition(before, { ...close(before), ...patch } as LocalPhoenixSnapshot, 'close', ['position-a']), false);
  }
});

test('local post-state rejects missing, duplicate and mixed-subaccount review targets', () => {
  const before = fixture(); const current = cancel(before, ['a-tp', 'b-tp']);
  for (const targetIds of [[], ['missing'], ['a-tp', 'a-tp'], ['a-tp', 'b-tp']]) assert.equal(verifyLocalPhoenixTransition(before, current, 'cancel', targetIds), false);
  assert.equal(verifyLocalPhoenixTransition(before, close(before), 'close', ['position-a', 'position-b']), false);
});

test('local verifier allows cash settlement while preserving native exposure and order terms', () => {
  const before = fixture(); const current = cancel(before, ['a-tp']);
  current.accounts[0].collateralUsd -= 1; current.positions[0].collateralUsd = 99; current.positions[0].pnlUsd = .5;
  assert.equal(verifyLocalPhoenixTransition(before, current, 'cancel', ['a-tp']), true);
});

test('local verifier permits mark repricing of an unrelated order but keeps its base quantity exact', () => {
  const before = fixture(); const current = close(before);
  current.orders.find(order => order.id === 'b-sl')!.sizeUsd = 1_005;
  current.positions[0].markPrice = 100_500; current.positions[0].sizeUsd = 1_005;
  assert.equal(verifyLocalPhoenixTransition(before, current, 'close', ['position-a']), true);
  current.orders.find(order => order.id === 'b-sl')!.baseQuantity = .02;
  assert.equal(verifyLocalPhoenixTransition(before, current, 'close', ['position-a']), false);
});

test('partial verification requires actual exact remaining lots and preserves all native protection', () => {
  const before = fixture(); const current = after(before);
  current.positions[0].baseLots = '75'; current.positions[0].baseQuantity = .0075;
  current.orders.filter(order => order.positionId === 'position-a').forEach(order => { order.baseQuantity = .0075; });
  const approved = { reduction: { requestedBaseLots: '25', expectedRemainingBaseLots: '75', estimatedTradingPnlUsd: 0, knownTradingFeesUsd: null, collateralWithdrawalUsd: null } };
  assert.equal(verifyLocalPhoenixTransition(before, current, 'reduce', ['position-a'], approved), true);
  assert.equal(verifyLocalPhoenixTransition(before, current, 'reduce', ['position-a']), false);
  for (const lots of ['100', '90', '74', '-75', '101']) {
    const changed = structuredClone(current); changed.positions[0].baseLots = lots; if (lots.startsWith('-')) changed.positions[0].side = 'short';
    assert.equal(verifyLocalPhoenixTransition(before, changed, 'reduce', ['position-a'], approved), false);
  }
  const removed = structuredClone(current); removed.orders.shift(); removed.positions[0].linkedOrderIds.shift();
  assert.equal(verifyLocalPhoenixTransition(before, removed, 'reduce', ['position-a'], approved), false);
  const changedOther = structuredClone(current); changedOther.positions[1].baseLots = '99';
  assert.equal(verifyLocalPhoenixTransition(before, changedOther, 'reduce', ['position-a'], approved), false);
});

test('partial verification preserves fixed native quantities even if effective coverage clips to remaining size', () => {
  const before = fixture(); before.orders[0].fullPosition = false; before.orders[0].sizing = 'fixed'; before.orders[0].baseLots = '90';
  const current = after(before); current.positions[0].baseLots = '75'; current.positions[0].baseQuantity = .0075;
  current.orders[0].baseQuantity = .0075; current.orders[1].baseQuantity = .0075;
  const approved = { reduction: { requestedBaseLots: '25', expectedRemainingBaseLots: '75', estimatedTradingPnlUsd: 0, knownTradingFeesUsd: null, collateralWithdrawalUsd: null } };
  assert.equal(verifyLocalPhoenixTransition(before, current, 'reduce', ['position-a'], approved), true);
  current.orders[0].baseLots = '75';
  assert.equal(verifyLocalPhoenixTransition(before, current, 'reduce', ['position-a'], approved), false);
});

test('protection verification pins replacements to exact reviewed prices, sizing, account and exposure', () => {
  const before = fixture(); const current = cancel(before, ['a-tp']);
  const replacement = { ...before.orders[0], id: 'new-fixed-tp', nativeIndex: 2, triggerPrice: 115_000, executionPrice: 114_000, fullPosition: false, sizing: 'fixed' as const, baseLots: '25', baseQuantity: .0025, executionStyle: 'ioc' as const };
  current.orders.push(replacement); current.positions[0].linkedOrderIds.push(replacement.id);
  const approved = { protection: { removedOrderIds: ['a-tp'], addedOrders: [{ kind: 'take-profit' as const, orderId: 'a-tp', triggerPrice: '115000', executionPrice: '114000', triggerPriceTicks: '115000', executionPriceTicks: '114000', sizing: 'fixed' as const, baseLots: '25' }], priceSource: 'Phoenix composite mark' as const, atomic: true as const, breakEven: 'Entry price only; excludes fees, funding and slippage; no guaranteed fill' as const } };
  assert.equal(verifyLocalPhoenixTransition(before, current, 'protection', ['position-a'], approved), true);
  for (const patch of [{ triggerPrice: 114_999 }, { baseLots: '26' }, { accountId: 'account-b' }, { side: 'short' }, { fullPosition: true }]) {
    const changed = structuredClone(current); Object.assign(changed.orders.at(-1)!, patch);
    assert.equal(verifyLocalPhoenixTransition(before, changed, 'protection', ['position-a'], approved), false);
  }
  current.positions[0].baseLots = '99';
  assert.equal(verifyLocalPhoenixTransition(before, current, 'protection', ['position-a'], approved), false);
});
