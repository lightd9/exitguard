import { setTimeout as wait } from 'node:timers/promises';

// Retry only explicit, single JSON-RPC reads. Simulations and submissions must
// retain their original outcome and are never retried by this transport.
const READ_METHODS = new Set([
  'getAccountInfo', 'getMultipleAccounts', 'getProgramAccounts', 'getBalance',
  'getSignatureStatuses', 'getSignaturesForAddress', 'getTransaction',
  'getSlot', 'getBlockHeight', 'getLatestBlockhash', 'getGenesisHash',
  'isBlockhashValid', 'getMinimumBalanceForRentExemption', 'getFeeForMessage',
  'getTokenAccountBalance', 'getTokenAccountsByOwner', 'getTokenSupply', 'getEpochInfo',
]);

interface RpcFetchOptions {
  fetch?: typeof fetch;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
}

function isSingleRead(init?: RequestInit): boolean {
  if (init?.method?.toUpperCase() !== 'POST' || typeof init.body !== 'string') return false;
  try {
    const body = JSON.parse(init.body);
    return body !== null && !Array.isArray(body) && body.jsonrpc === '2.0' && READ_METHODS.has(body.method);
  } catch { return false; }
}

function retryDelay(value: string | null, now: number): number | null {
  if (value === null || !value.trim()) return null;
  const text = value.trim();
  let milliseconds: number;
  if (/^\d+$/.test(text)) milliseconds = Number(text) * 1000;
  else {
    // HTTP-date includes a weekday. Requiring it prevents numeric strings that
    // Date.parse interprets as calendar dates from becoming immediate retries.
    if (!/(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/i.test(text)) return null;
    const date = Date.parse(text);
    if (!Number.isFinite(date)) return null;
    milliseconds = Math.max(0, date - now);
  }
  return Number.isFinite(milliseconds) && milliseconds >= 0 && milliseconds <= 15_000 ? milliseconds : null;
}

/** One Retry-After retry for throttled reads, bounded by a single deadline that
 * covers the first fetch, response cancellation, delay and second fetch. */
export function createRpcFetch(options: RpcFetchOptions = {}): typeof fetch {
  const fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
  const pause = options.wait ?? (async (milliseconds, signal) => { await wait(milliseconds, undefined, { signal }); });
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? 35_000;
  return async (input, init) => {
    const inherited = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = inherited ? AbortSignal.any([inherited, deadline]) : deadline;
    signal.throwIfAborted();
    const response = await fetchImpl(input, { ...init, signal });
    signal.throwIfAborted();
    if (response.status !== 429 || !isSingleRead(init)) return response;
    const milliseconds = retryDelay(response.headers.get('retry-after'), now());
    // Preserve the actual 429 if no short Retry-After was supplied; the RPC
    // client will surface the error instead of treating it as empty state.
    if (milliseconds === null) return response;
    await response.body?.cancel();
    signal.throwIfAborted();
    await pause(milliseconds, signal);
    signal.throwIfAborted();
    return fetchImpl(input, { ...init, signal });
  };
}

export const rpcFetch = createRpcFetch();
