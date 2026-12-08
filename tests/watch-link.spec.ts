import { test, expect, type Page } from '@playwright/test';
import { makeSession } from '../src/workflow';
import type { Portfolio } from '../src/types';
import { mapGmtradePortfolio } from '../server/workspace';
import { withProtection } from '../src/portfolio-health';

const owner = '9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK';
const previousOwner = '11111111111111111111111111111111';
const link = `/app/gmtrade?network=devnet&owner=${owner}`;
const readState = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('exitguard.workspace.v1') || '{}'));
const walletCalls = (page: Page) => page.evaluate(() => (window as unknown as { __walletCalls: { connect: number; sign: number } }).__walletCalls);

async function fixture(page: Page, saved?: Record<string, unknown>, empty = false) {
  const calls: URL[] = [];
  await page.addInitScript(({ saved }) => {
    if (saved) localStorage.setItem('exitguard.workspace.v1', JSON.stringify(saved));
    const browser = window as unknown as { __walletCalls: { connect: number; sign: number }; phantom: unknown };
    browser.__walletCalls = { connect: 0, sign: 0 };
    browser.phantom = { solana: { isPhantom: true,
      connect: async () => { browser.__walletCalls.connect++; throw new Error('A public-address link must not connect a wallet'); },
      signTransaction: async () => { browser.__walletCalls.sign++; throw new Error('A public-address link must not sign'); },
      disconnect: async () => undefined,
    } };
  }, { saved });
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    calls.push(url);
    expect(route.request().method()).toBe('GET');
    const network = url.searchParams.get('network');
    if (url.pathname === '/api/status') return route.fulfill({ json: { network, rpcReachable: true } });
    if (url.pathname.startsWith('/api/signature/')) return route.fulfill({ json: { signature: url.pathname.split('/').at(-1), status: 'confirmed', slot: 123, error: null, executionComplete: false } });
    expect(['/api/portfolio', '/api/workspace']).toContain(url.pathname);
    const portfolio: Portfolio = { owner: url.searchParams.get('owner')!, network: network as 'devnet' | 'mainnet-beta', source: 'onchain', protocol: 'GMTrade', orders: [], warnings: [], slot: 123, updatedAt: new Date().toISOString(),
      positions: empty ? [] : [{ id: 'public-position', market: 'SOL/USD', marketToken: 'market-token', collateralToken: 'collateral-token', collateralSymbol: 'USDC', side: 'long', sizeUsd: 25, collateralUsd: 10, entryPrice: 100, markPrice: 101, liquidationPrice: null, pnlUsd: 0.25, updatedAt: '', linkedOrderIds: [] }],
    };
    if (url.pathname === '/api/portfolio') return route.fulfill({ json: portfolio });
    const gmtrade = mapGmtradePortfolio(portfolio);
    return route.fulfill({ json: withProtection({ owner: portfolio.owner, network: portfolio.network, source: 'live', updatedAt: portfolio.updatedAt,
      positions: gmtrade.positions, orders: gmtrade.orders, integrations: [gmtrade.integration, {
        protocolId: 'phoenix', name: 'Phoenix', apps: ['phoenix', 'solflare'], status: 'unavailable', source: null,
        positionsAvailable: false, ordersAvailable: false, updatedAt: null, slot: null, message: 'Not part of this local watch-only fixture.', warnings: [],
        capabilities: { read: false, close: false, cancel: false, editProtection: false }, manageUrl: 'https://www.phoenix.trade/',
      }] }) });
  });
  return calls;
}

test('a fresh browser follows a shareable address link through the portfolio API without connecting or signing', async ({ page }) => {
  const calls = await fixture(page);
  await page.goto(link);
  await expect(page).toHaveURL(`/app?network=devnet&owner=${owner}`);
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /^Network:/ })).toContainText('Devnet · test funds');
  await expect(page.locator('.ug-position-row')).toHaveCount(1);
  await expect(page.locator('.ug-position-row')).toContainText('SOL/USD');
  expect(calls.filter(url => url.pathname === '/api/portfolio').every(url => url.searchParams.get('owner') === owner && url.searchParams.get('network') === 'devnet')).toBe(true);
  expect(await readState(page)).toMatchObject({ mode: 'live', owner, network: 'devnet' });
  await page.getByRole('button', { name: 'Review exit', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Approve exit', exact: true })).toBeDisabled();
  await expect(page.getByText('Connect the position owner’s wallet to approve this workflow.')).toBeVisible();
  expect(await walletCalls(page)).toEqual({ connect: 0, sign: 0 });
  expect(calls.every(url => ['/api/status', '/api/portfolio', '/api/workspace'].includes(url.pathname))).toBe(true);
});

test('a shareable link preserves saved action and setup recovery on the original network', async ({ page }) => {
  const session = { ...makeSession({ owner: previousOwner, network: 'mainnet-beta', kind: 'close', positionId: 'original-position', market: 'SOL/USD', initialSizeUsd: 5, orderIds: [] }), stage: 'wait' as const,
    closeSubmission: { signature: 'original-action', signedTransactionBase64: 'original-action-bytes' } };
  const setupSubmissions = { [session.id]: [{ owner: previousOwner, network: 'mainnet-beta', kind: 'close', targetId: 'original-position', signature: 'original-setup', signedTransactionBase64: 'original-setup-bytes' }] };
  const calls = await fixture(page, { mode: 'live', owner: previousOwner, network: 'mainnet-beta', session, setupSubmissions });
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Your workflow needs attention' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Network:/ })).toContainText('Mainnet · real funds');
  await expect.poll(() => calls.filter(url => url.pathname === '/api/portfolio').length).toBeGreaterThan(0);
  expect(calls.every(url => url.searchParams.get('network') === 'mainnet-beta')).toBe(true);
  expect(calls.filter(url => url.pathname === '/api/portfolio').every(url => url.searchParams.get('owner') === previousOwner)).toBe(true);
  expect(await readState(page)).toMatchObject({ owner: previousOwner, network: 'mainnet-beta', session, setupSubmissions });
  expect(await walletCalls(page)).toEqual({ connect: 0, sign: 0 });
});

test('a shareable link leaves receipt recovery attached to its saved owner and network', async ({ page }) => {
  const session = { ...makeSession({ owner: previousOwner, network: 'mainnet-beta', kind: 'close', positionId: 'original-position', market: 'SOL/USD', initialSizeUsd: 5, orderIds: [] }), stage: 'complete' as const,
    closeSubmission: { signature: 'original-action', signedTransactionBase64: 'original-action-bytes' } };
  const calls = await fixture(page, { mode: 'live', owner: previousOwner, network: 'mainnet-beta', session }, true);
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Exit verified.' })).toBeVisible();
  const saved = await readState(page);
  expect(saved).toMatchObject({ owner: previousOwner, network: 'mainnet-beta', session: { id: session.id }, receipt: { id: session.id, network: 'mainnet-beta', demo: false, reviewedOrdersRemoved: 0 } });
  expect(calls.some(url => url.pathname === '/api/signature/original-action')).toBe(true);
  expect(calls.every(url => url.searchParams.get('network') === 'mainnet-beta')).toBe(true);
  expect(calls.filter(url => url.pathname === '/api/portfolio').every(url => url.searchParams.get('owner') === previousOwner)).toBe(true);
  expect(await walletCalls(page)).toEqual({ connect: 0, sign: 0 });
});

test('a malformed link does not replace the saved workspace or connect its wallet', async ({ page }) => {
  const calls = await fixture(page, { mode: 'live', owner: previousOwner, network: 'mainnet-beta' });
  await page.goto('/app/gmtrade?network=devnet&owner=not-a-solana-address&canSign=true');
  await expect(page.locator('.ug-position-row')).toHaveCount(1);
  expect(await readState(page)).toMatchObject({ owner: previousOwner, network: 'mainnet-beta' });
  expect(calls.every(url => url.searchParams.get('network') === 'mainnet-beta')).toBe(true);
  expect(await walletCalls(page)).toEqual({ connect: 0, sign: 0 });
});
