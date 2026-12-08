// Read-only deployed program download, following Rise's official LiteSVM cache implementation.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Connection, PublicKey } from '@solana/web3.js';

const directory = resolve(process.env.PHOENIX_LOCAL_PROGRAMS ?? './programs');
const rpcUrl = process.env.PHOENIX_MAINNET_RPC_URL ?? 'https://api.mainnet-beta.solana.com';
const connection = new Connection(rpcUrl, 'confirmed');
const loader = new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
mkdirSync(directory, { recursive: true });
const artifacts = [];
for (const [name, programId] of [
  ['phoenix_eternal', 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih'],
  ['phoenix_ember_program', 'EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy'],
]) {
  const program = await connection.getAccountInfo(new PublicKey(programId));
  if (!program?.executable || !program.owner.equals(loader) || program.data.readUInt32LE(0) !== 2) throw new Error(`Expected upgradeable program ${programId}.`);
  const programDataAddress = new PublicKey(program.data.subarray(4, 36));
  const response = await connection.getAccountInfoAndContext(programDataAddress);
  const programData = response.value;
  if (!programData || !programData.owner.equals(loader) || programData.data.readUInt32LE(0) !== 3) throw new Error(`Expected program data for ${programId}.`);
  const bytes = programData.data.subarray(45);
  if (!bytes.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) throw new Error('Program artifact does not have an ELF header.');
  writeFileSync(resolve(directory, `${name}.so`), bytes);
  artifacts.push({ name, programId, programDataAddress: programDataAddress.toBase58(), slot: response.context.slot, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  console.log(`Downloaded ${name}: ${bytes.length} bytes`);
}
writeFileSync(resolve(directory, 'provenance.json'), JSON.stringify({ fetchedAt: new Date().toISOString(), source: 'Solana mainnet getAccountInfo (read-only)', artifacts }, null, 2));
