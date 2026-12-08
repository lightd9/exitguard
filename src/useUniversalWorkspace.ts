import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PublicKey } from '@solana/web3.js';
import { makeUniversalDemo } from './universal-demo';
import { analyzeWorkspace, withProtection } from './portfolio-health';
import type { ExitGuardController } from './ui-model';
import type { Network, Portfolio } from './types';
import type { IntegrationState, ManagedOrder, ManagedPosition, UnifiedSnapshot, UniversalController, WorkspaceMode } from './universal-types';

const STORAGE = 'exitguard.universal.v1';
interface SavedState { mode?: WorkspaceMode; network?: Network; owner?: string | null }
export function universalInitialState(search: string, saved: SavedState = {}, legacy: SavedState = {}): Required<SavedState> {
  const query = new URLSearchParams(search);
  const state = { ...legacy, ...saved };
  let owner: string | null = null;
  try { if (state.owner) owner = new PublicKey(state.owner).toBase58(); } catch { /* Invalid saved addresses never scan. */ }
  let network: Network = state.network === 'mainnet-beta' ? 'mainnet-beta' : 'devnet';
  let mode: WorkspaceMode = state.mode === 'live' ? 'live' : 'demo';
  if (query.getAll('owner').length === 1 && query.getAll('network').length === 1 && ['devnet', 'mainnet-beta'].includes(query.get('network') ?? '')) {
    try { owner = new PublicKey(query.get('owner')!).toBase58(); network = query.get('network') as Network; mode = 'live'; } catch { /* Keep the saved scope. */ }
  }
  if (query.getAll('mode').length === 1 && query.get('mode') === 'demo') mode = 'demo';
  return { mode, network, owner };
}

export function emptyIntegrations(network: Network): IntegrationState[] {
  const make = (protocolId: 'gmtrade' | 'phoenix', name: string, manageUrl: string): IntegrationState => ({ protocolId, name,
    apps: protocolId === 'gmtrade' ? ['gmtrade'] : ['phoenix', 'solflare'], status: protocolId === 'phoenix' && network === 'devnet' ? 'unsupported' : 'not-scanned', source: null,
    positionsAvailable: false, ordersAvailable: false, updatedAt: null, slot: null,
    message: protocolId === 'phoenix' && network === 'devnet' ? 'Phoenix is available on mainnet. No mainnet data is substituted into a devnet scan.' : 'Inspect a wallet to read this integration.',
    warnings: [], capabilities: { read: protocolId === 'gmtrade' || network === 'mainnet-beta', close: protocolId === 'gmtrade', cancel: protocolId === 'gmtrade', editProtection: false }, manageUrl });
  return [make('gmtrade', 'GMTrade', '/app'), make('phoenix', 'Phoenix', 'https://www.phoenix.trade/')];
}

/** The workflow's verified post-transaction state wins over an older combined
 * scan. Scope and slot checks prevent another wallet/cluster or a stale scan
 * from changing the displayed positions after a close or cancellation. */
export function mergeGmtradeSnapshot(snapshot: UnifiedSnapshot, portfolio: Portfolio | null): UnifiedSnapshot {
  if (!portfolio || snapshot.source !== 'live' || portfolio.source !== 'onchain' || portfolio.protocol !== 'GMTrade' ||
    portfolio.owner !== snapshot.owner || portfolio.network !== snapshot.network || portfolio.network === 'demo') return snapshot;
  const previous = snapshot.integrations.find(integration => integration.protocolId === 'gmtrade');
  if (previous?.status === 'ready') {
    if (previous.slot !== null && (portfolio.slot === null || portfolio.slot < previous.slot)) return snapshot;
    if (previous.slot === null || previous.slot === portfolio.slot) {
      const currentTime = Date.parse(previous.updatedAt ?? '');
      const nextTime = Date.parse(portfolio.updatedAt);
      if (Number.isFinite(currentTime) && (!Number.isFinite(nextTime) || nextTime < currentTime)) return snapshot;
      if (previous.slot === null && !Number.isFinite(nextTime)) return snapshot;
    }
  }
  const url = (position?: string) => `/app?network=${portfolio.network}&owner=${encodeURIComponent(portfolio.owner)}${position ? `&position=${encodeURIComponent(position)}` : ''}`;
  const positions: ManagedPosition[] = portfolio.positions.filter(position => Number.isFinite(position.sizeUsd) && position.sizeUsd > 0).map(position => ({ ...position, id: `gmtrade:${position.id}`, nativeId: position.id,
    accountId: position.id, protocolId: 'gmtrade', venueLabel: 'GMTrade', manageUrl: url(position.id), protection: 'unknown',
    linkedOrderIds: position.linkedOrderIds.map(id => `gmtrade:${id}`) }));
  const orders: ManagedOrder[] = portfolio.orders.map(order => {
    const position = portfolio.positions.find(p => p.id === order.positionId && p.sizeUsd > 0 && p.side === order.side);
    return { ...order, id: `gmtrade:${order.id}`, nativeId: order.id, protocolId: 'gmtrade', accountId: order.positionId ?? portfolio.owner,
      positionId: order.positionId ? `gmtrade:${order.positionId}` : null, association: position ? 'matched' : order.orphaned ? 'unmatched' : 'unknown', reduceOnly: null, manageUrl: url(position?.id) };
  });
  const integration: IntegrationState = { protocolId: 'gmtrade', name: 'GMTrade', apps: ['gmtrade'], status: 'ready', source: 'onchain',
    positionsAvailable: true, ordersAvailable: true, updatedAt: portfolio.updatedAt, slot: portfolio.slot,
    message: 'On-chain positions and orders read. Review exits and cleanup here with owner approval.', warnings: portfolio.warnings,
    capabilities: { read: true, close: true, cancel: true, editProtection: false }, manageUrl: url() };
  return withProtection({ ...snapshot, positions: [...positions, ...snapshot.positions.filter(position => position.protocolId !== 'gmtrade')],
    orders: [...orders, ...snapshot.orders.filter(order => order.protocolId !== 'gmtrade')],
    integrations: [integration, ...snapshot.integrations.filter(item => item.protocolId !== 'gmtrade')],
    updatedAt: Date.parse(portfolio.updatedAt) > Date.parse(snapshot.updatedAt) ? portfolio.updatedAt : snapshot.updatedAt });
}

export function useUniversalWorkspace(g: ExitGuardController): UniversalController {
  const { mode, network, owner } = g;
  const [live, setLive] = useState<UnifiedSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const demo = useMemo(() => g.portfolio?.source === 'demo' ? makeUniversalDemo(g.portfolio) : null, [g.portfolio]);

  const scan = useCallback(async (address: string, cluster: Network) => {
    const id = ++generation.current;
    setLoading(true); setError(null);
    try {
      const response = await fetch(`/api/workspace?owner=${encodeURIComponent(address)}&network=${cluster}`, { signal: AbortSignal.timeout(55_000) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? `Workspace scan failed (${response.status}).`);
      const snapshot = body as UnifiedSnapshot;
      if (snapshot.owner !== address || snapshot.network !== cluster || snapshot.source !== 'live' || !Array.isArray(snapshot.integrations) || !Array.isArray(snapshot.positions) || !Array.isArray(snapshot.orders)) throw new Error('The snapshot does not match the requested wallet and network.');
      if (id === generation.current) setLive(snapshot);
    } catch (reason) { if (id === generation.current) { setLive(null); setError(reason instanceof Error ? reason.message : 'The portfolio could not be read.'); } }
    finally { if (id === generation.current) setLoading(false); }
  }, []);
  useEffect(() => {
    try { localStorage.setItem(STORAGE, JSON.stringify({ mode, network, owner })); } catch { /* Watching remains usable without storage. */ }
    if (mode === 'live' && owner) void scan(owner, network);
    else { ++generation.current; setLoading(false); }
    return () => { ++generation.current; };
  }, [mode, network, owner, scan]);
  const snapshot = useMemo(() => mode === 'demo' ? demo : live?.owner === owner && live.network === network ? mergeGmtradeSnapshot(live, g.portfolio) : null,
    [mode, demo, live, owner, network, g.portfolio]);
  const findings = useMemo(() => snapshot ? analyzeWorkspace(snapshot) : [], [snapshot]);
  return { mode, network, owner, walletName: g.walletName, hostedDemo: g.hostedDemo, walletOptions: g.walletOptions, snapshot, findings,
    integrations: snapshot?.integrations ?? emptyIntegrations(network), loading: loading || g.loading, error: g.error ?? error,
    setMode: value => { setError(null); g.setMode(value); },
    setNetwork: value => { setError(null); g.setNetwork(value); },
    watchAddress: async address => { setError(null); await g.watchAddress(address); if (owner === address && mode === 'live') await scan(address, network); },
    connectWallet: g.connectWallet, disconnectWallet: g.disconnectWallet,
    refresh: async () => { await Promise.all([g.refresh(), mode === 'live' && owner ? scan(owner, network) : Promise.resolve()]); },
    clearError: () => { setError(null); g.clearError(); } };
}
