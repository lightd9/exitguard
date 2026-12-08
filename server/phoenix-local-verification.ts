import type { LocalPhoenixOrder, LocalPhoenixPosition, LocalPhoenixSnapshot, LocalPhoenixPrepared, LocalPhoenixPrepareRequest } from './phoenix-local-types.js';

const PHOENIX_PROGRAM = 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih';
const ids = (values: readonly { id: string }[]) => values.map(value => value.id).sort();
const sameIds = (left: readonly { id: string }[], right: readonly { id: string }[]) => JSON.stringify(ids(left)) === JSON.stringify(ids(right));
const uniqueIds = (values: readonly { id: string }[]) => values.every(value => typeof value.id === 'string' && value.id.length > 0) && new Set(values.map(value => value.id)).size === values.length;
const finite = (...values: number[]) => values.every(Number.isFinite);

function orderTerms(order: LocalPhoenixOrder) {
  return [order.id, order.market, order.symbol, order.side, order.marginMode, order.accountId,
    order.subaccountIndex, order.assetId, order.kind, order.triggerPrice, order.executionPrice,
    order.status, order.reduceOnly, order.fullPosition, order.nativeAccount, order.nativeIndex,
    order.sizing, order.sizePercent, order.parentId, order.executionStyle, order.positionSequenceNumber];
}
function positionTerms(position: LocalPhoenixPosition) {
  // Cash balances and computed PnL may change when Phoenix settles fees/funding.
  // Every surviving market must retain its exact native exposure and identity.
  return [position.id, position.market, position.symbol, position.side, position.marginMode,
    position.accountId, position.subaccountIndex, position.assetId, position.baseLots, position.baseQuantity];
}
function coherentLinks(snapshot: LocalPhoenixSnapshot) {
  return snapshot.positions.every(position => {
    const linked = snapshot.orders.filter(order => order.positionId === position.id);
    return new Set(position.linkedOrderIds).size === position.linkedOrderIds.length
      && JSON.stringify([...position.linkedOrderIds].sort()) === JSON.stringify(ids(linked))
      && position.protection === (linked.some(order => order.kind === 'stop-loss') ? 'protected' : 'unprotected');
  }) && snapshot.orders.every(order => order.positionId === null || snapshot.positions.some(position => position.id === order.positionId
    && position.accountId === order.accountId && position.assetId === order.assetId && position.subaccountIndex === order.subaccountIndex));
}
function wellFormed(snapshot: LocalPhoenixSnapshot) {
  return snapshot.network === 'localnet' && snapshot.runtime === 'litesvm' && snapshot.programId === PHOENIX_PROGRAM
    && typeof snapshot.owner === 'string' && snapshot.owner.length > 0
    && Number.isSafeInteger(snapshot.slot) && snapshot.slot >= 0 && Number.isSafeInteger(snapshot.revision) && snapshot.revision >= 0
    && uniqueIds(snapshot.positions) && uniqueIds(snapshot.orders) && uniqueIds(snapshot.accounts)
    && snapshot.positions.every(position => typeof position.baseLots === 'string' && /^-?[1-9]\d*$/.test(position.baseLots)
      && finite(position.baseQuantity, position.sizeUsd, position.entryPrice, position.markPrice, position.pnlUsd)
      && position.baseQuantity > 0 && position.sizeUsd > 0 && position.markPrice > 0
      && (BigInt(position.baseLots) > 0n ? position.side === 'long' : position.side === 'short')
      && (position.collateralUsd === null || Number.isFinite(position.collateralUsd)))
    && snapshot.orders.every(order => finite(order.triggerPrice, order.executionPrice, order.baseQuantity, order.sizeUsd)
      && order.triggerPrice > 0 && order.executionPrice > 0 && order.baseQuantity >= 0 && order.sizeUsd >= 0
      && order.status === 'active' && order.reduceOnly === true
      && (order.baseLots === undefined || /^(?:0|[1-9]\d*)$/.test(order.baseLots))
      && (order.sizing === undefined || ['full-position', 'fixed', 'percentage'].includes(order.sizing))
      && (order.sizePercent === undefined || (Number.isInteger(order.sizePercent) && order.sizePercent >= 1 && order.sizePercent <= 100)))
    && coherentLinks(snapshot);
}

/** Verify the effect of one approved local action from independently decoded VM
 * snapshots. A close may remove its own linked triggers; it cannot erase another
 * account's orders. A cancellation must remove exactly the reviewed directions. */
export function verifyLocalPhoenixTransition(before: LocalPhoenixSnapshot, after: LocalPhoenixSnapshot,
  action: LocalPhoenixPrepareRequest['action'], targetIds: readonly string[], approved?: Pick<LocalPhoenixPrepared['summary'], 'reduction' | 'protection'>): boolean {
  try {
    if (!wellFormed(before) || !wellFormed(after) || before.owner !== after.owner || after.slot < before.slot || after.revision !== before.revision + 1) return false;
    if (!['close', 'cancel', 'reduce', 'protection'].includes(action) || targetIds.length < 1 || targetIds.length > (action === 'cancel' ? 2 : 1)
      || new Set(targetIds).size !== targetIds.length || targetIds.some(id => typeof id !== 'string')) return false;
    if (!sameIds(before.accounts, after.accounts) || before.accounts.some(account => {
      const current = after.accounts.find(value => value.id === account.id)!;
      return current.subaccountIndex !== account.subaccountIndex || current.marginMode !== account.marginMode || !Number.isFinite(current.collateralUsd);
    })) return false;
    if (action === 'reduce' || action === 'protection') {
      const target = before.positions.find(position => position.id === targetIds[0]);
      const current = after.positions.find(position => position.id === targetIds[0]);
      if (!target || !current || !sameIds(before.positions, after.positions)) return false;
      if (before.positions.some(position => {
        const result = after.positions.find(value => value.id === position.id)!;
        if (position.id !== target.id || action === 'protection') return JSON.stringify(positionTerms(position)) !== JSON.stringify(positionTerms(result));
        return position.accountId !== result.accountId || position.subaccountIndex !== result.subaccountIndex || position.market !== result.market || position.symbol !== result.symbol || position.assetId !== result.assetId || position.marginMode !== result.marginMode || position.side !== result.side;
      })) return false;
      if (action === 'reduce') {
        if (!approved?.reduction || approved.reduction.expectedRemainingBaseLots !== current.baseLots) return false;
        const previousLots = BigInt(target.baseLots), currentLots = BigInt(current.baseLots);
        const absolute = (value: bigint) => value < 0n ? -value : value;
        if (previousLots * currentLots <= 0n || absolute(previousLots) - absolute(currentLots) !== BigInt(approved.reduction.requestedBaseLots)) return false;
        if (!sameIds(before.orders, after.orders)) return false;
        return before.orders.every(order => {
          const result = after.orders.find(value => value.id === order.id)!;
          if (JSON.stringify(orderTerms(order)) !== JSON.stringify(orderTerms(result)) || order.positionId !== result.positionId) return false;
          // Native full-position quantities follow actual remaining exposure.
          // Fixed lot caps remain unchanged; no full-close cleanup is permitted.
          if (order.positionId === target.id && order.fullPosition) return result.baseQuantity === current.baseQuantity;
          if (order.baseLots !== undefined && order.sizing === 'fixed' && result.baseLots !== order.baseLots) return false;
          return order.positionId === target.id || result.baseQuantity === order.baseQuantity;
        });
      }
      const protection = approved?.protection;
      if (!protection || !protection.atomic || new Set(protection.removedOrderIds).size !== protection.removedOrderIds.length) return false;
      if (protection.removedOrderIds.some(id => !before.orders.some(order => order.id === id && order.positionId === target.id))) return false;
      for (const previous of before.orders) {
        const result = after.orders.find(order => order.id === previous.id);
        if (protection.removedOrderIds.includes(previous.id)) { if (result) return false; continue; }
        if (!result || JSON.stringify(orderTerms(previous)) !== JSON.stringify(orderTerms(result)) || previous.baseQuantity !== result.baseQuantity || previous.baseLots !== result.baseLots || previous.positionId !== result.positionId) return false;
      }
      const added = after.orders.filter(order => !before.orders.some(previous => previous.id === order.id));
      if (added.length !== protection.addedOrders.length) return false;
      const unmatched = [...added];
      for (const expected of protection.addedOrders) {
        const index = unmatched.findIndex(order => order.positionId === target.id && order.accountId === target.accountId && order.subaccountIndex === target.subaccountIndex && order.assetId === target.assetId && order.side === target.side
          && order.kind === expected.kind && order.triggerPrice === Number(expected.triggerPrice) && order.executionPrice === Number(expected.executionPrice)
          && order.fullPosition === (expected.sizing === 'full-position') && order.sizing === expected.sizing && order.executionStyle === (expected.executionStyle ?? 'ioc')
          && (expected.sizing !== 'fixed' || order.baseLots === expected.baseLots));
        if (index < 0) return false;
        unmatched.splice(index, 1);
      }
      return unmatched.length === 0;
    }
    const closing = action === 'close' ? before.positions.filter(position => targetIds.includes(position.id)) : [];
    const canceling = action === 'cancel' ? before.orders.filter(order => targetIds.includes(order.id)) : [];
    const targets = action === 'close' ? closing : canceling;
    if (targets.length !== targetIds.length || targets.some(target => target.accountId !== targets[0].accountId || target.assetId !== targets[0].assetId || target.market !== targets[0].market)) return false;
    const expectedPositions = before.positions.filter(position => !closing.some(target => target.id === position.id));
    if (!sameIds(after.positions, expectedPositions) || after.positions.some(position => {
      const previous = before.positions.find(value => value.id === position.id)!;
      return JSON.stringify(positionTerms(previous)) !== JSON.stringify(positionTerms(position));
    })) return false;
    const allowedAutomaticRemoval = new Set(before.orders.filter(order => closing.some(position => order.positionId === position.id)).map(order => order.id));
    for (const previous of before.orders) {
      const current = after.orders.find(order => order.id === previous.id);
      const selectedCancellation = canceling.some(order => order.id === previous.id);
      if (selectedCancellation) { if (current) return false; continue; }
      if (!current) { if (!allowedAutomaticRemoval.has(previous.id)) return false; continue; }
      if (JSON.stringify(orderTerms(previous)) !== JSON.stringify(orderTerms(current))) return false;
      const expectedPosition = allowedAutomaticRemoval.has(previous.id) ? null : previous.positionId;
      if (current.positionId !== expectedPosition) return false;
      // A fill can move Phoenix's composite mark and revalue a surviving order
      // in USD. Its native trigger terms and base quantity must remain exact.
      if (!allowedAutomaticRemoval.has(previous.id) && current.baseQuantity !== previous.baseQuantity) return false;
    }
    return after.orders.every(order => before.orders.some(previous => previous.id === order.id));
  } catch { return false; }
}
