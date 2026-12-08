import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, Check, CheckCheck, ClipboardCheck, Download, ExternalLink, Info, KeyRound, ListChecks, RefreshCw, TriangleAlert, Wallet, X } from 'lucide-react';
import type { ExitGuardController, WorkflowStep } from './ui-model';
import type { Network } from './types';
import DimensionalIcon from './DimensionalIcon';
import { CopyButton } from './components/motion/copy-button';
import { StatefulButton } from './components/motion/button/stateful';
import { Loader } from './components/motion/loader';
import { WorkspaceSelect } from './WorkspaceControls';
import { useDialogDismiss } from './dialogDismiss';

const formatKind = (kind: string) => kind.replace(/[-_]/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());

const networkLabel = (network: Network | 'demo') => network === 'demo' ? 'Demo' : network === 'devnet' ? 'Solana Devnet' : 'Solana Mainnet';
const transactionUrl = (signature: string, network: Network | 'demo') => `https://solscan.io/tx/${encodeURIComponent(signature)}${network === 'devnet' ? '?cluster=devnet' : ''}`;

const usd = (value: number | null, decimals = 2) => value === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: decimals, minimumFractionDigits: decimals }).format(value);
const compact = (value: number | null) => value === null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
const price = (value: number | null) => value === null ? '—' : usd(value, value < 10 ? 4 : 2);
const short = (value: string) => value.length > 14 ? `${value.slice(0, 5)}…${value.slice(-4)}` : value;
const signed = (value: number | null) => value === null ? '—' : `${value >= 0 ? '+' : '−'}${usd(Math.abs(value))}`;
const isProtectionOrder = (kind: string) => ['stop-loss', 'take-profit'].includes(kind);
const protectionText = { protected: 'SL covered', partial: 'Partial SL', unprotected: 'No stop loss' };

function Modal({ children, title, onClose, busy = false, className = '' }: { children: ReactNode; title: string; onClose: () => void; busy?: boolean; className?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const dismiss = useDialogDismiss(onClose, busy);
  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    dialog?.showModal();
    return () => { dialog?.close(); previous?.focus(); };
  }, []);
  return <dialog ref={ref} {...dismiss} className={`modal ${className}`} aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="modal-header"><h2 id={titleId}>{title}</h2><button className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={19} aria-hidden="true" /></button></div>
    {children}
  </dialog>;
}

function Token({ symbol, size = '' }: { symbol: string; size?: string }) {
  return <span className={`token token-${symbol.toLowerCase().replace(/[^a-z]/g, '')} ${size}`} aria-hidden="true">{symbol === 'SOL' ? <svg width="20" height="22" viewBox="0 0 24 24" fill="none"><path d="M5 5h15l-3 4H2l3-4Zm-3 6h15l3 4H5l-3-4Zm3 6h15l-3 4H2l3-4Z" fill="currentColor" /></svg> : symbol === 'BTC' ? <span className="bitcoin-letter">₿</span> : symbol === 'ETH' ? <svg width="16" height="25" viewBox="0 0 20 30"><path d="m10 0 10 16-10 6L0 16 10 0Z" fill="currentColor" opacity=".85" /><path d="m0 18 10 12 10-12-10 6-10-6Z" fill="currentColor" /></svg> : symbol.slice(0, 2)}</span>;
}

export function WalletModal({ c, close }: { c: ExitGuardController; close: () => void }) {
  const [address, setAddress] = useState('');
  const [pending, setPending] = useState(false);
  const [pendingWallet, setPendingWallet] = useState<string | null>(null);
  const [localError, setLocalError] = useState('');
  async function connect(id: string) {
    setPendingWallet(id); setPending(true); setLocalError('');
    try { await c.connectWallet(id); close(); } catch (error) { setLocalError(error instanceof Error ? error.message : 'Could not connect this wallet.'); } finally { setPending(false); setPendingWallet(null); }
  }
  async function inspect(event: FormEvent) {
    event.preventDefault(); setPending(true); setLocalError('');
    try { await c.watchAddress(address.trim()); close(); } catch (error) { setLocalError(error instanceof Error ? error.message : 'Could not inspect this address.'); } finally { setPending(false); }
  }
  return <Modal title={c.owner && c.mode === 'live' ? 'Your wallet' : 'Connect your wallet'} onClose={close} busy={pending} className="wallet-modal"><p className="modal-subtitle">{networkLabel(c.network)} · {c.network === 'devnet' ? 'Test funds only.' : 'Real funds.'} {c.hostedDemo ? 'This hosted demo wallet signs only approved devnet test transactions.' : 'Your wallet approves every transaction.'}</p>{c.owner && c.mode === 'live' && <div className="connected-wallet-card"><div><span className="wallet-icon"><Wallet size={20} /></span><div><strong>{c.walletName || 'Watch-only address'}</strong><span>{c.hostedDemo ? 'Hosted devnet demo signer' : c.canSign ? 'Connected · can approve transactions' : c.walletName ? 'Connected · signing unavailable' : 'Read-only · no signing access'}</span></div></div><p className="wallet-address">{c.owner}</p>{c.walletSigningUnavailableReason && <p className="wallet-signing-note">{c.walletSigningUnavailableReason}</p>}<div>{!c.hostedDemo && <CopyButton value={c.owner} showLabel labels={{ copy: "Copy address", copied: "Copied" }} className="wallet-copy-button" disabled={pending} />}<button className="text-button disconnect-button" disabled={pending} onClick={() => { void c.disconnectWallet(); close(); }}>Disconnect</button></div></div>}
    {c.walletOptions.length > 0 ? <div className="wallet-options">{c.walletOptions.map(wallet => <StatefulButton key={wallet.id} className="wallet-option" variant="secondary" state={pendingWallet === wallet.id ? "loading" : "idle"} loadingText={`Connecting to ${wallet.name}`} disabled={pending} onClick={() => void connect(wallet.id)}><span className="wallet-option-content">{wallet.icon ? <img src={wallet.icon} alt="" width="32" height="32" /> : <span className="wallet-icon"><Wallet size={21} /></span>}<span><strong>{wallet.name}</strong><small>{wallet.id === 'hosted:devnet-demo' ? 'Sign devnet actions · test funds only' : 'Connect with your wallet'}</small></span></span></StatefulButton>)}</div> : <div className="no-wallet"><Wallet size={24} /><div><strong>No wallet detected</strong><p>Open this page in a Solana wallet browser, or install a compatible browser extension.</p><a href="https://phantom.app/" target="_blank" rel="noreferrer">Get Phantom<ArrowUpRight size={13} /></a></div></div>}
    <div className="wallet-divider"><span>or inspect any address</span></div><form onSubmit={inspect} className="watch-form"><label htmlFor="wallet-address">Solana wallet address</label><div><input id="wallet-address" autoComplete="off" spellCheck={false} placeholder="Paste a public address" value={address} onChange={event => setAddress(event.target.value)} required disabled={pending} /><StatefulButton className="secondary-button inspect-button" variant="secondary" size="icon" type="submit" aria-label="Inspect address" state={pending && !pendingWallet ? "loading" : "idle"} loadingText={<span className="sr-only">Inspecting address</span>} disabled={pending || !address.trim()}><ArrowRight size={17} aria-hidden="true" /></StatefulButton></div><small>Read-only inspection. No wallet signature required.</small></form>{localError && <p className="inline-error" role="alert">{localError}</p>}<div className="wallet-security"><KeyRound size={14} aria-hidden="true" /><span>ExitGuard never asks for a seed phrase or private key.</span></div></Modal>;
}

function Step({ step, index, network }: { step: WorkflowStep; index: number; network: Network | 'demo' }) {
  return <li className={`workflow-step ${step.state}`}><span className="workflow-step-icon">{step.state === 'done' ? <Check size={16} /> : step.state === 'active' ? <Loader size={17} label={step.title} /> : step.state === 'error' ? <TriangleAlert size={16} /> : index + 1}</span><div><strong>{step.title}</strong><p>{step.detail}</p>{step.signature && <a href={transactionUrl(step.signature, network)} target="_blank" rel="noreferrer">View transaction<ExternalLink size={11} /></a>}</div>{step.state === 'done' && <span className="step-done-label">Done</span>}</li>;
}

export function WorkflowModal({ c, onDismiss }: { c: ExitGuardController; onDismiss: () => void }) {
  const reviewing = c.phase === 'review';
  const complete = c.phase === 'complete';
  const errored = c.phase === 'error';
  const cleanupOnly = c.workflowKind === 'cleanup';
  const linked = c.orders.filter(order => c.reviewOrderIds.includes(order.id) && isProtectionOrder(order.kind));
  const title = complete ? 'Exit verified.' : reviewing ? cleanupOnly ? 'Review order cleanup' : 'Review your complete exit' : errored ? 'Your workflow needs attention' : 'Completing your exit';
  return <Modal title={title} onClose={onDismiss} busy={c.busy} className={`workflow-modal ${complete ? 'complete-modal' : ''}`}>
    {c.workflowNetwork !== 'demo' && <div className="workflow-network-label">{networkLabel(c.workflowNetwork)} · {c.workflowNetwork === 'devnet' ? 'Test funds only' : 'Real funds'}</div>}
    {reviewing ? <><p className="modal-subtitle">{cleanupOnly ? 'Review the leftover orders to cancel. No open position will be closed.' : 'Two separate actions, one guided workflow. Review what you’re approving.'}</p>{c.mode === 'demo' && <div className="workflow-demo-notice">Demo workflow · simulated actions only</div>}{!cleanupOnly && c.selected && <div className="review-position"><Token symbol={c.selected.symbol} /><div><strong>{c.selected.market}</strong><span>{c.selected.side === 'long' ? 'Long' : 'Short'} · Full position</span></div><strong>{usd(c.selected.sizeUsd)}</strong></div>}<div className="review-actions"><div><span className="review-action-number">{cleanupOnly ? <ListChecks size={14} /> : '1'}</span><div><strong>{cleanupOnly ? `Cancel ${linked.length} leftover order${linked.length !== 1 ? 's' : ''}` : 'Close the position'}</strong><p>{cleanupOnly ? 'Each cancellation is tracked and verified.' : 'Wait for execution before removing its protection.'}</p></div></div>{!cleanupOnly && <div><span className="review-action-number">2</span><div><strong>Cancel remaining linked orders</strong><p>{linked.length} order{linked.length !== 1 ? 's' : ''} found. Only orders still active after the close are canceled.</p></div></div>}<div><span className="review-action-number"><CheckCheck size={14} /></span><div><strong>Verify the final state</strong><p>Check remaining exposure and orders, then create a receipt.</p></div></div></div>{linked.length > 0 && <div className="review-linked-orders"><h3>Orders included</h3>{linked.map(order => <div key={order.id}><span>{order.market} · {formatKind(order.kind)}</span><strong>{price(order.triggerPrice)}</strong></div>)}</div>}{!cleanupOnly && <div className="slippage-control"><div><span className="slippage-label">Maximum slippage</span><span className="slippage-description">For the position close</span></div><WorkspaceSelect label="Maximum slippage" value={String(c.slippageBps)} disabled={c.busy} onValueChange={value => c.setSlippageBps(Number(value))} options={[{ value: "50", label: "0.5%" }, { value: "100", label: "1.0%" }, { value: "200", label: "2.0%" }, { value: "300", label: "3.0%" }]} /></div>}{c.mode === 'demo' && <label className="demo-failure-toggle"><input type="checkbox" checked={c.failNextStep} onChange={event => c.setFailNextStep(event.target.checked)} /><span>Simulate interrupted cleanup</span></label>}<div className="review-notice"><Info size={16} aria-hidden="true" /><p>{c.mode === 'demo' ? 'This demo updates sample state. It does not submit transactions or move funds.' : c.hostedDemo ? 'The demo wallet signs each approved devnet action with test funds. Each transaction is simulated before signing. Closing and cleanup are not atomic.' : 'Your wallet approves each action. Each transaction is simulated before signing. Closing and cleanup are not atomic.'}</p></div>{c.mode === 'live' && !c.canSign && <p className="inline-error">{c.walletSigningUnavailableReason ?? 'Connect the position owner’s wallet to approve this workflow.'}</p>}<div className="modal-footer"><button className="secondary-button" onClick={onDismiss}>Back</button><button className="primary-button" disabled={c.mode === 'live' && !c.canSign} onClick={() => void c.execute()}>{c.mode === 'demo' ? 'Run demo exit' : cleanupOnly ? 'Approve cleanup' : 'Approve exit'}<ArrowRight size={16} /></button></div></> : complete && c.receipt ? <Receipt c={c} compactView /> : <><p className="modal-subtitle">{c.mode === 'demo' ? 'Simulating the same steps used for a live exit.' : 'Watch each step. Requests are verified against the resulting account state.'}</p><ol className="workflow-steps" aria-live="polite" aria-relevant="text">{c.steps.map((step, index) => <Step key={step.id} step={step} index={index} network={c.workflowNetwork} />)}</ol>{errored && <div className="recovery-note"><TriangleAlert size={18} /><div><strong>Progress is preserved.</strong><p role="alert">{c.error || 'Check the latest state before continuing.'}</p><p>Completed actions will not be repeated.</p></div></div>}<div className="workflow-running-footer">{c.busy ? <><Loader className="workflow-loader" size={16} label="Exit workflow in progress" /><span>{c.workflowMessage ?? (c.phase === 'signing' ? 'Check your wallet for approval' : c.phase === 'waiting' ? 'Waiting for position execution' : c.phase === 'cleanup' ? 'Cleaning up remaining orders' : c.phase === 'verifying' ? 'Verifying final account state' : 'Tracking your transaction')}</span></> : errored ? <><button className="secondary-button" onClick={onDismiss}>Close</button><button className="primary-button" onClick={() => void c.continueWorkflow()}>Check & continue<RefreshCw size={15} /></button></> : <button className="secondary-button" onClick={onDismiss}>Close</button>}</div></>}
  </Modal>;
}

export function Receipt({ c, compactView = false }: { c: ExitGuardController; compactView?: boolean }) {
  const r = c.receipt!;
  const receiptNetwork = r.network ?? (r.demo ? 'demo' : 'mainnet-beta');
  return <div className={`receipt-content ${compactView ? 'compact-receipt' : ''}`}><div className="receipt-success-mark"><DimensionalIcon kind="receipt" /></div><div className="receipt-intro"><div className="eyebrow">{r.demo ? 'SIMULATED VERIFICATION' : 'FINAL STATE VERIFIED'}</div><h3>{r.remainingSizeUsd === 0 && r.remainingOrders === 0 ? 'Nothing left behind.' : 'Here’s exactly what remains.'}</h3><p>{r.market} · {new Date(r.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</p></div><div className="receipt-metrics"><div><span>Exposure closed</span><strong>{usd(r.closedSizeUsd)}</strong></div><div><span>{r.reviewedOrdersRemoved === undefined ? 'Reviewed orders removed' : 'Orders canceled via ExitGuard'}</span><strong>{r.canceledOrders}</strong></div></div><div className="receipt-final-state">{r.reviewedOrdersRemoved !== undefined && <div><span>Reviewed orders removed</span><strong>{r.reviewedOrdersRemoved}</strong></div>}<div><span>Remaining exposure</span><strong>{usd(r.remainingSizeUsd)}{r.remainingSizeUsd === 0 && <Check size={14} />}</strong></div><div><span>Remaining linked orders</span><strong>{r.remainingOrders}{r.remainingOrders === 0 && <Check size={14} />}</strong></div></div>{!r.demo && r.signatures.length > 0 && <div className="receipt-transactions"><h4>Transaction evidence</h4>{r.signatures.map((signature, i) => <a key={signature} href={transactionUrl(signature, receiptNetwork)} target="_blank" rel="noreferrer"><span>Transaction {i + 1}</span><span>{short(signature)}<ExternalLink size={12} /></span></a>)}</div>}<div className="receipt-identifier"><ClipboardCheck size={13} /><span>{r.id}</span><span>{r.demo ? 'Demo · no funds moved' : `GMTrade · ${networkLabel(receiptNetwork)}${receiptNetwork === 'devnet' ? ' · test funds' : ''}`}</span></div><div className="receipt-actions"><button className="secondary-button" onClick={c.downloadReceipt}><Download size={15} />Download receipt</button>{compactView && <button className="primary-button" onClick={c.cancelReview}>Back to overview<ArrowRight size={15} /></button>}</div></div>;
}

