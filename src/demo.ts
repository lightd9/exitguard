import type { Portfolio } from './types.js';

export const DEMO_OWNER = 'Demo wallet';
export function makeDemoPortfolio(): Portfolio {
  const now = new Date().toISOString();
  return {
    owner: DEMO_OWNER, source: 'demo', network: 'demo', protocol: 'GMTrade', slot: null, updatedAt: now,
    warnings: [],
    positions: [
      { id: 'demo-sol', market: 'SOL / USD', marketToken: 'demo-sol-market', collateralToken: 'demo-usdc', collateralSymbol: 'USDC', side: 'long', sizeUsd: 12480, collateralUsd: 2496, entryPrice: 142.8, markPrice: 148.32, liquidationPrice: 116.54, pnlUsd: 482.42, updatedAt: now, linkedOrderIds: ['demo-sol-tp', 'demo-sol-sl'] },
      { id: 'demo-btc', market: 'BTC / USD', marketToken: 'demo-btc-market', collateralToken: 'demo-usdc', collateralSymbol: 'USDC', side: 'short', sizeUsd: 8600, collateralUsd: 2150, entryPrice: 97420, markPrice: 96984, liquidationPrice: 120840, pnlUsd: 38.49, updatedAt: now, linkedOrderIds: ['demo-btc-tp'] },
      { id: 'demo-eth', market: 'ETH / USD', marketToken: 'demo-eth-market', collateralToken: 'demo-usdc', collateralSymbol: 'USDC', side: 'long', sizeUsd: 4320, collateralUsd: 1440, entryPrice: 3412.5, markPrice: 3388.42, liquidationPrice: 2362.4, pnlUsd: -30.48, updatedAt: now, linkedOrderIds: [] },
    ],
    orders: [
      { id: 'demo-sol-tp', positionId: 'demo-sol', market: 'SOL / USD', marketToken: 'demo-sol-market', collateralToken: 'demo-usdc', side: 'long', kind: 'take-profit', triggerPrice: 165, sizeUsd: 12480, status: 'active', orphaned: false, createdAt: now },
      { id: 'demo-sol-sl', positionId: 'demo-sol', market: 'SOL / USD', marketToken: 'demo-sol-market', collateralToken: 'demo-usdc', side: 'long', kind: 'stop-loss', triggerPrice: 132, sizeUsd: 12480, status: 'active', orphaned: false, createdAt: now },
      { id: 'demo-btc-tp', positionId: 'demo-btc', market: 'BTC / USD', marketToken: 'demo-btc-market', collateralToken: 'demo-usdc', side: 'short', kind: 'take-profit', triggerPrice: 92000, sizeUsd: 8600, status: 'active', orphaned: false, createdAt: now },
      { id: 'demo-orphan-tp', positionId: 'demo-old-sol', market: 'SOL / USD', marketToken: 'demo-sol-market', collateralToken: 'demo-sol', side: 'short', kind: 'take-profit', triggerPrice: 129, sizeUsd: 2400, status: 'active', orphaned: true, createdAt: now },
      { id: 'demo-orphan-sl', positionId: 'demo-old-sol', market: 'SOL / USD', marketToken: 'demo-sol-market', collateralToken: 'demo-sol', side: 'short', kind: 'stop-loss', triggerPrice: 158, sizeUsd: 2400, status: 'active', orphaned: true, createdAt: now },
    ],
  };
}
