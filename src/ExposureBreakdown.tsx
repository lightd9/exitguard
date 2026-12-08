import { useEffect, useId, useMemo, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, CircleHelp, Layers3, TriangleAlert } from 'lucide-react';
import type { LocalPhoenixSnapshot } from '../server/phoenix-local-types';
import { Tabs, TabsList, TabsContent, TabsTrigger } from './components/motion/tabs';
import { buildExposureBreakdown, type ExposureAccount, type ExposureAmounts, type ExposureSnapshotInput, type UnderlyingExposure } from './perp-exposure';
import './exposure.css';

export interface ExposureBreakdownProps {
  snapshot?: ExposureSnapshotInput | null;
  localSnapshot?: LocalPhoenixSnapshot | null;
  /** Injectable observation time for deterministic tests. Live views refresh age labels. */
  now?: number;
  staleAfterMs?: number;
}
const money = (value: number | null) => value === null ? 'Unavailable' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value);
const number = (value: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 5 }).format(value);
const stamp = (value: string | null) => value ? new Date(value).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : 'Unavailable';
const protocol = (value: string) => value === 'gmtrade' ? 'GMTrade' : 'Phoenix / Solflare';
const net = (value: number) => `${money(Math.abs(value))} ${value > 0 ? 'net long' : value < 0 ? 'net short' : 'net flat'}`;
const observed = (amounts: ExposureAmounts) => amounts.valuedPositionCount > 0 || amounts.unvaluedPositionCount === 0;

function ExposureGraph({ row }: { row: UnderlyingExposure }) {
  const id = useId();
  const max = Math.max(row.grossLongUsd, row.grossShortUsd, 1);
  if (row.valuedPositionCount === 0 && row.unvaluedPositionCount > 0) return <figure className="eg-exposure-graph"><figcaption>Chart unavailable · no compatible position valuation</figcaption></figure>;
  return <figure className="eg-exposure-graph">
    <svg viewBox="0 0 340 80" role="img" aria-labelledby={id}>
      <title id={id}>{row.underlying} gross long {money(row.grossLongUsd)}, gross short {money(row.grossShortUsd)}. {net(row.netUsd)}.</title>
      <line x1="50" y1="8" x2="50" y2="65" className="eg-exposure-axis" />
      <text x="0" y="25">Long</text><rect x="51" y="12" width={row.grossLongUsd / max * 280} height="16" rx="3" className="eg-exposure-bar-long" />
      <text x="0" y="56">Short</text><rect x="51" y="43" width={row.grossShortUsd / max * 280} height="16" rx="3" className="eg-exposure-bar-short" />
      <text x="49" y="78" textAnchor="middle">$0</text><text x="331" y="78" textAnchor="end">{money(max)}</text>
    </svg>
    <figcaption>Same USD scale · direction shown separately</figcaption>
  </figure>;
}
function UnderlyingCard({ row }: { row: UnderlyingExposure }) {
  return <article className="eg-exposure-underlying" aria-label={`${row.underlying} exposure`}>
    <div className="eg-exposure-card-heading"><div><h3>{row.underlying}</h3><p>{row.positions.length} position{row.positions.length === 1 ? '' : 's'} · {new Set(row.positions.map(position => position.accountKey)).size} separate account scope{new Set(row.positions.map(position => position.accountKey)).size === 1 ? '' : 's'}</p></div><span className={`eg-exposure-net ${row.netUsd > 0 ? 'is-long' : row.netUsd < 0 ? 'is-short' : ''}`}>{observed(row) ? net(row.netUsd) : 'Valuation unavailable'}</span></div>
    <div className="eg-exposure-underlying-body"><ExposureGraph row={row} /><dl className="eg-exposure-measures"><div><dt>Gross long</dt><dd>{observed(row) ? money(row.grossLongUsd) : 'Unavailable'}</dd></div><div><dt>Gross short</dt><dd>{observed(row) ? money(row.grossShortUsd) : 'Unavailable'}</dd></div><div><dt>Gross total</dt><dd>{observed(row) ? money(row.grossTotalUsd) : 'Unavailable'}</dd></div></dl></div>
    <p className="eg-exposure-valuation">Common price: <strong>{money(row.valuationPriceUsd)}</strong> · {stamp(row.valuationUpdatedAt)} · {row.priceTimestampKind === 'source' ? 'source timestamp' : row.priceTimestampKind === 'snapshot-read' ? 'snapshot read time; price publication time unavailable' : 'no fresh price'}{row.priceSource && <span>Source: {row.priceSource}</span>}</p>
    {row.unvaluedPositionCount > 0 && <p className="eg-exposure-warning"><TriangleAlert size={14} aria-hidden="true" />{row.unvaluedPositionCount} position{row.unvaluedPositionCount === 1 ? '' : 's'} excluded from this valuation. See data limits below.</p>}
    <details className="eg-exposure-details"><summary>Position contributions and account scopes</summary><ul>{row.positions.map(position => <li key={`${position.accountKey}:${position.id}`}><div><strong>{protocol(position.protocolId)} · {position.side === 'long' ? 'Long' : 'Short'}</strong><span>{position.baseUnits ?? 'Unknown'} {row.underlying} base units{position.quantitySource === 'derived' ? ' · derived estimate' : position.quantitySource === 'native' ? ' · normalized native units' : ''}</span><code>{position.accountId}</code><span>{position.marginMode ?? (position.protocolId === 'gmtrade' ? 'isolated' : 'unknown')} margin{position.subaccountIndex === undefined ? '' : ` · subaccount ${position.subaccountIndex}`}</span></div><strong>{money(position.notionalUsd)}</strong></li>)}</ul></details>
  </article>;
}
function AccountCard({ account }: { account: ExposureAccount }) {
  return <article className="eg-exposure-account" aria-label={`${protocol(account.protocolId)} ${account.marginMode} account`}>
    <div className="eg-exposure-card-heading"><div><h3>{protocol(account.protocolId)}</h3><p>{account.marginMode === 'unknown' ? 'Margin scope unavailable' : `${account.marginMode === 'cross' ? 'Cross' : 'Isolated'} margin`}{account.subaccountIndex === null ? '' : ` · subaccount ${account.subaccountIndex}`}</p></div><span className="eg-exposure-scope"><Layers3 size={13} aria-hidden="true" />Separate risk scope</span></div>
    <dl className="eg-exposure-identities"><div><dt>Owner</dt><dd><code>{account.owner}</code></dd></div><div><dt>Account</dt><dd><code>{account.accountId}</code></dd></div></dl>
    <dl className="eg-exposure-account-values"><div><dt>Gross observed notional</dt><dd>{observed(account) ? money(account.grossTotalUsd) : 'Unavailable'}</dd></div><div><dt>Signed directional net</dt><dd>{observed(account) ? net(account.netUsd) : 'Unavailable'}</dd></div><div><dt>Account collateral</dt><dd>{money(account.collateralUsd)}<small>{account.collateralSymbol ?? 'Denomination unavailable'}{account.marginMode === 'cross' ? ' · counted once' : ''}</small></dd></div><div><dt>Equity</dt><dd>{money(account.equityUsd)}</dd></div><div><dt>Free margin</dt><dd>{money(account.freeMarginUsd)}</dd></div><div><dt>Gross leverage / equity</dt><dd>{account.leverage === null ? 'Unavailable' : `${number(account.leverage)}×`}</dd></div><div><dt>Account health</dt><dd>{account.health ?? 'Unavailable'}</dd></div></dl>
    {!account.collateralComplete && account.reportedQuoteCollateralUsd !== null && <p className="eg-exposure-small">Reported quote collateral: {money(account.reportedQuoteCollateralUsd)} {account.collateralSymbol ?? ''}. Complete collateral valuation is unavailable.</p>}
    {account.volatileCollateral.length > 0 && <div className="eg-exposure-collateral"><h4>Spot collateral · separate from perpetual exposure</h4><ul>{account.volatileCollateral.map((asset, index) => <li key={`${asset.symbol}:${index}`}><span>{asset.baseUnits ?? 'Unknown'} {asset.symbol}</span><strong>{money(asset.valueUsd)}</strong></li>)}</ul></div>}
    <p className="eg-exposure-small">{account.marginMode === 'cross' ? 'Positions in this account share collateral. No collateral is allocated to individual positions.' : account.marginMode === 'isolated' ? 'This isolated account keeps its own collateral and liquidation rules.' : 'Margin scope is unknown. Cross-account collateral and liquidation risk cannot be combined.'} Opposing exposure in another account does not reduce this account’s liquidation risk.</p>
  </article>;
}

/** Read-only observation. No trading action or interface filter changes native account identity. */
export default function ExposureBreakdown({ snapshot, localSnapshot, now, staleAfterMs }: ExposureBreakdownProps) {
  const [clock, setClock] = useState(Date.now);
  const [view, setView] = useState<'underlying' | 'accounts'>('underlying');
  const isDemo = snapshot?.source === 'demo';
  useEffect(() => { if (now !== undefined || isDemo) return; setClock(Date.now()); const timer = setInterval(() => setClock(Date.now()), 15_000); return () => clearInterval(timer); }, [now, isDemo]);
  const model = useMemo(() => buildExposureBreakdown({ snapshot, localSnapshot, now: now ?? (isDemo ? undefined : clock), staleAfterMs }), [snapshot, localSnapshot, now, clock, staleAfterMs, isDemo]);
  const hasSnapshot = !!snapshot || !!localSnapshot;
  const usable = hasSnapshot && observed(model) && (model.valuedPositionCount > 0 || model.venueCoverageComplete);
  const uniqueIssues = [...new Map(model.issues.map(issue => [`${issue.code}:${issue.detail}`, issue])).values()];
  const expired = uniqueIssues.some(issue => issue.code === 'stale-position' || issue.code === 'stale-price');
  return <section className="eg-exposure" aria-label="Perpetual portfolio exposure">
    {!hasSnapshot ? <div className="ug-panel eg-exposure-empty"><Layers3 size={26} aria-hidden="true" /><h3>No portfolio observation yet</h3><p>Connect or inspect a wallet, or choose Demo or Local test, to view supported perpetual exposure.</p></div> : <>
      <div className="eg-exposure-totals" aria-label="Observed exposure totals"><article><span><ArrowUpRight size={14} aria-hidden="true" />Gross long</span><strong>{usable ? money(model.grossLongUsd) : 'Unavailable'}</strong><p>All valued long positions</p></article><article><span><ArrowDownLeft size={14} aria-hidden="true" />Gross short</span><strong>{usable ? money(model.grossShortUsd) : 'Unavailable'}</strong><p>All valued short positions</p></article><article><span>Gross total</span><strong>{usable ? money(model.grossTotalUsd) : 'Unavailable'}</strong><p>{model.valuedPositionCount} valued · {model.unvaluedPositionCount} excluded</p></article><article><span>Signed net</span><strong>{usable ? `${model.netUsd > 0 ? '+' : model.netUsd < 0 ? '−' : ''}${money(Math.abs(model.netUsd))}` : 'Unavailable'}</strong><p>{model.netUsd > 0 ? 'Net long' : model.netUsd < 0 ? 'Net short' : 'Net flat'} · directional observation</p></article></div>
      <div className="eg-exposure-notice"><CircleHelp size={16} aria-hidden="true" /><div><div className="eg-exposure-notice-heading"><strong>{expired ? 'Observation needs refreshing' : model.venueCoverageComplete && model.discovery === 'complete' && model.unvaluedPositionCount === 0 ? 'Observed supported accounts' : 'Partial portfolio observation'}</strong><span className="eg-exposure-environment">{model.environment}</span></div>{expired && <p role="status">Some account or price reads have expired. Refresh the accounts to restore comparable totals; unavailable values are excluded.</p>}<p>{model.sourceReadRange ? `Position reads ${stamp(model.sourceReadRange.oldest)}${model.sourceReadRange.oldest === model.sourceReadRange.newest ? '' : ` – ${stamp(model.sourceReadRange.newest)}`}. ` : ''}{model.valuationWindow ? `Common portfolio mark window: ${stamp(model.valuationWindow.from)} – ${stamp(model.valuationWindow.to)}. ` : ''}The selected USD price is applied consistently within each underlying; this is an indicative snapshot, not a simultaneous executable quote. Phoenix and Solflare share one native account source{model.duplicateCount ? `; ${model.duplicateCount} repeated observation${model.duplicateCount === 1 ? '' : 's'} counted once` : ''}.</p><p>Net exposure does not merge accounts, collateral, margin, or liquidation risk. Open orders are excluded until filled. Volatile collateral is shown separately.</p></div></div>
      <Tabs value={view} onValueChange={setView} variant="underline" className="eg-exposure-tabs"><TabsList aria-label="Exposure grouping"><TabsTrigger value="underlying">By underlying<span className="ug-count">{model.underlying.length}</span></TabsTrigger><TabsTrigger value="accounts">By account<span className="ug-count">{model.accounts.length}</span></TabsTrigger></TabsList><TabsContent value="underlying"><div className="eg-exposure-underlyings">{model.underlying.map(row => <UnderlyingCard key={row.underlying} row={row} />)}</div>{model.underlying.length === 0 && <div className="ug-panel eg-exposure-empty"><Layers3 size={26} aria-hidden="true" /><h3>{model.venueCoverageComplete ? 'No observed open positions' : 'Position data unavailable'}</h3><p>{model.venueCoverageComplete ? 'No perpetual notional was found in this observation. Account discovery and venue limits still apply.' : 'An unavailable venue is not treated as an empty account.'}</p></div>}</TabsContent><TabsContent value="accounts"><div className="eg-exposure-accounts">{model.accounts.map(account => <AccountCard key={account.key} account={account} />)}</div>{model.accounts.length === 0 && <div className="ug-panel eg-exposure-empty"><h3>No account details observed</h3><p>Account collateral and margin are unavailable until a compatible account snapshot is read.</p></div>}</TabsContent></Tabs>
      <details className="eg-exposure-limits" open={model.unvaluedPositionCount > 0}><summary><TriangleAlert size={15} aria-hidden="true" />Data limits and valuation methods{uniqueIssues.length ? ` (${uniqueIssues.length})` : ''}</summary><p>Freshness limit: {Math.round((staleAfterMs ?? 120_000) / 1000)} seconds. Marks must also lie within 30 seconds of the latest observed portfolio mark. Stale positions and missing, stale, or incompatible common prices are excluded from comparable totals. Derived quantities and reported mark prices are indicative. Price publication timestamps are identified separately from snapshot read times.</p><p>Account discovery: {model.discovery}. Venue position coverage: {model.venueCoverageComplete ? 'available for every scanned supported integration' : 'incomplete'}. {model.collateralComplete ? `Complete observed account collateral: ${money(model.observedCollateralUsd)}, counted once per account.` : 'A complete portfolio collateral value and portfolio leverage are unavailable.'}</p>{uniqueIssues.length > 0 && <ul>{uniqueIssues.map((issue, index) => <li key={`${issue.code}:${index}`}>{issue.detail}</li>)}</ul>}</details>
    </>}
  </section>;
}

