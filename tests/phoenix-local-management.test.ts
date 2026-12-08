import test from 'node:test';
import assert from 'node:assert/strict';
import { decimalToLots, executionPriceAtSlippage, lotsToDecimal, percentageToBps, positionCoverage, priceAtTick, reductionLots } from '../src/phoenix-local-management';

test('native quantity conversions keep exact lot precision and reject rounded or malformed input', () => {
  assert.equal(decimalToLots('1.2300', 4), 12300n);
  assert.equal(decimalToLots('2', 3), 2000n);
  assert.equal(lotsToDecimal('9007199254740993', 4), '900719925474.0993');
  assert.equal(lotsToDecimal('-123', 2), '-1.23');
  for (const value of ['0', '-1', '1e-3', '.5', '1.00001', '']) assert.throws(() => decimalToLots(value, 4));
  for (const places of [-1, 19, 1.5]) assert.throws(() => decimalToLots('1', places));
});

test('25, 50, 75 and custom percentages are exact basis points with dust checks', () => {
  for (const [value, expected] of [['25', 2500], ['50', 5000], ['75', 7500], ['12.34', 1234]] as const) assert.equal(percentageToBps(value), expected);
  assert.equal(reductionLots('10000000000000001', percentageToBps('25')), 2500000000000000n);
  assert.equal(reductionLots('-101', percentageToBps('75')), 75n);
  for (const value of ['0', '100', '100.00', '-2', '1.001', '1e1']) assert.throws(() => percentageToBps(value));
  assert.throws(() => reductionLots('3', 2500), /native lot precision/);
  assert.throws(() => reductionLots('100', 10000));
  assert.throws(() => reductionLots('0', 2500));
});

test('protection price values snap to native tick and IOC cap mirrors sell-floor and buy-ceiling rules', () => {
  assert.equal(priceAtTick('104.997', '0.01'), '105');
  assert.equal(priceAtTick('99.999', '0.01'), '100');
  assert.equal(executionPriceAtSlippage('100', '0.01', 'long', 100), '99');
  assert.equal(executionPriceAtSlippage('100', '0.01', 'short', 100), '101');
  assert.equal(executionPriceAtSlippage('0.003', '0.001', 'short', 100), '0.004');
  assert.throws(() => executionPriceAtSlippage('100.001', '0.01', 'long', 100), /align/);
  assert.throws(() => executionPriceAtSlippage('100', '0.01', 'long', 1001), /slippage/);
});

test('coverage distinguishes full-position, fixed-lot, percentage and missing protection', () => {
  const orders = [
    { kind: 'stop-loss' as const, fullPosition: true, baseLots: '1000', sizing: 'full-position' },
    { kind: 'take-profit' as const, fullPosition: false, baseLots: '250', sizing: 'fixed' },
    { kind: 'take-profit' as const, fullPosition: false, baseLots: '250', sizing: 'percentage' },
  ];
  assert.deepEqual(positionCoverage(orders, 'stop-loss', '1000'), { mode: 'full', lots: 1000n });
  assert.deepEqual(positionCoverage(orders, 'take-profit', '1000'), { mode: 'fixed', lots: 500n });
  assert.deepEqual(positionCoverage([], 'stop-loss', '1000'), { mode: 'none', lots: 0n });
  assert.deepEqual(positionCoverage([{ kind: 'take-profit', fullPosition: false, baseLots: '700', sizing: 'fixed' }], 'take-profit', '500'), { mode: 'fixed', lots: 500n });
});
