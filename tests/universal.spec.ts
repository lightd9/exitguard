import { test, expect, type Page } from '@playwright/test';
import { makeUniversalDemo } from '../src/universal-demo';
import type { UnifiedSnapshot } from '../src/universal-types';
import { withProtection } from '../src/portfolio-health';
import type { Portfolio } from '../src/types';

// These fixtures exercise public wallet scope independently of a hosted signer.
test.beforeEach(async ({ page }) => {
  await page.route('**/api/demo-config', route => route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } }));
});

const owner = '9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK';
function liveFixture(): UnifiedSnapshot {
  const demo = makeUniversalDemo();
  return { ...demo, owner, network: 'devnet', source: 'live', positions: demo.positions.filter(p => p.protocolId === 'gmtrade'), orders: demo.orders.filter(o => o.protocolId === 'gmtrade'),
    integrations: demo.integrations.map(integration => integration.protocolId === 'gmtrade' ? { ...integration, source: 'onchain', manageUrl: `/app?network=devnet&owner=${owner}` } :
      { ...integration, source: null, status: 'unsupported', positionsAvailable: false, ordersAvailable: false, message: 'Phoenix is not configured on devnet. No mainnet data was substituted.' }) };
}
async function mockScan(page: Page, snapshot: UnifiedSnapshot) {
  const calls: string[] = [];
  await page.route('**/api/workspace?**', async route => { expect(route.request().method()).toBe('GET'); calls.push(route.request().url()); return route.fulfill({ json: snapshot }); });
  await page.route('**/api/status?**', route => route.fulfill({ json: { network: snapshot.network, rpcReachable: true } }));
  await page.route('**/api/portfolio?**', async route => {
    expect(route.request().method()).toBe('GET');
    const integration = snapshot.integrations.find(item => item.protocolId === 'gmtrade');
    if (integration?.status !== 'ready' || !integration.positionsAvailable || !integration.ordersAvailable) return route.fulfill({ status: 503, json: { error: integration?.message ?? 'GMTrade unavailable.' } });
    const nativeId = (id: string) => id.replace(/^gmtrade:/, '');
    const portfolio: Portfolio = { owner: snapshot.owner, network: snapshot.network, source: 'onchain', protocol: 'GMTrade', slot: integration.slot ?? 123, warnings: [], updatedAt: snapshot.updatedAt,
      positions: snapshot.positions.filter(item => item.protocolId === 'gmtrade').map(item => ({ ...item, id: item.nativeId, linkedOrderIds: item.linkedOrderIds.map(nativeId) })),
      orders: snapshot.orders.filter(item => item.protocolId === 'gmtrade').map(item => ({ ...item, id: item.nativeId, positionId: item.positionId ? nativeId(item.positionId) : null })),
    };
    return route.fulfill({ json: portfolio });
  });
  return calls;
}

async function mockBothNetworks(page: Page, beforeSnapshot?: (network: string) => Promise<void>) {
  const calls: string[] = [];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo-config') return route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } });
    const network = url.searchParams.get('network');
    expect(route.request().method()).toBe('GET');
    expect(['devnet', 'mainnet-beta']).toContain(network);
    if (url.pathname === '/api/status') return route.fulfill({ json: { network, rpcReachable: true } });
    expect(url.searchParams.get('owner')).toBe(owner);
    calls.push(url.toString());
    const snapshot = network === 'devnet' ? liveFixture() : { ...makeUniversalDemo(), owner, network, source: 'live' };
    if (url.pathname === '/api/workspace') {
      await beforeSnapshot?.(network!);
      return route.fulfill({ json: snapshot });
    }
    if (url.pathname === '/api/portfolio') {
      const nativeId = (id: string) => id.replace(/^gmtrade:/, '');
      const portfolio = { owner, network, source: 'onchain', protocol: 'GMTrade', slot: 123, warnings: [], updatedAt: snapshot.updatedAt,
        positions: snapshot.positions.filter(item => item.protocolId === 'gmtrade').map(item => ({ ...item, id: item.nativeId, linkedOrderIds: item.linkedOrderIds.map(nativeId) })),
        orders: snapshot.orders.filter(item => item.protocolId === 'gmtrade').map(item => ({ ...item, id: item.nativeId, positionId: item.positionId ? nativeId(item.positionId) : null })),
      };
      return route.fulfill({ json: portfolio });
    }
    throw new Error(`Unexpected read-only API request: ${url.pathname}`);
  });
  return calls;
}

async function chooseNetwork(page: Page, network: 'devnet' | 'mainnet-beta') {
  await page.getByRole('button', { name: /^Network:/ }).click();
  await page.getByRole('option', { name: network === 'devnet' ? 'Devnet · test funds' : 'Mainnet · real funds', exact: true }).click();
}

test('universal demo filters three interfaces without double-counting shared Phoenix positions', async ({ page }) => {
  await page.goto('/app?mode=demo');
  await expect(page.getByRole('heading', { name: 'Perps workspace', exact: true })).toBeVisible();
  await expect(page.locator('.ug-position-row')).toHaveCount(5);
  await expect(page.getByLabel('Portfolio summary').locator('article').first()).toContainText('$34,400');
  await page.getByRole('tab', { name: 'Phoenix Trade', exact: true }).click();
  await expect(page.locator('.ug-position-row')).toHaveCount(2);
  await expect(page.getByLabel('Portfolio summary').locator('article').first()).toContainText('$34,400');
  await page.getByRole('tab', { name: 'Solflare Perps', exact: true }).click();
  await expect(page.locator('.ug-position-row')).toHaveCount(1);
  await expect(page.locator('.ug-position-row')).toContainText('ETH/USD');
  await page.getByRole('tab', { name: 'GMTrade', exact: true }).click();
  await expect(page.locator('.ug-position-row')).toHaveCount(3);
  await page.getByRole('tab', { name: 'All apps', exact: true }).click();
  await expect(page.locator('.ug-position-row')).toHaveCount(5);
  await expect(page.locator('a[href*="/app/gmtrade"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try a complete exit', exact: true })).toBeVisible();
});

test('old GMTrade links canonicalize to one workspace and preserve the selected position', async ({ page }) => {
  await page.goto('/app/gmtrade?mode=demo&position=demo-btc');
  await expect(page).toHaveURL('/app?mode=demo&position=demo-btc');
  await expect(page.locator('.ug-shell')).toHaveCount(1);
  await expect(page.locator('.app-shell')).toHaveCount(0);
  await expect(page.getByLabel('Position inspector')).toContainText('BTC / USD');
  await expect(page.locator('a[href*="/app/gmtrade"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Try a complete exit', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'Review your complete exit' })).toBeVisible();
  await expect(page).toHaveURL('/app?mode=demo&position=demo-btc');
});

test('browser Back and Forward preserve the current environment while navigating workspace views', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo-config') return route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } });
    expect(route.request().method()).toBe('GET');
    expect(url.pathname).toBe('/api/status');
    return route.fulfill({ json: { network: 'devnet', rpcReachable: true } });
  });
  await page.goto('/app?mode=demo');
  await page.getByRole('button', { name: 'Open orders', exact: true }).click();
  await expect(page).toHaveURL('/app?mode=demo&view=orders');
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL('/app?view=orders');
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Perps workspace', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /^Network:/ })).toContainText('Devnet · test funds');
  await expect(page).toHaveURL('/app');
  await expect(page.locator('.ug-demo-notice')).toHaveCount(0);
  await page.goForward();
  await expect(page.getByRole('heading', { name: 'Open orders', exact: true })).toBeVisible();
  await expect(page).toHaveURL('/app?view=orders');
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('health and orders expose specific review findings with truthful management links', async ({ page }) => {
  await page.goto('/app?mode=demo');
  await page.getByRole('button', { name: /^Health/ }).click();
  await expect(page.getByRole('heading', { name: 'Portfolio health', exact: true })).toBeVisible();
  await expect(page.locator('.ug-finding').filter({ hasText: 'loose' })).toHaveCount(3);
  await expect(page.locator('.ug-finding').filter({ hasText: 'partial stop coverage' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Open orders', exact: true }).click();
  await expect(page.locator('.ug-order-row')).toHaveCount(8);
  await expect(page.locator('.ug-order-row').filter({ hasText: 'Loose order' })).toHaveCount(3);
  await expect(page.locator('.ug-order-row').filter({ hasText: 'Phoenix / Solflare' }).first().getByRole('link', { name: 'Open venue' })).toHaveAttribute('href', 'https://www.phoenix.trade/');
});

test('fresh live wallet links read the combined API without connecting or signing', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { phantom: unknown; walletCalls: number };
    w.walletCalls = 0;
    w.phantom = { solana: { isPhantom: true, connect: async () => { w.walletCalls++; throw new Error('Must remain watch-only'); }, signTransaction: async () => { w.walletCalls++; throw new Error('Must not sign'); }, disconnect: async () => undefined } };
    localStorage.setItem('exitguard.workspace.v1', JSON.stringify({ receipt: { id: 'preserved-receipt', market: 'SOL/USD', demo: false, network: 'mainnet-beta', closedSizeUsd: 0, canceledOrders: 0, reviewedOrdersRemoved: 0, remainingSizeUsd: 0, remainingOrders: 0, signatures: [], createdAt: '2026-12-07T00:00:00.000Z' },
      setupSubmissions: { original: [{ signature: 'preserved-setup', confirmedSlot: 100 }] } }));
  });
  const calls = await mockScan(page, liveFixture());
  await page.goto(`/app?network=devnet&owner=${owner}`);
  await expect(page.locator('.ug-position-row')).toHaveCount(3);
  await expect(page.getByRole('button', { name: /^Network:/ })).toContainText('Devnet · test funds');
  await expect(page.getByLabel('Phoenix integration')).toContainText('Mainnet only');
  await expect(page.locator('.ug-partial-note')).toHaveCount(0);
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every(url => new URL(url).searchParams.get('owner') === owner && new URL(url).searchParams.get('network') === 'devnet')).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { walletCalls: number }).walletCalls)).toBe(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('exitguard.workspace.v1')!))).toMatchObject({ receipt: { id: 'preserved-receipt' }, setupSubmissions: { original: [{ signature: 'preserved-setup', confirmedSlot: 100 }] } });
});

test('watch-only wallet and URL remain selected when changing networks', async ({ page }) => {
  let releaseNextSnapshot: (() => void) | undefined;
  let pendingSnapshot: Promise<void> | undefined;
  const calls = await mockBothNetworks(page, async () => { await pendingSnapshot; });
  await page.goto(`/app?network=devnet&owner=${owner}`);
  await expect(page.locator('.ug-position-row')).toHaveCount(3);
  for (const network of ['mainnet-beta', 'devnet'] as const) {
    pendingSnapshot = new Promise<void>(resolve => { releaseNextSnapshot = resolve; });
    await chooseNetwork(page, network);
    await expect.poll(() => new URL(page.url()).searchParams.get('network')).toBe(network);
    expect(new URL(page.url()).searchParams.get('owner')).toBe(owner);
    await expect(page.locator('.ug-wallet-button')).toContainText(owner.slice(0, 4));
    try {
      await expect(page.getByLabel('GMTrade integration')).toContainText('Reading this wallet on the selected network.');
      await expect(page.getByLabel('GMTrade integration')).not.toContainText('Inspect a wallet');
    } finally {
      releaseNextSnapshot?.();
      pendingSnapshot = undefined;
    }
    await expect(page.locator('.ug-position-row')).toHaveCount(network === 'devnet' ? 3 : 5);
    await page.locator('.ug-wallet-button').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Watch-only address');
    await expect(dialog).toContainText(owner);
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  }
  expect(calls.some(url => new URL(url).searchParams.get('network') === 'mainnet-beta')).toBe(true);
  expect(calls.some(url => new URL(url).searchParams.get('network') === 'devnet')).toBe(true);
});

test('unsupported venue filters retain portfolio totals and offer a network switch instead of reconnection', async ({ page }) => {
  await mockBothNetworks(page);
  await page.goto(`/app?network=devnet&owner=${owner}`);
  const summary = page.getByLabel('Portfolio summary');
  await expect(summary.locator('article').first()).toContainText('$25,400');
  for (const name of ['Phoenix Trade', 'Solflare Perps']) {
    await page.getByRole('tab', { name, exact: true }).click();
    await expect(summary.locator('article').first()).toContainText('$25,400');
    await expect(summary).toContainText(/all apps/i);
    for (const view of ['Positions', 'Open orders', 'Health']) {
      await page.getByRole('button', { name: view === 'Health' ? /^Health/ : view, exact: view !== 'Health' }).click();
      await expect(page.getByRole('heading', { name: 'Mainnet only', exact: true }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Switch to Mainnet', exact: true }).first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Connect or inspect wallet', exact: true })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'No portfolio loaded', exact: true })).toHaveCount(0);
      await expect(page.locator('.ug-wallet-button')).toContainText(owner.slice(0, 4));
    }
    await page.getByRole('button', { name: 'Positions', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Switch to Mainnet', exact: true }).first().click();
  await expect(page.getByRole('tab', { name: 'Solflare Perps', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.ug-position-row')).toHaveCount(1);
  await expect(summary.locator('article').first()).toContainText('$34,400');
  expect(new URL(page.url()).searchParams.get('owner')).toBe(owner);
  expect(new URL(page.url()).searchParams.get('network')).toBe('mainnet-beta');
});

test('unavailable sources cannot appear as a verified empty or fully protected portfolio', async ({ page }) => {
  const snapshot = liveFixture();
  snapshot.positions = []; snapshot.orders = [];
  snapshot.integrations = snapshot.integrations.map(integration => ({ ...integration, status: 'unavailable', source: null, positionsAvailable: false, ordersAvailable: false, message: 'Upstream unavailable.' }));
  await mockScan(page, snapshot);
  await page.goto(`/app?network=devnet&owner=${owner}`);
  await expect(page.locator('.ug-integration-unavailable')).toHaveCount(2);
  await expect(page.getByLabel('Portfolio summary').locator('article').first().locator('strong')).toHaveText('Unavailable');
  await expect(page.locator('#workspace-positions').getByRole('heading', { name: 'Venue data unavailable' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No positions in available data' })).toHaveCount(0);
});

test('universal workspace supports wallet inspection, search, and small screens without overflow', async ({ page }) => {
  await page.goto('/app?mode=demo');
  await expect(page.locator('.ug-position-row')).toHaveCount(5);
  await page.getByRole('textbox', { name: 'Search positions' }).fill('BTC');
  await expect(page.locator('.ug-position-row')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Search positions' }).fill('');
  for (const [width, height] of [[1440, 1000], [768, 900], [375, 812], [812, 375]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}x${height} overflow`).toBe(true);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Solana wallet address' })).toBeVisible();
  await page.getByRole('button', { name: 'Close dialog' }).click();
});

test('unknown Phoenix states and sizes remain review data rather than false frozen or missing stops', async ({ page }) => {
  const snapshot = makeUniversalDemo();
  snapshot.owner = owner; snapshot.network = 'mainnet-beta'; snapshot.source = 'live';
  snapshot.positions = snapshot.positions.filter(p => p.protocolId === 'phoenix');
  snapshot.orders = snapshot.orders.filter(o => o.positionId && o.protocolId === 'phoenix');
  snapshot.integrations = snapshot.integrations.map(i => ({ ...i, source: i.protocolId === 'phoenix' ? 'indexer' : 'onchain' }));
  const stop = snapshot.orders.find(o => o.id === 'phoenix:demo-sol-stop')!;
  stop.status = 'frozen'; stop.statusVerified = false; stop.rawStatus = 'new-native-state'; stop.coverageVerified = false;
  await mockScan(page, withProtection(snapshot));
  await page.goto(`/app?network=mainnet-beta&owner=${owner}`);
  await expect(page.getByLabel('Position inspector')).toContainText('Coverage unknown');
  await expect(page.getByLabel('Portfolio summary').locator('article').nth(2)).toContainText('1 with unknown coverage');
  await page.getByRole('button', { name: 'Open orders', exact: true }).click();
  const row = page.locator('.ug-order-row').filter({ hasText: 'SOL/USD' });
  await expect(row).toContainText('State unverified');
  await expect(row).toContainText('Size needs venue review');
  await expect(row).not.toContainText('· Frozen');
  await page.getByRole('button', { name: /^Health/ }).click();
  await expect(page.getByRole('heading', { name: /order details need review/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: /frozen order|no active stop found/ })).toHaveCount(0);
});

test('workspace leads with portfolio totals and removes repeated explanatory banners', async ({ page }) => {
  await page.goto('/app?mode=demo');
  await expect(page.locator('.ug-environment-badge')).toHaveText('Demo · sample data');
  await expect(page.locator('.ug-demo-notice, .ug-partial-note, .ug-shared-note, .ug-overline')).toHaveCount(0);
  await expect(page.getByText('EXITGUARD / SOLANA', { exact: true })).toHaveCount(0);
  for (const name of ['Overview', 'Positions', 'Health']) {
    await page.getByRole('button', { name: name === 'Health' ? /^Health/ : name, exact: name !== 'Health' }).click();
    const summary = page.getByLabel('Portfolio summary');
    await expect(summary).toBeVisible();
    await expect.poll(async () => {
      const totalBox = await summary.boundingBox();
      const filterBox = await page.getByLabel('Trading app filter').boundingBox();
      return totalBox && filterBox ? totalBox.y + totalBox.height <= filterBox.y + 1 : false;
    }, { message: `${name} should show portfolio totals before venue filters and data panels` }).toBe(true);
  }
});

test('position protection uses the restored card and dimensional TP/SL icons', async ({ page }) => {
  await page.goto('/app?mode=demo');
  const inspector = page.getByLabel('Position inspector');
  const protection = inspector.getByRole('status', { name: 'Stop-loss coverage' });
  await expect(protection).toContainText('Full-size stop order found');
  await expect(inspector.locator('.ug-linked-order')).toHaveCount(2);
  await expect(inspector.locator('.ug-linked-order svg.dimensional-arrow')).toHaveCount(2);
  await expect(inspector.locator('.ug-linked-order').filter({ hasText: 'Take Profit' })).toContainText('$165.00');
  await expect(inspector.locator('.ug-linked-order').filter({ hasText: 'Stop Loss' })).toContainText('$132.00');
  await page.getByRole('tab', { name: 'Phoenix Trade', exact: true }).click();
  await expect(protection).toContainText('Partial stop-loss coverage');
  await page.getByRole('tab', { name: 'Solflare Perps', exact: true }).click();
  await expect(protection).toContainText('Full-size stop order found');
});

test('health rows stay compact with dimensional icons and optional explanations', async ({ page }) => {
  await page.goto('/app?mode=demo');
  await page.getByRole('button', { name: /^Health/ }).click();
  const loose = page.locator('.ug-finding').filter({ has: page.getByRole('heading', { name: /loose take-profit/ }) }).first();
  await expect(loose.locator('svg.dimensional-arrow')).toHaveCount(1);
  const details = loose.locator('details');
  await expect(details).not.toHaveAttribute('open', '');
  await expect(details.locator('p')).not.toBeVisible();
  await loose.getByText('Details', { exact: true }).click();
  await expect(details.locator('p')).toBeVisible();
  await expect(details.locator('p')).toContainText('No matching open exposure');
  await loose.getByText('Details', { exact: true }).click();
  await expect(details.locator('p')).not.toBeVisible();
  await expect(page.getByText('Findings help you review your setup. They do not guarantee safety or execution.', { exact: true })).toHaveCount(0);

  const snapshot = liveFixture();
  await mockScan(page, snapshot);
  await page.goto(`/app?network=devnet&owner=${owner}&view=health`);
  await expect(page.getByLabel('Phoenix integration')).toContainText('Mainnet only');
  await expect(page.getByRole('heading', { name: 'Phoenix: network not supported', exact: true })).toHaveCount(0);
});

test('desktop position list and inspector align without an empty gap underneath either panel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/app?mode=demo');
  await expect(page.locator('.ug-position-row')).toHaveCount(5);
  for (const name of ['All apps', 'GMTrade', 'Phoenix Trade']) {
    await page.getByRole('tab', { name, exact: true }).click();
    await expect.poll(async () => {
      const list = await page.locator('.ug-position-panel').boundingBox();
      const inspector = await page.getByLabel('Position inspector').boundingBox();
      if (!list || !inspector) return Number.POSITIVE_INFINITY;
      return Math.max(Math.abs(list.y - inspector.y), Math.abs(list.y + list.height - inspector.y - inspector.height));
    }, { message: `${name} panel tops and bottoms should align on desktop` }).toBeLessThanOrEqual(2);
  }
});

test('venue and section transitions stay correct with normal and reduced motion', async ({ page }) => {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    await page.emulateMedia({ reducedMotion });
    await page.goto('/app?mode=demo');
    const summary = page.getByLabel('Portfolio summary');
    for (const [name, count] of [['Phoenix Trade', 2], ['Solflare Perps', 1], ['GMTrade', 3], ['All apps', 5]] as const) {
      await page.getByRole('tab', { name, exact: true }).click();
      await expect(page.locator('.ug-position-row')).toHaveCount(count);
      await expect(summary.locator('article').first()).toContainText('$34,400');
      await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
    }
    await page.getByRole('tab', { name: 'Phoenix Trade', exact: true }).click();
    await page.getByRole('tab', { name: 'GMTrade', exact: true }).click();
    await page.getByRole('tab', { name: 'Solflare Perps', exact: true }).click();
    await expect(page.locator('.ug-position-row')).toHaveCount(1);
    await expect(page.locator('.ug-position-row')).toContainText('ETH/USD');
    await expect(summary.locator('article').first()).toContainText('$34,400');
    await page.getByRole('button', { name: 'Open orders', exact: true }).click();
    await expect(page.locator('.ug-order-row')).toHaveCount(2);
    await expect(page.locator('.ug-order-row').filter({ hasText: 'Isolated' })).toHaveCount(2);
    await page.getByRole('button', { name: 'Positions', exact: true }).click();
    await expect(page.locator('.ug-position-row')).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
});


test('exposure view nets direction only, keeps margin accounts separate, and fits mobile screens', async ({ page }) => {
  await page.goto('/app?mode=demo');
  await page.getByRole('button', { name: 'Exposure', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Perpetual portfolio exposure', exact: true })).toBeVisible();
  await expect(page.locator('.eg-exposure-totals article').nth(2)).toContainText('$34,813.45');
  await expect(page.locator('.eg-exposure-totals article').nth(3)).toContainText('Net long');
  await expect(page.getByText('Phoenix and Solflare share one native account source', { exact: false })).toBeVisible();
  await expect(page.locator('.ug-venue-bar')).toHaveCount(0);
  await page.getByRole('tab', { name: /By account/ }).click();
  await expect(page.locator('.eg-exposure-account')).toHaveCount(5);
  await expect(page.locator('.eg-exposure-account').filter({ hasText: 'Cross margin' })).toHaveCount(1);
  await expect(page.locator('.eg-exposure-account').filter({ hasText: 'Separate risk scope' })).toHaveCount(5);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator('.eg-exposure-account').first()).toBeVisible();
  await page.getByRole('tab', { name: /By underlying/ }).click();
  await expect(page.locator('.eg-exposure-graph svg')).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});


