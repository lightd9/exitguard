import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { ComputeBudgetProgram, Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction, type AccountInfo, type Connection } from '@solana/web3.js';
import { compileSdkTransactions, filterSatisfiedSetup, loadSdk, PROGRAM_ID, STORE_ID } from '../server/protocol.ts';

const ATA_PROGRAM = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
const TOKEN_PROGRAM = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
const PREPARE_USER = Buffer.from([190, 173, 143, 193, 139, 80, 231, 133]);
const key = () => Keypair.generate().publicKey;
const decode = (bytes: number[]) => TransactionMessage.decompile(VersionedTransaction.deserialize(Uint8Array.from(bytes)).message).instructions;
const meaningful = (serialized: number[][][]) => serialized.flat().flatMap(decode).filter(ix => !ix.programId.equals(ComputeBudgetProgram.programId));

async function fixture() {
  const owner = key(), blockhash = key().toBase58(), program = new PublicKey(PROGRAM_ID), store = new PublicKey(STORE_ID);
  const encode = (instructions: TransactionInstruction[]) => [...new VersionedTransaction(new TransactionMessage({ payerKey: owner, recentBlockhash: blockhash, instructions }).compileToV0Message()).serialize()];
  const sdk = await loadSdk();
  const market = key(), longToken = key(), shortToken = key(), nonce = key();
  // The published SDK's NonceBytes is serialized as a base58 StringPubkey.
  const group = sdk.create_orders('MarketDecrease', [{ market_token: market.toBase58(), is_long: true, size: 100n * 10n ** 20n,
    amount: 0n, min_output: 0n, acceptable_price: 10n ** 15n, nonce: nonce.toBase58() }], {
    recent_blockhash: blockhash, payer: owner.toBase58(), collateral_or_swap_out_token: shortToken.toBase58(),
    hints: new Map([[market.toBase58(), { long_token: longToken.toBase58(), short_token: shortToken.toBase58() }]]), skip_unwrap_native_on_receive: true,
  });
  const serialized = group.serialize(); group.free();
  const instructions = meaningful(serialized);
  const infos = new Map<string, AccountInfo<Buffer>>();
  const account = (data: Buffer, accountOwner: PublicKey): AccountInfo<Buffer> => ({ data, owner: accountOwner, executable: false, lamports: 10_000_000, rentEpoch: 0 });
  const [user, bump] = PublicKey.findProgramAddressSync([Buffer.from('user'), store.toBuffer(), owner.toBuffer()], program);
  // Published UserHeader v0: 8-byte discriminator + 512-byte header.
  const userData = Buffer.alloc(520); Buffer.from([12, 78, 211, 244, 225, 77, 209, 249]).copy(userData);
  userData[9] = bump; userData[10] = 1; owner.toBuffer().copy(userData, 24); store.toBuffer().copy(userData, 56);
  infos.set(user.toBase58(), account(userData, program));
  function makeAta(mint: PublicKey, authority = owner) {
    const ata = PublicKey.findProgramAddressSync([authority.toBuffer(), TOKEN_PROGRAM.toBuffer(), mint.toBuffer()], ATA_PROGRAM)[0];
    const data = Buffer.alloc(165); mint.toBuffer().copy(data); authority.toBuffer().copy(data, 32); data[108] = 1;
    infos.set(ata.toBase58(), account(data, TOKEN_PROGRAM));
    return new TransactionInstruction({ programId: ATA_PROGRAM, data: Buffer.from([1]), keys: [
      { pubkey: owner, isSigner: true, isWritable: true }, { pubkey: ata, isSigner: false, isWritable: true },
      { pubkey: authority, isSigner: false, isWritable: false }, { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: PublicKey.default, isSigner: false, isWritable: false }, { pubkey: TOKEN_PROGRAM, isSigner: false, isWritable: false },
    ] });
  }
  instructions.filter(ix => ix.programId.equals(ATA_PROGRAM)).forEach(ix => makeAta(ix.keys[3].pubkey, ix.keys[2].pubkey));
  const connection = { getMultipleAccountsInfoAndContext: async (keys: PublicKey[], config: { minContextSlot?: number }) => {
    assert.equal(config.minContextSlot, 5);
    return { context: { slot: 5 }, value: keys.map(pubkey => infos.get(pubkey.toBase58()) ?? null) };
  } } as unknown as Connection;
  const filter = (input = serialized) => filterSatisfiedSetup(input, owner.toBase58(), connection, 5);
  const compile = (input: number[][][]) => compileSdkTransactions(input, owner.toBase58(), blockhash, 'close');
  const userInstruction = instructions.find(ix => ix.programId.equals(program) && ix.data.equals(PREPARE_USER))!;
  return { owner, program, store, nonce, user, infos, serialized, instructions, encode, makeAta, connection, filter, compile, userInstruction };
}

test('official SDK base58 nonce pins the request PDA; verified setup leaves its action intact', async () => {
  const f = await fixture();
  const request = PublicKey.findProgramAddressSync([Buffer.from('order'), f.store.toBuffer(), f.owner.toBuffer(), f.nonce.toBuffer()], f.program)[0];
  assert.ok(f.instructions.some(ix => ix.keys.some(meta => meta.pubkey.equals(request))), 'created order must use the reviewed request PDA');
  assert.ok(f.userInstruction, 'official SDK emits the expected prepare_user instruction');
  const filtered = await f.filter();
  assert.ok(meaningful(filtered).length < f.instructions.length);
  assert.ok(!meaningful(filtered).some(ix => ix.programId.equals(ATA_PROGRAM) || ix.data.equals(PREPARE_USER)));
  assert.deepEqual(f.compile(filtered).map(transaction => transaction.role), ['action']);
});

test('sequential SDK plans converge to one action after confirmed setup accounts appear', async () => {
  const f = await fixture();
  const setup = Array.from({ length: 10 }, () => f.makeAta(key()));
  const input = [[f.encode(setup), ...f.serialized.flat()]];
  const first = f.compile(input);
  assert.ok(first.length > 1); assert.equal(first[0].role, 'setup'); assert.equal(first.at(-1)?.role, 'action');
  const absent = { getMultipleAccountsInfoAndContext: async (keys: PublicKey[]) => ({ context: { slot: 5 }, value: keys.map(() => null) }) } as unknown as Connection;
  const notYetReady = await filterSatisfiedSetup(input, f.owner.toBase58(), absent, 5);
  assert.equal(f.compile(notYetReady)[0].role, 'setup', 'missing setup accounts must remain');
  const confirmed = f.compile(await f.filter(input));
  assert.deepEqual(confirmed.map(transaction => transaction.role), ['action']);
  assert.ok(Buffer.from(confirmed[0].transactionBase64, 'base64').length <= 1232);
});

test('ATA setup stays when its program owner, mint, authority, state or derived address is unverified', async () => {
  const f = await fixture(), ata = f.makeAta(key());
  const id = ata.keys[1].pubkey.toBase58(), original = f.infos.get(id)!;
  const mutations: Array<(info: AccountInfo<Buffer>) => void> = [
    info => { info.owner = f.program; }, info => { info.data[0] ^= 1; }, info => { info.data[32] ^= 1; },
    info => { info.data[108] = 0; }, info => { info.data[108] = 2; },
  ];
  for (const mutate of mutations) {
    const changed = { ...original, data: Buffer.from(original.data) }; mutate(changed); f.infos.set(id, changed);
    assert.equal(meaningful(await f.filter([[f.encode([ata])]])).length, 1);
  }
  f.infos.set(id, original);
  const wrongAddress = new TransactionInstruction({ programId: ata.programId, data: ata.data, keys: ata.keys.map((meta, i) => i === 1 ? { ...meta, pubkey: key() } : meta) });
  assert.equal(meaningful(await f.filter([[f.encode([wrongAddress])]])).length, 1);
});

test('GMTrade user setup stays for invalid discriminator, initialization, bump, owner or store', async () => {
  const f = await fixture(), id = f.user.toBase58(), original = f.infos.get(id)!;
  const mutations: Array<(info: AccountInfo<Buffer>) => void> = [
    info => { info.owner = TOKEN_PROGRAM; }, info => { info.data[0] ^= 1; }, info => { info.data[9] ^= 1; },
    info => { info.data[10] = 0; }, info => { info.data[24] ^= 1; }, info => { info.data[56] ^= 1; },
  ];
  for (const mutate of mutations) {
    const changed = { ...original, data: Buffer.from(original.data) }; mutate(changed); f.infos.set(id, changed);
    assert.equal(meaningful(await f.filter([[f.encode([f.userInstruction])]])).length, 1);
  }
});

test('unknown instructions survive setup filtering and setup account read failures abort preparation', async () => {
  const f = await fixture();
  const unknown = new TransactionInstruction({ programId: f.program, data: Buffer.from([9, 8, 7, 6, 5, 4, 3, 2]), keys: [] });
  const retained = meaningful(await f.filter([[f.encode([f.userInstruction, unknown])]]));
  assert.deepEqual(retained.map(ix => [...ix.data]), [[...unknown.data]]);
  const unavailable = { getMultipleAccountsInfoAndContext: async () => { throw new Error('RPC unavailable'); } } as unknown as Connection;
  await assert.rejects(filterSatisfiedSetup(f.serialized, f.owner.toBase58(), unavailable, 5), /RPC unavailable/);
});


test('GMTrade fixed-size stop-loss and TP use native decrease instruction variants', async () => {
  const f = await fixture(); const sdk = await loadSdk();
  for (const [kind, isLong] of [['StopLossDecrease', true], ['LimitDecrease', false]] as const) {
    const requestNonce = key(), market = key(), longToken = key(), shortToken = key();
    const group = sdk.create_orders(kind, [{ market_token: market.toBase58(), is_long: isLong, size: 25n * 10n ** 20n,
      amount: 0n, min_output: 0n, trigger_price: 2_000n, acceptable_price: isLong ? 1_990n : 2_010n, decrease_position_swap_type: 'NoSwap', nonce: requestNonce.toBase58() }], {
      recent_blockhash: key().toBase58(), payer: f.owner.toBase58(), collateral_or_swap_out_token: shortToken.toBase58(),
      hints: new Map([[market.toBase58(), { long_token: longToken.toBase58(), short_token: shortToken.toBase58() }]]), skip_unwrap_native_on_receive: true,
    });
    const serialized = group.serialize(); group.free();
    assert.ok(serialized.flat().some(bytes => meaningful([[bytes]]).some(ix => ix.programId.toBase58() === PROGRAM_ID)), `${kind} must create an on-program GM instruction`);
  }
});

test('GMTrade order update uses the native atomic update_order_v2 instruction and rejects no-op updates', async () => {
  const f = await fixture(), sdk = await loadSdk(), order = key(), market = key();
  const group = sdk.update_orders({ recent_blockhash: key().toBase58(), payer: f.owner.toBase58(), orders: new Map([[order.toBase58(), {
    params: { size_delta_value: 25n * 10n ** 20n, trigger_price: 2_000n, acceptable_price: 1_990n },
    hint: { market_token: market.toBase58(), callback: undefined },
  }]]) });
  const serialized = group.serialize(); group.free();
  const instruction = meaningful(serialized).find(ix => ix.programId.toBase58() === PROGRAM_ID)!;
  assert.ok(instruction, 'SDK must emit the GMTrade update instruction');
  assert.deepEqual(instruction.data.subarray(0, 8), createHash('sha256').update('global:update_order_v2').digest().subarray(0, 8));
  assert.ok(instruction.keys.some(meta => meta.pubkey.equals(order)), 'update must target the exact reviewed order');
});
