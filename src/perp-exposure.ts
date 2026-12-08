import type { LocalPhoenixSnapshot } from '../server/phoenix-local-types';
import type { UnifiedSnapshot } from './universal-types';

/** Portfolio observation only. Account boundaries are never netted for margin/risk. */
export type ExposureProtocol = 'gmtrade' | 'phoenix' | 'solflare';
export interface NativeExposureSize {
  /** Non-negative integer count of base atoms or contracts; no Number conversion. */
  amount: string;
  decimals: number;
  unit: 'base' | 'contracts';
  /** Base units per contract, required for contract-denominated quantities. */
  contractSize?: string;
}
export type { ExposureAccountInput, ExposureCollateralInput } from './universal-types';
import type { ExposureAccountInput } from './universal-types';
export interface ExposurePositionInput {
  id: string;
  nativeId?: string;
  protocolId: ExposureProtocol;
  owner?: string;
  accountId: string;
  subaccountIndex?: number;
  marginMode?: 'cross' | 'isolated';
  market: string;
  marketToken?: string;
  underlying?: string;
  side: 'long' | 'short';
  sizeUsd: number;
  entryPrice: number | null;
  markPrice: number | null;
  updatedAt: string;
  valuationUpdatedAt?: string;
  nativeSize?: NativeExposureSize;
  /** GMTrade adapter exact base-token amount. */
  sizeInTokensRaw?: string;
  indexDecimals?: number;
  baseQuantity?: number;
  baseSize?: number;
  basePositionLotsRaw?: string;
  baseLotsDecimals?: number;
  sizeBasis?: 'mark' | 'entry';
  collateralUsd?: number | null;
  collateralSymbol?: string;
}
export interface ExposureSnapshotInput extends Omit<UnifiedSnapshot, 'positions'> {
  positions: ExposurePositionInput[];
  exposureAccounts?: ExposureAccountInput[];
  accountDiscovery?: 'complete' | 'partial' | 'unknown';
}
export interface ExposureIssue {
  code: 'unavailable-venue' | 'discovery-incomplete' | 'stale-position' | 'unknown-size' | 'missing-price' | 'stale-price' | 'price-skew' | 'derived-size' | 'duplicate-conflict' | 'account-incomplete' | 'unvalued-collateral';
  detail: string;
  positionId?: string;
  accountKey?: string;
}
export interface ExposureAmounts {
  grossLongUsd: number;
  grossShortUsd: number;
  grossTotalUsd: number;
  netUsd: number;
  valuedPositionCount: number;
  unvaluedPositionCount: number;
}
export interface ExposurePosition extends ExposurePositionInput {
  protocolId: 'gmtrade' | 'phoenix';
  accountKey: string;
  baseUnits: string | null;
  quantitySource: 'native' | 'base-units' | 'derived' | 'unknown';
  notionalUsd: number | null;
}
export interface UnderlyingExposure extends ExposureAmounts {
  underlying: string;
  valuationPriceUsd: number | null;
  valuationUpdatedAt: string | null;
  /** A read time is not represented as an oracle publication timestamp. */
  priceTimestampKind: 'source' | 'snapshot-read' | null;
  priceSource: string | null;
  positions: ExposurePosition[];
}
export interface ExposureAccount extends ExposureAmounts {
  key: string;
  protocolId: 'gmtrade' | 'phoenix';
  owner: string;
  accountId: string;
  subaccountIndex: number | null;
  marginMode: 'cross' | 'isolated' | 'unknown';
  positions: ExposurePosition[];
  collateralSymbol: string | null;
  reportedQuoteCollateralUsd: number | null;
  collateralUsd: number | null;
  collateralComplete: boolean;
  volatileCollateral: Array<{ symbol: string; baseUnits: string | null; valueUsd: number | null }>;
  equityUsd: number | null;
  freeMarginUsd: number | null;
  leverage: number | null;
  health: string | null;
}
export interface ExposureBreakdownModel extends ExposureAmounts {
  environment: string;
  updatedAt: string | null;
  sourceReadRange: { oldest: string; newest: string } | null;
  valuationWindow: { from: string; to: string; maxSkewMs: number } | null;
  underlying: UnderlyingExposure[];
  accounts: ExposureAccount[];
  issues: ExposureIssue[];
  discovery: 'complete' | 'partial' | 'unknown';
  venueCoverageComplete: boolean;
  duplicateCount: number;
  observedCollateralUsd: number;
  collateralComplete: boolean;
}

interface Decimal { value: bigint; scale: number }
const pow = (n: number) => 10n ** BigInt(n);
function decimal(value: string | number): Decimal | null {
  const match = String(value).match(/^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i);
  if (!match) return null;
  const exponent = Number(match[4] ?? 0);
  let scale = (match[3]?.length ?? 0) - exponent;
  if (!Number.isSafeInteger(exponent) || Math.abs(scale) > 100) return null;
  let coefficient = BigInt(`${match[2]}${match[3] ?? ''}`) * (match[1] === '-' ? -1n : 1n);
  if (scale < 0) { coefficient *= pow(-scale); scale = 0; }
  return { value: coefficient, scale };
}
function decimalString(amount: Decimal): string {
  const sign = amount.value < 0n ? '-' : '';
  const digits = (amount.value < 0n ? -amount.value : amount.value).toString().padStart(amount.scale + 1, '0');
  return `${sign}${amount.scale ? `${digits.slice(0, -amount.scale)}.${digits.slice(-amount.scale)}`.replace(/\.?0+$/, '') : digits}`;
}
function sum(a: Decimal, b: Decimal): Decimal {
  const scale = Math.max(a.scale, b.scale);
  return { value: a.value * pow(scale - a.scale) + b.value * pow(scale - b.scale), scale };
}
const multiply = (a: Decimal, b: Decimal): Decimal => ({ value: a.value * b.value, scale: a.scale + b.scale });
const numeric = (amount: Decimal) => Number(decimalString(amount));
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const time = (value: string | undefined) => value ? Date.parse(value) : NaN;
const canonicalProtocol = (id: ExposureProtocol): 'gmtrade' | 'phoenix' => id === 'solflare' ? 'phoenix' : id;
const canonicalId = (id: string) => id.replace(/^solflare:/, 'phoenix:');
const protocolLabel = (id: 'gmtrade' | 'phoenix') => id === 'gmtrade' ? 'GMTrade' : 'Phoenix / Solflare';
const emptyAmounts = (): ExposureAmounts => ({ grossLongUsd: 0, grossShortUsd: 0, grossTotalUsd: 0, netUsd: 0, valuedPositionCount: 0, unvaluedPositionCount: 0 });

/** Exact base-unit normalization, including large lot counts and decimal contract multipliers. */
export function normalizeExposureSize(size: NativeExposureSize): string | null {
  if (!/^\d+$/.test(size.amount) || !Number.isInteger(size.decimals) || size.decimals < -18 || size.decimals > 36 || !['base', 'contracts'].includes(size.unit)) return null;
  let amount: Decimal = { value: BigInt(size.amount), scale: Math.max(0, size.decimals) };
  if (size.decimals < 0) amount.value *= pow(-size.decimals);
  if (size.unit === 'contracts') {
    const multiplier = size.contractSize === undefined ? null : decimal(size.contractSize);
    if (!multiplier || multiplier.value <= 0n) return null;
    amount = multiply(amount, multiplier);
  }
  return decimalString(amount);
}
export function exposureUnderlying(market: string): string {
  const normalized = market.trim().toUpperCase().replace(/\s+/g, '').replace(/-?PERP(?:ETUAL)?(?=[/_:-]|$)/g, '');
  const pair = normalized.match(/^([A-Z0-9.]+)[/\-_:](?:USD|USDC|USDT)$/);
  if (pair) return pair[1];
  // Refuse to silently merge unidentified market addresses or unrelated quote pairs.
  return /^[A-Z0-9.]{1,16}$/.test(normalized) ? normalized : normalized || 'Unknown underlying';
}
function hasUsdQuote(market: string): boolean { return /[/\-_:](?:USD|USDC|USDT)$/i.test(market.replace(/\s+/g, '')); }
function quantity(position: ExposurePositionInput): Pick<ExposurePosition, 'baseUnits' | 'quantitySource'> {
  if (position.nativeSize) return { baseUnits: normalizeExposureSize(position.nativeSize), quantitySource: 'native' };
  if (position.basePositionLotsRaw !== undefined && position.baseLotsDecimals !== undefined) return { baseUnits: normalizeExposureSize({ amount: position.basePositionLotsRaw, decimals: position.baseLotsDecimals, unit: 'base' }), quantitySource: 'native' };
  if (position.sizeInTokensRaw !== undefined && position.indexDecimals !== undefined) return { baseUnits: normalizeExposureSize({ amount: position.sizeInTokensRaw, decimals: position.indexDecimals, unit: 'base' }), quantitySource: 'native' };
  const base = position.baseQuantity ?? position.baseSize;
  if (positive(base)) return { baseUnits: decimalString(decimal(base)!), quantitySource: 'base-units' };
  // GMTrade sizeUsd is fixed native USD size, entryPrice = native USD size / base tokens.
  // Phoenix fallback is only valid with an explicit notional basis from its adapter.
  const basis = canonicalProtocol(position.protocolId) === 'gmtrade' ? position.entryPrice : position.sizeBasis === 'entry' ? position.entryPrice : position.sizeBasis === 'mark' ? position.markPrice : null;
  if (positive(position.sizeUsd) && positive(basis)) return { baseUnits: decimalString(decimal(position.sizeUsd / basis)!), quantitySource: 'derived' };
  return { baseUnits: null, quantitySource: 'unknown' };
}
function accountKey(position: Pick<ExposurePositionInput, 'protocolId' | 'accountId' | 'owner' | 'subaccountIndex' | 'marginMode'>, defaultOwner: string): string {
  return JSON.stringify([canonicalProtocol(position.protocolId), position.owner ?? defaultOwner, canonicalId(position.accountId), position.subaccountIndex ?? null, position.marginMode ?? (canonicalProtocol(position.protocolId) === 'gmtrade' ? 'isolated' : 'unknown')]);
}
function totals(positions: ExposurePosition[]): ExposureAmounts {
  let long: Decimal = { value: 0n, scale: 0 }; let short: Decimal = { value: 0n, scale: 0 };
  let valuedPositionCount = 0;
  for (const position of positions) {
    if (position.notionalUsd === null) continue;
    const amount = decimal(position.notionalUsd)!;
    if (position.side === 'long') long = sum(long, amount); else short = sum(short, amount);
    valuedPositionCount++;
  }
  return { grossLongUsd: numeric(long), grossShortUsd: numeric(short), grossTotalUsd: numeric(sum(long, short)), netUsd: numeric(sum(long, { ...short, value: -short.value })), valuedPositionCount, unvaluedPositionCount: positions.length - valuedPositionCount };
}

export function buildExposureBreakdown(input: { snapshot?: ExposureSnapshotInput | null; localSnapshot?: LocalPhoenixSnapshot | null; now?: number; staleAfterMs?: number; valuationMaxSkewMs?: number }): ExposureBreakdownModel {
  const { snapshot, localSnapshot } = input;
  if (snapshot && localSnapshot) throw new Error('Choose one environment for each exposure observation.');
  // Demo prices describe a fixed sample observation, not an expiring live feed.
  // An explicit observation time still applies the same freshness checks in tests.
  const now = input.now ?? (snapshot?.source === 'demo' ? time(snapshot.updatedAt) : Date.now());
  const staleAfterMs = input.staleAfterMs ?? 120_000;
  const valuationMaxSkewMs = input.valuationMaxSkewMs ?? 30_000;
  const issues: ExposureIssue[] = [];
  const owner = localSnapshot?.owner ?? snapshot?.owner ?? '';
  const updatedAt = localSnapshot?.updatedAt ?? snapshot?.updatedAt ?? null;
  const discovery = localSnapshot ? 'complete' : snapshot?.accountDiscovery ?? 'unknown';
  const venueCoverageComplete = !!localSnapshot || !!snapshot && snapshot.integrations.length > 0 && snapshot.integrations.every(integration => integration.status === 'ready' && integration.positionsAvailable);
  const sourcePositions: ExposurePositionInput[] = localSnapshot ? localSnapshot.positions.map(position => ({ ...position, protocolId: 'phoenix', owner, nativeId: position.id, entryPrice: position.entryPrice, updatedAt: localSnapshot.updatedAt, collateralSymbol: 'USDC' })) : snapshot?.positions ?? [];
  const sourceAccounts: ExposureAccountInput[] = localSnapshot ? localSnapshot.accounts.map(account => ({ ...account, accountId: account.id, protocolId: 'phoenix', owner, collateralSymbol: 'USDC', collateralComplete: true, positionsComplete: true, updatedAt: localSnapshot.updatedAt })) : snapshot?.exposureAccounts ?? [];
  for (const integration of snapshot?.integrations ?? []) {
    if (integration.status !== 'ready' || !integration.positionsAvailable) issues.push({ code: 'unavailable-venue', detail: `${integration.name}: ${integration.message} Missing exposure is not zero exposure.` });
  }
  if (discovery !== 'complete') issues.push({ code: 'discovery-incomplete', detail: `Account discovery is ${discovery}. Totals cover observed supported positions; additional accounts or venues may exist.` });
  const isFresh = (stamp: string | undefined) => Number.isFinite(time(stamp)) && time(stamp) <= now + 30_000 && now - time(stamp) <= staleAfterMs;
  const unique = new Map<string, ExposurePosition>();
  const conflicts = new Set<string>();
  let duplicateCount = 0;
  for (const position of sourcePositions) {
    const protocolId = canonicalProtocol(position.protocolId);
    const key = accountKey(position, owner);
    const underlying = position.underlying ?? exposureUnderlying(position.market);
    // Phoenix positions are unique per account/subaccount/market, across both interfaces.
    const identity = `${key}:${protocolId === 'phoenix' ? (position.marketToken ?? position.market.trim().toUpperCase()) : canonicalId(position.nativeId ?? position.id)}`;
    const current: ExposurePosition = { ...position, protocolId, owner: position.owner ?? owner, accountKey: key, ...quantity(position), notionalUsd: null };
    const prior = unique.get(identity);
    if (!prior) { unique.set(identity, current); continue; }
    duplicateCount++;
    if (prior.baseUnits === current.baseUnits && prior.side === current.side && time(current.updatedAt) > time(prior.updatedAt)) unique.set(identity, current);
    if (prior.baseUnits !== current.baseUnits || prior.side !== current.side) {
      // A newer account observation supersedes an older alias; simultaneous conflict is excluded.
      if (time(current.updatedAt) > time(prior.updatedAt)) { unique.set(identity, current); conflicts.delete(identity); }
      else if (!(time(current.updatedAt) < time(prior.updatedAt))) conflicts.add(identity);
    }
  }
  for (const identity of conflicts) {
    const position = unique.get(identity)!;
    position.baseUnits = null; position.quantitySource = 'unknown';
    issues.push({ code: 'duplicate-conflict', positionId: position.id, detail: `${position.market}: conflicting observations for one native account were excluded from valuation.` });
  }
  const positions = [...unique.values()];
  const groups = new Map<string, ExposurePosition[]>();
  for (const position of positions) {
    const symbol = position.underlying ?? exposureUnderlying(position.market);
    groups.set(symbol, [...groups.get(symbol) ?? [], position]);
    if (!isFresh(position.updatedAt)) issues.push({ code: 'stale-position', positionId: position.id, detail: `${position.market} on ${protocolLabel(position.protocolId)}: position read is stale or its timestamp is invalid; excluded from comparable totals.` });
    if (position.baseUnits === null) issues.push({ code: 'unknown-size', positionId: position.id, detail: `${position.market}: supported base or contract units could not be normalized. Reported USD size is not substituted for current exposure.` });
    else if (position.quantitySource === 'derived') issues.push({ code: 'derived-size', positionId: position.id, detail: `${position.market}: base size is derived from the adapter's ${position.protocolId === 'gmtrade' || position.sizeBasis === 'entry' ? 'entry' : 'mark'} notional basis; displayed precision is indicative.` });
  }
  const allPriceTimes = positions.filter(position => hasUsdQuote(position.market) && positive(position.markPrice) && isFresh(position.valuationUpdatedAt ?? position.updatedAt)).map(position => time(position.valuationUpdatedAt ?? position.updatedAt));
  const valuationAsOf = allPriceTimes.length ? Math.max(...allPriceTimes) : null;
  const underlying: UnderlyingExposure[] = [];
  for (const [symbol, group] of groups) {
    const candidates = group.filter(position => hasUsdQuote(position.market) && positive(position.markPrice) && isFresh(position.valuationUpdatedAt ?? position.updatedAt)).sort((a, b) => time(b.valuationUpdatedAt ?? b.updatedAt) - time(a.valuationUpdatedAt ?? a.updatedAt));
    const selected = candidates.find(position => valuationAsOf !== null && valuationAsOf - time(position.valuationUpdatedAt ?? position.updatedAt) <= valuationMaxSkewMs);
    const valuationPriceUsd = selected?.markPrice ?? null;
    const valuationUpdatedAt = selected ? selected.valuationUpdatedAt ?? selected.updatedAt : null;
    for (const position of group) {
      if (!selected) { issues.push(candidates.length ? { code: 'price-skew', positionId: position.id, detail: `${position.market}: its fresh mark is outside the common ${valuationMaxSkewMs / 1000}-second portfolio valuation window; excluded from comparable totals rather than summed across incompatible times.` } : { code: positive(position.markPrice) ? 'stale-price' : 'missing-price', positionId: position.id, detail: `${position.market}: ${hasUsdQuote(position.market) ? 'no fresh USD mark is available' : 'quote currency is not normalized to USD'}; excluded from USD comparable totals.` }); continue; }
      if (!isFresh(position.updatedAt) || position.baseUnits === null) continue;
      const amount = multiply(decimal(position.baseUnits)!, decimal(valuationPriceUsd!)!);
      const value = numeric(amount);
      if (Number.isFinite(value) && value >= 0) position.notionalUsd = value;
      if (positive(position.markPrice) && Math.abs(time(position.valuationUpdatedAt ?? position.updatedAt) - time(valuationUpdatedAt!)) > valuationMaxSkewMs) issues.push({ code: 'price-skew', positionId: position.id, detail: `${position.market}: marks were observed at different times. Every valued ${symbol} position uses the same selected mark (${valuationUpdatedAt}); fills and liquidation rules remain venue-specific.` });
    }
    underlying.push({ underlying: symbol, valuationPriceUsd, valuationUpdatedAt, priceTimestampKind: selected ? selected.valuationUpdatedAt ? 'source' : 'snapshot-read' : null, priceSource: selected ? `${protocolLabel(selected.protocolId)} · ${selected.market}` : null, positions: group, ...totals(group) });
  }
  underlying.sort((a, b) => b.grossTotalUsd - a.grossTotalUsd || a.underlying.localeCompare(b.underlying));
  const accountInputs = new Map<string, ExposureAccountInput>();
  for (const account of sourceAccounts) {
    const key = accountKey(account, owner);
    const prior = accountInputs.get(key);
    if (!prior || time(account.updatedAt ?? updatedAt ?? undefined) > time(prior.updatedAt ?? updatedAt ?? undefined)) accountInputs.set(key, account);
    else if (prior.collateralUsd !== account.collateralUsd && time(account.updatedAt ?? updatedAt ?? undefined) === time(prior.updatedAt ?? updatedAt ?? undefined)) accountInputs.set(key, { ...prior, collateralUsd: null, collateralComplete: false, metricsComplete: false });
  }
  const accountGroups = new Map<string, ExposurePosition[]>();
  for (const position of positions) accountGroups.set(position.accountKey, [...accountGroups.get(position.accountKey) ?? [], position]);
  for (const key of accountInputs.keys()) if (!accountGroups.has(key)) accountGroups.set(key, []);
  const accounts: ExposureAccount[] = [];
  for (const [key, group] of accountGroups) {
    const record = accountInputs.get(key);
    const [protocolId, accountOwner, accountId, subaccountIndex, marginMode] = JSON.parse(key) as [ExposureAccount['protocolId'], string, string, number | null, ExposureAccount['marginMode']];
    const freshAccount = record ? isFresh(record.updatedAt ?? updatedAt ?? undefined) : group.every(position => isFresh(position.updatedAt));
    const amounts = totals(group);
    // Never reuse per-position cross collateral. A missing account record remains unknown.
    const fallback = marginMode === 'isolated' && group.length === 1 && finite(group[0].collateralUsd) ? group[0].collateralUsd : null;
    const reportedQuoteCollateralUsd = freshAccount ? finite(record?.collateralUsd) ? record.collateralUsd : record ? null : fallback : null;
    const invalidCollateral = (record?.spotCollaterals ?? []).some(asset => !/^\d+$/.test(asset.balance) || !Number.isInteger(asset.decimals) || asset.decimals < 0 || asset.decimals > 36);
    const volatileCollateral = (record?.spotCollaterals ?? []).filter(asset => /^\d+$/.test(asset.balance) && BigInt(asset.balance) > 0n).map(asset => {
      const baseUnits = normalizeExposureSize({ amount: asset.balance, decimals: asset.decimals, unit: 'base' });
      const valueUsd = baseUnits !== null && positive(asset.priceUsd) && isFresh(asset.priceUpdatedAt) ? numeric(multiply(decimal(baseUnits)!, decimal(asset.priceUsd)!)) : null;
      return { symbol: asset.symbol, baseUnits, valueUsd: valueUsd !== null && Number.isFinite(valueUsd) ? valueUsd : null };
    });
    const collateralComplete = freshAccount && !invalidCollateral && reportedQuoteCollateralUsd !== null && (record ? record.collateralComplete === true : fallback !== null) && volatileCollateral.every(asset => asset.valueUsd !== null);
    const collateralUsd = collateralComplete ? reportedQuoteCollateralUsd! + volatileCollateral.reduce((total, asset) => total + (asset.valueUsd ?? 0), 0) : null;
    const compatibleMetrics = freshAccount && !invalidCollateral && record?.metricsComplete === true && record.positionsComplete === true && amounts.unvaluedPositionCount === 0;
    const equityUsd = compatibleMetrics && finite(record?.equityUsd) ? record.equityUsd : null;
    accounts.push({ key, protocolId, owner: accountOwner, accountId, subaccountIndex, marginMode, positions: group, ...amounts,
      collateralSymbol: record?.collateralSymbol ?? (marginMode === 'isolated' && group.length === 1 ? group[0].collateralSymbol ?? null : null), reportedQuoteCollateralUsd, collateralUsd, collateralComplete, volatileCollateral,
      equityUsd, freeMarginUsd: compatibleMetrics && finite(record?.freeMarginUsd) ? record.freeMarginUsd : null,
      leverage: positive(equityUsd) ? amounts.grossTotalUsd / equityUsd : null, health: compatibleMetrics ? record?.health ?? null : null });
    if (!collateralComplete) issues.push({ code: 'account-incomplete', accountKey: key, detail: `${protocolLabel(protocolId)} ${marginMode} account ${accountId}: full account collateral or compatible margin inputs are unavailable. No position allocation or portfolio leverage is inferred.` });
    if (invalidCollateral || volatileCollateral.some(asset => asset.valueUsd === null)) issues.push({ code: 'unvalued-collateral', accountKey: key, detail: `${accountId}: volatile collateral has no fresh compatible USD valuation; it is shown separately and never added to perpetual notional.` });
  }
  const stamps = positions.map(position => time(position.updatedAt)).filter(Number.isFinite).sort((a, b) => a - b);
  return { ...totals(positions), environment: localSnapshot ? 'Localnet · private Phoenix VM · test collateral' : snapshot?.network === 'demo' ? 'Demo · sample data' : snapshot?.network === 'devnet' ? 'Devnet · test funds' : snapshot ? 'Mainnet · observed accounts' : 'No environment scanned', updatedAt,
    sourceReadRange: stamps.length ? { oldest: new Date(stamps[0]).toISOString(), newest: new Date(stamps[stamps.length - 1]).toISOString() } : null,
    valuationWindow: valuationAsOf === null ? null : { from: new Date(valuationAsOf - valuationMaxSkewMs).toISOString(), to: new Date(valuationAsOf).toISOString(), maxSkewMs: valuationMaxSkewMs },
    underlying, accounts, issues, discovery, venueCoverageComplete, duplicateCount,
    observedCollateralUsd: accounts.reduce((total, account) => total + (account.collateralUsd ?? 0), 0),
    collateralComplete: accounts.length > 0 && accounts.every(account => account.collateralComplete) && discovery === 'complete' && venueCoverageComplete };
}
