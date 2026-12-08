import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCheck, FileDown, FlaskConical, RefreshCw, CircleCheck, Bitcoin, Coins, X } from 'lucide-react';
import { MotionConfig, motion, useReducedMotion } from 'motion/react';
import DimensionalIcon from './DimensionalIcon';
import ProtectionStatus from './ProtectionStatus';
import { Alert, AlertContent, AlertDescription, AlertIcon, AlertTitle } from './components/motion/alert';
import { StatefulButton } from './components/motion/button/stateful';
import { Tabs, TabsList, TabsTrigger } from './components/motion/tabs';
import ExposureBreakdown from './ExposureBreakdown';
import PhoenixLocalManagementDialog from './PhoenixLocalManagementDialog';
import { useDialogDismiss } from './dialogDismiss';
import type { LocalPhoenixOrder, LocalPhoenixPosition, LocalPhoenixPrepared, LocalPhoenixPrepareRequest, LocalPhoenixReceipt, LocalPhoenixSnapshot, LocalPhoenixStatus, LocalPhoenixSubmitted } from '../server/phoenix-local-types';
import './phoenix-local.css';

export type PhoenixLocalView = 'overview' | 'positions' | 'orders' | 'health' | 'exposure' | 'receipts';
export interface PhoenixLocalWorkspaceProps {
  view?: PhoenixLocalView;
  onViewChange?: (view: PhoenixLocalView) => void;
  onReturn?: () => void;
  onOwnerChange?: (owner: string | null) => void;
  onBusyChange?: (busy: boolean) => void;
}
const money = (value: number | null, digits = 2) => value === null ? 'Unavailable' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value);
const short = (value: string) => value.length > 18 ? `${value.slice(0, 6)}…${value.slice(-6)}` : value;
const label = (value: string) => value.replace(/-/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
const endpoint = '/api/phoenix-local';

async function request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${endpoint}/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal });
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data && typeof data === 'object' && 'error' in data ? String(data.error) : `Local test service returned ${response.status}.`);
  return data as T;
}
function assertLocal(value: { network: string; runtime: string }) {
  if (value.network !== 'localnet' || value.runtime !== 'litesvm') throw new Error('The response is not from the isolated local Phoenix test. Nothing was approved.');
}
function downloadReceipt(receipt: LocalPhoenixReceipt) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], { type: 'application/json' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `exitguard-phoenix-local-${receipt.id}.json`; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function LocalToken({ symbol }: { symbol: string }) {
  return <span className={`pl-token token-${symbol.toLowerCase()}`} aria-hidden="true">{symbol === 'SOL' ? <svg width="20" height="22" viewBox="0 0 24 24" fill="none"><path d="M5 5h15l-3 4H2l3-4Zm-3 6h15l3 4H5l-3-4Zm3 6h15l-3 4H2l3-4Z" fill="currentColor" /></svg> : symbol === 'BTC' ? <Bitcoin size={22} strokeWidth={2.2} /> : symbol === 'ETH' ? <svg width="16" height="25" viewBox="0 0 20 30"><path d="m10 0 10 16-10 6L0 16 10 0Z" fill="currentColor" opacity=".85" /><path d="m0 18 10 12 10-12-10 6-10-6Z" fill="currentColor" /></svg> : <Coins size={20} />}</span>;
}

function LocalReceipt({ receipt }: { receipt: LocalPhoenixReceipt }) {
  const removedPositions = receipt.before.positions.filter(before => !receipt.after.positions.some(after => after.id === before.id));
  const removedOrders = receipt.before.orders.filter(before => !receipt.after.orders.some(after => after.id === before.id));
  return <section className="ug-panel pl-receipt" aria-label="Local execution receipt">
    <div className="ug-section-heading"><div><h2><CheckCheck size={18} aria-hidden="true" />{receipt.verified ? 'Local transaction verified' : 'Verification needs review'}</h2><p>{receipt.action === 'close' ? 'Full reduce-only close' : receipt.action === 'reduce' ? 'Partial reduce-only exit' : receipt.action === 'protection' ? 'Native TP/SL change' : 'Exact order cancellation'} · signed and executed in the local VM</p></div><span className="pl-badge">Local proof</span></div>
    <div className="pl-receipt-body">{receipt.action === 'reduce' && receipt.reduction ? <div className="pl-receipt-counts"><div><span>Requested lots</span><strong>{receipt.reduction.requestedBaseLots}</strong></div><div><span>Actual filled lots</span><strong>{receipt.reduction.actualBaseLots}</strong></div><div><span>Remaining lots</span><strong>{receipt.reduction.remainingBaseLots}</strong></div><div><span>Fill state</span><strong>{label(receipt.reduction.fillStatus)}</strong></div></div> : receipt.action === 'protection' && receipt.protection ? <div className="pl-receipt-counts"><div><span>Orders added / changed</span><strong>{receipt.protection.addedOrders.length}</strong></div><div><span>Orders canceled</span><strong>{receipt.protection.removedOrderIds.length}</strong></div><div><span>Positions remaining</span><strong>{receipt.after.positions.length}</strong></div><div><span>Orders remaining</span><strong>{receipt.after.orders.length}</strong></div></div> : <div className="pl-receipt-counts"><div><span>Positions closed</span><strong>{removedPositions.length}</strong></div><div><span>Orders canceled</span><strong>{removedOrders.length}</strong></div><div><span>Positions remaining</span><strong>{receipt.after.positions.length}</strong></div><div><span>Orders remaining</span><strong>{receipt.after.orders.length}</strong></div></div>}
      <dl className="pl-evidence"><div><dt>Signature</dt><dd><code>{receipt.signature}</code></dd></div><div><dt>Phoenix program</dt><dd><code>{receipt.programId}</code></dd></div><div><dt>Message hash</dt><dd><code>{receipt.messageHash}</code></dd></div><div><dt>Execution</dt><dd>LiteSVM · {receipt.computeUnits.toLocaleString()} compute units · revision {receipt.after.revision}</dd></div></dl>
      <details className="pl-log-details"><summary>Execution logs</summary><pre>{receipt.logs.join('\n')}</pre></details>
      <p className="pl-muted">This signature is local evidence. It has no public explorer transaction.</p>
      <StatefulButton className="ug-button ug-button-secondary" variant="secondary" onClick={() => downloadReceipt(receipt)}><FileDown size={15} aria-hidden="true" />Download local receipt</StatefulButton>
    </div>
  </section>;
}

function LocalReview({ plan, busy, error, onApprove, onClose }: { plan: LocalPhoenixPrepared; busy: boolean; error: string | null; onApprove: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const dismiss = useDialogDismiss(onClose, busy);
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => dialog?.close(); }, []);
  const close = plan.summary.action === 'close';
  const targetOrders = plan.summary.before.orders.filter(order => plan.summary.targetIds.includes(order.id));
  const position = plan.summary.before.positions.find(item => plan.summary.targetIds.includes(item.id));
  return <dialog ref={ref} className="modal pl-review" aria-labelledby="pl-review-title" {...dismiss} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} aria-busy={busy}>
    <div className="modal-header"><h2 id="pl-review-title">{close ? 'Review local position close' : 'Review local order cancellation'}</h2><button className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={19} aria-hidden="true" /></button></div>
    <p className="modal-subtitle">Local test · no real funds. A dedicated fixture signer approves this transaction inside LiteSVM. Your browser wallet is not used.</p>
    <div className="pl-review-body"><div className="pl-review-target"><FlaskConical size={22} aria-hidden="true" /><div><strong>{plan.summary.market}</strong><span>{label(plan.summary.marginMode)} margin · {close ? `${position?.baseQuantity ?? ''} ${position?.symbol ?? ''}` : `${targetOrders.length} exact order${targetOrders.length === 1 ? '' : 's'}`}</span></div><span className="pl-badge">Reduce-only</span></div>
      {close ? <p className="pl-review-copy">Close only this position using a reduce-only order. Existing TP/SL orders are reviewed separately after the resulting accounts are read.</p> : <><p className="pl-review-copy">Cancel only the selected trigger. Canceling a linked stop removes that order's protection.</p><ul className="pl-review-orders">{targetOrders.map(order => <li key={order.id}><DimensionalIcon kind={order.kind} /><div><strong>{label(order.kind)}</strong><span>{order.market} · {short(order.id)}</span></div><strong>{money(order.triggerPrice)}</strong></li>)}</ul></>}
      <Alert variant="success" className="pl-alert" aria-label="Local transaction simulation"><AlertIcon /><AlertContent><AlertTitle>Simulation passed</AlertTitle><AlertDescription>{plan.summary.simulation.computeUnits.toLocaleString()} compute units · {plan.summary.expectedAfter.positionIdsRemoved.length} position and {plan.summary.expectedAfter.orderIdsRemoved.length} order removal{plan.summary.expectedAfter.orderIdsRemoved.length === 1 ? '' : 's'} expected</AlertDescription></AlertContent></Alert>
      <details className="pl-log-details"><summary>Simulation and transaction details</summary><dl className="pl-evidence"><div><dt>Targets</dt><dd><code>{plan.summary.targetIds.join(', ')}</code></dd></div><div><dt>Phoenix program</dt><dd><code>{plan.summary.before.programId}</code></dd></div><div><dt>Message hash</dt><dd><code>{plan.messageHash}</code></dd></div><div><dt>Expires</dt><dd>{new Date(plan.expiresAt).toLocaleTimeString()}</dd></div></dl><pre>{plan.summary.simulation.logs.join('\n')}</pre></details>
      {error && <p className="pl-error" role="alert">{error}</p>}
    </div><div className="modal-footer"><button className="ug-button ug-button-secondary" disabled={busy} onClick={onClose}>Back</button><StatefulButton className="ug-button ug-button-primary" state={busy ? 'loading' : 'idle'} loadingText="Executing locally" disabled={busy} onClick={onApprove}>Approve local transaction<ArrowRight size={15} aria-hidden="true" /></StatefulButton></div>
  </dialog>;
}

/** Embedded in the shared workspace shell; all actions stay in the isolated local VM. */
export default function PhoenixLocalWorkspace({ view = 'overview', onViewChange, onReturn, onOwnerChange, onBusyChange }: PhoenixLocalWorkspaceProps) {
  const reduce = useReducedMotion();
  const [snapshot, setSnapshot] = useState<LocalPhoenixSnapshot | null>(null);
  const [status, setStatus] = useState<LocalPhoenixStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'prepare' | 'submit' | 'reset' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [venue, setVenue] = useState<'phoenix' | 'solflare'>('phoenix');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [plan, setPlan] = useState<LocalPhoenixPrepared | null>(null);
  const [receipts, setReceipts] = useState<LocalPhoenixReceipt[]>([]);
  const [managementPosition, setManagementPosition] = useState<LocalPhoenixPosition | null>(null);
  const [managementBusy, setManagementBusy] = useState(false);
  const onOwnerRef = useRef(onOwnerChange); onOwnerRef.current = onOwnerChange;
  const onBusyRef = useRef(onBusyChange); onBusyRef.current = onBusyChange;
  useEffect(() => { onBusyRef.current?.(busy !== null || managementBusy); }, [busy, managementBusy]);
  useEffect(() => () => { onBusyRef.current?.(false); }, []);
  const refreshInFlight = useRef(false);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setLoading(true); setError(null);
    try {
      // The local Windows VM forwarder can reject a burst of new sockets.
      // Read this small account set in order, including its receipt history.
      const nextStatus = await request<LocalPhoenixStatus>('status', undefined, signal);
      const nextSnapshot = await request<LocalPhoenixSnapshot>('workspace', undefined, signal);
      const nextReceipts = await request<LocalPhoenixReceipt[]>('receipts', undefined, signal);
      assertLocal(nextStatus); assertLocal(nextSnapshot);
      if (!nextStatus.ready) throw new Error(nextStatus.message || 'The local Phoenix service is not ready.');
      if (nextStatus.owner !== nextSnapshot.owner || nextStatus.programId !== nextSnapshot.programId) throw new Error('Local snapshot does not match the prepared test environment.');
      if (!Array.isArray(nextReceipts)) throw new Error('The local receipt history could not be read.');
      for (const receipt of nextReceipts) {
        assertLocal(receipt);
        if (receipt.before.owner !== nextSnapshot.owner || receipt.after.owner !== nextSnapshot.owner || receipt.programId !== nextSnapshot.programId) throw new Error('Local receipt history belongs to a different test environment.');
      }
      if (signal?.aborted) return;
      setStatus(nextStatus); setSnapshot(nextSnapshot); setReceipts(nextReceipts); onOwnerRef.current?.(nextSnapshot.owner);
    } catch (cause) { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Could not read the local Phoenix test.'); }
    finally { refreshInFlight.current = false; if (!signal?.aborted) setLoading(false); }
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    // React's development effect probe immediately unmounts its first pass.
    // Avoid opening then aborting an entire set of VM-forwarded connections.
    void Promise.resolve().then(() => { if (!abort.signal.aborted) return refresh(abort.signal); });
    return () => { abort.abort(); };
  }, [refresh]);
  useEffect(() => {
    if (view !== 'exposure' || busy !== null || managementBusy || plan || managementPosition) return;
    const refreshVisibleExposure = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    refreshVisibleExposure();
    const interval = window.setInterval(refreshVisibleExposure, 45_000);
    document.addEventListener('visibilitychange', refreshVisibleExposure);
    return () => { window.clearInterval(interval); document.removeEventListener('visibilitychange', refreshVisibleExposure); };
  }, [view, busy, managementBusy, plan, managementPosition, refresh]);
  const positions = useMemo(() => (snapshot?.positions ?? []).filter(position => venue === 'phoenix' || position.marginMode === 'isolated'), [snapshot, venue]);
  const orders = useMemo(() => (snapshot?.orders ?? []).filter(order => venue === 'phoenix' || order.marginMode === 'isolated'), [snapshot, venue]);
  const selected = positions.find(position => position.id === selectedId) ?? positions[0] ?? null;
  const linked = selected ? orders.filter(order => selected.linkedOrderIds.includes(order.id)) : [];
  const looseOrders = orders.filter(order => !snapshot?.positions.some(position => position.id === order.positionId));
  const exposure = snapshot?.positions.reduce((sum, position) => sum + position.sizeUsd, 0) ?? 0;
  const disabled = loading || busy !== null || managementBusy || !snapshot;
  async function prepare(input: LocalPhoenixPrepareRequest) {
    if (disabled) return;
    setBusy('prepare'); setError(null); setReviewError(null);
    try {
      const prepared = await request<LocalPhoenixPrepared>('prepare', { ...input, venue }); assertLocal(prepared);
      if (!prepared.summary.simulation.ok || !prepared.summary.reduceOnly || prepared.summary.before.owner !== snapshot?.owner || prepared.summary.before.programId !== snapshot?.programId || prepared.summary.before.revision !== snapshot?.revision) throw new Error('The local action does not match the reviewed account snapshot. Refresh and retry.');
      const expectedIds = input.action === 'close' ? [input.positionId!] : input.orderIds ?? [];
      if (prepared.summary.action !== input.action || [...prepared.summary.targetIds].sort().join('\n') !== [...expectedIds].sort().join('\n')) throw new Error('The prepared action targets different local accounts. Nothing was approved.');
      setPlan(prepared);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not prepare this local action.'); }
    finally { setBusy(null); }
  }
  async function approve() {
    if (!plan || busy) return;
    setBusy('submit'); setReviewError(null);
    try {
      const submitted = await request<LocalPhoenixSubmitted>('submit', { id: plan.id, messageHash: plan.messageHash });
      assertLocal(submitted.workspace); assertLocal(submitted.receipt);
      if (!submitted.receipt.verified || submitted.receipt.messageHash !== plan.messageHash || submitted.signature !== submitted.receipt.signature || submitted.workspace.owner !== plan.summary.before.owner || submitted.receipt.programId !== plan.summary.before.programId) throw new Error('Local execution returned inconsistent verification evidence. Refresh before another action.');
      setSnapshot(submitted.workspace); setReceipts(previous => [submitted.receipt, ...previous.filter(receipt => receipt.id !== submitted.receipt.id)]); setPlan(null);
      onViewChange?.('receipts');
    } catch (cause) { setReviewError(cause instanceof Error ? cause.message : 'Local execution failed.'); }
    finally { setBusy(null); }
  }
  async function reset() {
    if (busy) return;
    setBusy('reset'); setError(null);
    try { const next = await request<LocalPhoenixSnapshot>('reset', {}); assertLocal(next); setSnapshot(next); setReceipts([]); setPlan(null); setSelectedId(null); onOwnerRef.current?.(next.owner); onViewChange?.('overview'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not reset the local test.'); }
    finally { setBusy(null); }
  }
  const showPositions = view === 'overview' || view === 'positions';
  const showOrders = view === 'orders';
  return <MotionConfig reducedMotion="user"><div className="pl-workspace" aria-busy={loading || busy !== null}>
    <section className="ug-heading"><div><h1>Phoenix local test</h1><p>Manage Phoenix positions and TP/SL with signed local execution.</p></div><div className="ug-heading-controls"><StatefulButton className="ug-button ug-button-secondary" variant="secondary" state={busy === 'reset' ? 'loading' : 'idle'} loadingText="Restoring fixture" disabled={loading || busy !== null} onClick={() => void reset()}><RefreshCw size={14} aria-hidden="true" />Reset local test</StatefulButton>{onReturn && <button className="ug-text-button" disabled={busy !== null} onClick={onReturn}><ArrowLeft size={14} aria-hidden="true" />Return to workspace</button>}</div></section>
    <section className="ug-stats" aria-label="Local portfolio summary"><article><span>Open exposure</span><strong>{snapshot ? money(exposure, 0) : '—'}</strong><p>All local accounts · test value</p></article><article><span>Open positions</span><strong>{snapshot ? snapshot.positions.length : '—'}</strong><p>Cross and isolated margin</p></article><article><span>Trigger orders</span><strong>{snapshot ? snapshot.orders.length : '—'}</strong><p>On-account TP/SL records</p></article><article><span>Signed local actions</span><strong>{receipts.length}</strong><p>Verified execution receipts</p></article></section>
    <div className="pl-context"><FlaskConical size={16} aria-hidden="true" /><p>Isolated local test · no real funds. Your connected wallet is not used.</p></div>
    {error && <Alert variant="destructive" className="pl-alert pl-error-alert"><AlertIcon /><AlertContent><AlertTitle>Local test needs attention</AlertTitle><AlertDescription>{error}</AlertDescription><button className="ug-text-button" disabled={busy !== null} onClick={() => void refresh()}>Retry local connection<RefreshCw size={14} aria-hidden="true" /></button></AlertContent></Alert>}
    {loading && !snapshot && <div className="ug-panel pl-loading" role="status">Reading the local Phoenix accounts…</div>}
    {snapshot && <>{view !== 'exposure' && <section className="ug-venue-bar" aria-label="Local trading app filter"><Tabs value={venue} onValueChange={(value: 'phoenix' | 'solflare') => { if (!busy) { setVenue(value); setSelectedId(null); } }} variant="pill"><TabsList aria-label="Local trading apps"><TabsTrigger value="phoenix">Phoenix Trade</TabsTrigger><TabsTrigger value="solflare">Solflare Perps</TabsTrigger></TabsList></Tabs><span>{venue === 'solflare' ? 'Isolated Phoenix accounts' : 'Cross and isolated accounts'} · revision {snapshot.revision}</span></section>}
      <motion.div key={`${view}:${venue}`} initial={{ opacity: reduce ? 1 : .5, y: reduce ? 0 : 5 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: reduce ? 0 : .18 }} className="pl-view-content">
      {view === 'exposure' && <ExposureBreakdown localSnapshot={snapshot} />}
      {showPositions && <div className="ug-position-layout"><section className="ug-panel ug-position-panel"><div className="ug-section-heading"><div><h2>Local positions <span className="ug-count">{positions.length}</span></h2><p>Select an account position to review its close.</p></div></div><ul className="ug-position-list" aria-label="Local open positions">{positions.map(position => <li key={position.id}><button className={`ug-position-row ${selected?.id === position.id ? 'selected' : ''}`} aria-pressed={selected?.id === position.id} onClick={() => setSelectedId(position.id)}><span className="ug-position-market"><LocalToken symbol={position.symbol} /><span><strong>{position.market}<span className={`ug-side ug-side-${position.side}`}>{label(position.side)}</span></strong><small>{position.marginMode === 'isolated' ? 'Phoenix / Solflare · Isolated' : 'Phoenix · Cross'}</small></span></span><span className="ug-position-size"><strong>{money(position.sizeUsd)}</strong><small>{position.baseQuantity} {position.symbol}</small></span><span className="ug-position-pnl"><strong className={position.pnlUsd >= 0 ? 'ug-positive' : 'ug-negative'}>{money(position.pnlUsd)}</strong><span className={`ug-protection-pill ug-protection-${position.protection}`}>{position.protection === 'protected' ? 'SL covered' : 'No stop loss'}</span></span></button></li>)}</ul>{!positions.length && <div className="ug-empty"><h3>No open local positions</h3><p>Review remaining orders or reset the local test for another take.</p></div>}<div className="ug-panel-footer"><span>Decoded local account state</span><span>Fixture signer only</span></div></section>
        <aside className="ug-panel ug-inspector" aria-label="Local position inspector">{selected ? <><div className="ug-panel-eyebrow"><span>LOCAL POSITION</span><span>{label(selected.marginMode)} margin</span></div><div className="ug-inspector-heading"><div><h2>{selected.market}</h2><span className={`ug-side ug-side-${selected.side}`}>{label(selected.side)}</span></div><FlaskConical size={22} aria-hidden="true" /></div><ProtectionStatus value={selected.protection} /><dl className="ug-inspector-metrics"><div><dt>Position size</dt><dd>{money(selected.sizeUsd)}</dd></div><div><dt>Base quantity</dt><dd>{selected.baseQuantity} {selected.symbol}</dd></div><div><dt>Entry price</dt><dd>{money(selected.entryPrice)}</dd></div><div><dt>Mark price</dt><dd>{money(selected.markPrice)}</dd></div></dl><div className="ug-section-mini"><h3>Linked orders</h3><span>{linked.length}</span></div><div className="ug-linked-list">{linked.map(order => <div className="ug-linked-order" key={order.id}><span className={`order-direction-icon ${order.kind === 'stop-loss' ? 'stop' : 'take'}`}><DimensionalIcon kind={order.kind} /></span><div className="ug-linked-copy"><strong>{label(order.kind)}</strong><span>{order.sizing === 'fixed' ? `${order.baseLots ?? '—'} native lots · fixed · reduce-only` : order.sizing === 'percentage' ? `${order.sizePercent ?? '—'}% · reduce-only` : 'Full remaining position · reduce-only'}</span></div><strong>{money(order.triggerPrice)}</strong></div>)}</div><div className="ug-account-id"><span>Local trading account</span><code title={selected.accountId}>{short(selected.accountId)}</code></div><div className="pl-inspector-actions"><StatefulButton className="ug-button ug-button-primary" aria-label="Review local close" state={busy === 'prepare' ? 'loading' : 'idle'} loadingText="Simulating local close" disabled={disabled} onClick={() => void prepare({ action: 'close', positionId: selected.id, slippageBps: 100 })}>Review close<ArrowRight size={15} aria-hidden="true" /></StatefulButton><StatefulButton className="ug-button ug-button-secondary" variant="secondary" aria-label="Manage TP/SL and partial exit" disabled={disabled} onClick={() => setManagementPosition(selected)}>TP/SL &amp; partial exit<ArrowRight size={15} aria-hidden="true" /></StatefulButton></div><p className="ug-action-hint">Reduce-only close. Read the result before canceling remaining protection.</p></> : <div className="ug-empty"><h3>Choose a local position</h3><p>Closed accounts remain available in transaction receipts.</p></div>}</aside></div>}
      {(showOrders || view === 'overview') && <section className="ug-panel pl-orders" aria-label="Local trigger orders"><div className="ug-section-heading"><div><h2>Local TP/SL orders <span className="ug-count">{orders.length}</span></h2><p>Review and cancel the exact trigger you select.</p></div></div>{orders.map(order => <LocalOrderRow key={order.id} order={order} loose={looseOrders.some(item => item.id === order.id)} disabled={disabled} onCancel={() => void prepare({ action: 'cancel', orderIds: [order.id] })} />)}{!orders.length && <div className="ug-empty"><h3>No local trigger orders</h3><p>Reset the test to restore the original positions and protection.</p></div>}</section>}
      {view === 'health' && <section className="ug-panel" aria-label="Local health findings"><div className="ug-section-heading"><div><h2>Local account checks</h2><p>Position and order associations read from this local snapshot.</p></div></div>{looseOrders.map(order => <div className="pl-health-row" key={order.id}><DimensionalIcon kind={order.kind} /><div><h3>{order.market}: loose {order.kind}</h3><p>No matching open local position · {label(order.marginMode)} margin</p></div><button className="ug-button ug-button-secondary" disabled={disabled} onClick={() => void prepare({ action: 'cancel', orderIds: [order.id] })}>Review cancellation</button></div>)}{positions.filter(position => position.protection === 'unprotected').map(position => <div className="pl-health-row" key={position.id}><DimensionalIcon kind="warning" /><div><h3>{position.market}: no stop-loss order</h3><p>{label(position.marginMode)} account</p></div><button className="ug-text-button" onClick={() => { setSelectedId(position.id); setManagementPosition(position); }}>Manage TP/SL<ArrowRight size={14} aria-hidden="true" /></button></div>)}{!looseOrders.length && positions.every(position => position.protection === 'protected') && <div className="ug-empty"><CircleCheck size={24} aria-hidden="true" /><h3>No loose orders in this local snapshot</h3><p>Run a local close, then inspect the remaining TP/SL accounts.</p></div>}</section>}
      {view === 'receipts' && (receipts.length ? <div className="pl-receipts">{receipts.map(receipt => <LocalReceipt key={receipt.id} receipt={receipt} />)}</div> : <section className="ug-panel ug-empty"><h2>No signed local actions yet</h2><p>Review a position close or exact cancellation to create execution evidence.</p><button className="ug-button ug-button-secondary" onClick={() => onViewChange?.('positions')}>Go to local positions<ArrowRight size={15} aria-hidden="true" /></button></section>)}
      {view !== 'receipts' && receipts[0] && <LocalReceipt receipt={receipts[0]} />}
      </motion.div></>}
    {managementPosition && snapshot && <PhoenixLocalManagementDialog owner={snapshot.owner} position={managementPosition} orders={snapshot.orders} venue={venue} fixedSizeProtection={status?.capabilities.fixedSizeProtection === true} onBusyChange={setManagementBusy} onClose={() => { if (!managementBusy) setManagementPosition(null); }} onCompleted={submitted => { setSnapshot(submitted.workspace); setReceipts(previous => [submitted.receipt, ...previous.filter(receipt => receipt.id !== submitted.receipt.id)]); setManagementPosition(null); onViewChange?.('receipts'); }} />}
    {plan && <LocalReview plan={plan} busy={busy === 'submit'} error={reviewError} onApprove={() => void approve()} onClose={() => { if (!busy) { setPlan(null); setReviewError(null); } }} />}
  </div></MotionConfig>;
}

function LocalOrderRow({ order, loose, disabled, onCancel }: { order: LocalPhoenixOrder; loose: boolean; disabled: boolean; onCancel: () => void }) {
  return <article className="pl-order-row" data-order-id={order.id}><span className={`order-direction-icon ${order.kind === 'stop-loss' ? 'stop' : 'take'}`}><DimensionalIcon kind={order.kind} /></span><div><h3>{order.market} · {label(order.kind)}</h3><p>{label(order.marginMode)} margin · {loose ? 'Loose order' : 'Position linked'} · {order.sizing === 'fixed' ? `${order.baseLots ?? '—'} fixed native lots` : order.sizing === 'percentage' ? `Native ${order.sizePercent ?? '—'}% sizing` : 'Full remaining position'} · reduce-only</p><code title={order.id}>{short(order.id)}</code></div><div className="pl-order-trigger"><span>Trigger price</span><strong>{money(order.triggerPrice)}</strong><small>{order.baseQuantity} {order.symbol}</small></div><button className="ug-button ug-button-secondary" disabled={disabled} onClick={onCancel} aria-label={`Review cancellation ${order.id}`}>Review cancellation</button></article>;
}

