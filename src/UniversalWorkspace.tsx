import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronDown, ChartNoAxesCombined, CircleHelp, ExternalLink, History, Layers3, LayoutDashboard, ListChecks, RefreshCw, ScanLine, Search, CircleCheck, TriangleAlert, Wallet, X } from 'lucide-react';
import { MotionConfig, motion, useReducedMotion } from 'motion/react';
import Brand from './Brand';
import DimensionalIcon from './DimensionalIcon';
import ProtectionStatus from './ProtectionStatus';
import PhoenixLocalWorkspace from './PhoenixLocalWorkspace';
import { Tabs, TabsList, TabsTrigger } from './components/motion/tabs';
import { useUniversalWorkspace } from './useUniversalWorkspace';
import { useExitGuard } from './useExitGuard';
import { Receipt, WalletModal, WorkflowModal } from './GmtradeWorkflow';
import { WorkspaceSelect } from './WorkspaceControls';
import { useDialogDismiss } from './dialogDismiss';
import ExposureBreakdown from './ExposureBreakdown';
import GmManagementDialog, { readGmManagementHistory } from './GmManagementDialog';
import { usd20Decimal, type GmManagementReceipt } from './gm-management';
import { TooltipProvider } from './components/motion/tooltip';
import type { HealthFinding, IntegrationState, ManagedOrder, ManagedPosition, UniversalController, VenueId } from './universal-types';
import type { Network } from './types';
import './styles.css';
import './universal.css';

type View = 'overview' | 'positions' | 'orders' | 'health' | 'exposure' | 'receipts';
const money = (value: number | null, decimals = 2) => value === null || !Number.isFinite(value) ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: decimals, minimumFractionDigits: decimals }).format(value);
const compact = (value: number | null) => money(value, 0);
const price = (value: number | null) => money(value, value !== null && value < 10 ? 4 : 2);
const short = (value: string) => value.length > 15 ? `${value.slice(0, 5)}…${value.slice(-4)}` : value;
const kind = (value: string) => value.replace(/[-_]/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
const protection = { protected: 'SL covered', partial: 'Partial SL', unprotected: 'No stop loss', unknown: 'Coverage unknown' };
const orderSizeCaption = (order: ManagedOrder, compactSize = false) => order.coverageVerified === false ? 'Size needs venue review' : order.fullPosition ? 'Full position at execution' : `${compactSize ? compact(order.sizeUsd) : money(order.sizeUsd)} size`;
const views: { id: View; label: string; icon: typeof LayoutDashboard }[] = [{ id: 'overview', label: 'Overview', icon: LayoutDashboard }, { id: 'positions', label: 'Positions', icon: Layers3 }, { id: 'orders', label: 'Open orders', icon: ListChecks }, { id: 'health', label: 'Health', icon: CircleCheck }, { id: 'exposure', label: 'Exposure', icon: ChartNoAxesCombined }, { id: 'receipts', label: 'Exit receipts', icon: History }];
const venues: { id: VenueId | 'all'; label: string }[] = [{ id: 'all', label: 'All apps' }, { id: 'gmtrade', label: 'GMTrade' }, { id: 'phoenix', label: 'Phoenix Trade' }, { id: 'solflare', label: 'Solflare Perps' }];
const matchesProtocol = (protocolId: string, venue: VenueId | 'all') => venue === 'all' || protocolId === (venue === 'solflare' ? 'phoenix' : venue);
const matchesVenue = (item: { protocolId: string; marginMode?: 'cross' | 'isolated' }, venue: VenueId | 'all') => matchesProtocol(item.protocolId, venue) && (venue !== 'solflare' || item.marginMode === 'isolated');
const positionVenue = (position: ManagedPosition) => position.protocolId === 'phoenix' && position.marginMode === 'cross' ? 'Phoenix · Cross margin' : position.protocolId === 'phoenix' && position.marginMode === 'isolated' ? 'Phoenix / Solflare · Isolated margin' : position.venueLabel;

function writeScope(url: URL, scope: Pick<UniversalController, 'mode' | 'owner' | 'network'>) {
  if (scope.mode === 'demo') {
    url.searchParams.set('mode', 'demo'); url.searchParams.delete('owner'); url.searchParams.delete('network');
  } else {
    url.searchParams.delete('mode');
    if (scope.owner) { url.searchParams.set('owner', scope.owner); url.searchParams.set('network', scope.network); }
    else { url.searchParams.delete('owner'); url.searchParams.delete('network'); }
  }
}

function LinkAction({ href, children, primary = false }: { href: string; children: ReactNode; primary?: boolean }) {
  const external = /^https?:\/\//.test(href);
  return <a className={`ug-button ${primary ? 'ug-button-primary' : 'ug-button-secondary'}`} href={href} {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}>{children}{external ? <ArrowUpRight size={15} aria-hidden="true" /> : <ArrowRight size={15} aria-hidden="true" />}</a>;
}

function AppIcon({ id }: { id: VenueId }) {
  const label = id === 'gmtrade' ? 'gmtrade' : id === 'solflare' ? 'solflare' : 'phoenix';
  return <span className={`ug-app-icon ug-app-${id}`}><img src={`/images/${label}-logo.svg`} alt="" width="23" height="23" /></span>;
}

function IntegrationCard({ integration, positions, orders, onManage, onSwitchNetwork, busy, hasOwner, loading, isolatedOnly = false }: { integration: IntegrationState; positions: ManagedPosition[]; orders: ManagedOrder[]; onManage: () => void; onSwitchNetwork: () => void; busy: boolean; hasOwner: boolean; loading: boolean; isolatedOnly?: boolean }) {
  const ready = integration.status === 'ready';
  const manageUrl = isolatedOnly ? 'https://app.solflare.com/' : integration.manageUrl;
  const mainnetOnly = integration.protocolId === 'phoenix' && integration.status === 'unsupported';
  const pending = integration.status === 'not-scanned' && hasOwner && loading;
  const labels = { ready: integration.source === 'demo' ? 'Demo data' : 'Available', unsupported: mainnetOnly ? 'Mainnet only' : 'Unsupported network', unavailable: 'Data unavailable', 'not-scanned': pending ? 'Loading…' : 'Not scanned' };
  const message = integration.status === 'not-scanned' && hasOwner ? pending ? 'Reading this wallet on the selected network.' : 'This wallet is still selected. Refresh to read this integration.' : integration.message;
  return <article className={`ug-integration ug-integration-${integration.status}`} aria-label={`${integration.name} integration`}>
    <div className="ug-integration-top"><div className="ug-integration-brand"><div className="ug-app-stack"><AppIcon id={integration.protocolId} />{integration.apps.includes('solflare') && <AppIcon id="solflare" />}</div><div><h3>{isolatedOnly ? 'Solflare Perps / Phoenix' : integration.protocolId === 'phoenix' ? 'Phoenix + Solflare Perps' : integration.name}</h3><span>{isolatedOnly ? 'Isolated accounts only · counted once' : integration.protocolId === 'phoenix' ? 'Shared Phoenix accounts · counted once' : 'GMTrade protocol'}</span></div></div><span className={`ug-status ug-status-${integration.status}`}><span aria-hidden="true" />{labels[integration.status]}</span></div>
    <p className="ug-integration-message">{mainnetOnly ? 'ExitGuard reads Phoenix and Solflare Perps on Mainnet. Switch networks to inspect the same wallet there.' : isolatedOnly && ready ? 'Showing Phoenix isolated accounts supported by Solflare. Cross-margin accounts are excluded from this view.' : message}</p>
    {!mainnetOnly && <div className="ug-integration-data"><span><strong>{ready && integration.positionsAvailable ? positions.length : pending ? 'Loading…' : 'Unavailable'}</strong> positions</span><span><strong>{ready && integration.ordersAvailable ? orders.length : pending ? 'Loading…' : 'Unavailable'}</strong> orders</span><span className="ug-source">{integration.source === 'onchain' ? 'On-chain RPC' : integration.source === 'indexer' ? 'Phoenix indexer' : integration.source === 'demo' ? 'Sample data' : 'No verified snapshot'}</span></div>}
    <div className="ug-integration-bottom">{!mainnetOnly && <span>{ready && integration.capabilities.close && integration.capabilities.cancel ? 'Exits and cleanup in ExitGuard' : 'Manage actions on the venue'}</span>}{mainnetOnly ? <button className="ug-text-button" disabled={busy} onClick={onSwitchNetwork}>Switch to Mainnet<ArrowRight size={12} aria-hidden="true" /></button> : integration.protocolId === 'gmtrade' ? <button className="ug-text-button" onClick={onManage}>View positions<ArrowRight size={12} aria-hidden="true" /></button> : <a href={manageUrl} {...(/^https?:/.test(manageUrl) ? { target: '_blank', rel: 'noreferrer' } : {})}>{isolatedOnly ? 'Open Solflare' : 'Open Phoenix'}<ExternalLink size={12} aria-hidden="true" /></a>}</div>
    {integration.warnings.length > 0 && <details className="ug-integration-notes"><summary>{integration.warnings.length} data note{integration.warnings.length === 1 ? '' : 's'}</summary>{integration.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</details>}
  </article>;
}

function VenueEmptyState({ type, hasOwner, available, loading, mainnetOnly, busy, onConnect, onSwitchNetwork, onRefresh }: {
  type: 'positions' | 'orders' | 'health'; hasOwner: boolean; available: boolean; loading: boolean; mainnetOnly: boolean; busy: boolean;
  onConnect: () => void; onSwitchNetwork: () => void; onRefresh: () => void;
}) {
  const Icon = type === 'health' ? CircleCheck : type === 'orders' ? ListChecks : Layers3;
  const title = !hasOwner ? type === 'health' ? 'Your health checks start with a wallet' : type === 'positions' ? 'No portfolio loaded' : 'No orders loaded'
    : available ? type === 'health' ? 'No findings in available data' : `No ${type} in available data`
    : mainnetOnly ? 'Mainnet only' : loading ? 'Loading venue data' : 'Venue data unavailable';
  const description = !hasOwner ? 'Connect or inspect an address to check positions and trigger orders.'
    : available ? type === 'health' ? 'No issues found in the available positions and orders.' : `No open ${type} were returned by the available sources.`
    : mainnetOnly ? 'This integration reads Phoenix and Solflare on Mainnet. Switch networks to inspect the same wallet.'
    : loading ? 'Reading this wallet on the selected network.' : 'Your wallet is still selected. Refresh to try reading this venue again.';
  return <div className={`ug-empty ${type === 'health' ? 'ug-small-empty' : ''}`} role="status"><Icon size={26} aria-hidden="true" /><h3>{title}</h3><p>{description}</p>
    {!hasOwner ? <button className="ug-button ug-button-secondary" onClick={onConnect}>Connect or inspect wallet<Wallet size={15} aria-hidden="true" /></button>
      : !available && mainnetOnly ? <button className="ug-button ug-button-secondary" disabled={busy} onClick={onSwitchNetwork}>Switch to Mainnet<ArrowRight size={14} aria-hidden="true" /></button>
      : !available && !loading && <button className="ug-button ug-button-secondary" disabled={busy} onClick={onRefresh}>Retry scan<RefreshCw size={14} aria-hidden="true" /></button>}
  </div>;
}

function Finding({ finding, onInspect, onShowPositions, onGmtradeAction, onManagePosition }: { finding: HealthFinding; onInspect: (id: string) => void; onShowPositions: () => void; onGmtradeAction: (finding: HealthFinding) => void; onManagePosition: (id: string) => void }) {
  const icon = finding.kind === 'loose-order' ? finding.title.includes('take-profit') ? 'take-profit' : 'stop-loss' : 'warning';
  const protectionFinding = ['missing-stop', 'partial-stop', 'oversized-stop'].includes(finding.kind);
  const action = finding.positionId && finding.protocolId === 'gmtrade' && protectionFinding ? <button className="ug-text-button" onClick={() => onManagePosition(finding.positionId!)}>Manage protection<ArrowRight size={13} aria-hidden="true" /></button>
    : finding.positionId ? <button className="ug-text-button" onClick={() => onInspect(finding.positionId!)}>Inspect position<ArrowRight size={13} aria-hidden="true" /></button>
    : finding.protocolId === 'gmtrade' ? <button className="ug-text-button" onClick={() => onGmtradeAction(finding)}>{finding.actionLabel}<ArrowRight size={13} aria-hidden="true" /></button>
    : finding.actionUrl && <a className="ug-text-button" href={finding.actionUrl} onClick={event => { if (finding.actionUrl === '#workspace-positions') { event.preventDefault(); onShowPositions(); } }} {...(/^https?:/.test(finding.actionUrl) ? { target: '_blank', rel: 'noreferrer' } : {})}>{finding.actionLabel}<ArrowUpRight size={13} aria-hidden="true" /></a>;
  return <article className={`ug-finding ug-finding-${finding.severity}`}><span className="ug-finding-icon"><DimensionalIcon kind={icon} /></span><div className="ug-finding-copy"><div><h3>{finding.title}</h3><span className="ug-small-tag">{finding.protocolId === 'gmtrade' ? 'GMTrade' : finding.protocolId === 'phoenix' ? 'Phoenix' : 'Portfolio'}</span></div><details className="ug-finding-details"><summary>Details</summary><p>{finding.detail}</p></details></div><div className="ug-finding-actions">{action}</div></article>;
}

function Inspector({ position, orders, mode, onReview, onManage, actionDisabled, canSign, signingUnavailableReason }: { position: ManagedPosition | null; orders: ManagedOrder[]; mode: UniversalController['mode']; onReview: (position: ManagedPosition) => void; onManage: (position: ManagedPosition) => void; actionDisabled: boolean; canSign: boolean; signingUnavailableReason?: string | null }) {
  if (!position) return <aside className="ug-panel ug-inspector ug-inspector-empty"><span className="ug-empty-icon"><ScanLine size={27} aria-hidden="true" /></span><h2>Your position, in context.</h2><p>Select a position to inspect its exposure, stop coverage, and linked orders.</p></aside>;
  const linked = orders.filter(order => order.protocolId === position.protocolId && order.positionId === position.id && order.association === 'matched');
  const leverage = position.collateralUsd && position.collateralUsd > 0 ? position.sizeUsd / position.collateralUsd : null;
  return <aside className="ug-panel ug-inspector" aria-label="Position inspector"><div className="ug-panel-eyebrow"><span>POSITION INSPECTOR</span><span>{mode === 'demo' ? 'Sample position' : position.protocolId === 'gmtrade' ? 'On-chain data' : 'Indexer data'}</span></div><div className="ug-inspector-heading"><div><h2>{position.market}</h2><span className={`ug-side ug-side-${position.side}`}>{kind(position.side)}{leverage !== null ? ` · ${leverage.toFixed(1)}×` : ''}</span></div><AppIcon id={position.protocolId} /></div><span className="ug-venue-line">{positionVenue(position)}</span><ProtectionStatus value={position.protection} /><dl className="ug-inspector-metrics"><div><dt>Position size</dt><dd>{money(position.sizeUsd)}</dd></div><div><dt>Collateral</dt><dd>{money(position.collateralUsd)}</dd></div><div><dt>Entry price</dt><dd>{price(position.entryPrice)}</dd></div><div><dt>Mark price</dt><dd>{price(position.markPrice)}</dd></div><div><dt>Est. liquidation</dt><dd>{price(position.liquidationPrice)}</dd></div><div><dt>Unrealized PnL</dt><dd className={position.pnlUsd === null ? '' : position.pnlUsd >= 0 ? 'ug-positive' : 'ug-negative'}>{position.pnlUsd !== null && position.pnlUsd > 0 ? '+' : ''}{money(position.pnlUsd)}</dd></div></dl><div className="ug-section-mini"><h3>Linked orders</h3><span>{linked.length}</span></div><div className="ug-linked-list">{linked.length ? linked.map(order => <div className="ug-linked-order" key={order.id}><span className={`order-direction-icon ${order.kind === 'stop-loss' ? 'stop' : 'take'}`}><DimensionalIcon kind={order.kind === 'stop-loss' ? 'stop-loss' : 'take-profit'} /></span><div className="ug-linked-copy"><strong>{kind(order.kind)}</strong><span>{orderSizeCaption(order, true)}{order.reduceOnly ? ' · reduce-only' : ''}</span></div><strong>{price(order.triggerPrice)}</strong></div>) : <p>{position.protection === 'unknown' ? 'Linked orders could not be fully read.' : 'No linked protection orders found.'}</p>}</div><div className="ug-account-id"><span>Trading account</span><code title={position.accountId}>{short(position.accountId)}</code></div><div className="ug-inspector-actions">{position.protocolId === 'gmtrade' ? <><button className="ug-button ug-button-primary review-exit-button" disabled={actionDisabled} onClick={() => onReview(position)}>{mode === 'demo' ? 'Try a complete exit' : 'Review exit'}<ArrowRight size={15} aria-hidden="true" /></button><button className="ug-button ug-button-secondary" disabled={actionDisabled} onClick={() => onManage(position)}>Reduce / manage TP-SL<ArrowRight size={15} aria-hidden="true" /></button></> : <LinkAction href={position.manageUrl} primary>Open Phoenix</LinkAction>}{position.protocolId === 'phoenix' && position.marginMode === 'isolated' && <LinkAction href="https://app.solflare.com/">Open Solflare Perps</LinkAction>}</div><p className="ug-action-hint">{position.protocolId === 'gmtrade' ? mode === 'demo' ? 'Simulated workflow · no real transactions' : canSign ? 'Review here. Your wallet signs every action.' : signingUnavailableReason ?? 'Connect the position owner’s wallet to sign.' : 'Phoenix actions open on the venue. ExitGuard does not sign or execute these actions here.'}</p></aside>;
}

export default function UniversalWorkspace() {
  const reduceMotion = useReducedMotion();
  const g = useExitGuard();
  const c = useUniversalWorkspace(g);
  const [localEnvironment, setLocalEnvironmentState] = useState(() => new URLSearchParams(window.location.search).get('environment') === 'local');
  const [localOwner, setLocalOwner] = useState<string | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const environmentRef = useRef(localEnvironment); environmentRef.current = localEnvironment;
  const localBusyRef = useRef(localBusy); localBusyRef.current = localBusy;
  const publicBusyRef = useRef(g.busy); publicBusyRef.current = g.busy;
  const setLocalEnvironment = (next: boolean) => {
    if (localBusy || g.busy || (next && g.phase !== 'idle' && g.phase !== 'complete')) return;
    setLocalEnvironmentState(next);
    if (!next) setLocalOwner(null);
    setWalletOpen(false);
    const url = new URL(window.location.href);
    if (next) url.searchParams.set('environment', 'local'); else url.searchParams.delete('environment');
    window.history.pushState(null, '', `${url.pathname}${url.search}${url.hash}`);
  };
  const scope = useRef({ mode: c.mode, owner: c.owner, network: c.network });
  scope.current = { mode: c.mode, owner: c.owner, network: c.network };
  const [workflowDismissed, setWorkflowDismissed] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [managementTarget, setManagementTarget] = useState<{ position: ManagedPosition; order?: ManagedOrder | null } | null>(null);
  const [managementReceipts, setManagementReceipts] = useState<GmManagementReceipt[]>(() => readGmManagementHistory());
  const [view, setViewState] = useState<View>(() => {
    const query = new URLSearchParams(window.location.search);
    const candidate = query.get('view');
    return views.some(item => item.id === candidate) ? candidate as View : query.has('position') ? 'positions' : 'overview';
  });
  const viewRef = useRef(view); viewRef.current = view;
  const setView = (next: View) => {
    setViewState(next);
    const url = new URL(window.location.href);
    if (next === 'overview') url.searchParams.delete('view'); else url.searchParams.set('view', next);
    window.history.pushState(null, '', `${url.pathname}${url.search}${url.hash}`);
  };
  useEffect(() => {
    const back = () => {
      const url = new URL(window.location.href);
      const candidate = url.searchParams.get('view');
      const requestedEnvironment = url.searchParams.get('environment') === 'local';
      if (localBusyRef.current || publicBusyRef.current) {
        if (environmentRef.current) url.searchParams.set('environment', 'local'); else url.searchParams.delete('environment');
        if (viewRef.current === 'overview') url.searchParams.delete('view'); else url.searchParams.set('view', viewRef.current);
      } else {
        setLocalEnvironmentState(requestedEnvironment);
        setViewState(views.some(item => item.id === candidate) ? candidate as View : 'overview');
      }
      // History changes the view, while wallet and recovery scope stay guarded.
      // A copied URL must describe the portfolio still displayed on screen.
      writeScope(url, scope.current);
      url.searchParams.delete('position');
      window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  useEffect(() => {
    // Scope in shared links always follows the guarded action controller.
    const url = new URL(window.location.href);
    writeScope(url, c);
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }, [c.mode, c.owner, c.network]);
  useEffect(() => { if (g.phase === 'review' || g.phase === 'complete' || g.phase === 'idle') setWorkflowDismissed(false); }, [g.phase]);
  const dismissWorkflow = () => {
    if (g.busy) return;
    if (g.phase === 'review' || g.phase === 'complete') g.cancelReview(); else setWorkflowDismissed(true);
  };
  const startReview = (position: ManagedPosition) => { setWorkflowDismissed(false); g.startReview(position.nativeId); };
  const startCleanup = (ids?: string[]) => { setWorkflowDismissed(false); g.startCleanup(ids); };
  const workflowVisible = g.phase !== 'idle' && !workflowDismissed;
  const [venue, setVenue] = useState<VenueId | 'all'>('all');
  const [search, setSearch] = useState('');
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(() => { const id = new URLSearchParams(window.location.search).get('position'); return id ? id.startsWith('gmtrade:') || id.startsWith('phoenix:') ? id : `gmtrade:${id}` : null; });
  const [walletOpen, setWalletOpen] = useState(false);
  const exposureRefreshInFlight = useRef(false);
  const exposureRefreshState = useRef({ workspace: c, busy: g.busy, phase: g.phase, dialogOpen: Boolean(managementTarget) || walletOpen });
  exposureRefreshState.current = { workspace: c, busy: g.busy, phase: g.phase, dialogOpen: Boolean(managementTarget) || walletOpen };
  useEffect(() => {
    if (localEnvironment || view !== 'exposure' || c.mode !== 'live' || !c.owner) return;
    const refreshVisibleExposure = () => {
      const current = exposureRefreshState.current;
      if (document.visibilityState !== 'visible' || exposureRefreshInFlight.current || current.workspace.loading || current.busy || current.dialogOpen || !['idle', 'complete'].includes(current.phase)) return;
      exposureRefreshInFlight.current = true;
      void current.workspace.refresh().catch(() => undefined).finally(() => { exposureRefreshInFlight.current = false; });
    };
    refreshVisibleExposure();
    const interval = window.setInterval(refreshVisibleExposure, 45_000);
    document.addEventListener('visibilitychange', refreshVisibleExposure);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', refreshVisibleExposure); };
  }, [view, localEnvironment, c.mode, c.owner, c.network, Boolean(managementTarget), walletOpen]);
  const positions = useMemo(() => (c.snapshot?.positions ?? []).filter(position => matchesVenue(position, venue)), [c.snapshot, venue]);
  const orders = useMemo(() => (c.snapshot?.orders ?? []).filter(order => matchesVenue(order, venue)), [c.snapshot, venue]);
  const findings = useMemo(() => c.findings.filter(finding => {
    if (finding.kind === 'concentration' || (finding.kind === 'data-gap' && finding.orderIds.length === 0)) return false;
    if (finding.protocolId && !matchesProtocol(finding.protocolId, venue)) return false;
    if (venue !== 'solflare' || finding.kind === 'data-gap') return true;
    return Boolean(finding.positionId && positions.some(position => position.id === finding.positionId)) || finding.orderIds.some(id => orders.some(order => order.id === id));
  }), [c.findings, venue, positions, orders]);
  const integrations = c.integrations.filter(integration => matchesProtocol(integration.protocolId, venue));
  const allRead = integrations.length > 0 && integrations.every(integration => integration.status === 'ready' && integration.positionsAvailable && integration.ordersAvailable);
  const anyRead = integrations.some(integration => integration.status === 'ready' && integration.positionsAvailable);
  const hasData = Boolean(c.snapshot && anyRead);
  const hasOrderData = Boolean(c.snapshot && integrations.some(integration => integration.status === 'ready' && integration.ordersAvailable));
  const hasOwner = c.mode === 'demo' || Boolean(c.owner);
  const mainnetOnly = c.network === 'devnet' && integrations.length > 0 && integrations.every(integration => integration.status === 'unsupported');
  // App filters narrow the details below; the wallet's portfolio totals stay visible.
  const portfolioPositions = c.snapshot?.positions ?? [];
  const portfolioOrders = c.snapshot?.orders ?? [];
  const portfolioHasData = Boolean(c.snapshot && c.integrations.some(integration => integration.status === 'ready' && integration.positionsAvailable));
  const portfolioAllRead = c.integrations.length > 0 && c.integrations.every(integration => integration.status === 'ready' && integration.positionsAvailable && integration.ordersAvailable);
  const looseOrderIds = new Set(c.findings.filter(finding => finding.kind === 'loose-order').flatMap(finding => finding.orderIds));
  const looseOrders = orders.filter(order => looseOrderIds.has(order.id));
  const portfolioLooseOrders = portfolioOrders.filter(order => looseOrderIds.has(order.id));
  const protectedCount = portfolioPositions.filter(position => position.protection === 'protected').length;
  const unknownCoverageCount = portfolioPositions.filter(position => position.protection === 'unknown').length;
  const orderDataComplete = c.integrations.length > 0 && c.integrations.every(integration => integration.status === 'ready' && integration.ordersAvailable);
  const portfolioHasOrderData = Boolean(c.snapshot && c.integrations.some(integration => integration.status === 'ready' && integration.ordersAvailable));
  const knownCoverageCount = portfolioPositions.length - unknownCoverageCount;
  const hasKnownCoverage = portfolioHasData && knownCoverageCount > 0;
  const noDataValue = !hasOwner ? '—' : c.loading ? 'Loading…' : 'Unavailable';
  const noDataCaption = !hasOwner ? 'Connect or inspect a wallet' : c.loading ? 'Reading the selected network' : 'Scan unavailable · retry to update';
  const coverageCaption = !portfolioHasData ? noDataCaption : portfolioPositions.length === 0 ? 'No observed positions · all apps' : ['All apps', ...(!portfolioAllRead ? ['available data'] : []), ...(unknownCoverageCount > 0 ? [`${unknownCoverageCount} with unknown coverage`] : [])].join(' · ');
  const exposure = portfolioPositions.reduce((sum, position) => sum + position.sizeUsd, 0);
  const collateral = portfolioPositions.some(position => position.collateralUsd === null) ? null : portfolioPositions.reduce((sum, position) => sum + (position.collateralUsd ?? 0), 0);
  const emptyStateProps = { hasOwner, loading: c.loading, mainnetOnly, busy: g.busy, onConnect: () => setWalletOpen(true), onSwitchNetwork: () => c.setNetwork('mainnet-beta'), onRefresh: () => { void c.refresh(); } };
  const filteredPositions = positions.filter(position => `${position.market} ${position.side} ${position.venueLabel}`.toLowerCase().includes(search.toLowerCase()) && (!attentionOnly || position.protection !== 'protected'));
  const filteredOrders = orders.filter(order => `${order.market} ${order.kind} ${order.protocolId} ${order.nativeId}`.toLowerCase().includes(search.toLowerCase()));
  const selected = positions.find(position => position.id === selectedId) ?? positions[0] ?? null;
  const gmtradeLooseOrders = looseOrders.filter(order => order.protocolId === 'gmtrade');
  useEffect(() => { if (c.snapshot && selectedId && !positions.some(position => position.id === selectedId)) setSelectedId(null); }, [c.snapshot, positions, selectedId]);
  const showPositions = () => {
    setView('positions'); setSearch(''); setAttentionOnly(false);
    requestAnimationFrame(() => document.getElementById('workspace-positions')?.scrollIntoView({ block: 'start' }));
  };
  const inspectPosition = (id: string) => { setVenue('all'); setSelectedId(id); showPositions(); };
  const openManagement = (positionOrId: ManagedPosition | string, order?: ManagedOrder | null) => {
    const position = typeof positionOrId === 'string' ? c.snapshot?.positions.find(item => item.id === positionOrId || item.nativeId === positionOrId) : positionOrId;
    if (!position || position.protocolId !== 'gmtrade') { if (typeof positionOrId === 'string') inspectPosition(positionOrId); return; }
    setManagementTarget({ position, order });
  };
  const manageFinding = (finding: HealthFinding) => {
    if (finding.kind === 'loose-order') startCleanup(finding.orderIds.map(id => id.replace(/^gmtrade:/, '')));
    else if (finding.positionId) inspectPosition(finding.positionId);
    else { setVenue('gmtrade'); showPositions(); }
  };
  const reviewOrder = (order: ManagedOrder) => {
    if (looseOrderIds.has(order.id)) startCleanup([order.nativeId]);
    else if (order.positionId && order.protocolId === 'gmtrade') openManagement(order.positionId, order);
    else if (order.positionId) inspectPosition(order.positionId);
    else { setView('health'); setVenue('gmtrade'); }
  };
  return <MotionConfig reducedMotion="user"><TooltipProvider delay={350}><div className="ug-shell"><a className="ug-skip" href="#universal-main">Skip to workspace</a><aside className="ug-sidebar" aria-label="Main navigation"><a className="ug-brand" href="/" aria-label="ExitGuard home"><Brand /></a><p className="ug-sidebar-caption">Universal perp manager</p><nav className="ug-navigation">{views.map(item => <button key={item.id} aria-current={view === item.id ? 'page' : undefined} className={view === item.id ? 'active' : ''} disabled={localBusy} onClick={() => { if (localBusy) return; setView(item.id); setSearch(''); }}><item.icon size={18} aria-hidden="true" /><span>{item.label}</span>{!localEnvironment && item.id === 'health' && c.findings.length > 0 && <span className="ug-nav-count">{c.findings.filter(finding => finding.kind !== 'concentration' && (finding.kind !== 'data-gap' || finding.orderIds.length > 0)).length}</span>}</button>)}</nav><div className="ug-sidebar-footer"><div className="ug-connected-apps"><span>SUPPORTED INTERFACES</span><div><AppIcon id="gmtrade" /><AppIcon id="phoenix" /><AppIcon id="solflare" /></div><p>Three interfaces.<br />One view of your exposure.</p></div><button className="ug-native-manager" aria-label="How ExitGuard works" onClick={() => setHelpOpen(true)}><CircleHelp size={15} aria-hidden="true" />How ExitGuard works</button><p className="ug-built"><span aria-hidden="true" />Built on Solana <span>v0.2</span></p></div></aside><div className="ug-main-shell"><header className="ug-topbar"><span>Workspace <span aria-hidden="true">/</span> <strong>{views.find(item => item.id === view)?.label}</strong></span><div>{!localEnvironment && c.mode === 'live' ? <WorkspaceSelect label="Network" className="ug-topbar-network" value={c.network} disabled={g.busy} onValueChange={value => c.setNetwork(value as Network)} options={[{ value: 'devnet', label: 'Devnet · test funds' }, { value: 'mainnet-beta', label: 'Mainnet · real funds' }]} /> : <span className={`ug-environment-badge ${!localEnvironment && c.mode === 'demo' ? 'ug-demo-badge' : ''}`}>{localEnvironment ? 'Local test · no real funds' : 'Demo · sample data'}</span>}{localEnvironment ? <span className="ug-wallet-button" aria-label="Local fixture signer"><CircleCheck size={16} aria-hidden="true" /><span>{localOwner ? short(localOwner) : 'Fixture signer'}</span></span> : <button className="ug-wallet-button" disabled={g.busy} onClick={() => setWalletOpen(true)}><Wallet size={16} aria-hidden="true" /><span>{c.owner && c.mode === 'live' ? short(c.owner) : 'Connect wallet'}</span><ChevronDown size={13} aria-hidden="true" /></button>}</div></header><main className="ug-main" id="universal-main">{localEnvironment ? <PhoenixLocalWorkspace view={view} onViewChange={setView} onReturn={() => setLocalEnvironment(false)} onOwnerChange={setLocalOwner} onBusyChange={setLocalBusy} /> : <><section className="ug-heading"><div><h1>{view === 'overview' ? 'Perps workspace' : view === 'positions' ? 'Your positions' : view === 'orders' ? 'Open orders' : view === 'receipts' ? 'Exit receipts' : view === 'exposure' ? 'Portfolio exposure' : 'Portfolio health'}</h1><p>{view === 'overview' ? 'Manage positions, protection, and loose orders across Solana.' : view === 'positions' ? 'Inspect exposure and protection across your trading accounts.' : view === 'orders' ? 'Review trigger orders, their position links, and what needs attention.' : view === 'receipts' ? 'Check the verified result of your latest exit or cleanup.' : view === 'exposure' ? 'Compare gross and net perp exposure while keeping account risk separate.' : 'Find loose triggers, gaps in stop coverage, and incomplete data.'}</p></div><div className="ug-heading-controls">{c.mode === 'demo' && <button className="ug-reset-demo" disabled={g.busy} onClick={g.resetDemo}><RefreshCw size={13} aria-hidden="true" />Reset demo</button>}<div className="ug-mode-switch" role="group" aria-label="Environment"><button aria-pressed={c.mode === 'demo'} disabled={g.busy} onClick={() => c.setMode('demo')}>Demo</button><button aria-pressed={c.mode === 'live'} disabled={g.busy} onClick={() => c.setMode('live')}>Live</button><button aria-pressed={false} disabled={g.busy || (g.phase !== 'idle' && g.phase !== 'complete')} onClick={() => setLocalEnvironment(true)}>Local test</button></div><button className="ug-icon-button ug-refresh" aria-label="Refresh portfolio" disabled={g.busy || c.loading || (c.mode === 'live' && !c.owner)} onClick={() => void c.refresh()}><RefreshCw size={17} className={c.loading ? 'ug-spin' : ''} aria-hidden="true" /></button></div></section>

    {view !== 'orders' && view !== 'receipts' && view !== 'exposure' && <motion.section key={`${view}:summary`} initial={{ opacity: reduceMotion ? 1 : .55 }} animate={{ opacity: 1 }} transition={{ duration: reduceMotion ? 0 : .18 }} className="ug-stats" aria-label="Portfolio summary"><article><span>Open exposure</span><strong className={!portfolioHasData ? 'ug-stat-state' : undefined}>{portfolioHasData ? compact(exposure) : noDataValue}</strong><p>{portfolioHasData ? `${portfolioPositions.length} position${portfolioPositions.length === 1 ? '' : 's'} · all apps${portfolioAllRead ? '' : ' · available data'}` : noDataCaption}</p></article><article><span>Position collateral</span><strong className={!portfolioHasData || collateral === null ? 'ug-stat-state' : undefined}>{portfolioHasData ? collateral === null ? 'Unavailable' : compact(collateral) : noDataValue}</strong><p>{portfolioHasData && collateral === null ? 'Some collateral values unavailable' : portfolioHasData ? 'All apps · available positions' : noDataCaption}</p></article><article><span>Stop-loss coverage</span><strong className={!hasKnownCoverage ? 'ug-stat-state' : undefined}>{hasKnownCoverage ? protectedCount : portfolioHasData ? portfolioPositions.length ? 'Unknown' : 'No positions' : noDataValue}{hasKnownCoverage && <small> / {knownCoverageCount}</small>}</strong><p>{coverageCaption}</p></article><article className={portfolioLooseOrders.length ? 'ug-stat-attention' : ''}><span>Loose TP/SL orders</span><strong className={!portfolioHasOrderData ? 'ug-stat-state' : undefined}>{portfolioHasOrderData ? portfolioLooseOrders.length : noDataValue}</strong><p>{!portfolioHasOrderData ? noDataCaption : !orderDataComplete ? 'All apps · known orders in available data' : 'All apps · classified for review'}</p></article></motion.section>}
    {workflowDismissed && g.phase !== 'idle' && <div className="resume-banner" role="status"><History size={17} aria-hidden="true" /><div><strong>Your exit is saved.</strong><span>Submitted requests are still tracked. Resume to verify their state and finish cleanup.</span></div><button className="secondary-button" onClick={() => setWorkflowDismissed(false)}>Resume exit<ArrowRight size={14} /></button></div>}
    {g.managementPending && <div className="resume-banner" role="status"><History size={17} aria-hidden="true" /><div><strong>A GMTrade action is still being tracked.</strong><span>Resume the same signed request to verify its fill and protection state; no duplicate will be sent.</span></div><button className="secondary-button" onClick={() => { const target = c.snapshot?.positions.find(position => position.nativeId === g.managementPending?.input.targetId); if (target) openManagement(target); else void c.refresh(); }}>Check request<ArrowRight size={14} /></button></div>}
    {c.error && <div className="ug-error" role="alert"><TriangleAlert size={18} aria-hidden="true" /><p>{c.error}</p><button className="ug-icon-button" aria-label="Dismiss error" onClick={c.clearError}><X size={16} aria-hidden="true" /></button></div>}
    {view !== 'receipts' && view !== 'exposure' && <section className="ug-venue-bar" aria-label="Trading app filter"><Tabs value={venue} onValueChange={(value: VenueId | 'all') => { setVenue(value); setSearch(''); }} variant="pill" className="ug-venue-tabs"><TabsList aria-label="Trading apps" className="ug-venue-list" wrapperClassName="ug-venue-list-wrap">{venues.map(item => <TabsTrigger key={item.id} value={item.id} icon={item.id === 'all' ? undefined : <AppIcon id={item.id} />} className="ug-venue-trigger" indicatorClassName="ug-venue-indicator">{item.label}</TabsTrigger>)}</TabsList></Tabs><span>{c.loading ? 'Scanning accounts…' : c.snapshot ? `Updated ${new Date(c.snapshot.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : c.owner ? 'Scan unavailable' : 'No wallet scanned'}</span></section>}
    <motion.div key={`${view}:${venue}`} className="ug-view-content" data-view={view} initial={{ opacity: reduceMotion ? 1 : .45, y: reduceMotion ? 0 : 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduceMotion ? 0 : .22, ease: [0.22, 1, 0.36, 1] }}>
    {view === 'exposure' && <ExposureBreakdown snapshot={c.snapshot} />}
    {(view === 'overview' || view === 'health') && <section className="ug-integrations" aria-label="Integration status">{integrations.map(integration => <IntegrationCard key={integration.protocolId} integration={integration} hasOwner={hasOwner} loading={c.loading} busy={g.busy} onSwitchNetwork={() => c.setNetwork('mainnet-beta')} onManage={() => { setVenue('gmtrade'); showPositions(); }} isolatedOnly={venue === 'solflare'} positions={positions.filter(position => position.protocolId === integration.protocolId)} orders={orders.filter(order => order.protocolId === integration.protocolId)} />)}</section>}
    {(view === 'overview' || view === 'health') && <section className="ug-panel ug-health-panel" aria-label="Health findings"><div className="ug-section-heading"><div><h2>{view === 'health' ? 'What needs attention' : 'Health checks'}<span className="ug-count">{findings.length}</span></h2></div>{view === 'overview' && findings.length > 3 && <button className="ug-text-button" onClick={() => setView('health')}>View all<ArrowRight size={14} aria-hidden="true" /></button>}</div><div>{(view === 'overview' ? findings.slice(0, 3) : findings).map(finding => <Finding key={finding.id} finding={finding} onInspect={inspectPosition} onShowPositions={showPositions} onGmtradeAction={manageFinding} onManagePosition={openManagement} />)}</div>{findings.length === 0 && <VenueEmptyState type="health" available={hasData || hasOrderData} {...emptyStateProps} />}</section>}
    {(view === 'overview' || view === 'orders') && gmtradeLooseOrders.length > 0 && <section className="ug-panel ug-cleanup-panel" aria-label="GMTrade order cleanup"><div><span className="ug-panel-eyebrow">GMTRADE · LOOSE PROTECTION</span><h2>{gmtradeLooseOrders.length} loose TP/SL order{gmtradeLooseOrders.length === 1 ? '' : 's'} to review</h2><p>Review the exact orders here. Exposure is checked again before each cancellation.</p></div><button className="ug-button ug-button-secondary cleanup-button" disabled={g.busy || g.loading || !g.portfolio} onClick={() => startCleanup(gmtradeLooseOrders.map(order => order.nativeId))}>Clean up {gmtradeLooseOrders.length} order{gmtradeLooseOrders.length === 1 ? '' : 's'}<ArrowRight size={15} aria-hidden="true" /></button></section>}
    {(view === 'overview' || view === 'positions') && <div className="ug-position-layout"><section className="ug-panel ug-position-panel" id="workspace-positions"><div className="ug-section-heading"><div><h2>Open positions<span className="ug-count">{positions.length}</span></h2><p>Select a position to inspect its protection.</p></div><button className={`ug-attention-filter ${attentionOnly ? 'active' : ''}`} aria-pressed={attentionOnly} onClick={() => setAttentionOnly(!attentionOnly)}>Needs attention</button></div><div className="ug-search"><Search size={16} aria-hidden="true" /><label className="sr-only" htmlFor="ug-position-search">Search positions</label><input id="ug-position-search" placeholder="Search market, side, or venue" value={search} onChange={event => setSearch(event.target.value)} /></div><div className="ug-position-columns" aria-hidden="true"><span>Market / venue</span><span>Exposure / collateral</span><span>Unrealized PnL</span></div><ul className="ug-position-list" aria-label="Open positions">{filteredPositions.map(position => <li key={position.id}><button className={`ug-position-row ${selected?.id === position.id ? 'selected' : ''}`} aria-pressed={selected?.id === position.id} onClick={() => setSelectedId(position.id)}><span className="ug-position-market"><AppIcon id={position.protocolId} /><span><strong>{position.market}<span className={`ug-side ug-side-${position.side}`}>{kind(position.side)}</span></strong><small>{positionVenue(position)}</small></span></span><span className="ug-position-size"><strong>{money(position.sizeUsd)}</strong><small>{money(position.collateralUsd)} collateral</small></span><span className="ug-position-pnl"><strong className={position.pnlUsd === null ? '' : position.pnlUsd >= 0 ? 'ug-positive' : 'ug-negative'}>{position.pnlUsd !== null && position.pnlUsd > 0 ? '+' : ''}{money(position.pnlUsd)}</strong><span className={`ug-protection-pill ug-protection-${position.protection}`}>{protection[position.protection]}</span></span></button></li>)}</ul>{filteredPositions.length === 0 && (search || attentionOnly ? <div className="ug-empty"><Layers3 size={26} aria-hidden="true" /><h3>No positions match</h3><p>Try another market or clear the attention filter.</p><button className="ug-text-button" onClick={() => { setSearch(''); setAttentionOnly(false); }}>Clear filters</button></div> : <VenueEmptyState type="positions" available={hasData} {...emptyStateProps} />)}<div className="ug-panel-footer"><span>{allRead ? 'Available account snapshots' : mainnetOnly ? 'Mainnet only for this integration' : 'Available sources only'}</span><span>{c.mode === 'demo' ? 'Sample positions' : c.hostedDemo ? 'Demo signer · test funds only' : 'Your keys stay in your wallet'}</span></div></section><Inspector position={selected} orders={orders} mode={c.mode} onReview={startReview} onManage={position => openManagement(position)} actionDisabled={g.busy || g.loading || !selected || !g.positions.some(position => position.id === selected.nativeId)} canSign={g.canSign} signingUnavailableReason={g.walletSigningUnavailableReason} /></div>}
    {view === 'orders' && <section className="ug-panel ug-orders-panel"><div className="ug-section-heading"><div><h2>Active orders<span className="ug-count">{orders.length}</span></h2><p>Unmatched does not establish that an order can affect a future trade. Review its venue rules.</p></div></div><div className="ug-search"><Search size={16} aria-hidden="true" /><label className="sr-only" htmlFor="ug-order-search">Search orders</label><input id="ug-order-search" placeholder="Search market, order type, or ID" value={search} onChange={event => setSearch(event.target.value)} /></div><div className="ug-orders-list">{filteredOrders.map(order => <article className="ug-order-row" key={order.id}><div className="ug-order-market"><AppIcon id={order.protocolId} /><div><h3>{order.market}</h3><span>{order.protocolId === 'gmtrade' ? 'GMTrade' : order.marginMode === 'isolated' ? 'Phoenix / Solflare · Isolated' : order.marginMode === 'cross' ? 'Phoenix · Cross margin' : 'Phoenix'} · {kind(order.side)}</span></div></div><div className="ug-order-kind"><strong>{kind(order.kind)}</strong><span>{orderSizeCaption(order)}{order.reduceOnly ? ' · reduce-only' : ''}</span></div><div className="ug-order-trigger"><span>Trigger</span><strong>{price(order.triggerPrice)}</strong></div><span className={`ug-order-association ug-association-${order.association}`}>{order.association === 'matched' ? <Check size={12} aria-hidden="true" /> : <TriangleAlert size={12} aria-hidden="true" />}{order.association === 'matched' ? 'Position linked' : order.association === 'unmatched' ? looseOrderIds.has(order.id) ? 'Loose order · review' : 'Unmatched · review' : 'Link not verified'}</span>{order.protocolId === 'gmtrade' ? <button className="ug-order-manage" disabled={g.busy || g.loading || !g.portfolio} onClick={() => reviewOrder(order)}>Review<ArrowRight size={14} aria-hidden="true" /></button> : <a className="ug-order-manage" href={order.manageUrl} {...(/^https?:/.test(order.manageUrl) ? { target: '_blank', rel: 'noreferrer' } : {})}>Open venue<ArrowUpRight size={14} aria-hidden="true" /></a>}<code className="ug-order-id" title={order.statusVerified === false ? `${order.nativeId} · Native state: ${order.rawStatus ?? 'unknown'}` : order.nativeId}>Order {short(order.nativeId)}{order.statusVerified === false ? ' · State unverified' : order.status === 'frozen' ? ' · Frozen' : ''}</code></article>)}</div>{filteredOrders.length === 0 && (search ? <div className="ug-empty"><ListChecks size={27} aria-hidden="true" /><h3>No orders match</h3><p>Try another market or order type.</p></div> : <VenueEmptyState type="orders" available={hasOrderData} {...emptyStateProps} />)}<div className="ug-panel-footer"><span>{orders.filter(order => order.association === 'unknown').length} order links unverified</span><span>Phoenix / Solflare accounts counted once</span></div></section>}
    {view === 'receipts' && managementReceipts.length > 0 && <section className="ug-panel ug-receipts-panel" aria-label="GMTrade management receipts"><div className="ug-section-heading"><div><h2>Verified GMTrade management</h2><p>Signed reductions and protection changes, verified against resulting account state.</p></div><span className="ug-small-tag">{managementReceipts.length} saved</span></div><div className="ug-management-history">{managementReceipts.slice(0, 12).map(item => <article key={item.id}><div><strong>{item.kind === 'reduce' ? 'Partial reduction' : `Protection ${item.operation}`}</strong><span>{item.positionId} · {item.network === 'devnet' ? 'Devnet test funds' : 'Mainnet'}</span></div><dl><div><dt>Requested</dt><dd>${usd20Decimal(item.requestedSizeUsdRaw)}</dd></div><div><dt>Observed reduction</dt><dd>${usd20Decimal(item.actualReductionUsdRaw)}</dd></div><div><dt>Remaining</dt><dd>${usd20Decimal(item.remainingSizeUsdRaw)}</dd></div></dl><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>{item.signature && <code>{item.signature}</code>}</article>)}</div></section>}
    {view === 'receipts' && <section className="ug-panel ug-receipts-panel"><div className="ug-section-heading"><div><h2>Latest exit receipt</h2><p>Your most recent verified result. Receipts retain their original venue and network.</p></div>{g.receipt && <span className="ug-small-tag">{g.receipt.demo ? 'Simulated receipt' : g.receipt.network === 'devnet' ? 'Devnet verification' : 'Mainnet verification'}</span>}</div>{g.receipt ? <Receipt c={g} /> : <div className="ug-empty"><History size={28} aria-hidden="true" /><h3>Every completed exit gets a receipt.</h3><p>Close a position or clean up leftover orders to see the verified result here.</p><button className="ug-button ug-button-secondary" onClick={showPositions}>Go to positions<ArrowRight size={15} aria-hidden="true" /></button></div>}</section>}
    </motion.div>
    <footer className="ug-workspace-footer"><span><CircleCheck size={14} aria-hidden="true" />Your wallet stays in control.</span><span>Order presence and coverage do not guarantee execution.</span></footer></>}
  </main></div>{!localEnvironment && walletOpen && <WalletModal c={g} close={() => setWalletOpen(false)} />}{!localEnvironment && workflowVisible && <WorkflowModal c={g} onDismiss={dismissWorkflow} />}{!localEnvironment && managementTarget && <GmManagementDialog position={managementTarget.position} orders={c.snapshot?.orders ?? []} initialOrder={managementTarget.order} controller={{ ...c, ...g }} onClose={() => setManagementTarget(null)} onVerified={() => setManagementReceipts(readGmManagementHistory())} />}{helpOpen && <WorkspaceHelp onClose={() => setHelpOpen(false)} />}</div></TooltipProvider></MotionConfig>;
}

function WorkspaceHelp({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const dismiss = useDialogDismiss(onClose);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; ref.current?.showModal(); return () => { ref.current?.close(); previous?.focus(); }; }, []);
  return <dialog ref={ref} {...dismiss} className="modal help-modal" aria-labelledby="workspace-help-title" onCancel={event => { event.preventDefault(); onClose(); }}><div className="modal-header"><h2 id="workspace-help-title">One workspace, clear actions</h2><button className="icon-button" aria-label="Close dialog" onClick={onClose}><X size={19} aria-hidden="true" /></button></div><p className="modal-subtitle">Inspect exposure, protection, and loose TP/SL orders across GMTrade and Phoenix, including Solflare Perps accounts.</p><ol className="how-steps"><li><span>01</span><div><h3>Inspect position and order links</h3><p>Health checks flag loose triggers and gaps in stop coverage. Missing data is shown explicitly.</p></div></li><li><span>02</span><div><h3>Review an exit or cleanup here</h3><p>GMTrade actions use your connected wallet. ExitGuard verifies the close before removing its remaining protection. Cleanup reviews only the selected loose orders.</p></div></li><li><span>03</span><div><h3>Resume and verify</h3><p>Interrupted GMTrade actions stay tracked in this workspace. A final receipt records remaining exposure, orders, and transaction evidence.</p></div></li></ol><div className="help-disclosure"><TriangleAlert size={16} aria-hidden="true" /><p>Public-network Phoenix and Solflare actions currently open on their native venue. Local test actions execute in an isolated VM; Demo uses sample data. Order coverage does not guarantee execution.</p></div><div className="modal-footer"><button className="primary-button" onClick={onClose}>Got it<Check size={16} aria-hidden="true" /></button></div></dialog>;
}
