export type ViewMode = 'demo' | 'live';
export type WorkflowPhase = 'idle' | 'review' | 'signing' | 'submitted' | 'waiting' | 'cleanup' | 'verifying' | 'complete' | 'error';
export type StepState = 'pending' | 'active' | 'done' | 'error';

export interface UiPosition {
  id: string; market: string; symbol: string; side: 'long' | 'short';
  sizeUsd: number; collateralUsd: number | null; entryPrice: number | null; markPrice: number | null;
  liquidationPrice: number | null; pnlUsd: number | null; protection: 'protected' | 'partial' | 'unprotected';
  orderCount: number;
}
export interface UiOrder {
  id: string; positionId: string | null; market: string; side: 'long' | 'short';
  kind: string; triggerPrice: number | null; sizeUsd: number; orphan: boolean;
}
export interface WorkflowStep {
  id: string; title: string; detail: string; state: StepState; signature?: string;
}
export interface UiReceipt {
  id: string; market: string; closedSizeUsd: number; canceledOrders: number;
  /** Absent reviewed orders, regardless of who removed them. Its presence
   * distinguishes confirmed cancellation counts from legacy removal totals. */
  reviewedOrdersRemoved?: number;
  remainingSizeUsd: number; remainingOrders: number; createdAt: string; demo: boolean;
  signatures: string[]; network?: Network | 'demo';
}
export interface WalletOption { id: string; name: string; icon?: string; }
export interface ExitGuardController {
  prepareManagement: (input: import('./gm-management.js').GmManagementInput) => Promise<import('./types.js').PreparedAction>;
  executeManagement: (input: import('./gm-management.js').GmManagementInput) => Promise<import('./gm-management.js').GmManagementReceipt>;
  resumeManagement: () => Promise<import('./gm-management.js').GmManagementReceipt | null>;
  managementPending: import('./gm-management.js').GmManagementJournal | null;
  managementJournal: import('./gm-management.js').GmManagementJournal | null;
  managementPhase: import('./gm-management.js').GmManagementPhase;
  managementBusy: boolean;
  /** The verified GMTrade slice also powers the universal workspace. */
  portfolio: Portfolio | null;
  mode: ViewMode; setMode: (mode: ViewMode) => void;
  network: Network; setNetwork: (network: Network) => void; workflowNetwork: Network | 'demo';
  positions: UiPosition[]; orders: UiOrder[]; selectedId: string | null;
  selectPosition: (id: string) => void; selected: UiPosition | null;
  owner: string | null; walletName: string | null; hostedDemo: boolean; walletOptions: WalletOption[];
  walletSigningUnavailableReason?: string | null;
  connectWallet: (walletId?: string) => Promise<void>; disconnectWallet: () => Promise<void>;
  watchAddress: (address: string) => Promise<void>; canSign: boolean;
  refresh: () => Promise<void>; loading: boolean; error: string | null; clearError: () => void;
  phase: WorkflowPhase; workflowMessage?: string | null; steps: WorkflowStep[]; receipt: UiReceipt | null;
  reviewOrderIds: string[];
  startReview: (positionId?: string) => void; startCleanup: (orderIds?: string[]) => void;
  execute: () => Promise<void>; cancelReview: () => void; resetDemo: () => void;
  continueWorkflow: () => Promise<void>; workflowKind: 'close' | 'cleanup';
  busy: boolean; updatedAt: string | null; rpcReady: boolean;
  warnings: string[]; slippageBps: number; setSlippageBps: (bps: number) => void;
  failNextStep: boolean; setFailNextStep: (value: boolean) => void;
  downloadReceipt: () => void;
}
import type { Network, Portfolio } from './types.js';

