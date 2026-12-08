import test from 'node:test';
import assert from 'node:assert/strict';
import { Connection } from '@solana/web3.js';
import { NETWORK_GENESIS, verifyConnectionNetwork } from '../server/network';

test('devnet operations reject an RPC that actually serves mainnet', async () => {
  const connection = new Connection('http://127.0.0.1:8899');
  connection.getGenesisHash = async () => NETWORK_GENESIS['mainnet-beta'];
  await assert.rejects(verifyConnectionNetwork(connection, 'devnet'), /not Solana Devnet/);
});

test('mainnet operations reject a devnet RPC and matching networks pass', async () => {
  const connection = new Connection('http://127.0.0.1:8899');
  connection.getGenesisHash = async () => NETWORK_GENESIS.devnet;
  await assert.rejects(verifyConnectionNetwork(connection, 'mainnet-beta'), /not Solana Mainnet/);
  await verifyConnectionNetwork(connection, 'devnet');
  connection.getGenesisHash = async () => NETWORK_GENESIS['mainnet-beta'];
  await verifyConnectionNetwork(connection, 'mainnet-beta');
});
