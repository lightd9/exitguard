import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs/promises';
import type { LocalPhoenixOrder, LocalPhoenixPosition, LocalPhoenixPrepareRequest, LocalPhoenixPrepared, LocalPhoenixReceipt, LocalPhoenixSnapshot, LocalPhoenixSubmitted } from '../server/phoenix-local-types';

const owner = '9cHVzbDqAAVk7XHbp4KisNYrqY3CVUrAKh1sbHPF87HK';
const programId = 'PhoeniXLocalProgram1111111111111111111111111';
function fixture(): LocalPhoenixSnapshot {
  const positions: LocalPhoenixPosition[] = [
    { id: 'cross-sol', market: 'SOL/USD', symbol: 'SOL', side: 'long', marginMode: 'cross', accountId: 'cross-account', subaccountIndex: 0, assetId: 1, baseQuantity: 10, baseLots: '10000', sizeUsd: 1500, collateralUsd: 1000, entryPrice: 140, markPrice: 150, pnlUsd: 100, linkedOrderIds: ['sol-tp', 'sol-sl'], protection: 'protected' },
    { id: 'cross-btc', market: 'BTC/USD', symbol: 'BTC', side: 'short', marginMode: 'cross', accountId: 'cross-account', subaccountIndex: 0, assetId: 2, baseQuantity: .01, baseLots: '100', sizeUsd: 1000, collateralUsd: 1000, entryPrice: 101000, markPrice: 100000, pnlUsd: 10, linkedOrderIds: ['btc-tp', 'btc-sl'], protection: 'protected' },
    { id: 'isolated-eth', market: 'ETH/USD', symbol: 'ETH', side: 'long', marginMode: 'isolated', accountId: 'isolated-account', subaccountIndex: 1, assetId: 3, baseQuantity: .5, baseLots: '500', sizeUsd: 1500, collateralUsd: 500, entryPrice: 2900, markPrice: 3000, pnlUsd: 50, linkedOrderIds: ['eth-tp', 'eth-sl'], protection: 'protected' },
  ];
  const orders: LocalPhoenixOrder[] = positions.flatMap(position => position.linkedOrderIds.map((id, index) => ({ id, market: position.market, symbol: position.symbol, side: position.side, marginMode: position.marginMode, accountId: position.accountId, subaccountIndex: position.subaccountIndex, assetId: position.assetId, positionId: position.id, kind: index === 0 ? 'take-profit' as const : 'stop-loss' as const, triggerPrice: position.markPrice * (index === 0 ? 1.1 : .9), executionPrice: position.markPrice, baseQuantity: position.baseQuantity, sizeUsd: position.sizeUsd, status: 'active' as const, reduceOnly: true as const, fullPosition: true as const, nativeAccount: `${id}-account`, nativeIndex: index })));
  orders.push({ ...orders[4], id: 'loose-isolated-tp', positionId: null, nativeAccount: 'loose-account', nativeIndex: 4 });
  return { owner, network: 'localnet', runtime: 'litesvm', programId, slot: 400, revision: 1, updatedAt: '2026-12-07T20:00:00Z', positions, orders, accounts: [{ id: 'cross-account', subaccountIndex: 0, marginMode: 'cross', collateralUsd: 1000 }, { id: 'isolated-account', subaccountIndex: 1, marginMode: 'isolated', collateralUsd: 500 }] };
}
function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
async function mockLocal(page: Page, options: { submitGate?: () => Promise<void>; prepareError?: () => string | null; workspaceError?: () => boolean } = {}) {
  let workspace = fixture();
  let sequence = 0;
  const prepared = new Map<string, LocalPhoenixPrepared>();
  const calls: { path: string; input: unknown }[] = [];
  const submits: LocalPhoenixSubmitted[] = [];
  await page.addInitScript(() => {
    Object.assign(window, { localWalletCalls: 0, phantom: { solana: { isPhantom: true, connect: async () => { (window as unknown as { localWalletCalls: number }).localWalletCalls++; throw new Error('Local execution must not connect a browser wallet'); }, signTransaction: async () => { (window as unknown as { localWalletCalls: number }).localWalletCalls++; throw new Error('Local execution must use only its fixture signer'); }, disconnect: async () => undefined } } });
  });
  await page.route('**/api/phoenix-local/**', async route => {
    const path = new URL(route.request().url()).pathname.split('/').at(-1)!;
    const input = route.request().method() === 'POST' ? route.request().postDataJSON() : undefined;
    calls.push({ path, input });
    if (path === 'status') return route.fulfill({ json: { ready: true, network: 'localnet', runtime: 'litesvm', owner, programId, markets: ['SOL/USD', 'BTC/USD', 'ETH/USD'] } });
    if (path === 'workspace') return options.workspaceError?.() ? route.fulfill({ status: 503, json: { error: 'Local VM is starting. Retry in a moment.' } }) : route.fulfill({ json: workspace });
    if (path === 'receipts') return route.fulfill({ json: submits.map(result => result.receipt).reverse() });
    if (path === 'reset') { workspace = fixture(); prepared.clear(); submits.length = 0; return route.fulfill({ json: workspace }); }
    if (path === 'prepare') {
      const message = options.prepareError?.();
      if (message) return route.fulfill({ status: 409, json: { error: message } });
      const request = input as LocalPhoenixPrepareRequest;
      const targetIds = request.action === 'close' ? [request.positionId!] : request.orderIds!;
      const target = request.action === 'close' ? workspace.positions.find(position => position.id === request.positionId) : workspace.orders.find(order => request.orderIds?.includes(order.id));
      expect(target).toBeDefined();
      if (request.venue === 'solflare') expect(target?.marginMode).toBe('isolated');
      const id = `local-plan-${++sequence}`;
      const plan: LocalPhoenixPrepared = { id, network: 'localnet', runtime: 'litesvm', messageHash: `immutable-message-${sequence}`, transactionBase64: 'local-unsigned-transaction-fixture', expiresAt: '2030-01-01T00:00:00Z', summary: { action: request.action, targetIds, market: target!.market, marginMode: target!.marginMode, reduceOnly: true, before: clone(workspace), expectedAfter: { positionIdsRemoved: request.action === 'close' ? targetIds : [], orderIdsRemoved: request.action === 'cancel' ? targetIds : [] }, simulation: { ok: true, logs: [`Program ${programId} invoke [1]`, 'Program log: local simulation passed', `Program ${programId} success`], computeUnits: 25000 } } };
      prepared.set(id, plan); return route.fulfill({ json: plan });
    }
    if (path === 'submit') {
      const plan = prepared.get(input.id)!;
      expect(plan).toBeDefined(); expect(input.messageHash).toBe(plan.messageHash);
      await options.submitGate?.();
      const before = clone(workspace);
      workspace = { ...workspace, revision: workspace.revision + 1, slot: workspace.slot + 1, positions: workspace.positions.filter(position => !plan.summary.expectedAfter.positionIdsRemoved.includes(position.id)), orders: workspace.orders.filter(order => !plan.summary.expectedAfter.orderIdsRemoved.includes(order.id)) };
      const receipt: LocalPhoenixReceipt = { id: `receipt-${plan.id}`, network: 'localnet', runtime: 'litesvm', action: plan.summary.action, targetIds: plan.summary.targetIds, signature: `local-signed-proof-${sequence}`, programId, messageHash: plan.messageHash, logs: [`Program ${programId} invoke [1]`, 'Program log: exact local account mutation', `Program ${programId} success`], computeUnits: 24950, before, after: clone(workspace), verified: true, createdAt: '2026-12-07T20:01:00Z' };
      const submitted = { signature: receipt.signature, receipt, workspace: clone(workspace) }; submits.push(submitted);
      return route.fulfill({ json: submitted });
    }
    throw new Error(`Unexpected local API path ${path}`);
  });
  await page.route('**/api/status?**', route => route.fulfill({ json: { network: 'devnet', rpcReachable: true } }));
  return { calls, submits, workspace: () => workspace };
}
async function openLocal(page: Page, view = 'overview') {
  await page.goto(`/app?environment=local${view === 'overview' ? '' : `&view=${view}`}`);
  await expect(page.getByRole('heading', { name: 'Phoenix local test', exact: true })).toBeVisible();
  await expect(page.getByLabel('Local portfolio summary').locator('article').first()).toContainText('$4,000');
}

test('local Phoenix shows cross and isolated positions with an isolated-only Solflare view and no wallet prompt', async ({ page }) => {
  await mockLocal(page); await openLocal(page);
  await expect(page.getByText('Local test · no real funds', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Local open positions').locator('li')).toHaveCount(3);
  await expect(page.getByLabel('Local position inspector').locator('svg.dimensional-arrow')).toHaveCount(2);
  await page.getByRole('tab', { name: 'Solflare Perps', exact: true }).click();
  await expect(page.getByLabel('Local open positions').locator('li')).toHaveCount(1);
  await expect(page.getByLabel('Local open positions')).toContainText('ETH/USD');
  await expect(page.getByLabel('Local portfolio summary').locator('article').first()).toContainText('$4,000');
  await expect(page.getByLabel('Local trigger orders').locator('.pl-order-row')).toHaveCount(3);
  for (const width of [1440, 768, 375]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}px`).toBe(true);
  }
  expect(await page.evaluate(() => (window as unknown as { localWalletCalls: number }).localWalletCalls)).toBe(0);
});

test('local close and exact cancellation produce separate receipts while preserving unrelated accounts, then reset for a retake', async ({ page }) => {
  test.setTimeout(90_000);
  const mock = await mockLocal(page); await openLocal(page);
  await page.getByRole('button', { name: 'Review local close', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Review local position close' })).toBeVisible();
  await expect(dialog).toContainText('dedicated fixture signer');
  await expect(dialog.getByLabel('Local transaction simulation')).toContainText('Simulation passed');
  expect(mock.workspace().positions).toHaveLength(3);
  expect(mock.calls.filter(call => call.path === 'submit')).toHaveLength(0);
  await dialog.getByRole('button', { name: 'Approve local transaction', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const receipt = page.getByLabel('Local execution receipt').first();
  await expect(receipt).toContainText('Local transaction verified');
  await expect(receipt).toContainText('local-signed-proof-1');
  expect(mock.workspace().positions.map(position => position.id)).toEqual(['cross-btc', 'isolated-eth']);
  expect(mock.workspace().orders).toHaveLength(7);
  await receipt.getByText('Execution logs', { exact: true }).click();
  await expect(receipt.locator('pre')).toContainText(`Program ${programId} success`);
  await expect(receipt.locator('a[href*="solscan"]')).toHaveCount(0);
  const downloadEvent = page.waitForEvent('download');
  await receipt.getByRole('button', { name: 'Download local receipt', exact: true }).click();
  const downloaded = await downloadEvent;
  const saved = JSON.parse(await fs.readFile((await downloaded.path())!, 'utf8'));
  expect(saved).toMatchObject({ network: 'localnet', runtime: 'litesvm', action: 'close', verified: true });
  await page.getByRole('button', { name: 'Open orders', exact: true }).click();
  await page.getByRole('button', { name: 'Review cancellation sol-tp', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'Review local order cancellation' })).toBeVisible();
  await expect(dialog.locator('.pl-review-orders li')).toHaveCount(1);
  await expect(dialog.locator('.pl-review-orders')).toContainText('Take Profit');
  await expect(dialog.locator('.pl-review-orders')).not.toContainText('Stop Loss');
  await dialog.getByRole('button', { name: 'Approve local transaction', exact: true }).click();
  await expect(page.getByLabel('Local execution receipt')).toHaveCount(2);
  expect(mock.workspace().positions.map(position => position.id)).toEqual(['cross-btc', 'isolated-eth']);
  expect(mock.workspace().orders.map(order => order.id)).toEqual(['sol-sl', 'btc-tp', 'btc-sl', 'eth-tp', 'eth-sl', 'loose-isolated-tp']);
  expect(mock.submits[1].receipt.targetIds).toEqual(['sol-tp']);
  await page.reload();
  await expect(page.getByLabel('Local execution receipt')).toHaveCount(2);
  await expect(page.getByLabel('Local portfolio summary').locator('article').last()).toContainText('2');
  await page.getByRole('button', { name: 'Reset local test', exact: true }).click();
  await expect(page.getByLabel('Local open positions').locator('li')).toHaveCount(3);
  await expect(page.getByLabel('Local trigger orders').locator('.pl-order-row')).toHaveCount(7);
  await expect(page.getByLabel('Local execution receipt')).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel('Local portfolio summary').locator('article').last()).toContainText('0');
  await expect(page.getByLabel('Local execution receipt')).toHaveCount(0);
  expect(mock.workspace().revision).toBe(1);
});

test('Solflare local cancellation targets only the chosen isolated trigger', async ({ page }) => {
  const mock = await mockLocal(page); await openLocal(page, 'orders');
  await page.getByRole('tab', { name: 'Solflare Perps', exact: true }).click();
  await expect(page.getByLabel('Local trigger orders').locator('.pl-order-row')).toHaveCount(3);
  await page.getByRole('button', { name: 'Review cancellation eth-sl', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Approve local transaction', exact: true }).click();
  await expect(page.getByLabel('Local execution receipt')).toContainText('Local transaction verified');
  const prepare = mock.calls.find(call => call.path === 'prepare');
  expect(prepare?.input).toMatchObject({ action: 'cancel', orderIds: ['eth-sl'], venue: 'solflare' });
  expect(mock.workspace().positions).toHaveLength(3);
  expect(mock.workspace().orders.map(order => order.id)).toEqual(['sol-tp', 'sol-sl', 'btc-tp', 'btc-sl', 'eth-tp', 'loose-isolated-tp']);
});

test('local connection and simulation failures remain actionable without submitting an action', async ({ page }) => {
  let unavailable = true; let prepareError: string | null = 'Simulation rejected this stale local revision. Refresh and retry.';
  const mock = await mockLocal(page, { workspaceError: () => unavailable, prepareError: () => prepareError });
  await page.goto('/app?environment=local');
  await expect(page.getByRole('alert')).toContainText('Local VM is starting');
  await expect(page.getByRole('button', { name: 'Review local close', exact: true })).toHaveCount(0);
  unavailable = false;
  await page.getByRole('button', { name: 'Retry local connection', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Review local close', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Review local close', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Simulation rejected this stale local revision');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(mock.calls.filter(call => call.path === 'submit')).toHaveLength(0);
  prepareError = null;
  await page.getByRole('button', { name: 'Review local close', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('local approval waits for exact execution and cannot be dismissed or submitted twice while pending', async ({ page }) => {
  let finish: (() => void) | undefined;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const mock = await mockLocal(page, { submitGate: () => pending }); await openLocal(page);
  await page.getByRole('button', { name: 'Review local close', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Review local close', exact: true }).click();
  await dialog.getByRole('button', { name: 'Approve local transaction', exact: true }).click();
  await expect(dialog).toHaveAttribute('aria-busy', 'true');
  await page.mouse.click(5, 5);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Close dialog', exact: true })).toBeDisabled();
  expect(mock.calls.filter(call => call.path === 'submit')).toHaveLength(1);
  finish?.();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel('Local execution receipt')).toContainText('Local transaction verified');
});
