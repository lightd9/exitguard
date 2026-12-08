import 'dotenv/config';
import express from 'express';
import { PublicKey } from '@solana/web3.js';
import { z } from 'zod';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getProtocolStatus, prepareAction, readPortfolio, confirmStatus, ProtocolError, validateManagementState, readManagementState } from './protocol.js';
import { validateSignedTransaction } from './transactions.js';
import { verifiedConnection } from './network.js';
import { readUnifiedWorkspace } from './workspace.js';
import { mountPhoenixLocalProxy } from './phoenix-local-proxy.js';
import { getDemoSigner, signDemoTransaction } from './demo-wallet.js';
import { assertPlanCurrent, createPlanToken, MAX_PLAN_TOKEN_LENGTH, PlanTokenError, planSigningKey, readPlanToken } from './plan-token.js';

const app = express();
const port = Number(process.env.PORT ?? 4311);
const limits = new Map<string, { count: number; until: number }>();

app.disable('x-powered-by');
// Vercel terminates HTTPS at its proxy and supplies the forwarded protocol.
// Trust that single hop only on the managed deployment, not local callers.
if (process.env.VERCEL === '1') app.set('trust proxy', 1);
app.use(express.json({ limit: '128kb' }));
app.use((_req, res, next) => { res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); next(); });
app.use('/api', (req, res, next) => {
  const key = req.ip ?? 'local'; const now = Date.now(); let limit = limits.get(key);
  if (!limit || limit.until < now) { limit = { count: 0, until: now + 60_000 }; limits.set(key, limit); }
  if (++limit.count > 120) { res.status(429).json({ error: 'Too many requests. Wait a minute before refreshing.' }); return; }
  if (req.method === 'POST' && req.headers.origin) {
    const allowed = new Set([`${req.protocol}://${req.get('host')}`]);
    if (process.env.VERCEL !== '1') {
      for (const origin of [`http://127.0.0.1:${port}`, `http://localhost:${port}`, 'http://127.0.0.1:5173', 'http://localhost:5173']) allowed.add(origin);
    }
    if (!allowed.has(req.headers.origin)) { res.status(403).json({ error: 'This request must come from the ExitGuard app.' }); return; }
  }
  res.setHeader('Cache-Control', 'no-store'); next();
});

const publicKey = z.string().min(32).max(44).refine(s => { try { return PublicKey.isOnCurve(new PublicKey(s).toBytes()); } catch { return false; } }, 'Enter a valid wallet address.');
const accountKey = z.string().min(32).max(44).refine(s => { try { new PublicKey(s); return true; } catch { return false; } }, 'Invalid account address.');
const networkSchema = z.enum(['mainnet-beta', 'devnet']).default('devnet');
const planTokenSchema = z.string().min(1).max(MAX_PLAN_TOKEN_LENGTH);
const prepareSchema = z.object({ owner: publicKey, kind: z.enum(['close', 'cancel', 'reduce', 'protect']), targetId: accountKey, slippageBps: z.number().int().min(10).max(500).default(100), network: networkSchema, minContextSlot: z.number().int().nonnegative().optional(),
  expectedPosition: z.object({ sizeUsdRaw: z.string().regex(/^[0-9]{1,39}$/), side: z.enum(['long', 'short']), updatedSlot: z.string().regex(/^[0-9]+$/), marketToken: accountKey, collateralToken: accountKey, protectionRevision: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
  reduction: z.object({ bps: z.number().int().min(1).max(9999).optional(), sizeUsdRaw: z.string().regex(/^[0-9]{1,39}$/).optional(), acknowledgeNativeFullClose: z.boolean().optional() }).optional(),
  protection: z.object({ operation: z.enum(['add', 'update', 'cancel']), kind: z.enum(['stop-loss', 'take-profit']), orderId: accountKey.optional(), triggerPrice: z.string().max(80).optional(), acceptablePrice: z.string().max(80).optional(), sizeUsdRaw: z.string().regex(/^[0-9]{1,39}$/).optional(), expectedOrderRevision: z.string().regex(/^[a-f0-9]{64}$/).optional() }).optional() });

mountPhoenixLocalProxy(app);

app.get('/api/demo-config', (_req, res, next) => {
  try {
    const signer = getDemoSigner();
    res.json({ enabled: Boolean(signer), network: 'devnet', owner: signer?.owner ?? null, label: signer ? 'Hosted devnet demo signer' : null });
  } catch (error) { next(error); }
});

app.get('/api/workspace', async (req, res, next) => {
  try {
    const owner = publicKey.parse(req.query.owner);
    const network = networkSchema.parse(req.query.network);
    res.json(await readUnifiedWorkspace(owner, network));
  } catch (error) { next(error); }
});

app.get('/api/status', async (req, res, next) => {
  try {
    const network = networkSchema.parse(req.query.network);
    const status = await getProtocolStatus(network);
    let rpcReachable = false;
    try { const rpc = await verifiedConnection(network); await rpc.getSlot('confirmed'); rpcReachable = true; }
    catch (error) { if (error instanceof ProtocolError) status.message = error.message; }
    res.json({ ...status, rpcReachable });
  } catch (e) { next(e); }
});
app.get('/api/portfolio', async (req, res, next) => {
  try {
    const owner = publicKey.parse(req.query.owner);
    const network = networkSchema.parse(req.query.network);
    const slot = req.query.minSlot ? z.coerce.number().int().nonnegative().parse(req.query.minSlot) : undefined;
    await verifiedConnection(network);
    res.json(await readPortfolio(owner, network, slot));
  } catch (e) { next(e); }
});
app.get('/api/management-state', async (req, res, next) => {
  try {
    const owner = publicKey.parse(req.query.owner), network = networkSchema.parse(req.query.network);
    const position = accountKey.parse(req.query.position), request = req.query.request ? accountKey.parse(req.query.request) : undefined;
    const minSlot = req.query.minSlot ? z.coerce.number().int().nonnegative().parse(req.query.minSlot) : undefined;
    await verifiedConnection(network);
    res.json(await readManagementState(owner, network, position, request, minSlot));
  } catch (error) { next(error); }
});
app.post('/api/prepare', async (req, res, next) => {
  try {
    const input = prepareSchema.parse(req.body);
    const signingKey = planSigningKey();
    await verifiedConnection(input.network);
    const plan = await prepareAction(input);
    if (!plan.simulation.ok) { res.status(422).json({ error: plan.simulation.error ?? 'Transaction simulation failed. Nothing was signed or sent.' }); return; }
    // Only the simulated piece is authorized. Setup still requires a fresh
    // prepare/simulation before an action can be signed or relayed.
    plan.planToken = createPlanToken(plan, signingKey);
    res.json(plan);
  } catch (e) { next(e); }
});
app.post('/api/submit', async (req, res, next) => {
  try {
    const input = z.object({ planId: z.string().min(1).max(100), signedTransaction: z.string().min(100).max(24_000), planToken: planTokenSchema }).parse(req.body);
    const stored = readPlanToken(input.planToken, input.planId);
    let validated;
    try { validated = validateSignedTransaction(stored.transactionBase64, input.signedTransaction); }
    catch (error) { res.status(400).json({ error: (error as Error).message }); return; }
    const { bytes, signed, signature } = validated;
    const relay = await verifiedConnection(stored.network);
    // Recover the exact signed transaction before applying freshness checks.
    // Solana signatures identify immutable messages and prevent double execution,
    // including when another function instance handled the original submission.
    const existing = await relay.getSignatureStatuses([signature], { searchTransactionHistory: true });
    if (existing.value[0]) { res.json({ signature }); return; }
    assertPlanCurrent(stored);
    if (!stored.requiresSetup && stored.reviewedInput) await validateManagementState(stored.reviewedInput);
    if (await relay.getBlockHeight('confirmed') > stored.lastValidBlockHeight) { res.status(409).json({ error: 'The transaction blockhash has expired. Check the existing signature and refresh the position.' }); return; }
    const simulation = await relay.simulateTransaction(signed, { sigVerify: true, commitment: 'confirmed' });
    if (simulation.value.err) { res.status(422).json({ error: `Transaction simulation failed before relay: ${JSON.stringify(simulation.value.err)}. Check its signature before retrying.` }); return; }
    assertPlanCurrent(stored);
    const result = await relay.sendRawTransaction(bytes, { skipPreflight: false, preflightCommitment: 'confirmed', maxRetries: 2 });
    if (result !== signature) throw new Error('RPC signature did not match the signed transaction. Inspect the recorded transaction.');
    res.json({ signature });
  } catch (e) { next(e); }
});
app.post('/api/demo/sign', async (req, res, next) => {
  try {
    const input = z.object({ planId: z.string().min(1).max(100), owner: publicKey, planToken: planTokenSchema }).strict().parse(req.body);
    const stored = readPlanToken(input.planToken, input.planId);
    assertPlanCurrent(stored);
    if (stored.owner !== input.owner) { res.status(403).json({ error: 'The demo wallet does not own this reviewed action.' }); return; }
    const signer = getDemoSigner();
    if (!signer) { res.status(404).json({ error: 'Hosted devnet signing is not enabled on this deployment.' }); return; }
    await verifiedConnection(stored.network);
    res.json({ signedTransaction: signDemoTransaction(stored.transactionBase64, signer, stored.network, input.owner) });
  } catch (e) { next(e); }
});
app.get('/api/signature/:signature', async (req, res, next) => {
  try {
    const signature = z.string().min(80).max(90).parse(req.params.signature);
    const network = networkSchema.parse(req.query.network);
    const relay = await verifiedConnection(network);
    const status = await confirmStatus(signature, network);
    const lastValid = req.query.lastValidBlockHeight ? z.coerce.number().int().positive().parse(req.query.lastValidBlockHeight) : undefined;
    const expired = status.status === 'not-found' && lastValid !== undefined && await relay.getBlockHeight('finalized') > lastValid;
    res.json({ ...status, expired });
  } catch (e) { next(e); }
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (fs.existsSync(path.join(root, 'dist'))) {
  app.use(express.static(path.join(root, 'dist')));
  app.get('/{*path}', (_req, res) => res.sendFile(path.join(root, 'dist/index.html')));
}
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const message = error instanceof z.ZodError ? error.issues[0]?.message ?? 'Invalid request.' : error instanceof Error ? error.message : 'The request could not be completed.';
  const safeMessage = message.replace(/https?:\/\/[^\s)'"<>]+/g, '[RPC endpoint]');
  res.status(error instanceof z.ZodError ? 400 : error instanceof ProtocolError || error instanceof PlanTokenError ? error.status : 502).json({ error: safeMessage });
});
setInterval(() => {
  for (const [ip, limit] of limits) if (limit.until < Date.now()) limits.delete(ip);
}, 60_000).unref();
export default app;
if (process.env.VERCEL !== '1') app.listen(port, '127.0.0.1', () => console.log(`ExitGuard API ready at http://127.0.0.1:${port}`));
