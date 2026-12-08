import test from 'node:test';
import assert from 'node:assert/strict';
import { DEVNET_KEEPER_URL, STORE_ID, getProtocolStatus, readDevnetPrices } from '../server/protocol';

const mint = 'btc5UQ1DtJdCZg12ZCdznjrHB7xc957NQsfjZp4xZx1';
const otherMint = 'UsdsBvJe6sPKBzZhEo9bDDVg6d3695gJonz9eVSAUpP';
const decimals = new Map([[mint, 8]]);
function token() {
  return { pubkey: mint, isSnapshot: false, meta: { name: 'BTC', decimals: 8, isEnabled: true },
    price: { ts: Math.floor(Date.now() / 1000), min: '46887850000000001', max: '46890310000000003', isOpen: true } };
}
async function withFeed(tokens: unknown[], run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(url, DEVNET_KEEPER_URL);
    const body = JSON.parse(String(init?.body));
    assert.equal(body.variables.store, STORE_ID);
    assert.deepEqual(body.variables.pubkeys, [mint]);
    assert.match(body.query, /price \{ ts min max isOpen \}/);
    return new Response(JSON.stringify({ data: { tokens } }), { status: 200 });
  }) as typeof fetch;
  try { await run(); } finally { globalThis.fetch = original; }
}

test('devnet references use the devnet keeper and exact on-chain mint decimals with full integer precision', async () => {
  await withFeed([token()], async () => {
    const price = (await readDevnetPrices(decimals)).get(mint)!;
    assert.equal(price.min, 46887850000000001n);
    assert.equal(price.max, 46890310000000003n);
    assert.equal(price.symbol, 'BTC');
    assert.equal(price.isOpen, true);
    assert.equal(Number(price.min) / 10 ** (20 - decimals.get(mint)!), 46887.85);
  });
  assert.equal(getProtocolStatus('devnet').capabilities.close, true);
});

test('stale, future, snapshot, disabled, mismatched-mint and mismatched-decimal devnet prices cannot become references', async () => {
  const changes = [
    (value: ReturnType<typeof token>) => { value.price.ts -= 61; },
    (value: ReturnType<typeof token>) => { value.price.ts += 60; },
    (value: ReturnType<typeof token>) => { value.isSnapshot = true; },
    (value: ReturnType<typeof token>) => { value.meta.isEnabled = false; },
    (value: ReturnType<typeof token>) => { value.pubkey = otherMint; },
    (value: ReturnType<typeof token>) => { value.meta.decimals = 9; },
  ];
  for (const change of changes) {
    const value = token(); change(value);
    await withFeed([value], async () => { assert.equal((await readDevnetPrices(decimals)).size, 0); });
  }
});

test('devnet reference validation rejects imprecise JSON numbers, zero, inverted and overflowing oracle ranges', async () => {
  for (const range of [
    { min: 46887850000000000, max: '46890310000000003' },
    { min: '0', max: '1' }, { min: '2', max: '1' },
    { min: '1', max: (1n << 128n).toString() }, { min: '1.5', max: '2' },
  ]) {
    const value = { ...token(), price: { ...token().price, ...range } };
    await withFeed([value], async () => { assert.equal((await readDevnetPrices(decimals)).size, 0); });
  }
});

test('closed-market prices retain their open flag for the close gate; duplicate tokens fail closed', async () => {
  const value = token(); value.price.isOpen = false;
  await withFeed([value], async () => { assert.equal((await readDevnetPrices(decimals)).get(mint)!.isOpen, false); });
  await withFeed([token(), token()], async () => { await assert.rejects(readDevnetPrices(decimals), /conflicting token prices/); });
});

test('devnet keeper errors never fall back to a mainnet price source', async () => {
  const original = globalThis.fetch;
  let requests = 0;
  try {
    globalThis.fetch = (async url => {
      requests++; assert.equal(url, DEVNET_KEEPER_URL);
      return new Response(JSON.stringify({ errors: [{ message: 'price service unavailable' }] }), { status: 200 });
    }) as typeof fetch;
    await assert.rejects(readDevnetPrices(decimals), /invalid data/);
    assert.equal(requests, 1);
    assert.equal((await readDevnetPrices(new Map())).size, 0);
    assert.equal(requests, 1);
  } finally { globalThis.fetch = original; }
});
