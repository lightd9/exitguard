import { PublicKey } from '@solana/web3.js';
import { z } from 'zod';
import type { Network, Position, Order } from '../src/types.js';

/** Phoenix perpetuals (Rise), not the legacy Phoenix spot program.
 * Official routes and wire units: https://docs.phoenix.trade/api/index
 * https://github.com/Ellipsis-Labs/rise-public/tree/master/ts/src/api
 * A single authority snapshot includes cross and every isolated subaccount.
 * Solflare is another interface to these accounts, not a second position source.
 */
export const PHOENIX_API = 'https://perp-api.phoenix.trade';
export const PHOENIX_PROGRAM = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const MAX_PRICE_AGE_MS = 120_000;

export class PhoenixError extends Error {
  constructor(message: string, public status = 502) { super(message); this.name = 'PhoenixError'; }
}
export interface PhoenixPosition extends Omit<Position, 'marginMode' | 'accountId'> {
  protocol: 'Phoenix'; accountId: string; subaccountIndex: number; marginMode: 'cross' | 'isolated';
  baseSize: number; sizeBasis: 'mark' | 'entry'; owner: string; valuationUpdatedAt?: string;
  basePositionLotsRaw: string; baseLotsDecimals: number; managementUrl: string;
}
export interface PhoenixOrder extends Order {
  protocol: 'Phoenix'; accountId: string; subaccountIndex: number; reduceOnly: boolean;
  rawStatus: string; statusVerified: boolean; coverageVerified: boolean;
  fullPosition: boolean; parentOrderId: string | null;
  association: 'position' | 'parent-order' | 'unmatched' | 'unknown';
  reviewOnly: true; managementUrl: string;
}
export interface PhoenixAccount {
  id: string; subaccountIndex: number; marginMode: 'cross' | 'isolated'; collateralUsd: number;
  effectiveCollateralUsd: number | null; freeCollateralUsd: number | null; unrealizedPnlUsd: number | null;
  health: string | null; positionCount: number; spotCollaterals: Array<{ symbol: string; balance: string; decimals: number }>;
}
export interface PhoenixWorkspace {
  owner: string; network: 'mainnet-beta'; source: 'indexed'; protocol: 'Phoenix';
  positions: PhoenixPosition[]; orders: PhoenixOrder[]; accounts: PhoenixAccount[];
  updatedAt: string; slot: number; warnings: string[];
  capabilities: { read: true; close: false; cancel: false };
  managementUrl: string; programId: string; registered: boolean;
}
const decimal = z.union([z.string().regex(/^-?\d+(?:\.\d+)?$/), z.number().finite()]);
const integer = z.string().regex(/^-?\d+$/);
const nonnegativeInteger = z.string().regex(/^\d+$/);
const trigger = z.object({
  triggerPriceTicks: nonnegativeInteger, side: z.enum(['bid', 'ask']),
  executionPriceTicks: nonnegativeInteger.optional(), kind: z.string(),
  attachedOrderSequenceNumber: nonnegativeInteger.nullable().optional(),
  maxSizeLots: nonnegativeInteger.optional(), fillableSizeLots: nonnegativeInteger.optional(),
  filledSizeLots: nonnegativeInteger.optional(), usePercent: z.boolean().optional(), percent: z.number().finite().optional(),
}).passthrough();
const triggerRow = z.object({ trigger, status: z.string(), takeProfitId: z.string().optional(), stopLossId: z.string().optional(),
  conditionalTakeProfitId: z.string().optional(), conditionalStopLossId: z.string().optional() }).passthrough();
const triggerArrays = {
  takeProfitTriggers: z.array(triggerRow), stopLossTriggers: z.array(triggerRow),
  conditionalTakeProfitTriggers: z.array(triggerRow), conditionalStopLossTriggers: z.array(triggerRow),
};
const rawPosition = z.object({ symbol: z.string().min(1).max(40), basePositionLots: integer,
  basePositionUnits: decimal.optional(), entryPriceTicks: nonnegativeInteger, entryPriceUsd: decimal.optional(),
  virtualQuotePositionLots: integer.optional(), ...triggerArrays }).passthrough();
const rawOrder = z.object({ orderSequenceNumber: nonnegativeInteger, side: z.enum(['bid', 'ask']), orderType: z.string(),
  priceTicks: nonnegativeInteger, priceUsd: decimal, sizeRemainingLots: nonnegativeInteger,
  sizeRemainingUnits: decimal.optional(), reduceOnly: z.boolean(), status: z.string(),
  isConditionalOrder: z.boolean().optional(), isStopLoss: z.boolean().optional(), conditionalKind: z.string().nullable().optional(),
}).passthrough();
const amount = z.object({ value: z.number().finite(), decimals: z.number().int(), ui: decimal });
const rawAccount = z.object({ subaccountIndex: z.number().int().nonnegative(), collateral: integer,
  spotCollaterals: z.array(z.object({ symbol: z.string(), balance: nonnegativeInteger, decimals: z.number().int().min(0).max(18) }).passthrough()).default([]),
  // Rise's public version-1 snapshot schema defines omitted collections as
  // empty. This is different from a missing/malformed subaccount snapshot.
  positions: z.array(rawPosition).default([]), orders: z.array(z.object({ symbol: z.string().min(1).max(40), orders: z.array(rawOrder).default([]) })).default([]),
  triggers: z.array(z.object({ symbol: z.string().min(1).max(40), ...triggerArrays })).default([]),
  margin: z.object({ effectiveCollateral: amount, withdrawableQuoteCollateral: amount, unrealizedPnl: amount,
    riskState: z.string(), positions: z.record(z.string(), z.object({ liquidationPrice: amount }).passthrough()),
  }).passthrough().optional(), marginError: z.string().optional(),
}).passthrough();
const stateSchema = z.object({ authority: z.string(), traderPdaIndex: z.literal(0), slot: z.number().int().nonnegative(),
  snapshot: z.object({ version: z.literal(1), subaccounts: z.array(rawAccount) }).passthrough(),
});
const exchangeSchema = z.object({ exchange: z.object({ programId: z.literal(PHOENIX_PROGRAM) }).passthrough(),
  markets: z.array(z.object({ symbol: z.string(), marketPubkey: z.string(), tickSize: z.number().positive(),
    baseLotsDecimals: z.number().int().min(-12).max(18) }).passthrough()),
}).passthrough();
const statsSchema = z.object({ markets: z.array(z.object({ symbol: z.string(), mark_price: z.number().positive(),
  timestamp_ms: decimal }).passthrough()) });
type RawTriggers = z.infer<typeof rawPosition> | z.infer<typeof rawAccount>['triggers'][number];
type TriggerRow = z.infer<typeof triggerRow>;
type Market = z.infer<typeof exchangeSchema>['markets'][number];
const finite = (value: number, field: string): number => { if (!Number.isFinite(value)) throw new PhoenixError(`Phoenix returned an invalid ${field}; the scan is incomplete.`); return value; };
const units = (lots: string, market: Market): number => finite(Number(lots) / 10 ** market.baseLotsDecimals, 'quantity');
const ticks = (value: string, market: Market): number => finite(Number(value) * market.tickSize * 10 ** market.baseLotsDecimals / 1_000_000, 'price');
const liveStatus = (status: string): boolean => !['cancelled', 'canceled', 'filled', 'executed', 'closed', 'inactive', 'invalidated', 'expired'].includes(status.toLowerCase());
// The legacy shared Order type has only two status values. Preserve an
// unrecognized wire status without presenting the fallback as a venue fact.
// Consumers must check statusVerified before displaying "frozen", counting
// coverage, or classifying an order as an active loose-order candidate.
const nativeStatus = (rawStatus: string): Pick<PhoenixOrder, 'status' | 'rawStatus' | 'statusVerified'> => ({
  status: rawStatus === 'active' ? 'active' : 'frozen', rawStatus,
  statusVerified: rawStatus === 'active' || rawStatus === 'frozen',
});
const managementUrl = 'https://www.phoenix.trade/';

/** The complete snapshot is validated before emitting any "unmatched" review.
 * Detached conditionals protecting open exposure, or a resting parent entry,
 * are never classified as loose orders. No Phoenix order is auto-cancelled.
 */
export function normalizePhoenixWorkspace(owner: string, stateInput: unknown, exchangeInput: unknown, statsInput: unknown = null, now = Date.now()): PhoenixWorkspace {
  let state: z.infer<typeof stateSchema>; let exchange: z.infer<typeof exchangeSchema>;
  try { state = stateSchema.parse(stateInput); exchange = exchangeSchema.parse(exchangeInput); }
  catch { throw new PhoenixError('Phoenix returned an unsupported or incomplete account snapshot. No cleanup conclusion was made.'); }
  if (state.authority !== owner) throw new PhoenixError('Phoenix account snapshot belongs to a different wallet.');
  if (new Set(state.snapshot.subaccounts.map(a => a.subaccountIndex)).size !== state.snapshot.subaccounts.length) throw new PhoenixError('Phoenix returned duplicate subaccounts. No cleanup conclusion was made.');
  const marketMap = new Map(exchange.markets.map(m => [m.symbol, m]));
  if (marketMap.size !== exchange.markets.length) throw new PhoenixError('Phoenix returned ambiguous market metadata.');
  const parsedStats = statsSchema.safeParse(statsInput);
  const prices = new Map(parsedStats.success ? parsedStats.data.markets.map(m => [m.symbol, m]) : []);
  const warnings = new Set<string>([
    'Phoenix and Solflare Perps share Phoenix accounts. Their positions are shown once, not counted twice.',
    'Phoenix scans trader portfolio index 0 and all of its cross and isolated subaccounts, following the currently supported user-account model.',
    'Phoenix account state is from its official indexer. A loose trigger is a review candidate; its ability to affect a future trade is not established by its presence alone.',
    'Phoenix management opens the native venue. ExitGuard does not prepare or sign Phoenix transactions in this release.',
  ]);
  if (!parsedStats.success) warnings.add('Phoenix market prices are unavailable; exposure uses entry prices where possible and PnL may be unavailable.');
  const getMarket = (symbol: string) => { const m = marketMap.get(symbol); if (!m) throw new PhoenixError(`Phoenix market metadata is missing for ${symbol}. The scan is incomplete.`); return m; };
  const positions: PhoenixPosition[] = []; const orders: PhoenixOrder[] = []; const accounts: PhoenixAccount[] = [];
  const updatedAt = new Date(now).toISOString();
  for (const a of state.snapshot.subaccounts) {
    const accountId = `phoenix:${owner}:0:${a.subaccountIndex}`;
    const marginMode = a.subaccountIndex === 0 ? 'cross' as const : 'isolated' as const;
    const hasSpotCollateral = a.spotCollaterals.some(asset => BigInt(asset.balance) > 0n);
    if (hasSpotCollateral) warnings.add('Non-USDC Phoenix collateral is present. Per-position collateral and leverage are left unallocated; review full account-level collateral balances on Phoenix.');
    const positionId = (symbol: string) => `${accountId}:${symbol}`;
    const orderId = (symbol: string, id: string) => `${accountId}:${symbol}:order:${id}`;
    const accountPositions = new Map<string, PhoenixPosition>();
    const allExposure = new Set<string>();
    const priceFor = (symbol: string): number | null => {
      const p = prices.get(symbol);
      if (!p || Number(p.timestamp_ms) > now + 30_000 || now - Number(p.timestamp_ms) > MAX_PRICE_AGE_MS) {
        warnings.add(`A fresh Phoenix mark price is unavailable for ${symbol}; any exposure value uses entry price and PnL may be unavailable.`); return null;
      }
      return p.mark_price;
    };
    for (const p of a.positions) {
      const m = getMarket(p.symbol); const signedBase = units(p.basePositionLots, m);
      if (signedBase === 0) continue;
      if (accountPositions.has(p.symbol)) throw new PhoenixError('Phoenix returned conflicting positions for one subaccount and market.');
      allExposure.add(p.symbol);
      const baseSize = Math.abs(signedBase); const entryPrice = p.entryPriceUsd === undefined ? ticks(p.entryPriceTicks, m) : finite(Number(p.entryPriceUsd), 'entry price');
      if (entryPrice <= 0) throw new PhoenixError('Phoenix position entry price could not be verified.');
      const markRow = prices.get(p.symbol); const markPrice = priceFor(p.symbol); const valuationUpdatedAt = markPrice !== null && markRow ? new Date(Number(markRow.timestamp_ms)).toISOString() : undefined;
      const sizeUsd = finite(baseSize * (markPrice ?? entryPrice), 'notional exposure');
      const liq = a.margin?.positions[p.symbol]?.liquidationPrice;
      const position: PhoenixPosition = { id: positionId(p.symbol), protocol: 'Phoenix', accountId, subaccountIndex: a.subaccountIndex,
        marginMode, owner, valuationUpdatedAt, basePositionLotsRaw: (BigInt(p.basePositionLots) < 0n ? -BigInt(p.basePositionLots) : BigInt(p.basePositionLots)).toString(), baseLotsDecimals: m.baseLotsDecimals, market: `${p.symbol.replace(/-PERP$/, '')}/USD`, marketToken: m.marketPubkey, collateralToken: USDC,
        collateralSymbol: marginMode === 'cross' ? 'Shared collateral' : hasSpotCollateral ? 'Mixed collateral' : 'USDC', side: signedBase > 0 ? 'long' : 'short', baseSize,
        sizeUsd, sizeBasis: markPrice === null ? 'entry' : 'mark', collateralUsd: marginMode === 'isolated' && !hasSpotCollateral ? finite(Number(a.collateral) / 1_000_000, 'collateral') : null,
        entryPrice, markPrice, liquidationPrice: liq && Number(liq.ui) > 0 ? Number(liq.ui) : null,
        pnlUsd: markPrice === null ? null : finite((markPrice - entryPrice) * signedBase, 'gross PnL'), updatedAt, linkedOrderIds: [], managementUrl };
      positions.push(position); accountPositions.set(p.symbol, position);
    }
    const restingParents = new Set<string>();
    for (const group of a.orders) {
      const m = getMarket(group.symbol);
      for (const o of group.orders) {
        if (!liveStatus(o.status) || BigInt(o.sizeRemainingLots) === 0n) continue;
        const id = orderId(group.symbol, o.orderSequenceNumber); restingParents.add(`${group.symbol}:${o.orderSequenceNumber}`);
        const position = accountPositions.get(group.symbol);
        orders.push({ id, protocol: 'Phoenix', accountId, subaccountIndex: a.subaccountIndex,
          positionId: o.reduceOnly && position ? position.id : null, market: `${group.symbol.replace(/-PERP$/, '')}/USD`, marketToken: m.marketPubkey,
          collateralToken: USDC, side: o.side === 'bid' ? 'long' : 'short', kind: 'limit', triggerPrice: null,
          sizeUsd: finite(units(o.sizeRemainingLots, m) * Number(o.priceUsd), 'order notional'), ...nativeStatus(o.status), coverageVerified: true,
          orphaned: false, createdAt: null, reduceOnly: o.reduceOnly, fullPosition: false, parentOrderId: null,
          association: o.reduceOnly && position ? 'position' : 'unknown', reviewOnly: true, managementUrl });
      }
    }
    const seenTriggers = new Set<string>();
    const addTriggers = (symbol: string, group: RawTriggers) => {
      const m = getMarket(symbol); const present = accountPositions.get(symbol);
      const add = (row: TriggerRow, kind: 'take-profit' | 'stop-loss', conditional: boolean, key: string) => {
        if (!liveStatus(row.status)) return;
        const rawId = row[key as keyof TriggerRow];
        if (typeof rawId !== 'string' || !rawId) throw new PhoenixError('Phoenix trigger identifier could not be verified.');
        const id = `${accountId}:${symbol}:${kind}:${rawId}`;
        if (seenTriggers.has(id)) return; seenTriggers.add(id);
        const side = row.trigger.side === 'ask' ? 'long' as const : 'short' as const;
        const position = present?.side === side ? present : undefined;
        const parentSequence = row.trigger.attachedOrderSequenceNumber;
        const parentExists = parentSequence != null && restingParents.has(`${symbol}:${parentSequence}`);
        const orphaned = !allExposure.has(symbol) && !parentExists;
        let sizeUsd = position?.sizeUsd ?? 0;
        if (conditional) {
          // The API's fillable lots are an explicit ceiling. Percent-based
          // conditional coverage is deliberately not inferred from that ceiling.
          const fillable = row.trigger.fillableSizeLots;
          sizeUsd = row.trigger.usePercent || fillable === undefined ? 0 : finite(units(fillable, m) * (position?.markPrice ?? position?.entryPrice ?? ticks(row.trigger.triggerPriceTicks, m)), 'trigger notional');
          if (row.trigger.usePercent) warnings.add('Percentage-based Phoenix conditional order coverage requires native-venue review; it is not counted as verified full-size protection.');
        }
        orders.push({ id, protocol: 'Phoenix', accountId, subaccountIndex: a.subaccountIndex, positionId: position?.id ?? null,
          market: `${symbol.replace(/-PERP$/, '')}/USD`, marketToken: m.marketPubkey, collateralToken: USDC, side, kind,
          triggerPrice: ticks(row.trigger.triggerPriceTicks, m), sizeUsd, ...nativeStatus(row.status),
          coverageVerified: !conditional || (row.trigger.usePercent !== true && row.trigger.fillableSizeLots !== undefined),
          orphaned, createdAt: null, reduceOnly: true, fullPosition: !conditional, parentOrderId: parentExists ? orderId(symbol, parentSequence!) : null,
          association: position ? 'position' : parentExists ? 'parent-order' : orphaned ? 'unmatched' : 'unknown', reviewOnly: true, managementUrl });
        if (position) position.linkedOrderIds.push(id);
      };
      group.takeProfitTriggers.forEach(row => add(row, 'take-profit', false, 'takeProfitId'));
      group.stopLossTriggers.forEach(row => add(row, 'stop-loss', false, 'stopLossId'));
      group.conditionalTakeProfitTriggers.forEach(row => add(row, 'take-profit', true, 'conditionalTakeProfitId'));
      group.conditionalStopLossTriggers.forEach(row => add(row, 'stop-loss', true, 'conditionalStopLossId'));
    };
    // The API exposes triggers both on positions and in the market-level trigger
    // set. De-duplicate their stable IDs without losing triggers on flat markets.
    for (const p of a.positions) addTriggers(p.symbol, p);
    for (const group of a.triggers) addTriggers(group.symbol, group);
    const readAmount = (v: z.infer<typeof amount> | undefined) => v ? finite(Number(v.ui), 'margin value') : null;
    accounts.push({ id: accountId, subaccountIndex: a.subaccountIndex, marginMode,
      collateralUsd: finite(Number(a.collateral) / 1_000_000, 'collateral'), effectiveCollateralUsd: readAmount(a.margin?.effectiveCollateral),
      freeCollateralUsd: readAmount(a.margin?.withdrawableQuoteCollateral), unrealizedPnlUsd: readAmount(a.margin?.unrealizedPnl),
      health: a.margin?.riskState ?? null, positionCount: accountPositions.size, spotCollaterals: a.spotCollaterals.map(({ symbol, balance, decimals }) => ({ symbol, balance, decimals })) });
    if (a.marginError) warnings.add(`Phoenix margin estimates are unavailable for subaccount ${a.subaccountIndex}.`);
  }
  if (new Set(orders.map(o => o.id)).size !== orders.length) throw new PhoenixError('Phoenix returned ambiguous order identifiers.');
  if (orders.some(order => !order.statusVerified)) warnings.add('Some Phoenix order states are unrecognized. Those orders are retained for review; protection and executability are not established by their presence.');
  if (accounts.some(a => a.marginMode === 'cross') && positions.some(p => p.marginMode === 'cross')) warnings.add('Cross-margin collateral is shared at account level and is not allocated again to individual positions.');
  return { owner, network: 'mainnet-beta', source: 'indexed', protocol: 'Phoenix', positions, orders, accounts, updatedAt,
    slot: state.slot, warnings: [...warnings], capabilities: { read: true, close: false, cancel: false },
    managementUrl, programId: PHOENIX_PROGRAM, registered: accounts.length > 0 };
}

export interface PhoenixReadOptions { fetchImpl?: typeof fetch; timeoutMs?: number; now?: number }
export async function readPhoenixWorkspace(ownerInput: string, network: Network, options: PhoenixReadOptions = {}): Promise<PhoenixWorkspace> {
  if (network !== 'mainnet-beta') throw new PhoenixError('Phoenix and Solflare Perps use the mainnet Phoenix API. A public devnet deployment is not configured; no mainnet data was substituted.', 501);
  let owner: string;
  try { owner = new PublicKey(ownerInput).toBase58(); } catch { throw new PhoenixError('Enter a valid Solana owner address.', 400); }
  const fetcher = options.fetchImpl ?? fetch;
  const get = async (route: string): Promise<unknown> => {
    let response: Response;
    try { response = await fetcher(`${PHOENIX_API}${route}`, { method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(Math.max(100, Math.min(options.timeoutMs ?? 12_000, 20_000))) }); }
    catch { throw new PhoenixError('Phoenix could not be reached. Its portfolio was not verified; refresh to try again.'); }
    if (!response.ok) throw new PhoenixError(response.status === 429 ? 'Phoenix rate-limited this scan. Wait before refreshing; its portfolio was not verified.' : `Phoenix returned HTTP ${response.status}; its portfolio was not verified.`, response.status === 429 ? 429 : 502);
    const body = await response.text();
    if (body.length > 8_000_000) throw new PhoenixError('Phoenix response exceeded the supported snapshot size. The scan is incomplete.');
    try { return JSON.parse(body); } catch { throw new PhoenixError('Phoenix returned an unreadable snapshot. Its portfolio was not verified.'); }
  };
  const [state, exchange, stats] = await Promise.all([
    get(`/v1/trader/state/${encodeURIComponent(owner)}?traderPdaIndex=0`), get('/v1/exchange/snapshot'),
    get('/v1/markets/stats/latest').catch(() => null),
  ]);
  return normalizePhoenixWorkspace(owner, state, exchange, stats, options.now);
}
