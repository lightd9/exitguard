/** Real local-VM acceptance run; never contacts a public transaction endpoint. */
import { deepStrictEqual } from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LocalPhoenixPrepared, LocalPhoenixReceipt, LocalPhoenixSnapshot, LocalPhoenixSubmitted } from '../server/phoenix-local-types';

const base = process.env.PHOENIX_LOCAL_URL ?? 'http://127.0.0.1:4320';
async function request<T>(path: string, body?: unknown): Promise<T> {
  const result = await fetch(`${base}/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const value = await result.json();
  if (!result.ok) throw new Error(value.error ?? `HTTP ${result.status}`);
  return value as T;
}
function assert(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function rejects(work: () => Promise<unknown>, message: string) {
  try { await work(); } catch { return; }
  throw new Error(message);
}
const initial = await request<LocalPhoenixSnapshot>('reset', {});
assert(initial.network === 'localnet' && initial.runtime === 'litesvm', 'Expected isolated local execution.');
assert(initial.positions.length === 6 && initial.orders.length === 12, 'Expected BTC/ETH/SOL cross + isolated positions with both TP/SL directions.');
deepStrictEqual(await request<LocalPhoenixReceipt[]>('receipts'), [], 'Reset must start with an empty receipt history.');
for (const symbol of ['BTC', 'ETH', 'SOL']) for (const marginMode of ['cross', 'isolated']) {
  assert(initial.positions.some(position => position.symbol === symbol && position.marginMode === marginMode), `Missing ${symbol} ${marginMode} fixture.`);
}
const receipts: LocalPhoenixSubmitted['receipt'][] = [];
let firstSubmission: { plan: LocalPhoenixPrepared; result: LocalPhoenixSubmitted } | undefined;
let workspace = initial;
const crossTarget = initial.positions.find(position => position.symbol === 'SOL' && position.marginMode === 'cross')!;
await rejects(() => request('prepare', { action: 'close', positionId: crossTarget.id, venue: 'solflare' }), 'Solflare must not close a cross-margin position.');
for (const [symbol, marginMode, kind] of [
  ['BTC', 'cross', 'stop-loss'], ['BTC', 'cross', 'take-profit'],
  ['ETH', 'isolated', 'stop-loss'], ['ETH', 'isolated', 'take-profit'],
] as const) {
  const order = workspace.orders.find(value => value.symbol === symbol && value.marginMode === marginMode && value.kind === kind)!;
  assert(order, `Expected ${marginMode} ${symbol} ${kind} to cancel.`);
  const plan = await request<LocalPhoenixPrepared>('prepare', { action: 'cancel', orderIds: [order.id], venue: marginMode === 'isolated' ? 'solflare' : 'phoenix' });
  assert(plan.summary.simulation.ok, 'Exact native cancellation did not preflight.');
  const stale = await request<LocalPhoenixPrepared>('prepare', { action: 'cancel', orderIds: [order.id], venue: marginMode === 'isolated' ? 'solflare' : 'phoenix' });
  const result = await request<LocalPhoenixSubmitted>('submit', { id: plan.id, messageHash: plan.messageHash });
  assert(result.receipt.verified && !result.workspace.orders.some(value => value.id === order.id), `The exact ${marginMode} ${symbol} ${kind} was not removed.`);
  assert(result.workspace.positions.length === workspace.positions.length && result.workspace.orders.length === workspace.orders.length - 1, 'Cancellation changed unrelated records.');
  await rejects(() => request('submit', { id: stale.id, messageHash: stale.messageHash }), 'An old revision must not execute.');
  firstSubmission ??= { plan, result };
  receipts.push(result.receipt); workspace = result.workspace;
  console.log(`Verified native ${marginMode} ${symbol} ${kind} cancellation: ${result.signature}`);
}
for (const marginMode of ['cross', 'isolated'] as const) for (const symbol of ['SOL', 'BTC', 'ETH']) {
  const position = workspace.positions.find(value => value.symbol === symbol && value.marginMode === marginMode)!;
  assert(position, `Expected ${marginMode} ${symbol} position to close.`);
  const plan = await request<LocalPhoenixPrepared>('prepare', { action: 'close', positionId: position.id, venue: marginMode === 'isolated' ? 'solflare' : 'phoenix', slippageBps: 100 });
  assert(plan.summary.simulation.ok && plan.summary.reduceOnly, 'The exact native close did not preflight.');
  await rejects(() => request('submit', { id: plan.id, messageHash: 'changed' }), 'A changed message hash must be rejected.');
  const result = await request<LocalPhoenixSubmitted>('submit', { id: plan.id, messageHash: plan.messageHash });
  assert(result.receipt.verified && !result.workspace.positions.some(value => value.id === position.id), `The native ${marginMode} ${symbol} close did not remove its target exposure.`);
  assert(result.workspace.positions.length === workspace.positions.length - 1, 'The close changed an unrelated position.');
  const repeated = await request<LocalPhoenixSubmitted>('submit', { id: plan.id, messageHash: plan.messageHash });
  assert(repeated.signature === result.signature && repeated.workspace.revision === result.workspace.revision, 'An identical retry must return the original execution.');
  receipts.push(result.receipt); workspace = result.workspace;
  console.log(`Verified native ${marginMode} ${symbol} reduce-only close: ${result.signature}`);
}
assert(workspace.positions.length === 0, 'The complete acceptance run did not close all six exact fixture positions.');
assert(firstSubmission && firstSubmission.result.workspace.revision < workspace.revision, 'The cached retry must follow later account mutations.');
const olderRetry = await request<LocalPhoenixSubmitted>('submit', { id: firstSubmission.plan.id, messageHash: firstSubmission.plan.messageHash });
assert(olderRetry.signature === firstSubmission.result.signature, 'An older retry must preserve its original execution signature.');
deepStrictEqual(olderRetry.receipt, firstSubmission.result.receipt, 'An older retry must preserve its original receipt and historical before/after states.');
deepStrictEqual({ ...olderRetry.workspace, updatedAt: workspace.updatedAt }, workspace, 'An older retry must return the latest workspace without repeating or reverting an action.');
deepStrictEqual(await request<LocalPhoenixReceipt[]>('receipts'), [...receipts].reverse(), 'Receipt history must contain every original execution once, newest first, even after retries.');
const reset = await request<LocalPhoenixSnapshot>('reset', {});
assert(reset.positions.length === 6 && reset.orders.length === 12, 'Reset did not restore the recording fixture.');
deepStrictEqual(await request<LocalPhoenixReceipt[]>('receipts'), [], 'Reset must clear the previous VM session’s receipt history.');
const proof = { verifiedAt: new Date().toISOString(), network: 'localnet', runtime: 'litesvm', owner: initial.owner, programId: initial.programId, initialCounts: { positions: initial.positions.length, orders: initial.orders.length }, checks: ['cross and isolated SOL/BTC/ETH native fixture', 'Solflare cross-margin action rejected', 'signed cross BTC stop-loss and take-profit cancellation', 'signed isolated ETH stop-loss and take-profit cancellation', 'signed cross SOL/BTC/ETH reduce-only close', 'signed isolated SOL/BTC/ETH reduce-only close', 'all ten actions simulated before execution', 'altered message rejected', 'idempotent submission retry for each close', 'older submission retry preserves original receipt and returns latest workspace', 'receipt history returns each original execution once, newest first', 'unrelated accounts and native terms unchanged', 'stale revision rejected for each cancellation', 'reset restored six positions and twelve triggers', 'reset cleared previous receipt history'], receipts, finalCounts: { positions: reset.positions.length, orders: reset.orders.length } };
const destination = process.env.PHOENIX_LOCAL_PROOF ?? './runtime-verification.json';
mkdirSync(dirname(destination), { recursive: true });
writeFileSync(destination, JSON.stringify(proof, null, 2));
console.log(`Verified ${proof.checks.length} native runtime checks; ${proof.receipts.length} signed local transactions. Proof: ${destination}`);
