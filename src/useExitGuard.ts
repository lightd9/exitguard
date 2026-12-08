import { useCallback, useEffect, useRef, useState } from 'react';
import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { api, fromBase64, toBase64 } from './api.js';
import { makeDemoPortfolio } from './demo.js';
import { readGmManagementJournal, useGmManagement } from './useGmManagement.js';
import { gmManagementIsPending } from './gm-management.js';
import type { GmManagementJournal } from './gm-management.js';
import { makeSession, runWorkflow, SubmissionRejected } from './workflow.js';
import type { ExitSession, ExitTransport, Submission } from './workflow.js';
import { connectBrowserWallet, getWalletOptions } from './wallet.js';
import type { WalletConnection } from './wallet.js';
import type { Network, Portfolio, PreparedAction, PrepareActionInput, SignatureStatus } from './types.js';
import type { ExitGuardController, UiPosition, UiReceipt, ViewMode, WorkflowPhase, WorkflowStep } from './ui-model.js';

const STORAGE = 'exitguard.workspace.v1';
const HOSTED_SIGNER_STORAGE = 'exitguard.hosted-demo.v1';
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export interface SetupSubmission extends Submission {
  kind: PrepareActionInput['kind']; targetId: string; owner: string; network?: Network; confirmedSlot?: number;
}
type SetupJournal = Record<string, SetupSubmission[]>;
interface SavedWorkspace { mode?: ViewMode; network?: Network; demo?: Portfolio; session?: ExitSession; receipt?: UiReceipt; owner?: string; setupSubmissions?: SetupJournal }
export function sessionNetwork(session: ExitSession): Network | 'demo' {
  return session.network ?? (session.owner === 'Demo wallet' ? 'demo' : 'mainnet-beta');
}
function needsReceiptRecovery(session: ExitSession, receipt?: UiReceipt | null): boolean {
  return session.stage === 'complete' && (receipt?.id !== session.id || receipt.reviewedOrdersRemoved === undefined);
}
function savedNetwork(saved: SavedWorkspace): Network {
  // A saved exit always retains the cluster on which it began. Workspaces
  // created before network selection used mainnet for every live address.
  const restored = saved.session && sessionNetwork(saved.session);
  if (restored && restored !== 'demo') return restored;
  return saved.network ?? (saved.mode === 'live' || saved.owner ? 'mainnet-beta' : 'devnet');
}
function savedState(): SavedWorkspace {
  try { return JSON.parse(localStorage.getItem(STORAGE) ?? '{}'); } catch { return {}; }
}

/** Consolidation keeps the existing signing journal authoritative. The old
 * universal dashboard only saved a read-only scope, never a wallet connection. */
export function consolidatedWorkspaceState(saved: SavedWorkspace, universal: { mode?: unknown; network?: unknown; owner?: unknown }, search: string, management?: GmManagementJournal | null): SavedWorkspace {
  const recovery = Boolean(saved.session && (saved.session.stage !== 'complete' || needsReceiptRecovery(saved.session, saved.receipt))) ||
    Object.values(saved.setupSubmissions ?? {}).some(submissions => submissions.some(submission => submission.confirmedSlot === undefined));
  if (recovery) return workspaceFromQuery(saved, search);
  if (gmManagementIsPending(management ?? null) && management &&
    (management.input.network === 'devnet' || management.input.network === 'mainnet-beta')) {
    try {
      const recoveredOwner = new PublicKey(management.input.owner).toBase58();
      const { session: _completed, ...workspace } = saved;
      return { ...workspace, mode: 'live', owner: recoveredOwner, network: management.input.network };
    } catch { /* Invalid journal owners cannot replace a valid workspace. */ }
  }
  const next = { ...saved };
  if (universal.mode === 'demo' || universal.mode === 'live') next.mode = universal.mode;
  if (universal.network === 'devnet' || universal.network === 'mainnet-beta') next.network = universal.network;
  if (universal.owner === null) delete next.owner;
  else if (typeof universal.owner === 'string') {
    try { next.owner = new PublicKey(universal.owner).toBase58(); } catch { /* Invalid saved scopes are ignored. */ }
  }
  if (next.mode !== saved.mode || next.network !== saved.network || next.owner !== saved.owner) delete next.session;
  return workspaceFromQuery(next, search);
}

/** Explicit cleanup selections must still be orphaned protection orders in
 * the current verified slice; callers cannot inject arbitrary order IDs. */
export function cleanupReviewOrders(portfolio: Portfolio, orderIds?: string[]): Portfolio['orders'] {
  const eligible = portfolio.orders.filter(order => order.orphaned && ['stop-loss', 'take-profit'].includes(order.kind));
  if (!orderIds) return eligible;
  const selected = new Set(orderIds);
  if (selected.size !== orderIds.length || orderIds.some(id => !eligible.some(order => order.id === id))) throw new Error('The selected cleanup orders changed. Refresh and review them again.');
  return eligible.filter(order => selected.has(order.id));
}
/** A public-address link only selects a watch-only snapshot. Saved work takes
 * priority, including unsigned reviews and receipt recovery, on its own network. */
export function workspaceFromQuery(saved: SavedWorkspace, search: string): SavedWorkspace {
  const query = new URLSearchParams(search);
  if (query.getAll('mode').length === 1 && query.get('mode') === 'demo' &&
    !(saved.session && (saved.session.stage !== 'complete' || needsReceiptRecovery(saved.session, saved.receipt))) &&
    !Object.values(saved.setupSubmissions ?? {}).some(submissions => submissions.some(submission => submission.confirmedSlot === undefined))) {
    const { session: _completed, ...workspace } = saved;
    return { ...workspace, mode: 'demo' };
  }
  const network = query.get('network');
  const address = query.get('owner');
  if (query.getAll('network').length !== 1 || query.getAll('owner').length !== 1 ||
    (network !== 'devnet' && network !== 'mainnet-beta') || !address) return saved;
  let owner: string;
  try { owner = new PublicKey(address).toBase58(); } catch { return saved; }
  if ((saved.session && (saved.session.stage !== 'complete' || needsReceiptRecovery(saved.session, saved.receipt))) ||
    Object.values(saved.setupSubmissions ?? {}).some(submissions => submissions.some(submission => submission.confirmedSlot === undefined))) return saved;
  // Completed receipts remain available in history; an old review must not
  // become attached to the address in the link. Wallet connection stays null.
  const { session: _completedSession, ...workspace } = saved;
  return { ...workspace, mode: 'live', network, owner };
}
/** Latest same-session state always wins under the wallet lock. A different
 * live session takes priority when it has a transaction still being tracked. */
export function recoverableLiveSession(saved: SavedWorkspace, currentSessionId?: string): ExitSession | null {
  const current = saved.session;
  if (saved.mode !== 'live' || !current || isDemoSession(current)) return null;
  const pendingSetup = saved.setupSubmissions?.[current.id]?.some(s => s.confirmedSlot === undefined);
  const trackedAction = current.stage !== 'complete' && Boolean(current.closeSubmission || Object.keys(current.cancelSubmissions).length);
  const missingReceipt = needsReceiptRecovery(current, saved.receipt);
  return current.id === currentSessionId || pendingSetup || trackedAction || missingReceipt ? current : null;
}

export interface PreparedActionTransport {
  prepare: (input: PrepareActionInput) => Promise<PreparedAction>;
  sign: (bytes: Uint8Array, planId?: string, planToken?: string) => Promise<Uint8Array>;
  relay: (planId: string, signedBase64: string, planToken?: string) => Promise<unknown>;
  signature: (signature: string, lastValidBlockHeight?: number) => Promise<SignatureStatus & { expired?: boolean }>;
  existingSetup: () => SetupSubmission | undefined;
  saveSetup: (submission: SetupSubmission) => void;
  removeSetup: (signature: string) => void;
  onActionSigned: (submission: Submission) => void;
  onState: (state: 'signing' | 'waiting', message: string) => void;
  onConfirmedSlot: (slot: number) => void;
  assertOwner: () => void;
  sleep?: (ms: number) => Promise<void>;
}

/** Reconcile a saved setup signature before any new action can be prepared. */
export async function confirmSetupSubmission(submission: SetupSubmission, transport: Pick<PreparedActionTransport,
  'signature' | 'removeSetup' | 'onConfirmedSlot' | 'saveSetup' | 'assertOwner' | 'onState' | 'relay' | 'sleep'>): Promise<void> {
  const sleep = transport.sleep ?? delay;
  transport.onState('waiting', 'Confirming account setup before preparing the trading action.');
  for (let attempt = 0; attempt < 18; attempt++) {
    transport.assertOwner();
    const status = await transport.signature(submission.signature, submission.lastValidBlockHeight);
    if (status.status === 'failed' || status.expired) {
      transport.removeSetup(submission.signature);
      throw new Error(status.status === 'failed'
        ? `Account setup failed on-chain: ${status.error ?? 'rejected'}. No trading action was signed. Resume to prepare from current state.`
        : 'Account setup expired without appearing on-chain. No trading action was signed. Resume to prepare from current state.');
    }
    if (status.status === 'confirmed' || status.status === 'finalized') {
      if (status.slot === null) throw new Error('Account setup confirmation has no slot. Resume to verify it before preparing the trading action.');
      transport.onConfirmedSlot(status.slot);
      transport.saveSetup({ ...submission, confirmedSlot: status.slot });
      return;
    }
    if (attempt === 0 && status.status === 'not-found' && submission.planId && submission.signedTransactionBase64) {
      // Only the original bytes are retried. A missing/expired relay plan does
      // not establish failure; retain the signature until chain status does.
      await transport.relay(submission.planId, submission.signedTransactionBase64, submission.planToken).catch(() => undefined);
    }
    await sleep(2500);
  }
  throw new Error('Account setup is not yet confirmed. Its signed transaction is saved; resume to check the same signature. No trading action was signed.');
}

/** Only the exact transaction covered by the server simulation may be signed.
 * Account setup is persisted independently, confirmed, then followed by a fresh
 * prepare/simulation. A setup signature never masquerades as a close request. */
export async function runPreparedAction(input: PrepareActionInput, transport: PreparedActionTransport): Promise<Submission> {
  const pendingSetup = transport.existingSetup();
  if (pendingSetup) {
    if (pendingSetup.owner !== input.owner || pendingSetup.kind !== input.kind || pendingSetup.targetId !== input.targetId || (pendingSetup.network ?? 'mainnet-beta') !== (input.network ?? 'devnet')) {
      throw new Error('The saved account setup does not match this action. Reconnect the original wallet and resume its workflow.');
    }
    await confirmSetupSubmission(pendingSetup, transport);
  }
  for (let setupCount = 0; setupCount <= 6; setupCount++) {
    transport.assertOwner();
    const plan = await transport.prepare(input);
    if (plan.owner !== input.owner || plan.kind !== input.kind || plan.targetId !== input.targetId || plan.network !== (input.network ?? 'devnet')) {
      throw new Error('The prepared transaction does not match the reviewed action. Nothing was signed.');
    }
    if (!plan.simulation.ok) throw new Error(plan.simulation.error ?? 'Transaction simulation failed. Nothing was signed.');
    if (typeof plan.requiresSetup !== 'boolean') throw new Error('The prepared transaction does not identify its simulated phase. Nothing was signed; refresh the plan.');
    const setup = plan.requiresSetup;
    if (plan.simulation.phase !== (setup ? 'setup' : 'action')) {
      throw new Error('The simulation does not cover the next transaction. Nothing was signed; refresh the plan.');
    }
    if (setup && setupCount === 6) throw new Error('Account setup did not finish after six confirmed steps. No trading action was signed. Check the protocol accounts before resuming.');
    const piece = setup ? plan.transactions?.[0] : plan;
    if (!piece || (setup && (!('role' in piece) || piece.role !== 'setup'))) {
      throw new Error('The simulated setup transaction is missing. Nothing was signed.');
    }
    transport.onState('signing', setup ? 'Approve account setup in your wallet. The trading action will be simulated after setup confirms.' : 'Approve the freshly simulated trading action in your wallet.');
    transport.assertOwner();
    const unsigned = VersionedTransaction.deserialize(fromBase64(piece.transactionBase64));
    const signedBytes = await transport.sign(fromBase64(piece.transactionBase64), setup ? `${plan.id}:0` : plan.id, plan.planToken);
    transport.assertOwner();
    const signed = VersionedTransaction.deserialize(signedBytes);
    const expectedMessage = unsigned.message.serialize();
    const actualMessage = signed.message.serialize();
    if (expectedMessage.length !== actualMessage.length || expectedMessage.some((byte, index) => byte !== actualMessage[index])) {
      throw new Error('The wallet returned a transaction different from the simulated plan. Nothing was sent.');
    }
    if (!signed.signatures[0] || signed.signatures.some(signature => signature.every(byte => byte === 0))) throw new Error('Wallet did not provide all required transaction signatures. Nothing was sent.');
    const submission: Submission = {
      signature: bs58.encode(signed.signatures[0]), requestAddress: setup ? null : plan.requestAddress,
      planId: setup ? `${plan.id}:0` : plan.id, signedTransactionBase64: toBase64(signedBytes), lastValidBlockHeight: piece.lastValidBlockHeight,
      ...(plan.planToken ? { planToken: plan.planToken } : {}),
    };
    if (setup) {
      const record: SetupSubmission = { ...submission, kind: input.kind, targetId: input.targetId, owner: input.owner, network: input.network ?? 'devnet' };
      transport.saveSetup(record); // Must persist successfully BEFORE relay.
      await transport.relay(submission.planId!, submission.signedTransactionBase64!, submission.planToken).catch(() => undefined);
      await confirmSetupSubmission(record, transport);
      continue; // The old action was not simulated against post-setup state.
    }
    transport.onActionSigned(submission); // Persist action before any broadcast.
    await transport.relay(submission.planId!, submission.signedTransactionBase64!, submission.planToken);
    return submission;
  }
  throw new Error('Account setup could not be completed. No trading action was signed.');
}
function normalizePosition(p: Portfolio['positions'][number], orders: Portfolio['orders']): UiPosition {
  const linked = orders.filter(o => o.positionId === p.id && !o.orphaned);
  const stopCoverage = linked.filter(o => o.kind === 'stop-loss' && o.status === 'active').reduce((n, o) => n + o.sizeUsd, 0);
  return { ...p, symbol: p.market.split(/[ /-]/)[0] || 'PERP',
    protection: stopCoverage >= p.sizeUsd && p.sizeUsd > 0 ? 'protected' : stopCoverage > 0 ? 'partial' : 'unprotected', orderCount: linked.length };
}

export function verifiedReceipt(session: ExitSession, final: Portfolio, confirmedCancelSignatures: ReadonlySet<string> = new Set()): UiReceipt {
  const network = sessionNetwork(session);
  if (final.owner !== session.owner || final.network !== network || final.source !== (network === 'demo' ? 'demo' : 'onchain')) throw new Error('The final account snapshot does not match the saved wallet and network.');
  if (final.positions.some(position => !Number.isFinite(position.sizeUsd) || position.sizeUsd < 0)) throw new Error('Position exposure could not be verified. No receipt was created.');
  const remainingSizeUsd = final.positions.find(position => position.id === session.positionId)?.sizeUsd ?? 0;
  const remainingOrders = final.orders.filter(order => session.orderIds.includes(order.id) || (session.positionId && order.positionId === session.positionId)).length;
  if (remainingSizeUsd > 0 || remainingOrders > 0) throw new Error('The saved exit no longer has zero exposure and linked orders. No receipt was created; inspect the latest account state.');
  const reviewedOrdersRemoved = new Set(session.orderIds.filter(id => !final.orders.some(order => order.id === id))).size;
  const canceledOrders = new Set(session.orderIds.filter(id => {
    const signature = session.cancelSubmissions[id]?.signature;
    return signature && confirmedCancelSignatures.has(signature);
  })).size;
  return { id: session.id, market: session.market, closedSizeUsd: session.initialSizeUsd, canceledOrders, reviewedOrdersRemoved,
    remainingSizeUsd, remainingOrders, createdAt: new Date().toISOString(), demo: network === 'demo', network,
    signatures: [session.closeSubmission?.signature, ...Object.values(session.cancelSubmissions).map(submission => submission.signature)].filter((signature): signature is string => Boolean(signature)) };
}

export function useExitGuard(): ExitGuardController {
  const [initial] = useState(() => {
    let universal = {};
    try { universal = JSON.parse(localStorage.getItem('exitguard.universal.v1') ?? '{}') ?? {}; } catch { /* Legacy scope remains usable. */ }
    return consolidatedWorkspaceState(savedState(), universal, window.location.search, readGmManagementJournal());
  });
  const [mode, setModeState] = useState<ViewMode>(initial.mode === 'live' ? 'live' : 'demo');
  const [network, setNetworkState] = useState<Network>(() => savedNetwork(initial));
  const networkRef = useRef(network);
  const [demo, setDemo] = useState<Portfolio>(() => initial.demo?.source === 'demo' ? initial.demo : makeDemoPortfolio());
  const demoRef = useRef(demo);
  const [live, setLive] = useState<Portfolio | null>(null);
  const [owner, setOwner] = useState<string | null>(initial.owner ?? null);
  const [connection, setConnection] = useState<WalletConnection | null>(null);
  const connectionRef = useRef<WalletConnection | null>(null);
  const [hostedDemo, setHostedDemo] = useState(false);
  const hostedDemoRef = useRef(false);
  const hostedDemoOwnerRef = useRef<string | null>(null);
  const [walletOptions, setWalletOptions] = useState(getWalletOptions);
  const [selectedId, setSelectedId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('position') ?? 'demo-sol');
  const [session, setSession] = useState<ExitSession | null>(initial.session ?? null);
  const sessionRef = useRef<ExitSession | null>(session);
  const setupJournalRef = useRef<SetupJournal>(initial.setupSubmissions ?? {});
  const [receipt, setReceipt] = useState<UiReceipt | null>(initial.receipt ?? null);
  const receiptRef = useRef(receipt);
  const [phase, setPhase] = useState<WorkflowPhase>(session && needsReceiptRecovery(session, receipt) ? 'verifying' : session && session.stage !== 'complete' ? 'error' : 'idle');
  const [workflowMessage, setWorkflowMessage] = useState<string | null>(null);
  const [workflowKind, setWorkflowKind] = useState<'close' | 'cleanup'>(session?.kind ?? 'close');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(session && session.stage !== 'complete' ? 'An unfinished exit was restored. Reconnect the same wallet and resume to verify its current state.' : null);
  const [rpcReady, setRpcReady] = useState(false);
  const [slippageBps, setSlippageBps] = useState(100);
  const [failNextStep, setFailNextStep] = useState(false);
  const failRef = useRef(false);
  const portfolio = mode === 'demo' ? demo : live;
  const portfolioRef = useRef<Portfolio | null>(portfolio);
  const modeRef = useRef(mode);
  const ownerRef = useRef(owner);
  const scanId = useRef(0);
  const walletRequestId = useRef(0);
  portfolioRef.current = portfolio; modeRef.current = mode; ownerRef.current = owner; networkRef.current = network;
  connectionRef.current = connection; demoRef.current = demo; sessionRef.current = session; receiptRef.current = receipt;
  hostedDemoRef.current = hostedDemo;

  const hostedSignerSelectedFor = (expectedOwner: string | null, cluster: Network | 'demo') => Boolean(hostedDemoRef.current &&
    expectedOwner && cluster === 'devnet' && hostedDemoOwnerRef.current === expectedOwner);
  const hasHostedSigner = (expectedOwner: string | null, cluster: Network | 'demo') => Boolean(hostedSignerSelectedFor(expectedOwner, cluster) &&
    modeRef.current === 'live' && ownerRef.current === expectedOwner && networkRef.current === cluster);
  const signWithSelectedSigner = async (bytes: Uint8Array, planId?: string, planToken?: string): Promise<Uint8Array> => {
    if (hasHostedSigner(ownerRef.current, networkRef.current)) {
      if (!planId) throw new Error('A simulated devnet plan is required before the demo wallet can sign.');
      return fromBase64((await api.demoSign(planId, ownerRef.current!, planToken)).signedTransaction);
    }
    const wallet = connectionRef.current;
    if (!wallet || wallet.owner !== ownerRef.current || wallet.network !== networkRef.current || !wallet.canSign) {
      throw new Error(wallet?.signingUnavailableReason ?? 'Connect the owning wallet on the reviewed network before signing.');
    }
    return wallet.sign(bytes);
  };
  const availableWalletOptions = () => [...(hostedDemoOwnerRef.current ? [{ id: 'hosted:devnet-demo', name: 'Use devnet demo wallet', icon: '' }] : []), ...getWalletOptions()];

  const adoptSavedSession = (restored: ExitSession, message: string) => {
    const restoredNetwork = sessionNetwork(restored);
    if (restoredNetwork === 'demo') return;
    if (ownerRef.current !== restored.owner || networkRef.current !== restoredNetwork) { scanId.current++; setLive(null); }
    const restoredConnection = connectionRef.current?.owner === restored.owner ? connectionRef.current.withNetwork(restoredNetwork) : null;
    setConnection(restoredConnection); connectionRef.current = restoredConnection;
    networkRef.current = restoredNetwork; setNetworkState(restoredNetwork);
    sessionRef.current = restored; setSession(restored); setWorkflowKind(restored.kind);
    ownerRef.current = restored.owner; setOwner(restored.owner);
    modeRef.current = 'live'; setModeState('live');
    setWorkflowMessage(null);
    setPhase(restored.stage === 'complete' ? needsReceiptRecovery(restored, receiptRef.current) ? 'verifying' : 'complete' : 'error');
    setError(restored.stage === 'complete' ? null : restored.error ?? message);
  };
  useEffect(() => {
    const saved = savedState();
    setupJournalRef.current = saved.setupSubmissions ?? setupJournalRef.current;
    if (busyRef.current || recoverableLiveSession(saved, session?.id)) {
      // Workflow callbacks persist synchronously before relay. An effect from
      // an earlier render must not replace their signed bytes or completed
      // receipt, including in this tab while a request is still processing.
      return;
    }
    localStorage.setItem(STORAGE, JSON.stringify({ ...saved, mode, network, demo, session, receipt, owner, setupSubmissions: setupJournalRef.current }));
  }, [mode, network, demo, session, receipt, owner]);
  useEffect(() => {
    const receiveState = (event: StorageEvent) => {
      if (event.key !== STORAGE || busyRef.current) return;
      const saved = savedState();
      setupJournalRef.current = saved.setupSubmissions ?? setupJournalRef.current;
      const restored = recoverableLiveSession(saved);
      if (restored) adoptSavedSession(restored, 'Another tab saved an unfinished exit. Resume its tracked transactions before starting a new exit.');
    };
    window.addEventListener('storage', receiveState);
    return () => window.removeEventListener('storage', receiveState);
  }, []);
  useEffect(() => {
    let active = true;
    const requestId = walletRequestId.current;
    api.demoConfig().then(config => {
      if (!active || !config.enabled || config.network !== 'devnet' || !config.owner) return;
      // Availability is not authorization. Public-address links and saved
      // workflows retain their original scope until this option is selected.
      try { hostedDemoOwnerRef.current = new PublicKey(config.owner).toBase58(); }
      catch { return; }
      setWalletOptions(availableWalletOptions());
      // Restore only an explicitly selected signer, validated against the
      // current deployment. An owner query or saved watch-only scope never
      // grants signing access, and later wallet choices win over this fetch.
      let selected: string | null = null;
      try { selected = localStorage.getItem(HOSTED_SIGNER_STORAGE); } catch { return; }
      if (requestId === walletRequestId.current && selected === hostedDemoOwnerRef.current &&
        modeRef.current === 'live' && networkRef.current === 'devnet' && ownerRef.current === selected && !connectionRef.current) {
        hostedDemoRef.current = true; setHostedDemo(true);
      }
    }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setRpcReady(false);
    api.status(network).then(s => { if (active) setRpcReady(s.network === network && s.rpcReachable === true); }).catch(() => { if (active) setRpcReady(false); });
    return () => { active = false; };
  }, [network]);
  useEffect(() => {
    const timer = window.setInterval(() => setWalletOptions(availableWalletOptions()), 2500);
    return () => clearInterval(timer);
  }, []);

  const scan = useCallback(async (address: string, silent = false, cluster: Network = networkRef.current) => {
    const id = ++scanId.current;
    if (!silent) setLoading(true);
    try {
      const result = await api.portfolio(address, undefined, cluster);
      if (result.owner !== address || result.network !== cluster || result.source !== 'onchain') throw new Error('The portfolio response does not match this wallet and network. Refresh before reviewing an exit.');
      if (scanId.current === id && ownerRef.current === address && networkRef.current === cluster) { setLive(result); setRpcReady(true); }
      return result;
    } finally { if (!silent && scanId.current === id) setLoading(false); }
  }, []);

  useEffect(() => {
    if (mode !== 'live' || !owner) return;
    const completed = sessionRef.current;
    // Receipt recovery performs the required fresh read itself.
    if (completed && needsReceiptRecovery(completed, receiptRef.current)) return;
    let active = true;
    scan(owner).catch(e => { if (active) setError(e.message); });
    return () => { active = false; scanId.current++; };
  }, [mode, owner, network, scan]);

  const currentSetupJournal = () => {
    // Read current durable state as well as the ref so an idle tab's React
    // effect cannot overwrite a setup saved by the tab holding the wallet lock.
    setupJournalRef.current = savedState().setupSubmissions ?? setupJournalRef.current;
    return setupJournalRef.current;
  };
  const pendingSetups = (current: ExitSession) => (currentSetupJournal()[current.id] ?? []).filter(s => s.confirmedSlot === undefined);
  const hasTrackedSubmissions = (current: ExitSession) => pendingSetups(current).length > 0 ||
    needsReceiptRecovery(current, receiptRef.current) ||
    (current.stage !== 'complete' && Boolean(current.closeSubmission || Object.keys(current.cancelSubmissions).length));
  const persistSetupJournal = (next: SetupJournal) => {
    // A failed write must stop signing/relay; never claim a setup is recoverable
    // until its exact signature and signed bytes are durably stored.
    localStorage.setItem(STORAGE, JSON.stringify({ ...savedState(), mode: modeRef.current, network: networkRef.current, demo: demoRef.current,
      owner: ownerRef.current, session: sessionRef.current, setupSubmissions: next }));
    setupJournalRef.current = next;
  };
  const setMode = (next: ViewMode) => {
    if (busyRef.current || next === mode) return;
    if (management.managementPending) { setError('Resume the saved GMTrade management action before changing modes.'); return; }
    // Persisted submissions must never be silently abandoned or replaced.
    if (sessionRef.current && hasTrackedSubmissions(sessionRef.current)) {
      setError('Finish or resume the current exit before changing modes. Its submitted transactions are still tracked.'); return;
    }
    if (hostedDemoRef.current && next === 'demo') { setError('Hosted devnet demo is active. Use the devnet scope to review real test transactions.'); return; }
    setModeState(next); modeRef.current = next; setError(null); setSession(null); sessionRef.current = null; setPhase('idle'); setSelectedId(next === 'demo' ? demo.positions[0]?.id ?? null : null);
    if (next === 'live' && connection) { setOwner(connection.owner); ownerRef.current = connection.owner; }
  };
  const setNetwork = (next: Network) => {
    if (management.managementPending) { setError('Resume the saved GMTrade management action before changing networks.'); return; }
    if (busyRef.current || next === networkRef.current || !['devnet', 'mainnet-beta'].includes(next)) return;
    if (hasHostedSigner(ownerRef.current, networkRef.current) && next !== 'devnet') {
      setError('The hosted demo wallet signs only on devnet. Disconnect it before switching to mainnet.'); return;
    }
    const restored = recoverableLiveSession(savedState());
    const current = restored ?? sessionRef.current;
    if (current && (current.stage !== 'complete' || hasTrackedSubmissions(current))) {
      if (restored) adoptSavedSession(restored, 'Resume the saved exit before changing networks.');
      setError('Finish or resume the current exit before changing networks. Its requests and account setup belong to the original network.'); return;
    }
    scanId.current++; walletRequestId.current++; networkRef.current = next; setNetworkState(next);
    const reboundConnection = connectionRef.current?.withNetwork(next) ?? null;
    setConnection(reboundConnection); connectionRef.current = reboundConnection;
    // The wallet/address is shared across clusters; only account data is cleared.
    // A fresh scan below is scoped to the same owner on the newly selected network.
    setLive(null); portfolioRef.current = null; setLoading(false); setRpcReady(false); setSelectedId(null);
    setSession(null); sessionRef.current = null; setPhase('idle'); setError(null); setWorkflowMessage(null);
  };
  const refresh = async () => {
    setError(null);
    if (mode === 'demo') { setDemo(p => ({ ...p, updatedAt: new Date().toISOString() })); return; }
    if (!owner) return;
    try { await scan(owner); } catch (e) { setError((e as Error).message); }
  };
  const watchAddress = async (address: string) => {
    if (busyRef.current) return;
    try {
      const valid = new PublicKey(address.trim()).toBase58();
      if (hasHostedSigner(ownerRef.current, networkRef.current) && valid !== ownerRef.current) throw new Error('Disconnect the hosted demo wallet before inspecting another owner.');
      assertConnectionScope(valid, networkRef.current);
      if (sessionRef.current && (sessionRef.current.stage !== 'complete' || hasTrackedSubmissions(sessionRef.current)) && sessionRef.current.owner !== valid) throw new Error('Resume the existing exit with its original wallet first.');
      if (sessionRef.current && !isDemoSession(sessionRef.current) && sessionNetwork(sessionRef.current) !== networkRef.current) throw new Error('Resume the existing exit on its original network first.');
      setError(null); setModeState('live'); modeRef.current = 'live'; setLive(null); setOwner(valid); ownerRef.current = valid;
      const watchedConnection = connectionRef.current?.owner === valid ? connectionRef.current.withNetwork(networkRef.current) : null;
      setConnection(watchedConnection); connectionRef.current = watchedConnection;
      await scan(valid);
    } catch (e) { setError((e as Error).message); throw e; }
  };
  const assertConnectionScope = (nextOwner: string, cluster: Network) => {
    const saved = savedState();
    const current = recoverableLiveSession(saved) ?? sessionRef.current;
    if (current && (current.stage !== 'complete' || hasTrackedSubmissions(current)) &&
      (current.owner !== nextOwner || sessionNetwork(current) !== cluster)) {
      throw new Error('Resume the existing workflow with its original wallet and network before switching wallets.');
    }
    if (Object.values(saved.setupSubmissions ?? {}).flat().some(setup => setup.confirmedSlot === undefined &&
      (setup.owner !== nextOwner || (setup.network ?? 'mainnet-beta') !== cluster))) {
      throw new Error('An account setup is still tracked for another wallet or network. Resume it before switching wallets.');
    }
    const pending = management.managementPending;
    if (pending && (pending.input.owner !== nextOwner || pending.input.network !== cluster)) {
      throw new Error('Resume the saved GMTrade management action with its original wallet and network.');
    }
  };
  const connectWallet = async (walletId?: string) => {
    if (busyRef.current) return;
    const cluster = networkRef.current;
    const requestId = ++walletRequestId.current;
    try {
      setError(null);
      if (walletId === 'hosted:devnet-demo') {
        const demoOwner = hostedDemoOwnerRef.current;
        if (!demoOwner) throw new Error('Hosted devnet signing is unavailable on this deployment.');
        assertConnectionScope(demoOwner, 'devnet');
        // Store the explicit choice before enabling signing. If storage is
        // unavailable, fail without creating a session that cannot recover.
        localStorage.setItem(HOSTED_SIGNER_STORAGE, demoOwner);
        scanId.current++; walletRequestId.current++;
        hostedDemoRef.current = true; setHostedDemo(true);
        setConnection(null); connectionRef.current = null;
        networkRef.current = 'devnet'; setNetworkState('devnet'); modeRef.current = 'live'; setModeState('live');
        ownerRef.current = demoOwner; setOwner(demoOwner); setLive(null);
        const current = sessionRef.current;
        if (!current || (current.stage === 'complete' && !hasTrackedSubmissions(current))) {
          setSession(null); sessionRef.current = null; setPhase('idle');
        }
        await scan(demoOwner, false, 'devnet');
        return;
      }
      const wallet = await connectBrowserWallet(walletId, cluster);
      if (requestId !== walletRequestId.current || cluster !== networkRef.current) throw new Error('The selected network changed while connecting. Reconnect on the selected network.');
      assertConnectionScope(wallet.owner, cluster);
      const current = sessionRef.current;
      const retainSession = current && (current.stage !== 'complete' || hasTrackedSubmissions(current));
      if (retainSession && !isDemoSession(current) && (current.owner !== wallet.owner || sessionNetwork(current) !== cluster)) {
        throw new Error('This exit belongs to another wallet or network. Reconnect the original wallet on its saved network to resume.');
      }
      localStorage.removeItem(HOSTED_SIGNER_STORAGE);
      hostedDemoRef.current = false; setHostedDemo(false);
      setConnection(wallet); connectionRef.current = wallet;
      if (modeRef.current === 'demo' && retainSession && isDemoSession(current)) {
        setError('Wallet connected. Finish or reset the demo, then switch to Live to inspect your wallet.');
      } else {
        setModeState('live'); modeRef.current = 'live'; setOwner(wallet.owner); ownerRef.current = wallet.owner; setLive(null);
        if (retainSession) {
          setWorkflowKind(current.kind); setPhase('error');
          setError(current.error ?? 'Wallet reconnected. Resume the saved exit to verify its current state.');
        } else { setSession(null); sessionRef.current = null; setPhase('idle'); }
        await scan(wallet.owner);
      }
    } catch (e) { setError((e as Error).message); throw e; }
  };
  const disconnectWallet = async () => {
    if (busyRef.current) return;
    walletRequestId.current++;
    try { await connection?.disconnect(); } finally {
      try { localStorage.removeItem(HOSTED_SIGNER_STORAGE); } finally {
        hostedDemoRef.current = false; setHostedDemo(false); setConnection(null); connectionRef.current = null;
      }
    }
  };

  const startReview = (positionId?: string) => {
    if (management.managementPending) { setError('Resume the saved GMTrade management action before starting another exit.'); return; }
    if (busyRef.current) return;
    const current = sessionRef.current;
    if (current && hasTrackedSubmissions(current)) {
      setPhase('error'); setError(current.error ?? 'Resume this exit to verify the submitted requests.'); return;
    }
    const p = portfolioRef.current?.positions.find(p => p.id === (positionId ?? selectedId));
    if (!p || !portfolioRef.current) return;
    setSelectedId(p.id); setWorkflowKind('close');
    if (modeRef.current === 'live' && portfolioRef.current.network !== networkRef.current) { setError('Refresh the portfolio on the selected network before reviewing an exit.'); return; }
    setSession(makeSession({ owner: portfolioRef.current.owner, network: portfolioRef.current.network, kind: 'close', positionId: p.id, market: p.market, initialSizeUsd: p.sizeUsd,
      orderIds: portfolioRef.current.orders.filter(o => o.positionId === p.id && ['stop-loss', 'take-profit'].includes(o.kind)).map(o => o.id) }));
    setError(null); setPhase('review');
  };
  const startCleanup = (orderIds?: string[]) => {
    if (management.managementPending) { setError('Resume the saved GMTrade management action before cleanup.'); return; }
    if (busyRef.current || !portfolioRef.current) return;
    if (sessionRef.current && hasTrackedSubmissions(sessionRef.current)) {
      setPhase('error'); setError('Resume the current exit before starting another cleanup.'); return;
    }
    let orders: Portfolio['orders'];
    try { orders = cleanupReviewOrders(portfolioRef.current, orderIds); }
    catch (issue) { setError((issue as Error).message); return; }
    if (!orders.length) return;
    if (modeRef.current === 'live' && portfolioRef.current.network !== networkRef.current) { setError('Refresh the portfolio on the selected network before reviewing cleanup.'); return; }
    setWorkflowKind('cleanup'); setSession(makeSession({ owner: portfolioRef.current.owner, network: portfolioRef.current.network, kind: 'cleanup', positionId: null, market: 'Unmatched protection orders', initialSizeUsd: 0, orderIds: orders.map(o => o.id) }));
    setError(null); setPhase('review');
  };

  const execute = async () => {
    const active = sessionRef.current;
    if (busyRef.current || !active || active.stage === 'complete') return;
    const activeNetwork = sessionNetwork(active);
    const isDemo = activeNetwork === 'demo';
    if ((isDemo && modeRef.current !== 'demo') || (!isDemo && (modeRef.current !== 'live' || networkRef.current !== activeNetwork))) {
      setError('Resume this exit on its original network. No transaction was signed.'); return;
    }
    const hosted = hasHostedSigner(active.owner, activeNetwork);
    if (!isDemo && !hosted && (!connectionRef.current || connectionRef.current.owner !== active.owner || connectionRef.current.network !== activeNetwork)) {
      setError('Connect the wallet that owns these positions to approve transactions. Watching an address is read-only.'); return;
    }
    if (!isDemo && !hosted && !connectionRef.current!.canSign) {
      setError(connectionRef.current!.signingUnavailableReason); return;
    }
    busyRef.current = true; setBusy(true); setError(null); failRef.current = failNextStep; setFailNextStep(false);
    let minConfirmedSlot: number | undefined;
    const confirmedCancelSignatures = new Set<string>();
    let latestVerifiedSnapshot: Portfolio | undefined;
    const update = (next: ExitSession) => {
      // Completion and its receipt are published together after the workflow's
      // authoritative final snapshot has passed every verification gate.
      if (next.stage === 'complete' && receiptRef.current?.id !== next.id) return;
      sessionRef.current = next; setSession(next);
      setWorkflowMessage(null);
      const phases: Record<ExitSession['stage'], WorkflowPhase> = { close: 'signing', wait: 'waiting', cleanup: 'cleanup', verify: 'verifying', complete: 'complete', error: 'error' };
      setPhase(phases[next.stage]); if (next.error) setError(next.error);
      // Persist immediately before relay to survive refresh/navigation during an uncertain submission.
      const saved = savedState(); localStorage.setItem(STORAGE, JSON.stringify({ ...saved, mode: modeRef.current, network: networkRef.current, session: next, receipt: receiptRef.current, demo: demoRef.current, owner: ownerRef.current, setupSubmissions: currentSetupJournal() }));
    };
    const getSnapshot = async (): Promise<Portfolio> => {
      if (isDemo) { latestVerifiedSnapshot = structuredClone(demoRef.current); return latestVerifiedSnapshot; }
      assertOwner();
      const result = await api.portfolio(active.owner, minConfirmedSlot, activeNetwork);
      assertOwner();
      if (result.owner !== active.owner || result.network !== activeNetwork || result.source !== 'onchain') throw new Error('The account snapshot belongs to a different wallet or network. Protection orders are preserved.');
      latestVerifiedSnapshot = result; setLive(result); return result;
    };
    const applyDemo = (change: (p: Portfolio) => Portfolio) => {
      const result = change(structuredClone(demoRef.current)); result.updatedAt = new Date().toISOString();
      demoRef.current = result; setDemo(result);
    };
    const assertOwner = () => {
      const hosted = hasHostedSigner(active.owner, activeNetwork);
      if (modeRef.current !== 'live' || ownerRef.current !== active.owner || (!hosted && connectionRef.current?.owner !== active.owner) || networkRef.current !== activeNetwork || (!hosted && connectionRef.current?.network !== activeNetwork)) {
        throw new Error('Wallet or network changed. Reconnect the original wallet on its saved network to resume the exit.');
      }
      if (!hosted && (!connectionRef.current || !connectionRef.current.canSign)) throw new Error(connectionRef.current?.signingUnavailableReason ?? 'Wallet signing is unavailable.');
    };
    const setupTransport = {
      signature: (signature: string, lastValidBlockHeight?: number) => { assertOwner(); return api.signature(signature, lastValidBlockHeight, activeNetwork as Network); },
      relay: api.submit,
      assertOwner,
      onState: (state: 'signing' | 'waiting', message: string) => { setPhase(state); setWorkflowMessage(state === 'signing' && hasHostedSigner(active.owner, activeNetwork) ? 'Signing the approved devnet transaction with the hosted demo wallet.' : message); },
      onConfirmedSlot: (slot: number) => { minConfirmedSlot = Math.max(minConfirmedSlot ?? 0, slot); },
      saveSetup: (submission: SetupSubmission) => {
        const journal = currentSetupJournal();
        const records = journal[active.id] ?? [];
        persistSetupJournal({ ...journal, [active.id]: [...records.filter(s => s.signature !== submission.signature), submission] });
      },
      removeSetup: (signature: string) => {
        const journal = currentSetupJournal();
        persistSetupJournal({ ...journal, [active.id]: (journal[active.id] ?? []).filter(s => s.signature !== signature) });
      },
    };
    const submit = async (kind: 'close' | 'cancel', targetId: string, onSubmitted: (s: Submission) => void): Promise<Submission> => {
      if (isDemo) {
        await delay(550);
        if (kind === 'cancel' && failRef.current) { failRef.current = false; throw new Error('Demo interruption: position closure is verified; order cleanup paused. Resume to finish without closing twice.'); }
        const result = { signature: `demo-${kind}-${crypto.randomUUID()}`, requestAddress: null };
        onSubmitted(result); return result;
      }
      return runPreparedAction({ owner: active.owner, kind: kind as 'close' | 'cancel', targetId, slippageBps, network: activeNetwork }, {
        ...setupTransport,
        prepare: input => api.prepare({ ...input, minContextSlot: minConfirmedSlot }),
        sign: async (bytes, planId, planToken) => { assertOwner(); return signWithSelectedSigner(bytes, planId, planToken); },
        existingSetup: () => pendingSetups(active).find(s => s.kind === kind && s.targetId === targetId),
        onActionSigned: onSubmitted,
      });
    };
    const waitForTarget = async (kind: 'close' | 'cancel', targetId: string, submission: Submission) => {
      if (isDemo) {
        await delay(900);
        if (kind === 'close') applyDemo(p => ({ ...p, positions: p.positions.filter(x => x.id !== targetId), orders: p.orders.map(o => o.positionId === targetId ? { ...o, orphaned: true } : o) }));
        else { applyDemo(p => ({ ...p, orders: p.orders.filter(o => o.id !== targetId) })); confirmedCancelSignatures.add(submission.signature); }
        return;
      }
      for (let attempt = 0; attempt < 18; attempt++) {
        assertOwner();
        const status = await api.signature(submission.signature, submission.lastValidBlockHeight, activeNetwork);
        assertOwner();
        if (status.status === 'failed') throw new SubmissionRejected(kind, targetId, submission.signature, `Transaction failed on-chain: ${status.error ?? 'execution rejected'}. Resume to prepare a fresh action after checking the position.`);
        if (status.expired) throw new SubmissionRejected(kind, targetId, submission.signature, 'The transaction expired without appearing on-chain. Resume to prepare a fresh action from current state.');
        if (attempt === 0 && status.status === 'not-found' && submission.planId && submission.signedTransactionBase64) {
          // Retrying the exact signed bytes keeps the same signature and cannot create another request.
          await api.submit(submission.planId, submission.signedTransactionBase64, submission.planToken).catch(() => undefined);
        }
        if (status.status === 'confirmed' || status.status === 'finalized') {
          if (kind === 'cancel') confirmedCancelSignatures.add(submission.signature);
          if (status.slot !== null) minConfirmedSlot = Math.max(minConfirmedSlot ?? 0, status.slot);
          const fresh = await getSnapshot();
          const remains = kind === 'close' ? fresh.positions.some(p => p.id === targetId && p.sizeUsd > 0) : fresh.orders.some(o => o.id === targetId);
          if (!remains) return;
        }
        await delay(2500);
      }
      throw new Error(kind === 'close'
        ? 'The close request may still be processing. Protection orders are preserved. Resume to check the same request; no new close will be submitted.'
        : 'Cancellation is not yet verified. Resume to check the same transaction.');
    };
    const transport: ExitTransport = {
      snapshot: getSnapshot,
      close: (id, cb) => submit('close', id, cb), waitForClose: (id, s) => waitForTarget('close', id, s),
      cancel: (id, cb) => submit('cancel', id, cb), waitForCancel: (id, s) => waitForTarget('cancel', id, s),
    };
    try {
      if (!isDemo) {
        // Resolve every saved setup before fresh snapshots can skip an action
        // whose target disappeared while the browser was closed.
        for (const setup of currentSetupJournal()[active.id] ?? []) {
          if (setup.owner !== active.owner || (setup.network ?? 'mainnet-beta') !== activeNetwork) throw new Error('The saved account setup belongs to another wallet or network. Resume on its original network.');
          if (setup.confirmedSlot === undefined) await confirmSetupSubmission(setup, setupTransport);
          else minConfirmedSlot = Math.max(minConfirmedSlot ?? 0, setup.confirmedSlot);
        }
        for (const submission of [active.closeSubmission, ...Object.values(active.cancelSubmissions)]) {
          if (!submission) continue;
          assertOwner();
          const status = await api.signature(submission.signature, submission.lastValidBlockHeight, activeNetwork);
          if ((status.status === 'confirmed' || status.status === 'finalized') && Object.values(active.cancelSubmissions).some(cancel => cancel.signature === submission.signature)) confirmedCancelSignatures.add(submission.signature);
          if ((status.status === 'confirmed' || status.status === 'finalized') && status.slot !== null) minConfirmedSlot = Math.max(minConfirmedSlot ?? 0, status.slot);
        }
      }
      const result = await runWorkflow(active, transport, update);
      if (result.stage === 'complete') {
        if (!latestVerifiedSnapshot) throw new Error('The verified final account snapshot is unavailable. Resume to verify the saved exit.');
        if (isDemo) for (const submission of Object.values(result.cancelSubmissions)) confirmedCancelSignatures.add(submission.signature);
        const next = verifiedReceipt(result, latestVerifiedSnapshot, confirmedCancelSignatures);
        receiptRef.current = next; setReceipt(next); update(result);
      }
    } catch (e) { update({ ...(sessionRef.current ?? active), stage: 'error', error: (e as Error).message }); }
    finally { busyRef.current = false; setBusy(false); setWorkflowMessage(null); }
  };
  const recoverCompletedReceipt = async (active: ExitSession) => {
    if (busyRef.current || !needsReceiptRecovery(active, receiptRef.current)) return;
    const cluster = sessionNetwork(active);
    busyRef.current = true; setBusy(true); setPhase('verifying'); setError(null);
    setWorkflowMessage('Rechecking the saved exit before recovering its receipt.');
    const assertScope = () => {
      if (sessionRef.current?.id !== active.id || (cluster === 'demo' ? modeRef.current !== 'demo' : modeRef.current !== 'live' || ownerRef.current !== active.owner || networkRef.current !== cluster)) throw new Error('Return to the saved wallet and network to recover its receipt.');
    };
    try {
      assertScope();
      let minSlot: number | undefined;
      const confirmedCancelSignatures = new Set<string>();
      if (cluster !== 'demo') {
        for (const submission of [active.closeSubmission, ...Object.values(active.cancelSubmissions)]) {
          if (!submission) continue;
          const status = await api.signature(submission.signature, submission.lastValidBlockHeight, cluster);
          assertScope();
          if (!['confirmed', 'finalized'].includes(status.status) || status.expired) throw new Error('A saved transaction could not be confirmed. Inspect its evidence before recovering the receipt.');
          if (Object.values(active.cancelSubmissions).some(cancel => cancel.signature === submission.signature)) confirmedCancelSignatures.add(submission.signature);
          if (status.slot !== null) minSlot = Math.max(minSlot ?? 0, status.slot);
        }
      }
      const final = cluster === 'demo' ? structuredClone(demoRef.current) : await api.portfolio(active.owner, minSlot, cluster);
      assertScope();
      if (cluster === 'demo') for (const submission of Object.values(active.cancelSubmissions)) confirmedCancelSignatures.add(submission.signature);
      const next = verifiedReceipt(active, final, confirmedCancelSignatures);
      localStorage.setItem(STORAGE, JSON.stringify({ ...savedState(), mode: modeRef.current, network: networkRef.current,
        session: active, receipt: next, owner: ownerRef.current, demo: demoRef.current, setupSubmissions: currentSetupJournal() }));
      if (cluster !== 'demo') setLive(final);
      receiptRef.current = next; setReceipt(next); setPhase('complete');
    } catch (error) { setPhase('error'); setError(`Receipt recovery paused: ${(error as Error).message}`); }
    finally { busyRef.current = false; setBusy(false); setWorkflowMessage(null); }
  };
  const guardedExecute = async () => {
    const completed = sessionRef.current;
    if (completed && needsReceiptRecovery(completed, receiptRef.current)) return recoverCompletedReceipt(completed);
    if (modeRef.current === 'demo' || !navigator.locks) return execute();
    const account = ownerRef.current;
    const cluster = networkRef.current;
    await navigator.locks.request(`exitguard:${account}:${cluster}`, { ifAvailable: true }, async lock => {
      if (!lock) { setError('Another tab is managing an exit for this wallet. Resume in that tab first.'); return; }
      if (ownerRef.current !== account || networkRef.current !== cluster) { setError('Wallet or network changed before this exit started. Review it again on the selected network.'); return; }
      const saved = savedState();
      setupJournalRef.current = saved.setupSubmissions ?? setupJournalRef.current;
      const restored = recoverableLiveSession(saved, sessionRef.current?.id);
      if (restored) {
        const differentSession = restored.id !== sessionRef.current?.id || restored.owner !== account || sessionNetwork(restored) !== cluster;
        adoptSavedSession(restored, 'The latest saved exit was restored. Resume to verify its tracked transactions.');
        if (differentSession) {
          setError('Another tab saved an unfinished exit. It has been restored; resume it before starting a new exit.');
          return;
        }
        if (restored.stage === 'complete') return recoverCompletedReceipt(restored);
      }
      await execute();
    });
  };

  useEffect(() => {
    const completed = sessionRef.current;
    if (completed && needsReceiptRecovery(completed, receiptRef.current)) void recoverCompletedReceipt(completed);
  }, [session?.id]);

  const currentPosition = portfolio?.positions.find(p => p.id === session?.positionId);
  const closed = Boolean(session && (session.kind === 'cleanup' || (portfolio && !currentPosition)));
  const cleanupDone = Boolean(session && session.orderIds.every(id => !portfolio?.orders.some(o => o.id === id)));
  const steps: WorkflowStep[] = session ? [
    { id: 'close', title: session.kind === 'close' ? 'Request position close' : 'Review unmatched orders', detail: session.kind === 'close' ? hasHostedSigner(session.owner, sessionNetwork(session)) ? 'The hosted demo wallet signs your approved devnet close.' : 'Your wallet approves the close instruction.' : 'Only the protection orders in this review are included.', state: closed || session.closeSubmission || session.kind === 'cleanup' ? 'done' : phase === 'error' ? 'error' : phase === 'signing' ? 'active' : 'pending', signature: !isDemoSession(session) ? session.closeSubmission?.signature : undefined },
    { id: 'confirm', title: session.kind === 'cleanup' ? 'Confirm no linked exposure' : 'Confirm zero exposure', detail: session.kind === 'cleanup' ? 'Re-read exposure linked to each reviewed order before cancellation.' : 'Re-read the position before touching protection.', state: closed ? 'done' : phase === 'waiting' && session.closeSubmission ? 'active' : phase === 'error' && session.closeSubmission ? 'error' : 'pending' },
    { id: 'cleanup', title: `Cancel ${session.orderIds.length} linked order${session.orderIds.length === 1 ? '' : 's'}`, detail: `${session.completedOrderIds.length} of ${session.orderIds.length} confirmed removed.`, state: closed && cleanupDone ? 'done' : phase === 'cleanup' || (phase === 'signing' && closed) ? 'active' : phase === 'error' && closed ? 'error' : 'pending' },
    { id: 'verify', title: 'Verify and save receipt', detail: 'Check remaining exposure and orders on-chain.', state: phase === 'complete' ? 'done' : phase === 'verifying' ? 'active' : 'pending' },
  ] : [];

  function cancelReview() {
    if (busyRef.current) return;
    if (sessionRef.current && hasTrackedSubmissions(sessionRef.current)) return;
    setPhase('idle'); setSession(null); setError(null);
  }
  function resetDemo() {
    if (busyRef.current || mode !== 'demo') return;
    const fresh = makeDemoPortfolio(); demoRef.current = fresh; setDemo(fresh); setSession(null); setReceipt(null); setPhase('idle'); setError(null); setSelectedId('demo-sol'); setFailNextStep(false);
  }
  const management = useGmManagement({
    context: () => ({ owner: ownerRef.current, network: networkRef.current, mode: modeRef.current, canSign: hasHostedSigner(ownerRef.current, networkRef.current) || Boolean(connectionRef.current?.canSign) }),
    assertAvailable: () => {
      if (busyRef.current) throw new Error('Finish the active exit before managing protection or partial reductions.');
      const existing = recoverableLiveSession(savedState()) ?? sessionRef.current;
      if (existing && hasTrackedSubmissions(existing)) throw new Error('Resume the tracked full-close/cleanup before another management action.');
    },
    restoreScope: (savedOwner, cluster) => {
      if (!hostedSignerSelectedFor(savedOwner, cluster)) {
        if (connectionRef.current?.owner !== savedOwner) throw new Error('Connect the wallet that signed the saved management request before resuming it.');
        const rebound = connectionRef.current.withNetwork(cluster); connectionRef.current = rebound; setConnection(rebound);
      }
      ownerRef.current = savedOwner; setOwner(savedOwner); networkRef.current = cluster; setNetworkState(cluster); modeRef.current = 'live'; setModeState('live');
    },
    assertOwner: (expectedOwner, cluster) => {
      if (hasHostedSigner(expectedOwner, cluster)) return;
      if (modeRef.current !== 'live' || ownerRef.current !== expectedOwner || networkRef.current !== cluster || connectionRef.current?.owner !== expectedOwner || connectionRef.current.network !== cluster) throw new Error('Connect the owning wallet on the reviewed network. Watching an address cannot approve management.');
      if (!connectionRef.current.canSign) throw new Error(connectionRef.current.signingUnavailableReason ?? 'Wallet signing is unavailable.');
    },
    sign: signWithSelectedSigner, onPortfolio: result => { portfolioRef.current = result; setLive(result); }, run: runPreparedAction,
  });
  const positions = portfolio?.positions.filter(p => p.sizeUsd > 0).map(p => normalizePosition(p, portfolio.orders)) ?? [];
  return {
    ...management,
    portfolio,
    mode, setMode, network, setNetwork, workflowNetwork: session ? sessionNetwork(session) : mode === 'demo' ? 'demo' : network,
    positions, orders: portfolio?.orders.filter(o => ['take-profit', 'stop-loss', 'limit'].includes(o.kind)).map(o => ({ ...o, orphan: o.orphaned })) ?? [],
    selectedId, selectPosition: id => { if (!busyRef.current) setSelectedId(id); }, selected: positions.find(p => p.id === selectedId) ?? positions[0] ?? null,
    owner: mode === 'demo' ? null : owner, walletName: hasHostedSigner(owner, network) ? 'Hosted devnet demo wallet' : connection?.name ?? null, hostedDemo: hasHostedSigner(owner, network), walletSigningUnavailableReason: hasHostedSigner(owner, network) ? null : connection?.signingUnavailableReason ?? null, walletOptions, connectWallet, disconnectWallet,
    watchAddress, canSign: mode === 'demo' || hasHostedSigner(owner, network) || Boolean(connection && connection.owner === owner && connection.network === network && connection.canSign), refresh, loading, error, clearError: () => setError(null),
    phase, workflowMessage, steps, receipt, reviewOrderIds: session?.orderIds ?? [], startReview, startCleanup, execute: guardedExecute, cancelReview, resetDemo, continueWorkflow: guardedExecute, workflowKind, busy,
    updatedAt: portfolio?.updatedAt ?? null, rpcReady, warnings: portfolio?.warnings ?? [], slippageBps,
    setSlippageBps: value => { if (!busyRef.current && Number.isInteger(value) && value >= 10 && value <= 500) setSlippageBps(value); },
    failNextStep, setFailNextStep,
    downloadReceipt: () => {
      if (!receipt) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify({ ...receipt, network: receipt.network ?? (receipt.demo ? 'demo' : 'mainnet-beta') }, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = `exitguard-${receipt.demo ? 'demo-' : ''}${receipt.id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  };
}
function isDemoSession(session: ExitSession) { return sessionNetwork(session) === 'demo'; }
