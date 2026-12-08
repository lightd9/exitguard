import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  Connection, PublicKey, TransactionMessage, VersionedTransaction, ComputeBudgetProgram,
  type AccountInfo, type TransactionInstruction,
} from '@solana/web3.js';
import type { Network, Order, Portfolio, Position, PreparedAction, PrepareActionInput, ProtocolStatus, SignatureStatus } from '../src/types.js';
import { rpcFetch } from './rpc-transport.js';

/** Account layouts are pinned to the published GMX Solana IDL and SDK 0.11.0.
 * Source: https://github.com/gmsol-labs/gmx-solana/tree/main/crates/programs/idls
 * u128 values below retain full integer precision for every instruction.
 */
export const PROGRAM_ID = 'Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo';
export const STORE_ID = 'CTDLvGGXnoxvqLyTpGzdGLg9pD6JexKxKXSV8tqqo8bN';
export const POSITION_DISCRIMINATOR = Buffer.from([170, 188, 143, 228, 122, 64, 247, 208]);
export const ORDER_DISCRIMINATOR = Buffer.from([134, 173, 223, 185, 77, 86, 28, 51]);
const ZERO = '11111111111111111111111111111111';
const USD_UNIT = 10n ** 20n;
const STABLECOINS = new Map([
  ['EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'USDC'],
  ['Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', 'USDT'],
]);
const SYMBOLS = new Map([
  ...STABLECOINS.entries(),
  ['So11111111111111111111111111111111111111112', 'SOL'],
  ['cbbtcf3aaGzNyrCTTCnPrgvSJsL9mFdrYL2BHk1ZZm', 'BTC'],
]);

export class ProtocolError extends Error {
  constructor(public code: string, message: string, public status = 400) {
    super(message);
    this.name = 'ProtocolError';
  }
}

type Sdk = typeof import('@gmsol-labs/gmsol-sdk');
let sdkPromise: Promise<Sdk> | undefined;

/** The official npm package targets bundlers. Load its original WASM bindings in
 * Node without editing or vendoring the package and without a browser shim. */
export function loadSdk(): Promise<Sdk> {
  sdkPromise ??= (async () => {
    const require = createRequire(import.meta.url);
    const dir = dirname(require.resolve('@gmsol-labs/gmsol-sdk'));
    const url = pathToFileURL(join(dir, 'index_bg.js')).href;
    const bindings = await import(url);
    const bytes = await readFile(join(dir, 'index_bg.wasm'));
    const wasm = await WebAssembly.instantiate(bytes, { './index_bg.js': bindings });
    bindings.__wbg_set_wasm(wasm.instance.exports);
    (wasm.instance.exports.__wbindgen_start as () => void)();
    return bindings as Sdk;
  })();
  return sdkPromise;
}

const connections = new Map<Network, Connection>();
export function getConnection(network: Network = 'mainnet-beta'): Connection {
  assertNetwork(network);
  let connection = connections.get(network);
  if (!connection) {
    const url = network === 'mainnet-beta'
      ? process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com'
      : process.env.SOLANA_DEVNET_RPC_URL || 'https://api.devnet.solana.com';
    connection = new Connection(url, {
      commitment: 'confirmed', disableRetryOnRateLimit: true,
      fetch: rpcFetch,
    });
    connections.set(network, connection);
  }
  return connection;
}

function assertNetwork(network: string): asserts network is Network {
  if (network !== 'mainnet-beta' && network !== 'devnet') throw new ProtocolError('INVALID_NETWORK', 'Select a supported Solana network.');
}

function address(value: string, name = 'Wallet'): PublicKey {
  try { return new PublicKey(value); }
  catch { throw new ProtocolError('INVALID_ADDRESS', `${name} must be a valid Solana address.`); }
}

function pubkey(data: Buffer, offset: number): string { return new PublicKey(data.subarray(offset, offset + 32)).toBase58(); }
function optionalKey(data: Buffer, offset: number): string | undefined { const key = pubkey(data, offset); return key === ZERO ? undefined : key; }
function u128(data: Buffer, offset: number): bigint { return data.readBigUInt64LE(offset) + (data.readBigUInt64LE(offset + 8) << 64n); }
function dollars(value: bigint): number { return Number(value) / Number(USD_UNIT); }
function time(seconds: bigint): string | null {
  const millis = Number(seconds) * 1000;
  return millis > 0 && millis < 8.64e15 ? new Date(millis).toISOString() : null;
}

export interface RawPosition {
  id: string; store: string; owner: string; marketToken: string; collateralToken: string;
  side: 'long' | 'short'; sizeUsd: bigint; sizeInTokens: bigint; collateralAmount: bigint;
  createdAt: string | null; updatedSlot: bigint;
}

export function decodePosition(data: Buffer, id: string, expectedOwner?: string, expectedStore = STORE_ID): RawPosition {
  if (data.length !== 680 || !data.subarray(0, 8).equals(POSITION_DISCRIMINATOR) || data[8] !== 0) {
    throw new ProtocolError('UNSUPPORTED_POSITION_LAYOUT', 'The position has an unsupported account layout. No transaction was prepared.');
  }
  const store = pubkey(data, 10), owner = pubkey(data, 56);
  if (store !== expectedStore || (expectedOwner && owner !== expectedOwner)) throw new ProtocolError('ACCOUNT_OWNER_MISMATCH', 'This position does not belong to the selected wallet and GMTrade store.');
  if (data[42] !== 1 && data[42] !== 2) throw new ProtocolError('UNINITIALIZED_POSITION', 'The position is not initialized.');
  return {
    id, store, owner, marketToken: pubkey(data, 88), collateralToken: pubkey(data, 120),
    side: data[42] === 1 ? 'long' : 'short', sizeUsd: u128(data, 216),
    sizeInTokens: u128(data, 184), collateralAmount: u128(data, 200),
    createdAt: time(data.readBigInt64LE(48)), updatedSlot: data.readBigUInt64LE(168),
  };
}

export interface RawOrder {
  id: string; store: string; owner: string; marketAddress: string; marketToken: string;
  collateralToken: string; positionId: string; side: 'long' | 'short'; kindRaw: number;
  state: number; sizeUsd: bigint; triggerPrice: bigint; updatedAt: string | null;
  receiver: string; rentReceiver: string; unwrapNative: boolean;
  initialCollateralToken?: string; finalOutputToken?: string; longToken?: string; shortToken?: string;
  finalOutputEscrow?: string; builder?: string; builderFeeAmount: bigint; builderFeeFactor: bigint; acceptablePrice: bigint;
  callback?: { version: number; program: string; shared_data: string; partitioned_data: string };
}

export function decodeOrder(data: Buffer, id: string, expectedOwner?: string, expectedStore = STORE_ID): RawOrder {
  if (data.length !== 2472 || !data.subarray(0, 8).equals(ORDER_DISCRIMINATOR) || data[8] !== 0) {
    throw new ProtocolError('UNSUPPORTED_ORDER_LAYOUT', 'The order has an unsupported account layout. No transaction was prepared.');
  }
  const store = pubkey(data, 24), owner = pubkey(data, 88);
  if (store !== expectedStore || (expectedOwner && owner !== expectedOwner)) throw new ProtocolError('ACCOUNT_OWNER_MISMATCH', 'This order does not belong to the selected wallet and GMTrade store.');
  if (data[2105] > 1 || data[2104] > 8 || data[9] > 2) throw new ProtocolError('UNSUPPORTED_ORDER_KIND', 'The order has an unsupported kind or state.');
  if (data[12] > 1) throw new ProtocolError('UNSUPPORTED_CALLBACK', 'The order uses an unsupported callback.');
  return {
    id, store, owner, marketAddress: pubkey(data, 56), marketToken: pubkey(data, 528),
    collateralToken: pubkey(data, 2112), positionId: pubkey(data, 2144), side: data[2105] === 0 ? 'long' : 'short',
    kindRaw: data[2104], state: data[9], sizeUsd: u128(data, 2184), triggerPrice: u128(data, 2216), acceptablePrice: u128(data, 2232),
    updatedAt: time(data.readBigInt64LE(160)), receiver: pubkey(data, 240), rentReceiver: pubkey(data, 208),
    unwrapNative: (data[11] & 1) !== 0, initialCollateralToken: optionalKey(data, 560),
    finalOutputToken: optionalKey(data, 624), finalOutputEscrow: optionalKey(data, 656),
    longToken: optionalKey(data, 688), shortToken: optionalKey(data, 752),
    builderFeeAmount: data.readBigUInt64LE(2336), builder: optionalKey(data, 2344), builderFeeFactor: u128(data, 2376),
    callback: data[12] === 1 ? { version: data[13], program: pubkey(data, 272), shared_data: pubkey(data, 304), partitioned_data: pubkey(data, 336) } : undefined,
  };
}

/** Exact position account links also separate pools, collateral mints and sides. */
export function associateOrders(positions: Position[], orders: Order[]): { positions: Position[]; orders: Order[] } {
  const active = new Set(positions.filter(p => p.sizeUsd > 0).map(p => p.id));
  const linked = orders.map(order => ({ ...order, orphaned: (order.kind === 'stop-loss' || order.kind === 'take-profit') && !!order.positionId && !active.has(order.positionId) }));
  return {
    positions: positions.map(position => ({ ...position, linkedOrderIds: linked.filter(order => order.positionId === position.id && (order.kind === 'stop-loss' || order.kind === 'take-profit')).map(order => order.id) })),
    orders: linked,
  };
}

interface Pair { pool_id: string; ticker_id: string; base_currency: string; last_price: number; product_type: string }
// The keeper endpoint is published by https://devnet.gmtrade.xyz. It is a
// separate deployment from the mainnet pair feed; prices are bound to exact
// on-chain mint addresses and decimals before use.
export const DEVNET_KEEPER_URL = 'https://marin-d36ebb63.gmxsolana.io/graphql';
export interface DevnetTokenPrice { min: bigint; max: bigint; timestamp: number; isOpen: boolean; symbol: string }
const MAX_U128 = (1n << 128n) - 1n;

export async function readDevnetPrices(mintDecimals: Map<string, number>): Promise<Map<string, DevnetTokenPrice>> {
  const prices = new Map<string, DevnetTokenPrice>();
  const keys = [...mintDecimals.keys()];
  for (let start = 0; start < keys.length; start += 100) {
    const pubkeys = keys.slice(start, start + 100);
    const response = await fetch(DEVNET_KEEPER_URL, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'query ExitGuardDevnetPrices($store: StringPubkey!, $pubkeys: [StringPubkey!]!) { tokens(store: $store, pubkeys: $pubkeys) { pubkey isSnapshot price { ts min max isOpen } meta { name decimals isEnabled } } }', variables: { store: STORE_ID, pubkeys } }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new ProtocolError('QUOTE_UNAVAILABLE', 'The official devnet price service is unavailable; no close was prepared.', 503);
    const result = await response.json();
    if (result.errors?.length || !Array.isArray(result.data?.tokens)) throw new ProtocolError('QUOTE_UNAVAILABLE', 'The official devnet price service returned invalid data; no close was prepared.', 503);
    const now = Math.floor(Date.now() / 1000), seen = new Set<string>();
    for (const token of result.data.tokens) {
      if (!token || typeof token.pubkey !== 'string' || !pubkeys.includes(token.pubkey)) continue;
      if (seen.has(token.pubkey)) throw new ProtocolError('QUOTE_UNAVAILABLE', 'The devnet service returned conflicting token prices; no close was prepared.', 503);
      seen.add(token.pubkey);
      const price = token.price, meta = token.meta;
      if (token.isSnapshot !== false || !meta || meta.isEnabled !== true || meta.decimals !== mintDecimals.get(token.pubkey)
        || !price || !Number.isSafeInteger(price.ts) || price.ts < now - 60 || price.ts > now + 5 || typeof price.isOpen !== 'boolean'
        || typeof price.min !== 'string' || typeof price.max !== 'string' || !/^[0-9]{1,39}$/.test(price.min) || !/^[0-9]{1,39}$/.test(price.max)) continue;
      const min = BigInt(price.min), max = BigInt(price.max);
      if (min <= 0n || max < min || max > MAX_U128) continue;
      const symbol = typeof meta.name === 'string' && /^[A-Za-z0-9.$_ -]{1,20}$/.test(meta.name) ? meta.name : token.pubkey.slice(0, 4);
      prices.set(token.pubkey, { min, max, timestamp: price.ts, isOpen: price.isOpen, symbol });
    }
  }
  return prices;
}

async function readPairs(): Promise<Pair[]> {
  const response = await fetch('https://solana.gmxapi.io/v1/pairs', { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error('Price feed unavailable.');
  const data = await response.json();
  if (!Array.isArray(data)) throw new Error('Price feed returned invalid data.');
  return data.filter((p): p is Pair => p && typeof p.pool_id === 'string' && typeof p.ticker_id === 'string' && typeof p.last_price === 'number' && Number.isFinite(p.last_price) && p.last_price > 0);
}

function marketAddress(marketToken: string): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('market'), address(STORE_ID).toBuffer(), address(marketToken).toBuffer()], address(PROGRAM_ID))[0];
}

function validateAccount(info: AccountInfo<Buffer> | null, label: string): AccountInfo<Buffer> {
  if (!info) throw new ProtocolError('ACCOUNT_NOT_FOUND', `${label} no longer exists. Refresh the portfolio.`);
  if (!info.owner.equals(address(PROGRAM_ID))) throw new ProtocolError('PROGRAM_OWNER_MISMATCH', `${label} is not owned by the GMTrade program.`);
  return info;
}

interface MarketInfo { minPositionSizeUsd: bigint; marketToken: string; indexToken: string; longToken: string; shortToken: string; name: string; indexDecimals: number; mintDecimals: Map<string, number>; pair?: Pair; tokenPrices?: Map<string, DevnetTokenPrice> }
async function readMarkets(connection: Connection, marketTokens: string[], pairs: Pair[], minContextSlot?: number): Promise<Map<string, MarketInfo>> {
  const tokens = [...new Set(marketTokens)];
  if (!tokens.length) return new Map();
  if (tokens.length > 100) throw new ProtocolError('PORTFOLIO_TOO_LARGE', 'This version supports up to 100 distinct pools per scan.');
  const accounts = await connection.getMultipleAccountsInfoAndContext(tokens.map(marketAddress), { commitment: 'confirmed', minContextSlot });
  const sdk = await loadSdk();
  const metas = tokens.map((marketToken, i) => {
    const info = validateAccount(accounts.value[i], 'Market');
    const market = sdk.Market.decode(info.data);
    const result = { marketToken, indexToken: market.index_token_address(), longToken: market.long_token_address(), shortToken: market.short_token_address(), minPositionSizeUsd: decodeMarketMinimum(info.data), name: info.data.subarray(24, 88).toString('utf8').replace(/\0/g, '').trim() };
    if (market.market_token_address() !== marketToken) throw new ProtocolError('MARKET_MISMATCH', 'The pool metadata did not match the position.');
    market.free();
    return result;
  });
  const mintKeys = [...new Set(metas.flatMap(m => [m.indexToken, m.longToken, m.shortToken]))];
  const decimals = new Map<string, number>();
  for (let start = 0; start < mintKeys.length; start += 100) {
    const keys = mintKeys.slice(start, start + 100);
    const values = await connection.getMultipleAccountsInfoAndContext(keys.map(key => address(key)), { commitment: 'confirmed', minContextSlot });
    values.value.forEach((info, i) => {
      if (!info || info.executable || !TOKEN_PROGRAMS.has(info.owner.toBase58()) || info.data.length < 82 || info.data[45] !== 1 || info.data[44] > 20) throw new ProtocolError('INVALID_MINT', 'A required token mint could not be verified.');
      decimals.set(keys[i], info.data[44]);
    });
  }
  return new Map(metas.map(meta => [meta.marketToken, { ...meta, indexDecimals: decimals.get(meta.indexToken)!, mintDecimals: decimals, pair: pairs.find(pair => pair.pool_id === meta.marketToken) }]));
}

/** SDK 0.11.0 pinned zero-copy `MarketConfig.min_position_size_usd` layout (source struct order, repr(C), Factor=u128). */
export const MARKET_MIN_POSITION_SIZE_OFFSET = 360;
export function decodeMarketMinimum(data: Buffer): bigint {
  if (data.length < MARKET_MIN_POSITION_SIZE_OFFSET + 16) throw new ProtocolError('UNSUPPORTED_MARKET_LAYOUT', 'The GMTrade market account is too short for the pinned min-position setting.');
  return u128(data, MARKET_MIN_POSITION_SIZE_OFFSET);
}
export function gmDecreaseParams(position: Pick<RawPosition, 'side' | 'marketToken'>, size: bigint, acceptablePrice: bigint, nonce: string) {
  return { market_token: position.marketToken, is_long: position.side === 'long', size, amount: 0n, min_output: 0n,
    acceptable_price: acceptablePrice, decrease_position_swap_type: 'NoSwap' as const, nonce };
}

function normalizePosition(raw: RawPosition, market: MarketInfo, orders: RawOrder[] = []): Position {
  const indexPrice = market.tokenPrices?.get(market.indexToken);
  const mark = indexPrice ? Number(indexPrice.min + indexPrice.max) / 2 / 10 ** (20 - market.indexDecimals) : market.pair?.last_price ?? null;
  const decimals = market.indexDecimals;
  const tokenAmount = Number(raw.sizeInTokens) / 10 ** decimals;
  const entry = tokenAmount > 0 ? dollars(raw.sizeUsd) / tokenAmount : null;
  const collateralDecimals = market.mintDecimals.get(raw.collateralToken);
  const collateralReference = market.tokenPrices?.get(raw.collateralToken);
  const collateralSymbol = collateralReference?.symbol ?? SYMBOLS.get(raw.collateralToken) ?? raw.collateralToken.slice(0, 4);
  const collateralPrice = market.tokenPrices ? collateralReference && collateralDecimals != null ? Number(collateralReference.min + collateralReference.max) / 2 / 10 ** (20 - collateralDecimals) : null
    : STABLECOINS.has(raw.collateralToken) ? 1 : (raw.collateralToken === market.indexToken ? mark : null);
  return {
    id: raw.id, market: indexPrice ? `${indexPrice.symbol}/USD` : market.pair ? `${market.pair.base_currency}/USD` : market.name || raw.marketToken.slice(0, 6),
    marketToken: raw.marketToken, collateralToken: raw.collateralToken, collateralSymbol, side: raw.side,
    sizeUsd: dollars(raw.sizeUsd), collateralUsd: collateralDecimals != null && collateralPrice != null ? Number(raw.collateralAmount) / 10 ** collateralDecimals * collateralPrice : null,
    entryPrice: entry, markPrice: mark, liquidationPrice: null,
    pnlUsd: mark != null && entry != null ? (mark - entry) * tokenAmount * (raw.side === 'long' ? 1 : -1) : null,
    updatedAt: new Date().toISOString(), linkedOrderIds: [],
    sizeUsdRaw: raw.sizeUsd.toString(), sizeInTokensRaw: raw.sizeInTokens.toString(), sizeDecimals: 20, indexDecimals: market.indexDecimals,
    collateralAmountRaw: raw.collateralAmount.toString(), owner: raw.owner, accountId: raw.id, marginMode: 'isolated',
    updatedSlot: raw.updatedSlot.toString(), protectionRevision: protectionRevision(raw.id, orders), minPositionSizeUsdRaw: market.minPositionSizeUsd.toString(),
  };
}

function normalizeOrder(raw: RawOrder, market: MarketInfo): Order {
  const kind = raw.kindRaw === 8 ? 'stop-loss' : raw.kindRaw === 7 ? 'take-profit' : [5, 6].includes(raw.kindRaw) ? 'limit' : [2, 3, 4].includes(raw.kindRaw) ? 'market' : 'other';
  return {
    id: raw.id, positionId: raw.positionId === ZERO ? null : raw.positionId,
    market: market.tokenPrices?.has(market.indexToken) ? `${market.tokenPrices.get(market.indexToken)!.symbol}/USD` : market.pair ? `${market.pair.base_currency}/USD` : market.name || raw.marketToken.slice(0, 6),
    marketToken: raw.marketToken, collateralToken: raw.collateralToken === ZERO ? null : raw.collateralToken,
    side: raw.side, kind, triggerPrice: raw.triggerPrice > 0n ? Number(raw.triggerPrice) / 10 ** (20 - market.indexDecimals) : null,
    sizeUsd: dollars(raw.sizeUsd), sizeUsdRaw: raw.sizeUsd.toString(), triggerPriceRaw: raw.triggerPrice.toString(),
    acceptablePriceRaw: raw.acceptablePrice.toString(), acceptablePrice: raw.acceptablePrice > 0n ? Number(raw.acceptablePrice) / 10 ** (20 - market.indexDecimals) : null, revision: orderRevision(raw), sizing: 'fixed', status: 'active', orphaned: false, createdAt: raw.updatedAt,
  };
}

async function fetchRaw(owner: string, network: Network, minContextSlot?: number) {
  const wallet = address(owner).toBase58(), connection = getConnection(network);
  try {
    const [positions, orders] = await Promise.all([
      connection.getProgramAccounts(address(PROGRAM_ID), { withContext: true, commitment: 'confirmed', minContextSlot, filters: [
        { memcmp: { offset: 0, bytes: 'VZMoMoKgZQb' } }, { memcmp: { offset: 10, bytes: STORE_ID } }, { memcmp: { offset: 56, bytes: wallet } },
      ] }),
      connection.getProgramAccounts(address(PROGRAM_ID), { withContext: true, commitment: 'confirmed', minContextSlot, filters: [
        { memcmp: { offset: 0, bytes: 'PXZJQQ2HEmx' } }, { memcmp: { offset: 24, bytes: STORE_ID } }, { memcmp: { offset: 88, bytes: wallet } },
      ] }),
    ]);
    return {
      positions: positions.value.map(account => decodePosition(validateAccount(account.account, 'Position').data, account.pubkey.toBase58(), wallet)),
      orders: orders.value.map(account => decodeOrder(validateAccount(account.account, 'Order').data, account.pubkey.toBase58(), wallet)).filter(order => order.state === 0),
      slot: Math.min(positions.context.slot, orders.context.slot),
    };
  } catch (error) {
    if (error instanceof ProtocolError) throw error;
    throw new ProtocolError('RPC_UNAVAILABLE', `Solana could not complete the portfolio scan. Retry or configure a dedicated ${network === 'devnet' ? 'SOLANA_DEVNET_RPC_URL' : 'SOLANA_RPC_URL'} on the server.`, 503);
  }
}

export async function readPortfolio(owner: string, network: Network = 'mainnet-beta', minContextSlot?: number): Promise<Portfolio> {
  assertNetwork(network);
  if (minContextSlot != null && (!Number.isSafeInteger(minContextSlot) || minContextSlot < 0)) throw new ProtocolError('INVALID_SLOT', 'The verification slot is invalid.');
  const raw = await fetchRaw(owner, network, minContextSlot);
  const warnings: string[] = [];
  let pairs: Pair[] = [];
  if (network === 'mainnet-beta' && (raw.positions.length || raw.orders.length)) {
    try { pairs = await readPairs(); }
    catch { warnings.push('Indicative prices are unavailable. On-chain positions and orders are still shown.'); }
  }
  const activePositions = raw.positions.filter(p => p.sizeUsd > 0n);
  const markets = await readMarkets(getConnection(network), [...activePositions.map(p => p.marketToken), ...raw.orders.map(o => o.marketToken)], pairs, minContextSlot);
  if (network === 'devnet' && markets.size) {
    let tokenPrices = new Map<string, DevnetTokenPrice>();
    try { tokenPrices = await readDevnetPrices(markets.values().next().value!.mintDecimals); }
    catch { warnings.push('Official devnet prices are unavailable. On-chain positions and orders are still shown.'); }
    for (const market of markets.values()) market.tokenPrices = tokenPrices;
    if ([...markets.values()].some(market => !tokenPrices.has(market.indexToken))) warnings.push('Some devnet reference prices are missing, stale, or unverifiable. Closing requires a fresh verified price.');
    if ([...tokenPrices.values()].some(price => !price.isOpen)) warnings.push('A devnet market is closed. Its last fresh reference may be shown, but closing requires the market to reopen.');
  }
  const relations = associateOrders(activePositions.map(p => normalizePosition(p, markets.get(p.marketToken)!, raw.orders)), raw.orders.map(o => normalizeOrder(o, markets.get(o.marketToken)!)));
  if (activePositions.length) warnings.push(`Prices and gross PnL are indicative from the official ${network === 'devnet' ? 'devnet keeper price service' : 'pair feed'}. Fees, funding, and liquidation estimates are not included.`);
  if (network === 'devnet') warnings.push('Devnet uses only the configured GMTrade program/store deployment; it does not mirror mainnet positions.');
  return { owner: address(owner).toBase58(), network, source: 'onchain', protocol: 'GMTrade', ...relations, updatedAt: new Date().toISOString(), slot: raw.slot, warnings };
}

function units(value: number, decimals: number): bigint {
  if (!Number.isFinite(value) || value <= 0 || decimals < 0 || decimals > 20) throw new ProtocolError('INVALID_PRICE', 'A verified positive reference price is required to set an execution bound.');
  const precision = Math.min(decimals, 12);
  const [whole, fraction = ''] = value.toFixed(precision).split('.');
  return BigInt(whole + fraction.padEnd(decimals, '0'));
}

function actionInstructions(tx: VersionedTransaction): TransactionInstruction[] {
  return TransactionMessage.decompile(tx.message).instructions;
}

const ASSOCIATED_TOKEN_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const TOKEN_PROGRAMS = new Set(['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']);
// Official GMTrade IDL: prepare_user, and UserHeader's version/bump/flags prefix.
const PREPARE_USER_DISCRIMINATOR = Buffer.from([190, 173, 143, 193, 139, 80, 231, 133]);

interface SetupAccount {
  pubkey: PublicKey;
  matches: (info: AccountInfo<Buffer>, sdk: Sdk) => boolean;
}

/** Recognize only the SDK's two idempotent account-creation instructions.
 * Unknown instructions and unverified/mismatched accounts must remain in the plan. */
function setupAccount(ix: TransactionInstruction, owner: string): SetupAccount | undefined {
  if (ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM) && ix.data.length === 1 && ix.data[0] === 1 && ix.keys.length === 6) {
    const [payer, ata, authority, mint, system, tokenProgram] = ix.keys;
    if (payer.pubkey.toBase58() !== owner || !payer.isSigner || !ata.isWritable || system.pubkey.toBase58() !== ZERO || !TOKEN_PROGRAMS.has(tokenProgram.pubkey.toBase58())) return;
    const expected = PublicKey.findProgramAddressSync([authority.pubkey.toBuffer(), tokenProgram.pubkey.toBuffer(), mint.pubkey.toBuffer()], ASSOCIATED_TOKEN_PROGRAM)[0];
    if (!ata.pubkey.equals(expected)) return;
    return { pubkey: expected, matches: info => {
      const data = info.data;
      // SPL Account base layout: mint, authority, then initialized-state at 108.
      const validLength = tokenProgram.pubkey.toBase58() === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
        ? data.length === 165 : data.length === 165 || (data.length > 165 && data[165] === 2);
      return !info.executable && info.owner.equals(tokenProgram.pubkey) && validLength && data[108] === 1
        && data.subarray(0, 32).equals(mint.pubkey.toBuffer()) && data.subarray(32, 64).equals(authority.pubkey.toBuffer());
    } };
  }
  if (ix.programId.toBase58() === PROGRAM_ID && ix.data.equals(PREPARE_USER_DISCRIMINATOR) && ix.keys.length === 4) {
    const [payer, store, userAccount, system] = ix.keys;
    if (payer.pubkey.toBase58() !== owner || !payer.isSigner || !userAccount.isWritable || store.pubkey.toBase58() !== STORE_ID || system.pubkey.toBase58() !== ZERO) return;
    const [expected, bump] = PublicKey.findProgramAddressSync([Buffer.from('user'), store.pubkey.toBuffer(), payer.pubkey.toBuffer()], ix.programId);
    if (!userAccount.pubkey.equals(expected)) return;
    return { pubkey: expected, matches: (info, sdk) => {
      if (info.executable || !info.owner.equals(ix.programId) || info.data.length < 11 || info.data[8] !== 0 || info.data[9] !== bump || (info.data[10] & 1) !== 1) return false;
      try {
        // SDK validates the UserHeader discriminator and complete account layout.
        const user = sdk.User.decode_from_base64(info.data.toString('base64'));
        try { return user.owner_address() === owner && user.store_address() === STORE_ID; }
        finally { user.free(); }
      } catch { return false; }
    } };
  }
}

/** Re-read known setup accounts before compiling so a confirmed setup batch
 * disappears on the next preparation and the sequence converges to its action. */
export async function filterSatisfiedSetup(serialized: number[][][], owner: string, connection: Connection, minContextSlot?: number): Promise<number[][][]> {
  const transactions = serialized.flat().filter(bytes => bytes.length).map(bytes => VersionedTransaction.deserialize(Uint8Array.from(bytes)));
  const instructions = transactions.map(actionInstructions);
  const checks = instructions.map(batch => batch.map(ix => setupAccount(ix, owner)));
  const keys = [...new Map(checks.flat().filter((check): check is SetupAccount => !!check).map(check => [check.pubkey.toBase58(), check.pubkey])).values()];
  if (!keys.length) return serialized;
  const accounts = new Map<string, AccountInfo<Buffer> | null>();
  for (let start = 0; start < keys.length; start += 100) {
    const batch = keys.slice(start, start + 100);
    const result = await connection.getMultipleAccountsInfoAndContext(batch, { commitment: 'confirmed', minContextSlot });
    batch.forEach((key, index) => accounts.set(key.toBase58(), result.value[index]));
  }
  const sdk = await loadSdk();
  const remaining: number[][] = [];
  transactions.forEach((transaction, index) => {
    const batch = instructions[index].filter((_ix, instructionIndex) => {
      const check = checks[index][instructionIndex];
      const info = check && accounts.get(check.pubkey.toBase58());
      return !check || !info || !check.matches(info, sdk);
    });
    if (!batch.some(ix => !ix.programId.equals(ComputeBudgetProgram.programId))) return;
    const rebuilt = new VersionedTransaction(new TransactionMessage({ payerKey: address(owner), recentBlockhash: transaction.message.recentBlockhash, instructions: batch }).compileToV0Message());
    remaining.push([...rebuilt.serialize()]);
  });
  return [remaining];
}

/** Preserve remaining instructions. Combine only when the complete transaction fits. */
export function compileSdkTransactions(serialized: number[][][], owner: string, blockhash: string, kind: 'close' | 'cancel' | 'update'): Array<{ transactionBase64: string; role: 'setup' | 'action' }> {
  const original = serialized.flat().filter(bytes => bytes.length).map(bytes => VersionedTransaction.deserialize(Uint8Array.from(bytes)));
  if (!original.length) throw new ProtocolError('EMPTY_TRANSACTION', 'The protocol did not produce a transaction.');
  const discriminator = kind === 'update' ? createHash('sha256').update('global:update_order_v2').digest().subarray(0, 8) : Buffer.from(kind === 'close' ? [200, 157, 3, 182, 3, 164, 162, 240] : [213, 217, 98, 100, 225, 205, 76, 184]);
  const hasAction = (instructions: TransactionInstruction[]) => instructions.some(ix => ix.programId.toBase58() === PROGRAM_ID && Buffer.from(ix.data).subarray(0, 8).equals(discriminator));
  const all = original.flatMap(actionInstructions).filter(ix => !ix.programId.equals(ComputeBudgetProgram.programId));
  if (!hasAction(all)) throw new ProtocolError('MISSING_ACTION', 'The transaction did not contain the expected GMTrade instruction.');
  const combined = new VersionedTransaction(new TransactionMessage({ payerKey: address(owner), recentBlockhash: blockhash, instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }), ...all] }).compileToV0Message());
  try {
    const bytes = combined.serialize();
    if (bytes.length <= 1232) return [{ transactionBase64: Buffer.from(bytes).toString('base64'), role: 'action' }];
  } catch { /* A full transaction may exceed Solana's packet limit; retain its sequential SDK batches. */ }
  const transactions = original.map(tx => ({ transactionBase64: Buffer.from(tx.serialize()).toString('base64'), role: hasAction(actionInstructions(tx)) ? 'action' as const : 'setup' as const }));
  if (transactions.filter(tx => tx.role === 'action').length !== 1 || transactions.at(-1)?.role !== 'action') throw new ProtocolError('UNSUPPORTED_TRANSACTION_SEQUENCE', 'This action needs an unsupported transaction sequence. No transaction was submitted.');
  return transactions;
}

/** Exact reviewed state is checked both when preparing and immediately before relay. */
export function orderRevision(order: RawOrder): string {
  return createHash('sha256').update(JSON.stringify({ id: order.id, owner: order.owner, positionId: order.positionId, side: order.side, kind: order.kindRaw,
    size: order.sizeUsd.toString(), trigger: order.triggerPrice.toString(), acceptable: order.acceptablePrice.toString(), updated: order.updatedAt, state: order.state })).digest('hex');
}
export function protectionRevision(positionId: string, orders: RawOrder[]): string {
  return createHash('sha256').update(orders.filter(o => o.positionId === positionId && [7, 8].includes(o.kindRaw)).map(orderRevision).sort().join(':')).digest('hex');
}
export function exactUnsigned(value: string | undefined, label: string): bigint {
  if (typeof value !== 'string' || !/^[0-9]{1,39}$/.test(value) || BigInt(value) > MAX_U128) throw new ProtocolError('INVALID_NATIVE_UNITS', `${label} must be an exact unsigned native-unit integer.`);
  return BigInt(value);
}
export function rawDecimal(value: bigint, decimals: number): string {
  const digits = value.toString().padStart(decimals + 1, '0');
  return decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.replace(/\.?0+$/, '') : digits;
}
export function decimalUnits(value: string | undefined, decimals: number, label = 'Price'): bigint {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) throw new ProtocolError('INVALID_PRICE', `${label} must be a positive decimal without exponent notation.`);
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals && /[1-9]/.test(fraction.slice(decimals))) throw new ProtocolError('INVALID_PRECISION', `${label} exceeds the market's native precision.`);
  const result = BigInt(whole + fraction.slice(0, decimals).padEnd(decimals, '0'));
  if (result <= 0n || result > MAX_U128) throw new ProtocolError('INVALID_PRICE', `${label} must be positive and in range.`);
  return result;
}
export function reductionSize(size: bigint, reduction: PrepareActionInput['reduction'], minimum: bigint, sizeInTokens: bigint): bigint {
  if (!reduction || (reduction.bps !== undefined) === (reduction.sizeUsdRaw !== undefined)) throw new ProtocolError('INVALID_REDUCTION', 'Review either a percentage or an exact USD20 size.');
  if (reduction.bps !== undefined && (!Number.isInteger(reduction.bps) || reduction.bps < 1 || reduction.bps >= 10_000)) throw new ProtocolError('INVALID_REDUCTION', 'Partial reduction must be from 0.01% to 99.99%. Use full close for 100%.');
  const amount = reduction.bps === undefined ? exactUnsigned(reduction.sizeUsdRaw, 'Reduction size') : size * BigInt(reduction.bps) / 10_000n;
  if (amount <= 0n || amount >= size) throw new ProtocolError('INVALID_REDUCTION', 'Reduction must be positive and smaller than the current position.');
  const remaining = size - amount;
  if (remaining < minimum || sizeInTokens * remaining / size <= 0n) throw new ProtocolError('REMAINING_BELOW_MINIMUM', 'The requested remainder is below the native market minimum or one token unit. Review a full close or a smaller reduction.');
  return amount;
}
export function assertReviewedPosition(position: RawPosition | undefined, input: PrepareActionInput, orders: RawOrder[]): void {
  const expected = input.expectedPosition;
  if (!position || !expected || expected.sizeUsdRaw !== position.sizeUsd.toString() || expected.updatedSlot !== position.updatedSlot.toString()
    || expected.side !== position.side || expected.marketToken !== position.marketToken || expected.collateralToken !== position.collateralToken
    || expected.protectionRevision !== protectionRevision(position.id, orders)) throw new ProtocolError('STALE_REVIEW', 'The reviewed position or protection changed. Refresh and review its exact size, side and orders again.', 409);
}
function assertReviewedOrder(order: RawOrder, position: RawPosition, input: PrepareActionInput): void {
  const change = input.protection;
  if (!change || order.positionId !== position.id || order.owner !== position.owner || order.side !== position.side || order.marketToken !== position.marketToken
    || order.collateralToken !== position.collateralToken || order.kindRaw !== (change.kind === 'stop-loss' ? 8 : 7)
    || change.expectedOrderRevision !== orderRevision(order)) throw new ProtocolError('STALE_ORDER_REVIEW', 'The reviewed protection order changed or no longer belongs to this exact position. Refresh its review.', 409);
}
function managementPreview(position: RawPosition, requested: bigint, operation: 'reduce' | 'add' | 'update' | 'cancel'): NonNullable<PreparedAction['management']> {
  return { positionId: position.id, side: position.side, accountId: position.id, marginMode: 'isolated', sizeUnit: 'USD20', initialSizeUsdRaw: position.sizeUsd.toString(),
    requestedSizeUsdRaw: requested.toString(), expectedRemainingSizeUsdRaw: (operation === 'reduce' ? position.sizeUsd - requested : position.sizeUsd).toString(),
    operation, estimatedTradingPnlUsd: null, feesUsd: null, collateralWithdrawalRaw: '0', priceSource: 'GMTrade keeper oracle', nativeMayCloseFully: operation === 'reduce' };
}
export async function validateManagementState(input: PrepareActionInput): Promise<void> {
  if (input.kind !== 'reduce' && input.kind !== 'protect') return;
  const raw = await fetchRaw(input.owner, input.network ?? 'mainnet-beta', input.minContextSlot);
  const position = raw.positions.find(p => p.id === input.targetId && p.sizeUsd > 0n);
  assertReviewedPosition(position, input, raw.orders);
  if (raw.orders.some(order => order.positionId === input.targetId && order.kindRaw === 4)) throw new ProtocolError('CLOSE_ALREADY_PENDING', 'A market decrease request is pending. Track its result before another change.', 409);
  if (input.kind === 'protect' && input.protection?.operation !== 'add') {
    const order = raw.orders.find(o => o.id === input.protection?.orderId);
    if (!order) throw new ProtocolError('ORDER_NOT_FOUND', 'The reviewed protection order is no longer active.', 409);
    assertReviewedOrder(order, position!, input);
  }
}

export async function prepareAction(input: PrepareActionInput): Promise<PreparedAction> {
  const network = input.network ?? 'mainnet-beta';
  assertNetwork(network);
  const owner = address(input.owner).toBase58(), targetId = address(input.targetId, 'Target').toBase58();
  if (!['close', 'cancel', 'reduce', 'protect'].includes(input.kind)) throw new ProtocolError('INVALID_ACTION', 'Select close position or cancel protection order.');
  const slippage = input.slippageBps ?? 100;
  if (!Number.isInteger(slippage) || slippage < 10 || slippage > 500) throw new ProtocolError('INVALID_SLIPPAGE', 'Choose a price bound between 0.1% and 5%.');
  const connection = getConnection(network), sdk = await loadSdk();
  if (input.minContextSlot != null && (!Number.isSafeInteger(input.minContextSlot) || input.minContextSlot < 0)) throw new ProtocolError('INVALID_SLOT', 'The verification slot is invalid.');
  const raw = await fetchRaw(owner, network, input.minContextSlot);
  const block = await connection.getLatestBlockhash('confirmed');
  let serialized: number[][][];
  let requestAddress: string | null = null;
  let management: PreparedAction['management'];
  let instructionKind: 'close' | 'cancel' | 'update' = input.kind === 'cancel' ? 'cancel' : 'close';
  const warnings: string[] = [];
  if (input.kind === 'cancel' || (input.kind === 'protect' && input.protection?.operation === 'cancel')) {
    const order = raw.orders.find(order => order.id === (input.kind === 'protect' ? input.protection?.orderId : targetId));
    if (!order) throw new ProtocolError('ORDER_NOT_FOUND', 'The pending order is no longer present for this wallet. Refresh the portfolio.');
    if (order.kindRaw !== 7 && order.kindRaw !== 8) throw new ProtocolError('NOT_PROTECTION_ORDER', 'ExitGuard only cancels take-profit and stop-loss decrease orders.');
    const positionAccount = await connection.getAccountInfoAndContext(address(order.positionId), { commitment: 'confirmed', minContextSlot: raw.slot });
    if (input.kind === 'protect') {
      const position = raw.positions.find(p => p.id === targetId && p.sizeUsd > 0n);
      assertReviewedPosition(position, input, raw.orders);
      assertReviewedOrder(order, position!, input);
      management = managementPreview(position!, 0n, 'cancel'); management.orderId = order.id; management.orderKind = input.protection!.kind;
      instructionKind = 'cancel';
      warnings.push('This explicitly cancels the selected protection while the position remains open. Other protection is preserved. No automatic OCO is assumed.');
    } else if (positionAccount.value && decodePosition(validateAccount(positionAccount.value, 'Linked position').data, order.positionId, owner).sizeUsd > 0n) {
      throw new ProtocolError('POSITION_STILL_OPEN', 'The linked position still has exposure. Keep its protection until its close has executed.');
    }
    const userAddress = PublicKey.findProgramAddressSync([Buffer.from('user'), address(STORE_ID).toBuffer(), address(owner).toBuffer()], address(PROGRAM_ID))[0];
    const userInfo = await connection.getAccountInfo(userAddress, 'confirmed');
    let referrer: string | undefined;
    if (userInfo) {
      const user = sdk.User.decode_from_base64(validateAccount(userInfo, 'User').data.toString('base64'));
      if (user.owner_address() !== owner || user.store_address() !== STORE_ID) throw new ProtocolError('USER_MISMATCH', 'The trading user account did not match this wallet.');
      referrer = user.referrer_address(); user.free();
    }
    if (order.builderFeeAmount > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProtocolError('BUILDER_FEE_RANGE', 'The recorded builder fee exceeds the supported exact integer range.');
    const group = sdk.close_orders({ recent_blockhash: block.blockhash, payer: owner,
      orders: new Map([[order.id, { owner, receiver: order.receiver, rent_receiver: order.rentReceiver, referrer,
        initial_collateral_token: order.initialCollateralToken, final_output_token: order.finalOutputToken,
        long_token: order.longToken, short_token: order.shortToken, should_unwrap_native_token: order.unwrapNative, callback: order.callback }]]),
      settle_builder_fee: new Map([[order.id, { builder_fee_amount: Number(order.builderFeeAmount), builder_fee_factor: order.builderFeeFactor,
        builder: order.builder, final_output_token: order.finalOutputToken, escrow: order.finalOutputEscrow }]]),
    });
    serialized = group.serialize(); group.free();
  } else {
    const position = raw.positions.find(position => position.id === targetId && position.sizeUsd > 0n);
    if (!position) throw new ProtocolError('POSITION_NOT_FOUND', 'The active position is no longer present for this wallet. Refresh the portfolio.');
    if (input.kind !== 'close') assertReviewedPosition(position, input, raw.orders);
    if (raw.orders.some(order => order.positionId === targetId && order.kindRaw === 4)) throw new ProtocolError('CLOSE_ALREADY_PENDING', 'A market decrease request already exists for this position. Wait for its result before preparing another close.');
    const pairs = network === 'mainnet-beta' ? await readPairs() : [];
    const market = (await readMarkets(connection, [position.marketToken], pairs, raw.slot)).get(position.marketToken)!;
    let reference: bigint;
    if (network === 'devnet') {
      const prices = await readDevnetPrices(market.mintDecimals), price = prices.get(market.indexToken);
      if (!price) throw new ProtocolError('QUOTE_UNAVAILABLE', 'A fresh verified devnet price is unavailable for this market; no close was prepared.');
      if (!price.isOpen) throw new ProtocolError('MARKET_CLOSED', 'The devnet market is closed. Wait for it to reopen before preparing a close.');
      // Decreasing a long sells at the lower oracle bound; decreasing a short
      // buys at the upper bound. Keep integer unit prices exact through SDK encoding.
      reference = position.side === 'long' ? price.min : price.max;
    } else {
      if (!market.pair) throw new ProtocolError('QUOTE_UNAVAILABLE', 'A verified live reference price is unavailable for this market; no close was prepared.');
      reference = units(market.pair.last_price, 20 - market.indexDecimals);
    }
    const acceptable = position.side === 'long' ? reference * BigInt(10_000 - slippage) / 10_000n : (reference * BigInt(10_000 + slippage) + 9_999n) / 10_000n;
    if (acceptable <= 0n || acceptable > MAX_U128) throw new ProtocolError('INVALID_PRICE', 'The verified reference cannot produce a valid execution bound; no close was prepared.');
    let requestedSize = position.sizeUsd;
    if (input.kind === 'reduce') {
      requestedSize = reductionSize(position.sizeUsd, input.reduction, market.minPositionSizeUsd, position.sizeInTokens);
      if (!input.reduction?.acknowledgeNativeFullClose) throw new ProtocolError('NATIVE_FULL_CLOSE_REVIEW_REQUIRED', 'GMTrade may close the full position if keeper-time minimum size/collateral checks require it. Review and acknowledge this native behavior.');
      management = managementPreview(position, requestedSize, 'reduce');
      const p = normalizePosition(position, market, raw.orders);
      management.estimatedTradingPnlUsd = p.pnlUsd == null ? null : p.pnlUsd * Number(requestedSize) / Number(position.sizeUsd);
      management.priceSource = network === 'devnet' ? 'Official devnet keeper reference, at most 60s old; execution uses keeper oracle' : 'Official pair reference; execution uses keeper oracle';
      warnings.push('Partial reduction requests zero collateral withdrawal. A reduction does not withdraw the same percentage of collateral. Actual fees, funding and price impact are unknown.');
      warnings.push('GMTrade can close fully if keeper-time residual size or collateral is below protocol minimums. Verify actual fills; existing protection is preserved for separate reviewed reconciliation.');
    }
    if (input.kind === 'protect') {
      const change = input.protection;
      if (!change || !['add', 'update'].includes(change.operation)) throw new ProtocolError('INVALID_PROTECTION', 'Select add, update or cancel protection.');
      requestedSize = exactUnsigned(change.sizeUsdRaw, 'Protection size');
      if (requestedSize <= 0n || requestedSize > position.sizeUsd) throw new ProtocolError('INVALID_SIZE', 'Protection size must be positive and no greater than current native exposure.');
      const remainingAtTrigger = position.sizeUsd - requestedSize;
      if (remainingAtTrigger > 0n && remainingAtTrigger < market.minPositionSizeUsd) throw new ProtocolError('PROTECTION_REMAINDER_BELOW_MINIMUM', 'This fixed protection quantity leaves a position below the market minimum and may execute as a full close. Choose a smaller fixed quantity or size the trigger to the full current position.');
      const trigger = decimalUnits(change.triggerPrice, 20 - market.indexDecimals, 'Trigger price');
      const executionBound = change.acceptablePrice ? decimalUnits(change.acceptablePrice, 20 - market.indexDecimals, 'Execution bound')
        : position.side === 'long' ? trigger * BigInt(10_000 - slippage) / 10_000n : (trigger * BigInt(10_000 + slippage) + 9_999n) / 10_000n;
      if (executionBound <= 0n || (position.side === 'long' ? executionBound > trigger : executionBound < trigger)) throw new ProtocolError('INVALID_PRICE_BOUND', 'The sell execution floor must be at or below the trigger; the buy execution ceiling must be at or above it.');
      const isStop = change.kind === 'stop-loss';
      // A freshly marketable trigger must receive another explicit review in the venue; never silently execute it here.
      if (position.side === 'long' ? (isStop ? trigger >= reference : trigger <= reference) : (isStop ? trigger <= reference : trigger >= reference)) throw new ProtocolError('TRIGGER_ALREADY_REACHED', 'The trigger is already reached at the verified reference. Choose a future trigger or review an immediate reduction.');
      management = managementPreview(position, requestedSize, change.operation); management.orderKind = change.kind;
      management.triggerPrice = change.triggerPrice; management.triggerPriceRaw = trigger.toString(); management.acceptablePrice = rawDecimal(executionBound, 20 - market.indexDecimals); management.acceptablePriceRaw = executionBound.toString();
      management.nativeMayCloseFully = requestedSize === position.sizeUsd;
      management.priceSource = 'Native GMTrade keeper oracle trigger (not the displayed pair reference)';
      const entry = Number(position.sizeUsd) / Number(position.sizeInTokens) * 10 ** (market.indexDecimals - 20);
      management.estimatedTradingPnlUsd = (Number(trigger) / 10 ** (20 - market.indexDecimals) - entry) * Number(position.sizeInTokens) / 10 ** market.indexDecimals * Number(requestedSize) / Number(position.sizeUsd) * (position.side === 'long' ? 1 : -1);
      if (change.operation === 'update') {
        const order = raw.orders.find(o => o.id === change.orderId);
        if (!order) throw new ProtocolError('ORDER_NOT_FOUND', 'The reviewed protection order is no longer active.');
        assertReviewedOrder(order, position, input);
        const group = sdk.update_orders({ recent_blockhash: block.blockhash, payer: owner, orders: new Map([[order.id, { params: {
          size_delta_value: requestedSize, trigger_price: trigger, acceptable_price: executionBound }, hint: { market_token: position.marketToken, callback: order.callback } }]]) });
        serialized = group.serialize(); group.free(); instructionKind = 'update'; management.orderId = order.id; requestAddress = order.id;
        warnings.push('The native update is atomic: the old trigger is retained if the update transaction fails.');
      } else {
        const nonceBytes = randomBytes(32), nonce = new PublicKey(nonceBytes).toBase58();
        requestAddress = PublicKey.findProgramAddressSync([Buffer.from('order'), address(STORE_ID).toBuffer(), address(owner).toBuffer(), nonceBytes], address(PROGRAM_ID))[0].toBase58();
        const group = sdk.create_orders(isStop ? 'StopLossDecrease' : 'LimitDecrease', [{ market_token: position.marketToken, is_long: position.side === 'long', size: requestedSize, amount: 0n,
          min_output: 0n, trigger_price: trigger, acceptable_price: executionBound, decrease_position_swap_type: 'NoSwap', nonce }],
          { recent_blockhash: block.blockhash, payer: owner, collateral_or_swap_out_token: position.collateralToken,
            hints: new Map([[position.marketToken, { long_token: market.longToken, short_token: market.shortToken }]]), skip_unwrap_native_on_receive: true });
        serialized = group.serialize(); group.free(); management.orderId = requestAddress;
      }
      warnings.push(`Fixed USD20 native decrease size; ${requestedSize === position.sizeUsd ? 'the reviewed order is sized to the full current position' : 'this is a fixed partial quantity, not a full-remaining-position trigger'}. A later increase can make this order partial. TP/SL are independent: no automatic OCO, no collateral withdrawal, and fills/PnL are not guaranteed.`);
      warnings.push('Displayed trigger PnL is gross trading PnL only and excludes unknown fees, funding, borrowing and price impact. Entry-price break-even does not guarantee a break-even fill.');
    } else {
      const nonceBytes = randomBytes(32), nonce = new PublicKey(nonceBytes).toBase58();
      requestAddress = PublicKey.findProgramAddressSync([Buffer.from('order'), address(STORE_ID).toBuffer(), address(owner).toBuffer(), nonceBytes], address(PROGRAM_ID))[0].toBase58();
      const group = sdk.create_orders('MarketDecrease', [gmDecreaseParams(position, requestedSize, acceptable, nonce)],
        { recent_blockhash: block.blockhash, payer: owner, collateral_or_swap_out_token: position.collateralToken,
          hints: new Map([[position.marketToken, { long_token: market.longToken, short_token: market.shortToken }]]), skip_unwrap_native_on_receive: true });
      serialized = group.serialize(); group.free();
      warnings.push('This submits a native market decrease request. Keeper execution, not transaction acceptance, determines actual reduction. Protection is preserved while exposure remains.');
      warnings.push(`Execution price bound: ${(slippage / 100).toFixed(1)}% from an indicative official ${network === 'devnet' ? 'devnet keeper reference (at most 60 seconds old)' : 'pair-feed reference'}. A fill is not guaranteed.`);
    }
  }
  const filtered = await filterSatisfiedSetup(serialized, owner, connection, raw.slot);
  const compiled = compileSdkTransactions(filtered, owner, block.blockhash, instructionKind);
  const requiresSetup = compiled.length > 1;
  const next = compiled[0];
  if (requiresSetup && next.role !== 'setup') throw new ProtocolError('UNSUPPORTED_TRANSACTION_SEQUENCE', 'Account setup must precede the action. No transaction was submitted.');
  // Later messages may depend on accounts that the first setup creates. Simulate
  // only the transaction the wallet can submit now, then reprepare after confirmation.
  const simulation = await connection.simulateTransaction(VersionedTransaction.deserialize(Buffer.from(next.transactionBase64, 'base64')), { sigVerify: false, commitment: 'confirmed' });
  const simulated = { phase: requiresSetup ? 'setup' as const : 'action' as const, ok: simulation.value.err == null, unitsConsumed: simulation.value.unitsConsumed ?? null,
    logs: (simulation.value.logs ?? []).slice(-16), error: simulation.value.err ? JSON.stringify(simulation.value.err) : null };
  if (requiresSetup) warnings.push('Confirm the account setup transaction first. ExitGuard will then prepare and simulate a fresh plan before requesting the next signature.');
  return {
    id: randomUUID(), kind: input.kind, targetId, owner, network, requiresSetup, transactionBase64: next.transactionBase64,
    transactions: compiled.map(transaction => ({ ...transaction, ...block })), ...block, requestAddress, simulation: simulated,
    warnings, management, reviewedInput: input.kind === 'reduce' || input.kind === 'protect' ? input : undefined, expiresAt: new Date(Date.now() + 45_000).toISOString(),
  };
}

export function getProtocolStatus(network: Network = 'mainnet-beta'): ProtocolStatus {
  assertNetwork(network);
  return { protocol: 'GMTrade', programId: PROGRAM_ID, sdkVersion: '0.11.0', network,
    rpcConfigured: !!(network === 'mainnet-beta' ? process.env.SOLANA_RPC_URL : process.env.SOLANA_DEVNET_RPC_URL),
    capabilities: { read: true, close: true, cancel: true, partialReduce: true, protectionAdd: true, protectionUpdate: true, protectionCancel: true, fullRemainingProtection: false },
    message: 'Official GMTrade SDK; user-signed requests. Confirmed submission is followed by a fresh state check. Indicative prices are not executable quotes.' };
}

export async function confirmStatus(signature: string, network: Network = 'mainnet-beta'): Promise<SignatureStatus> {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,100}$/.test(signature)) throw new ProtocolError('INVALID_SIGNATURE', 'The transaction signature is invalid.');
  const result = await getConnection(network).getSignatureStatuses([signature], { searchTransactionHistory: true });
  const status = result.value[0];
  return { signature, status: !status ? 'not-found' : status.err ? 'failed' : status.confirmationStatus ?? 'processed',
    error: status?.err ? JSON.stringify(status.err) : null, slot: status?.slot ?? null, executionComplete: false };
}

/** Request acceptance is separate from keeper execution. Retained completed/cancelled accounts are read directly. */
export async function readManagementState(owner: string, network: Network, positionId: string, requestAddress?: string, minContextSlot?: number) {
  const portfolio = await readPortfolio(owner, network, minContextSlot);
  let requestState: 'not-observed' | 'pending' | 'completed' | 'cancelled' = 'not-observed';
  if (requestAddress) {
    const result = await getConnection(network).getAccountInfoAndContext(address(requestAddress, 'Request'), { commitment: 'confirmed', minContextSlot: portfolio.slot ?? undefined });
    if (result.value) {
      const order = decodeOrder(validateAccount(result.value, 'Request').data, requestAddress, owner);
      if (order.positionId !== positionId) throw new ProtocolError('REQUEST_POSITION_MISMATCH', 'The request is linked to a different position.');
      requestState = order.state === 0 ? 'pending' : order.state === 1 ? 'completed' : 'cancelled';
    }
  }
  return { portfolio, requestState };
}
