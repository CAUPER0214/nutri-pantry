import { CHINA_FOOD_DB } from '../config/chinaFoodDb';
import {
  allocateFifoDeduction,
  recalculateLogsForBatchPriceChange,
  refundFifoAllocations,
} from '../engine/fifo';
import { computeItemNutrition, round2, scaleNutrition, sumNutrition } from '../engine/nutrition';
import { createId, db, offsetDateISO, todayISO } from './database';
import type {
  BatchAllocation,
  DailyMetric,
  DietLog,
  DietLogComponent,
  FoodItem,
  MealPrep,
  MealType,
  NutritionProfile,
  Recipe,
  ShoppingItem,
  StockBatch,
  UserSettings,
} from './schema';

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

/** Edit an existing purchase batch (price or qty) and cascade recalculate affected diet log costs */
export async function updateStockBatchWithCascade(
  batchId: string,
  updates: { initialQty: number; remainingQty: number; totalPrice: number; purchaseDate: string; expiryDate?: string }
): Promise<void> {
  await db.transaction('rw', [db.stockBatches, db.dietLogs], async () => {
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

    // Cascade recalculate cost in all diet logs referencing this batch
    if (Math.abs(unitPrice - existing.unitPrice) > 1e-7) {
      const allLogs = await db.dietLogs.toArray();
      const changed = recalculateLogsForBatchPriceChange(allLogs, batchId, unitPrice);
      if (changed.length > 0) {
        await db.dietLogs.bulkPut(changed);
      }
    }
  });
}

/** Calibrate stock or mark empty bottle / spoilage write-off */
export async function adjustItemStock(params: {
  foodItemId: string;
  targetRemainingQty: number;
  reason: 'spoilage' | 'audit' | 'bone_peel' | 'bottle_empty';
  note?: string;
}): Promise<void> {
  await db.transaction('rw', [db.stockBatches, db.stockAdjustments], async () => {
    const activeBatches = (
      await db.stockBatches.where('foodItemId').equals(params.foodItemId).toArray()
    )
      .filter((b) => b.status === 'active' && b.remainingQty > 0)
      .sort((a, b) => a.purchaseDate.localeCompare(b.purchaseDate));

    const currentTotal = round2(activeBatches.reduce((s, b) => s + b.remainingQty, 0));
    const target = Math.max(0, round2(params.targetRemainingQty));
    const delta = round2(target - currentTotal);
    if (Math.abs(delta) < 1e-4) return;

    let lossCost = 0;

    if (delta < 0) {
      // Reduce oldest batches first
      let toRemove = Math.abs(delta);
      for (const b of activeBatches) {
        if (toRemove <= 1e-4) break;
        const cut = Math.min(b.remainingQty, toRemove);
        lossCost = round2(lossCost + cut * b.unitPrice);
        b.remainingQty = round2(b.remainingQty - cut);
        if (b.remainingQty <= 1e-4) {
          b.remainingQty = 0;
          b.status = params.reason === 'spoilage' ? 'discarded' : 'depleted';
        }
        await db.stockBatches.put(b);
        toRemove = round2(toRemove - cut);
      }
    } else if (activeBatches.length > 0) {
      // Increase newest active batch
      const newest = activeBatches[activeBatches.length - 1];
      newest.remainingQty = round2(newest.remainingQty + delta);
      newest.initialQty = Math.max(newest.initialQty, newest.remainingQty);
      await db.stockBatches.put(newest);
    }

    await db.stockAdjustments.put({
      id: createId('adj'),
      date: todayISO(),
      foodItemId: params.foodItemId,
      deltaQty: delta,
      reason: params.reason,
      lossCost,
      note: params.note,
      createdAt: new Date().toISOString(),
    });
  });
}

/** Update food item nutrition with optional cascading historical recalculation */
export async function updateFoodItemWithCascade(
  item: FoodItem,
  recalculateHistory: boolean
): Promise<void> {
  await db.transaction('rw', [db.foodItems, db.dietLogs], async () => {
    await db.foodItems.put({ ...item, updatedAt: new Date().toISOString() });

    if (!recalculateHistory) return;

    const allLogs = await db.dietLogs.toArray();
    const updatedLogs: DietLog[] = [];

    for (const log of allLogs) {
      if (log.foodItemId === item.id && log.sourceType === 'item') {
        const newNutr = computeItemNutrition(item, log.qty);
        updatedLogs.push({ ...log, titleSnapshot: item.name, nutrition: newNutr });
      } else if (log.components?.some((c) => c.foodItemId === item.id)) {
        const newComps = log.components.map((c) => {
          if (c.foodItemId !== item.id) return c;
          return { ...c, name: item.name, nutrition: computeItemNutrition(item, c.qty) };
        });
        updatedLogs.push({
          ...log,
          components: newComps,
          nutrition: sumNutrition(newComps.map((c) => c.nutrition)),
        });
      }
    }

    if (updatedLogs.length > 0) {
      await db.dietLogs.bulkPut(updatedLogs);
    }
  });
}

/** Log a single pantry food item with automatic FIFO deduction */
export async function logSingleFood(params: {
  date: string;
  mealType: MealType;
  foodItemId: string;
  qty: number;
}): Promise<DietLog> {
  return db.transaction('rw', [db.foodItems, db.stockBatches, db.dietLogs], async () => {
    const item = await db.foodItems.get(params.foodItemId);
    if (!item) throw new Error('未找到该食材');

    const batches = await db.stockBatches.where('foodItemId').equals(item.id).toArray();
    const fifo = allocateFifoDeduction(batches, item.id, params.qty);
    if (fifo.updatedBatches.length > 0) {
      await db.stockBatches.bulkPut(fifo.updatedBatches);
    }

    const nutrition = computeItemNutrition(item, params.qty);
    const log: DietLog = {
      id: createId('log'),
      date: params.date,
      mealType: params.mealType,
      sourceType: 'item',
      foodItemId: item.id,
      titleSnapshot: item.name,
      qty: round2(params.qty),
      unit: item.unit,
      nutrition,
      cost: fifo.totalCost,
      batchAllocations: fifo.allocations,
      createdAt: new Date().toISOString(),
    };

    await db.dietLogs.put(log);
    return log;
  });
}

/**
 * Log a recipe or quick-cook multi-ingredient dish!
 * Supports batch cooking: totalServings > eatenServings automatically stores the remaining portions in mealPreps!
 */
export async function logCompositeMeal(params: {
  date: string;
  mealType: MealType;
  title: string;
  sourceType: 'recipe' | 'quick_cook';
  recipeId?: string;
  totalServings: number;
  eatenServings: number;
  ingredients: Array<{ foodItemId: string; qty: number }>;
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
        const item = await db.foodItems.get(ing.foodItemId);
        if (!item) continue;

        // Read latest batch state (merging any edits within this same transaction)
        const dbBatches = await db.stockBatches.where('foodItemId').equals(item.id).toArray();
        const effectiveBatches = dbBatches.map((b) => allBatchesToSave.get(b.id) ?? b);

        const fifo = allocateFifoDeduction(effectiveBatches, item.id, ing.qty);
        for (const b of fifo.updatedBatches) {
          allBatchesToSave.set(b.id, b);
        }

        allComponentsPot.push({
          foodItemId: item.id,
          name: item.name,
          qty: round2(ing.qty),
          unit: item.unit,
          nutrition: computeItemNutrition(item, ing.qty),
          cost: fifo.totalCost,
          batchAllocations: fifo.allocations,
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

/** Eat 1 (or custom) serving from an active MealPrep in the fridge */
export async function consumeMealPrepServing(params: {
  prepId: string;
  date: string;
  mealType: MealType;
  servings?: number;
}): Promise<DietLog> {
  return db.transaction('rw', [db.mealPreps, db.dietLogs], async () => {
    const prep = await db.mealPreps.get(params.prepId);
    if (!prep || prep.remainingServings <= 0) throw new Error('备餐份数已吃完');

    const eat = Math.min(prep.remainingServings, params.servings ?? 1);
    const ratio = eat / prep.totalServings;

    const newRemaining = round2(prep.remainingServings - eat);
    await db.mealPreps.put({
      ...prep,
      remainingServings: newRemaining,
      status: newRemaining <= 0.01 ? 'finished' : 'active',
    });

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
      batchAllocations: [],
      createdAt: new Date().toISOString(),
    };
    await db.dietLogs.put(log);
    return log;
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

/** Delete any diet log and automatically refund FIFO stock (or mealPrep serving) */
export async function deleteDietLogWithRefund(logId: string): Promise<void> {
  await db.transaction('rw', [db.dietLogs, db.stockBatches, db.mealPreps], async () => {
    const log = await db.dietLogs.get(logId);
    if (!log) return;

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
  });
}

/** Edit quantity of a single-item diet log (refund old FIFO + deduct new FIFO) */
export async function editSingleDietLogQty(logId: string, newQty: number): Promise<void> {
  await db.transaction('rw', [db.dietLogs, db.foodItems, db.stockBatches], async () => {
    const log = await db.dietLogs.get(logId);
    if (!log || log.sourceType !== 'item' || !log.foodItemId) return;

    const item = await db.foodItems.get(log.foodItemId);
    if (!item) return;

    const allItemBatches = await db.stockBatches.where('foodItemId').equals(item.id).toArray();
    const refundedMap = new Map(allItemBatches.map((b) => [b.id, { ...b }]));

    // 1. Refund old allocations
    const refunded = refundFifoAllocations(allItemBatches, log.batchAllocations);
    for (const b of refunded) refundedMap.set(b.id, b);

    // 2. Deduct new quantity
    const fifo = allocateFifoDeduction(Array.from(refundedMap.values()), item.id, newQty);
    for (const b of fifo.updatedBatches) refundedMap.set(b.id, b);

    await db.stockBatches.bulkPut(Array.from(refundedMap.values()));

    await db.dietLogs.put({
      ...log,
      qty: round2(newQty),
      nutrition: computeItemNutrition(item, newQty),
      cost: fifo.totalCost,
      batchAllocations: fifo.allocations,
    });
  });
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

/** Quick add or undo water intake */
export async function addWaterIntake(date: string, deltaMl: number): Promise<void> {
  const existing = await db.dailyMetrics.get(date);
  const now = new Date();
  const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const currentMl = existing?.waterMl ?? 0;
  const nextMl = Math.max(0, Math.round(currentMl + deltaMl));
  const nextLogs = [...(existing?.waterLogs ?? []), { time: timeStr, ml: deltaMl }].slice(-30);

  await upsertDailyMetric(date, { waterMl: nextMl, waterLogs: nextLogs });
}

/** Checkout checked shopping items into inventory batches in one tap */
export async function checkoutShoppingItems(
  items: Array<ShoppingItem & { actualQty: number; actualPrice: number }>
): Promise<void> {
  const today = todayISO();
  await db.transaction('rw', [db.foodItems, db.stockBatches, db.shoppingItems], async () => {
    for (const si of items) {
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
        totalPrice: si.actualPrice,
      });

      await db.shoppingItems.delete(si.id);
    }
  });
}

/** Update user settings */
export async function updateUserSettings(patch: Partial<UserSettings>): Promise<void> {
  const current = await db.userSettings.get('default');
  if (!current) return;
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
