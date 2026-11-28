import { describe, expect, it } from 'vitest';
import { DEFAULT_USER_SETTINGS } from '../db/database';
import type { DietLog, FoodItem, StockBatch } from '../db/schema';
import {
  buildNutrientSuggestions,
  calculateDailyTargets,
  evaluateMicronutrients,
  parseWatchClipboardText,
} from './adaptiveGoal';
import {
  allocateFifoDeduction,
  recalculateLogsForBatchPriceChange,
  refundFifoAllocations,
} from './fifo';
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

  it('删除/修改记录时精确退还批次库存并支持改价全链重算', () => {
    const res = allocateFifoDeduction(batches, 'milk_1', 300);
    const refunded = refundFifoAllocations(res.updatedBatches, res.allocations);
    expect(refunded.find((b) => b.id === 'b1')?.remainingQty).toBe(200);
    expect(refunded.find((b) => b.id === 'b1')?.status).toBe('active');
    expect(refunded.find((b) => b.id === 'b2')?.remainingQty).toBe(1000);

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
      cost: res.totalCost,
      batchAllocations: res.allocations,
      createdAt: '2026-11-28T08:00:00Z',
    };

    // Batch b2 price edited from ¥14 -> ¥16 (unitPrice 0.016)
    const updatedLogs = recalculateLogsForBatchPriceChange([log], 'b2', 0.016);
    expect(updatedLogs).toHaveLength(1);
    expect(updatedLogs[0].cost).toBe(5.2); // 3.6 + 1.6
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

  it('解析每份(50克)包装并自动折算成每100克', () => {
    const ocrText = '每份(50克) 能量 836kJ 蛋白质 6.0g 脂肪 4.0g 碳水化合物 25.0g 膳食纤维 3.5g';
    const parsed = parseChineseNutritionText(ocrText);
    expect(parsed.basisAmount).toBe(50);
    expect(parsed.kcal).toBeCloseTo(399.6, 0);
    expect(parsed.protein).toBe(12);
    expect(parsed.micros.fiber).toBe(7);
  });
});

describe('科学自适应缺口与优先查库补给引擎', () => {
  it('按手表消耗动态计算目标摄入并优先推荐食材库现有库存', () => {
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
    const spinachBatch: StockBatch = {
      id: 'b_sp',
      foodItemId: 'f_spinach',
      purchaseDate: '2026-11-27',
      initialQty: 400,
      remainingQty: 300,
      totalPrice: 5,
      unitPrice: 0.0125,
      status: 'active',
      createdAt: '2026-11-27T00:00:00Z',
    };

    const statuses = evaluateMicronutrients(DEFAULT_USER_SETTINGS, [], '2026-11-28');
    const suggestions = buildNutrientSuggestions(statuses, [spinach], [spinachBatch], 5);
    const mgSug = suggestions.find((s) => s.nutrient.def.key === 'magnesium');
    if (mgSug) {
      expect(mgSug.inStockFoods[0]?.name).toBe('菠菜');
    }
  });

  it('解析 Apple Watch 快捷指令剪贴板 JSON', () => {
    const parsed = parseWatchClipboardText('{"resting":1640,"active":520,"weight":68.4}');
    expect(parsed?.restingKcal).toBe(1640);
    expect(parsed?.activeKcal).toBe(520);
    expect(parsed?.weightKg).toBe(68.4);
  });
});
