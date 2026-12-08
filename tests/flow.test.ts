import assert from 'node:assert/strict';
import test from 'node:test';
import { makeSession, runWorkflow, SubmissionRejected, type ExitSession, type ExitTransport, type Snapshot, type Submission } from '../src/workflow.ts';

const OWNER = 'wallet-a';
const POSITION = 'position-sol-usdc-long';
const STOP = 'stop-order';
const TAKE = 'take-order';

function fixture() {
  let state: Snapshot = {
    owner: OWNER,
    positions: [{ id: POSITION, sizeUsd: 1250 }],
    orders: [
      { id: STOP, positionId: POSITION, orphaned: false },
      { id: TAKE, positionId: POSITION, orphaned: false },
    ],
  };
  const calls: string[] = [];
  let current: ExitSession = makeSession({ owner: OWNER, kind: 'close', positionId: POSITION,
    market: 'SOL / USD', initialSizeUsd: 1250, orderIds: [STOP, TAKE] });
  const transport: ExitTransport = {
    snapshot: async () => structuredClone(state),
    close: async (id, onSubmitted) => {
      calls.push(`close:${id}`);
      const submission = { signature: 'close-signature', requestAddress: 'close-request' };
      onSubmitted(submission);
      return submission;
    },
    waitForClose: async (_id, submission) => {
      calls.push(`wait-close:${submission.signature}`);
      state.positions = [];
      state.orders = state.orders.map(order => ({ ...order, orphaned: true }));
    },
    cancel: async (id, onSubmitted) => {
      calls.push(`cancel:${id}`);
      const submission = { signature: `cancel-signature:${id}` };
      onSubmitted(submission);
      return submission;
    },
    waitForCancel: async (id, submission) => {
      calls.push(`wait-cancel:${submission.signature}`);
      state.orders = state.orders.filter(order => order.id !== id);
    },
  };
  return {
    transport, calls,
    get state() { return state; }, set state(value: Snapshot) { state = value; },
    get session() { return current; }, set session(value: ExitSession) { current = value; },
    run: async () => { current = await runWorkflow(current, transport, update => { current = update; }); return current; },
  };
}

test('successful exit waits for exposure removal before canceling only the reviewed protection', async () => {
  const f = fixture();
  f.state.orders.push({ id: 'unrelated-btc', positionId: 'position-btc', orphaned: true });
  const result = await f.run();
  assert.equal(result.stage, 'complete');
  assert.deepEqual(f.calls, [
    `close:${POSITION}`, 'wait-close:close-signature',
    `cancel:${STOP}`, `wait-cancel:cancel-signature:${STOP}`,
    `cancel:${TAKE}`, `wait-cancel:cancel-signature:${TAKE}`,
  ]);
  assert.deepEqual(f.state.orders.map(order => order.id), ['unrelated-btc']);
});

test('a confirmed request with residual exposure must preserve every protection order', async () => {
  const f = fixture();
  f.transport.waitForClose = async () => { f.calls.push('confirmed-request-only'); };
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.match(result.error!, /still has exposure/i);
  assert.deepEqual(f.state.orders.map(order => order.id), [STOP, TAKE]);
  assert.equal(f.calls.filter(call => call.startsWith('cancel:')).length, 0);
});

test('close submission survives a transport timeout and resume polls the same request', async () => {
  const f = fixture();
  f.transport.close = async (id, onSubmitted) => {
    f.calls.push(`close:${id}`);
    onSubmitted({ signature: 'uncertain-close', requestAddress: 'existing-request' });
    throw new Error('RPC response timed out after broadcast');
  };
  const pending = await f.run();
  assert.equal(pending.stage, 'error');
  assert.equal(pending.closeSubmission?.signature, 'uncertain-close');
  assert.equal(f.calls.filter(call => call.startsWith('cancel:')).length, 0);
  const recovered = await f.run();
  assert.equal(recovered.stage, 'complete');
  assert.equal(f.calls.filter(call => call.startsWith('close:')).length, 1);
  assert.ok(f.calls.includes('wait-close:uncertain-close'));
});

test('partial cleanup resumes the submitted cancellation without redoing close or completed cancels', async () => {
  const f = fixture();
  const realWait = f.transport.waitForCancel;
  let fail = true;
  f.transport.waitForCancel = async (id, submission) => {
    if (id === TAKE && fail) { fail = false; throw new Error('Cancellation response temporarily unavailable'); }
    await realWait(id, submission);
  };
  const pending = await f.run();
  assert.equal(pending.stage, 'error');
  assert.deepEqual(pending.completedOrderIds, [STOP]);
  assert.equal(pending.cancelSubmissions[TAKE].signature, `cancel-signature:${TAKE}`);
  const recovered = await f.run();
  assert.equal(recovered.stage, 'complete');
  assert.equal(f.calls.filter(call => call.startsWith('close:')).length, 1);
  assert.equal(f.calls.filter(call => call === `cancel:${STOP}`).length, 1);
  assert.equal(f.calls.filter(call => call === `cancel:${TAKE}`).length, 1);
});

test('wallet ownership changes interrupt the workflow before any cancellation', async () => {
  const f = fixture();
  f.transport.waitForClose = async () => { f.state.positions = []; f.state.owner = 'wallet-b'; };
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.match(result.error!, /wallet changed/i);
  assert.equal(f.calls.filter(call => call.startsWith('cancel:')).length, 0);
});

test('an order reassigned to another exact position cannot be canceled by this exit', async () => {
  const f = fixture();
  f.state.orders[0].positionId = 'position-sol-wsol-long';
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.match(result.error!, /association changed/i);
  assert.equal(f.calls.filter(call => call.startsWith('cancel:')).length, 0);
});

test('reopening the position after one cancellation preserves remaining protection', async () => {
  const f = fixture();
  const realWait = f.transport.waitForCancel;
  f.transport.waitForCancel = async (id, submission) => {
    await realWait(id, submission);
    if (id === STOP) f.state.positions = [{ id: POSITION, sizeUsd: 300 }];
  };
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.match(result.error!, /open again/i);
  assert.equal(f.calls.filter(call => call === `cancel:${TAKE}`).length, 0);
  assert.ok(f.state.orders.some(order => order.id === TAKE));
});

test('cleanup-only flow refuses an incorrectly labeled orphan protecting an open position', async () => {
  const f = fixture();
  f.session = makeSession({ owner: OWNER, kind: 'cleanup', positionId: null, market: 'Leftover orders',
    initialSizeUsd: 0, orderIds: [STOP] });
  f.state.orders[0].orphaned = true;
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.match(result.error!, /protects an open position/i);
  assert.equal(f.calls.filter(call => call.startsWith('cancel:')).length, 0);
});

test('an already empty position skips creating another close request', async () => {
  const f = fixture();
  f.state.positions[0].sizeUsd = 0;
  const result = await f.run();
  assert.equal(result.stage, 'complete');
  assert.equal(f.calls.filter(call => call.startsWith('close:')).length, 0);
});

test('an account read failure cannot be mistaken for an empty account', async () => {
  const f = fixture();
  f.transport.snapshot = async () => { throw new Error('RPC rate limit'); };
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.match(result.error!, /RPC rate limit/);
  assert.deepEqual(f.calls, []);
});

test('newly appearing linked protection requires a rescan instead of a false complete receipt', async () => {
  const f = fixture();
  const realWait = f.transport.waitForCancel;
  f.transport.waitForCancel = async (id, submission) => {
    await realWait(id, submission);
    if (id === TAKE) f.state.orders.push({ id: 'new-protection', positionId: POSITION, orphaned: true });
  };
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.ok(f.state.orders.some(order => order.id === 'new-protection'));
  assert.equal(f.calls.filter(call => call === 'cancel:new-protection').length, 0);
});

test('invalid exposure data fails closed rather than allowing protection cancellation', async () => {
  const f = fixture();
  f.state.positions[0].sizeUsd = Number.NaN;
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.deepEqual(f.calls, []);
});

test('reviewed order IDs are deduplicated before execution', () => {
  const session = makeSession({ owner: OWNER, kind: 'close', positionId: POSITION,
    market: 'SOL / USD', initialSizeUsd: 1250, orderIds: [STOP, STOP, TAKE] });
  assert.deepEqual(session.orderIds, [STOP, TAKE]);
});

for (const reason of ['failed on-chain', 'expired without appearing on-chain']) {
  test(`a close ${reason} permits a fresh action only after preserving protection`, async () => {
    const f = fixture();
    const realWait = f.transport.waitForClose;
    f.transport.waitForClose = async (id, submission) => {
      throw new SubmissionRejected('close', id, submission.signature, reason);
    };
    const rejected = await f.run();
    assert.equal(rejected.stage, 'error');
    assert.equal(rejected.closeSubmission, null);
    assert.deepEqual(f.state.orders.map(o => o.id), [STOP, TAKE]);
    assert.equal(f.calls.filter(c => c.startsWith('cancel:')).length, 0);
    f.transport.waitForClose = realWait;
    const recovered = await f.run();
    assert.equal(recovered.stage, 'complete');
    assert.equal(f.calls.filter(c => c.startsWith('close:')).length, 2);
  });
}

test('a definitively rejected cancellation retries that order while retaining completed close and cleanup', async () => {
  const f = fixture(); const realWait = f.transport.waitForCancel;
  let reject = true;
  f.transport.waitForCancel = async (id, submission) => {
    if (id === TAKE && reject) { reject = false; throw new SubmissionRejected('cancel', id, submission.signature, 'failed on-chain'); }
    await realWait(id, submission);
  };
  const rejected = await f.run();
  assert.equal(rejected.stage, 'error');
  assert.equal(rejected.cancelSubmissions[TAKE], undefined);
  assert.ok(rejected.closeSubmission);
  assert.deepEqual(rejected.completedOrderIds, [STOP]);
  assert.equal((await f.run()).stage, 'complete');
  assert.equal(f.calls.filter(c => c.startsWith('close:')).length, 1);
  assert.equal(f.calls.filter(c => c === `cancel:${STOP}`).length, 1);
  assert.equal(f.calls.filter(c => c === `cancel:${TAKE}`).length, 2);
});

test('unknown close outcome retains exact signed bytes and cannot silently prepare another close', async () => {
  const f = fixture();
  f.transport.close = async (_id, onSubmitted) => {
    const pending = { signature: 'uncertain', signedTransactionBase64: 'exact-signed-bytes', planId: 'original-plan', lastValidBlockHeight: 123 };
    onSubmitted(pending); throw new Error('Network unavailable');
  };
  await f.run();
  assert.equal(f.session.closeSubmission?.signedTransactionBase64, 'exact-signed-bytes');
  f.transport.close = async () => { assert.fail('must not prepare a second close'); };
  assert.equal((await f.run()).stage, 'complete');
  assert.ok(f.calls.includes('wait-close:uncertain'));
});

test('a rejection for a different signature cannot clear a tracked submission', async () => {
  const f = fixture();
  f.transport.waitForClose = async id => { throw new SubmissionRejected('close', id, 'unrelated-signature', 'unrelated failure'); };
  const rejected = await f.run();
  assert.equal(rejected.closeSubmission?.signature, 'close-signature');
});

test('network mismatch cannot be mistaken for a closed position or permit cleanup', async () => {
  const f = fixture();
  f.session.network = 'devnet';
  f.state.network = 'mainnet-beta';
  f.state.positions = [];
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.match(result.error!, /Network changed/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.state.orders.map(o => o.id), [STOP, TAKE]);
});

test('legacy live sessions remain mainnet-scoped after devnet is introduced', async () => {
  const f = fixture();
  delete f.session.network;
  f.state.network = 'devnet';
  const result = await f.run();
  assert.equal(result.stage, 'error');
  assert.deepEqual(f.calls, []);
});
