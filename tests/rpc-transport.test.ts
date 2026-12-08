import test from 'node:test';
import assert from 'node:assert/strict';
import { createRpcFetch } from '../server/rpc-transport';

const endpoint = 'http://127.0.0.1:8899';
const request = (method: string): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }) });

test('read-only RPC 429 respects Retry-After and cancels its body before exactly one retry', async () => {
  const events: string[] = [];
  const first = new Response(new ReadableStream({ cancel: () => { events.push('cancel-body'); } }), { status: 429, headers: { 'retry-after': '10' } });
  const final = Response.json({ result: { value: [] } });
  const signals: AbortSignal[] = [];
  let calls = 0;
  const fetch = createRpcFetch({
    fetch: async (_input, init) => { signals.push(init!.signal!); events.push('fetch'); return calls++ === 0 ? first : final; },
    wait: async (milliseconds, signal) => { assert.equal(milliseconds, 10_000); assert.equal(signal.aborted, false); events.push('wait-10000'); },
  });
  const returned = await fetch(endpoint, request('getProgramAccounts'));
  assert.equal(returned, final);
  assert.equal(calls, 2);
  assert.equal(signals[0], signals[1], 'Both requests share one overall abort/deadline signal');
  assert.deepEqual(events, ['fetch', 'cancel-body', 'wait-10000', 'fetch']);
});

test('a second 429 remains an RPC failure and never causes a third attempt', async () => {
  let calls = 0;
  const fetch = createRpcFetch({ fetch: async () => { calls++; return new Response('rate limited', { status: 429, headers: { 'retry-after': '0' } }); }, wait: async () => undefined });
  const result = await fetch(endpoint, request('getMultipleAccounts'));
  assert.equal(result.status, 429);
  assert.equal(await result.text(), 'rate limited');
  assert.equal(calls, 2);
});

test('HTTP-date Retry-After uses the advertised read retry time', async () => {
  const now = Date.parse('2026-12-07T12:00:00Z');
  let calls = 0, waited = -1;
  const fetch = createRpcFetch({ now: () => now,
    fetch: async () => calls++ === 0 ? new Response('throttled', { status: 429, headers: { 'retry-after': new Date(now + 10_000).toUTCString() } }) : Response.json({ result: 1 }),
    wait: async milliseconds => { waited = milliseconds; },
  });
  assert.equal((await fetch(endpoint, request('getSlot'))).status, 200);
  assert.equal(waited, 10_000);
  assert.equal(calls, 2);
});

test('submission, simulation, airdrop, batch and unrecognized requests are never automatically retried', async () => {
  const inputs: RequestInit[] = [
    ...['sendTransaction', 'simulateTransaction', 'requestAirdrop', 'getUnknownMethod'].map(request),
    { method: 'POST', body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [] }]) },
    { method: 'POST', body: '{invalid-json' },
    { method: 'GET' },
  ];
  for (const input of inputs) {
    let calls = 0;
    const fetch = createRpcFetch({ fetch: async () => { calls++; return new Response('rate limited', { status: 429, headers: { 'retry-after': '10' } }); },
      wait: async () => { assert.fail('Non-read request must not wait or retry'); },
    });
    const result = await fetch(endpoint, input);
    assert.equal(result.status, 429);
    assert.equal(await result.text(), 'rate limited');
    assert.equal(calls, 1);
  }
});

test('missing, malformed and excessive Retry-After preserve the original 429 without waiting', async () => {
  for (const retryAfter of [null, '', '-1', '1.5', '16', '600', 'not-a-date', 'Mon, 07 Dec 2026 12:01:00 GMT']) {
    let calls = 0;
    const response = new Response('original error', { status: 429, headers: retryAfter === null ? {} : { 'retry-after': retryAfter } });
    const fetch = createRpcFetch({ now: () => Date.parse('2026-12-07T12:00:00Z'), fetch: async () => { calls++; return response; },
      wait: async () => { assert.fail('Out-of-budget or invalid Retry-After must not wait'); },
    });
    assert.equal(await fetch(endpoint, request('getAccountInfo')), response);
    assert.equal(await response.text(), 'original error');
    assert.equal(calls, 1);
  }
});

test('parent abort during Retry-After stops the retry even when an injected wait resolves', async () => {
  const controller = new AbortController();
  const reason = new Error('caller stopped');
  let calls = 0;
  const fetch = createRpcFetch({ fetch: async () => { calls++; return new Response('throttled', { status: 429, headers: { 'retry-after': '10' } }); },
    wait: async (_milliseconds, signal) => { controller.abort(reason); assert.equal(signal.aborted, true); },
  });
  await assert.rejects(fetch(endpoint, { ...request('getSignatureStatuses'), signal: controller.signal }), error => error === reason);
  assert.equal(calls, 1);
});

test('an already-aborted parent prevents even the initial RPC read', async () => {
  const controller = new AbortController(); controller.abort(new Error('already stopped'));
  let calls = 0;
  const fetch = createRpcFetch({ fetch: async () => { calls++; return Response.json({ result: 1 }); } });
  await assert.rejects(fetch(endpoint, { ...request('getGenesisHash'), signal: controller.signal }), /already stopped/);
  assert.equal(calls, 0);
});

test('the shared overall deadline aborts the actual retry delay without another RPC call', async () => {
  let calls = 0;
  const fetch = createRpcFetch({ timeoutMs: 10, fetch: async () => { calls++; return new Response('throttled', { status: 429, headers: { 'retry-after': '10' } }); } });
  await assert.rejects(fetch(endpoint, request('getBlockHeight')), error => error instanceof Error && error.name === 'AbortError');
  assert.equal(calls, 1);
});

test('a non-429 RPC error and an initial transport exception are not retried or replaced with data', async () => {
  let calls = 0;
  const failure = new Response('RPC unavailable', { status: 503 });
  const fetch = createRpcFetch({ fetch: async () => { calls++; return failure; }, wait: async () => { assert.fail('No delay expected'); } });
  assert.equal(await fetch(endpoint, request('getLatestBlockhash')), failure);
  assert.equal(calls, 1);
  const transportError = new Error('connection reset');
  const throws = createRpcFetch({ fetch: async () => { throw transportError; } });
  await assert.rejects(throws(endpoint, request('getLatestBlockhash')), error => error === transportError);
});
