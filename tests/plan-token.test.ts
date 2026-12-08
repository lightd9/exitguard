import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { assertPlanCurrent, createPlanToken, MAX_PLAN_TOKEN_LENGTH, planSigningKey, readPlanToken } from '../server/plan-token';
import type { PreparedAction } from '../src/types';

const payer = Keypair.generate();
const key = randomBytes(32);
const now = Date.now();
function fixture(setup = false): PreparedAction {
  const tx = new VersionedTransaction(new TransactionMessage({
    payerKey: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58(),
    instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })],
  }).compileToV0Message());
  const piece = { transactionBase64: Buffer.from(tx.serialize()).toString('base64'), blockhash: tx.message.recentBlockhash, lastValidBlockHeight: 123, role: 'setup' as const };
  return { id: 'review-123', owner: payer.publicKey.toBase58(), kind: 'reduce', targetId: Keypair.generate().publicKey.toBase58(),
    network: 'devnet', requiresSetup: setup, ...piece, requestAddress: null, warnings: [],
    transactions: setup ? [piece, { ...piece, role: 'action', transactionBase64: 'not-yet-simulated-action' }] : undefined,
    simulation: { phase: setup ? 'setup' : 'action', ok: true, unitsConsumed: 123, logs: [], error: null },
    reviewedInput: { owner: payer.publicKey.toBase58(), targetId: 'native-position', kind: 'reduce', network: 'devnet', reduction: { sizeUsdRaw: '123456789012345678901234567890' } },
    expiresAt: new Date(now + 45_000).toISOString() };
}

test('a second function instance recovers the exact authenticated transaction and integer review with the same stable secret', () => {
  const env = { VERCEL: '1', PLAN_SIGNING_SECRET: randomBytes(32).toString('hex') };
  const plan = fixture();
  const token = createPlanToken(plan, planSigningKey(env), now);
  const decoded = readPlanToken(token, plan.id, planSigningKey({ ...env }), now + 1_000);
  assert.equal(decoded.transactionBase64, plan.transactionBase64);
  assert.equal(decoded.lastValidBlockHeight, plan.lastValidBlockHeight);
  assert.equal(decoded.owner, plan.owner);
  assert.equal(decoded.network, 'devnet');
  assert.deepEqual(decoded.reviewedInput, plan.reviewedInput);
  assert.equal(token.includes(env.PLAN_SIGNING_SECRET), false);
  assert.doesNotThrow(() => assertPlanCurrent(decoded, now + 1_000));
});

test('setup authorization binds only the simulated setup piece and cannot be used for the later trading action', () => {
  const plan = fixture(true);
  const token = createPlanToken(plan, key, now);
  const decoded = readPlanToken(token, `${plan.id}:0`, key, now);
  assert.equal(decoded.transactionBase64, plan.transactions![0].transactionBase64);
  assert.equal(decoded.requiresSetup, true);
  assert.equal(decoded.reviewedInput, undefined);
  assert.throws(() => readPlanToken(token, plan.id, key, now), /invalid/);
  assert.equal(token.includes('not-yet-simulated-action'), false);
  plan.simulation.phase = 'action';
  assert.throws(() => createPlanToken(plan, key, now), /matching simulation/);
});

test('changing a token transaction, owner, network, id or MAC, and replacing the signing key all fail authentication', () => {
  const plan = fixture();
  const token = createPlanToken(plan, key, now);
  const [version, payload, signature] = token.split('.');
  for (const changed of [{ transactionBase64: 'x'.repeat(200) }, { owner: Keypair.generate().publicKey.toBase58() }, { network: 'mainnet-beta' }, { planId: 'other-review' }]) {
    const body = { ...JSON.parse(Buffer.from(payload, 'base64url').toString()), ...changed };
    const tampered = `${version}.${Buffer.from(JSON.stringify(body)).toString('base64url')}.${signature}`;
    assert.throws(() => readPlanToken(tampered, plan.id, key, now), /invalid/);
  }
  assert.throws(() => readPlanToken(`${version}.${payload}.${signature[0] === 'a' ? 'b' : 'a'}${signature.slice(1)}`, plan.id, key, now), /invalid/);
  assert.throws(() => readPlanToken(token, plan.id, randomBytes(32), now), /invalid/);
});

test('expired review can identify a saved signature during recovery but never authorize a fresh signature or relay', () => {
  const plan = fixture();
  const token = createPlanToken(plan, key, now);
  const expired = readPlanToken(token, plan.id, key, now + 45_000);
  assert.throws(() => assertPlanCurrent(expired, now + 45_000), /expired/);
  assert.throws(() => readPlanToken(token, plan.id, key, now + 45_000 + 600_001), /expired/);
  assert.throws(() => createPlanToken({ ...plan, expiresAt: new Date(now).toISOString() }, key, now), /expired/);
});

test('tokens reject failed simulations, oversized data and malformed envelopes before serving transaction data', () => {
  assert.throws(() => createPlanToken({ ...fixture(), simulation: { ...fixture().simulation, ok: false } }, key, now), /matching simulation/);
  assert.throws(() => readPlanToken('x'.repeat(MAX_PLAN_TOKEN_LENGTH + 1), 'review-123', key, now), /invalid/);
  for (const token of ['', 'v2.a.a', 'v1.%%%.aaa', 'v1.a.' + 'a'.repeat(43)]) assert.throws(() => readPlanToken(token, 'review-123', key, now), /invalid/);
});

test('hosted preparation fails closed without a stable secret and demo key derivation remains domain separated', () => {
  assert.throws(() => planSigningKey({ VERCEL: '1' }), /requires.*PLAN_SIGNING_SECRET/);
  assert.throws(() => planSigningKey({ VERCEL: '1', PLAN_SIGNING_SECRET: 'short' }), /at least 32 bytes/);
  const secret = bs58.encode(Keypair.generate().secretKey);
  const demoKey = planSigningKey({ VERCEL: '1', DEMO_DEVNET_KEYPAIR: secret });
  assert.deepEqual(demoKey, planSigningKey({ VERCEL: '1', DEMO_DEVNET_KEYPAIR: secret }));
  assert.notDeepEqual(demoKey, planSigningKey({ VERCEL: '1', PLAN_SIGNING_SECRET: secret }));
  assert.throws(() => planSigningKey({ VERCEL: '1', DEMO_DEVNET_KEYPAIR: 'invalid-key' }), /signer is invalid/);
  assert.deepEqual(planSigningKey({}), planSigningKey({}));
});
