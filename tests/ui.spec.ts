import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { validateSignedTransaction } from '../server/transactions';
import type { Portfolio, PreparedAction } from '../src/types';
import { mapGmtradePortfolio } from '../server/workspace';
import { withProtection } from '../src/portfolio-health';
import type { UnifiedSnapshot } from '../src/universal-types';

function workspaceFixture(portfolio: Portfolio): UnifiedSnapshot {
  const gmtrade = mapGmtradePortfolio(portfolio);
  return withProtection({ owner: portfolio.owner, network: portfolio.network, source: 'live', updatedAt: portfolio.updatedAt,
    positions: gmtrade.positions, orders: gmtrade.orders, integrations: [gmtrade.integration,
      { protocolId: 'phoenix', name: 'Phoenix', apps: ['phoenix', 'solflare'], status: 'unsupported', source: null,
        positionsAvailable: false, ordersAvailable: false, updatedAt: null, slot: null, message: 'Phoenix data is outside this local workflow fixture.', warnings: [],
        capabilities: { read: false, close: false, cancel: false, editProtection: false }, manageUrl: 'https://www.phoenix.trade/' }] });
}

const state = async (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('exitguard.workspace.v1') || '{}'));
const networkTrigger = (page: Page) => page.getByRole('button', { name: /^Network:/ });
const networkOptionLabel = (network: 'devnet' | 'mainnet-beta') => network === 'devnet' ? 'Devnet · test funds' : 'Mainnet · real funds';
async function selectNetwork(page: Page, network: 'devnet' | 'mainnet-beta') {
  await networkTrigger(page).click();
  await page.getByRole('option', { name: networkOptionLabel(network), exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  // Extension-wallet tests run independently of any hosted demo signer.
  await page.route('**/api/demo-config', route => route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } }));
  await page.goto('/app');
  await expect(page.getByRole('heading', { name: 'Perps workspace', exact: true })).toBeVisible();
});

test('landing page stays readable on mobile and opens the existing workspace', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Your perps. One workspace.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open ExitGuard', exact: true })).toBeVisible();
  await page.locator('.landing-product-preview').scrollIntoViewIfNeeded();
  await expect(page.locator('.landing-product-preview img')).toHaveJSProperty('naturalWidth', 1008);
  await expect(page.getByRole('button', { name: 'Try the tour', exact: true })).toBeVisible();
  for (const width of [1440, 768, 375]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.getByRole('button', { name: 'Open ExitGuard', exact: true }).click();
  await expect(page).toHaveURL(/\/app(?:\?mode=demo)?$/);
  await expect(page.locator('.ug-position-row')).toHaveCount(5);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Your perps. One workspace.' })).toBeVisible();
});

test('demo closes only the reviewed position, cleans its orders, and downloads an honest receipt', async ({ page }) => {
  await page.getByRole('button', { name: 'Try a complete exit' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Demo workflow · simulated actions only')).toBeVisible();
  await dialog.getByRole('button', { name: 'Run demo exit' }).click();
  await expect(dialog.getByRole('heading', { name: 'Exit verified.' })).toBeVisible();
  await expect(dialog.getByText('Nothing left behind.')).toBeVisible();
  const saved = await state(page);
  expect(saved.demo.positions.map((p: { id: string }) => p.id)).toEqual(['demo-btc', 'demo-eth']);
  expect(saved.demo.orders.map((o: { id: string }) => o.id)).toEqual(['demo-btc-tp', 'demo-orphan-tp', 'demo-orphan-sl']);
  expect(saved.receipt).toMatchObject({ demo: true, closedSizeUsd: 12480, canceledOrders: 2, remainingSizeUsd: 0, remainingOrders: 0 });
  await expect(dialog.getByRole('link', { name: /Transaction/ })).toHaveCount(0);
  const downloadEvent = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download receipt' }).click();
  const download = await downloadEvent;
  const receipt = JSON.parse(await fs.readFile((await download.path())!, 'utf8'));
  expect(receipt.demo).toBe(true);
  expect(receipt.canceledOrders).toBe(2);
  await dialog.getByRole('button', { name: 'Back to overview' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/\/app(?:\?mode=demo)?$/);
  await expect(page.locator('.ug-position-row')).toHaveCount(4);
  await page.getByRole('tab', { name: 'Phoenix Trade', exact: true }).click();
  await expect(page.locator('.ug-position-row')).toHaveCount(2);
  await page.getByRole('tab', { name: 'All apps', exact: true }).click();
  await page.getByRole('button', { name: 'Reset demo' }).click();
  expect((await state(page)).demo.positions).toHaveLength(3);
  expect((await state(page)).demo.orders).toHaveLength(5);
  await expect(page.locator('.ug-position-row')).toHaveCount(5);
});

test('interrupted cleanup resumes without submitting a second position close', async ({ page }) => {
  await page.getByRole('button', { name: 'Try a complete exit' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('checkbox', { name: 'Simulate interrupted cleanup' }).check();
  await dialog.getByRole('button', { name: 'Run demo exit' }).click();
  await expect(dialog.getByRole('heading', { name: 'Your workflow needs attention' })).toBeVisible();
  let saved = await state(page);
  expect(saved.demo.positions.some((p: { id: string }) => p.id === 'demo-sol')).toBe(false);
  expect(saved.demo.orders.some((o: { id: string }) => o.id === 'demo-sol-sl')).toBe(true);
  const firstSignature = saved.session.closeSubmission.signature;
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Resume exit', exact: true }).click();
  await expect(dialog).toBeVisible();
  await page.reload();
  await expect(dialog.getByRole('heading', { name: 'Your workflow needs attention' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Check & continue' }).click();
  await expect(dialog.getByRole('heading', { name: 'Exit verified.' })).toBeVisible();
  saved = await state(page);
  expect(saved.session.closeSubmission.signature).toBe(firstSignature);
  expect(saved.receipt.signatures.filter((s: string) => s.startsWith('demo-close-'))).toHaveLength(1);
  expect(saved.receipt.canceledOrders).toBe(2);
});

test('leftover-order cleanup leaves all open positions and their protection untouched', async ({ page }) => {
  await page.getByRole('button', { name: 'Clean up 2 orders' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Review order cleanup' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Run demo exit' }).click();
  await expect(dialog.getByRole('heading', { name: 'Exit verified.' })).toBeVisible();
  const saved = await state(page);
  expect(saved.demo.positions).toHaveLength(3);
  expect(saved.demo.orders.map((o: { id: string }) => o.id)).toEqual(['demo-sol-tp', 'demo-sol-sl', 'demo-btc-tp']);
  expect(saved.receipt).toMatchObject({ closedSizeUsd: 0, canceledOrders: 2, remainingOrders: 0 });
  await dialog.getByRole('button', { name: 'Back to overview' }).click();
  await expect(page.locator('.ug-position-row')).toHaveCount(5);
  await page.getByRole('button', { name: 'Open orders', exact: true }).click();
  await expect(page.locator('.ug-order-row')).toHaveCount(6);
  await expect(page.locator('.ug-order-row').filter({ hasText: 'Phoenix' })).toHaveCount(3);
});

test('search, attention filter, order navigation and help are usable', async ({ page }) => {
  const positions = page.locator('.ug-position-row');
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible();
  await expect(positions).toHaveCount(5);
  await page.getByRole('textbox', { name: 'Search positions' }).fill('BTC');
  await expect(positions).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Search positions' }).fill('');
  await page.getByRole('button', { name: 'Needs attention', exact: true }).click();
  await expect(positions).toHaveCount(3);
  await page.getByRole('button', { name: 'Open orders', exact: true }).click();
  await expect(page.locator('.ug-order-row')).toHaveCount(8);
  await page.getByRole('button', { name: 'Exit receipts', exact: true }).click();
  await expect(page.getByText('Every completed exit gets a receipt.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toHaveCount(0);
  await page.getByRole('button', { name: 'How ExitGuard works', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Overview', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Portfolio summary' })).toBeVisible();
});

test('wallet, workflow and help dialogs close only after a click outside their content', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const openers = [
    page.getByRole('button', { name: 'Connect wallet', exact: true }),
    page.getByRole('button', { name: 'Try a complete exit', exact: true }),
    page.getByRole('button', { name: 'How ExitGuard works', exact: true }),
  ];
  for (const opener of openers) {
    await opener.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(box).not.toBeNull();
    const inside = { x: box!.x + 12, y: box!.y + 12 };
    await page.mouse.click(inside.x, inside.y);
    await expect(dialog).toBeVisible();
    await page.mouse.move(inside.x, inside.y);
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await page.mouse.click(5, 5);
    await expect(dialog).toHaveCount(0);
  }
});

for (const providerKind of ['injected', 'wallet-standard'] as const) test(`${providerKind} wallet remains connected while switching networks without another wallet prompt`, async ({ page }) => {
  const payer = Keypair.generate();
  const owner = payer.publicKey.toBase58();
  await page.addInitScript(({ address, bytes, providerKind }) => {
    const calls = { connect: 0, disconnect: 0, sign: 0 };
    Object.assign(window, { networkWalletCalls: calls });
    if (providerKind === 'wallet-standard') {
      const chains = ['solana:devnet', 'solana:mainnet'];
      const account = { address, publicKey: new Uint8Array(bytes), chains, features: ['solana:signTransaction'] };
      const wallet = { version: '1.0.0', name: 'Network Test Wallet', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>', chains, accounts: [account], features: {
        'standard:connect': { version: '1.0.0', connect: async () => { calls.connect++; return { accounts: [account] }; } },
        'standard:disconnect': { version: '1.0.0', disconnect: async () => { calls.disconnect++; } },
        'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: [0], signTransaction: async () => { calls.sign++; throw new Error('Browsing networks must never sign'); } },
      } };
      const register = (api: { register: (...wallets: unknown[]) => unknown }) => api.register(wallet);
      window.addEventListener('wallet-standard:app-ready', event => register((event as CustomEvent).detail));
      window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));
    } else {
      const publicKey = { toString: () => address };
      const provider = { publicKey, isPhantom: true, connect: async () => { calls.connect++; return { publicKey }; },
        disconnect: async () => { calls.disconnect++; }, signTransaction: async () => { calls.sign++; throw new Error('Browsing networks must never sign'); } };
      Object.assign(window, { phantom: { solana: provider } });
    }
  }, { address: owner, bytes: [...payer.publicKey.toBytes()], providerKind });
  const reads: string[] = [];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo-config') return route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } });
    const network = url.searchParams.get('network') as 'devnet' | 'mainnet-beta';
    expect(route.request().method()).toBe('GET');
    expect(['devnet', 'mainnet-beta']).toContain(network);
    if (url.pathname === '/api/status') return route.fulfill({ json: { network, rpcReachable: true } });
    expect(url.searchParams.get('owner')).toBe(owner);
    reads.push(network);
    const portfolio: Portfolio = { owner, network, source: 'onchain', protocol: 'GMTrade', positions: [], orders: [], slot: 500, warnings: [], updatedAt: new Date().toISOString() };
    if (url.pathname === '/api/portfolio') return route.fulfill({ json: portfolio });
    if (url.pathname === '/api/workspace') return route.fulfill({ json: workspaceFixture(portfolio) });
    throw new Error(`Network browsing must never prepare, sign or submit: ${url.pathname}`);
  });
  await page.reload();
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  await page.getByRole('button', { name: providerKind === 'wallet-standard' ? /Network Test Wallet/ : /Phantom/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  for (const network of ['mainnet-beta', 'devnet'] as const) {
    await selectNetwork(page, network);
    await expect.poll(() => new URL(page.url()).searchParams.get('network')).toBe(network);
    expect(new URL(page.url()).searchParams.get('owner')).toBe(owner);
    await expect(page.locator('.ug-wallet-button')).toContainText(owner.slice(0, 4));
    await page.locator('.ug-wallet-button').click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(owner);
    await expect(dialog).toContainText('Connected · can approve transactions');
    await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  }
  expect(reads).toContain('mainnet-beta');
  expect(reads).toContain('devnet');
  expect(await page.evaluate(() => (window as unknown as { networkWalletCalls: unknown }).networkWalletCalls)).toEqual({ connect: 1, disconnect: 0, sign: 0 });
});

test('reviewing one loose order cancels only that order inside the shared workspace', async ({ page }) => {
  await page.getByRole('button', { name: 'Open orders', exact: true }).click();
  const looseTakeProfit = page.locator('.ug-order-row').filter({ hasText: 'GMTrade' }).filter({ hasText: 'Loose order' }).filter({ hasText: 'Take Profit' });
  await expect(looseTakeProfit).toHaveCount(1);
  await looseTakeProfit.getByRole('button', { name: 'Review', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Review order cleanup', exact: true })).toBeVisible();
  await expect(dialog.locator('.review-linked-orders > div')).toHaveCount(1);
  await expect(dialog.locator('.review-linked-orders')).toContainText('Take Profit');
  await expect(dialog.locator('.review-linked-orders')).not.toContainText('Stop Loss');
  await dialog.getByRole('button', { name: 'Run demo exit', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Exit verified.', exact: true })).toBeVisible();
  const saved = await state(page);
  expect(saved.session.orderIds).toEqual(['demo-orphan-tp']);
  expect(saved.demo.positions).toHaveLength(3);
  expect(saved.demo.orders.map((order: { id: string }) => order.id)).toEqual(['demo-sol-tp', 'demo-sol-sl', 'demo-btc-tp', 'demo-orphan-sl']);
  expect(saved.receipt).toMatchObject({ canceledOrders: 1, closedSizeUsd: 0, remainingOrders: 0 });
  await dialog.getByRole('button', { name: 'Back to overview', exact: true }).click();
  await expect(page.locator('.ug-order-row')).toHaveCount(7);
  await expect(page.locator('.ug-order-row').filter({ hasText: 'Phoenix' })).toHaveCount(3);
  await expect(page.locator('.ug-order-row').filter({ hasText: 'GMTrade' }).filter({ hasText: 'Loose order' })).toHaveCount(1);
  expect(new URL(page.url()).pathname).toBe('/app');
});

test('network focus and keyboard navigation do not change clusters before a committed choice', async ({ page }) => {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo-config') return route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } });
    expect(url.pathname).toBe('/api/status');
    return route.fulfill({ json: { network: url.searchParams.get('network'), rpcReachable: true } });
  });
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  const trigger = networkTrigger(page);
  await expect(trigger).toContainText(networkOptionLabel('devnet'));
  await expect.poll(async () => (await state(page)).network).toBe('devnet');

  await trigger.focus();
  await expect(trigger).toBeFocused();
  expect((await state(page)).network).toBe('devnet');
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: networkOptionLabel('devnet'), exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: networkOptionLabel('mainnet-beta'), exact: true })).toBeFocused();
  await expect(trigger).toContainText(networkOptionLabel('devnet'));
  expect((await state(page)).network).toBe('devnet');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect((await state(page)).network).toBe('devnet');

  await selectNetwork(page, 'mainnet-beta');
  await expect(trigger).toContainText(networkOptionLabel('mainnet-beta'));
  await expect.poll(async () => (await state(page)).network).toBe('mainnet-beta');
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: networkOptionLabel('mainnet-beta'), exact: true })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('option', { name: networkOptionLabel('devnet'), exact: true })).toBeFocused();
  expect((await state(page)).network).toBe('mainnet-beta');
  await page.keyboard.press('Enter');
  await expect(trigger).toContainText(networkOptionLabel('devnet'));
  await expect.poll(async () => (await state(page)).network).toBe('devnet');
});

test('slippage commits explicitly and stays selected when the review is reopened', async ({ page }) => {
  await page.getByRole('button', { name: 'Try a complete exit' }).click();
  const dialog = page.getByRole('dialog');
  const trigger = dialog.getByRole('button', { name: /^Maximum slippage:/ });
  await expect(trigger).toContainText('1.0%');
  await trigger.focus();
  await expect(trigger).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('option', { name: '1.0%', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(dialog.getByRole('option', { name: '3.0%', exact: true })).toBeFocused();
  await expect(trigger).toContainText('1.0%');
  await expect(dialog.getByRole('option', { name: '1.0%', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toContainText('1.0%');

  await trigger.click();
  await expect(dialog.getByRole('option', { name: '1.0%', exact: true })).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(trigger).toContainText('3.0%');
  await expect(dialog.getByRole('listbox')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Try a complete exit' }).click();
  await expect(trigger).toContainText('3.0%');
});

test('live empty state has no fabricated balances and invalid addresses retain their input', async ({ page }) => {
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Live', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(networkTrigger(page)).toContainText(networkOptionLabel('devnet'));
  await expect(page.getByRole('heading', { name: 'No portfolio loaded' })).toBeVisible();
  await expect(page.locator('.ug-position-row')).toHaveCount(0);
  await expect(page.getByLabel('Portfolio summary').locator('article').first().locator(':scope > strong')).toHaveText('—');
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Solana wallet address' }).fill('not-a-solana-address');
  await dialog.getByRole('button', { name: 'Inspect address' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Solana wallet address' })).toHaveValue('not-a-solana-address');
  await expect(page.locator('.ug-position-row')).toHaveCount(0);
});

test('overview and mobile workspace fit the viewport; dialogs trap focus', async ({ page }) => {
  await fs.mkdir('screenshots', { recursive: true });
  await page.screenshot({ path: 'screenshots/overview.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByRole('button', { name: 'Positions', exact: true })).toBeVisible();
  await page.screenshot({ path: 'screenshots/mobile.png', fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Try a complete exit' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => Boolean(document.querySelector('dialog')?.contains(document.activeElement)))).toBe(true);
  expect(await page.evaluate(() => document.querySelector('dialog')!.scrollWidth <= document.querySelector('dialog')!.clientWidth + 1)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Open orders', exact: true }).click();
  await expect(page.locator('.ug-order-row')).toHaveCount(8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await expect(networkTrigger(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: 'screenshots/devnet-mobile.png', fullPage: true });
});

for (const network of ['devnet', 'mainnet-beta'] as const) test(`Live UI connects a test wallet and pins close, cleanup and receipt to ${network}`, async ({ page }) => {
  const payer = Keypair.generate(); const owner = payer.publicKey.toBase58();
  const positionId = Keypair.generate().publicKey.toBase58();
  const orderIds = [Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58()];
  const marketToken = Keypair.generate().publicKey.toBase58(); const collateralToken = Keypair.generate().publicKey.toBase58();
  const portfolio: Portfolio = { owner, network, source: 'onchain', protocol: 'GMTrade', slot: 998, warnings: [], updatedAt: new Date().toISOString(),
    positions: [{ id: positionId, market: 'SOL/USD', marketToken, collateralToken, collateralSymbol: 'USDC', side: 'long', sizeUsd: 100,
      collateralUsd: 20, entryPrice: 100, markPrice: 100, liquidationPrice: null, pnlUsd: 0, updatedAt: '', linkedOrderIds: orderIds }],
    orders: orderIds.map((id, i) => ({ id, positionId, market: 'SOL/USD', marketToken, collateralToken, side: 'long', kind: i === 0 ? 'take-profit' : 'stop-loss',
      triggerPrice: i === 0 ? 110 : 90, sizeUsd: 100, status: 'active', orphaned: false, createdAt: null })) };
  const plans: PreparedAction[] = []; const signedTransactions: number[][] = [];
  for (const [i, targetId] of [positionId, ...orderIds].entries()) {
    // These are local signature fixtures. The simulated API never relays them.
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58(),
      instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: payer.publicKey, lamports: 0 })] }).compileToV0Message());
    const transactionBase64 = Buffer.from(tx.serialize()).toString('base64'); tx.sign([payer]); signedTransactions.push([...tx.serialize()]);
    plans.push({ id: `local-test-${i}`, owner, targetId, kind: i === 0 ? 'close' : 'cancel', network, requiresSetup: false,
      transactionBase64, blockhash: tx.message.recentBlockhash, lastValidBlockHeight: 999999999, requestAddress: i === 0 ? 'test-request' : null,
      simulation: { phase: 'action', ok: true, unitsConsumed: 1, logs: [], error: null }, warnings: [], expiresAt: '2030-01-01T00:00:00Z' });
  }
  await page.addInitScript(({ address, signed, cluster, publicKeyBytes }) => {
    if (cluster === 'devnet') {
      const account = { address, publicKey: new Uint8Array(publicKeyBytes), chains: ['solana:devnet'], features: ['solana:signTransaction'] };
      const wallet = { version: '1.0.0', name: 'Devnet Test Wallet', icon: 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>', chains: ['solana:devnet'], accounts: [account], features: {
        'standard:connect': { version: '1.0.0', connect: async () => ({ accounts: [account] }) },
        'solana:signTransaction': { version: '1.0.0', supportedTransactionVersions: [0], signTransaction: async (input: { chain: string }) => {
          if (input.chain !== 'solana:devnet') throw new Error('Wrong wallet chain');
          const bytes = signed.shift(); if (!bytes) throw new Error('Unexpected signing request');
          return [{ signedTransaction: new Uint8Array(bytes) }];
        } },
      } };
      const register = (api: { register: (...wallets: unknown[]) => unknown }) => api.register(wallet);
      window.addEventListener('wallet-standard:app-ready', event => register((event as CustomEvent).detail));
      window.dispatchEvent(new CustomEvent('wallet-standard:register-wallet', { detail: register }));
      return;
    }
    const publicKey = { toString: () => address };
    const provider = { publicKey, isPhantom: true, connect: async () => ({ publicKey }), disconnect: async () => undefined,
      signTransaction: async () => { const bytes = signed.shift(); if (!bytes) throw new Error('Unexpected signing request'); return { serialize: () => new Uint8Array(bytes) }; } };
    Object.assign(window, { phantom: { solana: provider } });
  }, { address: owner, signed: signedTransactions, cluster: network, publicKeyBytes: [...payer.publicKey.toBytes()] });
  const submitted: string[] = []; const readsAt: string[] = []; let readsAfterCompletion = 0;
  let browsingNetwork: 'devnet' | 'mainnet-beta' = network;
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo-config') return route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } });
    if (url.pathname === '/api/status') return route.fulfill({ json: { rpcReachable: true, network: url.searchParams.get('network') } });
    if (url.pathname !== '/api/prepare' && url.pathname !== '/api/submit') expect(url.searchParams.get('network')).toBe(browsingNetwork);
    if (browsingNetwork !== network && (url.pathname === '/api/workspace' || url.pathname === '/api/portfolio')) {
      const otherNetwork: Portfolio = { ...portfolio, network: browsingNetwork, positions: [], orders: [] };
      return route.fulfill({ json: url.pathname === '/api/workspace' ? workspaceFixture(otherNetwork) : otherNetwork });
    }
    if (url.pathname === '/api/workspace') return route.fulfill({ json: workspaceFixture(portfolio) });
    if (url.pathname === '/api/portfolio') {
      if ((await state(page)).session?.stage === 'complete') { readsAfterCompletion++; return route.fulfill({ status: 503, json: { error: 'A redundant portfolio read after authoritative completion is unavailable' } }); }
      readsAt.push(url.searchParams.get('minSlot') ?? ''); return route.fulfill({ json: portfolio });
    }
    if (url.pathname === '/api/prepare') {
      const input = route.request().postDataJSON(); const plan = plans.find(p => p.kind === input.kind && p.targetId === input.targetId);
      expect(plan).toBeDefined(); expect(input.owner).toBe(owner); expect(input.network).toBe(network);
      if (input.kind === 'cancel') expect(input.minContextSlot).toBe(999); return route.fulfill({ json: plan });
    }
    if (url.pathname === '/api/submit') {
      const input = route.request().postDataJSON(); const plan = plans.find(p => p.id === input.planId)!;
      const checked = validateSignedTransaction(plan.transactionBase64, input.signedTransaction);
      submitted.push(plan.id);
      if (plan.kind === 'close') { portfolio.positions = []; portfolio.orders.forEach(o => { o.orphaned = true; }); }
      else portfolio.orders = portfolio.orders.filter(o => o.id !== plan.targetId);
      portfolio.slot = 999;
      return route.fulfill({ json: { signature: checked.signature } });
    }
    if (url.pathname.startsWith('/api/signature/')) return route.fulfill({ json: { signature: url.pathname.split('/').at(-1), status: 'confirmed', error: null, slot: 999, expired: false, executionComplete: false } });
    throw new Error(`Unexpected simulated API path: ${url.pathname}`);
  });
  await page.reload();
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await selectNetwork(page, network);
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  await page.getByRole('button', { name: network === 'devnet' ? /Devnet Test Wallet/ : /Phantom/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.ug-position-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Review exit', exact: true }).click();
  await page.getByRole('button', { name: 'Approve exit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Exit verified.' })).toBeVisible();
  expect(submitted).toEqual(['local-test-0', 'local-test-1', 'local-test-2']);
  expect(readsAt).toContain('999');
  expect(readsAfterCompletion).toBe(0);
  const saved = await state(page);
  expect(saved.receipt).toMatchObject({ demo: false, network, remainingSizeUsd: 0, remainingOrders: 0, canceledOrders: 2, reviewedOrdersRemoved: 2 });
  expect(saved.receipt.signatures).toHaveLength(3);
  await expect(dialog.getByRole('link', { name: /Transaction/ })).toHaveCount(3);
  const transactionLinks = await dialog.getByRole('link', { name: /Transaction/ }).evaluateAll(links => links.map(link => (link as HTMLAnchorElement).href));
  expect(transactionLinks.every(link => new URL(link).searchParams.get('cluster') === (network === 'devnet' ? 'devnet' : null))).toBe(true);
  await expect(dialog.getByText(network === 'devnet' ? 'GMTrade · Solana Devnet · test funds' : 'GMTrade · Solana Mainnet', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Back to overview' }).click();
  browsingNetwork = network === 'devnet' ? 'mainnet-beta' : 'devnet';
  await selectNetwork(page, browsingNetwork);
  await expect(page.locator('.ug-wallet-button')).toContainText(owner.slice(0, 4));
  await expect(page.locator('.ug-position-row')).toHaveCount(0);
  expect((await state(page)).owner).toBe(owner);
  expect(new URL(page.url()).searchParams.get('owner')).toBe(owner);
  expect(new URL(page.url()).searchParams.get('network')).toBe(browsingNetwork);
  await page.getByRole('button', { name: 'Exit receipts', exact: true }).click();
  const retainedLinks = await page.locator('.receipt-transactions a').evaluateAll(links => links.map(link => (link as HTMLAnchorElement).href));
  expect(retainedLinks.every(link => new URL(link).searchParams.get('cluster') === (network === 'devnet' ? 'devnet' : null))).toBe(true);
});


test('new Live workspace defaults to devnet and rejects a response from another cluster', async ({ page }) => {
  const owner = Keypair.generate().publicKey.toBase58();
  const requestedNetworks: string[] = [];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo-config') return route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } });
    requestedNetworks.push(url.searchParams.get('network') ?? '');
    if (url.pathname === '/api/status') return route.fulfill({ json: { network: 'devnet', rpcReachable: true } });
    const wrongCluster: Portfolio = { owner, network: 'mainnet-beta', source: 'onchain', protocol: 'GMTrade', positions: [], orders: [], slot: 500, warnings: [], updatedAt: new Date().toISOString() };
    if (url.pathname === '/api/portfolio') return route.fulfill({ json: wrongCluster });
    if (url.pathname === '/api/workspace') return route.fulfill({ json: workspaceFixture(wrongCluster) });
    throw new Error('Unexpected signing or relay request');
  });
  await page.reload();
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await expect(networkTrigger(page)).toContainText(networkOptionLabel('devnet'));
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Solana wallet address' }).fill(owner);
  await dialog.getByRole('button', { name: 'Inspect address' }).click();
  await expect(dialog.getByRole('alert')).toContainText('does not match this wallet and network');
  await expect(page.locator('.ug-position-row')).toHaveCount(0);
  expect(requestedNetworks.length).toBeGreaterThan(0);
  expect(requestedNetworks.every(network => network === 'devnet')).toBe(true);
  expect((await state(page)).receipt).toBe(null);
});

for (const network of ['devnet', 'mainnet-beta'] as const) test(`saved ${network} requests and setup retain their scope and block switching`, async ({ page }) => {
  const owner = Keypair.generate().publicKey.toBase58();
  const signature = 'saved-transaction-evidence';
  const session = { id: 'saved-exit', owner, kind: 'close', positionId: 'saved-position', market: 'SOL/USD', initialSizeUsd: 100, orderIds: [],
    closeSubmission: { signature }, cancelSubmissions: {}, completedOrderIds: [], stage: 'error', error: 'Saved progress', createdAt: new Date().toISOString(),
    ...(network === 'devnet' ? { network } : {}) };
  await page.evaluate(({ session, network }) => localStorage.setItem('exitguard.workspace.v1', JSON.stringify({ mode: 'live', owner: session.owner,
    network: network === 'devnet' ? 'mainnet-beta' : 'devnet', session, setupSubmissions: { [session.id]: [{ owner: session.owner, kind: 'close', targetId: session.positionId, signature: 'setup-evidence', ...(network === 'devnet' ? { network } : {}) }] } })), { session, network });
  const reads: string[] = [];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo-config') return route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } }); reads.push(url.searchParams.get('network') ?? '');
    if (url.pathname === '/api/status') return route.fulfill({ json: { network, rpcReachable: true } });
    const portfolio: Portfolio = { owner, network, source: 'onchain', protocol: 'GMTrade', positions: [], orders: [], slot: 500, warnings: [], updatedAt: new Date().toISOString() };
    if (url.pathname === '/api/portfolio') return route.fulfill({ json: portfolio });
    if (url.pathname === '/api/workspace') return route.fulfill({ json: workspaceFixture(portfolio) });
    throw new Error('Recovery must not sign, relay or poll until explicitly resumed');
  });
  await page.reload();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Your workflow needs attention' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'View transaction' })).toHaveAttribute('href', `https://solscan.io/tx/${signature}${network === 'devnet' ? '?cluster=devnet' : ''}`);
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click();
  const selector = networkTrigger(page);
  await expect(selector).toContainText(networkOptionLabel(network));
  await selectNetwork(page, network === 'devnet' ? 'mainnet-beta' : 'devnet');
  await expect(selector).toContainText(networkOptionLabel(network));
  await expect(page.getByRole('alert')).toContainText('before changing networks');
  expect(reads.every(read => read === network)).toBe(true);
  expect((await state(page)).session.closeSubmission.signature).toBe(signature);
});

test('legacy on-chain receipts keep mainnet evidence in a new devnet workspace', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('exitguard.workspace.v1', JSON.stringify({ mode: 'demo', receipt: { id: 'old-mainnet', market: 'SOL/USD', demo: false,
    closedSizeUsd: 100, canceledOrders: 0, remainingSizeUsd: 0, remainingOrders: 0, signatures: ['legacy-signature'], createdAt: new Date().toISOString() } })));
  await page.reload();
  await page.getByRole('button', { name: 'Live', exact: true }).click();
  await expect(networkTrigger(page)).toContainText(networkOptionLabel('devnet'));
  await page.getByRole('button', { name: 'Exit receipts', exact: true }).click();
  await expect(page.getByText('GMTrade · Solana Mainnet', { exact: true })).toBeVisible();
  await expect(page.locator('.receipt-metrics')).toContainText('Reviewed orders removed');
  await expect(page.locator('.receipt-metrics')).not.toContainText('Orders canceled via ExitGuard');
  await expect(page.getByRole('link', { name: /Transaction 1/ })).toHaveAttribute('href', 'https://solscan.io/tx/legacy-signature');
});


for (const initialCase of ['missing', 'residual', 'legacy'] as const) test(`completed session receipt recovery handles ${initialCase} evidence through read-only verification`, async ({ page }) => {
  const initiallyOpen = initialCase === 'residual';
  const owner = Keypair.generate().publicKey.toBase58();
  const positionId = Keypair.generate().publicKey.toBase58();
  const unrelatedId = Keypair.generate().publicKey.toBase58();
  const session = { id: 'receipt-recovery', owner, network: 'devnet', kind: 'close', positionId, market: 'SOL/USD', initialSizeUsd: 5, orderIds: ['reviewed-tp', 'reviewed-sl'],
    closeSubmission: { signature: 'original-close-signature' }, cancelSubmissions: {}, completedOrderIds: ['reviewed-tp', 'reviewed-sl'], stage: 'complete', error: null, createdAt: new Date().toISOString() };
  await page.evaluate(({ session, legacy }) => localStorage.setItem('exitguard.workspace.v1', JSON.stringify({ mode: 'live', owner: session.owner, network: 'devnet', session, receipt: legacy ? { id: session.id, market: session.market, closedSizeUsd: 5, canceledOrders: 2, remainingSizeUsd: 0, remainingOrders: 0, signatures: ['original-close-signature'], demo: false, network: 'devnet', createdAt: session.createdAt } : null })), { session, legacy: initialCase === 'legacy' });
  let open = initiallyOpen; const operations: string[] = []; const readsAt: string[] = [];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/demo-config') return route.fulfill({ json: { enabled: false, network: 'devnet', owner: null, label: null } }); operations.push(url.pathname);
    expect(route.request().method()).toBe('GET');
    expect(url.searchParams.get('network')).toBe('devnet');
    if (url.pathname === '/api/status') return route.fulfill({ json: { network: 'devnet', rpcReachable: true } });
    if (url.pathname.startsWith('/api/signature/')) return route.fulfill({ json: { signature: 'original-close-signature', status: 'confirmed', error: null, slot: 999, expired: false } });
    if (url.pathname === '/api/portfolio' || url.pathname === '/api/workspace') {
      if (url.pathname === '/api/portfolio') readsAt.push(url.searchParams.get('minSlot') ?? '');
      const portfolio: Portfolio = { owner, network: 'devnet', source: 'onchain', protocol: 'GMTrade', slot: 1000, warnings: [], updatedAt: new Date().toISOString(),
        positions: [{ id: unrelatedId, market: 'BTC/USD', marketToken: 'btc-market', collateralToken: 'usdc', collateralSymbol: 'USDC', updatedAt: '', sizeUsd: 7, side: 'long', collateralUsd: 3, entryPrice: 1, markPrice: 1, liquidationPrice: null, pnlUsd: 0, linkedOrderIds: [] },
          ...(open ? [{ id: positionId, market: 'SOL/USD', marketToken: 'sol-market', collateralToken: 'usdc', collateralSymbol: 'USDC', updatedAt: '', sizeUsd: 1, side: 'long' as const, collateralUsd: 1, entryPrice: 1, markPrice: 1, liquidationPrice: null, pnlUsd: 0, linkedOrderIds: [] }] : [])],
        orders: [{ id: 'unrelated-order', positionId: unrelatedId, market: 'BTC/USD', marketToken: 'btc-market', collateralToken: 'usdc', status: 'active', createdAt: null, side: 'long', kind: 'stop-loss', sizeUsd: 7, orphaned: false, triggerPrice: 1 }] };
      return route.fulfill({ json: url.pathname === '/api/workspace' ? workspaceFixture(portfolio) : portfolio });
    }
    throw new Error('Receipt recovery must never prepare or submit a new action');
  });
  await page.reload();
  const dialog = page.getByRole('dialog');
  if (initiallyOpen) {
    await expect(dialog.getByRole('heading', { name: 'Your workflow needs attention', exact: true })).toBeVisible();
    await expect(dialog.getByRole('alert')).toContainText('No receipt was created');
    expect((await state(page)).receipt).toBe(null);
    expect((await state(page)).session.stage).toBe('complete');
    open = false;
    await dialog.getByRole('button', { name: 'Check & continue', exact: true }).click();
  }
  await expect(dialog.getByRole('heading', { name: 'Exit verified.', exact: true })).toBeVisible();
  const saved = await state(page);
  expect(saved.session.id).toBe(session.id);
  expect(saved.session.closeSubmission.signature).toBe('original-close-signature');
  expect(saved.receipt).toMatchObject({ id: session.id, network: 'devnet', demo: false, remainingSizeUsd: 0, remainingOrders: 0, closedSizeUsd: 5, canceledOrders: 0, reviewedOrdersRemoved: 2 });
  expect(saved.receipt.signatures).toEqual(['original-close-signature']);
  await expect(dialog.locator('.receipt-metrics > div').filter({ hasText: 'Orders canceled via ExitGuard' }).locator('strong')).toHaveText('0');
  await expect(dialog.locator('.receipt-final-state > div').filter({ hasText: 'Reviewed orders removed' }).locator('strong')).toHaveText('2');
  expect(readsAt).toContain('999');
  expect(operations.some(operation => operation === '/api/prepare' || operation === '/api/submit')).toBe(false);
  await dialog.getByRole('button', { name: 'Back to overview', exact: true }).click();
  await expect(page.locator('.ug-position-row')).toHaveCount(1);
  await expect(page.locator('.ug-position-row')).toContainText('BTC/USD');
});

test('hosted devnet signer preserves a signed close across relay failure and reload without a browser wallet', async ({ page }) => {
  test.setTimeout(90_000);
  const payer = Keypair.generate(), owner = payer.publicKey.toBase58();
  const positionId = Keypair.generate().publicKey.toBase58();
  const orderIds = [Keypair.generate().publicKey.toBase58(), Keypair.generate().publicKey.toBase58()];
  const marketToken = Keypair.generate().publicKey.toBase58(), collateralToken = Keypair.generate().publicKey.toBase58();
  const portfolio: Portfolio = { owner, network: 'devnet', source: 'onchain', protocol: 'GMTrade', slot: 998, warnings: [], updatedAt: new Date().toISOString(),
    positions: [{ id: positionId, market: 'SOL/USD', marketToken, collateralToken, collateralSymbol: 'USDC', side: 'long', sizeUsd: 100, collateralUsd: 20, entryPrice: 100, markPrice: 100, liquidationPrice: null, pnlUsd: 0, updatedAt: '', linkedOrderIds: orderIds }],
    orders: orderIds.map((id, i) => ({ id, positionId, market: 'SOL/USD', marketToken, collateralToken, side: 'long', kind: i === 0 ? 'take-profit' : 'stop-loss', triggerPrice: i === 0 ? 110 : 90, sizeUsd: 100, status: 'active', orphaned: false, createdAt: null })) };
  const plans: PreparedAction[] = [], signed = new Map<string,string>();
  for (const [i,targetId] of [positionId,...orderIds].entries()) {
    const tx = new VersionedTransaction(new TransactionMessage({ payerKey: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58(), instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: payer.publicKey, lamports: 0 })] }).compileToV0Message());
    const transactionBase64 = Buffer.from(tx.serialize()).toString('base64'); tx.sign([payer]);
    const id = `browser-hosted-${i}`; signed.set(id,Buffer.from(tx.serialize()).toString('base64'));
    plans.push({ id, planToken: `opaque-proof-${i}`, owner, targetId, kind: i === 0 ? 'close' : 'cancel', network: 'devnet', requiresSetup: false, transactionBase64, blockhash: tx.message.recentBlockhash, lastValidBlockHeight: 999999999, requestAddress: i === 0 ? 'test-request' : null, simulation: { phase: 'action', ok: true, unitsConsumed: 1, logs: [], error: null }, warnings: [], expiresAt: '2030-01-01T00:00:00Z' });
  }
  const errors: string[] = []; page.on('pageerror', e=>errors.push(e.message));
  let closeAttempts = 0, closeApplied = false;
  const signedIds: string[] = [], submitted: string[] = [];
  await page.route('**/api/**', async route => {
   const url = new URL(route.request().url()), body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
   if (url.pathname === '/api/demo-config') return route.fulfill({json:{enabled:true,network:'devnet',owner,label:'Hosted devnet demo wallet'}});
   if (url.pathname === '/api/status') return route.fulfill({json:{network:url.searchParams.get('network'),rpcReachable:true}});
   if (url.pathname === '/api/portfolio') return route.fulfill({json:portfolio});
   if (url.pathname === '/api/workspace') {const gm = mapGmtradePortfolio(portfolio); return route.fulfill({json:withProtection({owner,network:'devnet',source:'live',updatedAt:portfolio.updatedAt,positions:gm.positions,orders:gm.orders,integrations:[gm.integration]})});}
   if (url.pathname === '/api/prepare') {expect(body.owner).toBe(owner);expect(body.network).toBe('devnet');return route.fulfill({json:plans.find(p=>p.kind===body.kind&&p.targetId===body.targetId)});}
   if (url.pathname === '/api/demo/sign') {const p = plans.find(p=>p.id===body.planId)!;expect(body.owner).toBe(owner);expect(body.planToken).toBe(p.planToken);signedIds.push(p.id);return route.fulfill({json:{signedTransaction:signed.get(p.id)}});}
   if (url.pathname === '/api/submit') {const p=plans.find(p=>p.id===body.planId)!;expect(body.planToken).toBe(p.planToken);const checked=validateSignedTransaction(p.transactionBase64,body.signedTransaction);submitted.push(p.id);
     if (p.kind==='close' && ++closeAttempts===1) return route.fulfill({status:503,json:{error:'Interrupted relay for browser recovery check'}});
     if(p.kind==='close'){closeApplied=true;portfolio.positions=[];portfolio.orders.forEach(o=>o.orphaned=true);} else portfolio.orders=portfolio.orders.filter(o=>o.id!==p.targetId);portfolio.slot=999;return route.fulfill({json:{signature:checked.signature}});}
   if (url.pathname.startsWith('/api/signature/')) return route.fulfill({json:{signature:url.pathname.split('/').at(-1),status:closeApplied?'confirmed':'not-found',error:null,slot:closeApplied?999:null,expired:false,executionComplete:false}});
   throw new Error(`Unexpected mock path ${url.pathname}`);
  });
   await page.goto('about:blank');
   await page.goto(`/app?network=devnet&owner=${owner}`, { waitUntil: 'domcontentloaded' });
   await expect(page.locator('.ug-position-row')).toHaveCount(1);
   await page.getByRole('button',{name:'Review exit',exact:true}).click();
   await expect(page.getByRole('button',{name:'Approve exit',exact:true})).toBeDisabled();
   await page.getByRole('button',{name:'Back',exact:true}).click();
   await page.locator('.ug-wallet-button').click();
   await page.getByRole('button',{name:/Use devnet demo wallet/}).click();
   await expect(page.getByRole('dialog')).toHaveCount(0);
   expect(await page.evaluate(()=>localStorage.getItem('exitguard.hosted-demo.v1'))).toBe(owner);
   await page.getByRole('button',{name:/^Network:/}).click();
   await page.getByRole('option',{name:'Mainnet · real funds',exact:true}).click();
   await expect(page.getByRole('button',{name:/^Network:/})).toContainText('Devnet');
   await page.getByRole('button',{name:'Review exit',exact:true}).click();
   await expect(page.getByRole('button',{name:'Approve exit',exact:true})).toBeEnabled();
   await page.getByRole('button',{name:'Approve exit',exact:true}).click();
   await expect(page.getByRole('heading',{name:'Your workflow needs attention'})).toBeVisible();
   const before = await page.evaluate(()=>JSON.parse(localStorage.getItem('exitguard.workspace.v1')!));
   expect(before.session.closeSubmission.planToken).toBe(plans[0].planToken);
   expect(signedIds).toEqual([plans[0].id]);
   await page.reload();
   await expect(page.getByRole('heading',{name:'Your workflow needs attention'})).toBeVisible();
   await page.getByRole('button',{name:'Check & continue',exact:true}).click();
   await expect(page.getByRole('heading',{name:'Exit verified.'})).toBeVisible({timeout:20000});
   const after = await page.evaluate(()=>JSON.parse(localStorage.getItem('exitguard.workspace.v1')!));
   expect(after.session.closeSubmission.signature).toBe(before.session.closeSubmission.signature);
   expect(after.receipt).toMatchObject({demo:false,network:'devnet',remainingSizeUsd:0,remainingOrders:0,canceledOrders:2});
   expect(signedIds).toEqual(plans.map(p=>p.id));expect(closeAttempts).toBe(2);expect(errors).toEqual([]);
});
