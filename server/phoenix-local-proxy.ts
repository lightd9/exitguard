import type { Express } from 'express';
import { z } from 'zod';

const prepare = z.object({
  action: z.enum(['close', 'cancel', 'reduce', 'protection']),
  positionId: z.string().min(1).max(200).optional(),
  orderIds: z.array(z.string().min(1).max(200)).min(1).max(20).optional(),
  venue: z.enum(['phoenix', 'solflare']).optional(),
  slippageBps: z.number().int().min(10).max(500).optional(),
  expectedBaseLots: z.string().regex(/^-?[1-9]\d*$/).max(24).optional(),
  reduction: z.object({ percentageBps: z.number().int().min(1).max(9999).optional(), baseLots: z.string().regex(/^[1-9]\d*$/).max(24).optional() }).strict().optional(),
  protection: z.object({ changes: z.array(z.object({
    kind: z.enum(['stop-loss', 'take-profit']), orderId: z.string().min(1).max(200).optional(),
    triggerPrice: z.string().regex(/^\d+(?:\.\d+)?$/).max(60), executionPrice: z.string().regex(/^\d+(?:\.\d+)?$/).max(60).optional(),
    sizing: z.enum(['full-position', 'fixed']), baseLots: z.string().regex(/^[1-9]\d*$/).max(24).optional(),
    executionStyle: z.enum(['ioc', 'limit']).optional(),
  }).strict()).max(6), cancelOrderIds: z.array(z.string().min(1).max(200)).max(12).optional() }).strict().optional(),
}).strict();
const submit = z.object({ id: z.string().min(1).max(200), messageHash: z.string().regex(/^[a-f0-9]{64}$/i) }).strict();

/** Separate fixture runtime; this never forwards to a public Solana RPC. */
export function mountPhoenixLocalProxy(app: Express) {
  const destination = new URL(process.env.PHOENIX_LOCAL_URL ?? 'http://127.0.0.1:4320');
  if (destination.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(destination.hostname)
    || destination.username || destination.password || destination.pathname !== '/' || destination.search || destination.hash) {
    throw new Error('PHOENIX_LOCAL_URL must be a loopback HTTP origin.');
  }
  for (const route of ['status', 'workspace', 'receipts', 'prepare', 'submit', 'reset'] as const) {
    const method = ['prepare', 'submit', 'reset'].includes(route) ? 'post' : 'get';
    app[method](`/api/phoenix-local/${route}`, async (req, res, next) => {
      try {
        const body = route === 'prepare' ? prepare.parse(req.body)
          : route === 'submit' ? submit.parse(req.body)
            : route === 'reset' ? z.object({}).strict().parse(req.body ?? {}) : undefined;
        const fetchRuntime = () => fetch(new URL(`/${route}`, destination), {
          method: method.toUpperCase(), redirect: 'error', signal: AbortSignal.timeout(90_000),
          // Keep VM-forwarded requests independent of stale guest sockets.
          headers: { Accept: 'application/json', Connection: 'close', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        let response: Response;
        try {
          try { response = await fetchRuntime(); }
          catch (error) {
            // Only safe reads retry a transient VM-forwarder connection error.
            // Prepare, submit, and reset are each sent exactly once.
            if (method !== 'get') throw error;
            await new Promise(resolve => setTimeout(resolve, 200));
            response = await fetchRuntime();
          }
        } catch (error) {
          console.warn('Phoenix local runtime request failed', route, error instanceof Error ? error.message : 'Connection failed', error instanceof Error && 'cause' in error ? String(error.cause) : '');
          res.status(503).json({ error: 'The Phoenix local test runtime is offline. Start it to use local test funds.' });
          return;
        }
        const result: unknown = await response.json();
        res.status(response.status).json(result);
      } catch (error) { next(error); }
    });
  }
}
