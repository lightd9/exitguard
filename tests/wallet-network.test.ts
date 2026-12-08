import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { getWallets } from '@wallet-standard/app';
import type { Wallet, WalletAccount } from '@wallet-standard/base';
import { Keypair, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { connectBrowserWallet } from '../src/wallet';

// Registration works without a browser; injected providers use this minimal window.
const registry = getWallets();
const ownerKey = Keypair.generate().publicKey;
const owner = ownerKey.toBase58();
const other = Keypair.generate().publicKey.toBase58();
const bothChains = ['solana:devnet', 'solana:mainnet'] as const;
const bytes = new Uint8Array([1, 2, 3]);

function browser(t: TestContext, value: object = {}) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'window', previous); else Reflect.deleteProperty(globalThis, 'window'); });
}

function standardFixture(t: TestContext, chains: readonly string[] = bothChains) {
  browser(t);
  let accounts: readonly WalletAccount[] = [{ address: owner, publicKey: ownerKey.toBytes(), chains: chains as WalletAccount['chains'], features: ['solana:signTransaction'] }];
  const calls = { connect: 0, disconnect: 0, signs: [] as { account: WalletAccount; transaction: Uint8Array; chain: string }[] };
  const wallet: Wallet = {
    version: '1.0.0', name: `Network test ${Math.random()}`, icon: 'data:image/svg+xml;base64,', chains: chains as Wallet['chains'],
    get accounts() { return accounts; },
    features: {
      'standard:connect': { connect: async () => { calls.connect++; return { accounts }; } },
      'standard:disconnect': { disconnect: async () => { calls.disconnect++; } },
      'solana:signTransaction': { signTransaction: async (input: { account: WalletAccount; transaction: Uint8Array; chain: string }) => { calls.signs.push(input); return [{ signedTransaction: input.transaction }]; } },
    },
  };
  const unregister = registry.register(wallet); t.after(unregister);
  return { wallet, calls, setAccounts: (next: readonly WalletAccount[]) => { accounts = next; } };
}

test('network switches keep Wallet Standard authorization and use the selected signing chain', async t => {
  const { wallet, calls } = standardFixture(t);
  const devnet = await connectBrowserWallet(`standard:${wallet.name}`, 'devnet');
  const mainnet = devnet.withNetwork('mainnet-beta');
  const devnetAgain = mainnet.withNetwork('devnet');
  assert.equal(mainnet.owner, owner); assert.equal(mainnet.id, devnet.id);
  assert.equal(mainnet.network, 'mainnet-beta'); assert.equal(mainnet.canSign, true);
  assert.equal(devnetAgain.network, 'devnet'); assert.equal(devnetAgain.canSign, true);
  await devnet.sign(bytes); await mainnet.sign(bytes); await devnetAgain.sign(bytes);
  assert.deepEqual(calls.signs.map(input => input.chain), ['solana:devnet', 'solana:mainnet', 'solana:devnet']);
  assert.ok(calls.signs.every(input => input.account.address === owner && input.transaction === bytes));
  assert.equal(calls.connect, 1); assert.equal(calls.disconnect, 0);
  await mainnet.disconnect(); assert.equal(calls.disconnect, 1);
});

test('an unsupported cluster keeps the connected identity and blocks signing until switching back', async t => {
  const { wallet, calls } = standardFixture(t, ['solana:devnet']);
  const devnet = await connectBrowserWallet(`standard:${wallet.name}`, 'devnet');
  const mainnet = devnet.withNetwork('mainnet-beta');
  assert.equal(mainnet.owner, owner); assert.equal(mainnet.name, wallet.name);
  assert.equal(mainnet.canSign, false);
  assert.match(mainnet.signingUnavailableReason!, /connected.*Signing is unavailable on Solana Mainnet/);
  await assert.rejects(() => mainnet.sign(bytes), /Signing is unavailable on Solana Mainnet/);
  assert.equal(calls.signs.length, 0); assert.equal(calls.connect, 1); assert.equal(calls.disconnect, 0);
  const restored = mainnet.withNetwork('devnet');
  assert.equal(restored.canSign, true); assert.equal(restored.signingUnavailableReason, null);
  await restored.sign(bytes); assert.equal(calls.signs.length, 1);
});

test('a wallet can connect for inspection when its account does not support the selected cluster', async t => {
  const { wallet, calls } = standardFixture(t, ['solana:mainnet']);
  const devnet = await connectBrowserWallet(`standard:${wallet.name}`, 'devnet');
  assert.equal(devnet.owner, owner); assert.equal(devnet.canSign, false);
  await assert.rejects(() => devnet.sign(bytes), /Signing is unavailable on Solana Devnet/);
  assert.equal(devnet.withNetwork('mainnet-beta').canSign, true);
  assert.equal(calls.connect, 1); assert.equal(calls.signs.length, 0);
});

test('Wallet Standard account, chain and signing-feature revocations are checked for every signature', async t => {
  const { wallet, calls, setAccounts } = standardFixture(t);
  const connected = await connectBrowserWallet(`standard:${wallet.name}`, 'devnet');
  setAccounts([{ ...wallet.accounts[0], address: other }]);
  assert.equal(connected.canSign, false);
  await assert.rejects(() => connected.sign(bytes), /wallet account changed/);
  setAccounts([{ address: owner, publicKey: ownerKey.toBytes(), chains: ['solana:mainnet'], features: ['solana:signTransaction'] }]);
  await assert.rejects(() => connected.sign(bytes), /Signing is unavailable on Solana Devnet/);
  setAccounts([{ ...wallet.accounts[0], chains: bothChains, features: [] }]);
  await assert.rejects(() => connected.sign(bytes), /does not support transaction signing/);
  assert.equal(calls.signs.length, 0);
});

test('injected wallets retain authorization across clusters and reject a changed account', async t => {
  const calls = { connect: 0, disconnect: 0, sign: 0 };
  let selectedOwner = owner;
  const provider = {
    get publicKey() { return { toString: () => selectedOwner }; },
    connect: async () => { calls.connect++; return { publicKey: { toString: () => owner } }; },
    disconnect: async () => { calls.disconnect++; },
    signTransaction: async (transaction: VersionedTransaction) => { calls.sign++; return transaction; },
  };
  browser(t, { phantom: { solana: provider } });
  const connected = await connectBrowserWallet('phantom', 'devnet');
  const mainnet = connected.withNetwork('mainnet-beta');
  const devnet = mainnet.withNetwork('devnet');
  assert.equal(mainnet.owner, owner); assert.equal(mainnet.canSign, true); assert.equal(devnet.canSign, true);
  const transaction = new VersionedTransaction(new TransactionMessage({ payerKey: ownerKey, recentBlockhash: other, instructions: [] }).compileToV0Message());
  await devnet.sign(transaction.serialize());
  assert.deepEqual(calls, { connect: 1, disconnect: 0, sign: 1 });
  selectedOwner = other;
  assert.equal(devnet.canSign, false);
  await assert.rejects(() => devnet.sign(transaction.serialize()), /Wallet account changed/);
  assert.deepEqual(calls, { connect: 1, disconnect: 0, sign: 1 });
});
