import { describe, expect, it } from 'vitest';
import { CHINA_FOOD_DB } from '../config/chinaFoodDb';
import { getRefFoodById, isRefFoodId, makeRefFoodId } from '../db/actions';
import {
  DEFAULT_USER_SETTINGS,
  summarizeBackupPayload,
  validateBackupPayload,
} from '../db/database';
import type { DailyMetric, DietLog, FoodItem, MealPrep, StockBatch } from '../db/schema';
import {
  buildNutrientSuggestions,
  calculateDailyTargets,
  computeAdaptiveTDEE,
  evaluateMicronutrients,
  parseWatchClipboardText,
} from './adaptiveGoal';
import {
  allocateFifoDeduction,
  recalculateLogsForBatchPriceChange,
  recalculateMealPrepsForBatchPriceChange,
  refundFifoAllocations,
} from './fifo';
import { computeItemNutrition, sumNutrition } from './nutrition';
import { parseChineseNutritionText } from './nutritionParser';

describe('FIFO 批次核算与可逆重算引擎', () => {
  const batches: StockBatch[] = [
    {
      id: 'b1',
      foodItemId: 'milk_1',
      purchaseDate: '2026-11-01',
      initialQty: 1000,
      remainingQty: 200,
      totalPrice: 18,
      unitPrice: 0.018,
      status: 'active',
      createdAt: '2026-11-01T08:00:00Z',
    },
    {
      id: 'b2',
      foodItemId: 'milk_1',
      purchaseDate: '2026-11-08',
      initialQty: 1000,
      remainingQty: 1000,
      totalPrice: 14,
      unitPrice: 0.014,
      status: 'active',
      createdAt: '2026-11-08T08:00:00Z',
    },
  ];

  it('跨批次 FIFO 精确拆算价格波动成本', () => {
    const res = allocateFifoDeduction(batches, 'milk_1', 300);
    expect(res.allocations).toHaveLength(2);
    expect(res.allocations[0].qty).toBe(200);
    expect(res.allocations[0].cost).toBe(3.6);
    expect(res.allocations[1].qty).toBe(100);
    expect(res.allocations[1].cost).toBe(1.4);
    expect(res.totalCost).toBe(5.0);
    expect(res.updatedBatches[0].status).toBe('depleted');
    expect(res.updatedBatches[1].remainingQty).toBe(900);
  });

  it('删除/修改记录时精确退还批次库存并支持改价全链重算（保留超库存回退成本并联动备餐）', () => {
    const res = allocateFifoDeduction(batches, 'milk_1', 300);
    const refunded = refundFifoAllocations(res.updatedBatches, res.allocations);
    expect(refunded.find((b) => b.id === 'b1')?.remainingQty).toBe(200);
    expect(refunded.find((b) => b.id === 'b1')?.status).toBe('active');
    expect(refunded.find((b) => b.id === 'b2')?.remainingQty).toBe(1000);

    // Simulate a log that had ¥1.00 extra unmatched fallback cost
    const log: DietLog = {
      id: 'log1',
      date: '2026-11-28',
      mealType: 'breakfast',
      sourceType: 'item',
      foodItemId: 'milk_1',
      titleSnapshot: '三元纯牛奶',
      qty: 300,
      unit: 'ml',
      nutrition: { kcal: 195, protein: 9.6, fat: 10.8, carbs: 14.4, micros: {} },
      cost: res.totalCost + 1.0,
      batchAllocations: res.allocations,
      createdAt: '2026-11-28T08:00:00Z',
    };

    // Batch b2 price edited from ¥14 -> ¥16 (unitPrice 0.016)
    const updatedLogs = recalculateLogsForBatchPriceChange([log], 'b2', 0.016);
    expect(updatedLogs).toHaveLength(1);
    expect(updatedLogs[0].cost).toBe(6.2); // 3.6 + 1.6 + preserved 1.0 fallback

    // MealPrep price cascade
    const prep: MealPrep = {
      id: 'prep1',
      name: '燕麦奶昔',
      createdDate: '2026-11-28',
      totalServings: 2,
      remainingServings: 1,
      totalNutrition: { kcal: 400, protein: 20, fat: 10, carbs: 50, micros: {} },
      totalCost: 5.0,
      sourceItems: [{ foodItemId: 'milk_1', name: '三元纯牛奶', qty: 300, unit: 'ml' }],
      batchAllocations: res.allocations,
      status: 'active',
    };
    const updatedPreps = recalculateMealPrepsForBatchPriceChange([prep], 'b2', 0.016);
    expect(updatedPreps).toHaveLength(1);
    expect(updatedPreps[0].totalCost).toBe(5.2);
  });
});

describe('中文国标 GB 28050 营养成分表智能解析', () => {
  it('解析每100毫升牛奶并自动将 kJ 换算为 kcal', () => {
    const ocrText = `
      营养成分表
      项目 每100毫升 NRV%
      能量 274千焦 3%
      蛋白质 3.2克 5%
      脂肪 3.6克 6%
      碳水化合物 4.8克 2%
      钠 60毫克 3%
      钙 110毫克 14%
    `;
    const parsed = parseChineseNutritionText(ocrText);
    expect(parsed.unit).toBe('ml');
    expect(parsed.kcal).toBeCloseTo(65.5, 1);
    expect(parsed.protein).toBe(3.2);
    expect(parsed.fat).toBe(3.6);
    expect(parsed.carbs).toBe(4.8);
    expect(parsed.micros.sodium).toBe(60);
    expect(parsed.micros.calcium).toBe(110);
  });

  it('解析每份(50克)包装并自动折算成每100克，支持 Omega-3 且不受空格饱和脂肪干扰', () => {
    const ocrText =
      '每份(50克) 能量 836kJ 蛋白质 6.0g 饱和 脂肪 1.2g 脂肪 4.0g 总碳水化合物 25.0g 膳食纤维 3.5g Omega-3 450mg';
    const parsed = parseChineseNutritionText(ocrText);
    expect(parsed.basisAmount).toBe(50);
    expect(parsed.kcal).toBeCloseTo(399.6, 0);
    expect(parsed.protein).toBe(12);
    expect(parsed.fat).toBe(8);
    expect(parsed.micros.satFat).toBe(2.4);
    expect(parsed.micros.fiber).toBe(7);
    expect(parsed.micros.omega3).toBeCloseTo(0.9, 2);
  });
});

describe('科学自适应缺口、手表仅能量解耦与优先查库补给引擎', () => {
  it('按手表消耗动态计算目标摄入并优先推荐可食用库存（过滤调味品）', () => {
    const targets = calculateDailyTargets(
      DEFAULT_USER_SETTINGS,
      {
        date: '2026-11-28',
        weightKg: 70,
        watchRestingKcal: 1650,
        watchActiveKcal: 550,
        waterMl: 1000,
        waterLogs: [],
        updatedAt: '2026-11-28T10:00:00Z',
      },
      [],
      [],
      '2026-11-28'
    );

    expect(targets.expenditureSource).toBe('watch');
    expect(targets.expenditureKcal).toBe(2200);
    expect(targets.targetDeficitKcal).toBeGreaterThan(350);
    expect(targets.targetProteinG).toBe(Math.round(70 * 1.8));

    const spinach: FoodItem = {
      id: 'f_spinach',
      categoryId: 'veg_fruit',
      itemRole: 'food',
      name: '菠菜',
      aliases: [],
      unit: 'g',
      basisMode: 'per100',
      customMeasures: [],
      nutrition: { kcal: 24, protein: 2.9, fat: 0.4, carbs: 3.6, micros: { magnesium: 79, potassium: 558 } },
      nutritionPending: false,
      lowStockThreshold: 100,
      isArchived: false,
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-20T00:00:00Z',
    };
    const soySauce: FoodItem = {
      id: 'f_soy',
      categoryId: 'condiments',
      itemRole: 'condiment',
      name: '生抽',
      aliases: [],
      unit: 'ml',
      basisMode: 'per100',
      customMeasures: [],
      nutrition: { kcal: 50, protein: 8, fat: 0, carbs: 4, micros: { magnesium: 200, potassium: 900 } },
      nutritionPending: false,
      lowStockThreshold: 100,
      isArchived: false,
      createdAt: '2026-11-20T00:00:00Z',
      updatedAt: '2026-11-20T00:00:00Z',
    };
    const stockBatches: StockBatch[] = [
      {
        id: 'b_sp',
        foodItemId: 'f_spinach',
        purchaseDate: '2026-11-27',
        initialQty: 400,
        remainingQty: 300,
        totalPrice: 5,
        unitPrice: 0.0125,
        status: 'active',
        createdAt: '2026-11-27T00:00:00Z',
      },
      {
        id: 'b_soy',
        foodItemId: 'f_soy',
        purchaseDate: '2026-11-27',
        initialQty: 500,
        remainingQty: 400,
        totalPrice: 12,
        unitPrice: 0.024,
        status: 'active',
        createdAt: '2026-11-27T00:00:00Z',
      },
    ];

    const statuses = evaluateMicronutrients(DEFAULT_USER_SETTINGS, [], '2026-11-28');
    const suggestions = buildNutrientSuggestions(statuses, [spinach, soySauce], stockBatches, 10);
    const mgSug = suggestions.find((s) => s.nutrient.def.key === 'magnesium');
    expect(mgSug?.inStockFoods[0]?.name).toBe('菠菜');
    expect(mgSug?.inStockFoods.some((f) => f.name === '生抽')).toBe(false);
  });

  it('手表剪贴板仅同步静息与活动能量，严格忽略体重字段', () => {
    const parsedJson = parseWatchClipboardText('{"resting":1640,"active":520,"weight":68.4}');
    expect(parsedJson?.restingKcal).toBe(1640);
    expect(parsedJson?.activeKcal).toBe(520);
    expect('weightKg' in (parsedJson ?? {})).toBe(false);

    const parsedText = parseWatchClipboardText('静息 1610\n活动 430\n体重 69.0');
    expect(parsedText?.restingKcal).toBe(1610);
    expect(parsedText?.activeKcal).toBe(430);

    // Weight-only text should NOT trigger watch energy sync
    expect(parseWatchClipboardText('体重 68.5')).toBeNull();
  });

  it('自适应 TDEE 按真实称重日期跨度计算，而非称重次数', () => {
    // 6 weigh-ins spread across 13 days: first 3 centered on day 2 (70.0kg), last 3 centered on day 12 (69.3kg) -> delta -0.7kg over 10 days -> +539 kcal deficit
    const dates = [
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
    ];
    const weights = [70.0, 70.0, 70.0, 69.3, 69.3, 69.3];
    const metrics: DailyMetric[] = dates.map((d, i) => ({
      date: d,
      weightKg: weights[i],
      waterMl: 0,
      waterLogs: [],
      updatedAt: `${d}T08:00:00Z`,
    }));
    const logs: DietLog[] = Array.from({ length: 10 }).map((_, idx) => ({
      id: `l_${idx}`,
      date: `2026-11-${String(18 + idx).padStart(2, '0')}`,
      mealType: 'lunch',
      sourceType: 'dining_out',
      titleSnapshot: '餐食',
      qty: 1,
      unit: '份',
      nutrition: { kcal: 1700, protein: 120, fat: 50, carbs: 180, micros: {} },
      cost: 30,
      batchAllocations: [],
      createdAt: '2026-11-28T00:00:00Z',
    }));

    const { adaptiveTdee } = computeAdaptiveTDEE(metrics, logs, '2026-11-28');
    // 1700 - (-0.7 * 7700 / 10) = 1700 + 539 = 2239 kcal
    expect(adaptiveTdee).toBe(2239);
  });
});

describe('本地 JSON 备份防御性校验', () => {
  it('拒绝非法格式、高版本备份与损坏数组字段，正常备份返回摘要', () => {
    expect(() => validateBackupPayload({ app: 'other' })).toThrow();
    expect(() =>
      validateBackupPayload({ app: 'nutri-pantry-pwa', schemaVersion: 99, data: {} })
    ).toThrow(/更新版本/);
    expect(() =>
      validateBackupPayload({
        app: 'nutri-pantry-pwa',
        schemaVersion: 1,
        data: { dietLogs: 'corrupted' },
      })
    ).toThrow(/格式异常/);

    const valid = validateBackupPayload({
      app: 'nutri-pantry-pwa',
      schemaVersion: 1,
      exportedAt: '2026-11-29T12:00:00Z',
      data: {
        categories: [],
        foodItems: [{ id: 'f1' }],
        stockBatches: [{ id: 'b1' }],
        recipes: [],
        mealPreps: [],
        dietLogs: [{ id: 'l1' }, { id: 'l2' }],
        stockAdjustments: [],
        shoppingItems: [],
        dailyMetrics: [{ date: '2026-11-29' }],
        userSettings: [],
      },
    });
    const summary = summarizeBackupPayload(valid);
    expect(summary.foodCount).toBe(1);
    expect(summary.dietLogCount).toBe(2);
    expect(summary.metricCount).toBe(1);
  });
});

describe('免食材库国标直记与餐食删项退减营养', () => {
  it('内置国标食材 ref ID 编解码准确，支持不进食材库直接算营养', () => {
    const sample = CHINA_FOOD_DB[0];
    const refId = makeRefFoodId(sample.refId);
    expect(isRefFoodId(refId)).toBe(true);
    expect(isRefFoodId('food_123')).toBe(false);
    const resolved = getRefFoodById(refId);
    expect(resolved?.name).toBe(sample.name);

    const qty = sample.basisMode === 'per100' ? 200 : 2;
    const nutr = computeItemNutrition(
      {
        basisMode: sample.basisMode,
        nutrition: {
          kcal: sample.kcal,
          protein: sample.protein,
          fat: sample.fat,
          carbs: sample.carbs,
          micros: sample.micros,
        },
      },
      qty
    );
    expect(nutr.kcal).toBeCloseTo(sample.kcal * 2, 1);
    expect(nutr.protein).toBeCloseTo(sample.protein * 2, 1);
  });

  it('从组合餐食中删除若干项后，热量、三大营养素与微量元素精确退减', () => {
    const chicken = CHINA_FOOD_DB.find((f) => f.name.includes('鸡胸')) ?? CHINA_FOOD_DB[0];
    const rice = CHINA_FOOD_DB.find((f) => f.name.includes('米饭')) ?? CHINA_FOOD_DB[1];
    const toNutr = (f: typeof chicken, qty: number) =>
      computeItemNutrition(
        {
          basisMode: f.basisMode,
          nutrition: {
            kcal: f.kcal,
            protein: f.protein,
            fat: f.fat,
            carbs: f.carbs,
            micros: f.micros,
          },
        },
        qty
      );

    const n1 = toNutr(chicken, 150);
    const n2 = toNutr(rice, 200);
    const fullMeal = sumNutrition([n1, n2]);
    const afterRemovingRice = sumNutrition([n1]);

    expect(fullMeal.kcal - afterRemovingRice.kcal).toBeCloseTo(n2.kcal, 1);
    expect(fullMeal.carbs - afterRemovingRice.carbs).toBeCloseTo(n2.carbs, 1);
    expect(afterRemovingRice.protein).toBeCloseTo(n1.protein, 1);
  });
});
