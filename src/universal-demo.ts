import { makeDemoPortfolio } from './demo';
import type { Portfolio } from './types';
import type { ExposureAccountInput, IntegrationState, ManagedOrder, ManagedPosition, UnifiedSnapshot } from './universal-types';
import { withProtection } from './portfolio-health';

export function makeUniversalDemo(base: Portfolio = makeDemoPortfolio()): UnifiedSnapshot {
  if (base.source !== 'demo' || base.network !== 'demo') throw new Error('The universal demo requires a sample portfolio.');
  const updatedAt = new Date().toISOString();
  const gmUrl = '/app?mode=demo';
  const phoenixUrl = 'https://www.phoenix.trade/';
  // Rebuild the sample observation as one coherent point in time. The demo
  // controller can retain a prior sample after a reload, while exposure
  // freshness checks must not turn that static sample into missing data.
  const positions: ManagedPosition[] = base.positions.map(position => ({ ...position, updatedAt, valuationUpdatedAt: updatedAt, id: `gmtrade:${position.id}`, nativeId: position.id,
    accountId: position.id, protocolId: 'gmtrade', marginMode: 'isolated', venueLabel: 'GMTrade', manageUrl: gmUrl, protection: 'unknown', linkedOrderIds: position.linkedOrderIds.map(id => `gmtrade:${id}`) }));
  const orders: ManagedOrder[] = base.orders.map(order => ({ ...order, createdAt: updatedAt, id: `gmtrade:${order.id}`, nativeId: order.id, positionId: order.positionId ? `gmtrade:${order.positionId}` : null,
    accountId: order.positionId ?? 'demo-gmtrade', protocolId: 'gmtrade', association: order.orphaned ? 'unmatched' : 'matched', reduceOnly: null, manageUrl: gmUrl }));
  positions.push({ id: 'phoenix:demo-sol', nativeId: 'demo-sol', protocolId: 'phoenix', owner: 'Demo wallet', marginMode: 'cross', subaccountIndex: 0, accountId: 'demo-phoenix-cross', venueLabel: 'Phoenix / Solflare',
    market: 'SOL/USD', marketToken: 'phoenix-sol', collateralToken: 'demo-usdc', collateralSymbol: 'USDC', side: 'short', sizeUsd: 5800, collateralUsd: 1450,
    baseSize: 5800 / 148.32, sizeBasis: 'mark', valuationUpdatedAt: updatedAt, entryPrice: 151, markPrice: 148.32, liquidationPrice: 179, pnlUsd: 102.94, updatedAt, linkedOrderIds: ['phoenix:demo-sol-stop'], manageUrl: phoenixUrl, protection: 'unknown' },
  { id: 'phoenix:demo-eth', nativeId: 'demo-eth', protocolId: 'phoenix', owner: 'Demo wallet', marginMode: 'isolated', subaccountIndex: 1, accountId: 'demo-phoenix-isolated', venueLabel: 'Phoenix / Solflare',
    market: 'ETH/USD', marketToken: 'phoenix-eth', collateralToken: 'demo-usdc', collateralSymbol: 'USDC', side: 'long', sizeUsd: 3200, collateralUsd: 800,
    baseSize: 3200 / 3388.42, sizeBasis: 'mark', valuationUpdatedAt: updatedAt, entryPrice: 3380, markPrice: 3388.42, liquidationPrice: 2700, pnlUsd: 7.97, updatedAt, linkedOrderIds: ['phoenix:demo-eth-stop'], manageUrl: phoenixUrl, protection: 'unknown' });
  const exposureAccounts: ExposureAccountInput[] = positions.filter(position => position.protocolId === 'gmtrade' && position.marginMode === 'isolated').map(position => ({ protocolId: 'gmtrade', owner: 'Demo wallet', accountId: position.accountId, marginMode: 'isolated', updatedAt, collateralSymbol: position.collateralSymbol, collateralUsd: position.collateralUsd, collateralComplete: position.collateralUsd !== null, positionsComplete: true }));
  exposureAccounts.push({ protocolId: 'phoenix', owner: 'Demo wallet', accountId: 'demo-phoenix-cross', subaccountIndex: 0, marginMode: 'cross', updatedAt, collateralSymbol: 'USDC', collateralUsd: 1450, collateralComplete: true, positionsComplete: true });
  exposureAccounts.push({ protocolId: 'phoenix', owner: 'Demo wallet', accountId: 'demo-phoenix-isolated', subaccountIndex: 1, marginMode: 'isolated', updatedAt, collateralSymbol: 'USDC', collateralUsd: 800, collateralComplete: true, positionsComplete: true });
  const phoenixOrder = (id: string, positionId: string | null, market: string, marketToken: string, accountId: string, side: 'long' | 'short', sizeUsd: number, triggerPrice: number, association: ManagedOrder['association']): ManagedOrder => ({
    id, nativeId: id, positionId, market, marketToken, accountId, side, sizeUsd, triggerPrice, protocolId: 'phoenix', kind: 'stop-loss', collateralToken: 'demo-usdc', status: 'active',
    orphaned: association === 'unmatched', association, reduceOnly: true, fullPosition: false, parentOrderId: null, marginMode: accountId.includes('cross') ? 'cross' : 'isolated', createdAt: updatedAt, manageUrl: phoenixUrl });
  orders.push(phoenixOrder('phoenix:demo-sol-stop', 'phoenix:demo-sol', 'SOL/USD', 'phoenix-sol', 'demo-phoenix-cross', 'short', 2900, 161, 'matched'),
    phoenixOrder('phoenix:demo-eth-stop', 'phoenix:demo-eth', 'ETH/USD', 'phoenix-eth', 'demo-phoenix-isolated', 'long', 3200, 3100, 'matched'),
    phoenixOrder('phoenix:demo-loose-btc', null, 'BTC/USD', 'phoenix-btc', 'demo-phoenix-flat', 'long', 1000, 89000, 'unmatched'));
  const integration = (protocolId: IntegrationState['protocolId'], name: string, manageUrl: string): IntegrationState => ({ protocolId, name,
    apps: protocolId === 'gmtrade' ? ['gmtrade'] : ['phoenix', 'solflare'], status: 'ready', source: 'demo', positionsAvailable: true, ordersAvailable: true,
    updatedAt, slot: null, message: 'Sample account data for exploring the workspace. No live position or order is changed.', warnings: [],
    capabilities: { read: true, close: protocolId === 'gmtrade', cancel: protocolId === 'gmtrade', editProtection: false }, manageUrl });
  return withProtection({ owner: 'Demo wallet', network: 'demo', source: 'demo', positions, orders, exposureAccounts, accountDiscovery: 'complete',
    integrations: [integration('gmtrade', 'GMTrade', gmUrl), integration('phoenix', 'Phoenix', phoenixUrl)], updatedAt });
}
