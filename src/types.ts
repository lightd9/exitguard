export type Network = 'mainnet-beta' | 'devnet';
export type PositionSide = 'long' | 'short';
export type OrderKind = 'stop-loss' | 'take-profit' | 'limit' | 'market' | 'other';

export interface Position {
  id: string;
  market: string;
  marketToken: string;
  collateralToken: string;
  collateralSymbol: string;
  side: PositionSide;
  sizeUsd: number;
  collateralUsd: number | null;
  entryPrice: number | null;
  markPrice: number | null;
  liquidationPrice: number | null;
  pnlUsd: number | null;
  updatedAt: string;
  linkedOrderIds: string[];
  /** Exact GMTrade native USD20/base-token units; never convert these through JS float for signing. */
  sizeUsdRaw?: string; sizeInTokensRaw?: string; sizeDecimals?: number; indexDecimals?: number;
  collateralAmountRaw?: string; owner?: string; accountId?: string; marginMode?: 'cross' | 'isolated';
  updatedSlot?: string; protectionRevision?: string; minPositionSizeUsdRaw?: string;

}

export interface Order {
  id: string;
  positionId: string | null;
  market: string;
  marketToken: string;
  collateralToken: string | null;
  side: PositionSide;
  kind: OrderKind;
  triggerPrice: number | null;
  sizeUsd: number;
  status: 'active' | 'frozen';
  sizeUsdRaw?: string; triggerPriceRaw?: string; acceptablePrice?: number | null; acceptablePriceRaw?: string; revision?: string; sizing?: 'fixed';
  orphaned: boolean;
  createdAt: string | null;
}

export interface Portfolio {
  owner: string;
  network: Network | 'demo';
  source: 'onchain' | 'demo';
  protocol: 'GMTrade';
  positions: Position[];
  orders: Order[];
  updatedAt: string;
  slot: number | null;
  warnings: string[];
}

export interface PrepareActionInput {
  owner: string;
  kind: 'close' | 'cancel' | 'reduce' | 'protect';
  targetId: string;
  slippageBps?: number;
  network?: Network;
  minContextSlot?: number;
  expectedPosition?: GmPositionReview;
  reduction?: { bps?: number; sizeUsdRaw?: string; acknowledgeNativeFullClose?: boolean };
  protection?: { operation: 'add' | 'update' | 'cancel'; kind: 'stop-loss' | 'take-profit'; orderId?: string;
    triggerPrice?: string; acceptablePrice?: string; sizeUsdRaw?: string; expectedOrderRevision?: string };

}

export interface PreparedAction {
  id: string;
  /** Server authorization for this exact simulated transaction across function instances. */
  planToken?: string;
  kind: 'close' | 'cancel' | 'reduce' | 'protect';
  targetId: string;
  owner: string;
  network: Network;
  requiresSetup: boolean;
  transactionBase64: string;
  transactions?: Array<{
    transactionBase64: string;
    blockhash: string;
    lastValidBlockHeight: number;
    role: 'setup' | 'action';
  }>;
  blockhash: string;
  lastValidBlockHeight: number;
  requestAddress: string | null;
  simulation: { phase: 'setup' | 'action'; ok: boolean; unitsConsumed: number | null; logs: string[]; error: string | null };
  warnings: string[];
  expiresAt: string;
  management?: GmManagementPreview;
  reviewedInput?: PrepareActionInput;
}

export interface ProtocolStatus {
  protocol: 'GMTrade';
  programId: string;
  sdkVersion: string;
  network: Network;
  rpcConfigured: boolean;
  capabilities: { read: boolean; close: boolean; cancel: boolean; partialReduce?: boolean; protectionAdd?: boolean; protectionUpdate?: boolean; protectionCancel?: boolean; fullRemainingProtection?: boolean };
  message: string;
}

export interface SignatureStatus {
  signature: string;
  status: 'not-found' | 'processed' | 'confirmed' | 'finalized' | 'failed';
  error: string | null;
  slot: number | null;
  executionComplete: false;
}

export interface GmPositionReview {
  sizeUsdRaw: string; side: PositionSide; updatedSlot: string; marketToken: string; collateralToken: string;
  protectionRevision: string;
}
export interface GmManagementPreview {
  positionId: string; side: PositionSide; accountId: string; marginMode: 'isolated'; sizeUnit: 'USD20';
  initialSizeUsdRaw: string; requestedSizeUsdRaw: string; expectedRemainingSizeUsdRaw: string;
  triggerPrice?: string; triggerPriceRaw?: string; acceptablePrice?: string; acceptablePriceRaw?: string; orderId?: string; operation: 'reduce' | 'add' | 'update' | 'cancel';
  orderKind?: 'stop-loss' | 'take-profit'; estimatedTradingPnlUsd: number | null;
  feesUsd: null; collateralWithdrawalRaw: '0'; priceSource: string; nativeMayCloseFully: boolean;
}
