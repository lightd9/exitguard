import type { Network, Position, Order } from './types.js';
import type { WalletOption } from './ui-model.js';

export type ProtocolId = 'gmtrade' | 'phoenix';
export type VenueId = ProtocolId | 'solflare';
export type WorkspaceMode = 'demo' | 'live';

export interface ManagedPosition extends Omit<Position, 'marginMode' | 'accountId'> {
  protocolId: ProtocolId;
  nativeId: string;
  accountId: string;
  venueLabel: string;
  manageUrl: string;
  protection: 'protected' | 'partial' | 'unprotected' | 'unknown';
  marginMode?: 'cross' | 'isolated';
  owner?: string;
  subaccountIndex?: number;
  baseSize?: number;
  sizeBasis?: 'mark' | 'entry';
  valuationUpdatedAt?: string;
  basePositionLotsRaw?: string;
  baseLotsDecimals?: number;
  sizeInTokensRaw?: string;
  indexDecimals?: number;
}

export interface ExposureCollateralInput {
  symbol: string;
  balance: string;
  decimals: number;
  priceUsd?: number;
  priceUpdatedAt?: string;
}
export interface ExposureAccountInput {
  protocolId: ProtocolId | 'solflare';
  owner?: string;
  accountId: string;
  subaccountIndex?: number;
  marginMode?: 'cross' | 'isolated';
  updatedAt?: string;
  collateralSymbol?: string;
  collateralUsd?: number | null;
  collateralComplete?: boolean;
  equityUsd?: number | null;
  freeMarginUsd?: number | null;
  health?: string | null;
  metricsComplete?: boolean;
  positionsComplete?: boolean;
  spotCollaterals?: ExposureCollateralInput[];
}

export interface ManagedOrder extends Order {
  protocolId: ProtocolId;
  nativeId: string;
  accountId: string;
  association: 'matched' | 'unmatched' | 'unknown';
  reduceOnly: boolean | null;
  fullPosition?: boolean;
  parentOrderId?: string | null;
  marginMode?: 'cross' | 'isolated';
  manageUrl: string;
  rawStatus?: string;
  statusVerified?: boolean;
  coverageVerified?: boolean;
}

export interface IntegrationState {
  protocolId: ProtocolId;
  name: string;
  apps: VenueId[];
  status: 'ready' | 'unsupported' | 'unavailable' | 'not-scanned';
  source: 'onchain' | 'indexer' | 'demo' | null;
  positionsAvailable: boolean;
  ordersAvailable: boolean;
  updatedAt: string | null;
  slot: number | null;
  message: string;
  warnings: string[];
  capabilities: { read: boolean; close: boolean; cancel: boolean; editProtection: boolean; partialReduce?: boolean; fixedSizeProtection?: boolean };
  manageUrl: string;
}

export interface UnifiedSnapshot {
  owner: string;
  network: Network | 'demo';
  source: WorkspaceMode;
  positions: ManagedPosition[];
  orders: ManagedOrder[];
  integrations: IntegrationState[];
  updatedAt: string;
  exposureAccounts?: ExposureAccountInput[];
  accountDiscovery?: 'complete' | 'partial' | 'unknown';
}

export interface HealthFinding {
  id: string;
  kind: 'loose-order' | 'missing-stop' | 'partial-stop' | 'oversized-stop' | 'frozen-order' | 'data-gap' | 'concentration';
  severity: 'warning' | 'review' | 'info';
  title: string;
  detail: string;
  protocolId?: ProtocolId;
  positionId?: string;
  orderIds: string[];
  actionLabel: string;
  actionUrl: string;
}

export interface UniversalController {
  mode: WorkspaceMode;
  network: Network;
  owner: string | null;
  walletName: string | null;
  hostedDemo: boolean;
  walletOptions: WalletOption[];
  snapshot: UnifiedSnapshot | null;
  findings: HealthFinding[];
  integrations: IntegrationState[];
  loading: boolean;
  error: string | null;
  setMode(mode: WorkspaceMode): void;
  setNetwork(network: Network): void;
  watchAddress(address: string): Promise<void>;
  connectWallet(walletId?: string): Promise<void>;
  disconnectWallet(): Promise<void>;
  refresh(): Promise<void>;
  clearError(): void;
}
