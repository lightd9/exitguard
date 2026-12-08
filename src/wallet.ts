import { getWallets } from '@wallet-standard/app';
import { Transaction, VersionedTransaction } from '@solana/web3.js';
import type { Wallet, WalletAccount } from '@wallet-standard/base';
import type { Network } from './types.js';

export interface WalletConnection {
  id: string; name: string; icon?: string; owner: string; network: Network;
  readonly canSign: boolean;
  readonly signingUnavailableReason: string | null;
  /** Rebind transaction signing to a cluster without requesting wallet access again. */
  withNetwork: (network: Network) => WalletConnection;
  sign: (transaction: Uint8Array) => Promise<Uint8Array>;
  disconnect: () => Promise<void>;
}
interface InjectedProvider {
  isPhantom?: boolean; isSolflare?: boolean; publicKey?: { toString(): string };
  connect: () => Promise<{ publicKey: { toString(): string } }>;
  disconnect: () => Promise<void>;
  signTransaction: (transaction: Transaction | VersionedTransaction) => Promise<Transaction | VersionedTransaction>;
}
declare global { interface Window { phantom?: { solana?: InjectedProvider }; solana?: InjectedProvider; solflare?: InjectedProvider; } }

function standardWallets(): Wallet[] {
  return getWallets().get().filter(w => w.features['standard:connect'] && w.features['solana:signTransaction']);
}
export function getWalletOptions() {
  const standard = standardWallets().map(w => ({ id: `standard:${w.name}`, name: w.name, icon: w.icon as string }));
  const providers = injectedProviders();
  for (const [id, name] of [['phantom', 'Phantom'], ['solflare', 'Solflare']] as const) {
    if (providers[id] && !standard.some(w => w.name.toLowerCase().includes(id))) standard.push({ id, name, icon: '' });
  }
  return standard;
}
function injectedProviders(): Record<string, InjectedProvider | undefined> {
  return { phantom: window.phantom?.solana ?? (window.solana?.isPhantom ? window.solana : undefined), solflare: window.solflare };
}
const walletChain = (network: Network) => network === 'devnet' ? 'solana:devnet' : 'solana:mainnet';
const networkName = (network: Network) => network === 'devnet' ? 'Solana Devnet' : 'Solana Mainnet';

function standardConnection(wallet: Wallet, id: string, owner: string, network: Network): WalletConnection {
  const chain = walletChain(network);
  const currentAccount = () => wallet.accounts.find(account => account.address === owner);
  const unavailableReason = () => {
    const account = currentAccount();
    if (!account) return 'The wallet account changed. Reconnect the original account before signing.';
    if (!account.chains.includes(chain) || !wallet.chains.includes(chain)) return `${wallet.name} is connected. Signing is unavailable on ${networkName(network)} for this account.`;
    if (!account.features.includes('solana:signTransaction') || !wallet.features['solana:signTransaction']) return `${wallet.name} is connected, but this account does not support transaction signing.`;
    return null;
  };
  return {
    id, name: wallet.name, icon: wallet.icon, owner, network,
    get canSign() { return unavailableReason() === null; },
    get signingUnavailableReason() { return unavailableReason(); },
    withNetwork: next => standardConnection(wallet, id, owner, next),
    sign: async transaction => {
      const reason = unavailableReason();
      if (reason) throw new Error(reason);
      const signFeature = wallet.features['solana:signTransaction'] as { signTransaction(input: { account: WalletAccount; transaction: Uint8Array; chain: string }): Promise<{ signedTransaction: Uint8Array }[]> };
      const [signed] = await signFeature.signTransaction({ account: currentAccount()!, transaction, chain });
      if (!signed) throw new Error('Wallet did not return a signed transaction.');
      return signed.signedTransaction;
    },
    disconnect: async () => {
      const feature = wallet.features['standard:disconnect'] as { disconnect(): Promise<void> } | undefined;
      await feature?.disconnect();
    },
  };
}

function injectedConnection(provider: InjectedProvider, id: string, owner: string, network: Network): WalletConnection {
  const unavailableReason = () => provider.publicKey?.toString() === owner ? null : 'Wallet account changed. Reconnect the original account before signing.';
  return {
    id, name: id === 'phantom' ? 'Phantom' : 'Solflare', owner, network,
    get canSign() { return unavailableReason() === null; },
    get signingUnavailableReason() { return unavailableReason(); },
    withNetwork: next => injectedConnection(provider, id, owner, next),
    sign: async bytes => {
      const reason = unavailableReason();
      if (reason) throw new Error(reason);
      const transaction = VersionedTransaction.deserialize(bytes);
      const signed = await provider.signTransaction(transaction);
      return signed.serialize();
    },
    disconnect: () => provider.disconnect(),
  };
}

export async function connectBrowserWallet(id?: string, network: Network = 'devnet'): Promise<WalletConnection> {
  const options = getWalletOptions();
  const chosen = id ?? options[0]?.id;
  if (!chosen) throw new Error('No compatible wallet found. Install Phantom or Solflare, then refresh. You can also inspect an address without connecting.');
  if (chosen.startsWith('standard:')) {
    const wallet = standardWallets().find(w => `standard:${w.name}` === chosen);
    if (!wallet) throw new Error('Wallet is no longer available. Refresh and try again.');
    const connect = wallet.features['standard:connect'] as { connect(input?: { silent: boolean }): Promise<{ accounts: readonly WalletAccount[] }> };
    const result = await connect.connect({ silent: false });
    const chain = walletChain(network);
    const signingAccounts = result.accounts.filter(account => account.features.includes('solana:signTransaction') && account.chains.some(value => value.startsWith('solana:')));
    // Authorization identifies the wallet independently of the selected cluster.
    // An unsupported cluster is still usable for read-only portfolio inspection.
    const account = signingAccounts.find(account => account.chains.includes(chain)) ?? signingAccounts[0];
    if (!account) throw new Error('Choose a Solana wallet account that supports signing transactions.');
    return standardConnection(wallet, chosen, account.address, network);
  }
  const provider = injectedProviders()[chosen];
  if (!provider) throw new Error('This wallet is not installed or enabled in this browser.');
  const connected = await provider.connect();
  const owner = connected.publicKey.toString();
  return injectedConnection(provider, chosen, owner, network);
}
