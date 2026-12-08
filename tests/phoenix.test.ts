import test from 'node:test';
import assert from 'node:assert/strict';
import { PHOENIX_API, PHOENIX_PROGRAM, PhoenixError, normalizePhoenixWorkspace, readPhoenixWorkspace } from '../server/phoenix';

const owner = '9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK';
const other = '11111111111111111111111111111111';
const now = Date.parse('2026-12-07T18:00:00Z');
const emptyTriggers = () => ({ takeProfitTriggers: [], stopLossTriggers: [], conditionalTakeProfitTriggers: [], conditionalStopLossTriggers: [] });
const entry = () => ({ orderSequenceNumber: '7', side: 'bid', orderType: 'limit', priceTicks: '10000', priceUsd: '100', sizeRemainingLots: '100', reduceOnly: false, status: 'active' });
const trigger = (id = 'tp-1', conditional = false, side = 'ask') => ({
  [conditional ? 'conditionalTakeProfitId' : 'takeProfitId']: id, status: 'active',
  trigger: { triggerPriceTicks: '15000', executionPriceTicks: '14900', side, kind: 'ioc',
    ...(conditional ? { attachedOrderSequenceNumber: null as string | null, maxSizeLots: '100', fillableSizeLots: '100', filledSizeLots: '0', usePercent: false, percent: 0 } : {}) },
});
const position = (lots = '100') => ({ symbol: 'SOL', basePositionLots: lots, entryPriceTicks: '10000', ...emptyTriggers() });
const account = (index = 0) => ({ subaccountIndex: index, collateral: '20000000', positions: [position()], orders: [], triggers: [] });
const state = (accounts: unknown[] = [account()]) => ({ authority: owner, traderPdaIndex: 0, slot: 123, snapshot: { version: 1, subaccounts: accounts } });
const exchange = () => ({ exchange: { programId: PHOENIX_PROGRAM }, markets: [{ symbol: 'SOL', marketPubkey: other, tickSize: 100, baseLotsDecimals: 2 }] });
const prices = (timestamp = now) => ({ markets: [{ symbol: 'SOL', mark_price: 120, timestamp_ms: String(timestamp) }] });

test('Phoenix mainnet positions normalize lots, ticks, PnL and shared cross collateral', () => {
  const result = normalizePhoenixWorkspace(owner, state(), exchange(), prices(), now);
  assert.equal(result.positions[0].sizeUsd, 120);
  assert.equal(result.positions[0].baseSize, 1);
  assert.equal(result.positions[0].owner, owner);
  assert.equal(result.positions[0].basePositionLotsRaw, '100');
  assert.equal(result.positions[0].baseLotsDecimals, 2);
  assert.equal(result.positions[0].valuationUpdatedAt, new Date(now).toISOString());
  assert.equal(result.positions[0].entryPrice, 100);
  assert.equal(result.positions[0].pnlUsd, 20);
  assert.equal(result.positions[0].collateralUsd, null);
  assert.equal(result.accounts[0].collateralUsd, 20);
  assert.equal(result.source, 'indexed');
  assert.deepEqual(result.capabilities, { read: true, close: false, cancel: false });
});

test('Phoenix isolated and cross accounts have distinct IDs and are never duplicated as Solflare positions', () => {
  const result = normalizePhoenixWorkspace(owner, state([account(0), account(1)]), exchange(), prices(), now);
  assert.equal(result.positions.length, 2);
  assert.notEqual(result.positions[0].id, result.positions[1].id);
  assert.equal(result.positions[1].marginMode, 'isolated');
  assert.equal(result.positions[1].collateralUsd, 20);
});

test('Phoenix native collateral is retained without falsely labeling all collateral as USDC', () => {
  const a = { ...account(1), spotCollaterals: [{ symbol: 'SOL', balance: '1000000000', decimals: 9 }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  assert.equal(result.positions[0].collateralUsd, null);
  assert.equal(result.positions[0].collateralSymbol, 'Mixed collateral');
  assert.equal(result.accounts[0].spotCollaterals[0].balance, '1000000000');
  assert.ok(result.warnings.some(w => w.toLowerCase().includes('non-usdc')));
});

test('Phoenix mirrored triggers are counted once and full-position stops follow current exposure', () => {
  const protection = { stopLossId: 'sl-1', trigger: { triggerPriceTicks: '9000', side: 'ask', kind: 'ioc' }, status: 'active' };
  const a = { ...account(), positions: [{ ...position(), stopLossTriggers: [protection] }], triggers: [{ symbol: 'SOL', ...emptyTriggers(), stopLossTriggers: [protection] }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  assert.equal(result.orders.length, 1);
  assert.equal(result.orders[0].orphaned, false);
  assert.equal(result.orders[0].positionId, result.positions[0].id);
  assert.equal(result.orders[0].sizeUsd, result.positions[0].sizeUsd);
  assert.equal(result.orders[0].fullPosition, true);
  assert.equal(result.orders[0].reduceOnly, true);
  assert.equal(result.orders[0].rawStatus, 'active');
  assert.equal(result.orders[0].statusVerified, true);
  assert.equal(result.orders[0].coverageVerified, true);
  assert.equal(result.orders[0].triggerPrice, 90);
});

test('Phoenix detached conditional with current exposure is not a loose trigger', () => {
  const a = { ...account(), triggers: [{ symbol: 'SOL', ...emptyTriggers(), conditionalTakeProfitTriggers: [trigger('ctp-1', true)] }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  assert.equal(result.orders[0].orphaned, false);
  assert.equal(result.orders[0].association, 'position');
  assert.equal(result.orders[0].fullPosition, false);
});

test('Phoenix conditional awaiting its resting parent entry is not falsely marked loose', () => {
  const t = trigger('ctp-1', true); t.trigger.attachedOrderSequenceNumber = '7';
  const a = { ...account(), positions: [], orders: [{ symbol: 'SOL', orders: [entry()] }],
    triggers: [{ symbol: 'SOL', ...emptyTriggers(), conditionalTakeProfitTriggers: [t] }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  const conditional = result.orders.find(o => o.kind === 'take-profit')!;
  assert.equal(conditional.orphaned, false);
  assert.equal(conditional.association, 'parent-order');
  assert.equal(conditional.parentOrderId, result.orders.find(o => o.kind === 'limit')!.id);
});

test('Phoenix flat-market triggers become review candidates only, not auto-cancel instructions', () => {
  const a = { ...account(), positions: [], triggers: [{ symbol: 'SOL', ...emptyTriggers(), takeProfitTriggers: [trigger()] }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  assert.equal(result.orders[0].orphaned, true);
  assert.equal(result.orders[0].association, 'unmatched');
  assert.equal(result.orders[0].reviewOnly, true);
  assert.equal(result.orders[0].positionId, null);
  assert.equal(result.capabilities.cancel, false);
});

test('Phoenix mismatched-side trigger is unknown while any exposure remains, not automatically loose', () => {
  const a = { ...account(), triggers: [{ symbol: 'SOL', ...emptyTriggers(), takeProfitTriggers: [trigger('tp-short', false, 'bid')] }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  assert.equal(result.orders[0].association, 'unknown');
  assert.equal(result.orders[0].orphaned, false);
  assert.equal(result.orders[0].positionId, null);
});

test('Phoenix stale prices fall back explicitly to entry exposure without inventing PnL', () => {
  const result = normalizePhoenixWorkspace(owner, state(), exchange(), prices(now - 180_000), now);
  assert.equal(result.positions[0].markPrice, null);
  assert.equal(result.positions[0].pnlUsd, null);
  assert.equal(result.positions[0].sizeUsd, 100);
  assert.equal(result.positions[0].sizeBasis, 'entry');
  assert.ok(result.warnings.some(w => w.includes('fresh Phoenix mark price')));
});

test('Phoenix percentage conditional sizing does not overstate protection', () => {
  const t = trigger('ctp-percent', true); t.trigger.usePercent = true; t.trigger.percent = 100;
  const a = { ...account(), triggers: [{ symbol: 'SOL', ...emptyTriggers(), conditionalTakeProfitTriggers: [t] }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  assert.equal(result.orders[0].sizeUsd, 0);
  assert.equal(result.orders[0].coverageVerified, false);
  assert.ok(result.warnings.some(w => w.includes('Percentage-based')));
});

test('Phoenix unknown wire statuses are retained as unverified rather than asserted frozen', () => {
  const t = trigger(); t.status = 'awaiting_activation';
  const o = entry(); o.status = 'venue_new_state';
  const a = { ...account(), orders: [{ symbol: 'SOL', orders: [o] }], triggers: [{ symbol: 'SOL', ...emptyTriggers(), takeProfitTriggers: [t] }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  assert.equal(result.orders.length, 2);
  assert.deepEqual(result.orders.map(order => order.rawStatus), ['venue_new_state', 'awaiting_activation']);
  assert.ok(result.orders.every(order => order.statusVerified === false));
  assert.ok(result.warnings.some(warning => warning.includes('states are unrecognized')));
});

test('Phoenix explicitly frozen wire status is verified, and closed statuses stay excluded', () => {
  const frozen = trigger('tp-frozen'); frozen.status = 'frozen';
  const closed = trigger('tp-closed'); closed.status = 'cancelled';
  const a = { ...account(), triggers: [{ symbol: 'SOL', ...emptyTriggers(), takeProfitTriggers: [frozen, closed] }] };
  const result = normalizePhoenixWorkspace(owner, state([a]), exchange(), prices(), now);
  assert.equal(result.orders.length, 1);
  assert.equal(result.orders[0].status, 'frozen');
  assert.equal(result.orders[0].rawStatus, 'frozen');
  assert.equal(result.orders[0].statusVerified, true);
});

test('Phoenix incomplete, mismatched, unknown-program and duplicate snapshots fail closed', () => {
  assert.throws(() => normalizePhoenixWorkspace(owner, { ...state(), authority: other }, exchange(), prices(), now), /different wallet/);
  assert.throws(() => normalizePhoenixWorkspace(owner, state([{ ...account(), triggers: null }]), exchange(), prices(), now), /incomplete/);
  assert.throws(() => normalizePhoenixWorkspace(owner, state(), { ...exchange(), exchange: { programId: other } }, prices(), now), /incomplete/);
  assert.throws(() => normalizePhoenixWorkspace(owner, state([account(), account()]), exchange(), prices(), now), /duplicate subaccounts/);
  assert.throws(() => normalizePhoenixWorkspace(owner, state(), { ...exchange(), markets: [] }, prices(), now), /metadata is missing/);
});

test('Phoenix registered empty snapshots are distinguished from missing registrations', () => {
  const unregistered = normalizePhoenixWorkspace(owner, state([]), exchange(), prices(), now);
  const empty = normalizePhoenixWorkspace(owner, state([{ ...account(), positions: [] }]), exchange(), prices(), now);
  assert.equal(unregistered.registered, false);
  assert.equal(empty.registered, true);
  assert.equal(unregistered.positions.length, 0);
  const omittedEmptyCollections = normalizePhoenixWorkspace(owner, state([{ subaccountIndex: 0, collateral: '1000000' }]), exchange(), prices(), now);
  assert.equal(omittedEmptyCollections.registered, true);
  assert.equal(omittedEmptyCollections.orders.length, 0);
});

test('Phoenix devnet is explicitly unsupported without making mainnet requests', async () => {
  let calls = 0;
  await assert.rejects(() => readPhoenixWorkspace(owner, 'devnet', { fetchImpl: (async () => { calls++; throw new Error('unexpected'); }) as typeof fetch }), (e: unknown) => e instanceof PhoenixError && e.status === 501);
  assert.equal(calls, 0);
});

test('Phoenix transport uses documented public routes and preserves API failures', async () => {
  const requested: string[] = [];
  const fetchImpl = (async (url: string | URL | Request) => {
    const u = String(url); requested.push(u);
    return new Response(JSON.stringify(u.includes('/trader/state/') ? state() : u.endsWith('/snapshot') ? exchange() : prices()), { status: 200 });
  }) as typeof fetch;
  const result = await readPhoenixWorkspace(owner, 'mainnet-beta', { fetchImpl, now });
  assert.equal(result.positions.length, 1);
  assert.ok(requested.every(u => u.startsWith(PHOENIX_API + '/')));
  assert.ok(requested.includes(`${PHOENIX_API}/v1/trader/state/${owner}?traderPdaIndex=0`));
  await assert.rejects(() => readPhoenixWorkspace(owner, 'mainnet-beta', { fetchImpl: (async () => new Response('{}', { status: 429 })) as typeof fetch }), /rate-limited/);
});
