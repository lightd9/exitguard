import type { Network, Portfolio, PreparedAction, PrepareActionInput, ProtocolStatus, SignatureStatus } from './types.js';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...init?.headers }, signal: init?.signal ?? AbortSignal.timeout(45_000) });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error ?? `Request failed (${response.status}). Try refreshing the portfolio.`);
  return body as T;
}
export const api = {
  demoConfig: () => request<{ enabled: boolean; network: 'devnet'; owner: string | null; label: string | null }>('/demo-config'),
  demoSign: (planId: string, owner: string, planToken?: string) => request<{ signedTransaction: string }>('/demo/sign', { method: 'POST', body: JSON.stringify({ planId, owner, planToken }) }),
  status: (network: Network = 'devnet') => request<ProtocolStatus & { rpcReachable: boolean }>(`/status?network=${network}`),
  portfolio: (owner: string, minSlot?: number, network: Network = 'devnet') => request<Portfolio>(`/portfolio?owner=${encodeURIComponent(owner)}&network=${network}${minSlot !== undefined ? `&minSlot=${minSlot}` : ''}`),
  managementState: (owner: string, network: Network, positionId: string, requestAddress?: string | null, minSlot?: number) => request<{ portfolio: Portfolio; requestState: 'not-observed' | 'pending' | 'completed' | 'cancelled' }>(`/management-state?owner=${encodeURIComponent(owner)}&network=${network}&position=${encodeURIComponent(positionId)}${requestAddress ? `&request=${encodeURIComponent(requestAddress)}` : ''}${minSlot !== undefined ? `&minSlot=${minSlot}` : ''}`),
  prepare: (input: PrepareActionInput) => request<PreparedAction>('/prepare', { method: 'POST', body: JSON.stringify(input) }),
  submit: (planId: string, signedTransaction: string, planToken?: string) => request<{ signature: string }>('/submit', { method: 'POST', body: JSON.stringify({ planId, signedTransaction, planToken }) }),
  signature: (signature: string, lastValidBlockHeight?: number, network: Network = 'devnet') => request<SignatureStatus & { expired?: boolean }>(`/signature/${encodeURIComponent(signature)}?network=${network}${lastValidBlockHeight ? `&lastValidBlockHeight=${lastValidBlockHeight}` : ''}`),
};
export const toBase64 = (bytes: Uint8Array) => btoa(Array.from(bytes, c => String.fromCharCode(c)).join(''));
export const fromBase64 = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
