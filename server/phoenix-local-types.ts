/** Local Phoenix contract. Values come from LiteSVM accounts, never public-network balances. */
export interface LocalPhoenixPosition {
  id: string;
  market: string;
  symbol: string;
  side: 'long' | 'short';
  marginMode: 'cross' | 'isolated';
  accountId: string;
  subaccountIndex: number;
  assetId: number;
  baseQuantity: number;
  baseLots: string;
  /** A native lot is the minimum supported reduction unit. */
  baseLotDecimals?: number;
  tickSizeUsd?: string;
  sizeUsd: number;
  collateralUsd: number | null;
  entryPrice: number;
  markPrice: number;
  pnlUsd: number;
  linkedOrderIds: string[];
  protection: 'protected' | 'unprotected';
}

export interface LocalPhoenixOrder {
  id: string;
  market: string;
  symbol: string;
  side: 'long' | 'short';
  marginMode: 'cross' | 'isolated';
  accountId: string;
  subaccountIndex: number;
  assetId: number;
  positionId: string | null;
  kind: 'stop-loss' | 'take-profit';
  triggerPrice: number;
  executionPrice: number;
  baseQuantity: number;
  sizeUsd: number;
  status: 'active';
  reduceOnly: true;
  fullPosition: boolean;
  nativeAccount: string;
  nativeIndex: number;
  baseLots?: string;
  sizing?: 'full-position' | 'fixed' | 'percentage';
  sizePercent?: number;
  parentId?: string;
  executionStyle?: 'ioc' | 'limit';
  triggerPriceSource?: 'Phoenix composite mark';
  positionSequenceNumber?: number;
}

export interface LocalPhoenixSnapshot {
  owner: string;
  network: 'localnet';
  runtime: 'litesvm';
  programId: string;
  slot: number;
  revision: number;
  updatedAt: string;
  positions: LocalPhoenixPosition[];
  orders: LocalPhoenixOrder[];
  accounts: Array<{ id: string; subaccountIndex: number; marginMode: 'cross' | 'isolated'; collateralUsd: number }>;
}

export interface LocalPhoenixStatus {
  ready: boolean;
  network: 'localnet';
  runtime: 'litesvm';
  owner: string;
  programId: string;
  markets: string[];
  capabilities: { read: true; close: true; cancel: true; partialReduce: true; protectionManagement: true; fixedSizeProtection: true; publicNetworkWrites: false; nativeLocalExecution: true };
  message?: string;
}

export interface LocalPhoenixPrepareRequest {
  action: 'close' | 'cancel' | 'reduce' | 'protection';
  positionId?: string;
  orderIds?: string[];
  venue?: 'phoenix' | 'solflare';
  slippageBps?: number;
  /** Required for new management actions. Signed native lots bind size and side. */
  expectedBaseLots?: string;
  reduction?: { percentageBps?: number; baseLots?: string };
  protection?: { changes: LocalPhoenixProtectionChange[]; cancelOrderIds?: string[] };
}

export interface LocalPhoenixProtectionChange {
  kind: 'stop-loss' | 'take-profit';
  orderId?: string;
  triggerPrice: string;
  executionPrice?: string;
  sizing: 'full-position' | 'fixed';
  baseLots?: string;
  executionStyle?: 'ioc' | 'limit';
}
export interface LocalPhoenixProtectionReview {
  removedOrderIds: string[];
  addedOrders: Array<LocalPhoenixProtectionChange & { triggerPriceTicks: string; executionPriceTicks: string }>;
  priceSource: 'Phoenix composite mark';
  atomic: true;
  breakEven: 'Entry price only; excludes fees, funding and slippage; no guaranteed fill';
}
export interface LocalPhoenixReductionReview {
  requestedBaseLots: string;
  expectedRemainingBaseLots: string;
  requestedPercentageBps?: number;
  estimatedTradingPnlUsd: number;
  knownTradingFeesUsd: null;
  collateralWithdrawalUsd: null;
}

export interface LocalPhoenixPrepared {
  id: string;
  network: 'localnet';
  runtime: 'litesvm';
  messageHash: string;
  transactionBase64: string;
  expiresAt: string;
  summary: {
    action: LocalPhoenixPrepareRequest['action'];
    targetIds: string[];
    market: string;
    marginMode: 'cross' | 'isolated';
    reduceOnly: true;
    before: LocalPhoenixSnapshot;
    expectedAfter: { positionIdsRemoved: string[]; orderIdsRemoved: string[] };
    simulation: { ok: true; logs: string[]; computeUnits: number };
    reduction?: LocalPhoenixReductionReview;
    protection?: LocalPhoenixProtectionReview;
  };
}

export interface LocalPhoenixReceipt {
  id: string;
  network: 'localnet';
  runtime: 'litesvm';
  action: LocalPhoenixPrepareRequest['action'];
  targetIds: string[];
  signature: string;
  programId: string;
  messageHash: string;
  logs: string[];
  computeUnits: number;
  before: LocalPhoenixSnapshot;
  after: LocalPhoenixSnapshot;
  verified: boolean;
  createdAt: string;
  phases?: Array<'submitted' | 'accepted' | 'filled' | 'partially-filled' | 'verified' | 'needs-review'>;
  reduction?: LocalPhoenixReductionReview & { actualBaseLots: string; remainingBaseLots: string; fillStatus: 'filled' | 'partially-filled' | 'pending' };
  protection?: LocalPhoenixProtectionReview;
}

export interface LocalPhoenixSubmitted {
  signature: string;
  receipt: LocalPhoenixReceipt;
  workspace: LocalPhoenixSnapshot;
}
