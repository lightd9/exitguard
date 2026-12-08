import { createPublicKey, verify } from 'node:crypto';
import { VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';

/** The relay accepts only the exact server-prepared message, signed by every
 * required signer. It never accepts a wallet-supplied replacement instruction. */
export function validateSignedTransaction(preparedBase64: string, signedBase64: string) {
  const bytes = Buffer.from(signedBase64, 'base64');
  if (bytes.length > 1232) throw new Error('The signed transaction exceeds the Solana packet limit.');
  const signed = VersionedTransaction.deserialize(bytes);
  const prepared = VersionedTransaction.deserialize(Buffer.from(preparedBase64, 'base64'));
  const message = Buffer.from(signed.message.serialize());
  if (!message.equals(Buffer.from(prepared.message.serialize()))) {
    throw new Error('Signed transaction differs from the reviewed plan.');
  }
  const required = signed.message.header.numRequiredSignatures;
  if (!required || signed.signatures.length !== required) throw new Error('Required transaction signatures are missing.');
  for (let i = 0; i < required; i++) {
    const publicKey = createPublicKey({ key: Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      signed.message.staticAccountKeys[i].toBuffer(),
    ]), format: 'der', type: 'spki' });
    if (!verify(null, message, publicKey, signed.signatures[i])) {
      throw new Error('A required wallet signature is missing or invalid.');
    }
  }
  return { bytes, signed, signature: bs58.encode(signed.signatures[0]) };
}
