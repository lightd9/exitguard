import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeWorkspace, stopCoverage, withProtection } from '../src/portfolio-health';
import { makeUniversalDemo } from '../src/universal-demo';
import { universalInitialState } from '../src/useUniversalWorkspace';

test('universal demo counts Phoenix and Solflare as one protocol, and finds concrete management issues', () => {
  const snapshot = makeUniversalDemo();
  assert.equal(snapshot.integrations.length, 2);
  assert.deepEqual(snapshot.integrations[1].apps, ['phoenix', 'solflare']);
  assert.equal(snapshot.positions.length, 5);
  const findings = analyzeWorkspace(snapshot);
  assert.equal(findings.filter(f => f.kind === 'loose-order').length, 3);
  assert.ok(findings.some(f => f.kind === 'partial-stop' && f.protocolId === 'phoenix'));
  assert.ok(findings.some(f => f.kind === 'missing-stop' && f.protocolId === 'gmtrade'));
});

test('a detached conditional protecting current Phoenix exposure is not a loose order', () => {
  const snapshot = makeUniversalDemo();
  const order = snapshot.orders.find(o => o.id === 'phoenix:demo-sol-stop')!;
  order.association = 'unmatched'; order.orphaned = true; order.positionId = null;
  assert.ok(!analyzeWorkspace(snapshot).some(f => f.kind === 'loose-order' && f.orderIds.includes(order.id)));
});

test('a conditional attached to an unfilled parent entry is not a cleanup candidate', () => {
  const snapshot = makeUniversalDemo();
  const order = snapshot.orders.find(o => o.id === 'phoenix:demo-loose-btc')!;
  order.parentOrderId = 'resting-entry';
  assert.ok(!analyzeWorkspace(snapshot).some(f => f.kind === 'loose-order' && f.orderIds.includes(order.id)));
});

test('failed order or position reads cannot produce missing-stop or loose-order findings', () => {
  const snapshot = makeUniversalDemo();
  snapshot.integrations.forEach(i => { i.status = 'unavailable'; i.positionsAvailable = false; i.ordersAvailable = false; });
  assert.ok(withProtection(snapshot).positions.every(p => p.protection === 'unknown'));
  assert.ok(analyzeWorkspace(snapshot).every(f => f.kind === 'data-gap' || f.kind === 'concentration'));
});

test('dynamic full-position stops cover current size and overlapping stops are reviewable', () => {
  const snapshot = makeUniversalDemo();
  const position = snapshot.positions.find(p => p.id === 'phoenix:demo-sol')!;
  const stop = snapshot.orders.find(o => o.id === 'phoenix:demo-sol-stop')!;
  stop.fullPosition = true; stop.sizeUsd = 0;
  assert.equal(stopCoverage(position, snapshot.orders), position.sizeUsd);
  snapshot.orders.push({ ...stop, id: 'second-stop', fullPosition: false, sizeUsd: 1_000 });
  assert.ok(analyzeWorkspace(snapshot).some(f => f.kind === 'oversized-stop' && f.positionId === position.id));
});

test('coverage is isolated by protocol, side, and actual position association', () => {
  const snapshot = makeUniversalDemo();
  const position = snapshot.positions[0];
  const stop = snapshot.orders.find(o => o.positionId === position.id && o.kind === 'stop-loss')!;
  stop.side = stop.side === 'long' ? 'short' : 'long';
  assert.equal(stopCoverage(position, snapshot.orders), 0);
});

test('unknown native states and percentage quantities cannot become false missing-stop or frozen-order claims', () => {
  for (const field of ['statusVerified', 'coverageVerified'] as const) {
    const snapshot = makeUniversalDemo();
    const position = snapshot.positions.find(p => p.id === 'phoenix:demo-sol')!;
    const stop = snapshot.orders.find(o => o.id === 'phoenix:demo-sol-stop')!;
    stop[field] = false;
    if (field === 'statusVerified') { stop.status = 'frozen'; stop.rawStatus = 'unrecognized-state'; }
    assert.equal(withProtection(snapshot).positions.find(p => p.id === position.id)?.protection, 'unknown');
    assert.ok(analyzeWorkspace(snapshot).some(f => f.kind === 'data-gap' && f.orderIds.includes(stop.id)));
    assert.ok(!analyzeWorkspace(snapshot).some(f => f.positionId === position.id && ['missing-stop', 'partial-stop', 'frozen-order'].includes(f.kind)));
  }
});

test('an unverified native order state does not become a loose-order cleanup finding', () => {
  const snapshot = makeUniversalDemo();
  const loose = snapshot.orders.find(o => o.id === 'phoenix:demo-loose-btc')!;
  loose.statusVerified = false;
  assert.ok(!analyzeWorkspace(snapshot).some(f => f.kind === 'loose-order' && f.orderIds.includes(loose.id)));
});

test('universal public links select wallet/network without changing legacy recovery storage', () => {
  const owner = '9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK';
  assert.deepEqual(universalInitialState(`?owner=${owner}&network=devnet`, {}, {}), { owner, network: 'devnet', mode: 'live' });
  const saved = { owner, network: 'mainnet-beta' as const, mode: 'live' as const };
  assert.deepEqual(universalInitialState('?owner=invalid&network=devnet', saved), saved);
  assert.deepEqual(universalInitialState(`?owner=${owner}&owner=${owner}&network=devnet`, saved), saved);
});
