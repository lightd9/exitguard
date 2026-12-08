import test from 'node:test';
import assert from 'node:assert/strict';
import { workspaceFromQuery, verifiedReceipt } from '../src/useExitGuard';
import { makeSession } from '../src/workflow';
import type { Portfolio } from '../src/types';

const owner = '9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK';
const previousOwner = '11111111111111111111111111111111';
const link = `?network=devnet&owner=${owner}`;
const savedSession = () => makeSession({ owner: previousOwner, network: 'mainnet-beta', kind: 'close', positionId: 'original-position', market: 'SOL/USD', initialSizeUsd: 5, orderIds: [] });

test('a fresh public-address link selects the explicit live network without workflow or signing data', () => {
  assert.deepEqual(workspaceFromQuery({}, link), { mode: 'live', network: 'devnet', owner });
  assert.deepEqual(workspaceFromQuery({}, `?owner=${owner}&network=mainnet-beta&canSign=true&wallet=phantom`), { mode: 'live', network: 'mainnet-beta', owner });
});

test('malformed, incomplete, and ambiguous links leave existing workspace unchanged', () => {
  const saved = { mode: 'live' as const, network: 'mainnet-beta' as const, owner: previousOwner };
  for (const query of ['', `?owner=${owner}`, '?network=devnet', `?network=mainnet&owner=${owner}`, '?network=devnet&owner=not-a-public-address',
    `?network=devnet&owner=${owner}&owner=${previousOwner}`, `?network=devnet&network=mainnet-beta&owner=${owner}`, `?network=devnet&owner=%00${owner}`]) {
    assert.equal(workspaceFromQuery(saved, query), saved, query);
  }
});

test('a public-address link cannot replace an unfinished review or its original cluster', () => {
  const session = savedSession();
  const saved = { mode: 'live' as const, network: 'mainnet-beta' as const, owner: previousOwner, session };
  assert.equal(workspaceFromQuery(saved, link), saved);
  const submitted = { ...saved, session: { ...session, stage: 'wait' as const, closeSubmission: { signature: 'original-signature', signedTransactionBase64: 'original-bytes' } } };
  assert.equal(workspaceFromQuery(submitted, link), submitted);
  assert.equal(workspaceFromQuery({ ...saved, network: undefined }, link).session?.network, 'mainnet-beta');
});

test('pending setup remains recoverable even if its session is absent', () => {
  const setupSubmissions = { 'saved-exit': [{ owner: previousOwner, network: 'mainnet-beta' as const, kind: 'close' as const, targetId: 'original-position', signature: 'setup-signature', signedTransactionBase64: 'setup-bytes' }] };
  const saved = { mode: 'live' as const, network: 'mainnet-beta' as const, owner: previousOwner, setupSubmissions };
  assert.equal(workspaceFromQuery(saved, link), saved);
});

test('a native demo link cannot replace a recoverable live workflow', () => {
  const session = savedSession();
  const saved = { mode: 'live' as const, network: 'mainnet-beta' as const, owner: previousOwner, session };
  assert.equal(workspaceFromQuery(saved, '?mode=demo'), saved);
  assert.deepEqual(workspaceFromQuery({ mode: 'live', owner }, '?mode=demo'), { mode: 'demo', owner });
});

test('completed exits awaiting a current receipt take priority over the link', () => {
  const session = { ...savedSession(), stage: 'complete' as const };
  const saved = { mode: 'live' as const, network: 'mainnet-beta' as const, owner: previousOwner, session };
  assert.equal(workspaceFromQuery(saved, link), saved);
  const legacyReceipt = { id: session.id, market: session.market, closedSizeUsd: 5, canceledOrders: 0, remainingOrders: 0, remainingSizeUsd: 0, createdAt: '', demo: false, signatures: [] };
  const legacy = { ...saved, receipt: legacyReceipt };
  assert.equal(workspaceFromQuery(legacy, link), legacy);
});

test('a completed verified receipt stays in history when a new watch link is opened', () => {
  const session = { ...savedSession(), stage: 'complete' as const };
  const portfolio: Portfolio = { owner: previousOwner, network: 'mainnet-beta', source: 'onchain', protocol: 'GMTrade', positions: [], orders: [], slot: 1, warnings: [], updatedAt: '' };
  const receipt = verifiedReceipt(session, portfolio);
  assert.deepEqual(workspaceFromQuery({ mode: 'live', owner: previousOwner, network: 'mainnet-beta', session, receipt }, link), { mode: 'live', owner, network: 'devnet', receipt });
});
