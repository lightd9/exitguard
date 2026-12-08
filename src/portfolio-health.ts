import type { HealthFinding, ManagedOrder, ManagedPosition, UnifiedSnapshot } from './universal-types.js';

const protectionOrder = (order: ManagedOrder) => order.kind === 'stop-loss' || order.kind === 'take-profit';
const positive = (value: number) => Number.isFinite(value) && value > 0;

export function hasCompatibleExposure(order: ManagedOrder, positions: ManagedPosition[]): boolean {
  return positions.some(position => position.protocolId === order.protocolId && position.accountId === order.accountId &&
    position.marketToken === order.marketToken && position.side === order.side && positive(position.sizeUsd));
}

export function stopCoverage(position: ManagedPosition, orders: ManagedOrder[]): number {
  return orders.filter(order => order.protocolId === position.protocolId && order.positionId === position.id &&
    order.association === 'matched' && order.side === position.side && order.kind === 'stop-loss' && order.status === 'active' && order.statusVerified !== false && order.coverageVerified !== false)
    .reduce((sum, order) => sum + (order.fullPosition ? position.sizeUsd : positive(order.sizeUsd) ? order.sizeUsd : 0), 0);
}

function uncertainStop(position: ManagedPosition, orders: ManagedOrder[]): boolean {
  return orders.some(order => order.protocolId === position.protocolId && order.positionId === position.id && order.side === position.side && order.kind === 'stop-loss' &&
    order.association === 'matched' && (order.statusVerified === false || (order.status === 'active' && order.coverageVerified === false)));
}

export function withProtection(snapshot: UnifiedSnapshot): UnifiedSnapshot {
  return { ...snapshot, positions: snapshot.positions.map(position => {
    const integration = snapshot.integrations.find(item => item.protocolId === position.protocolId);
    if (!integration || integration.status !== 'ready' || !integration.positionsAvailable || !integration.ordersAvailable) {
      return { ...position, protection: 'unknown' as const };
    }
    const coverage = stopCoverage(position, snapshot.orders);
    if (coverage < position.sizeUsd && uncertainStop(position, snapshot.orders)) return { ...position, protection: 'unknown' as const };
    return { ...position, protection: coverage >= position.sizeUsd && positive(position.sizeUsd) ? 'protected' as const : coverage > 0 ? 'partial' as const : 'unprotected' as const };
  }) };
}

export function analyzeWorkspace(snapshot: UnifiedSnapshot): HealthFinding[] {
  const findings: HealthFinding[] = [];
  for (const integration of snapshot.integrations) {
    if (integration.status !== 'ready' || !integration.positionsAvailable || !integration.ordersAvailable) {
      findings.push({ id: `data:${integration.protocolId}`, kind: 'data-gap', severity: integration.status === 'unsupported' ? 'info' : 'review',
        title: `${integration.name}: ${integration.status === 'unsupported' ? 'network not supported' : 'scan incomplete'}`,
        detail: `${integration.message} Missing data is not treated as zero exposure or proof that protection is absent.`,
        protocolId: integration.protocolId, orderIds: [], actionLabel: `Open ${integration.name}`, actionUrl: integration.manageUrl });
    }
  }
  for (const order of snapshot.orders) {
    const integration = snapshot.integrations.find(item => item.protocolId === order.protocolId);
    if (!integration || integration.status !== 'ready' || !integration.positionsAvailable || !integration.ordersAvailable) continue;
    if (protectionOrder(order) && order.statusVerified !== false && order.association === 'unmatched' && order.orphaned && !order.parentOrderId && !hasCompatibleExposure(order, snapshot.positions)) {
      findings.push({ id: `loose:${order.id}`, kind: 'loose-order', severity: 'review', title: `${order.market}: loose ${order.kind === 'stop-loss' ? 'stop-loss' : 'take-profit'}`,
        detail: `No matching open exposure or resting parent entry was found in this account snapshot.${order.reduceOnly === true ? ' This order is reduce-only; persistence alone does not prove it can affect a later trade.' : ' Review its protocol rules and current state before canceling.'}`,
        protocolId: order.protocolId, orderIds: [order.id], actionLabel: order.protocolId === 'gmtrade' ? 'Review cleanup' : 'Review in Phoenix', actionUrl: order.manageUrl });
    }
    if (order.status === 'frozen' && order.statusVerified !== false) findings.push({ id: `frozen:${order.id}`, kind: 'frozen-order', severity: 'warning', title: `${order.market}: frozen order`,
      detail: 'The venue reports this order as frozen. Its presence is not evidence that it will execute at the trigger price.', protocolId: order.protocolId,
      positionId: order.positionId ?? undefined, orderIds: [order.id], actionLabel: 'Review order', actionUrl: order.manageUrl });
  }
  for (const integration of snapshot.integrations.filter(item => item.status === 'ready' && item.ordersAvailable)) {
    const uncertain = snapshot.orders.filter(order => order.protocolId === integration.protocolId && (order.statusVerified === false || (protectionOrder(order) && order.status === 'active' && order.coverageVerified === false)));
    if (uncertain.length) findings.push({ id: `order-data:${integration.protocolId}`, kind: 'data-gap', severity: 'review', title: `${integration.name}: order details need review`,
      detail: `${uncertain.length} order${uncertain.length === 1 ? ' has' : 's have'} an unverified native state or protection quantity. These details are not counted as verified coverage or evidence of a frozen order.`,
      protocolId: integration.protocolId, orderIds: uncertain.map(order => order.id), actionLabel: 'Review native order details', actionUrl: integration.manageUrl });
  }
  for (const position of snapshot.positions) {
    const integration = snapshot.integrations.find(item => item.protocolId === position.protocolId);
    if (!integration || integration.status !== 'ready' || !integration.positionsAvailable || !integration.ordersAvailable || !positive(position.sizeUsd)) continue;
    const coverage = stopCoverage(position, snapshot.orders);
    if (coverage < position.sizeUsd && uncertainStop(position, snapshot.orders)) continue;
    const stopIds = snapshot.orders.filter(order => order.positionId === position.id && order.kind === 'stop-loss' && order.association === 'matched').map(order => order.id);
    if (coverage === 0) findings.push({ id: `stop:${position.id}`, kind: 'missing-stop', severity: 'warning', title: `${position.market}: no active stop found`,
      detail: 'No matching active stop-loss was found in the available order data. Review protection on the venue; this does not predict execution or liquidation.',
      protocolId: position.protocolId, positionId: position.id, orderIds: stopIds, actionLabel: 'Manage protection', actionUrl: position.manageUrl });
    else if (coverage < position.sizeUsd * 0.999) findings.push({ id: `partial:${position.id}`, kind: 'partial-stop', severity: 'warning', title: `${position.market}: partial stop coverage`,
      detail: `Active stop quantities cover approximately ${Math.round(coverage / position.sizeUsd * 100)}% of current notional size. Order coverage does not guarantee execution.`,
      protocolId: position.protocolId, positionId: position.id, orderIds: stopIds, actionLabel: 'Review stop size', actionUrl: position.manageUrl });
    else if (coverage > position.sizeUsd * 1.01) findings.push({ id: `overlap:${position.id}`, kind: 'oversized-stop', severity: 'review', title: `${position.market}: overlapping stop quantities`,
      detail: 'Combined stop quantities exceed the current position size. Review whether this is intentional. Reduce-only rules may cap the actual quantity executed.',
      protocolId: position.protocolId, positionId: position.id, orderIds: stopIds, actionLabel: 'Review protection', actionUrl: position.manageUrl });
  }
  const exposure = snapshot.positions.reduce((total, position) => total + (positive(position.sizeUsd) ? position.sizeUsd : 0), 0);
  const markets = new Map<string, number>();
  for (const position of snapshot.positions) {
    const market = position.market.toUpperCase().replace(/[\s/_-]/g, '').replace(/PERP$/, '').replace(/USD[CT]?$/, '');
    markets.set(market, (markets.get(market) ?? 0) + position.sizeUsd);
  }
  if (snapshot.positions.length > 1 && markets.size > 1 && exposure > 0) {
    const largest = [...markets].sort((a, b) => b[1] - a[1])[0];
    if (largest && largest[1] / exposure >= 0.7) findings.push({ id: `concentration:${largest[0]}`, kind: 'concentration', severity: 'info', title: `${largest[0]} is ${Math.round(largest[1] / exposure * 100)}% of observed exposure`,
      detail: 'This sums long and short notional without netting hedges. It covers successfully read integrations only and is a portfolio observation, not a risk recommendation.',
      orderIds: [], actionLabel: 'Review positions', actionUrl: '#workspace-positions' });
  }
  return findings.sort((a, b) => ({ warning: 0, review: 1, info: 2 }[a.severity] - { warning: 0, review: 1, info: 2 }[b.severity]));
}
