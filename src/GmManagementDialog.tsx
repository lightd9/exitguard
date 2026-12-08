import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Check, CircleAlert, CircleCheck, RotateCcw, X } from 'lucide-react';
import { useDialogDismiss } from './dialogDismiss';
import { gmOrderReview, gmPositionReview, usd20Decimal, usd20FromDecimal, type GmManagementInput, type GmManagementReceipt } from './gm-management';
import type { ExitGuardController } from './ui-model';
import type { ManagedOrder, ManagedPosition, UniversalController } from './universal-types';
import type { PreparedAction } from './types';
import './gm-management.css';

export const GM_MANAGEMENT_HISTORY_KEY = 'exitguard.gm-management.history.v1';
export function readGmManagementHistory(): GmManagementReceipt[] {
  try { const value: unknown = JSON.parse(localStorage.getItem(GM_MANAGEMENT_HISTORY_KEY) ?? '[]'); return Array.isArray(value) ? value as GmManagementReceipt[] : []; }
  catch { return []; }
}

type Props = {
  position: ManagedPosition;
  orders: ManagedOrder[];
  controller: Pick<UniversalController, 'mode' | 'owner' | 'network'> & Pick<ExitGuardController, 'prepareManagement' | 'executeManagement' | 'resumeManagement' | 'managementPending' | 'managementJournal' | 'managementPhase' | 'managementBusy' | 'canSign' | 'walletSigningUnavailableReason'>;
  initialOrder?: ManagedOrder | null;
  onClose: () => void;
  onVerified: (receipt: GmManagementReceipt) => void;
};
type Operation = 'add' | 'update' | 'cancel';
const usd = (value: number | null) => value == null ? 'Unavailable' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 }).format(value);
const sideLabel = (side: string) => side === 'long' ? 'Long' : 'Short';

export default function GmManagementDialog({ position, orders, controller, initialOrder, onClose, onVerified }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const dismiss = useDialogDismiss(onClose, controller.managementBusy);
  const [kind, setKind] = useState<'stop-loss' | 'take-profit'>(initialOrder?.kind === 'take-profit' ? 'take-profit' : 'stop-loss');
  const [action, setAction] = useState<'reduce' | 'protect'>(initialOrder ? 'protect' : 'reduce');
  const [operation, setOperation] = useState<Operation>(initialOrder ? 'update' : 'add');
  const [orderId, setOrderId] = useState(initialOrder?.nativeId ?? '');
  const [basis, setBasis] = useState<'2500' | '5000' | '7500' | 'custom'>('2500');
  const [customSize, setCustomSize] = useState('');
  const [allowFullClose, setAllowFullClose] = useState(false);
  const [trigger, setTrigger] = useState(initialOrder?.triggerPrice == null ? '' : String(initialOrder.triggerPrice));
  const [acceptable, setAcceptable] = useState(initialOrder?.acceptablePrice == null ? '' : String(initialOrder.acceptablePrice));
  const [fixedSize, setFixedSize] = useState(initialOrder?.sizeUsdRaw ? usd20Decimal(initialOrder.sizeUsdRaw) : position.sizeUsdRaw ? usd20Decimal(position.sizeUsdRaw) : '');
  const [plan, setPlan] = useState<PreparedAction | null>(null);
  const [receipt, setReceipt] = useState<GmManagementReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const linked = useMemo(() => orders.filter(order => order.protocolId === 'gmtrade' && order.positionId === position.id && (order.kind === 'stop-loss' || order.kind === 'take-profit')), [orders, position.id]);
  const selectedOrder = linked.find(order => order.nativeId === orderId) ?? null;
  const rawPosition = position.sizeUsdRaw ? BigInt(position.sizeUsdRaw) : 0n;
  const groupOrders = linked.filter(order => order.kind === kind);
  const activeGroupRaw = groupOrders.reduce((sum, order) => sum + BigInt(order.sizeUsdRaw ?? '0'), 0n);
  const replacedOrderRaw = operation === 'update' && selectedOrder?.sizeUsdRaw ? BigInt(selectedOrder.sizeUsdRaw) : 0n;
  const proposedFixedRaw = (() => { try { return fixedSize.trim() ? BigInt(usd20FromDecimal(fixedSize)) : 0n; } catch { return 0n; } })();
  const fixedGroupFits = operation === 'cancel' || proposedFixedRaw + activeGroupRaw - replacedOrderRaw <= rawPosition;
  const canNativeAct = controller.mode === 'live' && controller.canSign && position.protocolId === 'gmtrade';
  const pending = controller.managementPending;

  useEffect(() => { const element = dialog.current; element?.showModal(); return () => element?.close(); }, []);

  const buildInput = (): GmManagementInput => {
    const expectedPosition = gmPositionReview(position);
    if (action === 'reduce') {
      const reduction = basis === 'custom' ? { sizeUsdRaw: usd20FromDecimal(customSize), acknowledgeNativeFullClose: allowFullClose } : { bps: Number(basis), acknowledgeNativeFullClose: allowFullClose };
      return { kind: 'reduce', targetId: position.nativeId, expectedPosition, reduction };
    }
    if (operation === 'cancel') {
      if (!selectedOrder) throw new Error('Choose the active order to cancel.');
      return { kind: 'protect', targetId: position.nativeId, expectedPosition, protection: { operation, kind, orderId: selectedOrder.nativeId, expectedOrderRevision: gmOrderReview(selectedOrder).expectedOrderRevision } };
    }
    if (!trigger.trim() || !/^(0|[1-9]\d*)(\.\d+)?$/.test(trigger.trim()) || Number(trigger) <= 0) throw new Error('Enter a positive trigger price.');
    if (!acceptable.trim() || !/^(0|[1-9]\d*)(\.\d+)?$/.test(acceptable.trim()) || Number(acceptable) <= 0) throw new Error('Enter a positive acceptable execution price.');
    const sizeUsdRaw = usd20FromDecimal(fixedSize);
    if (BigInt(sizeUsdRaw) > rawPosition) throw new Error('Fixed trigger size cannot exceed the current position size.');
    if (!fixedGroupFits) throw new Error(`Fixed ${kind === 'stop-loss' ? 'stop-loss' : 'take-profit'} order sizes would exceed this position. Existing orders were counted without assuming OCO behavior.`);
    const common = { operation, kind, triggerPrice: trigger.trim(), acceptablePrice: acceptable.trim(), sizeUsdRaw } as const;
    return { kind: 'protect', targetId: position.nativeId, expectedPosition, protection: operation === 'update'
      ? { ...common, orderId: selectedOrder?.nativeId, expectedOrderRevision: selectedOrder ? gmOrderReview(selectedOrder).expectedOrderRevision : undefined }
      : common };
  };

  async function prepare() {
    setError(null); setPlan(null); setReceipt(null);
    if (!canNativeAct) { setError(controller.mode !== 'live' ? 'GMTrade native management requires Live mode and the connected position owner.' : controller.walletSigningUnavailableReason ?? 'Connect the wallet that owns this position to review a native action.'); return; }
    setBusy(true);
    try { const next = await controller.prepareManagement(buildInput()); setPlan(next); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not prepare the native GMTrade action.'); }
    finally { setBusy(false); }
  }

  async function execute() {
    if (!plan || busy) return;
    setBusy(true); setError(null);
    try { const result = await controller.executeManagement(buildInput()); setReceipt(result); onVerified(result); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'The native action did not finish verification.'); }
    finally { setBusy(false); }
  }

  async function resume() {
    if (!pending || busy) return;
    setBusy(true); setError(null);
    try { const result = await controller.resumeManagement(); if (result) { setReceipt(result); onVerified(result); } }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not verify the saved GMTrade request.'); }
    finally { setBusy(false); }
  }

  const phases = pending ? ['submitted', 'accepted', 'pending', 'partially-filled', 'filled', 'verified'] : ['review', 'signing', 'submitted', 'accepted', 'pending', 'partially-filled', 'filled', 'verified'];
  const phaseLabel = controller.managementPhase.replace(/-/g, ' ');
  const phaseIndex = phases.indexOf(controller.managementPhase);
  const showEditor = !plan && !receipt && !pending;

  return <dialog ref={dialog} className="modal ug-gm-management" aria-labelledby="gm-management-title" {...dismiss} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} aria-busy={busy}>
    <div className="modal-header"><div><span className="ug-panel-eyebrow">GMTRADE · POSITION MANAGEMENT</span><h2 id="gm-management-title">{receipt ? 'Action verified' : pending ? 'Resume saved action' : plan ? 'Review exact action' : `${position.market} · ${sideLabel(position.side)}`}</h2></div><button className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={19} aria-hidden="true" /></button></div>
    <div className="ug-gm-management-scope">
      <div className="ug-gm-scope-heading"><strong>{position.marginMode ?? 'isolated'} margin</strong><details className="ug-gm-account-details"><summary>Account details</summary><dl><div><dt>Owner</dt><dd>{controller.owner ?? 'Unavailable'}</dd></div><div><dt>Account</dt><dd>{position.accountId}</dd></div></dl></details></div>
      <dl className="ug-gm-scope-metrics"><div><dt>Position size</dt><dd>{position.sizeUsdRaw ? `$${usd20Decimal(position.sizeUsdRaw)}` : usd(position.sizeUsd)}</dd></div><div><dt>Entry price</dt><dd>{usd(position.entryPrice)}</dd></div><div><dt>Mark price</dt><dd>{usd(position.markPrice)}</dd></div></dl>
    </div>

    {showEditor && <div className="ug-gm-management-body">
      <label>Action<select value={action} onChange={event => { setAction(event.target.value as 'reduce' | 'protect'); setPlan(null); setError(null); }}><option value="reduce">Reduce position</option><option value="protect">Manage stop-loss / take-profit</option></select></label>
      {action === 'reduce' ? <>
        <fieldset className="ug-gm-presets"><legend>Reduction size</legend><div>{(['2500', '5000', '7500', 'custom'] as const).map(value => <button type="button" key={value} className={basis === value ? 'selected' : ''} aria-pressed={basis === value} onClick={() => setBasis(value)}>{value === 'custom' ? 'Custom' : `${Number(value) / 100}%`}</button>)}</div></fieldset>
        {basis === 'custom' && <label>Custom reduction · USD notional<input inputMode="decimal" value={customSize} onChange={event => setCustomSize(event.target.value)} placeholder="e.g. 12.50" /></label>}
        <p className="ug-gm-muted">Native reduction size and any min-size rounding are checked again before signing. A reduction does not withdraw the same percentage of collateral.</p>
        <label className="ug-gm-check"><input type="checkbox" checked={allowFullClose} onChange={event => setAllowFullClose(event.target.checked)} /><span>Allow GMTrade native minimum-size behavior to close the full position if required.</span></label>
      </> : <>
        <div className="ug-gm-form-grid"><label>Order type<select value={kind} onChange={event => { const next = event.target.value as 'stop-loss' | 'take-profit'; setKind(next); const first = linked.find(order => order.kind === next); setOrderId(first?.nativeId ?? ''); setOperation(first ? 'update' : 'add'); setTrigger(first?.triggerPrice == null ? '' : String(first.triggerPrice)); setAcceptable(first?.acceptablePrice == null ? '' : String(first.acceptablePrice)); setFixedSize(first?.sizeUsdRaw ? usd20Decimal(first.sizeUsdRaw) : position.sizeUsdRaw ? usd20Decimal(position.sizeUsdRaw) : ''); }}><option value="stop-loss">Stop-loss</option><option value="take-profit">Take-profit</option></select></label>
        <label>Change<select value={operation} onChange={event => { const next = event.target.value as Operation; setOperation(next); if (next !== 'add' && !selectedOrder) { const first = groupOrders[0]; setOrderId(first?.nativeId ?? ''); } }}><option value="add">Add fixed-size order</option><option value="update" disabled={!groupOrders.length}>Update existing order</option><option value="cancel" disabled={!groupOrders.length}>Cancel existing order</option></select></label></div>
        {operation !== 'add' && <label>Active {kind} order<select value={orderId} onChange={event => { const next = linked.find(order => order.nativeId === event.target.value); setOrderId(event.target.value); if (next) { setTrigger(next.triggerPrice == null ? '' : String(next.triggerPrice)); setAcceptable(next.acceptablePrice == null ? '' : String(next.acceptablePrice)); if (next.sizeUsdRaw) setFixedSize(usd20Decimal(next.sizeUsdRaw)); } }}>{groupOrders.map(order => <option key={order.nativeId} value={order.nativeId}>{order.nativeId} · {order.triggerPrice == null ? 'trigger unavailable' : `$${order.triggerPrice}`}</option>)}</select></label>}
        {operation !== 'cancel' && <><div className="ug-gm-form-grid"><label>Trigger price<input inputMode="decimal" value={trigger} onChange={event => setTrigger(event.target.value)} placeholder="Price to activate" /></label><label>Acceptable execution price<input inputMode="decimal" value={acceptable} onChange={event => setAcceptable(event.target.value)} placeholder="Execution price bound" /></label></div><label>Fixed order size · USD notional<input inputMode="decimal" value={fixedSize} onChange={event => setFixedSize(event.target.value)} placeholder="Position USD size" /></label>
          {kind === 'stop-loss' && position.entryPrice != null && <button type="button" className="ug-text-button" onClick={() => setTrigger(String(position.entryPrice))}>Set stop trigger to entry price</button>}
          <p className={fixedGroupFits ? 'ug-gm-muted' : 'ug-gm-error'}>{fixedGroupFits ? `Combined ${kind} order sizes fit this position.` : `Combined ${kind} order sizes exceed this position. Reduce the sizes first.`}</p>
          <details className="ug-gm-order-details"><summary>How these orders work</summary><p>This is a fixed-size order. It does not automatically resize with the position or cancel another order. Entry-price stops exclude fees, funding and slippage, so a break-even fill is not guaranteed. Simulation checks the trigger and execution bound against the current mark.</p></details>
        </>}
      </>}
      {error && <p className="ug-gm-error" role="alert">{error}</p>}
      {!canNativeAct && <p className="ug-gm-muted">{controller.mode === 'demo' ? 'Connect the position owner and switch to Live to use GMTrade native management. Demo actions are not presented as executed trades.' : controller.walletSigningUnavailableReason ?? 'Connect the wallet that owns this position to approve transactions.'}</p>}
      <div className="modal-footer"><button className="secondary-button" disabled={busy} onClick={onClose}>Close</button><button className="primary-button" disabled={!canNativeAct || busy || !position.sizeUsdRaw || (action === 'protect' && operation !== 'cancel' && !fixedGroupFits)} onClick={() => void prepare()}>{busy ? 'Preparing…' : 'Review simulation'}<ArrowRight size={15} /></button></div>
    </div>}

    {plan && !receipt && <div className="ug-gm-management-body"><div className="ug-gm-review"><CircleCheck size={21} aria-hidden="true" /><div><strong>Simulation passed · review bound to this exact action</strong><span>{plan.management?.operation.replace(/-/g, ' ')} · {plan.management?.orderKind ?? 'position reduction'} · {plan.management?.accountId} · {plan.management?.marginMode} margin</span></div></div><dl className="ug-gm-review-data"><div><dt>Initial / requested / expected remaining</dt><dd>${usd20Decimal(plan.management!.initialSizeUsdRaw)} / ${usd20Decimal(plan.management!.requestedSizeUsdRaw)} / ${usd20Decimal(plan.management!.expectedRemainingSizeUsdRaw)}</dd></div>{plan.management?.triggerPrice && <div><dt>Trigger / execution bound</dt><dd>${plan.management.triggerPrice} / ${plan.management.acceptablePrice ?? 'Unavailable'}</dd></div>}<div><dt>Price source</dt><dd>{plan.management?.priceSource ?? 'Unavailable'}</dd></div><div><dt>Estimated trading PnL at trigger</dt><dd>{usd(plan.management?.estimatedTradingPnlUsd ?? null)} · excludes unknown fees and funding</dd></div><div><dt>Collateral withdrawal</dt><dd>Not estimated</dd></div></dl>{plan.management?.nativeMayCloseFully && <p className="ug-gm-error" role="alert">Native minimum-size behavior may close the full position. This requires your explicit acknowledgement before signing.</p>}{error && <p className="ug-gm-error" role="alert">{error}</p>}<div className="modal-footer"><button className="secondary-button" disabled={busy} onClick={() => { setPlan(null); setError(null); }}>Edit review</button><button className="primary-button" disabled={!canNativeAct || busy || (plan.management?.nativeMayCloseFully && !allowFullClose)} onClick={() => void execute()}>{busy ? 'Waiting for verification…' : 'Approve with wallet'}<ArrowRight size={15} /></button></div></div>}

    {pending && !plan && !receipt && <div className="ug-gm-management-body"><div className="ug-gm-phase"><span className="ug-gm-phase-dot" />Saved request · {phaseLabel}</div><div className="ug-gm-phase-list">{phases.map((phase, index) => <span key={phase} className={index <= phaseIndex ? 'complete' : ''}>{phase.replace(/-/g, ' ')}</span>)}</div><p className="ug-gm-muted">Resume checks the same signed request and current on-chain state. It does not create a duplicate transaction.</p>{error && <p className="ug-gm-error" role="alert">{error}</p>}<div className="modal-footer"><button className="secondary-button" disabled={busy} onClick={onClose}>Close</button><button className="primary-button" disabled={!canNativeAct || busy} onClick={() => void resume()}><RotateCcw size={15} />Check and resume</button></div></div>}

    {receipt && <div className="ug-gm-management-body"><div className="ug-gm-receipt"><Check size={20} aria-hidden="true" /><strong>Verified resulting position/order state</strong></div><dl className="ug-gm-review-data"><div><dt>Requested reduction</dt><dd>${usd20Decimal(receipt.requestedSizeUsdRaw)}</dd></div><div><dt>Actual observed reduction</dt><dd>${usd20Decimal(receipt.actualReductionUsdRaw)}</dd></div><div><dt>Remaining position</dt><dd>${usd20Decimal(receipt.remainingSizeUsdRaw)}</dd></div><div><dt>Changed protection orders</dt><dd>{receipt.changedOrderIds.length}</dd></div><div><dt>Preserved protection orders</dt><dd>{receipt.preservedOrderIds.length}</dd></div></dl>{receipt.warnings.map((warning, index) => <p key={index} className="ug-gm-muted"><CircleAlert size={14} />{warning}</p>)}{receipt.signature && <p className="ug-gm-signature">Signature <code>{receipt.signature}</code></p>}<div className="modal-footer"><button className="primary-button" onClick={onClose}>Done<Check size={15} /></button></div></div>}
  </dialog>;
}
