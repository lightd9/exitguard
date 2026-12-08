import type { Network } from './types.js';

export interface Snapshot {
  owner: string;
  network?: Network | 'demo';
  positions: { id: string; sizeUsd: number }[];
  orders: { id: string; positionId: string | null; orphaned: boolean }[];
}
export interface Submission {
  signature: string; requestAddress?: string | null; planId?: string;
  signedTransactionBase64?: string; lastValidBlockHeight?: number;
  /** Opaque server proof allows exact-byte retries across server instances. */
  planToken?: string;
}
export class SubmissionRejected extends Error {
  constructor(public kind: 'close' | 'cancel' | 'reduce' | 'protect', public targetId: string, public signature: string, message: string) { super(message); }
}
export interface ExitSession {
  id: string; owner: string; kind: 'close' | 'cleanup'; positionId: string | null;
  network?: Network | 'demo';
  market: string; initialSizeUsd: number; orderIds: string[];
  closeSubmission: Submission | null; cancelSubmissions: Record<string, Submission>;
  completedOrderIds: string[]; stage: 'close' | 'wait' | 'cleanup' | 'verify' | 'complete' | 'error';
  error: string | null; createdAt: string;
}
export interface ExitTransport {
  snapshot: () => Promise<Snapshot>;
  close: (positionId: string, onSubmitted: (submission: Submission) => void) => Promise<Submission>;
  waitForClose: (positionId: string, submission: Submission) => Promise<void>;
  cancel: (orderId: string, onSubmitted: (submission: Submission) => void) => Promise<Submission>;
  waitForCancel: (orderId: string, submission: Submission) => Promise<void>;
}

export function makeSession(input: Pick<ExitSession, 'owner' | 'kind' | 'positionId' | 'market' | 'initialSizeUsd' | 'orderIds' | 'network'>): ExitSession {
  return { ...input, network: input.network ?? (input.owner === 'Demo wallet' ? 'demo' : 'mainnet-beta'), orderIds: [...new Set(input.orderIds)], id: crypto.randomUUID(), closeSubmission: null,
    cancelSubmissions: {}, completedOrderIds: [], stage: input.kind === 'close' ? 'close' : 'cleanup', error: null,
    createdAt: new Date().toISOString() };
}

/** A resumable, user-signed workflow. Chain state gates cleanup; submission alone never does. */
export async function runWorkflow(
  original: ExitSession, transport: ExitTransport, onChange: (session: ExitSession) => void,
): Promise<ExitSession> {
  const session: ExitSession = structuredClone(original);
  const emit = () => onChange(structuredClone(session));
  const fresh = async () => {
    const state = await transport.snapshot();
    if (state.owner !== session.owner) throw new Error('Wallet changed. Reconnect the original wallet to continue this exit.');
    const expectedNetwork = session.network ?? (session.owner === 'Demo wallet' ? 'demo' : 'mainnet-beta');
    if (state.network !== undefined && state.network !== expectedNetwork) throw new Error('Network changed. Return to the original network before resuming this exit.');
    if (state.positions.some(p => !Number.isFinite(p.sizeUsd) || p.sizeUsd < 0)) throw new Error('Position exposure could not be verified. Protection orders have been preserved.');
    return state;
  };
  const hasPosition = (s: Snapshot) => session.positionId && s.positions.some(p => p.id === session.positionId && p.sizeUsd > 0);
  try {
    session.error = null;
    if (session.kind === 'close') {
      if (!session.positionId) throw new Error('A position is required for this exit.');
      let state = await fresh();
      if (hasPosition(state)) {
        if (!session.closeSubmission) {
          session.stage = 'close'; emit();
          const result = await transport.close(session.positionId, submission => {
            session.closeSubmission = submission; session.stage = 'wait'; emit();
          });
          session.closeSubmission = result; emit();
        }
        session.stage = 'wait'; emit();
        await transport.waitForClose(session.positionId, session.closeSubmission!);
        state = await fresh();
        if (hasPosition(state)) throw new Error('The position still has exposure. Its protection orders have been preserved.');
      }
    }

    session.stage = 'cleanup'; emit();
    for (const orderId of session.orderIds) {
      // Recheck before EVERY cancellation. A reopened position must keep its protection.
      const state = await fresh();
      if (hasPosition(state)) throw new Error('A position is open again. Cleanup paused to preserve its protection.');
      const order = state.orders.find(o => o.id === orderId);
      if (!order) {
        if (!session.completedOrderIds.includes(orderId)) session.completedOrderIds.push(orderId);
        emit(); continue;
      }
      if (session.kind === 'close' && order.positionId !== session.positionId) throw new Error('Order association changed. Rescan before continuing.');
      if (session.kind === 'cleanup' && (!order.orphaned || (order.positionId && state.positions.some(p => p.id === order.positionId && p.sizeUsd > 0)))) {
        throw new Error('An order now protects an open position. Cleanup paused; rescan your orders.');
      }
      if (!session.cancelSubmissions[orderId]) {
        session.cancelSubmissions[orderId] = await transport.cancel(orderId, submission => {
          session.cancelSubmissions[orderId] = submission; emit();
        });
        emit();
      }
      await transport.waitForCancel(orderId, session.cancelSubmissions[orderId]);
      const after = await fresh();
      if (after.orders.some(o => o.id === orderId)) throw new Error('Order cancellation is still pending. Resume to check the same request.');
      if (!session.completedOrderIds.includes(orderId)) session.completedOrderIds.push(orderId);
      emit();
    }
    session.stage = 'verify'; emit();
    const final = await fresh();
    if (hasPosition(final)) throw new Error('Exposure remains. Exit is not complete.');
    if (final.orders.some(o => session.orderIds.includes(o.id))) throw new Error('Some reviewed orders remain. Exit is not complete.');
    if (session.kind === 'close' && final.orders.some(o => o.positionId === session.positionId)) {
      throw new Error('New linked orders were detected. Rescan and review them before completing cleanup.');
    }
    session.stage = 'complete'; session.error = null; emit();
    return session;
  } catch (error) {
    // A new action may be prepared only after an authoritative failure or expiry check.
    if (error instanceof SubmissionRejected) {
      if (error.kind === 'close' && session.closeSubmission?.signature === error.signature) session.closeSubmission = null;
      if (error.kind === 'cancel' && session.cancelSubmissions[error.targetId]?.signature === error.signature) delete session.cancelSubmissions[error.targetId];
    }
    session.stage = 'error'; session.error = error instanceof Error ? error.message : 'Unable to finish this exit.'; emit();
    return session;
  }
}
