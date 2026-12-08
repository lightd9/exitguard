import type { Network, Portfolio } from '../src/types.js';
import type { ExposureAccountInput, IntegrationState, ManagedOrder, ManagedPosition, UnifiedSnapshot } from '../src/universal-types.js';
import { withProtection } from '../src/portfolio-health.js';
import { readPortfolio } from './protocol.js';
import { verifiedConnection } from './network.js';
import { PhoenixError, readPhoenixWorkspace, type PhoenixWorkspace } from './phoenix.js';

const nativeGmtradeUrl = (owner: string, network: Network, position?: string) => `/app?view=positions&network=${network}&owner=${encodeURIComponent(owner)}${position ? `&position=${encodeURIComponent(position)}` : ''}`;
const safeError = (error: unknown) => (error instanceof Error ? error.message : 'This integration could not be read.').replace(/https?:\/\/[^\s)'"<>]+/g, '[upstream endpoint]');

export function mapGmtradePortfolio(portfolio: Portfolio): { positions: ManagedPosition[]; orders: ManagedOrder[]; integration: IntegrationState } {
  if (portfolio.source !== 'onchain' || portfolio.network === 'demo') throw new Error('A live GMTrade scan must contain real cluster-specific account data.');
  const { owner, network } = portfolio;
  const positions: ManagedPosition[] = portfolio.positions.map(position => ({ ...position, id: `gmtrade:${position.id}`, nativeId: position.id,
    accountId: position.accountId ?? position.id, protocolId: 'gmtrade', owner: position.owner ?? owner, venueLabel: 'GMTrade', manageUrl: nativeGmtradeUrl(owner, network, position.id),
    protection: 'unknown', linkedOrderIds: position.linkedOrderIds.map(id => `gmtrade:${id}`) }));
  const orders: ManagedOrder[] = portfolio.orders.map(order => {
    const position = portfolio.positions.find(p => p.id === order.positionId && p.sizeUsd > 0 && p.side === order.side);
    return { ...order, id: `gmtrade:${order.id}`, nativeId: order.id, protocolId: 'gmtrade', accountId: order.positionId ?? owner,
      positionId: order.positionId ? `gmtrade:${order.positionId}` : null, association: position ? 'matched' : order.orphaned ? 'unmatched' : 'unknown',
      reduceOnly: null, manageUrl: nativeGmtradeUrl(owner, network, position?.id) };
  });
  return { positions, orders, integration: { protocolId: 'gmtrade', name: 'GMTrade', apps: ['gmtrade'], status: 'ready', source: 'onchain', positionsAvailable: true, ordersAvailable: true,
    updatedAt: portfolio.updatedAt, slot: portfolio.slot, message: 'On-chain positions and orders read. Review exits and cleanup here with owner approval.',
    warnings: portfolio.warnings, capabilities: { read: true, close: true, cancel: true, editProtection: true, partialReduce: true, fixedSizeProtection: true }, manageUrl: nativeGmtradeUrl(owner, network) } };
}

export function mapPhoenixPortfolio(portfolio: PhoenixWorkspace): { positions: ManagedPosition[]; orders: ManagedOrder[]; exposureAccounts: ExposureAccountInput[]; integration: IntegrationState } {
  const positions: ManagedPosition[] = portfolio.positions.map(position => ({ ...position, nativeId: position.id, protocolId: 'phoenix',
    venueLabel: 'Phoenix / Solflare', manageUrl: position.managementUrl, protection: 'unknown' }));
  const exposureAccounts: ExposureAccountInput[] = portfolio.accounts.map(account => ({ protocolId: 'phoenix', owner: portfolio.owner, accountId: account.id,
    subaccountIndex: account.subaccountIndex, marginMode: account.marginMode, updatedAt: portfolio.updatedAt, collateralSymbol: 'USDC', collateralUsd: account.collateralUsd,
    collateralComplete: account.spotCollaterals.length === 0, freeMarginUsd: account.freeCollateralUsd, health: account.health,
    metricsComplete: account.health !== null && account.freeCollateralUsd !== null, positionsComplete: true, spotCollaterals: account.spotCollaterals }));
  const orders: ManagedOrder[] = portfolio.orders.map(order => ({ ...order, nativeId: order.id, protocolId: 'phoenix',
    marginMode: order.subaccountIndex === 0 ? 'cross' : 'isolated',
    association: order.association === 'position' ? 'matched' : order.association === 'unmatched' ? 'unmatched' : 'unknown', manageUrl: order.managementUrl }));
  return { positions, orders, exposureAccounts, integration: { protocolId: 'phoenix', name: 'Phoenix', apps: ['phoenix', 'solflare'], status: 'ready', source: 'indexer',
    positionsAvailable: true, ordersAvailable: true, updatedAt: portfolio.updatedAt, slot: portfolio.slot,
    message: portfolio.registered ? 'Phoenix and Solflare Perps accounts are read together. Trading and protection changes open the native venue.' : 'No registered Phoenix account was found for this owner in trader index 0. No positions or orders were returned.',
    warnings: portfolio.warnings, capabilities: { read: true, close: false, cancel: false, editProtection: false }, manageUrl: portfolio.managementUrl } };
}

export interface WorkspaceReaders {
  gmtrade: (owner: string, network: Network) => Promise<Portfolio>;
  phoenix: (owner: string, network: Network) => Promise<PhoenixWorkspace>;
}
const readers: WorkspaceReaders = {
  gmtrade: async (owner, network) => { await verifiedConnection(network); return readPortfolio(owner, network); },
  phoenix: readPhoenixWorkspace,
};

export async function readUnifiedWorkspace(owner: string, network: Network, source: WorkspaceReaders = readers): Promise<UnifiedSnapshot> {
  const [gmtrade, phoenix] = await Promise.allSettled([source.gmtrade(owner, network), source.phoenix(owner, network)]);
  const positions: ManagedPosition[] = []; const orders: ManagedOrder[] = []; const integrations: IntegrationState[] = []; const exposureAccounts: ExposureAccountInput[] = [];
  if (gmtrade.status === 'fulfilled') {
    if (gmtrade.value.owner !== owner || gmtrade.value.network !== network) throw new Error('The GMTrade snapshot does not match the requested owner and network.');
    const mapped = mapGmtradePortfolio(gmtrade.value); positions.push(...mapped.positions); orders.push(...mapped.orders); integrations.push(mapped.integration);
    for (const position of mapped.positions) if (position.marginMode === 'isolated') exposureAccounts.push({ protocolId: 'gmtrade', owner, accountId: position.accountId, marginMode: 'isolated', updatedAt: position.updatedAt, collateralSymbol: position.collateralSymbol, collateralUsd: position.collateralUsd, collateralComplete: position.collateralUsd !== null, positionsComplete: true });
  } else integrations.push({ protocolId: 'gmtrade', name: 'GMTrade', apps: ['gmtrade'], status: 'unavailable', source: null, positionsAvailable: false, ordersAvailable: false,
    updatedAt: null, slot: null, message: safeError(gmtrade.reason), warnings: [], capabilities: { read: false, close: false, cancel: false, editProtection: false }, manageUrl: nativeGmtradeUrl(owner, network) });
  if (phoenix.status === 'fulfilled') {
    if (phoenix.value.owner !== owner || phoenix.value.network !== network) throw new Error('The Phoenix snapshot does not match the requested owner and network.');
    const mapped = mapPhoenixPortfolio(phoenix.value); positions.push(...mapped.positions); orders.push(...mapped.orders); integrations.push(mapped.integration); exposureAccounts.push(...mapped.exposureAccounts);
  } else integrations.push({ protocolId: 'phoenix', name: 'Phoenix', apps: ['phoenix', 'solflare'], status: phoenix.reason instanceof PhoenixError && phoenix.reason.status === 501 ? 'unsupported' : 'unavailable',
    source: null, positionsAvailable: false, ordersAvailable: false, updatedAt: null, slot: null, message: safeError(phoenix.reason), warnings: [],
    capabilities: { read: false, close: false, cancel: false, editProtection: false }, manageUrl: 'https://www.phoenix.trade/' });
  if (new Set(positions.map(position => position.id)).size !== positions.length || new Set(orders.map(order => order.id)).size !== orders.length) throw new Error('Duplicate position or order identities were returned. The combined scan was not accepted.');
  return withProtection({ owner, network, source: 'live', positions, orders, integrations, exposureAccounts, accountDiscovery: integrations.every(item => item.status === 'ready' && item.positionsAvailable) ? 'complete' : integrations.some(item => item.positionsAvailable) ? 'partial' : 'unknown', updatedAt: new Date().toISOString() });
}
