import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, SystemProgram, TransactionMessage, VersionedTransaction } from '@solana/web3.js';
import { validateSignedTransaction } from '../server/transactions';

const payer = Keypair.generate();
const recipient = Keypair.generate().publicKey;
function makeTransaction(lamports = 1) {
  return new VersionedTransaction(new TransactionMessage({
    payerKey: payer.publicKey, recentBlockhash: Keypair.generate().publicKey.toBase58(),
    instructions: [SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: recipient, lamports })],
  }).compileToV0Message());
}
const encode = (tx: VersionedTransaction) => Buffer.from(tx.serialize()).toString('base64');

test('relay accepts the exact prepared message with a valid required wallet signature', () => {
  const tx = makeTransaction(); const prepared = encode(tx); tx.sign([payer]);
  const checked = validateSignedTransaction(prepared, encode(tx));
  assert.deepEqual(checked.bytes, Buffer.from(tx.serialize()));
  assert.ok(checked.signature.length >= 80);
});

test('relay rejects unsigned bytes and corrupted signatures', () => {
  const tx = makeTransaction(); const prepared = encode(tx);
  assert.throws(() => validateSignedTransaction(prepared, prepared), /signature.*invalid/);
  tx.sign([payer]); tx.signatures[0][0] ^= 1;
  assert.throws(() => validateSignedTransaction(prepared, encode(tx)), /signature.*invalid/);
});

test('relay rejects a wallet-signed replacement message', () => {
  const prepared = encode(makeTransaction()); const replacement = makeTransaction(1000); replacement.sign([payer]);
  assert.throws(() => validateSignedTransaction(prepared, encode(replacement)), /differs from the reviewed plan/);
});
