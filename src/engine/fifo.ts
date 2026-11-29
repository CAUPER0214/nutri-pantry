import type { BatchAllocation, DietLog, MealPrep, StockBatch } from '../db/schema';
import { round2 } from './nutrition';

export interface FifoDeductionResult {
  allocations: BatchAllocation[];
  totalCost: number;
  updatedBatches: StockBatch[];
  /** Quantity exceeding current stock (still logged without crashing, priced at latest known unitPrice) */
  unmatchedQty: number;
}

/**
 * Pure FIFO deduction engine.
 * Deducts `qty` from active batches sorted oldest-first (purchaseDate ASC, createdAt ASC).
 * If stock runs out mid-consumption, falls back to the latest batch's unitPrice for cost estimation.
 */
export function allocateFifoDeduction(
  batches: StockBatch[],
  foodItemId: string,
  qty: number
): FifoDeductionResult {
  const itemBatches = batches
    .filter((b) => b.foodItemId === foodItemId && b.status === 'active' && b.remainingQty > 0)
    .sort((a, b) => {
      const dateCmp = a.purchaseDate.localeCompare(b.purchaseDate);
      return dateCmp !== 0 ? dateCmp : a.createdAt.localeCompare(b.createdAt);
    })
    .map((b) => ({ ...b }));

  let remainingToDeduct = Math.max(0, qty);
  const allocations: BatchAllocation[] = [];
  let totalCost = 0;

  for (const batch of itemBatches) {
    if (remainingToDeduct <= 1e-6) break;
    const take = Math.min(batch.remainingQty, remainingToDeduct);
    const cost = round2(take * batch.unitPrice);

    batch.remainingQty = round2(Math.max(0, batch.remainingQty - take));
    if (batch.remainingQty <= 1e-4) {
      batch.remainingQty = 0;
      batch.status = 'depleted';
    }

    allocations.push({
      batchId: batch.id,
      foodItemId,
      qty: round2(take),
      unitPriceSnapshot: batch.unitPrice,
      cost,
    });
    totalCost = round2(totalCost + cost);
    remainingToDeduct = round2(Math.max(0, remainingToDeduct - take));
  }

  // Fallback price if consumed more than recorded in stock
  if (remainingToDeduct > 1e-4) {
    const allForItem = batches
      .filter((b) => b.foodItemId === foodItemId)
      .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate));
    const fallbackUnitPrice = allForItem[0]?.unitPrice ?? 0;
    const fallbackCost = round2(remainingToDeduct * fallbackUnitPrice);
    totalCost = round2(totalCost + fallbackCost);
  }

  return {
    allocations,
    totalCost,
    updatedBatches: itemBatches,
    unmatchedQty: remainingToDeduct,
  };
}

/**
 * Pure FIFO refund helper: restores previously deducted batch allocations
 * when a user edits or deletes a diet log.
 */
export function refundFifoAllocations(
  batches: StockBatch[],
  allocations: BatchAllocation[]
): StockBatch[] {
  const map = new Map(batches.map((b) => [b.id, { ...b }]));
  const touched: StockBatch[] = [];

  for (const alloc of allocations) {
    const batch = map.get(alloc.batchId);
    if (!batch) continue;
    batch.remainingQty = round2(Math.min(batch.initialQty, batch.remainingQty + alloc.qty));
    if (batch.remainingQty > 0 && batch.status === 'depleted') {
      batch.status = 'active';
    }
    touched.push(batch);
  }
  return touched;
}

/**
 * Recalculate cost snapshots for all diet logs referencing a batch whose price was edited.
 * Preserves any unmatched fallback cost (e.g. when consumption exceeded recorded stock).
 */
export function recalculateLogsForBatchPriceChange(
  logs: DietLog[],
  batchId: string,
  newUnitPrice: number
): DietLog[] {
  const updatedLogs: DietLog[] = [];

  for (const log of logs) {
    let changed = false;

    const oldAllocsCost = round2(log.batchAllocations.reduce((s, x) => s + x.cost, 0));
    const extraFallbackCost = Math.max(0, round2(log.cost - oldAllocsCost));

    const newAllocs = log.batchAllocations.map((a) => {
      if (a.batchId !== batchId) return a;
      changed = true;
      return {
        ...a,
        unitPriceSnapshot: newUnitPrice,
        cost: round2(a.qty * newUnitPrice),
      };
    });

    let newComponents = log.components;
    if (log.components?.length) {
      newComponents = log.components.map((comp) => {
        let compChanged = false;
        const oldCompAllocsCost = round2(comp.batchAllocations.reduce((s, x) => s + x.cost, 0));
        const compFallbackCost = Math.max(0, round2(comp.cost - oldCompAllocsCost));

        const compAllocs = comp.batchAllocations.map((a) => {
          if (a.batchId !== batchId) return a;
          compChanged = true;
          changed = true;
          return {
            ...a,
            unitPriceSnapshot: newUnitPrice,
            cost: round2(a.qty * newUnitPrice),
          };
        });
        if (!compChanged) return comp;
        const compCost = round2(compAllocs.reduce((s, x) => s + x.cost, 0) + compFallbackCost);
        return { ...comp, batchAllocations: compAllocs, cost: compCost };
      });
    }

    if (changed) {
      const totalCost = round2(newAllocs.reduce((s, x) => s + x.cost, 0) + extraFallbackCost);
      updatedLogs.push({
        ...log,
        batchAllocations: newAllocs,
        components: newComponents,
        cost: totalCost,
      });
    }
  }

  return updatedLogs;
}

/**
 * Recalculate totalCost and batchAllocations for meal preps referencing an edited batch.
 */
export function recalculateMealPrepsForBatchPriceChange(
  preps: MealPrep[],
  batchId: string,
  newUnitPrice: number
): MealPrep[] {
  const updated: MealPrep[] = [];

  for (const prep of preps) {
    let changed = false;
    const oldAllocsCost = round2(prep.batchAllocations.reduce((s, x) => s + x.cost, 0));
    const extraFallbackCost = Math.max(0, round2(prep.totalCost - oldAllocsCost));

    const newAllocs = prep.batchAllocations.map((a) => {
      if (a.batchId !== batchId) return a;
      changed = true;
      return {
        ...a,
        unitPriceSnapshot: newUnitPrice,
        cost: round2(a.qty * newUnitPrice),
      };
    });

    if (changed) {
      updated.push({
        ...prep,
        batchAllocations: newAllocs,
        totalCost: round2(newAllocs.reduce((s, x) => s + x.cost, 0) + extraFallbackCost),
      });
    }
  }

  return updated;
}

/** Total remaining stock & inventory asset value for an item */
export function getItemStockSummary(batches: StockBatch[], foodItemId: string): {
  remainingQty: number;
  initialTotalQty: number;
  stockValue: number;
  activeBatchCount: number;
  currentUnitPrice: number;
  latestUnitPrice: number;
} {
  const all = batches
    .filter((b) => b.foodItemId === foodItemId)
    .sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate));
  const active = all.filter((b) => b.status === 'active' && b.remainingQty > 0);

  const remainingQty = round2(active.reduce((s, b) => s + b.remainingQty, 0));
  const initialTotalQty = round2(active.reduce((s, b) => s + b.initialQty, 0));
  const stockValue = round2(active.reduce((s, b) => s + b.remainingQty * b.unitPrice, 0));
  const currentUnitPrice = active[0]?.unitPrice ?? all[all.length - 1]?.unitPrice ?? 0;
  const latestUnitPrice = all[all.length - 1]?.unitPrice ?? 0;

  return {
    remainingQty,
    initialTotalQty,
    stockValue,
    activeBatchCount: active.length,
    currentUnitPrice,
    latestUnitPrice,
  };
}

/** Estimate how many days current stock will last based on recent 14/30-day consumption velocity */
export function estimateRunwayDays(
  remainingQty: number,
  logs: DietLog[],
  foodItemId: string,
  todayDate: string,
  windowDays = 14
): number | null {
  if (remainingQty <= 0) return 0;

  const [y, m, d] = todayDate.split('-').map(Number);
  const cutoff = new Date(y, m - 1, d - windowDays);
  const cutoffStr = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, '0')}-${String(cutoff.getDate()).padStart(2, '0')}`;

  let consumed = 0;
  const activeDates = new Set<string>();

  for (const log of logs) {
    if (log.date < cutoffStr || log.date > todayDate) continue;
    if (log.foodItemId === foodItemId) {
      consumed += log.qty;
      activeDates.add(log.date);
    } else if (log.components?.length) {
      for (const comp of log.components) {
        if (comp.foodItemId === foodItemId) {
          consumed += comp.qty;
          activeDates.add(log.date);
        }
      }
    }
  }

  if (consumed <= 0 || activeDates.size === 0) return null;
  const spanDays = Math.max(3, Math.min(windowDays, activeDates.size * 2));
  const dailyRate = consumed / spanDays;
  if (dailyRate <= 0) return null;
  return Math.max(0.5, Math.round((remainingQty / dailyRate) * 10) / 10);
}
