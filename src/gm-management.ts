import type { GmPositionReview, Network, Portfolio, Position, Order, PrepareActionInput, PreparedAction } from './types.js';
import type { Submission } from './workflow.js';
import type { SetupSubmission } from './useExitGuard.js';

export type GmManagementInput = Omit<PrepareActionInput, 'owner' | 'network'> & { kind: 'reduce' | 'protect' };
export function gmOrderReview(order: Order): { expectedOrderRevision: string } {
  if (!order.revision) throw new Error('Exact native order revision is unavailable. Refresh before editing protection.');
  return { expectedOrderRevision: order.revision };
}
export type GmManagementPhase = 'review' | 'signing' | 'submitted' | 'accepted' | 'pending' | 'partially-filled' | 'filled' | 'verified' | 'error';
export interface GmManagementReceipt {
  id: string; protocol: 'GMTrade'; owner: string; network: Network | 'demo'; positionId: string; kind: 'reduce' | 'protect';
  operation: 'reduce' | 'add' | 'update' | 'cancel'; requestedSizeUsdRaw: string; actualReductionUsdRaw: string;
  remainingSizeUsdRaw: string; beforeSizeUsdRaw: string; changedOrderIds: string[]; preservedOrderIds: string[];
  reconciliationOrderIds: string[]; signature: string | null; requestAddress: string | null;
  phase: 'verified'; requestPhase: 'pending' | 'partially-filled' | 'filled'; createdAt: string; valuation: 'USD20'; warnings: string[];
}
export interface GmManagementJournal {
  id: string; input: PrepareActionInput; approvedPreview?: PreparedAction['management']; preview?: PreparedAction['management']; submission: Submission | null;
  setupSubmissions: SetupSubmission[]; phase: GmManagementPhase; minSlot?: number; error: string | null; createdAt: string;
}
export function gmPositionReview(position: Position): GmPositionReview {
  if (!position.sizeUsdRaw || !position.updatedSlot || !position.protectionRevision) throw new Error('Exact native position data is unavailable. Refresh before reviewing management.');
  return { sizeUsdRaw: position.sizeUsdRaw, side: position.side, updatedSlot: position.updatedSlot,
    marketToken: position.marketToken, collateralToken: position.collateralToken, protectionRevision: position.protectionRevision };
}
export function usd20Decimal(value: string): string {
  const digits = BigInt(value).toString().padStart(21, '0');
  return `${digits.slice(0, -20)}.${digits.slice(-20)}`.replace(/\.?0+$/, '');
}
export function usd20FromDecimal(value: string): string {
  if (!/^(0|[1-9][0-9]*)(\.[0-9]{1,20})?$/.test(value)) throw new Error('Enter a positive USD size with at most 20 decimal places.');
  const [whole, fraction = ''] = value.split('.');
  const raw = BigInt(whole + fraction.padEnd(20, '0'));
  if (raw <= 0n || raw > (1n << 128n) - 1n) throw new Error('Enter a positive native USD20 size in range.');
  return raw.toString();
}
export function gmManagementIsPending(journal: GmManagementJournal | null): boolean {
  return Boolean(journal && journal.phase !== 'verified' && (journal.submission || journal.setupSubmissions.some(s => s.confirmedSlot === undefined)));
}
export interface GmManagementObservation {
  phase: GmManagementPhase; complete: boolean; actualReductionUsdRaw: string; remainingSizeUsdRaw: string;
  reconciliationOrderIds: string[]; warnings: string[];
}
/** State verification follows a confirmed signature, never replaces it. Snapshot delta is not fee-adjusted realized PnL. */
export function observeGmManagement(journal: GmManagementJournal, portfolio: Portfolio, requestState: 'not-observed' | 'pending' | 'completed' | 'cancelled'): GmManagementObservation {
  const { input, preview, submission } = journal;
  if (portfolio.owner !== input.owner || portfolio.network !== input.network || portfolio.source !== 'onchain') throw new Error('The management snapshot belongs to another wallet or network.');
  if (!preview || !submission) throw new Error('The signed management review is missing.');
  const position = portfolio.positions.find(p => p.id === input.targetId);
  if (position && (position.side !== input.expectedPosition?.side || position.marketToken !== input.expectedPosition?.marketToken || position.collateralToken !== input.expectedPosition?.collateralToken)) throw new Error('Position identity or side changed. Inspect current state before another action.');
  if (position && !position.sizeUsdRaw) throw new Error('Exact native remaining exposure is unavailable.');
  const before = BigInt(preview.initialSizeUsdRaw), remaining = BigInt(position?.sizeUsdRaw ?? '0');
  if (remaining < 0n || remaining > before) throw new Error('Exposure increased concurrently. The request remains tracked; inspect its venue state.');
  const actual = before - remaining;
  const linked = portfolio.orders.filter(o => o.positionId === input.targetId && ['stop-loss', 'take-profit'].includes(o.kind));
  const reconciliationOrderIds = linked.filter(o => !o.sizeUsdRaw || BigInt(o.sizeUsdRaw) > remaining).map(o => o.id);
  const warnings = ['Observed position decrease is a snapshot delta; concurrent venue actions may contribute. Fees, funding, price impact and collateral withdrawal are not inferred.'];
  let complete = false, phase: GmManagementPhase = 'pending';
  if (input.kind === 'reduce') {
    if (requestState === 'cancelled') throw new Error('The native request was cancelled. Its remaining exposure is verified; review a fresh action separately.');
    complete = requestState !== 'pending' && actual > 0n;
    phase = actual === 0n ? 'pending' : requestState === 'pending' || actual < BigInt(preview.requestedSizeUsdRaw) ? 'partially-filled' : 'filled';
    if (requestState === 'completed' && actual === 0n) throw new Error('The request completed without a verified position decrease. Inspect concurrent fills before another action.');
    if (remaining === 0n) warnings.push('The position is closed. Protection cleanup requires a separate explicit reviewed workflow.');
    else warnings.push('Exposure remains. No full-close cleanup was run; existing protection remains for separate reviewed reconciliation.');
  } else {
    const change = input.protection!;
    const orderId = change.operation === 'add' ? submission.requestAddress : change.orderId;
    const order = portfolio.orders.find(o => o.id === orderId);
    if (change.operation === 'cancel') complete = !order;
    else if (order) {
      if (order.positionId !== input.targetId || order.side !== input.expectedPosition?.side || order.kind !== change.kind) throw new Error('Native protection association changed; verification paused.');
      const triggerMatches = Boolean(preview.triggerPriceRaw && order.triggerPriceRaw === preview.triggerPriceRaw);
      const boundMatches = Boolean(preview.acceptablePriceRaw && order.acceptablePriceRaw === preview.acceptablePriceRaw);
      complete = order.sizeUsdRaw === change.sizeUsdRaw && triggerMatches && boundMatches;
    }
    if (!complete && requestState === 'completed') throw new Error('Protection triggered before a resting-order verification. Inspect the actual position and remaining orders.');
    phase = complete ? 'filled' : 'pending';
  }
  if (reconciliationOrderIds.length) warnings.push('Fixed protection sizes exceed remaining exposure. Review those exact native orders before changing them; they were preserved.');
  return { phase, complete, actualReductionUsdRaw: actual.toString(), remainingSizeUsdRaw: remaining.toString(), reconciliationOrderIds, warnings };
}
export function gmManagementReceipt(journal: GmManagementJournal, portfolio: Portfolio, observation: GmManagementObservation): GmManagementReceipt {
  if (!observation.complete || !journal.preview || !journal.submission) throw new Error('A pending management action cannot produce a completed receipt.');
  const changed = journal.input.kind === 'protect' ? [journal.preview.orderId].filter((id): id is string => Boolean(id)) : [];
  return { id: journal.id, protocol: 'GMTrade', owner: journal.input.owner, network: journal.input.network!, positionId: journal.input.targetId,
    kind: journal.input.kind as 'reduce' | 'protect', operation: journal.preview.operation, requestedSizeUsdRaw: journal.preview.requestedSizeUsdRaw,
    actualReductionUsdRaw: observation.actualReductionUsdRaw, remainingSizeUsdRaw: observation.remainingSizeUsdRaw, beforeSizeUsdRaw: journal.preview.initialSizeUsdRaw,
    changedOrderIds: changed, preservedOrderIds: portfolio.orders.filter(o => o.positionId === journal.input.targetId && !changed.includes(o.id)).map(o => o.id),
    reconciliationOrderIds: observation.reconciliationOrderIds, signature: journal.submission.signature, requestAddress: journal.submission.requestAddress ?? null,
    phase: 'verified', requestPhase: observation.phase === 'partially-filled' ? 'partially-filled' : 'filled', createdAt: new Date().toISOString(), valuation: 'USD20', warnings: observation.warnings };
}
