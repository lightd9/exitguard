import { Keypair, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import type { Network } from '../src/types.js';

/**
 * Optional hosted demo signer. The secret is read only from the server
 * environment and is never returned to the browser. It is intentionally
 * devnet-only; production deployments must use a disposable, capped wallet.
 */
function decodeSecret(value: string): Uint8Array {
  const text = value.trim();
  if (text.startsWith('[')) {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed) || parsed.some(item => !Number.isInteger(item) || item < 0 || item > 255)) throw new Error('DEMO_DEVNET_KEYPAIR must be a JSON byte array or base58 keypair.');
    return Uint8Array.from(parsed as number[]);
  }
  return Uint8Array.from(bs58.decode(text));
}

export interface DemoSigner {
  owner: string;
  keypair: Keypair;
}

export function getDemoSigner(): DemoSigner | null {
  const raw = process.env.DEMO_DEVNET_KEYPAIR;
  if (!raw) return null;
  try {
    const bytes = decodeSecret(raw);
    if (bytes.length !== 64) throw new Error('DEMO_DEVNET_KEYPAIR must contain exactly 64 bytes.');
    const keypair = Keypair.fromSecretKey(bytes);
    return { owner: keypair.publicKey.toBase58(), keypair };
  } catch (error) {
    throw new Error(`The hosted devnet demo signer is invalid: ${error instanceof Error ? error.message : 'invalid keypair'}`);
  }
}

export function signDemoTransaction(transactionBase64: string, signer: DemoSigner, network: Network, owner: string): string {
  if (network !== 'devnet') throw new Error('The hosted demo signer is restricted to Solana devnet.');
  if (owner !== signer.owner) throw new Error('The hosted demo signer does not own this reviewed action.');
  const transaction = VersionedTransaction.deserialize(Buffer.from(transactionBase64, 'base64'));
  transaction.sign([signer.keypair]);
  return Buffer.from(transaction.serialize()).toString('base64');
}
