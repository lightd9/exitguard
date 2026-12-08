import { useRef, useState } from 'react';
import { api } from './api.js';
import { gmManagementIsPending, gmManagementReceipt, observeGmManagement } from './gm-management.js';
import type { GmManagementInput, GmManagementJournal, GmManagementPhase, GmManagementReceipt } from './gm-management.js';
import type { Network, Portfolio, PrepareActionInput, PreparedAction } from './types.js';
import type { SetupSubmission, PreparedActionTransport } from './useExitGuard.js';
import type { Submission } from './workflow.js';

const KEY = 'exitguard.gm-management.v1';
const REVIEW = 'exitguard.gm-management.review.v1';
interface ApprovedReview { input: PrepareActionInput; preview: PreparedAction['management']; expiresAt: string; }

const HISTORY = 'exitguard.gm-management.history.v1';
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export function readGmManagementJournal(): GmManagementJournal | null { try { return JSON.parse(localStorage.getItem(KEY) ?? 'null'); } catch { return null; } }
interface Context { owner: string | null; network: Network; mode: 'live' | 'demo'; canSign: boolean }
export interface GmManagementOptions {
  context: () => Context;
  assertAvailable: () => void;
  restoreScope: (owner: string, network: Network) => void;
  assertOwner: (owner: string, network: Network) => void;
  sign: (bytes: Uint8Array, planId?: string, planToken?: string) => Promise<Uint8Array>;
  onPortfolio: (portfolio: Portfolio) => void;
  run: (input: PrepareActionInput, transport: PreparedActionTransport) => Promise<Submission>;
}
/** A separate durable journal preserves legacy full-close recovery and serializes on the same account lock. */
export function useGmManagement(options: GmManagementOptions) {
  const [initial] = useState(readGmManagementJournal);
  const [journal, setJournal] = useState<GmManagementJournal | null>(initial);
  const ref = useRef(journal); ref.current = journal;
  const busy = useRef(false);
  const [phase, setPhase] = useState<GmManagementPhase>(initial?.phase ?? 'review');
  const persist = (next: GmManagementJournal) => { localStorage.setItem(KEY, JSON.stringify(next)); ref.current = next; setJournal(next); setPhase(next.phase); };
  const makeInput = (input: GmManagementInput): PrepareActionInput => {
    const context = options.context();
    if (context.mode !== 'live' || !context.owner) throw new Error('Connect or watch the owning GMTrade wallet on a public network to review native management.');
    return { ...input, owner: context.owner, network: context.network };
  };
  const available = () => {
    options.assertAvailable();
    const saved = readGmManagementJournal();
    if (gmManagementIsPending(saved)) { ref.current = saved; setJournal(saved); throw new Error('Resume the saved management request before preparing another action. Its exact signed transaction remains tracked.'); }
  };
  const prepareManagement = async (input: GmManagementInput): Promise<PreparedAction> => {
    available(); const request = makeInput(input), plan = await api.prepare(request);
    if (!plan.simulation.ok || !plan.management || plan.reviewedInput == null) throw new Error('The server did not return a simulated native management review.');
    localStorage.setItem(REVIEW, JSON.stringify({ input: request, preview: plan.management, expiresAt: plan.expiresAt } satisfies ApprovedReview));
    return plan;
  };
  const work = async (current: GmManagementJournal): Promise<GmManagementReceipt> => {
    const input = current.input, network = input.network!;
    const assertOwner = () => options.assertOwner(input.owner, network);
    const emit = (changes: Partial<GmManagementJournal>) => { current = { ...current, ...changes }; persist(current); };
    try {
      assertOwner();
      if (!current.submission) {
        const result = await options.run(input, {
          prepare: async request => {
            const plan = await api.prepare({ ...request, minContextSlot: current.minSlot });
            if (!plan.management || !current.approvedPreview || JSON.stringify(plan.management) !== JSON.stringify(current.approvedPreview)) throw new Error('The live size, trigger, price bound or native request changed since review. Review the new plan before signing.');
            emit({ preview: plan.management }); return plan;
          },
          sign: options.sign, relay: api.submit, signature: (signature, height) => api.signature(signature, height, network), assertOwner,
          existingSetup: () => current.setupSubmissions.find(s => s.confirmedSlot === undefined),
          saveSetup: record => emit({ setupSubmissions: [...current.setupSubmissions.filter(s => s.signature !== record.signature), record] }),
          removeSetup: signature => emit({ setupSubmissions: current.setupSubmissions.filter(s => s.signature !== signature) }),
          onActionSigned: submission => emit({ submission, phase: 'submitted', error: null }),
          onConfirmedSlot: slot => emit({ minSlot: Math.max(current.minSlot ?? 0, slot) }),
          onState: (state) => emit({ phase: state === 'signing' ? 'signing' : 'pending' }),
        });
        emit({ submission: result });
      }
      const submission = current.submission!;
      for (let attempt = 0; attempt < 18; attempt++) {
        assertOwner();
        const status = await api.signature(submission.signature, submission.lastValidBlockHeight, network);
        assertOwner();
        if (status.status === 'failed' || status.expired) {
          // Authoritative failure/expiry permits a new request; uncertain errors never clear signed bytes.
          emit({ submission: null, phase: 'error', error: status.status === 'failed' ? `The transaction failed: ${status.error ?? 'rejected'}. Review the current position before a new action.` : 'The transaction expired without appearing on-chain. Review the current position before a new action.' });
          throw new Error(current.error!);
        }
        if (attempt === 0 && status.status === 'not-found' && submission.planId && submission.signedTransactionBase64) {
          await api.submit(submission.planId, submission.signedTransactionBase64, submission.planToken).catch(() => undefined);
        }
        if (status.status === 'confirmed' || status.status === 'finalized') {
          emit({ phase: 'accepted', minSlot: Math.max(current.minSlot ?? 0, status.slot ?? 0) });
          const result = await api.managementState(input.owner, network, input.targetId, submission.requestAddress, current.minSlot);
          assertOwner(); options.onPortfolio(result.portfolio);
          const observation = observeGmManagement(current, result.portfolio, result.requestState);
          emit({ phase: observation.phase });
          if (observation.complete) {
            const receipt = gmManagementReceipt(current, result.portfolio, observation);
            let history: GmManagementReceipt[] = [];
            try { history = JSON.parse(localStorage.getItem(HISTORY) ?? '[]'); if (!Array.isArray(history)) history = []; } catch { /* New history remains durable. */ }
            localStorage.setItem(HISTORY, JSON.stringify([receipt, ...history.filter(r => r.id !== receipt.id)].slice(0, 100)));
            emit({ phase: 'verified', error: null });
            return receipt;
          }
        }
        await sleep(2500);
      }
      throw new Error('The request is accepted/pending or partially filled. Existing protection is preserved. Resume the same request to verify its actual result; no duplicate action will be sent.');
    } catch (error) {
      emit({ phase: 'error', error: (error as Error).message }); throw error;
    }
  };
  const locked = async (run: () => Promise<GmManagementReceipt>, owner: string, network: Network) => {
    if (busy.current) throw new Error('Management is already processing.');
    busy.current = true;
    try {
      if (!navigator.locks) return await run();
      return await navigator.locks.request(`exitguard:${owner}:${network}`, { ifAvailable: true }, async lock => {
        if (!lock) throw new Error('Another tab is managing this wallet. Resume there first.');
        return run();
      });
    } finally { busy.current = false; }
  };
  const executeManagement = async (input: GmManagementInput): Promise<GmManagementReceipt> => {
    const request = makeInput(input);
    return locked(async () => {
      available(); options.assertOwner(request.owner, request.network!);
      let approved: ApprovedReview | null = null;
      try { approved = JSON.parse(localStorage.getItem(REVIEW) ?? 'null'); } catch { approved = null; }
      if (!approved || JSON.stringify(approved.input) !== JSON.stringify(request) || Date.parse(approved.expiresAt) < Date.now() || !approved.preview) throw new Error('Review the latest exact GMTrade reduction/order preview before signing.');
      const next: GmManagementJournal = { id: crypto.randomUUID(), input: request, approvedPreview: approved.preview, submission: null, setupSubmissions: [], phase: 'review', error: null, createdAt: new Date().toISOString() };
      localStorage.removeItem(REVIEW);
      persist(next); return work(next);
    }, request.owner, request.network!);
  };
  const resumeManagement = async (): Promise<GmManagementReceipt | null> => {
    const saved = readGmManagementJournal();
    if (!saved || saved.phase === 'verified') return null;
    options.assertAvailable();
    options.restoreScope(saved.input.owner, saved.input.network!);
    ref.current = saved; setJournal(saved);
    return locked(() => work(saved), saved.input.owner, saved.input.network!);
  };
  return { prepareManagement, executeManagement, resumeManagement, managementPending: gmManagementIsPending(journal) ? journal : null,
    managementPhase: phase, managementJournal: journal, managementBusy: busy.current };
}
