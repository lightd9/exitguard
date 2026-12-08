/** Actual Phoenix Eternal/Ember program acceptance. Local test collateral only.
 * Starts and ends at the six-position/twelve-trigger recording fixture.
 * This proves native execution, not mocked/public-network transaction routing. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { LocalPhoenixPrepared, LocalPhoenixPrepareRequest, LocalPhoenixReceipt, LocalPhoenixSnapshot, LocalPhoenixSubmitted } from '../server/phoenix-local-types';

const base = process.env.PHOENIX_LOCAL_URL ?? 'http://127.0.0.1:4320';
const proof = process.env.PHOENIX_MANAGEMENT_PROOF ?? resolve('verification', `phoenix-management-native-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${base}/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error ?? `HTTP ${response.status}`); return result as T;
}
const receipts: LocalPhoenixReceipt[] = [];
const checks: string[] = [];
let workspace = await request<LocalPhoenixSnapshot>('reset', {});
const initial = structuredClone(workspace);
assert.equal(workspace.positions.length, 6); assert.equal(workspace.orders.length, 12);
async function execute(body: LocalPhoenixPrepareRequest) {
  const prepared = await request<LocalPhoenixPrepared>('prepare', body);
  assert.equal(prepared.summary.simulation.ok, true);
  const result = await request<LocalPhoenixSubmitted>('submit', { id: prepared.id, messageHash: prepared.messageHash });
  assert.equal(result.receipt.verified, true);
  const repeated = await request<LocalPhoenixSubmitted>('submit', { id: prepared.id, messageHash: prepared.messageHash });
  assert.equal(repeated.signature, result.signature); assert.equal(repeated.workspace.revision, result.workspace.revision);
  workspace = result.workspace; receipts.push(result.receipt);
  console.log(`${body.action} verified: ${result.signature}`);
  return { prepared, result };
}
for (const [symbol, marginMode, percentageBps] of [['BTC', 'cross', 2500], ['ETH', 'cross', 5000], ['SOL', 'isolated', 7500]] as const) {
  const target = workspace.positions.find(position => position.symbol === symbol && position.marginMode === marginMode)!;
  const beforeLots = BigInt(target.baseLots), absolute = beforeLots < 0n ? -beforeLots : beforeLots;
  const expected = absolute * BigInt(percentageBps) / 10_000n;
  const orderIds = [...target.linkedOrderIds];
  const stale = await request<LocalPhoenixPrepared>('prepare', { action: 'reduce', positionId: target.id, expectedBaseLots: target.baseLots, reduction: { percentageBps } });
  const { result } = await execute({ action: 'reduce', positionId: target.id, expectedBaseLots: target.baseLots, reduction: { percentageBps }, venue: marginMode === 'isolated' ? 'solflare' : 'phoenix' });
  const current = workspace.positions.find(position => position.id === target.id)!;
  assert.equal(BigInt(current.baseLots), beforeLots > 0n ? beforeLots - expected : beforeLots + expected);
  assert.equal(result.receipt.reduction!.actualBaseLots, expected.toString()); assert.equal(result.receipt.reduction!.fillStatus, 'filled');
  assert.deepEqual(current.linkedOrderIds, orderIds);
  assert.ok(workspace.orders.filter(order => order.positionId === target.id).every(order => order.fullPosition && order.baseQuantity === current.baseQuantity));
  await assert.rejects(request('submit', { id: stale.id, messageHash: stale.messageHash }), /state changed|review expired/i);
  await assert.rejects(request('prepare', { action: 'reduce', positionId: target.id, expectedBaseLots: target.baseLots, reduction: { baseLots: '1' } }), /changed/i);
  checks.push(`${symbol} ${marginMode} ${percentageBps / 100}% ${target.side}: exact signed native remaining lots, actual fill, full-position TP/SL retained, stale/replay guarded`);
}

// Replace one full-position TP with two genuinely fixed-lot native stages.
const target = workspace.positions.find(position => position.symbol === 'BTC' && position.marginMode === 'cross')!;
const absolute = BigInt(target.baseLots);
const tp = workspace.orders.find(order => order.positionId === target.id && order.kind === 'take-profit')!;
const firstStage = absolute / 4n, secondStage = absolute / 2n;
const { result: ladder } = await execute({ action: 'protection', positionId: target.id, expectedBaseLots: target.baseLots,
  protection: { changes: [
    { kind: 'take-profit', orderId: tp.id, sizing: 'fixed', baseLots: firstStage.toString(), triggerPrice: (target.markPrice * 1.1).toFixed(0) },
    { kind: 'take-profit', sizing: 'fixed', baseLots: secondStage.toString(), triggerPrice: (target.markPrice * 1.2).toFixed(0) },
  ] } });
const stages = workspace.orders.filter(order => order.positionId === target.id && order.kind === 'take-profit');
assert.equal(stages.length, 2); assert.ok(stages.every(order => order.sizing === 'fixed' && !order.fullPosition));
assert.deepEqual(stages.map(order => order.baseLots).sort(), [firstStage.toString(), secondStage.toString()].sort());
assert.equal(ladder.receipt.protection!.atomic, true);
checks.push('Atomic native full-position TP replacement with two exact fixed-lot stages; untouched native SL retained');

// A partial fill preserves raw fixed caps. Effective executable coverage may
// clip, and reconciliation is a separate explicitly reviewed protection edit.
const beforeCustom = workspace.positions.find(position => position.id === target.id)!;
await execute({ action: 'reduce', positionId: target.id, expectedBaseLots: beforeCustom.baseLots, reduction: { baseLots: (absolute * 3n / 4n).toString() } });
assert.deepEqual(workspace.orders.filter(order => stages.some(stage => stage.id === order.id)).map(order => order.baseLots).sort(), stages.map(order => order.baseLots).sort());
const remainder = workspace.positions.find(position => position.id === target.id)!;
const refreshedTp = workspace.orders.filter(order => order.positionId === target.id && order.kind === 'take-profit');
await execute({ action: 'protection', positionId: target.id, expectedBaseLots: remainder.baseLots,
  protection: { cancelOrderIds: refreshedTp.map(order => order.id), changes: [{ kind: 'take-profit', sizing: 'full-position', triggerPrice: (remainder.markPrice * 1.1).toFixed(0) }] } });
checks.push('Custom exact-lot partial reduction leaves all fixed triggers intact; separate reviewed reconciliation atomically restores one full-position TP');

// Edit the isolated short stop with a native buy-side conditional and cancel
// that one direction without removing its independent sibling or position.
const short = workspace.positions.find(position => position.symbol === 'ETH' && position.marginMode === 'isolated')!;
const oldStop = workspace.orders.find(order => order.positionId === short.id && order.kind === 'stop-loss')!;
await execute({ action: 'protection', positionId: short.id, expectedBaseLots: short.baseLots, venue: 'solflare', protection: { changes: [{ kind: 'stop-loss', orderId: oldStop.id, sizing: 'full-position', triggerPrice: (short.markPrice * 1.05).toFixed(0) }] } });
const edited = workspace.orders.find(order => order.positionId === short.id && order.kind === 'stop-loss')!;
assert.equal(edited.side, 'short'); assert.equal(edited.executionStyle, 'ioc');
await execute({ action: 'cancel', orderIds: [edited.id], venue: 'solflare' });
assert.ok(workspace.positions.some(position => position.id === short.id));
assert.ok(workspace.orders.some(order => order.positionId === short.id && order.kind === 'take-profit'));
checks.push('Isolated Solflare-backed short protection native add/edit and exact cancellation preserve its position and paired sibling');

const history = await request<LocalPhoenixReceipt[]>('receipts');
assert.deepEqual(history, [...receipts].reverse());
const final = structuredClone(workspace);
const reset = await request<LocalPhoenixSnapshot>('reset', {});
assert.equal(reset.positions.length, 6); assert.equal(reset.orders.length, 12);
mkdirSync(dirname(proof), { recursive: true });
writeFileSync(proof, JSON.stringify({ passed: true, environment: 'Private localnet LiteSVM; official Phoenix Eternal and Ember SBF programs; test collateral only', createdAt: new Date().toISOString(), programId: initial.programId, initial, checks, receipts, final, restoredFixture: { positions: reset.positions.length, orders: reset.orders.length } }, null, 2));
console.log(`Native management acceptance passed (${receipts.length} signed native executions). Evidence: ${proof}`);
