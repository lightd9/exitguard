import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDemoPortfolio } from '../src/demo';
import { readUnifiedWorkspace, mapGmtradePortfolio, mapPhoenixPortfolio } from '../server/workspace';
import { PhoenixError, PHOENIX_PROGRAM, type PhoenixWorkspace } from '../server/phoenix';
import { analyzeWorkspace } from '../src/portfolio-health';
import type { Portfolio } from '../src/types';

const owner = '9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK';
const gmtrade = (): Portfolio => ({ ...makeDemoPortfolio(), owner, network: 'mainnet-beta', source: 'onchain', slot: 100 });
const phoenix = (): PhoenixWorkspace => ({ owner, network: 'mainnet-beta', source: 'indexed', protocol: 'Phoenix', positions: [], orders: [], accounts: [],
  updatedAt: new Date().toISOString(), slot: 200, warnings: [], capabilities: { read: true, close: false, cancel: false }, managementUrl: 'https://www.phoenix.trade/', programId: PHOENIX_PROGRAM, registered: false });

test('unified reads use two protocol sources and one shared Phoenix/Solflare snapshot', async () => {
  let phoenixCalls = 0;
  const snapshot = await readUnifiedWorkspace(owner, 'mainnet-beta', { gmtrade: async () => gmtrade(), phoenix: async () => { phoenixCalls++; return phoenix(); } });
  assert.equal(snapshot.positions.length, 3);
  assert.equal(snapshot.orders.length, 5);
  assert.equal(snapshot.integrations.length, 2);
  assert.deepEqual(snapshot.integrations[1].apps, ['phoenix', 'solflare']);
  assert.equal(phoenixCalls, 1);
  assert.equal(snapshot.integrations[1].source, 'indexer');
  assert.equal(snapshot.integrations[1].capabilities.cancel, false);
  assert.equal(snapshot.accountDiscovery, 'complete');
  assert.equal(snapshot.exposureAccounts?.filter(account => account.protocolId === 'gmtrade').length, 0);
  assert.equal(snapshot.exposureAccounts?.filter(account => account.protocolId === 'phoenix').length, 0);
  assert.equal(snapshot.positions[0].accountId, 'demo-sol');
  assert.equal(snapshot.positions[0].id, 'gmtrade:demo-sol');
  assert.match(snapshot.positions[0].manageUrl, /\/app\?view=positions&network=mainnet-beta&owner=/);
  assert.equal(analyzeWorkspace(snapshot).filter(f => f.kind === 'loose-order').length, 2);
});

test('one failed source retains successful positions but marks missing coverage', async () => {
  const snapshot = await readUnifiedWorkspace(owner, 'mainnet-beta', { gmtrade: async () => gmtrade(), phoenix: async () => { throw new Error('upstream unavailable'); } });
  assert.equal(snapshot.positions.length, 3);
  assert.equal(snapshot.integrations[1].status, 'unavailable');
  assert.equal(snapshot.integrations[1].positionsAvailable, false);
  assert.equal(snapshot.accountDiscovery, 'partial');
  assert.ok(analyzeWorkspace(snapshot).some(f => f.kind === 'data-gap' && f.protocolId === 'phoenix'));
});

test('Phoenix devnet stays unsupported instead of silently importing mainnet balances', async () => {
  const snapshot = await readUnifiedWorkspace(owner, 'devnet', { gmtrade: async () => ({ ...gmtrade(), network: 'devnet' }), phoenix: async () => { throw new PhoenixError('Mainnet only', 501); } });
  assert.equal(snapshot.network, 'devnet');
  assert.equal(snapshot.integrations[1].status, 'unsupported');
  assert.ok(snapshot.positions.every(p => p.protocolId === 'gmtrade'));
});

test('two failed scans do not become a verified empty portfolio', async () => {
  const fail = async (): Promise<never> => { throw new Error('unavailable'); };
  const snapshot = await readUnifiedWorkspace(owner, 'mainnet-beta', { gmtrade: fail, phoenix: fail });
  assert.ok(snapshot.integrations.every(i => i.status === 'unavailable' && !i.positionsAvailable && !i.ordersAvailable));
  assert.equal(snapshot.accountDiscovery, 'unknown');
  assert.equal(analyzeWorkspace(snapshot).filter(f => f.kind === 'data-gap').length, 2);
});

test('a source cannot switch the requested wallet or network', async () => {
  await assert.rejects(readUnifiedWorkspace(owner, 'mainnet-beta', { gmtrade: async () => ({ ...gmtrade(), owner: 'other-owner' }), phoenix: async () => phoenix() }), /requested owner and network/);
});

test('GMTrade live mapping refuses sample data and isolates native position identities', () => {
  assert.throws(() => mapGmtradePortfolio(makeDemoPortfolio()), /real cluster-specific/);
  const mapped = mapGmtradePortfolio(gmtrade());
  assert.ok(mapped.orders.every(o => o.id.startsWith('gmtrade:')));
  assert.ok(mapped.positions.every(p => p.linkedOrderIds.every(id => id.startsWith('gmtrade:'))));
  assert.equal(mapped.orders.find(o => o.nativeId === 'demo-orphan-tp')?.association, 'unmatched');
});


test('Phoenix account metadata keeps native margin boundaries, collateral denomination, and only sourced metrics', () => {
  const native: PhoenixWorkspace = { ...phoenix(), registered: true, accounts: [
    { id: 'phoenix:owner:0:0', subaccountIndex: 0, marginMode: 'cross', collateralUsd: 500, effectiveCollateralUsd: null, freeCollateralUsd: 420, unrealizedPnlUsd: null, health: 'healthy', positionCount: 2, spotCollaterals: [{ symbol: 'SOL', balance: '1000000000', decimals: 9 }] },
    { id: 'phoenix:owner:0:1', subaccountIndex: 1, marginMode: 'isolated', collateralUsd: 300, effectiveCollateralUsd: null, freeCollateralUsd: null, unrealizedPnlUsd: null, health: null, positionCount: 0, spotCollaterals: [] },
  ] };
  const mapped = mapPhoenixPortfolio(native);
  assert.equal(mapped.exposureAccounts.length, 2);
  const cross = mapped.exposureAccounts[0];
  assert.equal(cross.protocolId, 'phoenix'); assert.equal(cross.marginMode, 'cross'); assert.equal(cross.subaccountIndex, 0);
  assert.equal(cross.collateralSymbol, 'USDC'); assert.equal(cross.collateralUsd, 500); assert.equal(cross.collateralComplete, false);
  assert.equal(cross.freeMarginUsd, 420); assert.equal(cross.health, 'healthy'); assert.equal(cross.equityUsd, undefined);
  assert.deepEqual(cross.spotCollaterals?.[0], { symbol: 'SOL', balance: '1000000000', decimals: 9 });
  assert.equal(mapped.exposureAccounts[1].marginMode, 'isolated'); assert.equal(mapped.exposureAccounts[1].collateralComplete, true);
});
