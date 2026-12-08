import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { Keypair } from '@solana/web3.js';
import bs58 from 'bs58';
import type { PreparedAction, PrepareActionInput } from '../src/types.js';

export const MAX_PLAN_TOKEN_LENGTH = 16_384;
const RECOVERY_WINDOW_MS = 10 * 60_000;
const localKey = randomBytes(32);
const domain = 'ExitGuard prepared transaction authorization v1';

export class PlanTokenError extends Error {
  constructor(message: string, public status = 409) { super(message); this.name = 'PlanTokenError'; }
}

/** Tokens contain only public review data. A dedicated server secret authenticates
 * them across function instances; it is never included in the token or response. */
export function planSigningKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  if (env.PLAN_SIGNING_SECRET) {
    if (Buffer.byteLength(env.PLAN_SIGNING_SECRET) < 32) throw new PlanTokenError('PLAN_SIGNING_SECRET must contain at least 32 bytes.', 503);
    return createHmac('sha256', env.PLAN_SIGNING_SECRET).update(domain).digest();
  }
  if (env.DEMO_DEVNET_KEYPAIR) {
    let secret: Uint8Array;
    try {
      const raw = env.DEMO_DEVNET_KEYPAIR.trim();
      if (raw.startsWith('[')) {
        const bytes: unknown = JSON.parse(raw);
        if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) throw new Error('Invalid keypair');
        secret = Keypair.fromSecretKey(Uint8Array.from(bytes)).secretKey;
      } else secret = Keypair.fromSecretKey(bs58.decode(raw)).secretKey;
    } catch { throw new PlanTokenError('The hosted devnet demo signer is invalid. Configure a valid demo keypair or PLAN_SIGNING_SECRET.', 503); }
    return createHmac('sha256', secret).update(`${domain}:demo-key-derivation`).digest();
  }
  if (env.VERCEL === '1') throw new PlanTokenError('Transaction preparation requires a server PLAN_SIGNING_SECRET on this deployment.', 503);
  return localKey;
}

const payloadSchema = z.object({
  version: z.literal(1), planId: z.string().min(1).max(100), owner: z.string().min(32).max(44),
  network: z.enum(['devnet', 'mainnet-beta']), requiresSetup: z.boolean(),
  transactionBase64: z.string().min(100).max(1_648), lastValidBlockHeight: z.number().int().positive(),
  issuedAt: z.number().int().nonnegative(), expiresAt: z.number().int().positive(),
  // The MAC authenticates this server-created review just like the transaction.
  reviewedInput: z.record(z.string(), z.unknown()).optional(),
}).strict();

export interface AuthorizedPlan {
  planId: string;
  owner: string;
  network: PreparedAction['network'];
  requiresSetup: boolean;
  transactionBase64: string;
  lastValidBlockHeight: number;
  expiresAt: number;
  reviewedInput?: PrepareActionInput;
}

export function createPlanToken(plan: PreparedAction, key = planSigningKey(), now = Date.now()): string {
  const setup = plan.requiresSetup;
  const piece = setup ? plan.transactions?.[0] : plan;
  if (!plan.simulation.ok || !piece || (setup && (!('role' in piece) || piece.role !== 'setup' || plan.simulation.phase !== 'setup')) || (!setup && plan.simulation.phase !== 'action')) {
    throw new PlanTokenError('The prepared transaction did not have a matching simulation.');
  }
  const expiresAt = Date.parse(plan.expiresAt);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || expiresAt > now + 120_000) throw new PlanTokenError('The transaction review has expired. Prepare a fresh review.');
  const payload = payloadSchema.parse({
    version: 1, planId: setup ? `${plan.id}:0` : plan.id, owner: plan.owner, network: plan.network,
    requiresSetup: setup, transactionBase64: piece.transactionBase64, lastValidBlockHeight: piece.lastValidBlockHeight,
    issuedAt: now, expiresAt, reviewedInput: setup ? undefined : plan.reviewedInput,
  });
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const message = `v1.${encoded}`;
  const token = `${message}.${createHmac('sha256', key).update(`${domain}\0${message}`).digest('base64url')}`;
  if (token.length > MAX_PLAN_TOKEN_LENGTH) throw new PlanTokenError('The transaction review exceeds the authorization size limit.');
  return token;
}

/** Expired reviews may be decoded during the recovery window so the relay can
 * look up an already signed transaction. They must never authorize a new relay. */
export function readPlanToken(token: string, planId: string, key = planSigningKey(), now = Date.now()): AuthorizedPlan {
  const invalid = () => new PlanTokenError('The transaction authorization is invalid. Refresh the review.');
  if (token.length > MAX_PLAN_TOKEN_LENGTH || !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) throw invalid();
  const [, encoded, signature] = token.split('.');
  const expected = createHmac('sha256', key).update(`${domain}\0v1.${encoded}`).digest();
  const received = Buffer.from(signature, 'base64url');
  if (received.length !== expected.length || received.toString('base64url') !== signature || !timingSafeEqual(received, expected)) throw invalid();
  let payload: z.infer<typeof payloadSchema>;
  try { payload = payloadSchema.parse(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))); }
  catch { throw invalid(); }
  if (payload.planId !== planId || payload.issuedAt > now + 5_000 || payload.expiresAt <= payload.issuedAt || payload.expiresAt > payload.issuedAt + 120_000) throw invalid();
  if (now > payload.expiresAt + RECOVERY_WINDOW_MS) throw new PlanTokenError('The transaction authorization has expired. Check the saved signature before preparing another action.');
  return { ...payload, reviewedInput: payload.reviewedInput as unknown as PrepareActionInput | undefined };
}

export function assertPlanCurrent(plan: AuthorizedPlan, now = Date.now()): void {
  if (now >= plan.expiresAt) throw new PlanTokenError('The transaction review has expired. Check the saved signature before preparing another action.');
}
