import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey } from '@solana/web3.js';
import { associateOrders, decodePosition, decodeOrder, POSITION_DISCRIMINATOR, ORDER_DISCRIMINATOR, STORE_ID, PROGRAM_ID, getConnection, readPortfolio, decodeMarketMinimum, MARKET_MIN_POSITION_SIZE_OFFSET, gmDecreaseParams } from '../server/protocol';
import type { Position, Order } from '../src/types';

const owner = Keypair.generate().publicKey.toBase58();
const positionId = Keypair.generate().publicKey.toBase58();
const marketToken = Keypair.generate().publicKey.toBase58();
const collateralToken = Keypair.generate().publicKey.toBase58();
const otherOwner = Keypair.generate().publicKey.toBase58();
const exactSize = (1n << 90n) + 12345n;
function key(bytes: Buffer, offset: number, value: string) { new PublicKey(value).toBuffer().copy(bytes, offset); }
function uint128(bytes: Buffer, offset: number, value: bigint) {
  bytes.writeBigUInt64LE(value & ((1n << 64n) - 1n), offset); bytes.writeBigUInt64LE(value >> 64n, offset + 8);
}
function positionBytes() {
  const bytes = Buffer.alloc(680); POSITION_DISCRIMINATOR.copy(bytes);
  key(bytes, 10, STORE_ID); key(bytes, 56, owner); key(bytes, 88, marketToken); key(bytes, 120, collateralToken);
  bytes[42] = 1; bytes.writeBigInt64LE(1700000000n, 48); bytes.writeBigUInt64LE(123n, 168);
  uint128(bytes, 216, exactSize); uint128(bytes, 184, 555n); uint128(bytes, 200, 999n);
  return bytes;
}
function orderBytes() {
  const bytes = Buffer.alloc(2472); ORDER_DISCRIMINATOR.copy(bytes);
  key(bytes, 24, STORE_ID); key(bytes, 88, owner); key(bytes, 528, marketToken); key(bytes, 2112, collateralToken); key(bytes, 2144, positionId);
  bytes[2104] = 8; bytes[2105] = 0; uint128(bytes, 2184, exactSize); uint128(bytes, 2216, 777n); uint128(bytes, 2232, 888n);
  return bytes;
}

test('position decoder preserves exact integers, identity, side, and retained zero exposure', () => {
  const bytes = positionBytes(); const decoded = decodePosition(bytes, positionId, owner);
  assert.equal(decoded.sizeUsd, exactSize); assert.equal(decoded.owner, owner); assert.equal(decoded.marketToken, marketToken);
  assert.equal(decoded.collateralToken, collateralToken); assert.equal(decoded.side, 'long'); assert.equal(decoded.updatedSlot, 123n);
  uint128(bytes, 216, 0n); assert.equal(decodePosition(bytes, positionId, owner).sizeUsd, 0n);
});

test('position decoder rejects truncated, wrong discriminator/version, foreign owner/store, and uninitialized layouts', () => {
  assert.throws(() => decodePosition(positionBytes().subarray(0, 679), positionId), /unsupported account layout/);
  for (const [offset, value] of [[0, 0], [8, 1], [42, 0]]) {
    const bytes = positionBytes(); bytes[offset] = value; assert.throws(() => decodePosition(bytes, positionId));
  }
  assert.throws(() => decodePosition(positionBytes(), positionId, otherOwner), /does not belong/);
  assert.throws(() => decodePosition(positionBytes(), positionId, owner, otherOwner), /does not belong/);
});

test('order decoder preserves exact position link and quantities and rejects malformed enums', () => {
  const decoded = decodeOrder(orderBytes(), 'order-id', owner);
  assert.equal(decoded.positionId, positionId); assert.equal(decoded.sizeUsd, exactSize); assert.equal(decoded.triggerPrice, 777n);
  assert.equal(decoded.kindRaw, 8); assert.equal(decoded.side, 'long'); assert.equal(decoded.acceptablePrice, 888n);
  assert.throws(() => decodeOrder(orderBytes().subarray(0, 2471), 'order-id'), /unsupported account layout/);
  for (const [offset, value] of [[0, 0], [8, 1], [9, 3], [12, 2], [2104, 9], [2105, 2]]) {
    const bytes = orderBytes(); bytes[offset] = value; assert.throws(() => decodeOrder(bytes, 'order-id'));
  }
  assert.throws(() => decodeOrder(orderBytes(), 'order-id', otherOwner), /does not belong/);
  assert.throws(() => decodeOrder(orderBytes(), 'order-id', owner, otherOwner), /does not belong/);
});

test('association distinguishes exact position accounts and only flags unmatched TP/SL for cleanup', () => {
  const p = { id: positionId, market: 'SOL/USD', marketToken, collateralToken, collateralSymbol: 'USDC', side: 'long', sizeUsd: 100,
    collateralUsd: null, entryPrice: null, markPrice: null, liquidationPrice: null, pnlUsd: null, updatedAt: '', linkedOrderIds: [] } satisfies Position;
  const base = { market: 'SOL/USD', marketToken, collateralToken, side: 'long', triggerPrice: null, sizeUsd: 100, status: 'active', orphaned: false, createdAt: null } as const;
  const orders: Order[] = [
    { ...base, id: 'linked-stop', positionId, kind: 'stop-loss' },
    { ...base, id: 'other-collateral', positionId: 'different-position', kind: 'take-profit' },
    { ...base, id: 'entry-limit', positionId: 'different-position', kind: 'limit' },
  ];
  const result = associateOrders([p], orders);
  assert.deepEqual(result.positions[0].linkedOrderIds, ['linked-stop']);
  assert.deepEqual(result.orders.map(o => o.orphaned), [false, true, false]);
  assert.equal(associateOrders([{ ...p, sizeUsd: 0 }], orders).orders[0].orphaned, true);
});

test('portfolio reader rejects accounts owned by a foreign program and RPC failures instead of returning empty state', async () => {
  const connection = getConnection(); const original = connection.getProgramAccounts;
  try {
    connection.getProgramAccounts = (async () => ({ context: { slot: 5 }, value: [{ pubkey: new PublicKey(positionId),
      account: { data: positionBytes(), owner: new PublicKey('11111111111111111111111111111111'), lamports: 1, executable: false, rentEpoch: 0 } }] })) as unknown as typeof original;
    await assert.rejects(readPortfolio(owner), /not owned by the GMTrade program/);
    connection.getProgramAccounts = (async () => { throw new Error('RPC unavailable'); }) as typeof original;
    await assert.rejects(readPortfolio(owner), /could not complete the portfolio scan/);
  } finally { connection.getProgramAccounts = original; }
});

test('empty scans return on-chain context without inventing positions', async () => {
  const connection = getConnection(); const original = connection.getProgramAccounts;
  try {
    connection.getProgramAccounts = (async (program: PublicKey, config: { minContextSlot?: number }) => {
      assert.equal(program.toBase58(), PROGRAM_ID); assert.equal(config.minContextSlot, 123);
      return { context: { slot: 124 }, value: [] };
    }) as unknown as typeof original;
    const result = await readPortfolio(owner, 'mainnet-beta', 123);
    assert.equal(result.slot, 124); assert.equal(result.source, 'onchain'); assert.deepEqual(result.positions, []); assert.deepEqual(result.orders, []);
  } finally { connection.getProgramAccounts = original; }
});


test('market minimum size reads the SDK 0.11.0 pinned zero-copy config field as exact USD20', () => {
  const data = Buffer.alloc(MARKET_MIN_POSITION_SIZE_OFFSET + 16);
  uint128(data, MARKET_MIN_POSITION_SIZE_OFFSET, (30n * 10n ** 20n) + 321n);
  assert.equal(decodeMarketMinimum(data), 30n * 10n ** 20n + 321n);
  assert.throws(() => decodeMarketMinimum(data.subarray(0, MARKET_MIN_POSITION_SIZE_OFFSET + 15)), /too short/);
});

test('native decrease direction stays the original position side and uses only the reviewed fixed size', () => {
  const long = gmDecreaseParams({ side: 'long', marketToken }, 25n, 99n, 'nonce');
  const short = gmDecreaseParams({ side: 'short', marketToken }, 25n, 101n, 'nonce');
  assert.equal(long.is_long, true); assert.equal(short.is_long, false);
  assert.equal(long.size, 25n); assert.equal(short.size, 25n);
  assert.equal(long.decrease_position_swap_type, 'NoSwap'); assert.equal(short.decrease_position_swap_type, 'NoSwap');
});
