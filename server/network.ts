import type { Connection } from '@solana/web3.js';
import type { Network } from '../src/types.js';
import { getConnection, ProtocolError } from './protocol.js';

// Genesis identity is stable and prevents a misconfigured devnet RPC from
// silently preparing or sending mainnet transactions under a devnet label.
export const NETWORK_GENESIS: Record<Network, string> = {
  'mainnet-beta': '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
};
const checked = new Map<Connection, { network: Network; until: number }>();

export async function verifyConnectionNetwork(connection: Connection, network: Network): Promise<void> {
  const genesis = await connection.getGenesisHash();
  if (genesis !== NETWORK_GENESIS[network]) {
    throw new ProtocolError('RPC_NETWORK_MISMATCH', `The configured RPC is not Solana ${network === 'devnet' ? 'Devnet' : 'Mainnet'}. No transaction was prepared or sent.`, 503);
  }
}

export async function verifiedConnection(network: Network): Promise<Connection> {
  const connection = getConnection(network);
  const prior = checked.get(connection);
  if (!prior || prior.network !== network || prior.until < Date.now()) {
    await verifyConnectionNetwork(connection, network);
    checked.set(connection, { network, until: Date.now() + 30_000 });
  }
  return connection;
}
