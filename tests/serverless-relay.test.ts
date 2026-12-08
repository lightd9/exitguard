import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { createPlanToken, planSigningKey } from '../server/plan-token';
import { NETWORK_GENESIS } from '../server/network';
import { getConnection } from '../server/protocol';
import type { PreparedAction } from '../src/types';

test('serverless relay verifies portable authorization, recovers submitted signatures and accepts only the deployed HTTPS origin', async t => {
  const previous = { VERCEL: process.env.VERCEL, PLAN_SIGNING_SECRET: process.env.PLAN_SIGNING_SECRET, DEMO_DEVNET_KEYPAIR: process.env.DEMO_DEVNET_KEYPAIR };
  const payer = Keypair.generate();
  process.env.VERCEL = '1';
  process.env.PLAN_SIGNING_SECRET = randomBytes(32).toString('hex');
  process.env.DEMO_DEVNET_KEYPAIR = JSON.stringify(Array.from(payer.secretKey));
  const connection = getConnection('devnet');
  const originals = {
    getGenesisHash: connection.getGenesisHash, getSignatureStatuses: connection.getSignatureStatuses,
    getBlockHeight: connection.getBlockHeight, simulateTransaction: connection.simulateTransaction,
    sendRawTransaction: connection.sendRawTransaction,
  };
  let seen = false, relays = 0, simulations = 0;
  Object.assign(connection, {
    getGenesisHash: async () => NETWORK_GENESIS.devnet,
    getSignatureStatuses: async () => ({ context: { slot: 100 }, value: [seen ? { slot: 100, confirmations: 1, err: null, confirmationStatus: 'confirmed' } : null] }),
    getBlockHeight: async () => 100,
    simulateTransaction: async () => { simulations++; return { context: { slot: 100 }, value: { err: null, logs: [], unitsConsumed: 1 } }; },
    sendRawTransaction: async (bytes: Uint8Array) => { relays++; return bs58.encode(VersionedTransaction.deserialize(bytes).signatures[0]); },
  });
  const { default: app } = await import('../server/index');
  const server = await new Promise<ReturnType<typeof app.listen>>(resolve => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const post = (route: string, body: unknown, origin = base.replace('http:', 'https:'), forwarded = 'https') => fetch(`${base}/api${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', origin, 'x-forwarded-proto': forwarded }, body: JSON.stringify(body),
  });
  function fixture(issuedAt = Date.now(), setup = false) {
    const transaction = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })],
    }).compileToV0Message());
    const transactionBase64 = Buffer.from(transaction.serialize()).toString('base64');
    const plan: PreparedAction = { id: randomBytes(12).toString('hex'), owner: payer.publicKey.toBase58(), kind: 'close',
      targetId: Keypair.generate().publicKey.toBase58(), network: 'devnet', requiresSetup: setup, transactionBase64,
      blockhash: transaction.message.recentBlockhash, lastValidBlockHeight: 200, requestAddress: null, warnings: [],
      simulation: { phase: setup ? 'setup' : 'action', ok: true, unitsConsumed: 1, logs: [], error: null },
      expiresAt: new Date(issuedAt + 45_000).toISOString(),
      transactions: setup ? [{ transactionBase64, blockhash: transaction.message.recentBlockhash, lastValidBlockHeight: 200, role: 'setup' }] : undefined };
    const planToken = createPlanToken(plan, planSigningKey(), issuedAt);
    transaction.sign([payer]);
    return { planId: setup ? `${plan.id}:0` : plan.id, planToken, owner: plan.owner, signedTransaction: Buffer.from(transaction.serialize()).toString('base64') };
  }
  try {
    await t.test('the HTTPS origin passes the trusted proxy check and unrelated origins stay blocked', async () => {
      assert.equal((await post('/submit', {})).status, 400);
      assert.equal((await post('/submit', {}, 'https://unrelated.example')).status, 403);
      assert.equal((await post('/submit', {}, 'http://localhost:5173')).status, 403);
    });
    await t.test('fresh authenticated bytes relay without a process-local prepare entry', async () => {
      const fixtureData = fixture();
      const response = await post('/submit', fixtureData);
      assert.equal(response.status, 200, await response.text());
      assert.equal(relays, 1);
      assert.equal(simulations, 1);
    });
    await t.test('tampered or missing authorization never simulates or relays', async () => {
      const fixtureData = fixture();
      const [version, payload, signature] = fixtureData.planToken.split('.');
      const body = JSON.parse(Buffer.from(payload, 'base64url').toString());
      body.network = 'mainnet-beta';
      fixtureData.planToken = `${version}.${Buffer.from(JSON.stringify(body)).toString('base64url')}.${signature}`;
      assert.equal((await post('/submit', fixtureData)).status, 409);
      assert.equal((await post('/submit', { ...fixtureData, planToken: undefined })).status, 400);
      assert.equal(relays, 1);
      assert.equal(simulations, 1);
    });
    await t.test('expired review recovers an observed exact signature without submitting again', async () => {
      seen = true;
      const response = await post('/submit', fixture(Date.now() - 60_000));
      assert.equal(response.status, 200, await response.text());
      assert.equal(relays, 1);
      seen = false;
    });
    await t.test('unobserved expired review cannot relay or request a hosted signature', async () => {
      const fixtureData = fixture(Date.now() - 60_000);
      assert.equal((await post('/submit', fixtureData)).status, 409);
      const { planId, planToken, owner } = fixtureData;
      assert.equal((await post('/demo/sign', { planId, planToken, owner })).status, 409);
      assert.equal(relays, 1);
      assert.equal(simulations, 1);
    });
    await t.test('hosted signing checks token ownership and signs the authenticated setup piece', async () => {
      const { planId, planToken, owner, signedTransaction } = fixture(Date.now(), true);
      assert.equal((await post('/demo/sign', { planId, planToken, owner: Keypair.generate().publicKey.toBase58() })).status, 403);
      const response = await post('/demo/sign', { planId, planToken, owner });
      assert.equal(response.status, 200);
      assert.equal((await response.json() as { signedTransaction: string }).signedTransaction, signedTransaction);
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    Object.assign(connection, originals);
    for (const [name, value] of Object.entries(previous)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});
