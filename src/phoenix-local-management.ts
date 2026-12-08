const MAX_DECIMALS = 18;

function decimals(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > MAX_DECIMALS) throw new Error('Unsupported native precision.');
}

/** Parse a user-entered token amount into exact integer base lots. */
export function decimalToLots(value: string, places: number): bigint {
  decimals(places);
  if (typeof value !== 'string' || !/^\d+(?:\.\d*)?$/.test(value)) throw new Error('Enter a positive decimal quantity.');
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > places) throw new Error(`This market supports at most ${places} decimal places.`);
  const result = BigInt(whole) * 10n ** BigInt(places) + BigInt((fraction + '0'.repeat(places)).slice(0, places) || '0');
  if (result <= 0n) throw new Error('Quantity must include at least one native lot.');
  return result;
}

export function lotsToDecimal(lots: bigint | string, places: number): string {
  decimals(places);
  const n = BigInt(lots);
  const magnitude = n < 0n ? -n : n;
  const scale = 10n ** BigInt(places);
  const whole = magnitude / scale;
  const fraction = (magnitude % scale).toString().padStart(places, '0').replace(/0+$/, '');
  return `${n < 0n ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Percent is expressed in percentage points and converted to integer BPS. */
export function percentageToBps(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error('Enter a percentage with at most two decimal places.');
  const [whole, fraction = ''] = value.split('.');
  const bps = Number(whole) * 100 + Number((fraction + '00').slice(0, 2));
  if (!Number.isSafeInteger(bps) || bps < 1 || bps > 9_999) throw new Error('A partial reduction must be greater than 0% and less than 100%.');
  return bps;
}

export function reductionLots(signedPositionLots: string, percentageBps: number): bigint {
  if (!/^-?[1-9]\d*$/.test(signedPositionLots) || !Number.isInteger(percentageBps) || percentageBps < 1 || percentageBps > 9_999) throw new Error('Position or reduction percentage is invalid.');
  const signed = BigInt(signedPositionLots);
  const positionLots = signed < 0n ? -signed : signed;
  const reduction = positionLots * BigInt(percentageBps) / 10_000n;
  if (reduction < 1n || reduction >= positionLots) throw new Error('This percentage cannot leave a tradable position at native lot precision.');
  return reduction;
}

/** Tick-align a displayed price with decimal arithmetic before submitting it. */
export function priceAtTick(price: number | string, tick: string): string {
  const source = String(price);
  if (!/^\d+(?:\.\d+)?$/.test(source) || Number(source) <= 0 || !/^\d+(?:\.\d+)?$/.test(tick) || Number(tick) <= 0) throw new Error('Price or market tick is unavailable.');
  const places = 10;
  const scale = 10n ** BigInt(places);
  const toScaled = (text: string) => {
    const [whole, fraction = ''] = text.split('.');
    if (fraction.length > places) throw new Error('Price precision exceeds the supported decimal scale.');
    return BigInt(whole) * scale + BigInt((fraction + '0'.repeat(places)).slice(0, places) || '0');
  };
  const priceUnits = toScaled(source);
  const tickUnits = toScaled(tick);
  if (!tickUnits) throw new Error('Market tick must be positive.');
  const rounded = (priceUnits + tickUnits / 2n) / tickUnits * tickUnits;
  const whole = rounded / scale;
  const fraction = (rounded % scale).toString().padStart(places, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Mirrors the local Phoenix adapter's IOC cap math: long exits sell below the
 * trigger (floor), short exits buy above it (ceil), in integer market ticks. */
export function executionPriceAtSlippage(triggerPrice: string, tick: string, positionSide: 'long' | 'short', slippageBps: number): string {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 1_000) throw new Error('IOC slippage must be 0 to 1000 basis points.');
  const units = (text: string) => {
    if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error('Price is not a valid decimal.');
    const [whole, fraction = ''] = text.split('.');
    if (fraction.length > 10) throw new Error('Price precision exceeds the supported decimal scale.');
    return BigInt(whole) * 10_000_000_000n + BigInt((fraction + '0'.repeat(10)).slice(0, 10) || '0');
  };
  const tickUnits = units(tick);
  const triggerUnits = units(triggerPrice);
  if (tickUnits <= 0n || triggerUnits <= 0n || triggerUnits % tickUnits !== 0n) throw new Error('Trigger price must align to a positive market tick.');
  const triggerTicks = triggerUnits / tickUnits;
  const bps = BigInt(slippageBps);
  const executionTicks = positionSide === 'long'
    ? triggerTicks * (10_000n - bps) / 10_000n
    : (triggerTicks * (10_000n + bps) + 9_999n) / 10_000n;
  const result = executionTicks * tickUnits;
  const whole = result / 10_000_000_000n;
  const fraction = (result % 10_000_000_000n).toString().padStart(10, '0').replace(/0+$/, '');
  return `${whole}${fraction ? `.${fraction}` : ''}`;
}

export function positionCoverage(orders: readonly { kind: 'stop-loss' | 'take-profit'; baseLots?: string; fullPosition?: boolean; sizing?: string }[], kind: 'stop-loss' | 'take-profit', positionLots: string) {
  const relevant = orders.filter(order => order.kind === kind);
  if (relevant.some(order => order.fullPosition || order.sizing === 'full-position')) return { mode: 'full' as const, lots: BigInt(positionLots) };
  const lots = relevant.reduce((sum, order) => sum + BigInt(/^(?:0|[1-9]\d*)$/.test(order.baseLots ?? '') ? order.baseLots! : '0'), 0n);
  const position = BigInt(positionLots) < 0n ? -BigInt(positionLots) : BigInt(positionLots);
  return { mode: relevant.length ? 'fixed' as const : 'none' as const, lots: lots > position ? position : lots };
}
