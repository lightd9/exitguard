import test from 'node:test';
import assert from 'node:assert/strict';
import { buildExposureBreakdown, exposureUnderlying, normalizeExposureSize, type ExposureAccountInput, type ExposurePositionInput, type ExposureSnapshotInput } from '../src/perp-exposure';
import { makeDemoPortfolio } from '../src/demo';
import type { LocalPhoenixSnapshot } from '../server/phoenix-local-types';

const updatedAt = '2026-12-07T16:00:00.000Z';
const now = Date.parse(updatedAt);
const position = (overrides: Partial<ExposurePositionInput> = {}): ExposurePositionInput => ({ id: 'p1', nativeId: 'p1', accountId: 'phoenix:owner:0:0', protocolId: 'phoenix', marginMode: 'cross', subaccountIndex: 0, market: 'SOL/USD', side: 'long', sizeUsd: 1500, markPrice: 150, entryPrice: 140, baseSize: 10, updatedAt, ...overrides });
const account = (overrides: Partial<ExposureAccountInput> = {}): ExposureAccountInput => ({ protocolId: 'phoenix', accountId: 'phoenix:owner:0:0', marginMode: 'cross', subaccountIndex: 0, collateralSymbol: 'USDC', collateralUsd: 500, collateralComplete: true, updatedAt, ...overrides });
const snapshot = (positions: ExposurePositionInput[], exposureAccounts?: ExposureAccountInput[]): ExposureSnapshotInput => ({ owner: 'owner', network: 'mainnet-beta', source: 'live', positions, orders: [], updatedAt, accountDiscovery: 'complete', exposureAccounts,
  integrations: [{ protocolId: 'phoenix', name: 'Phoenix', apps: ['phoenix', 'solflare'], status: 'ready', source: 'indexer', positionsAvailable: true, ordersAvailable: true, updatedAt, slot: 10, message: 'Read account state', warnings: [], capabilities: { read: true, close: false, cancel: false, editProtection: false }, manageUrl: 'https://www.phoenix.trade/' }] });
const build = (positions: ExposurePositionInput[], accounts?: ExposureAccountInput[]) => buildExposureBreakdown({ snapshot: snapshot(positions, accounts), now });

test('exact native base/contract normalization never rounds integer lots before scaling', () => {
  assert.equal(normalizeExposureSize({ amount: '9007199254740993', decimals: 9, unit: 'base' }), '9007199.254740993');
  assert.equal(normalizeExposureSize({ amount: '123456789', decimals: 3, unit: 'contracts', contractSize: '0.00001' }), '1.23456789');
  assert.equal(normalizeExposureSize({ amount: '123', decimals: -2, unit: 'base' }), '12300');
  assert.equal(normalizeExposureSize({ amount: '10', decimals: 0, unit: 'contracts' }), null);
  assert.equal(normalizeExposureSize({ amount: '-10', decimals: 0, unit: 'base' }), null);
  assert.equal(normalizeExposureSize({ amount: '1.3', decimals: 3, unit: 'base' }), null);
  assert.equal(normalizeExposureSize({ amount: '10', decimals: 37, unit: 'base' }), null);
});

test('SOL acceptance: 1500 long plus 900 short is 2400 gross and 600 net long, preserving two accounts', () => {
  const model = build([position(), position({ id: 'p2', accountId: 'phoenix:owner:0:1', subaccountIndex: 1, marginMode: 'isolated', baseSize: 6, sizeUsd: 900, side: 'short' })]);
  assert.equal(model.grossLongUsd, 1500);
  assert.equal(model.grossShortUsd, 900);
  assert.equal(model.grossTotalUsd, 2400);
  assert.equal(model.netUsd, 600);
  assert.equal(model.accounts.length, 2);
  assert.equal(model.accounts.find(account => account.marginMode === 'cross')?.netUsd, 1500);
  assert.equal(model.accounts.find(account => account.marginMode === 'isolated')?.netUsd, -900);
  assert.equal(model.collateralComplete, false);
});

test('all positions for one underlying use a selected common mark, never opposing venue notional marks', () => {
  const older = '2026-12-07T15:59:20.000Z';
  const model = build([position({ markPrice: 100, updatedAt: older, baseSize: 10, sizeUsd: 1000 }), position({ id: 'p2', accountId: 'other', subaccountIndex: 1, marginMode: 'isolated', side: 'short', markPrice: 150, baseSize: 6, sizeUsd: 900 })]);
  assert.equal(model.netUsd, 600);
  assert.equal(model.grossTotalUsd, 2400);
  assert.equal(model.underlying[0].valuationPriceUsd, 150);
  assert.equal(model.underlying[0].priceTimestampKind, 'snapshot-read');
  assert.ok(model.issues.some(issue => issue.code === 'price-skew'));
});

test('GM native USD size is normalized using entry basis then marked, rather than misreported as current notional', () => {
  const model = build([position({ protocolId: 'gmtrade', accountId: 'gm-position', baseSize: undefined, sizeUsd: 1000, entryPrice: 100, markPrice: 150, marginMode: 'isolated', subaccountIndex: undefined })]);
  assert.equal(model.grossLongUsd, 1500);
  assert.equal(model.underlying[0].positions[0].baseUnits, '10');
  assert.ok(model.issues.some(issue => issue.code === 'derived-size'));
});

test('contract denomination honors its multiplier before common USD valuation', () => {
  const model = build([position({ baseSize: undefined, nativeSize: { amount: '123456789', decimals: 3, unit: 'contracts', contractSize: '0.00001' }, markPrice: 100 })]);
  assert.equal(model.underlying[0].positions[0].baseUnits, '1.23456789');
  assert.equal(model.grossTotalUsd, 123.456789);
});

test('Phoenix/Solflare aliases are counted once, with account subaccounts kept distinct', () => {
  const model = build([position(), position({ id: 'solflare:p1', nativeId: 'solflare:p1', protocolId: 'solflare', accountId: 'solflare:owner:0:0' }), position({ id: 'isolated', accountId: 'phoenix:owner:0:1', subaccountIndex: 1, marginMode: 'isolated' })]);
  assert.equal(model.duplicateCount, 1);
  assert.equal(model.valuedPositionCount, 2);
  assert.equal(model.accounts.length, 2);
  assert.equal(model.grossTotalUsd, 3000);
});

test('same native account with two owners or two protocols never merges risk scopes', () => {
  const model = build([position(), position({ id: 'otherowner', owner: 'owner2' }), position({ id: 'gm', nativeId: 'gm', protocolId: 'gmtrade' })]);
  assert.equal(model.accounts.length, 3);
  assert.equal(model.grossTotalUsd, 4500);
});

test('conflicting simultaneous aliases are excluded; newer native state supersedes older alias', () => {
  const conflict = position({ id: 'alias', baseSize: 8 });
  const excluded = build([position(), conflict]);
  assert.equal(excluded.valuedPositionCount, 0);
  assert.equal(excluded.unvaluedPositionCount, 1);
  assert.ok(excluded.issues.some(issue => issue.code === 'duplicate-conflict'));
  const newer = build([position({ updatedAt: '2026-12-07T15:59:59.000Z' }), conflict]);
  assert.equal(newer.grossTotalUsd, 1200);
  assert.equal(newer.underlying[0].positions[0].baseUnits, '8');
});

test('cross account collateral is counted once across markets and never copied from positions', () => {
  const model = build([position({ collateralUsd: 1000 }), position({ id: 'eth', market: 'ETH/USD', baseSize: 1, markPrice: 3000, collateralUsd: 1000 })], [account(), account({ protocolId: 'solflare', accountId: 'solflare:owner:0:0' })]);
  assert.equal(model.accounts.length, 1);
  assert.equal(model.observedCollateralUsd, 500);
  assert.equal(model.accounts[0].collateralUsd, 500);
  assert.equal(model.accounts[0].positions.length, 2);
  assert.equal(model.collateralComplete, true);
  const missing = build([position({ collateralUsd: 1000 })]);
  assert.equal(missing.accounts[0].collateralUsd, null);
  assert.equal(missing.observedCollateralUsd, 0);
});

test('metrics and account leverage require complete compatible sourced inputs', () => {
  const source = account({ equityUsd: 300, freeMarginUsd: 100, health: 'Healthy', metricsComplete: true, positionsComplete: true });
  const good = build([position()], [source]).accounts[0];
  assert.equal(good.equityUsd, 300); assert.equal(good.freeMarginUsd, 100); assert.equal(good.health, 'Healthy'); assert.equal(good.leverage, 5);
  for (const incomplete of [account({ ...source, positionsComplete: false }), account({ ...source, metricsComplete: false }), account({ ...source, equityUsd: undefined })]) {
    const row = build([position()], [incomplete]).accounts[0];
    assert.equal(row.leverage, null);
  }
  const unknownPrice = build([position({ markPrice: null })], [source]).accounts[0];
  assert.equal(unknownPrice.equityUsd, null); assert.equal(unknownPrice.health, null);
});

test('volatile collateral stays outside perpetual notional and missing valuations stay unknown', () => {
  const source = account({ spotCollaterals: [{ symbol: 'SOL', balance: '2000000000', decimals: 9, priceUsd: 150, priceUpdatedAt: updatedAt }] });
  const model = build([position()], [source]);
  assert.equal(model.grossTotalUsd, 1500);
  assert.equal(model.accounts[0].collateralUsd, 800);
  assert.equal(model.accounts[0].volatileCollateral[0].baseUnits, '2');
  const unknown = build([position()], [account({ spotCollaterals: [{ symbol: 'SOL', balance: '2000000000', decimals: 9 }] })]);
  assert.equal(unknown.accounts[0].reportedQuoteCollateralUsd, 500);
  assert.equal(unknown.accounts[0].collateralUsd, null);
  assert.ok(unknown.issues.some(issue => issue.code === 'unvalued-collateral'));
});

test('stale/unknown prices and incomplete discovery do not become complete zero exposure', () => {
  const stale = build([position({ updatedAt: '2026-12-07T15:50:00.000Z' })]);
  assert.equal(stale.valuedPositionCount, 0); assert.equal(stale.unvaluedPositionCount, 1);
  assert.ok(stale.issues.some(issue => issue.code === 'stale-position'));
  assert.ok(stale.issues.some(issue => issue.code === 'stale-price'));
  const source = snapshot([position({ baseSize: undefined, nativeSize: { amount: '1', decimals: 0, unit: 'contracts' } })]);
  source.accountDiscovery = 'unknown'; source.integrations[0].status = 'unavailable'; source.integrations[0].positionsAvailable = false;
  const unknown = buildExposureBreakdown({ snapshot: source, now });
  assert.equal(unknown.valuedPositionCount, 0); assert.equal(unknown.unvaluedPositionCount, 1); assert.equal(unknown.venueCoverageComplete, false);
  assert.ok(unknown.issues.some(issue => issue.code === 'unknown-size'));
  assert.ok(unknown.issues.some(issue => issue.code === 'unavailable-venue'));
  assert.ok(unknown.issues.some(issue => issue.code === 'discovery-incomplete'));
});

test('native local adapter retains localnet labeling and counts cross collateral once including flat accounts', () => {
  const local: LocalPhoenixSnapshot = { owner: 'local-owner', network: 'localnet', runtime: 'litesvm', programId: 'program', slot: 3, revision: 1, updatedAt, positions: [{ id: 'localp', market: 'SOL/USD', symbol: 'SOL', side: 'short', marginMode: 'cross', accountId: 'cross', subaccountIndex: 0, assetId: 1, baseQuantity: 6, baseLots: '6000000', sizeUsd: 900, collateralUsd: null, entryPrice: 160, markPrice: 150, pnlUsd: 60, linkedOrderIds: [], protection: 'unprotected' }], orders: [], accounts: [{ id: 'cross', subaccountIndex: 0, marginMode: 'cross', collateralUsd: 1000 }, { id: 'flat', subaccountIndex: 1, marginMode: 'isolated', collateralUsd: 100 }] };
  const model = buildExposureBreakdown({ localSnapshot: local, now });
  assert.equal(model.grossShortUsd, 900); assert.equal(model.netUsd, -900);
  assert.equal(model.accounts.length, 2); assert.equal(model.observedCollateralUsd, 1100);
  assert.match(model.environment, /Localnet.*private Phoenix VM/);
  assert.equal(model.discovery, 'complete');
  assert.throws(() => buildExposureBreakdown({ snapshot: snapshot([]), localSnapshot: local, now }), /Choose one environment/);
});

test('underlying normalization joins supported pair variants without silently joining unrelated quotes', () => {
  assert.equal(exposureUnderlying('SOL/USD'), 'SOL'); assert.equal(exposureUnderlying('SOL / USD'), 'SOL'); assert.equal(exposureUnderlying('SOL-PERP/USD'), 'SOL'); assert.equal(exposureUnderlying('sol-perp'), 'SOL'); assert.equal(exposureUnderlying('SOL-USDC'), 'SOL');
  assert.equal(exposureUnderlying('SOL/BTC'), 'SOL/BTC');
});


test('GM adapter exact base tokens take precedence over rounded USD display and entry basis', () => {
  const model = build([position({ protocolId: 'gmtrade', accountId: 'gm', marginMode: 'isolated', baseSize: undefined, sizeUsd: 1000, entryPrice: 33.33333333333, markPrice: 150, sizeInTokensRaw: '10123456789', indexDecimals: 9 })]);
  assert.equal(model.underlying[0].positions[0].baseUnits, '10.123456789');
  assert.equal(model.underlying[0].positions[0].quantitySource, 'native');
  assert.equal(model.grossLongUsd, 1518.51851835);
});

test('malformed collateral cannot be silently dropped from a complete account valuation', () => {
  const model = build([position()], [account({ spotCollaterals: [{ symbol: 'SOL', balance: 'malformed', decimals: 9 }], equityUsd: 500, metricsComplete: true, positionsComplete: true })]);
  assert.equal(model.accounts[0].collateralComplete, false);
  assert.equal(model.accounts[0].leverage, null);
  assert.equal(model.accounts[0].collateralUsd, null);
});


test('portfolio total excludes an underlying outside its common mark time window', () => {
  const model = build([position(), position({ id: 'eth', market: 'ETH/USD', markPrice: 3000, baseSize: 1, valuationUpdatedAt: '2026-12-07T15:59:10.000Z' })]);
  assert.equal(model.grossTotalUsd, 1500);
  assert.equal(model.unvaluedPositionCount, 1);
  assert.equal(model.underlying.find(row => row.underlying === 'ETH')?.valuationPriceUsd, null);
  assert.equal(model.valuationWindow?.maxSkewMs, 30000);
  assert.ok(model.issues.some(issue => issue.code === 'price-skew' && /portfolio valuation window/.test(issue.detail)));
});


test('non-USD quoted contracts are not treated as USD notional', () => {
  const model = build([position({ market: 'SOL/BTC', markPrice: 0.002, baseSize: 10 })]);
  assert.equal(model.valuedPositionCount, 0);
  assert.equal(model.underlying[0].valuationPriceUsd, null);
  assert.ok(model.issues.some(issue => /quote currency is not normalized/.test(issue.detail)));
});

test('one account can hold separate contracts for the same base without alias-colliding', () => {
  const model = build([position({ id: 'sol-usd', marketToken: 'market-usd' }), position({ id: 'sol-usdc', marketToken: 'market-usdc', market: 'SOL/USDC', sizeUsd: 1500, baseSize: 10 })]);
  assert.equal(model.duplicateCount, 0);
  assert.equal(model.underlying[0].positions.length, 2);
  assert.equal(model.grossTotalUsd, 3000);
});


test('demo snapshot contains supported USD exposure with account collateral kept scoped', async () => {
  const { makeUniversalDemo } = await import('../src/universal-demo');
  const sample = makeUniversalDemo();
  const model = buildExposureBreakdown({ snapshot: sample as never, now: Date.now() });
  assert.equal(model.valuedPositionCount, 5);
  assert.equal(model.unvaluedPositionCount, 0);
  assert.equal(model.accounts.length, 5);
  assert.equal(model.accounts.filter(item => item.marginMode === 'cross').length, 1);
  assert.ok(model.collateralComplete);
  assert.ok(model.underlying.some(row => row.underlying === 'SOL'));
});

test('demo keeps its sample valuation while the equivalent expired live observation stays excluded', () => {
  const old = new Date(Date.now() - 600_000).toISOString();
  const source = snapshot([position({ updatedAt: old })], [account({ updatedAt: old })]);
  source.updatedAt = old;
  const live = buildExposureBreakdown({ snapshot: source });
  assert.equal(live.valuedPositionCount, 0);
  assert.ok(live.issues.some(issue => issue.code === 'stale-position'));

  const sample = { ...source, source: 'demo' as const, network: 'demo' as const };
  const demo = buildExposureBreakdown({ snapshot: sample });
  assert.equal(demo.grossTotalUsd, 1500);
  assert.equal(demo.valuedPositionCount, 1);
  assert.equal(demo.observedCollateralUsd, 500);
  assert.equal(demo.issues.some(issue => issue.code === 'stale-position'), false);
  assert.equal(buildExposureBreakdown({ snapshot: sample, now: Date.parse(old) + 120_001 }).valuedPositionCount, 0);
});

test('demo adapter refreshes retained sample rows into one current observation', async () => {
  const { makeUniversalDemo } = await import('../src/universal-demo');
  const retained = makeDemoPortfolio();
  const sample = makeUniversalDemo({ ...retained, updatedAt: '2020-01-01T00:00:00.000Z', positions: retained.positions.map(position => ({ ...position, updatedAt: '2020-01-01T00:00:00.000Z' })) });
  const model = buildExposureBreakdown({ snapshot: sample });
  assert.ok(model.valuedPositionCount > 0);
  assert.equal(model.issues.some(issue => issue.code === 'stale-position'), false);
});
