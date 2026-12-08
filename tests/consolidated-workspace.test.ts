import test from 'node:test';
import assert from 'node:assert/strict';
import { consolidatedWorkspaceState, cleanupReviewOrders, verifiedReceipt } from '../src/useExitGuard';
import { mergeGmtradeSnapshot } from '../src/useUniversalWorkspace';
import { makeDemoPortfolio } from '../src/demo';
import { makeUniversalDemo } from '../src/universal-demo';
import { makeSession } from '../src/workflow';
import type { Portfolio } from '../src/types';
import type { GmManagementJournal } from '../src/gm-management';

const owner = '9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK';
const other = '11111111111111111111111111111111';
const live = (slot = 101): Portfolio => ({ ...makeDemoPortfolio(), owner, network: 'devnet', source: 'onchain', slot,
  updatedAt: '2026-12-07T16:00:01.000Z' });
const combined = () => {
  const snapshot = makeUniversalDemo();
  snapshot.owner = owner; snapshot.network = 'devnet'; snapshot.source = 'live';
  const gm = snapshot.integrations.find(integration => integration.protocolId === 'gmtrade')!;
  gm.source = 'onchain'; gm.slot = 100; gm.updatedAt = '2026-12-07T16:00:00.000Z';
  return snapshot;
};

test('single workspace migrates the dashboard scope as watch-only and honors explicit links', () => {
  const saved = { mode: 'demo' as const, network: 'mainnet-beta' as const, demo: makeDemoPortfolio() };
  const universal = { mode: 'live', network: 'devnet', owner };
  assert.deepEqual(consolidatedWorkspaceState(saved, universal, ''), { ...saved, mode: 'live', network: 'devnet', owner });
  assert.deepEqual(consolidatedWorkspaceState(saved, universal, '?mode=demo'), { ...saved, network: 'devnet', owner });
  const explicit = consolidatedWorkspaceState(saved, universal, `?network=mainnet-beta&owner=${other}&canSign=true`);
  assert.equal(explicit.owner, other); assert.equal(explicit.network, 'mainnet-beta'); assert.equal(explicit.mode, 'live');
  assert.equal('canSign' in explicit, false);
});

test('consolidation cannot replace a pending workflow, setup, or receipt recovery', () => {
  const session = makeSession({ owner: other, network: 'mainnet-beta', kind: 'close', positionId: 'original-position', market: 'SOL/USD', initialSizeUsd: 5, orderIds: [] });
  const saved = { mode: 'live' as const, network: 'mainnet-beta' as const, owner: other, session };
  const universal = { mode: 'live', network: 'devnet', owner };
  assert.equal(consolidatedWorkspaceState(saved, universal, '?mode=demo'), saved);
  const completed = { ...saved, session: { ...session, stage: 'complete' as const } };
  assert.equal(consolidatedWorkspaceState(completed, universal, ''), completed);
  const pending = { mode: 'live' as const, network: 'mainnet-beta' as const, owner: other,
    setupSubmissions: { original: [{ owner: other, network: 'mainnet-beta' as const, kind: 'close' as const,
      targetId: 'original-position', signature: 'setup-signature', signedTransactionBase64: 'setup-bytes' }] } };
  assert.equal(consolidatedWorkspaceState(pending, universal, `?network=devnet&owner=${owner}`), pending);
});

test('completed receipt remains available after migrating a new dashboard scope', () => {
  const session = { ...makeSession({ owner, network: 'devnet', kind: 'cleanup', positionId: null, market: 'Unmatched protection orders', initialSizeUsd: 0, orderIds: [] }), stage: 'complete' as const };
  const receipt = verifiedReceipt(session, { ...live(), positions: [], orders: [] });
  const migrated = consolidatedWorkspaceState({ mode: 'live', network: 'devnet', owner, session, receipt }, { mode: 'demo', owner: null }, '');
  assert.equal(migrated.session, undefined); assert.equal(migrated.receipt, receipt); assert.equal(migrated.owner, undefined); assert.equal(migrated.mode, 'demo');
});

test('a signed management request retains its original scope across dashboard and link changes', () => {
  const pending: GmManagementJournal = { id: 'saved-reduction', input: { owner, network: 'devnet', kind: 'reduce', targetId: 'position' },
    submission: { signature: 'saved-signature', planToken: 'opaque-proof' }, setupSubmissions: [], phase: 'error', error: 'Relay interrupted', createdAt: '' };
  const restored = consolidatedWorkspaceState({ mode: 'demo' }, { mode: 'live', network: 'mainnet-beta', owner: other }, `?network=mainnet-beta&owner=${other}`, pending);
  assert.equal(restored.mode, 'live'); assert.equal(restored.network, 'devnet'); assert.equal(restored.owner, owner);
  assert.equal('canSign' in restored, false, 'Restoring scope alone must never authorize a signer');
  const complete = consolidatedWorkspaceState({}, {}, `?network=mainnet-beta&owner=${other}`, { ...pending, phase: 'verified' });
  assert.equal(complete.owner, other); assert.equal(complete.network, 'mainnet-beta');
});

test('universal demo consumes the same GMTrade state as exit and cleanup actions', () => {
  const base = makeDemoPortfolio();
  base.positions = base.positions.filter(position => position.id !== 'demo-sol');
  base.orders = base.orders.filter(order => order.positionId !== 'demo-sol' && order.id !== 'demo-orphan-tp');
  const snapshot = makeUniversalDemo(base);
  assert.equal(snapshot.positions.length, 4);
  assert.equal(snapshot.positions.some(position => position.id === 'gmtrade:demo-sol'), false);
  assert.equal(snapshot.orders.some(order => order.id === 'gmtrade:demo-sol-sl'), false);
  assert.equal(snapshot.orders.some(order => order.id === 'gmtrade:demo-orphan-sl'), true);
  assert.equal(snapshot.positions.filter(position => position.protocolId === 'phoenix').length, 2);
  assert.throws(() => makeUniversalDemo(live()), /requires a sample portfolio/);
});

test('fresh workflow state replaces stale GMTrade rows while preserving Phoenix data', () => {
  const snapshot = combined();
  const portfolio = live(); portfolio.positions = []; portfolio.orders = [];
  const merged = mergeGmtradeSnapshot(snapshot, portfolio);
  assert.equal(merged.positions.filter(position => position.protocolId === 'gmtrade').length, 0);
  assert.equal(merged.orders.filter(order => order.protocolId === 'gmtrade').length, 0);
  assert.deepEqual(merged.positions, snapshot.positions.filter(position => position.protocolId === 'phoenix'));
  assert.deepEqual(merged.orders, snapshot.orders.filter(order => order.protocolId === 'phoenix'));
  assert.equal(merged.integrations.find(integration => integration.protocolId === 'gmtrade')!.slot, 101);
});

test('other owners, networks, sample portfolios, and stale slots cannot overwrite live workspace data', () => {
  const snapshot = combined();
  for (const portfolio of [null, makeDemoPortfolio(), { ...live(), owner: other }, { ...live(), network: 'mainnet-beta' as const }, live(99), { ...live(), slot: null }]) {
    assert.equal(mergeGmtradeSnapshot(snapshot, portfolio), snapshot);
  }
  const mapped = mergeGmtradeSnapshot(snapshot, live());
  assert.ok(mapped.positions.find(position => position.protocolId === 'gmtrade')!.manageUrl.startsWith('/app?'));
});

test('same-slot and slotless snapshots use read time to reject stale GMTrade state', () => {
  const snapshot = combined();
  const old = { ...live(100), updatedAt: '2026-12-07T15:59:59.000Z' };
  assert.equal(mergeGmtradeSnapshot(snapshot, old), snapshot);
  snapshot.integrations[0].slot = null;
  assert.equal(mergeGmtradeSnapshot(snapshot, old), snapshot);
  assert.notEqual(mergeGmtradeSnapshot(snapshot, live()), snapshot);
});

test('zero-exposure initialized accounts do not become open positions in the merged view', () => {
  const portfolio = live(); portfolio.positions[0].sizeUsd = 0;
  const merged = mergeGmtradeSnapshot(combined(), portfolio);
  assert.equal(merged.positions.some(position => position.id === 'gmtrade:demo-sol'), false);
});

test('scoped cleanup accepts only the exact reviewed loose protection orders', () => {
  const portfolio = makeDemoPortfolio();
  assert.deepEqual(cleanupReviewOrders(portfolio).map(order => order.id), ['demo-orphan-tp', 'demo-orphan-sl']);
  assert.deepEqual(cleanupReviewOrders(portfolio, ['demo-orphan-sl']).map(order => order.id), ['demo-orphan-sl']);
  assert.deepEqual(cleanupReviewOrders(portfolio, []), []);
  for (const ids of [['demo-sol-sl'], ['missing-order'], ['demo-orphan-sl', 'demo-orphan-sl']]) {
    assert.throws(() => cleanupReviewOrders(portfolio, ids), /changed/);
  }
});
