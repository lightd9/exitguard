import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { recoverableLiveSession, runPreparedAction, sessionNetwork, verifiedReceipt } from '../src/useExitGuard';
import type { PreparedActionTransport, SetupSubmission } from '../src/useExitGuard';
import type { Portfolio, PrepareActionInput, PreparedAction, SignatureStatus } from '../src/types';
import type { Submission } from '../src/workflow';
import { makeSession } from '../src/workflow';

// Synthetic transactions only: all chain, wallet and relay operations are local.
const payer = Keypair.generate();
const recipient = Keypair.generate().publicKey;
const input: PrepareActionInput = { owner: payer.publicKey.toBase58(), kind: 'close', targetId: 'reviewed-position', network: 'mainnet-beta' };
const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
function transaction(lamports: number) {
  return new VersionedTransaction(new TransactionMessage({
    payerKey: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58(),
    instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient, lamports })],
  }).compileToV0Message());
}
function plan(id: string, tx: VersionedTransaction, setup = false): PreparedAction {
  const piece = { transactionBase64: encode(tx.serialize()), blockhash: tx.message.recentBlockhash, lastValidBlockHeight: 250, role: setup ? 'setup' as const : 'action' as const };
  return { ...input, network: 'mainnet-beta', id, ...piece, owner: input.owner, kind: input.kind, targetId: input.targetId,
    requiresSetup: setup, requestAddress: 'request-account',
    simulation: { ok: true, phase: setup ? 'setup' : 'action', unitsConsumed: 1, logs: [], error: null },
    transactions: setup ? [piece, { ...piece, transactionBase64: encode(transaction(999).serialize()), role: 'action' }] : undefined,
    expiresAt: '2030-01-01T00:00:00.000Z', warnings: [] };
}
function status(signature: string, state: SignatureStatus['status'], slot: number | null = null): SignatureStatus {
  return { signature, status: state, slot, error: null, executionComplete: false };
}
function fixture(plans: PreparedAction[], restored: SetupSubmission[] = []) {
  let journal = structuredClone(restored);
  const actions: Submission[] = [];
  const signed: string[] = [];
  const relayed: { id: string; bytes: string }[] = [];
  const events: string[] = [];
  let prepared = 0;
  const transport: PreparedActionTransport = {
    prepare: async () => { events.push('prepare'); const next = plans[prepared++]; assert.ok(next, 'Unexpected fresh preparation'); return next; },
    sign: async bytes => { events.push('sign'); signed.push(encode(bytes)); const tx = VersionedTransaction.deserialize(bytes); tx.sign([payer]); return tx.serialize(); },
    relay: async (id, bytes) => {
      events.push(`relay:${id}`); relayed.push({ id, bytes });
      if (id.endsWith(':0')) assert.ok(journal.some(s => s.planId === id && s.signedTransactionBase64 === bytes), 'Setup must be saved before relay');
      else assert.ok(actions.some(s => s.planId === id && s.signedTransactionBase64 === bytes), 'Action must be saved before relay');
    },
    signature: async signature => { events.push('confirmed'); return status(signature, 'confirmed', 120); },
    existingSetup: () => journal.find(s => s.confirmedSlot === undefined),
    saveSetup: submission => { events.push(submission.confirmedSlot === undefined ? 'save-setup' : 'save-confirmed'); journal = [...journal.filter(s => s.signature !== submission.signature), structuredClone(submission)]; },
    removeSetup: signature => { events.push('remove-setup'); journal = journal.filter(s => s.signature !== signature); },
    onActionSigned: submission => { events.push('save-action'); actions.push(submission); },
    onState: () => undefined,
    onConfirmedSlot: slot => { assert.equal(slot, 120); },
    assertOwner: () => undefined,
    sleep: async () => undefined,
  };
  return { transport, actions, signed, relayed, events, get journal() { return journal; }, get prepared() { return prepared; } };
}

test('each setup is saved and confirmed before fresh preparation; only the fresh action becomes a close submission', async () => {
  const first = plan('first', transaction(1), true);
  const second = plan('second', transaction(2), true);
  const freshAction = plan('fresh-action', transaction(3));
  const run = fixture([first, second, freshAction]);
  const result = await runPreparedAction(input, run.transport);
  assert.deepEqual(run.signed, [first.transactionBase64, second.transactionBase64, freshAction.transactionBase64]);
  assert.deepEqual(run.relayed.map(s => s.id), ['first:0', 'second:0', 'fresh-action']);
  assert.equal(run.actions.length, 1);
  assert.equal(result.planId, 'fresh-action');
  assert.equal(result.requestAddress, 'request-account');
  assert.ok(run.journal.every(s => s.confirmedSlot === 120 && s.requestAddress === null));
  assert.deepEqual(run.events, [
    'prepare', 'sign', 'save-setup', 'relay:first:0', 'confirmed', 'save-confirmed',
    'prepare', 'sign', 'save-setup', 'relay:second:0', 'confirmed', 'save-confirmed',
    'prepare', 'sign', 'save-action', 'relay:fresh-action',
  ]);
});

test('uncertain setup survives reload with exact signed bytes and resolves before any fresh preparation', async () => {
  const run = fixture([plan('setup', transaction(1), true)]);
  run.transport.signature = async signature => status(signature, 'not-found');
  const relay = run.transport.relay;
  run.transport.relay = async (id, bytes) => { await relay(id, bytes); throw new Error('Connection lost'); };
  await assert.rejects(runPreparedAction(input, run.transport), /signed transaction is saved/);
  assert.equal(run.prepared, 1);
  assert.equal(run.signed.length, 1);
  assert.equal(run.actions.length, 0);
  assert.equal(run.journal.length, 1);
  assert.equal(run.relayed.length, 2);
  assert.deepEqual(run.relayed[0], run.relayed[1]);
  const persisted: SetupSubmission[] = JSON.parse(JSON.stringify(run.journal));
  const restored = fixture([plan('after-reload', transaction(2))], persisted);
  let checks = 0;
  const restoredRelay = restored.transport.relay;
  restored.transport.relay = async (id, bytes) => {
    if (id === 'setup:0') { assert.equal(bytes, persisted[0].signedTransactionBase64); return; }
    await restoredRelay(id, bytes);
  };
  restored.transport.signature = async signature => {
    assert.equal(signature, persisted[0].signature);
    assert.equal(restored.prepared, 0, 'An uncertain setup must block fresh preparation');
    checks++;
    return status(signature, checks === 1 ? 'not-found' : 'confirmed', checks === 1 ? null : 120);
  };
  const resumed = await runPreparedAction(input, restored.transport);
  assert.equal(checks, 2);
  assert.equal(restored.signed.length, 1, 'Resume must not sign setup again');
  assert.equal(resumed.planId, 'after-reload');
  assert.equal(restored.journal[0].signature, persisted[0].signature);
  assert.equal(restored.journal[0].confirmedSlot, 120);
});

test('server plan proofs follow signing, persisted setup recovery and action relay', async () => {
  const setup = { ...plan('hosted-setup', transaction(1), true), planToken: 'opaque-setup-proof' };
  const fresh = { ...plan('hosted-action', transaction(2)), planToken: 'opaque-action-proof' };
  const run = fixture([setup]);
  const sign = run.transport.sign;
  run.transport.sign = async (bytes, id, proof) => {
    assert.equal(id, 'hosted-setup:0'); assert.equal(proof, setup.planToken);
    return sign(bytes, id, proof);
  };
  run.transport.signature = async signature => status(signature, 'not-found');
  run.transport.relay = async (id, bytes, proof) => {
    assert.equal(id, 'hosted-setup:0'); assert.equal(proof, setup.planToken);
    assert.equal(run.journal[0].planToken, proof, 'The recovery proof must be saved before relay');
    assert.equal(run.journal[0].signedTransactionBase64, bytes);
  };
  await assert.rejects(runPreparedAction(input, run.transport), /signed transaction is saved/);
  const saved = JSON.parse(JSON.stringify(run.journal)) as SetupSubmission[];
  const restored = fixture([fresh], saved);
  let checks = 0;
  restored.transport.signature = async signature => status(signature, ++checks === 1 ? 'not-found' : 'confirmed', checks === 1 ? null : 120);
  restored.transport.relay = async (id, bytes, proof) => {
    if (id === 'hosted-setup:0') {
      assert.equal(proof, setup.planToken); assert.equal(bytes, saved[0].signedTransactionBase64);
      assert.equal(restored.prepared, 0, 'Setup recovery precedes fresh preparation');
    } else {
      assert.equal(id, 'hosted-action'); assert.equal(proof, fresh.planToken);
      assert.equal(restored.actions[0].planToken, proof);
    }
  };
  const result = await runPreparedAction(input, restored.transport);
  assert.equal(result.planToken, fresh.planToken);
  assert.equal(restored.signed.length, 1, 'Reload must never re-sign the uncertain setup');
});

for (const outcome of ['failed', 'expired'] as const) {
  test(`authoritative setup ${outcome} removes only that record and requires an explicit retry`, async () => {
    const tx = transaction(1); tx.sign([payer]);
    const saved: SetupSubmission = { owner: input.owner, kind: input.kind, targetId: input.targetId,
      signature: bs58.encode(tx.signatures[0]), planId: 'old:0', signedTransactionBase64: encode(tx.serialize()), lastValidBlockHeight: 250 };
    const run = fixture([plan('retry', transaction(2))], [saved]);
    run.transport.signature = async signature => ({ ...status(signature, outcome === 'failed' ? 'failed' : 'not-found'), expired: outcome === 'expired' });
    await assert.rejects(runPreparedAction(input, run.transport), /Resume to prepare from current state/);
    assert.equal(run.journal.length, 0);
    assert.equal(run.prepared, 0);
    assert.equal(run.signed.length, 0);
    assert.equal(run.relayed.length, 0);
    const result = await runPreparedAction(input, run.transport);
    assert.equal(result.planId, 'retry');
    assert.equal(run.signed.length, 1);
  });
}

test('failed durable setup persistence prevents relay and trading action signing', async () => {
  const run = fixture([plan('setup', transaction(1), true)]);
  run.transport.saveSetup = () => { throw new Error('Storage unavailable'); };
  await assert.rejects(runPreparedAction(input, run.transport), /Storage unavailable/);
  assert.equal(run.signed.length, 1);
  assert.equal(run.relayed.length, 0);
  assert.equal(run.actions.length, 0);
});

test('the client rejects a simulation for the wrong phase before asking the wallet to sign', async () => {
  const wrong = plan('wrong', transaction(1), true); wrong.simulation.phase = 'action';
  const run = fixture([wrong]);
  await assert.rejects(runPreparedAction(input, run.transport), /simulation does not cover/);
  assert.equal(run.signed.length, 0);
  assert.equal(run.relayed.length, 0);
});

test('a wallet returning a different signed message cannot be persisted or relayed', async () => {
  const run = fixture([plan('action', transaction(1))]);
  run.transport.sign = async () => { const changed = transaction(1000); changed.sign([payer]); return changed.serialize(); };
  await assert.rejects(runPreparedAction(input, run.transport), /different from the simulated plan/);
  assert.equal(run.actions.length, 0);
  assert.equal(run.relayed.length, 0);
});

test('a different saved session with unresolved setup takes priority when acquiring the wallet lock', () => {
  const session = makeSession({ owner: input.owner, kind: 'close', positionId: input.targetId, market: 'SOL', initialSizeUsd: 1, orderIds: [] });
  const setup: SetupSubmission = { owner: input.owner, kind: input.kind, targetId: input.targetId, signature: 'saved-signature', signedTransactionBase64: 'exact-signed-bytes', planId: 'old:0' };
  const saved = { mode: 'live' as const, session, setupSubmissions: { [session.id]: [setup] } };
  assert.equal(recoverableLiveSession(saved, 'another-review')?.id, session.id);
  assert.equal(recoverableLiveSession(saved)?.id, session.id, 'Idle effects must preserve the tracked session');
  assert.equal(recoverableLiveSession({ ...saved, setupSubmissions: { [session.id]: [{ ...setup, confirmedSlot: 120 }] } }, 'another-review'), null);
});

test('latest same-session submissions and completed state replace stale state under the wallet lock', () => {
  const session = makeSession({ owner: input.owner, kind: 'close', positionId: input.targetId, market: 'SOL', initialSizeUsd: 1, orderIds: [] });
  const pending = { ...session, stage: 'wait' as const, closeSubmission: { signature: 'already-submitted', signedTransactionBase64: 'exact-signed-bytes' } };
  assert.equal(recoverableLiveSession({ mode: 'live', session: pending }, session.id), pending);
  assert.equal(recoverableLiveSession({ mode: 'live', session: pending }, 'different-review'), pending);
  const complete = { ...pending, stage: 'complete' as const };
  assert.equal(recoverableLiveSession({ mode: 'live', session: complete }, session.id), complete);
  assert.equal(recoverableLiveSession({ mode: 'live', session: complete }, 'different-review'), complete, 'A completed session without its receipt still needs recovery');
  assert.equal(recoverableLiveSession({ mode: 'live', session: complete, receipt: { id: complete.id, market: 'SOL', closedSizeUsd: 1, canceledOrders: 0, reviewedOrdersRemoved: 0, remainingSizeUsd: 0, remainingOrders: 0, createdAt: '', demo: false, signatures: [] } }, 'different-review'), null);
  assert.equal(recoverableLiveSession({ mode: 'live', session }, 'different-review'), null, 'An unsigned draft does not replace another review');
  assert.equal(recoverableLiveSession({ mode: 'demo', session: pending }, session.id), null);
});


test('devnet setup journals cannot be resumed against mainnet, and untagged setup remains mainnet', async () => {
  const saved: SetupSubmission = { owner: input.owner, kind: input.kind, targetId: input.targetId, signature: 'setup-signature' };
  for (const [setup, targetNetwork] of [[{ ...saved, network: 'devnet' }, 'mainnet-beta'], [saved, 'devnet']] as const) {
    const run = fixture([], [setup]);
    await assert.rejects(runPreparedAction({ ...input, network: targetNetwork }, run.transport), /saved account setup does not match/);
    assert.equal(run.prepared, 0);
    assert.equal(run.signed.length, 0);
    assert.equal(run.relayed.length, 0);
  }
});

test('a plan on the wrong network is rejected before wallet signing', async () => {
  const mainnet = plan('wrong-network', transaction(0));
  const run = fixture([mainnet]);
  await assert.rejects(runPreparedAction({ ...input, network: 'devnet' }, run.transport), /does not match the reviewed action/);
  assert.equal(run.signed.length, 0);
  assert.equal(run.relayed.length, 0);
});

test('devnet setup records pin their cluster and default preparation uses devnet', async () => {
  const setup = { ...plan('devnet-setup', transaction(0), true), network: 'devnet' as const };
  const action = { ...plan('devnet-action', transaction(0)), network: 'devnet' as const };
  const run = fixture([setup, action]);
  await runPreparedAction({ ...input, network: undefined }, run.transport);
  assert.equal(run.journal[0].network, 'devnet');
  assert.equal(run.journal[0].confirmedSlot, 120);
});

test('legacy session scope remains mainnet and legacy demo remains simulated', () => {
  const mainnet = makeSession({ owner: input.owner, kind: 'close', positionId: input.targetId, market: 'SOL', initialSizeUsd: 1, orderIds: [] });
  const { network: _oldNetwork, ...legacy } = mainnet;
  assert.equal(sessionNetwork(legacy), 'mainnet-beta');
  assert.equal(sessionNetwork({ ...legacy, owner: 'Demo wallet' }), 'demo');
  assert.equal(sessionNetwork({ ...legacy, network: 'devnet' }), 'devnet');
});


test('a keeper-removed order is resolved without attributing a cancellation to ExitGuard', () => {
  const session = { ...makeSession({ owner: input.owner, network: 'devnet', kind: 'close', positionId: input.targetId, market: 'SOL/USD', initialSizeUsd: 5, orderIds: ['tp', 'sl'] }),
    stage: 'complete' as const, completedOrderIds: ['tp', 'sl'], closeSubmission: { signature: 'close-only' } };
  const final: Portfolio = { owner: input.owner, network: 'devnet', source: 'onchain', protocol: 'GMTrade', positions: [], orders: [], slot: 123, warnings: [], updatedAt: '' };
  const receipt = verifiedReceipt(session, final, new Set(['close-only']));
  assert.equal(receipt.reviewedOrdersRemoved, 2);
  assert.equal(receipt.canceledOrders, 0);
  assert.deepEqual(receipt.signatures, ['close-only']);
});

test('receipt counts only confirmed reviewed cancellation submissions separately from all removed orders', () => {
  const session = { ...makeSession({ owner: input.owner, network: 'devnet', kind: 'cleanup', positionId: null, market: 'SOL/USD', initialSizeUsd: 0, orderIds: ['tp', 'sl'] }),
    stage: 'complete' as const, completedOrderIds: ['tp', 'sl'], cancelSubmissions: { tp: { signature: 'confirmed-tp' }, sl: { signature: 'unconfirmed-sl' }, unrelated: { signature: 'confirmed-other' } } };
  const final: Portfolio = { owner: input.owner, network: 'devnet', source: 'onchain', protocol: 'GMTrade', positions: [], orders: [], slot: 123, warnings: [], updatedAt: '' };
  const receipt = verifiedReceipt(session, final, new Set(['confirmed-tp', 'confirmed-other']));
  assert.equal(receipt.reviewedOrdersRemoved, 2);
  assert.equal(receipt.canceledOrders, 1);
  const both = verifiedReceipt(session, final, new Set(['confirmed-tp', 'unconfirmed-sl']));
  assert.equal(both.canceledOrders, 2);
});
