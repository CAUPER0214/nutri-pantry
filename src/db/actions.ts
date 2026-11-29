import { CHINA_FOOD_DB, type ReferenceFood } from '../config/chinaFoodDb';
import {
  allocateFifoDeduction,
  recalculateLogsForBatchPriceChange,
  recalculateMealPrepsForBatchPriceChange,
  refundFifoAllocations,
} from '../engine/fifo';
import { computeItemNutrition, round2, scaleNutrition, sumNutrition } from '../engine/nutrition';
import { createId, db, DEFAULT_USER_SETTINGS, offsetDateISO, todayISO } from './database';
import type {
  BasisMode,
  BatchAllocation,
  DailyMetric,
  DietLog,
  DietLogComponent,
  FoodItem,
  FoodUnit,
  MealPrep,
  MealType,
  NutritionProfile,
  Recipe,
  ShoppingItem,
  StockAdjustment,
  StockBatch,
  UserSettings,
} from './schema';

export const REF_FOOD_PREFIX = 'ref:';

export function makeRefFoodId(refId: string): string {
  return `${REF_FOOD_PREFIX}${refId}`;
}

export function isRefFoodId(foodItemId: string): boolean {
  return foodItemId.startsWith(REF_FOOD_PREFIX);
}

export function getRefFoodById(foodItemId: string): ReferenceFood | undefined {
  if (!isRefFoodId(foodItemId)) return undefined;
  const refId = foodItemId.slice(REF_FOOD_PREFIX.length);
  return CHINA_FOOD_DB.find((r) => r.refId === refId);
}

export interface ResolvedFoodSource {
  id: string;
  name: string;
  unit: FoodUnit;
  basisMode: BasisMode;
  nutrition: NutritionProfile;
  isRef: boolean;
}

/** Resolve either a user's pantry FoodItem OR a built-in CHINA_FOOD_DB reference item (no pantry entry required) */
export async function resolveFoodOrRef(foodItemId: string): Promise<ResolvedFoodSource | null> {
  if (isRefFoodId(foodItemId)) {
    const ref = getRefFoodById(foodItemId);
    if (!ref) return null;
    return {
      id: foodItemId,
      name: ref.name,
      unit: ref.unit,
      basisMode: ref.basisMode,
      nutrition: {
        kcal: ref.kcal,
        protein: ref.protein,
        fat: ref.fat,
        carbs: ref.carbs,
        micros: { ...ref.micros },
      },
      isRef: true,
    };
  }
  const item = await db.foodItems.get(foodItemId);
  if (!item) return null;
  return {
    id: item.id,
    name: item.name,
    unit: item.unit,
    basisMode: item.basisMode,
    nutrition: item.nutrition,
    isRef: false,
  };
}

export interface CompositeIngredientInput {
  foodItemId: string;
  qty: number;
  /** Optional inline custom ingredient when neither pantry nor built-in DB has it */
  custom?: {
    name: string;
    unit: FoodUnit;
    /** Nutrition for this entered qty */
    nutrition: NutritionProfile;
    cost?: number;
  };
}

/** Add a new purchase batch for a food item */
export async function addStockBatch(params: {
  foodItemId: string;
  purchaseDate: string;
  initialQty: number;
  totalPrice: number;
  expiryDate?: string;
  note?: string;
}): Promise<StockBatch> {
  const qty = Math.max(0.01, params.initialQty);
  const price = Math.max(0, params.totalPrice);
  const batch: StockBatch = {
    id: createId('batch'),
    foodItemId: params.foodItemId,
    purchaseDate: params.purchaseDate,
    initialQty: round2(qty),
    remainingQty: round2(qty),
    totalPrice: round2(price),
    unitPrice: price / qty,
    expiryDate: params.expiryDate || undefined,
    note: params.note || undefined,
    status: 'active',
    createdAt: new Date().toISOString(),
  };
  await db.stockBatches.put(batch);
  // Automatically unarchive item if restocked
  await db.foodItems.update(params.foodItemId, {
    isArchived: false,
    updatedAt: new Date().toISOString(),
  });
  return batch;
}

/** Edit an existing purchase batch (price or qty) and cascade recalculate affected diet log & meal prep costs */
export async function updateStockBatchWithCascade(
  batchId: string,
  updates: {
    initialQty: number;
    remainingQty: number;
    totalPrice: number;
    purchaseDate: string;
    expiryDate?: string;
  }
): Promise<void> {
  await db.transaction('rw', [db.stockBatches, db.dietLogs, db.mealPreps], async () => {
    const existing = await db.stockBatches.get(batchId);
    if (!existing) return;

    const initialQty = Math.max(0.01, round2(updates.initialQty));
    const remainingQty = Math.max(0, Math.min(initialQty, round2(updates.remainingQty)));
    const totalPrice = Math.max(0, round2(updates.totalPrice));
    const unitPrice = totalPrice / initialQty;
    const status = remainingQty <= 1e-4 ? 'depleted' : 'active';

    await db.stockBatches.put({
      ...existing,
      initialQty,
      remainingQty,
      totalPrice,
      unitPrice,
      purchaseDate: updates.purchaseDate,
      expiryDate: updates.expiryDate || undefined,
      status,
    });

    // Cascade recalculate cost in all diet logs & meal preps referencing this batch
    if (Math.abs(unitPrice - existing.unitPrice) > 1e-7) {
      const [allLogs, allPreps] = await Promise.all([
        db.dietLogs.toArray(),
        db.mealPreps.toArray(),
      ]);
      const changedLogs = recalculateLogsForBatchPriceChange(allLogs, batchId, unitPrice);
      const changedPreps = recalculateMealPrepsForBatchPriceChange(allPreps, batchId, unitPrice);
      if (changedLogs.length > 0) {
        await db.dietLogs.bulkPut(changedLogs);
      }
      if (changedPreps.length > 0) {
        await db.mealPreps.bulkPut(changedPreps);
      }
    }
  });
}

/** Delete a mistakenly logged purchase batch (returns snapshot for Undo) */
export async function deleteStockBatch(batchId: string): Promise<StockBatch | null> {
  const existing = await db.stockBatches.get(batchId);
  if (!existing) return null;
  await db.stockBatches.delete(batchId);
  return existing;
}

/** Restore a deleted purchase batch (Undo) */
export async function restoreStockBatch(batch: StockBatch): Promise<void> {
  await db.stockBatches.put(batch);
}

/** Calibrate stock or mark empty bottle / spoilage write-off (returns adjustment record for Undo) */
export async function adjustItemStock(params: {
  foodItemId: string;
  targetRemainingQty: number;
  reason: 'spoilage' | 'audit' | 'bone_peel' | 'bottle_empty';
  note?: string;
}): Promise<StockAdjustment | null> {
  return db.transaction('rw', [db.stockBatches, db.stockAdjustments], async () => {
    const allItemBatches = (
      await db.stockBatches.where('foodItemId').equals(params.foodItemId).toArray()
    ).sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate));

    const activeBatches = allItemBatches.filter((b) => b.status === 'active' && b.remainingQty > 0);

    const currentTotal = round2(activeBatches.reduce((s, b) => s + b.remainingQty, 0));
    const target = Math.max(0, round2(params.targetRemainingQty));
    const delta = round2(target - currentTotal);
    if (Math.abs(delta) < 1e-4) return null;

    let lossCost = 0;
    const batchAllocations: BatchAllocation[] = [];
    let touchedBatchId: string | undefined;
    let createdBatchId: string | undefined;

    if (delta < 0) {
      // Reduce oldest batches first and track exact allocations for undo
      let toRemove = Math.abs(delta);
      for (const b of activeBatches) {
        if (toRemove <= 1e-4) break;
        const cut = Math.min(b.remainingQty, toRemove);
        const cutCost = round2(cut * b.unitPrice);
        lossCost = round2(lossCost + cutCost);
        b.remainingQty = round2(b.remainingQty - cut);
        if (b.remainingQty <= 1e-4) {
          b.remainingQty = 0;
          b.status = params.reason === 'spoilage' ? 'discarded' : 'depleted';
        }
        await db.stockBatches.put(b);
        batchAllocations.push({
          batchId: b.id,
          foodItemId: params.foodItemId,
          qty: round2(cut),
          unitPriceSnapshot: b.unitPrice,
          cost: cutCost,
        });
        toRemove = round2(toRemove - cut);
      }
    } else if (activeBatches.length > 0) {
      // Increase newest active batch, keeping unitPrice consistent
      const newest = { ...activeBatches[activeBatches.length - 1] };
      newest.remainingQty = round2(newest.remainingQty + delta);
      if (newest.remainingQty > newest.initialQty) {
        newest.initialQty = newest.remainingQty;
        newest.totalPrice = round2(newest.initialQty * newest.unitPrice);
      }
      touchedBatchId = newest.id;
      await db.stockBatches.put(newest);
    } else if (allItemBatches.length > 0) {
      // Revive the newest depleted/discarded batch when adjusting up from 0
      const newest = { ...allItemBatches[allItemBatches.length - 1] };
      newest.remainingQty = round2(delta);
      if (newest.remainingQty > newest.initialQty) {
        newest.initialQty = newest.remainingQty;
        newest.totalPrice = round2(newest.initialQty * newest.unitPrice);
      }
      newest.status = 'active';
      touchedBatchId = newest.id;
      await db.stockBatches.put(newest);
    } else {
      // No batches exist yet: create a 0-cost audit calibration batch
      const auditBatch: StockBatch = {
        id: createId('batch'),
        foodItemId: params.foodItemId,
        purchaseDate: todayISO(),
        initialQty: round2(delta),
        remainingQty: round2(delta),
        totalPrice: 0,
        unitPrice: 0,
        status: 'active',
        note: '盘点校准入库',
        createdAt: new Date().toISOString(),
      };
      createdBatchId = auditBatch.id;
      touchedBatchId = auditBatch.id;
      await db.stockBatches.put(auditBatch);
    }

    const adj: StockAdjustment = {
      id: createId('adj'),
      date: todayISO(),
      foodItemId: params.foodItemId,
      batchId: touchedBatchId,
      deltaQty: delta,
      reason: params.reason,
      lossCost,
      batchAllocations: batchAllocations.length > 0 ? batchAllocations : undefined,
      createdBatchId,
      note: params.note,
      createdAt: new Date().toISOString(),
    };
    await db.stockAdjustments.put(adj);
    return adj;
  });
}

/** Undo / delete a stock adjustment and restore exact batch quantities */
export async function revertStockAdjustment(adjustmentId: string): Promise<boolean> {
  return db.transaction('rw', [db.stockBatches, db.stockAdjustments], async () => {
    const adj = await db.stockAdjustments.get(adjustmentId);
    if (!adj) return false;

    if (adj.deltaQty < 0 && adj.batchAllocations?.length) {
      const ids = Array.from(new Set(adj.batchAllocations.map((a) => a.batchId)));
      const batches = (await db.stockBatches.bulkGet(ids)).filter(Boolean) as StockBatch[];
      const map = new Map(batches.map((b) => [b.id, { ...b }]));
      for (const alloc of adj.batchAllocations) {
        const b = map.get(alloc.batchId);
        if (!b) continue;
        b.remainingQty = round2(Math.min(b.initialQty, b.remainingQty + alloc.qty));
        if (b.remainingQty > 0) b.status = 'active';
      }
      await db.stockBatches.bulkPut(Array.from(map.values()));
    } else if (adj.deltaQty > 0) {
      if (adj.createdBatchId) {
        await db.stockBatches.delete(adj.createdBatchId);
      } else if (adj.batchId) {
        const b = await db.stockBatches.get(adj.batchId);
        if (b) {
          const nextRem = round2(Math.max(0, b.remainingQty - adj.deltaQty));
          await db.stockBatches.put({
            ...b,
            remainingQty: nextRem,
            status: nextRem <= 1e-4 ? 'depleted' : 'active',
          });
        }
      }
    }

    await db.stockAdjustments.delete(adjustmentId);
    return true;
  });
}

/** Update food item nutrition with optional cascading historical recalculation (including mealPreps & prep logs) */
export async function updateFoodItemWithCascade(
  item: FoodItem,
  recalculateHistory: boolean
): Promise<void> {
  await db.transaction('rw', [db.foodItems, db.dietLogs, db.mealPreps], async () => {
    await db.foodItems.put({ ...item, updatedAt: new Date().toISOString() });

    if (!recalculateHistory) return;

    const [allLogs, allPreps, allFoods] = await Promise.all([
      db.dietLogs.toArray(),
      db.mealPreps.toArray(),
      db.foodItems.toArray(),
    ]);
    const foodMap = new Map(allFoods.map((f) => [f.id, f]));
    foodMap.set(item.id, item);

    // 1. Update mealPreps referencing this item
    const updatedPreps: MealPrep[] = [];
    for (const prep of allPreps) {
      if (!prep.sourceItems.some((s) => s.foodItemId === item.id)) continue;
      const newSourceItems = prep.sourceItems.map((s) =>
        s.foodItemId === item.id ? { ...s, name: item.name, unit: item.unit } : s
      );
      const newTotalNutr = sumNutrition(
        newSourceItems.map((s) => {
          const f = foodMap.get(s.foodItemId);
          return f ? computeItemNutrition(f, s.qty) : { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
        })
      );
      updatedPreps.push({ ...prep, sourceItems: newSourceItems, totalNutrition: newTotalNutr });
    }
    if (updatedPreps.length > 0) {
      await db.mealPreps.bulkPut(updatedPreps);
    }

    const prepMap = new Map(allPreps.map((p) => [p.id, p]));
    for (const p of updatedPreps) prepMap.set(p.id, p);

    // 2. Update dietLogs referencing this item (single, composite, or prep)
    const updatedLogs: DietLog[] = [];
    for (const log of allLogs) {
      if (log.foodItemId === item.id && log.sourceType === 'item') {
        const newNutr = computeItemNutrition(item, log.qty);
        updatedLogs.push({ ...log, titleSnapshot: item.name, unit: item.unit, nutrition: newNutr });
      } else if (log.components?.some((c) => c.foodItemId === item.id)) {
        const newComps = log.components.map((c) => {
          if (c.foodItemId !== item.id) return c;
          return { ...c, name: item.name, unit: item.unit, nutrition: computeItemNutrition(item, c.qty) };
        });
        updatedLogs.push({
          ...log,
          components: newComps,
          nutrition: sumNutrition(newComps.map((c) => c.nutrition)),
        });
      } else if (log.sourceType === 'prep' && log.prepId) {
        const updatedPrep = updatedPreps.find((p) => p.id === log.prepId);
        if (updatedPrep) {
          const ratio = log.qty / Math.max(updatedPrep.totalServings, 0.5);
          updatedLogs.push({
            ...log,
            nutrition: scaleNutrition(updatedPrep.totalNutrition, ratio),
          });
        }
      }
    }

    if (updatedLogs.length > 0) {
      await db.dietLogs.bulkPut(updatedLogs);
    }
  });
}

/** Delete a food item and its stock batches (returns snapshot for Undo) */
export async function deleteFoodItemWithBatches(
  foodItemId: string
): Promise<{ item: FoodItem; batches: StockBatch[] } | null> {
  return db.transaction('rw', [db.foodItems, db.stockBatches], async () => {
    const item = await db.foodItems.get(foodItemId);
    if (!item) return null;
    const batches = await db.stockBatches.where('foodItemId').equals(foodItemId).toArray();
    await db.stockBatches.bulkDelete(batches.map((b) => b.id));
    await db.foodItems.delete(foodItemId);
    return { item, batches };
  });
}

export async function restoreFoodItemWithBatches(snapshot: {
  item: FoodItem;
  batches: StockBatch[];
}): Promise<void> {
  await db.transaction('rw', [db.foodItems, db.stockBatches], async () => {
    await db.foodItems.put(snapshot.item);
    if (snapshot.batches.length > 0) {
      await db.stockBatches.bulkPut(snapshot.batches);
    }
  });
}

/** Log a single food item (supports BOTH pantry items with FIFO deduction AND built-in ref items without adding to pantry) */
export async function logSingleFood(params: {
  date: string;
  mealType: MealType;
  foodItemId: string;
  qty: number;
  cost?: number;
}): Promise<DietLog> {
  return db.transaction('rw', [db.foodItems, db.stockBatches, db.dietLogs], async () => {
    const resolved = await resolveFoodOrRef(params.foodItemId);
    if (!resolved) throw new Error('未找到该食材');

    let cost = round2(Math.max(0, params.cost ?? 0));
    let allocations: BatchAllocation[] = [];

    if (!resolved.isRef) {
      const batches = await db.stockBatches.where('foodItemId').equals(resolved.id).toArray();
      const fifo = allocateFifoDeduction(batches, resolved.id, params.qty);
      if (fifo.updatedBatches.length > 0) {
        await db.stockBatches.bulkPut(fifo.updatedBatches);
      }
      cost = fifo.totalCost;
      allocations = fifo.allocations;
    }

    const nutrition = computeItemNutrition(resolved, params.qty);
    const log: DietLog = {
      id: createId('log'),
      date: params.date,
      mealType: params.mealType,
      sourceType: 'item',
      foodItemId: resolved.id,
      titleSnapshot: resolved.name,
      qty: round2(params.qty),
      unit: resolved.unit,
      nutrition,
      cost,
      batchAllocations: allocations,
      createdAt: new Date().toISOString(),
    };

    await db.dietLogs.put(log);
    return log;
  });
}

/**
 * Log a recipe or quick-cook multi-ingredient dish!
 * Supports mixing pantry items (auto FIFO stock deduction), built-in CHINA_FOOD_DB items (no pantry required),
 * and ad-hoc custom ingredients!
 * Also supports batch cooking: totalServings > eatenServings automatically stores leftover portions in mealPreps.
 */
export async function logCompositeMeal(params: {
  date: string;
  mealType: MealType;
  title: string;
  sourceType: 'recipe' | 'quick_cook';
  recipeId?: string;
  totalServings: number;
  eatenServings: number;
  ingredients: CompositeIngredientInput[];
  saveAsRecipe?: boolean;
}): Promise<DietLog> {
  return db.transaction(
    'rw',
    [db.foodItems, db.stockBatches, db.dietLogs, db.mealPreps, db.recipes],
    async () => {
      const totalServings = Math.max(0.5, params.totalServings);
      const eatenServings = Math.max(0.25, Math.min(totalServings, params.eatenServings));
      const eatRatio = eatenServings / totalServings;

      const allComponentsPot: DietLogComponent[] = [];
      const allBatchesToSave = new Map<string, StockBatch>();

      for (const ing of params.ingredients) {
        if (ing.qty <= 0) continue;

        if (ing.custom) {
          allComponentsPot.push({
            foodItemId: ing.foodItemId || createId('custom'),
            name: ing.custom.name.trim() || '自定义食材',
            qty: round2(ing.qty),
            unit: ing.custom.unit,
            nutrition: ing.custom.nutrition,
            cost: round2(Math.max(0, ing.custom.cost ?? 0)),
            batchAllocations: [],
          });
          continue;
        }

        const resolved = await resolveFoodOrRef(ing.foodItemId);
        if (!resolved) continue;

        let compCost = 0;
        let compAllocs: BatchAllocation[] = [];

        if (!resolved.isRef) {
          const dbBatches = await db.stockBatches.where('foodItemId').equals(resolved.id).toArray();
          const effectiveBatches = dbBatches.map((b) => allBatchesToSave.get(b.id) ?? b);
          const fifo = allocateFifoDeduction(effectiveBatches, resolved.id, ing.qty);
          for (const b of fifo.updatedBatches) {
            allBatchesToSave.set(b.id, b);
          }
          compCost = fifo.totalCost;
          compAllocs = fifo.allocations;
        }

        allComponentsPot.push({
          foodItemId: resolved.id,
          name: resolved.name,
          qty: round2(ing.qty),
          unit: resolved.unit,
          nutrition: computeItemNutrition(resolved, ing.qty),
          cost: compCost,
          batchAllocations: compAllocs,
        });
      }

      if (allBatchesToSave.size > 0) {
        await db.stockBatches.bulkPut(Array.from(allBatchesToSave.values()));
      }

      const potNutrition = sumNutrition(allComponentsPot.map((c) => c.nutrition));
      const potCost = round2(allComponentsPot.reduce((s, c) => s + c.cost, 0));
      const potAllocations: BatchAllocation[] = allComponentsPot.flatMap((c) => c.batchAllocations);

      // If leftover servings exist, save to fridge mealPreps
      let prepId: string | undefined;
      const leftoverServings = round2(totalServings - eatenServings);
      if (leftoverServings > 0.01) {
        prepId = createId('prep');
        const prep: MealPrep = {
          id: prepId,
          name: params.title,
          createdDate: params.date,
          totalServings,
          remainingServings: leftoverServings,
          totalNutrition: potNutrition,
          totalCost: potCost,
          sourceItems: allComponentsPot.map((c) => ({
            foodItemId: c.foodItemId,
            name: c.name,
            qty: c.qty,
            unit: c.unit,
          })),
          batchAllocations: potAllocations,
          status: 'active',
        };
        await db.mealPreps.put(prep);
      }

      // Scale eaten portion for today's diet log
      const eatenComponents: DietLogComponent[] = allComponentsPot.map((c) => ({
        ...c,
        qty: round2(c.qty * eatRatio),
        nutrition: scaleNutrition(c.nutrition, eatRatio),
        cost: round2(c.cost * eatRatio),
        batchAllocations: c.batchAllocations.map((a) => ({
          ...a,
          qty: round2(a.qty * eatRatio),
          cost: round2(a.cost * eatRatio),
        })),
      }));

      const log: DietLog = {
        id: createId('log'),
        date: params.date,
        mealType: params.mealType,
        sourceType: params.sourceType,
        recipeId: params.recipeId,
        prepId,
        titleSnapshot: params.title,
        qty: eatenServings,
        unit: '份',
        nutrition: scaleNutrition(potNutrition, eatRatio),
        cost: round2(potCost * eatRatio),
        batchAllocations: eatenComponents.flatMap((c) => c.batchAllocations),
        components: eatenComponents,
        createdAt: new Date().toISOString(),
      };
      await db.dietLogs.put(log);

      if (params.saveAsRecipe) {
        const recipe: Recipe = {
          id: createId('rcp'),
          name: params.title,
          defaultServings: totalServings,
          items: allComponentsPot.map((c) => ({
            foodItemId: c.foodItemId,
            defaultQty: c.qty,
          })),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        await db.recipes.put(recipe);
      }

      return log;
    }
  );
}

/** Pick sensible default meal type based on current local hour */
export function getDefaultMealTypeByTime(date = new Date()): MealType {
  const h = date.getHours();
  if (h >= 5 && h < 10) return 'breakfast';
  if (h >= 10 && h < 15) return 'lunch';
  if (h >= 15 && h < 21) return 'dinner';
  return 'snack';
}

/** Build scaled DietLogComponents for a meal prep serving so category spend & cascade recalc stay accurate */
async function buildPrepServingComponents(
  prep: MealPrep,
  ratio: number
): Promise<{ components: DietLogComponent[]; allocations: BatchAllocation[] }> {
  const scaledAllocs: BatchAllocation[] = prep.batchAllocations.map((a) => ({
    ...a,
    qty: round2(a.qty * ratio),
    cost: round2(a.cost * ratio),
  }));

  const allocsByFood = new Map<string, BatchAllocation[]>();
  for (const a of scaledAllocs) {
    const arr = allocsByFood.get(a.foodItemId) ?? [];
    arr.push(a);
    allocsByFood.set(a.foodItemId, arr);
  }

  const components: DietLogComponent[] = [];
  for (const src of prep.sourceItems) {
    const resolved = await resolveFoodOrRef(src.foodItemId);
    const scaledQty = round2(src.qty * ratio);
    const compAllocs = allocsByFood.get(src.foodItemId) ?? [];
    const compCost = round2(compAllocs.reduce((s, x) => s + x.cost, 0));
    const nutr = resolved
      ? computeItemNutrition(resolved, scaledQty)
      : { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
    components.push({
      foodItemId: src.foodItemId,
      name: src.name,
      qty: scaledQty,
      unit: src.unit,
      nutrition: nutr,
      cost: compCost,
      batchAllocations: compAllocs,
    });
  }

  return { components, allocations: scaledAllocs };
}

/** Eat 1 (or custom) serving from an active MealPrep in the fridge */
export async function consumeMealPrepServing(params: {
  prepId: string;
  date: string;
  mealType: MealType;
  servings?: number;
}): Promise<DietLog> {
  return db.transaction('rw', [db.mealPreps, db.dietLogs, db.foodItems], async () => {
    const prep = await db.mealPreps.get(params.prepId);
    if (!prep || prep.remainingServings <= 0) throw new Error('备餐份数已吃完');

    const eat = round2(Math.min(prep.remainingServings, Math.max(0.25, params.servings ?? 1)));
    const ratio = eat / Math.max(prep.totalServings, 0.5);

    const newRemaining = round2(Math.max(0, prep.remainingServings - eat));
    await db.mealPreps.put({
      ...prep,
      remainingServings: newRemaining,
      status: newRemaining <= 0.01 ? 'finished' : 'active',
    });

    const { components, allocations } = await buildPrepServingComponents(prep, ratio);

    const log: DietLog = {
      id: createId('log'),
      date: params.date,
      mealType: params.mealType,
      sourceType: 'prep',
      prepId: prep.id,
      titleSnapshot: `${prep.name}（备餐）`,
      qty: eat,
      unit: '份',
      nutrition: scaleNutrition(prep.totalNutrition, ratio),
      cost: round2(prep.totalCost * ratio),
      batchAllocations: allocations,
      components,
      createdAt: new Date().toISOString(),
    };
    await db.dietLogs.put(log);
    return log;
  });
}

/** Edit an active meal prep's name or remaining servings */
export async function updateMealPrep(
  prepId: string,
  updates: { name?: string; remainingServings?: number }
): Promise<void> {
  const prep = await db.mealPreps.get(prepId);
  if (!prep) return;
  const nextRem =
    updates.remainingServings !== undefined
      ? round2(Math.max(0, Math.min(prep.totalServings, updates.remainingServings)))
      : prep.remainingServings;
  await db.mealPreps.put({
    ...prep,
    name: updates.name?.trim() || prep.name,
    remainingServings: nextRem,
    status: nextRem <= 0.01 ? 'finished' : 'active',
  });
}

/** Discard or delete a meal prep (optionally refunding unused portion of raw batches), returns snapshot for Undo */
export async function deleteMealPrep(
  prepId: string,
  refundUnusedStock = false
): Promise<{ prep: MealPrep; refundedAllocations: BatchAllocation[] } | null> {
  return db.transaction('rw', [db.mealPreps, db.stockBatches], async () => {
    const prep = await db.mealPreps.get(prepId);
    if (!prep) return null;

    let refundedAllocations: BatchAllocation[] = [];
    if (refundUnusedStock && prep.remainingServings > 0 && prep.batchAllocations.length > 0) {
      const ratio = prep.remainingServings / Math.max(prep.totalServings, 0.5);
      refundedAllocations = prep.batchAllocations.map((a) => ({
        ...a,
        qty: round2(a.qty * ratio),
        cost: round2(a.cost * ratio),
      }));
      const ids = Array.from(new Set(refundedAllocations.map((a) => a.batchId)));
      const batches = (await db.stockBatches.bulkGet(ids)).filter(Boolean) as StockBatch[];
      const refunded = refundFifoAllocations(batches, refundedAllocations);
      if (refunded.length > 0) await db.stockBatches.bulkPut(refunded);
    }

    await db.mealPreps.delete(prepId);
    return { prep, refundedAllocations };
  });
}

/** Restore a deleted meal prep (Undo) */
export async function restoreMealPrep(snapshot: {
  prep: MealPrep;
  refundedAllocations: BatchAllocation[];
}): Promise<void> {
  await db.transaction('rw', [db.mealPreps, db.stockBatches], async () => {
    if (snapshot.refundedAllocations.length > 0) {
      const ids = Array.from(new Set(snapshot.refundedAllocations.map((a) => a.batchId)));
      const batches = (await db.stockBatches.bulkGet(ids)).filter(Boolean) as StockBatch[];
      const map = new Map(batches.map((b) => [b.id, { ...b }]));
      for (const a of snapshot.refundedAllocations) {
        const b = map.get(a.batchId);
        if (!b) continue;
        b.remainingQty = round2(Math.max(0, b.remainingQty - a.qty));
        b.status = b.remainingQty <= 1e-4 ? 'depleted' : 'active';
      }
      await db.stockBatches.bulkPut(Array.from(map.values()));
    }
    await db.mealPreps.put(snapshot.prep);
  });
}

/** Log dining out / takeout meal (does not deduct pantry stock) */
export async function logDiningOut(params: {
  date: string;
  mealType: MealType;
  title: string;
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
  cost: number;
  micros?: Record<string, number>;
}): Promise<DietLog> {
  const nutrition: NutritionProfile = {
    kcal: Math.max(0, params.kcal),
    protein: Math.max(0, params.protein),
    fat: Math.max(0, params.fat),
    carbs: Math.max(0, params.carbs),
    micros: params.micros ?? {},
  };
  const log: DietLog = {
    id: createId('log'),
    date: params.date,
    mealType: params.mealType,
    sourceType: 'dining_out',
    titleSnapshot: params.title.trim() || '外食记录',
    qty: 1,
    unit: '份',
    nutrition,
    cost: round2(Math.max(0, params.cost)),
    batchAllocations: [],
    createdAt: new Date().toISOString(),
  };
  await db.dietLogs.put(log);
  return log;
}

/** Delete any diet log and automatically refund FIFO stock (or mealPrep serving); returns deleted log for Undo */
export async function deleteDietLogWithRefund(logId: string): Promise<DietLog | null> {
  return db.transaction('rw', [db.dietLogs, db.stockBatches, db.mealPreps], async () => {
    const log = await db.dietLogs.get(logId);
    if (!log) return null;

    if (log.sourceType === 'prep' && log.prepId) {
      const prep = await db.mealPreps.get(log.prepId);
      if (prep) {
        await db.mealPreps.put({
          ...prep,
          remainingServings: round2(Math.min(prep.totalServings, prep.remainingServings + log.qty)),
          status: 'active',
        });
      }
    } else if (log.batchAllocations.length > 0) {
      const batchIds = Array.from(new Set(log.batchAllocations.map((a) => a.batchId)));
      const batches = (await db.stockBatches.bulkGet(batchIds)).filter(Boolean) as StockBatch[];
      const refunded = refundFifoAllocations(batches, log.batchAllocations);
      if (refunded.length > 0) {
        await db.stockBatches.bulkPut(refunded);
      }
    }

    await db.dietLogs.delete(logId);
    return log;
  });
}

/** Restore a recently deleted diet log and re-deduct its stock / mealPrep serving (Undo) */
export async function restoreDeletedDietLog(log: DietLog): Promise<void> {
  await db.transaction('rw', [db.dietLogs, db.stockBatches, db.mealPreps], async () => {
    if (log.sourceType === 'prep' && log.prepId) {
      const prep = await db.mealPreps.get(log.prepId);
      if (prep) {
        const nextRem = round2(Math.max(0, prep.remainingServings - log.qty));
        await db.mealPreps.put({
          ...prep,
          remainingServings: nextRem,
          status: nextRem <= 0.01 ? 'finished' : 'active',
        });
      }
    } else if (log.batchAllocations.length > 0) {
      const batchIds = Array.from(new Set(log.batchAllocations.map((a) => a.batchId)));
      const batches = (await db.stockBatches.bulkGet(batchIds)).filter(Boolean) as StockBatch[];
      const map = new Map(batches.map((b) => [b.id, { ...b }]));
      for (const a of log.batchAllocations) {
        const b = map.get(a.batchId);
        if (!b) continue;
        b.remainingQty = round2(Math.max(0, b.remainingQty - a.qty));
        b.status = b.remainingQty <= 1e-4 ? 'depleted' : 'active';
      }
      await db.stockBatches.bulkPut(Array.from(map.values()));
    }
    await db.dietLogs.put(log);
  });
}

/** Delete multiple diet logs at once (batch delete from a meal), refunding all FIFO stock & returning snapshots for Undo */
export async function deleteMultipleDietLogs(logIds: string[]): Promise<DietLog[]> {
  const deleted: DietLog[] = [];
  for (const id of logIds) {
    const d = await deleteDietLogWithRefund(id);
    if (d) deleted.push(d);
  }
  return deleted;
}

/** Restore a previously edited diet log back to its prior snapshot (Undo after deleting/modifying items in a meal) */
export async function restoreEditedDietLog(previousLog: DietLog): Promise<void> {
  await db.transaction('rw', [db.dietLogs, db.stockBatches, db.mealPreps], async () => {
    const current = await db.dietLogs.get(previousLog.id);

    // 1. Undo current log's allocations / prep deduction if still present
    if (current) {
      if (current.sourceType === 'prep' && current.prepId) {
        const prep = await db.mealPreps.get(current.prepId);
        if (prep) {
          await db.mealPreps.put({
            ...prep,
            remainingServings: round2(Math.min(prep.totalServings, prep.remainingServings + current.qty)),
            status: 'active',
          });
        }
      } else if (current.batchAllocations.length > 0) {
        const ids = Array.from(new Set(current.batchAllocations.map((a) => a.batchId)));
        const batches = (await db.stockBatches.bulkGet(ids)).filter(Boolean) as StockBatch[];
        const refunded = refundFifoAllocations(batches, current.batchAllocations);
        if (refunded.length > 0) await db.stockBatches.bulkPut(refunded);
      }
    }

    // 2. Re-apply previousLog's allocations / prep deduction
    if (previousLog.sourceType === 'prep' && previousLog.prepId) {
      const prep = await db.mealPreps.get(previousLog.prepId);
      if (prep) {
        const nextRem = round2(Math.max(0, prep.remainingServings - previousLog.qty));
        await db.mealPreps.put({
          ...prep,
          remainingServings: nextRem,
          status: nextRem <= 0.01 ? 'finished' : 'active',
        });
      }
    } else if (previousLog.batchAllocations.length > 0) {
      const ids = Array.from(new Set(previousLog.batchAllocations.map((a) => a.batchId)));
      const batches = (await db.stockBatches.bulkGet(ids)).filter(Boolean) as StockBatch[];
      const map = new Map(batches.map((b) => [b.id, { ...b }]));
      for (const a of previousLog.batchAllocations) {
        const b = map.get(a.batchId);
        if (!b) continue;
        b.remainingQty = round2(Math.max(0, b.remainingQty - a.qty));
        b.status = b.remainingQty <= 1e-4 ? 'depleted' : 'active';
      }
      await db.stockBatches.bulkPut(Array.from(map.values()));
    }

    await db.dietLogs.put(previousLog);
  });
}

/** Edit quantity and/or mealType of a single-item diet log (supports both pantry items and built-in ref items) */
export async function editSingleDietLog(
  logId: string,
  updates: { qty: number; mealType?: MealType }
): Promise<DietLog | null> {
  return db.transaction('rw', [db.dietLogs, db.foodItems, db.stockBatches], async () => {
    const log = await db.dietLogs.get(logId);
    if (!log || log.sourceType !== 'item' || !log.foodItemId) return null;

    const resolved = await resolveFoodOrRef(log.foodItemId);
    if (!resolved) return null;

    const newQty = Math.max(0.01, updates.qty);
    let nextCost = log.cost;
    let nextAllocs = log.batchAllocations;

    if (!resolved.isRef) {
      const allItemBatches = await db.stockBatches.where('foodItemId').equals(resolved.id).toArray();
      const refundedMap = new Map(allItemBatches.map((b) => [b.id, { ...b }]));

      // 1. Refund old allocations
      const refunded = refundFifoAllocations(allItemBatches, log.batchAllocations);
      for (const b of refunded) refundedMap.set(b.id, b);

      // 2. Deduct new quantity
      const fifo = allocateFifoDeduction(Array.from(refundedMap.values()), resolved.id, newQty);
      for (const b of fifo.updatedBatches) refundedMap.set(b.id, b);

      await db.stockBatches.bulkPut(Array.from(refundedMap.values()));
      nextCost = fifo.totalCost;
      nextAllocs = fifo.allocations;
    }

    await db.dietLogs.put({
      ...log,
      mealType: updates.mealType ?? log.mealType,
      qty: round2(newQty),
      nutrition: computeItemNutrition(resolved, newQty),
      cost: nextCost,
      batchAllocations: nextAllocs,
    });
    return log;
  });
}

/** Backwards-compatible alias */
export async function editSingleDietLogQty(logId: string, newQty: number): Promise<void> {
  await editSingleDietLog(logId, { qty: newQty });
}

/** Edit dining-out diet log completely */
export async function editDiningOutLog(
  logId: string,
  updates: {
    title: string;
    mealType: MealType;
    kcal: number;
    protein: number;
    fat: number;
    carbs: number;
    cost: number;
  }
): Promise<DietLog | null> {
  const log = await db.dietLogs.get(logId);
  if (!log || log.sourceType !== 'dining_out') return null;
  await db.dietLogs.put({
    ...log,
    mealType: updates.mealType,
    titleSnapshot: updates.title.trim() || '外食记录',
    nutrition: {
      kcal: Math.max(0, updates.kcal),
      protein: Math.max(0, updates.protein),
      fat: Math.max(0, updates.fat),
      carbs: Math.max(0, updates.carbs),
      micros: log.nutrition.micros ?? {},
    },
    cost: round2(Math.max(0, updates.cost)),
  });
  return log;
}

/**
 * Edit a composite (recipe / quick_cook) diet log:
 * - Refund old FIFO allocations & deduct edited ingredients (supports pantry items, built-in ref items & custom snapshots)
 * - Automatically deletes the whole log & refunds all nutrition/stock if all ingredients were removed!
 * - Returns { previousLog, deleted } for instant Undo support.
 */
export async function editCompositeDietLog(
  logId: string,
  updates: {
    title: string;
    mealType: MealType;
    ingredients: Array<
      CompositeIngredientInput & {
        /** Existing component snapshot fallback for custom or deleted foods */
        fallbackComponent?: DietLogComponent;
      }
    >;
  }
): Promise<{ previousLog: DietLog; deleted: boolean } | null> {
  const validInputs = updates.ingredients.filter((i) => i.qty > 0);
  if (validInputs.length === 0) {
    const deletedLog = await deleteDietLogWithRefund(logId);
    return deletedLog ? { previousLog: deletedLog, deleted: true } : null;
  }

  return db.transaction('rw', [db.dietLogs, db.foodItems, db.stockBatches], async () => {
    const log = await db.dietLogs.get(logId);
    if (!log || (log.sourceType !== 'recipe' && log.sourceType !== 'quick_cook')) return null;

    const touchedBatches = new Map<string, StockBatch>();

    // 1. Refund old allocations into in-transaction map
    if (log.batchAllocations.length > 0) {
      const oldIds = Array.from(new Set(log.batchAllocations.map((a) => a.batchId)));
      const oldBatches = (await db.stockBatches.bulkGet(oldIds)).filter(Boolean) as StockBatch[];
      const refunded = refundFifoAllocations(oldBatches, log.batchAllocations);
      for (const b of refunded) touchedBatches.set(b.id, b);
    }

    // 2. Re-allocate kept/edited ingredients via FIFO or built-in ref DB
    const newComponents: DietLogComponent[] = [];
    for (const ing of validInputs) {
      if (ing.custom) {
        newComponents.push({
          foodItemId: ing.foodItemId || createId('custom'),
          name: ing.custom.name.trim() || '自定义食材',
          qty: round2(ing.qty),
          unit: ing.custom.unit,
          nutrition: ing.custom.nutrition,
          cost: round2(Math.max(0, ing.custom.cost ?? 0)),
          batchAllocations: [],
        });
        continue;
      }

      const resolved = await resolveFoodOrRef(ing.foodItemId);
      if (resolved) {
        let compCost = 0;
        let compAllocs: BatchAllocation[] = [];

        if (!resolved.isRef) {
          const dbBatches = await db.stockBatches.where('foodItemId').equals(resolved.id).toArray();
          const effectiveBatches = dbBatches.map((b) => touchedBatches.get(b.id) ?? b);
          const fifo = allocateFifoDeduction(effectiveBatches, resolved.id, ing.qty);
          for (const b of fifo.updatedBatches) touchedBatches.set(b.id, b);
          compCost = fifo.totalCost;
          compAllocs = fifo.allocations;
        }

        newComponents.push({
          foodItemId: resolved.id,
          name: resolved.name,
          qty: round2(ing.qty),
          unit: resolved.unit,
          nutrition: computeItemNutrition(resolved, ing.qty),
          cost: compCost,
          batchAllocations: compAllocs,
        });
      } else if (ing.fallbackComponent) {
        const ratio = ing.fallbackComponent.qty > 0 ? ing.qty / ing.fallbackComponent.qty : 1;
        newComponents.push({
          ...ing.fallbackComponent,
          qty: round2(ing.qty),
          nutrition: scaleNutrition(ing.fallbackComponent.nutrition, ratio),
          cost: round2(ing.fallbackComponent.cost * ratio),
          batchAllocations: [],
        });
      }
    }

    if (touchedBatches.size > 0) {
      await db.stockBatches.bulkPut(Array.from(touchedBatches.values()));
    }

    const totalNutr = sumNutrition(newComponents.map((c) => c.nutrition));
    const totalCost = round2(newComponents.reduce((s, c) => s + c.cost, 0));

    await db.dietLogs.put({
      ...log,
      titleSnapshot: updates.title.trim() || log.titleSnapshot,
      mealType: updates.mealType,
      nutrition: totalNutr,
      cost: totalCost,
      batchAllocations: newComponents.flatMap((c) => c.batchAllocations),
      components: newComponents,
    });

    return { previousLog: log, deleted: false };
  });
}

/** Edit a meal-prep diet log's servings, mealType, or removed components (syncing nutrition reduction) */
export async function editPrepDietLog(
  logId: string,
  updates: { servings: number; mealType: MealType; keptComponents?: DietLogComponent[] }
): Promise<{ previousLog: DietLog; deleted: boolean } | null> {
  if (updates.keptComponents && updates.keptComponents.length === 0) {
    const deletedLog = await deleteDietLogWithRefund(logId);
    return deletedLog ? { previousLog: deletedLog, deleted: true } : null;
  }

  return db.transaction('rw', [db.dietLogs, db.mealPreps, db.foodItems], async () => {
    const log = await db.dietLogs.get(logId);
    if (!log || log.sourceType !== 'prep') return null;

    const prep = log.prepId ? await db.mealPreps.get(log.prepId) : undefined;
    if (!prep) {
      const nextComps = updates.keptComponents ?? log.components;
      const nextNutr =
        updates.keptComponents && updates.keptComponents.length > 0
          ? sumNutrition(updates.keptComponents.map((c) => c.nutrition))
          : log.nutrition;
      await db.dietLogs.put({
        ...log,
        mealType: updates.mealType,
        components: nextComps,
        nutrition: nextNutr,
      });
      return { previousLog: log, deleted: false };
    }

    const available = round2(prep.remainingServings + log.qty);
    const nextEat = round2(Math.max(0.25, Math.min(available, updates.servings)));
    const nextRem = round2(Math.max(0, available - nextEat));
    const servingsChanged = Math.abs(nextEat - log.qty) > 1e-4;

    await db.mealPreps.put({
      ...prep,
      remainingServings: nextRem,
      status: nextRem <= 0.01 ? 'finished' : 'active',
    });

    const removedSomeComp =
      updates.keptComponents !== undefined &&
      updates.keptComponents.length < (log.components?.length ?? 0);

    if (updates.keptComponents && (!servingsChanged || removedSomeComp)) {
      const scaleFactor = servingsChanged && log.qty > 0 ? nextEat / log.qty : 1;
      const finalComps: DietLogComponent[] =
        Math.abs(scaleFactor - 1) > 1e-4
          ? updates.keptComponents.map((c) => ({
              ...c,
              qty: round2(c.qty * scaleFactor),
              nutrition: scaleNutrition(c.nutrition, scaleFactor),
              cost: round2(c.cost * scaleFactor),
              batchAllocations: c.batchAllocations.map((a) => ({
                ...a,
                qty: round2(a.qty * scaleFactor),
                cost: round2(a.cost * scaleFactor),
              })),
            }))
          : updates.keptComponents;

      const nextNutr = sumNutrition(finalComps.map((c) => c.nutrition));
      const nextCost = round2(finalComps.reduce((s, c) => s + c.cost, 0));
      await db.dietLogs.put({
        ...log,
        mealType: updates.mealType,
        qty: nextEat,
        components: finalComps,
        nutrition: nextNutr,
        cost: nextCost,
        batchAllocations: finalComps.flatMap((c) => c.batchAllocations),
      });
      return { previousLog: log, deleted: false };
    }

    const ratio = nextEat / Math.max(prep.totalServings, 0.5);
    const { components, allocations } = await buildPrepServingComponents(prep, ratio);

    await db.dietLogs.put({
      ...log,
      mealType: updates.mealType,
      qty: nextEat,
      nutrition: scaleNutrition(prep.totalNutrition, ratio),
      cost: round2(prep.totalCost * ratio),
      batchAllocations: allocations,
      components,
    });
    return { previousLog: log, deleted: false };
  });
}

/** Duplicate all logs of a given meal from sourceDate to targetDate (auto-deducts current FIFO stock) */
export async function duplicateMealLogsToDate(
  sourceDate: string,
  mealType: MealType,
  targetDate: string
): Promise<DietLog[]> {
  const sourceLogs = (await db.dietLogs.where('date').equals(sourceDate).toArray()).filter(
    (l) => l.mealType === mealType
  );
  if (sourceLogs.length === 0) return [];

  const created: DietLog[] = [];
  for (const src of sourceLogs) {
    if (src.sourceType === 'item' && src.foodItemId) {
      const resolved = await resolveFoodOrRef(src.foodItemId);
      if (resolved) {
        created.push(
          await logSingleFood({
            date: targetDate,
            mealType,
            foodItemId: src.foodItemId,
            qty: src.qty,
            cost: resolved.isRef ? src.cost : undefined,
          })
        );
      }
    } else if ((src.sourceType === 'recipe' || src.sourceType === 'quick_cook') && src.components?.length) {
      created.push(
        await logCompositeMeal({
          date: targetDate,
          mealType,
          title: src.titleSnapshot,
          sourceType: src.sourceType,
          recipeId: src.recipeId,
          totalServings: 1,
          eatenServings: 1,
          ingredients: src.components.map((c) => ({ foodItemId: c.foodItemId, qty: c.qty })),
        })
      );
    } else if (src.sourceType === 'dining_out') {
      created.push(
        await logDiningOut({
          date: targetDate,
          mealType,
          title: src.titleSnapshot,
          kcal: src.nutrition.kcal,
          protein: src.nutrition.protein,
          fat: src.nutrition.fat,
          carbs: src.nutrition.carbs,
          cost: src.cost,
          micros: { ...src.nutrition.micros },
        })
      );
    }
  }
  return created;
}

/** Update or create today's daily metric (weight, watch calories, water) */
export async function upsertDailyMetric(
  date: string,
  patch: Partial<Omit<DailyMetric, 'date'>>
): Promise<DailyMetric> {
  const existing = await db.dailyMetrics.get(date);
  const merged: DailyMetric = {
    date,
    waterMl: existing?.waterMl ?? 0,
    waterLogs: existing?.waterLogs ?? [],
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  await db.dailyMetrics.put(merged);
  return merged;
}

/** Clear specific fields (weight or watch energy) from a day's metric; returns previous snapshot for Undo */
export async function clearDailyMetricFields(
  date: string,
  fields: Array<'weightKg' | 'watchRestingKcal' | 'watchActiveKcal' | 'manualExerciseKcal'>
): Promise<DailyMetric | null> {
  const existing = await db.dailyMetrics.get(date);
  if (!existing) return null;
  const snapshot: DailyMetric = { ...existing, waterLogs: [...existing.waterLogs] };
  const next: DailyMetric = { ...existing, updatedAt: new Date().toISOString() };
  for (const f of fields) {
    delete next[f];
  }
  await db.dailyMetrics.put(next);
  return snapshot;
}

/** Restore a dailyMetric snapshot (Undo) */
export async function restoreDailyMetric(snapshot: DailyMetric): Promise<void> {
  await db.dailyMetrics.put(snapshot);
}

/** Quick add water intake */
export async function addWaterIntake(date: string, deltaMl: number): Promise<void> {
  const existing = await db.dailyMetrics.get(date);
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const currentMl = existing?.waterMl ?? 0;
  const nextMl = Math.max(0, Math.round(currentMl + deltaMl));
  const nextLogs = [...(existing?.waterLogs ?? []), { time: timeStr, ml: Math.round(deltaMl) }].slice(-40);

  await upsertDailyMetric(date, { waterMl: nextMl, waterLogs: nextLogs });
}

/** Accurately undo the last recorded water entry (returns removed ml) */
export async function undoLastWaterIntake(date: string): Promise<number> {
  const existing = await db.dailyMetrics.get(date);
  if (!existing || existing.waterMl <= 0) return 0;

  const logs = [...(existing.waterLogs ?? [])];
  if (logs.length > 0) {
    const last = logs.pop()!;
    const removed = last.ml;
    const nextMl = Math.max(0, Math.round(existing.waterMl - removed));
    await upsertDailyMetric(date, { waterMl: nextMl, waterLogs: logs });
    return removed;
  }

  const fallbackRemoved = existing.waterMl;
  await upsertDailyMetric(date, { waterMl: 0, waterLogs: [] });
  return fallbackRemoved;
}

/** Delete a specific water log entry by index (returns previous metric snapshot for Undo) */
export async function deleteWaterLogEntry(date: string, index: number): Promise<DailyMetric | null> {
  const existing = await db.dailyMetrics.get(date);
  if (!existing || index < 0 || index >= existing.waterLogs.length) return null;
  const snapshot: DailyMetric = { ...existing, waterLogs: [...existing.waterLogs] };
  const removed = existing.waterLogs[index];
  const nextLogs = existing.waterLogs.filter((_, i) => i !== index);
  const nextMl = Math.max(0, Math.round(existing.waterMl - removed.ml));
  await upsertDailyMetric(date, { waterMl: nextMl, waterLogs: nextLogs });
  return snapshot;
}

/** Edit a specific water log entry amount by index */
export async function updateWaterLogEntry(date: string, index: number, newMl: number): Promise<void> {
  const existing = await db.dailyMetrics.get(date);
  if (!existing || index < 0 || index >= existing.waterLogs.length) return;
  const safeMl = Math.max(1, Math.round(newMl));
  const delta = safeMl - existing.waterLogs[index].ml;
  const nextLogs = existing.waterLogs.map((w, i) => (i === index ? { ...w, ml: safeMl } : w));
  const nextMl = Math.max(0, Math.round(existing.waterMl + delta));
  await upsertDailyMetric(date, { waterMl: nextMl, waterLogs: nextLogs });
}

/** Directly set or clear today's total water intake (returns previous snapshot for Undo) */
export async function setWaterTotal(date: string, totalMl: number): Promise<DailyMetric | null> {
  const existing = await db.dailyMetrics.get(date);
  const snapshot = existing ? { ...existing, waterLogs: [...existing.waterLogs] } : null;
  const safeMl = Math.max(0, Math.round(totalMl));
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  await upsertDailyMetric(date, {
    waterMl: safeMl,
    waterLogs: safeMl > 0 ? [{ time: timeStr, ml: safeMl }] : [],
  });
  return snapshot;
}

/** Add a shopping item or merge quantity/price into an existing unchecked item with same foodItemId/name */
export async function addOrMergeShoppingItem(params: {
  foodItemId?: string;
  name: string;
  categoryId: string;
  plannedQty: number;
  unit: FoodUnit;
  estimatedTotalPrice: number;
  note?: string;
}): Promise<{ item: ShoppingItem; merged: boolean }> {
  const cleanName = params.name.trim();
  const existingList = await db.shoppingItems.toArray();
  const dup = existingList.find(
    (s) =>
      !s.checked &&
      ((params.foodItemId && s.foodItemId === params.foodItemId) ||
        (!params.foodItemId && s.name.trim().toLowerCase() === cleanName.toLowerCase() && s.unit === params.unit))
  );

  if (dup) {
    const updated: ShoppingItem = {
      ...dup,
      plannedQty: round2(dup.plannedQty + Math.max(0.1, params.plannedQty)),
      estimatedTotalPrice: round2((dup.estimatedTotalPrice || 0) + Math.max(0, params.estimatedTotalPrice)),
    };
    await db.shoppingItems.put(updated);
    return { item: updated, merged: true };
  }

  const item: ShoppingItem = {
    id: createId('shop'),
    foodItemId: params.foodItemId,
    name: cleanName,
    categoryId: params.categoryId,
    plannedQty: Math.max(0.1, round2(params.plannedQty)),
    unit: params.unit,
    estimatedTotalPrice: round2(Math.max(0, params.estimatedTotalPrice)),
    checked: false,
    note: params.note,
    createdAt: new Date().toISOString(),
  };
  await db.shoppingItems.put(item);
  return { item, merged: false };
}

/** Update any shopping item fields */
export async function updateShoppingItem(
  id: string,
  patch: Partial<Pick<ShoppingItem, 'name' | 'plannedQty' | 'unit' | 'estimatedTotalPrice' | 'checked' | 'note'>>
): Promise<void> {
  const existing = await db.shoppingItems.get(id);
  if (!existing) return;
  await db.shoppingItems.put({
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
    plannedQty: patch.plannedQty !== undefined ? Math.max(0.1, round2(patch.plannedQty)) : existing.plannedQty,
    estimatedTotalPrice:
      patch.estimatedTotalPrice !== undefined
        ? round2(Math.max(0, patch.estimatedTotalPrice))
        : existing.estimatedTotalPrice,
  });
}

/** Delete a shopping item and return snapshot for Undo */
export async function deleteShoppingItem(id: string): Promise<ShoppingItem | null> {
  const existing = await db.shoppingItems.get(id);
  if (!existing) return null;
  await db.shoppingItems.delete(id);
  return existing;
}

export async function restoreShoppingItem(item: ShoppingItem): Promise<void> {
  await db.shoppingItems.put(item);
}

/** Delete a recipe and return snapshot for Undo */
export async function deleteRecipe(id: string): Promise<Recipe | null> {
  const existing = await db.recipes.get(id);
  if (!existing) return null;
  await db.recipes.delete(id);
  return existing;
}

export async function restoreRecipe(recipe: Recipe): Promise<void> {
  await db.recipes.put(recipe);
}

/** Checkout checked shopping items into inventory batches in one tap */
export async function checkoutShoppingItems(
  items: Array<ShoppingItem & { actualQty: number; actualPrice: number; expiryDate?: string }>
): Promise<number> {
  const validItems = items.filter((si) => Number.isFinite(si.actualQty) && si.actualQty > 0);
  if (validItems.length === 0) return 0;

  const today = todayISO();
  await db.transaction('rw', [db.foodItems, db.stockBatches, db.shoppingItems], async () => {
    for (const si of validItems) {
      let foodItemId = si.foodItemId;
      if (!foodItemId) {
        // Auto-create placeholder FoodItem marked as nutritionPending
        const refMatch = CHINA_FOOD_DB.find((r) => r.name === si.name || r.aliases?.includes(si.name));
        foodItemId = createId('food');
        const newItem: FoodItem = {
          id: foodItemId,
          categoryId: si.categoryId,
          itemRole: si.categoryId === 'condiments' ? 'condiment' : 'food',
          name: si.name,
          pinyin: refMatch?.pinyin,
          aliases: refMatch?.aliases ?? [],
          unit: si.unit,
          basisMode: refMatch?.basisMode ?? 'per100',
          servingWeightG: refMatch?.servingWeightG,
          customMeasures: refMatch?.customMeasures ?? [],
          nutrition: refMatch
            ? {
                kcal: refMatch.kcal,
                protein: refMatch.protein,
                fat: refMatch.fat,
                carbs: refMatch.carbs,
                micros: { ...refMatch.micros },
              }
            : { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} },
          nutritionPending: !refMatch,
          lowStockThreshold: si.unit === '个' ? 4 : si.unit === 'ml' ? 300 : 200,
          isArchived: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        await db.foodItems.put(newItem);
      }

      await addStockBatch({
        foodItemId,
        purchaseDate: today,
        initialQty: si.actualQty,
        totalPrice: Math.max(0, si.actualPrice),
        expiryDate: si.expiryDate || undefined,
      });

      await db.shoppingItems.delete(si.id);
    }
  });
  return validItems.length;
}

/** Update user settings (safely falls back to DEFAULT_USER_SETTINGS if missing) */
export async function updateUserSettings(patch: Partial<UserSettings>): Promise<void> {
  const current = (await db.userSettings.get('default')) ?? { ...DEFAULT_USER_SETTINGS };
  await db.userSettings.put({
    ...current,
    ...patch,
    id: 'default',
    updatedAt: new Date().toISOString(),
  });
}

/** Optional 1-click starter dataset so user can immediately experience every chart & FIFO workflow */
export async function seedSampleDemoData(): Promise<void> {
  const today = todayISO();
  const findRef = (id: string) => CHINA_FOOD_DB.find((x) => x.refId === id)!;

  const makeFood = (
    id: string,
    refId: string,
    customName?: string,
    lowStockThreshold = 200
  ): FoodItem => {
    const r = findRef(refId);
    return {
      id,
      categoryId: r.categoryId,
      itemRole: r.itemRole,
      name: customName ?? r.name,
      pinyin: r.pinyin,
      aliases: r.aliases ?? [],
      unit: r.unit,
      basisMode: r.basisMode,
      servingWeightG: r.servingWeightG,
      customMeasures: r.customMeasures ?? [],
      nutrition: {
        kcal: r.kcal,
        protein: r.protein,
        fat: r.fat,
        carbs: r.carbs,
        micros: { ...r.micros },
      },
      nutritionPending: false,
      lowStockThreshold,
      isArchived: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
  };

  const foods: FoodItem[] = [
    makeFood('demo_milk', 'cn_milk_whole', '三元特品纯牛奶', 300),
    makeFood('demo_egg', 'cn_egg', '鲜鸡蛋', 6),
    makeFood('demo_chicken', 'cn_chicken_breast', '冷鲜鸡胸肉', 300),
    makeFood('demo_salmon', 'cn_salmon', '挪威三文鱼排', 150),
    makeFood('demo_tomato', 'cn_tomato', '普罗旺斯西红柿', 200),
    makeFood('demo_broccoli', 'cn_broccoli', '新鲜西兰花', 200),
    makeFood('demo_spinach', 'cn_spinach', '有机菠菜', 150),
    makeFood('demo_rice', 'cn_rice_raw', '五常东北大米（生重）', 500),
    makeFood('demo_oats', 'cn_oats', '纯燕麦片', 200),
    makeFood('demo_oil', 'cn_olive_oil', '特级初榨橄榄油', 100),
    makeFood('demo_soy', 'cn_soy_sauce', '千禾零添加生抽', 100),
    makeFood('demo_salt', 'cn_salt', '低钠食用盐', 50),
  ];

  await db.foodItems.bulkPut(foods);

  // Two batches of milk with different prices to showcase FIFO price fluctuation!
  const b1Date = offsetDateISO(today, -10);
  const b2Date = offsetDateISO(today, -3);
  await db.stockBatches.bulkPut([
    {
      id: 'demo_b_milk1',
      foodItemId: 'demo_milk',
      purchaseDate: b1Date,
      initialQty: 1000,
      remainingQty: 150,
      totalPrice: 18,
      unitPrice: 0.018,
      status: 'active',
      createdAt: `${b1Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_milk2',
      foodItemId: 'demo_milk',
      purchaseDate: b2Date,
      initialQty: 1000,
      remainingQty: 1000,
      totalPrice: 14.5,
      unitPrice: 0.0145,
      status: 'active',
      createdAt: `${b2Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_egg',
      foodItemId: 'demo_egg',
      purchaseDate: b2Date,
      initialQty: 30,
      remainingQty: 4, // Low stock trigger!
      totalPrice: 25.5,
      unitPrice: 0.85,
      status: 'active',
      createdAt: `${b2Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_chicken',
      foodItemId: 'demo_chicken',
      purchaseDate: b2Date,
      initialQty: 1000,
      remainingQty: 750,
      totalPrice: 24,
      unitPrice: 0.024,
      status: 'active',
      createdAt: `${b2Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_tomato',
      foodItemId: 'demo_tomato',
      purchaseDate: b2Date,
      initialQty: 800,
      remainingQty: 600,
      totalPrice: 11.2,
      unitPrice: 0.014,
      status: 'active',
      createdAt: `${b2Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_broccoli',
      foodItemId: 'demo_broccoli',
      purchaseDate: b2Date,
      initialQty: 500,
      remainingQty: 300,
      totalPrice: 7.5,
      unitPrice: 0.015,
      status: 'active',
      createdAt: `${b2Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_spinach',
      foodItemId: 'demo_spinach',
      purchaseDate: b2Date,
      initialQty: 400,
      remainingQty: 300,
      totalPrice: 5.6,
      unitPrice: 0.014,
      status: 'active',
      createdAt: `${b2Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_rice',
      foodItemId: 'demo_rice',
      purchaseDate: b1Date,
      initialQty: 2500,
      remainingQty: 2100,
      totalPrice: 22.5,
      unitPrice: 0.009,
      status: 'active',
      createdAt: `${b1Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_oats',
      foodItemId: 'demo_oats',
      purchaseDate: b1Date,
      initialQty: 1000,
      remainingQty: 750,
      totalPrice: 19.9,
      unitPrice: 0.0199,
      status: 'active',
      createdAt: `${b1Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_oil',
      foodItemId: 'demo_oil',
      purchaseDate: b1Date,
      initialQty: 500,
      remainingQty: 420,
      totalPrice: 49,
      unitPrice: 0.098,
      status: 'active',
      createdAt: `${b1Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_soy',
      foodItemId: 'demo_soy',
      purchaseDate: b1Date,
      initialQty: 500,
      remainingQty: 430,
      totalPrice: 12.8,
      unitPrice: 0.0256,
      status: 'active',
      createdAt: `${b1Date}T08:00:00Z`,
    },
    {
      id: 'demo_b_salt',
      foodItemId: 'demo_salt',
      purchaseDate: b1Date,
      initialQty: 350,
      remainingQty: 310,
      totalPrice: 3.5,
      unitPrice: 0.01,
      status: 'active',
      createdAt: `${b1Date}T08:00:00Z`,
    },
  ]);

  // Sample recipes
  await db.recipes.bulkPut([
    {
      id: 'demo_rcp_tomato_egg',
      name: '家常番茄炒蛋',
      defaultServings: 1,
      items: [
        { foodItemId: 'demo_egg', defaultQty: 2 },
        { foodItemId: 'demo_tomato', defaultQty: 200 },
        { foodItemId: 'demo_oil', defaultQty: 10 },
        { foodItemId: 'demo_salt', defaultQty: 2 },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    {
      id: 'demo_rcp_chicken_broc',
      name: '香煎鸡胸配西兰花',
      defaultServings: 2,
      items: [
        { foodItemId: 'demo_chicken', defaultQty: 300 },
        { foodItemId: 'demo_broccoli', defaultQty: 300 },
        { foodItemId: 'demo_oil', defaultQty: 10 },
        { foodItemId: 'demo_soy', defaultQty: 10 },
      ],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
  ]);

  // 7 days of daily weight & Apple Watch expenditure metrics
  const weights = [69.2, 69.0, 68.8, 68.9, 68.6, 68.5, 68.4];
  const actives = [420, 560, 310, 490, 610, 380, 480];
  for (let i = 0; i < 7; i++) {
    const dt = offsetDateISO(today, -(6 - i));
    await upsertDailyMetric(dt, {
      weightKg: weights[i],
      watchRestingKcal: 1640,
      watchActiveKcal: actives[i],
      waterMl: i === 6 ? 1250 : 2100,
    });
  }

  // Log today's breakfast & lunch
  await logSingleFood({ date: today, mealType: 'breakfast', foodItemId: 'demo_milk', qty: 250 });
  await logSingleFood({ date: today, mealType: 'breakfast', foodItemId: 'demo_oats', qty: 50 });
  await logCompositeMeal({
    date: today,
    mealType: 'lunch',
    title: '香煎鸡胸配西兰花',
    sourceType: 'recipe',
    recipeId: 'demo_rcp_chicken_broc',
    totalServings: 2,
    eatenServings: 1,
    ingredients: [
      { foodItemId: 'demo_chicken', qty: 300 },
      { foodItemId: 'demo_broccoli', qty: 260 },
      { foodItemId: 'demo_oil', qty: 9 },
      { foodItemId: 'demo_soy', qty: 10 },
    ],
  });
  await logSingleFood({ date: today, mealType: 'lunch', foodItemId: 'demo_rice', qty: 100 });

  // Historical past 6 days light logs for trends charts
  for (let i = 1; i <= 6; i++) {
    const dt = offsetDateISO(today, -i);
    await logDiningOut({
      date: dt,
      mealType: 'lunch',
      title: i % 3 === 0 ? '朋友聚餐/外食' : '日常家常餐饮汇总',
      kcal: i % 3 === 0 ? 2260 : 1680 + (i % 2) * 90,
      protein: 118,
      fat: 52,
      carbs: 175,
      cost: i % 3 === 0 ? 58 : 26.5,
      micros: { fiber: 24, sodium: 1650, potassium: 2100, calcium: 620, magnesium: 240, vitC: 75 },
    });
  }

  // Shopping item sample
  await db.shoppingItems.put({
    id: 'demo_shop_egg',
    foodItemId: 'demo_egg',
    name: '鲜鸡蛋',
    categoryId: 'meat_egg_seafood',
    plannedQty: 30,
    unit: '个',
    estimatedTotalPrice: 25.5,
    checked: false,
    createdAt: new Date().toISOString(),
  });
}
