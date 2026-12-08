import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest, type Server } from 'node:http';
import express from 'express';
import { mountPhoenixLocalProxy } from '../server/phoenix-local-proxy';

const runtime = 'http://127.0.0.1:4320';

function mountWithDestination(destination: string) {
  const previous = process.env.PHOENIX_LOCAL_URL;
  process.env.PHOENIX_LOCAL_URL = destination;
  try {
    const app = express();
    app.use(express.json());
    mountPhoenixLocalProxy(app);
    return app;
  } finally {
    if (previous === undefined) delete process.env.PHOENIX_LOCAL_URL;
    else process.env.PHOENIX_LOCAL_URL = previous;
  }
}

async function startProxy(t: TestContext) {
  const app = mountWithDestination(runtime);
  const server: Server = await new Promise(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  assert(address && typeof address !== 'string');
  return address.port;
}

// The client uses node:http so replacing the runtime fetch cannot intercept it.
async function proxyRequest(port: number, route: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path: `/api/phoenix-local/${route}`,
      method: body === undefined ? 'GET' : 'POST', headers: { Connection: 'close', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(Buffer.from(chunk)));
      response.on('error', reject);
      response.on('end', () => {
        try { resolve({ status: response.statusCode!, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.setTimeout(10_000, () => request.destroy(new Error('Proxy test request timed out.')));
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

test('local proxy retries each GET once after a network failure and preserves the successful response', async t => {
  const port = await startProxy(t);
  let calls = 0;
  let route = '';
  let payload: unknown;
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(String(input), `${runtime}/${route}`);
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    assert.equal(new Headers(init?.headers).get('connection'), 'close');
    assert.equal(init?.body, undefined);
    calls++;
    if (calls === 1) throw new TypeError('fetch failed: ECONNREFUSED');
    return Response.json(payload);
  });
  for (route of ['status', 'workspace', 'receipts']) {
    calls = 0;
    payload = route === 'receipts' ? [{ id: 'original-receipt' }] : { route, revision: 7 };
    assert.deepEqual(await proxyRequest(port, route), { status: 200, body: payload });
    assert.equal(calls, 2, `${route} must perform only the initial request and one retry`);
  }
});

test('local proxy stops a persistent GET network failure after its one retry', async t => {
  const port = await startProxy(t);
  let calls = 0;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new TypeError('fetch failed: ECONNREFUSED'); });
  const result = await proxyRequest(port, 'workspace');
  assert.equal(result.status, 503);
  assert.match(String((result.body as { error: string }).error), /local test runtime is offline/);
  assert.equal(calls, 2, 'A read must not enter an unbounded retry loop');
});

test('local proxy never retries prepare, submit or reset after a network failure', async t => {
  const port = await startProxy(t);
  let calls = 0;
  let route = '';
  let payload: unknown;
  t.mock.method(console, 'warn', () => {});
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    assert.equal(String(input), `${runtime}/${route}`);
    assert.equal(init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(init?.body)), payload);
    calls++;
    throw new TypeError('fetch failed: ECONNREFUSED');
  });
  for (const [nextRoute, body] of [
    ['prepare', { action: 'close', positionId: 'exact-local-position' }],
    ['submit', { id: 'exact-prepared-id', messageHash: 'a'.repeat(64) }],
    ['reset', {}],
  ] as const) {
    route = nextRoute; payload = body; calls = 0;
    const result = await proxyRequest(port, route, payload);
    assert.equal(result.status, 503);
    assert.match(String((result.body as { error: string }).error), /local test runtime is offline/);
    assert.equal(calls, 1, `${route} must be forwarded exactly once even when its outcome is uncertain`);
  }
});

test('local proxy allows only plain loopback HTTP origins', () => {
  for (const destination of ['http://127.0.0.1:4320', 'http://localhost:4320', 'http://[::1]:4320']) {
    assert.doesNotThrow(() => mountWithDestination(destination));
  }
  for (const destination of [
    'https://127.0.0.1:4320', 'http://192.168.1.20:4320', 'http://api.mainnet-beta.solana.com',
    'http://localhost.example.com:4320', 'http://localhost@evil.example:4320',
    'http://user:password@127.0.0.1:4320', 'http://127.0.0.1:4320/submit',
    'http://127.0.0.1:4320/?network=mainnet', 'http://127.0.0.1:4320/#redirect',
  ]) {
    assert.throws(() => mountWithDestination(destination), /must be a loopback HTTP origin/, destination);
  }
});
