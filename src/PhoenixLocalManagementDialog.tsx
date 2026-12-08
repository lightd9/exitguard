import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, Pencil, Plus, ScanLine, Trash2, X, Zap } from 'lucide-react';
import { StatefulButton } from './components/motion/button/stateful';
import { useDialogDismiss } from './dialogDismiss';
import { decimalToLots, executionPriceAtSlippage, lotsToDecimal, positionCoverage, priceAtTick, reductionLots } from './phoenix-local-management';
import type {
  LocalPhoenixOrder,
  LocalPhoenixPosition,
  LocalPhoenixPrepared,
  LocalPhoenixPrepareRequest,
  LocalPhoenixProtectionChange,
  LocalPhoenixReceipt,
  LocalPhoenixSubmitted,
} from '../server/phoenix-local-types';
import './phoenix-local-management.css';

type Mode = 'reduce' | 'protection';
type ReductionChoice = '25' | '50' | '75' | 'custom';
type Phase = 'editing' | 'preparing' | 'review' | 'submitting' | 'complete';

interface ProtectionDraft extends LocalPhoenixProtectionChange {
  key: string;
  dirty: boolean;
}

export interface PhoenixLocalManagementDialogProps {
  owner: string;
  position: LocalPhoenixPosition;
  orders: LocalPhoenixOrder[];
  venue: 'phoenix' | 'solflare';
  fixedSizeProtection: boolean;
  onClose: () => void;
  onCompleted: (submitted: LocalPhoenixSubmitted) => void;
  onBusyChange?: (busy: boolean) => void;
}

const endpoint = '/api/phoenix-local';
const money = (value: number | null, digits = 2) => value === null
  ? 'Unavailable'
  : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: digits, minimumFractionDigits: digits }).format(value);
const title = (value: string) => value.replace(/-/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
const signedLots = (position: LocalPhoenixPosition) => BigInt(position.baseLots);
const absoluteLots = (position: LocalPhoenixPosition) => { const value = signedLots(position); return value < 0n ? -value : value; };

async function request<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${endpoint}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload && typeof payload === 'object' && 'error' in payload ? String(payload.error) : `Local Phoenix service returned ${response.status}.`);
  return payload as T;
}

function ensureLocal(value: { network: string; runtime: string }) {
  if (value.network !== 'localnet' || value.runtime !== 'litesvm') throw new Error('This editor only accepts the isolated local Phoenix runtime.');
}

function defaultDraft(position: LocalPhoenixPosition, kind: 'stop-loss' | 'take-profit'): ProtectionDraft {
  const long = position.side === 'long';
  const isTake = kind === 'take-profit';
  const trigger = (isTake === long ? position.markPrice * 1.05 : position.markPrice * .95);
  return { key: `${kind}-${crypto.randomUUID()}`, kind, triggerPrice: priceAtTick(String(trigger), position.tickSizeUsd ?? '0.01'), sizing: 'full-position', executionStyle: 'ioc', dirty: true };
}

function existingDraft(order: LocalPhoenixOrder): ProtectionDraft {
  const fixed = order.sizing === 'fixed' || order.sizing === 'percentage';
  return { key: order.id, kind: order.kind, orderId: order.id, triggerPrice: String(order.triggerPrice), executionPrice: String(order.executionPrice), sizing: fixed ? 'fixed' : 'full-position', baseLots: fixed ? order.baseLots : undefined, executionStyle: order.executionStyle ?? 'ioc', dirty: false };
}

function PhaseStrip({ phase, receipt }: { phase: Phase; receipt?: LocalPhoenixReceipt }) {
  const labels = ['submitted', 'accepted', 'filled', 'verified'] as const;
  const reached = phase === 'complete' ? 3 : phase === 'submitting' ? 1 : -1;
  return <ol className="plm-phases" aria-label="Native transaction phases">{labels.map((label, index) => {
    const active = receipt?.phases?.includes(label) || index <= reached;
    return <li className={active ? 'active' : ''} key={label}><span>{active ? <Check size={12} aria-hidden="true" /> : index + 1}</span>{title(label)}</li>;
  })}</ol>;
}

function PositionFacts({ owner, position, venue }: { owner: string; position: LocalPhoenixPosition; venue: 'phoenix' | 'solflare' }) {
  const [expanded, setExpanded] = useState(() => window.matchMedia('(min-width: 761px)').matches);
  useEffect(() => {
    const screen = window.matchMedia('(min-width: 761px)');
    const update = () => setExpanded(screen.matches);
    screen.addEventListener('change', update);
    return () => screen.removeEventListener('change', update);
  }, []);
  return <details className="plm-position-context" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}><summary>Position details<span>{title(position.side)} · {money(position.sizeUsd)}</span></summary><dl className="plm-facts">
    <div><dt>Protocol / interface</dt><dd>Phoenix · {venue === 'solflare' ? 'Solflare Perps' : 'Phoenix Trade'}</dd></div>
    <div className="plm-account-details"><dt>Account details</dt><dd><details><summary>Owner &amp; subaccount {position.subaccountIndex}</summary><span>Owner</span><code>{owner}</code><span>Account</span><code>{position.accountId}</code></details></dd></div>
    <div><dt>Market / side</dt><dd>{position.market} · <strong className={`plm-side ${position.side}`}>{title(position.side)}</strong></dd></div>
    <div><dt>Size</dt><dd><strong>{position.baseLots}</strong> native lots · {lotsToDecimal(position.baseLots, position.baseLotDecimals ?? 0)} {position.symbol} · {money(position.sizeUsd)}</dd></div>
    <div><dt>Entry / mark</dt><dd>{money(position.entryPrice)} / {money(position.markPrice)}</dd></div>
    <div><dt>Margin</dt><dd>{title(position.marginMode)} · collateral {position.collateralUsd === null ? 'account-level / unavailable here' : money(position.collateralUsd)}</dd></div>
  </dl></details>;
}

function ProtectionRow({ draft, position, supportsFixed, slippageBps, onChange, onDelete, onBreakEven }: { draft: ProtectionDraft; position: LocalPhoenixPosition; supportsFixed: boolean; slippageBps: number; onChange: (patch: Partial<ProtectionDraft>) => void; onDelete: () => void; onBreakEven: () => void }) {
  const tick = position.tickSizeUsd ?? '0.01';
  let requestedLots = absoluteLots(position);
  if (draft.sizing === 'fixed') { try { requestedLots = /^[1-9]\d*$/.test(draft.baseLots ?? '') ? BigInt(draft.baseLots!) : 0n; } catch { requestedLots = 0n; } }
  const priceNumber = Number(draft.triggerPrice);
  const validPrice = Number.isFinite(priceNumber) && priceNumber > 0;
  const underlyingMove = validPrice ? (priceNumber / position.entryPrice - 1) * 100 : null;
  const estimatedPnl = validPrice && requestedLots > 0n ? (priceNumber - position.entryPrice) * Number(requestedLots) / 10 ** (position.baseLotDecimals ?? 0) * (position.side === 'long' ? 1 : -1) : null;
  let executionPreview = '';
  try {
    const trigger = priceAtTick(draft.triggerPrice, tick);
    executionPreview = draft.executionPrice ? priceAtTick(draft.executionPrice, tick)
      : draft.executionStyle === 'limit' ? trigger
        : executionPriceAtSlippage(trigger, tick, position.side, slippageBps);
  } catch { /* invalid draft is shown inline and cannot be prepared */ }
  return <article className="plm-protection-row">
    <div className="plm-row-heading"><div><span className={`plm-order-dot ${draft.kind}`} /> <strong>{title(draft.kind)}</strong>{draft.orderId && <code>{draft.orderId.slice(0, 12)}…</code>}</div><button className="plm-icon-button" type="button" aria-label={`Remove ${draft.kind} draft`} onClick={onDelete}><Trash2 size={15} aria-hidden="true" /></button></div>
    <div className="plm-form-grid">
      <label>Trigger price <input inputMode="decimal" value={draft.triggerPrice} onChange={event => onChange({ triggerPrice: event.target.value, dirty: true })} aria-describedby={`${draft.key}-tick`} /></label>
      <label>Execution style <select value={draft.executionStyle ?? 'ioc'} onChange={event => onChange({ executionStyle: event.target.value as 'ioc' | 'limit', dirty: true })}><option value="ioc">IOC · {slippageBps} bps cap</option><option value="limit">Limit at execution price</option></select></label>
      <label>Execution price <input inputMode="decimal" value={draft.executionPrice ?? ''} placeholder={draft.executionStyle === 'limit' ? draft.triggerPrice : `Derived: ${executionPreview || 'enter a valid trigger'}`} onChange={event => onChange({ executionPrice: event.target.value || undefined, dirty: true })} /></label>
      <label>Sizing <select value={draft.sizing} onChange={event => onChange({ sizing: event.target.value as 'full-position' | 'fixed', baseLots: event.target.value === 'fixed' ? draft.baseLots : undefined, dirty: true })}><option value="full-position">Full remaining position</option>{supportsFixed && <option value="fixed">Fixed native lots</option>}</select></label>
      {draft.sizing === 'fixed' && <label>Native lots <input inputMode="numeric" pattern="[0-9]*" value={draft.baseLots ?? ''} placeholder="e.g. 250" onChange={event => onChange({ baseLots: event.target.value, dirty: true })} /><small>{draft.baseLots && /^\d+$/.test(draft.baseLots) ? `${lotsToDecimal(draft.baseLots, position.baseLotDecimals ?? 0)} ${position.symbol}` : 'Positive integer; no float rounding'}</small></label>}
    </div>
    <div className="plm-row-actions"><span id={`${draft.key}-tick`}>Tick {tick} · trigger source Phoenix composite mark</span><button type="button" className="plm-link-button" onClick={onBreakEven}><Zap size={13} aria-hidden="true" />Use entry as break-even</button></div>
    <p className="plm-execution-preview">{executionPreview ? `${draft.executionStyle === 'limit' ? 'Limit' : `IOC ${slippageBps} bps`} execution cap: ${executionPreview}` : 'Execution cap unavailable until the trigger is valid and tick-aligned.'}</p>
    <p className="plm-estimate">{underlyingMove === null ? 'Enter a valid trigger to preview.' : `Underlying price move ${underlyingMove >= 0 ? '+' : ''}${underlyingMove.toFixed(2)}% from entry · estimated PnL ${money(estimatedPnl)} before costs.`} This is price change, not return on margin; fills, fees, funding, and slippage can differ.</p>
  </article>;
}

export default function PhoenixLocalManagementDialog({ owner, position, orders, venue, fixedSizeProtection, onClose, onCompleted, onBusyChange }: PhoenixLocalManagementDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode>('reduce');
  const [choice, setChoice] = useState<ReductionChoice>('25');
  const [customLots, setCustomLots] = useState('');
  const [slippageBps, setSlippageBps] = useState(100);
  const [drafts, setDrafts] = useState<ProtectionDraft[]>([]);
  const [cancelIds, setCancelIds] = useState<string[]>([]);
  const [plan, setPlan] = useState<LocalPhoenixPrepared | null>(null);
  const [receipt, setReceipt] = useState<LocalPhoenixReceipt | undefined>();
  const [phase, setPhase] = useState<Phase>('editing');
  const [error, setError] = useState<string | null>(null);
  const supportsFixed = fixedSizeProtection;
  const precision = position.baseLotDecimals ?? 0;
  const busy = phase === 'preparing' || phase === 'submitting';
  const dismiss = useDialogDismiss(onClose, busy);
  const currentProtection = useMemo(() => orders.filter(order => order.positionId === position.id), [orders, position.id]);
  let customReduction: bigint | null = null;
  let customInputError: string | null = null;
  if (mode === 'reduce' && choice === 'custom' && customLots) {
    try { customReduction = decimalToLots(customLots, precision); if (customReduction >= absoluteLots(position)) throw new Error('A partial reduction must leave at least one native lot.'); }
    catch (cause) { customInputError = cause instanceof Error ? cause.message : 'Enter a supported native quantity.'; }
  }
  useEffect(() => { dialogRef.current?.showModal(); return () => { if (dialogRef.current?.open) dialogRef.current.close(); }; }, []);
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);

  const updateDraft = (key: string, patch: Partial<ProtectionDraft>) => setDrafts(previous => previous.map(draft => draft.key === key ? { ...draft, ...patch } : draft));
  const removeDraft = (key: string) => setDrafts(previous => previous.filter(draft => draft.key !== key));
  const addDraft = (kind: 'stop-loss' | 'take-profit') => setDrafts(previous => [...previous, defaultDraft(position, kind)]);
  const editExisting = (order: LocalPhoenixOrder) => setDrafts(previous => previous.some(draft => draft.key === order.id) ? previous : [...previous, existingDraft(order)]);
  const toggleCancel = (id: string) => { setDrafts(previous => previous.filter(draft => draft.key !== id)); setCancelIds(previous => previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id]); };
  const editOrder = (order: LocalPhoenixOrder) => { setCancelIds(previous => previous.filter(id => id !== order.id)); editExisting(order); };
  const useBreakEven = (draft: ProtectionDraft) => updateDraft(draft.key, { triggerPrice: priceAtTick(String(position.entryPrice), position.tickSizeUsd ?? '0.01'), dirty: true });

  const buildRequest = (): LocalPhoenixPrepareRequest => {
    if (mode === 'reduce') {
      const reduction = choice === 'custom'
        ? { baseLots: decimalToLots(customLots, precision).toString() }
        : { percentageBps: Number(choice) * 100 };
      if (choice === 'custom') { const lots = decimalToLots(customLots, precision); const positionLots = absoluteLots(position); if (lots >= positionLots) throw new Error('A partial reduction must leave at least one native lot. Use the existing full-close action for 100%.'); }
      else reductionLots(position.baseLots, Number(choice) * 100);
      return { action: 'reduce', positionId: position.id, expectedBaseLots: position.baseLots, reduction, venue, slippageBps };
    }
    const changes = drafts.filter(draft => draft.dirty).map(draft => {
      const triggerPrice = priceAtTick(draft.triggerPrice, position.tickSizeUsd ?? '0.01');
      const executionPrice = draft.executionPrice ? priceAtTick(draft.executionPrice, position.tickSizeUsd ?? '0.01')
        : draft.executionStyle === 'limit' ? triggerPrice
          : executionPriceAtSlippage(triggerPrice, position.tickSizeUsd ?? '0.01', position.side, slippageBps);
      const { key: _key, dirty: _dirty, ...change } = draft;
      return { ...change, triggerPrice, executionPrice };
    });
    if (!changes.length && !cancelIds.length) throw new Error('Choose an existing protection order to edit/cancel or add a new one.');
    for (const change of changes) {
      if (!/^\d+(?:\.\d+)?$/.test(change.triggerPrice) || Number(change.triggerPrice) <= 0) throw new Error('Every trigger needs a positive decimal price.');
      if (change.executionPrice && (!/^\d+(?:\.\d+)?$/.test(change.executionPrice) || Number(change.executionPrice) <= 0)) throw new Error('Execution price must be positive and decimal.');
      if (change.sizing === 'fixed') { if (!supportsFixed) throw new Error('Fixed quantity protection is unavailable for this native capability.'); if (!/^[1-9]\d*$/.test(change.baseLots ?? '')) throw new Error('Fixed protection requires positive integer native lots.'); if (BigInt(change.baseLots!) > absoluteLots(position)) throw new Error('Fixed protection exceeds the current native position.'); }
    }
    return { action: 'protection', positionId: position.id, expectedBaseLots: position.baseLots, venue, slippageBps, protection: { changes, cancelOrderIds: cancelIds.length ? cancelIds : undefined } };
  };

  async function prepare() {
    if (phase !== 'editing') return;
    setError(null); setPhase('preparing');
    try { const prepared = await request<LocalPhoenixPrepared>('prepare', buildRequest()); ensureLocal(prepared); if (!prepared.summary.simulation.ok || !prepared.summary.reduceOnly) throw new Error('Native simulation did not prove a reduce-only action.'); setPlan(prepared); setPhase('review'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not prepare the native action.'); setPhase('editing'); }
  }
  async function submit() {
    if (!plan || phase !== 'review') return;
    setError(null); setPhase('submitting');
    try { const submitted = await request<LocalPhoenixSubmitted>('submit', { id: plan.id, messageHash: plan.messageHash }); ensureLocal(submitted.receipt); if (!submitted.receipt.verified || submitted.receipt.messageHash !== plan.messageHash) throw new Error('The native result was not verified against the reviewed transaction.'); setReceipt(submitted.receipt); setPhase('complete'); onCompleted(submitted); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Native execution failed. Refresh the local accounts before retrying.'); setPhase('review'); }
  }
  const close = () => { if (!busy) onClose(); };
  return <dialog ref={dialogRef} className="modal plm-dialog" aria-labelledby="plm-title" aria-describedby="plm-subtitle" {...dismiss} onCancel={event => { event.preventDefault(); close(); }} aria-busy={busy}>
    <div className="plm-header"><div><div className="plm-kicker"><ScanLine size={13} aria-hidden="true" /> LOCALNET · NATIVE PHOENIX</div><h2 id="plm-title">Manage {position.market}</h2><p id="plm-subtitle">Protection and partial exits stay bound to this account and current native position.</p></div><button className="plm-icon-button" type="button" disabled={busy} aria-label="Close management dialog" onClick={close}><X size={19} aria-hidden="true" /></button></div>
    <div className="plm-body"><PositionFacts owner={owner} position={position} venue={venue} /><div className="plm-editor">{!plan && <>
      <div className="plm-tabs" role="tablist" aria-label="Position management"><button type="button" role="tab" aria-selected={mode === 'reduce'} className={mode === 'reduce' ? 'active' : ''} onClick={() => { if (!busy) { setMode('reduce'); setPlan(null); setPhase('editing'); } }}>Partial exit</button><button type="button" role="tab" aria-selected={mode === 'protection'} className={mode === 'protection' ? 'active' : ''} onClick={() => { if (!busy) { setMode('protection'); setPlan(null); setPhase('editing'); } }}>TP / SL protection</button></div>
      {mode === 'reduce' ? <section className="plm-section" aria-label="Partial exit editor"><div className="plm-section-heading"><div><h3>Reduce exposure</h3><p>Reduce-only native lots. This does not withdraw the same percentage of collateral.</p></div><span className="plm-native-badge">IOC · {slippageBps} bps cap · reduce-only</span></div><div className="plm-choice-grid" role="group" aria-label="Reduction amount">{(['25', '50', '75', 'custom'] as ReductionChoice[]).map(value => <button type="button" key={value} className={choice === value ? 'active' : ''} onClick={() => { setChoice(value); setError(null); }}>{value === 'custom' ? 'Custom' : `${value}%`}</button>)}</div>{choice === 'custom' && <label className="plm-field">Custom reduction in native units<input autoFocus inputMode="decimal" value={customLots} placeholder={lotsToDecimal(absoluteLots(position) / 4n, precision)} onChange={event => setCustomLots(event.target.value)} aria-invalid={!!customInputError} /><small>Enter {position.symbol} units; converted to exact integer lots with {precision} decimal places.</small>{customInputError && <em>{customInputError}</em>}</label>}<div className="plm-reduction-preview"><span>Requested reduction</span><strong>{customReduction !== null ? `${lotsToDecimal(customReduction, precision)} ${position.symbol}` : choice === 'custom' ? 'Enter a valid quantity' : `${choice}% of current lots`}</strong><span>Expected remaining</span><strong>{customReduction !== null ? `${lotsToDecimal(absoluteLots(position) - customReduction, precision)} ${position.symbol}` : choice === 'custom' ? '—' : `${100 - Number(choice)}% of current lots`}</strong></div><p className="plm-caveat">The result reports actual fills and remaining exposure. Known fees, funding, slippage, and collateral withdrawal are not fabricated.</p></section> : <section className="plm-section" aria-label="Protection editor"><div className="plm-section-heading"><div><h3>Native TP / SL</h3><p>Full remaining-position and fixed native-lot conditionals are separate protocol order types.</p></div><span className="plm-native-badge">{supportsFixed ? 'Fixed lots supported' : 'Full position only'}</span></div><details className={`plm-protection-settings ${drafts.length ? 'has-draft' : ''}`} open={drafts.length === 0}><summary>Coverage, slippage &amp; existing orders</summary><div className="plm-coverage"><strong>Current coverage</strong>{(['stop-loss', 'take-profit'] as const).map(kind => { const value = positionCoverage(currentProtection, kind, position.baseLots); const bps = absoluteLots(position) > 0n ? Number(value.lots * 10_000n / absoluteLots(position)) : 0; return <span key={kind}>{title(kind)} <b>{value.mode === 'full' ? '100% · full remaining' : `${lotsToDecimal(value.lots, precision)} ${position.symbol} · ${(bps / 100).toFixed(2)}%`}</b></span>; })}</div><label className="plm-slippage">IOC slippage limit <select value={slippageBps} onChange={event => setSlippageBps(Number(event.target.value))}><option value={50}>0.50%</option><option value={100}>1.00%</option><option value={200}>2.00%</option><option value={500}>5.00%</option></select><span>Direction-aware cap derived from the trigger and rounded to native market ticks.</span></label><details className="plm-existing-orders" open={drafts.length === 0}><summary>Existing protection ({currentProtection.length})</summary>{currentProtection.length ? currentProtection.map(order => <div className="plm-existing-row" key={order.id}><div><strong>{title(order.kind)}</strong><span>{money(order.triggerPrice)} trigger · {money(order.executionPrice)} execution · {order.triggerPriceSource ?? 'Phoenix composite mark'}</span><span>{order.sizing === 'fixed' ? `${order.baseLots ?? '—'} native lots` : order.sizing === 'percentage' ? `Native ${order.sizePercent ?? '—'}% position sizing` : 'Full remaining position'} · {order.executionStyle ?? 'IOC'}</span></div><button type="button" className="plm-small-button" onClick={() => editOrder(order)}><Pencil size={13} aria-hidden="true" />Edit</button><button type="button" className={`plm-small-button ${cancelIds.includes(order.id) ? 'selected' : ''}`} onClick={() => toggleCancel(order.id)}>{cancelIds.includes(order.id) ? 'Will cancel' : 'Cancel'}</button></div>) : <p className="plm-empty">No active TP/SL is linked to this position.</p>}</details></details><div className="plm-add-actions"><button type="button" className="plm-small-button" onClick={() => addDraft('stop-loss')}><Plus size={14} aria-hidden="true" />Add stop-loss</button><button type="button" className="plm-small-button" onClick={() => addDraft('take-profit')}><Plus size={14} aria-hidden="true" />Add take-profit</button></div>{drafts.map(draft => <ProtectionRow key={draft.key} draft={draft} position={position} supportsFixed={supportsFixed} slippageBps={slippageBps} onChange={patch => updateDraft(draft.key, patch)} onDelete={() => removeDraft(draft.key)} onBreakEven={() => useBreakEven(draft)} />)}<p className="plm-caveat">Break-even uses entry price only. Fees, funding, slippage, and guaranteed fill are excluded. Trigger source: Phoenix composite mark.</p></section>}
      </>}{plan && <section className="plm-review" aria-label="Native transaction review"><div className="plm-review-heading"><div><h3>Review exact native change</h3><p>Re-read, simulate, then approve the reviewed transaction.</p></div><span className="plm-native-badge">Simulation passed</span></div><PhaseStrip phase={phase} /><div className="plm-review-grid"><div><span>Action</span><strong>{title(plan.summary.action)}</strong></div><div><span>Target</span><strong>{plan.summary.market} · {title(plan.summary.marginMode)} · {position.side} · reduce-only</strong></div>{plan.summary.reduction && <><div><span>Requested reduction</span><strong>{plan.summary.reduction.requestedBaseLots} lots · {lotsToDecimal(plan.summary.reduction.requestedBaseLots, precision)} {position.symbol}</strong></div><div><span>Expected remaining</span><strong>{plan.summary.reduction.expectedRemainingBaseLots} lots · {lotsToDecimal(plan.summary.reduction.expectedRemainingBaseLots, precision)} {position.symbol}</strong></div><div><span>Estimated trading PnL at current mark</span><strong>{money(plan.summary.reduction.estimatedTradingPnlUsd)}</strong></div><div><span>Costs / collateral change</span><strong>Unknown · excluded</strong></div></>}{plan.summary.protection && <><div><span>Price source</span><strong>{plan.summary.protection.priceSource}</strong></div><div><span>Replacement</span><strong>Atomic native transaction</strong></div></>}</div>{plan.summary.protection && <div className="plm-review-orders"><h4>Exact protection changes</h4>{plan.summary.protection.removedOrderIds.map(id => <div key={`remove-${id}`}><span>Cancel</span><strong>{id}</strong></div>)}{plan.summary.protection.addedOrders.map((order, index) => <div key={`${order.kind}-${index}`}><span>{title(order.kind)} · {order.sizing === 'fixed' ? `fixed ${order.baseLots} lots` : 'full remaining position'}</span><strong>Trigger {order.triggerPrice} · execution {order.executionPrice} · {order.executionStyle ?? 'IOC'}</strong></div>)}</div>}{receipt && <p className="plm-success" role="status"><Check size={14} aria-hidden="true" /> Verified {receipt.phases?.join(' → ') ?? 'native transaction'} · {receipt.signature.slice(0, 14)}…</p>}</section>}
      {error && <p className="plm-error" role="alert">{error}</p>}
    </div></div><div className="plm-footer">{(phase === 'review' || phase === 'submitting') && <button type="button" className="ug-button ug-button-secondary" disabled={busy} onClick={() => { setPlan(null); setPhase('editing'); setError(null); }}>Edit change</button>}{(phase === 'editing' || phase === 'preparing') && <button type="button" className="ug-button ug-button-secondary" disabled={busy} onClick={close}>Close</button>}{(phase === 'review' || phase === 'submitting') ? <StatefulButton className="ug-button ug-button-primary" state={phase === 'submitting' ? 'loading' : 'idle'} loadingText="Executing locally" disabled={busy} onClick={() => void submit()}>Approve native change<ArrowRight size={15} aria-hidden="true" /></StatefulButton> : phase !== 'complete' ? <StatefulButton className="ug-button ug-button-primary" state={phase === 'preparing' ? 'loading' : 'idle'} loadingText="Simulating native change" disabled={busy} onClick={() => void prepare()}>Review simulation<ArrowRight size={15} aria-hidden="true" /></StatefulButton> : <button type="button" className="ug-button ug-button-primary" onClick={close}>Done<Check size={15} aria-hidden="true" /></button>}</div>
  </dialog>;
}
