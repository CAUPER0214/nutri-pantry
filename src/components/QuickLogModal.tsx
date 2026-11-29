import React, { useMemo, useState } from 'react';
import { ArrowLeftRight, Plus, Scale, Trash2 } from 'lucide-react';
import { CHINA_FOOD_DB, type ReferenceFood } from '../config/chinaFoodDb';
import {
  deleteDietLogWithRefund,
  getDefaultMealTypeByTime,
  getRefFoodById,
  isRefFoodId,
  logCompositeMeal,
  logDiningOut,
  logSingleFood,
  makeRefFoodId,
  type CompositeIngredientInput,
} from '../db/actions';
import { createId, offsetDateISO } from '../db/database';
import type { DietLog, FoodItem, FoodUnit, MealType, NutritionProfile, Recipe, StockBatch } from '../db/schema';
import { getItemStockSummary } from '../engine/fifo';
import { computeItemNutrition, round1, sumNutrition } from '../engine/nutrition';
import { matchesFoodQuery } from '../engine/search';
import { BottomSheet } from './BottomSheet';
import { LiquidSegmentedControl } from './LiquidSegmentedControl';
import { useToast } from './ToastContext';

interface QuickLogModalProps {
  open: boolean;
  onClose: () => void;
  date: string;
  initialMealType?: MealType;
  initialMode?: 'item' | 'quick_cook' | 'recipe' | 'dining_out';
  initialRecipe?: Recipe | null;
  foodItems: FoodItem[];
  batches: StockBatch[];
  recipes: Recipe[];
  dietLogs?: DietLog[];
}

interface CompDraftRow {
  foodItemId: string;
  qty: number;
  custom?: {
    name: string;
    unit: FoodUnit;
    nutrition: NutritionProfile;
    cost?: number;
  };
}

const MEAL_OPTIONS: Array<{ id: MealType; label: string }> = [
  { id: 'breakfast', label: '早餐' },
  { id: 'lunch', label: '午餐' },
  { id: 'dinner', label: '晚餐' },
  { id: 'snack', label: '加餐' },
];

function toRefComputable(ref: ReferenceFood) {
  return {
    id: makeRefFoodId(ref.refId),
    name: ref.name,
    unit: ref.unit,
    basisMode: ref.basisMode,
    itemRole: ref.itemRole,
    customMeasures: ref.customMeasures ?? [],
    nutrition: {
      kcal: ref.kcal,
      protein: ref.protein,
      fat: ref.fat,
      carbs: ref.carbs,
      micros: { ...ref.micros },
    },
    isRef: true as const,
  };
}

export const QuickLogModal: React.FC<QuickLogModalProps> = ({
  open,
  onClose,
  date,
  initialMealType,
  initialMode = 'item',
  initialRecipe = null,
  foodItems,
  batches,
  recipes,
  dietLogs = [],
}) => {
  const { showToast } = useToast();
  const [mealType, setMealType] = useState<MealType>(
    initialMealType ?? getDefaultMealTypeByTime()
  );
  const [mode, setMode] = useState<'item' | 'quick_cook' | 'recipe' | 'dining_out'>(
    initialRecipe ? 'recipe' : initialMode
  );

  // Single item mode (supports pantry id OR 'ref:...' built-in DB id)
  const [search, setSearch] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [singleQty, setSingleQty] = useState('100');
  const [singleRefCost, setSingleRefCost] = useState('');

  // Bottle tare (差重) calculator state
  const [tareTarget, setTareTarget] = useState<
    { kind: 'single' } | { kind: 'comp'; index: number } | null
  >(null);
  const [tareBefore, setTareBefore] = useState('');
  const [tareAfter, setTareAfter] = useState('');

  // Composite / Recipe mode
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(initialRecipe);
  const [dishTitle, setDishTitle] = useState(initialRecipe?.name ?? '');
  const [totalServings, setTotalServings] = useState(initialRecipe?.defaultServings ?? 1);
  const [eatenServings, setEatenServings] = useState(1);
  const [saveAsRecipe, setSaveAsRecipe] = useState(false);
  const [compItems, setCompItems] = useState<CompDraftRow[]>(() =>
    initialRecipe ? initialRecipe.items.map((i) => ({ foodItemId: i.foodItemId, qty: i.defaultQty })) : []
  );
  const [swappingIdx, setSwappingIdx] = useState<number | null>(null);
  const [addingCompSearch, setAddingCompSearch] = useState('');

  // Inline ad-hoc custom ingredient inside quick_cook (no pantry needed!)
  const [showCustomAdd, setShowCustomAdd] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customKcal, setCustomKcal] = useState('');
  const [customProtein, setCustomProtein] = useState('');
  const [customCarbs, setCustomCarbs] = useState('');
  const [customFat, setCustomFat] = useState('');
  const [customCost, setCustomCost] = useState('');

  // Dining out mode
  const [outTitle, setOutTitle] = useState('');
  const [outKcal, setOutKcal] = useState('');
  const [outProtein, setOutProtein] = useState('');
  const [outFat, setOutFat] = useState('');
  const [outCarbs, setOutCarbs] = useState('');
  const [outCost, setOutCost] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const activeItems = useMemo(() => foodItems.filter((f) => !f.isArchived), [foodItems]);
  const itemMap = useMemo(() => new Map(foodItems.map((f) => [f.id, f])), [foodItems]);

  const resolveDisplayItem = (foodItemId: string) => {
    if (isRefFoodId(foodItemId)) {
      const ref = getRefFoodById(foodItemId);
      return ref ? toRefComputable(ref) : undefined;
    }
    const pantryItem = itemMap.get(foodItemId);
    return pantryItem ? { ...pantryItem, isRef: false as const } : undefined;
  };

  // Frequent single items from past 14 days (supports both pantry & ref items)
  const frequentFoods = useMemo(() => {
    const cutoff = offsetDateISO(date, -14);
    const freqMap = new Map<string, { count: number; lastQty: number; lastDate: string }>();
    for (const l of dietLogs) {
      if (l.sourceType !== 'item' || !l.foodItemId || l.date < cutoff) continue;
      const cur = freqMap.get(l.foodItemId);
      if (!cur) {
        freqMap.set(l.foodItemId, { count: 1, lastQty: l.qty, lastDate: l.date });
      } else {
        cur.count += 1;
        if (l.date >= cur.lastDate) {
          cur.lastDate = l.date;
          cur.lastQty = l.qty;
        }
      }
    }
    return Array.from(freqMap.entries())
      .map(([id, stat]) => {
        const resolved = resolveDisplayItem(id);
        return resolved ? { id, name: resolved.name, unit: resolved.unit, ...stat } : null;
      })
      .filter((x): x is { id: string; name: string; unit: FoodUnit; count: number; lastQty: number; lastDate: string } =>
        Boolean(x)
      )
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);
  }, [dietLogs, date, itemMap]);

  const filteredSinglePantry = useMemo(() => {
    const matched = activeItems.filter((f) => matchesFoodQuery(f, search));
    return matched.sort((a, b) => {
      const sa = getItemStockSummary(batches, a.id).remainingQty > 0 ? 1 : 0;
      const sb = getItemStockSummary(batches, b.id).remainingQty > 0 ? 1 : 0;
      return sb - sa;
    });
  }, [activeItems, batches, search]);

  const filteredSingleRefs = useMemo(() => {
    const pantryNames = new Set(activeItems.map((f) => f.name));
    return CHINA_FOOD_DB.filter(
      (ref) => !pantryNames.has(ref.name) && matchesFoodQuery(ref, search)
    ).slice(0, search.trim() ? 20 : 12);
  }, [activeItems, search]);

  const filteredCompPantry = useMemo(
    () => activeItems.filter((f) => matchesFoodQuery(f, addingCompSearch)).slice(0, 8),
    [activeItems, addingCompSearch]
  );

  const filteredCompRefs = useMemo(() => {
    const pantryNames = new Set(activeItems.map((f) => f.name));
    return CHINA_FOOD_DB.filter(
      (ref) => !pantryNames.has(ref.name) && matchesFoodQuery(ref, addingCompSearch)
    ).slice(0, addingCompSearch.trim() ? 14 : 10);
  }, [activeItems, addingCompSearch]);

  const selectedItem = selectedItemId ? resolveDisplayItem(selectedItemId) : undefined;

  const singlePreview = useMemo(() => {
    if (!selectedItem) return null;
    const q = parseFloat(singleQty) || 0;
    const nutr = computeItemNutrition(selectedItem, q);
    if (selectedItem.isRef) {
      return {
        nutr,
        estCost: round1(parseFloat(singleRefCost) || 0),
        stock: null,
      };
    }
    const stock = getItemStockSummary(batches, selectedItem.id);
    return { nutr, estCost: round1(q * stock.currentUnitPrice), stock };
  }, [selectedItem, singleQty, singleRefCost, batches]);

  const compPreview = useMemo(() => {
    const nutrs = compItems.map((c) => {
      if (c.custom) return c.custom.nutrition;
      const it = resolveDisplayItem(c.foodItemId);
      return it ? computeItemNutrition(it, c.qty) : { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
    });
    const potNutr = sumNutrition(nutrs);
    const potCost = compItems.reduce((s, c) => {
      if (c.custom) return s + (c.custom.cost ?? 0);
      if (isRefFoodId(c.foodItemId)) return s;
      const st = getItemStockSummary(batches, c.foodItemId);
      return s + c.qty * st.currentUnitPrice;
    }, 0);
    const ratio = eatenServings / Math.max(totalServings, 0.5);
    return {
      kcal: round1(potNutr.kcal * ratio),
      protein: round1(potNutr.protein * ratio),
      sodium: Math.round((potNutr.micros.sodium || 0) * ratio),
      cost: Math.round(potCost * ratio * 100) / 100,
    };
  }, [compItems, itemMap, batches, eatenServings, totalServings]);

  const applyTare = () => {
    const b = parseFloat(tareBefore);
    const a = parseFloat(tareAfter);
    if (!Number.isFinite(b) || !Number.isFinite(a) || b <= a) return;
    const diff = round1(b - a);
    if (tareTarget?.kind === 'single') {
      setSingleQty(String(diff));
    } else if (tareTarget?.kind === 'comp') {
      setCompItems((prev) =>
        prev.map((row, idx) => (idx === tareTarget.index ? { ...row, qty: diff } : row))
      );
    }
    setTareTarget(null);
    setTareBefore('');
    setTareAfter('');
  };

  const handleSelectRecipe = (rcp: Recipe) => {
    setSelectedRecipe(rcp);
    setDishTitle(rcp.name);
    setTotalServings(rcp.defaultServings);
    setEatenServings(1);
    setCompItems(rcp.items.map((i) => ({ foodItemId: i.foodItemId, qty: i.defaultQty })));
  };

  const handleAddCustomToComp = () => {
    const name = customName.trim();
    const kcal = parseFloat(customKcal) || 0;
    if (!name && kcal <= 0) return;
    setCompItems((prev) => [
      ...prev,
      {
        foodItemId: createId('custom'),
        qty: 1,
        custom: {
          name: name || '自定义配料',
          unit: '份' as FoodUnit,
          nutrition: {
            kcal,
            protein: parseFloat(customProtein) || 0,
            carbs: parseFloat(customCarbs) || 0,
            fat: parseFloat(customFat) || 0,
            micros: {},
          },
          cost: parseFloat(customCost) || 0,
        },
      },
    ]);
    setCustomName('');
    setCustomKcal('');
    setCustomProtein('');
    setCustomCarbs('');
    setCustomFat('');
    setCustomCost('');
    setShowCustomAdd(false);
  };

  const handleSubmit = async (keepOpen = false) => {
    setSubmitting(true);
    try {
      if (mode === 'item') {
        const q = parseFloat(singleQty);
        if (!selectedItemId || !q || q <= 0) return;
        const created = await logSingleFood({
          date,
          mealType,
          foodItemId: selectedItemId,
          qty: q,
          cost: isRefFoodId(selectedItemId) ? parseFloat(singleRefCost) || 0 : undefined,
        });
        showToast(
          isRefFoodId(selectedItemId)
            ? `已免建档记入「${selectedItem?.name ?? '食材'}」`
            : `已记入「${selectedItem?.name ?? '食材'}」并自动扣库存`,
          'success',
          {
            label: '撤回',
            onClick: () => deleteDietLogWithRefund(created.id).then(() => undefined),
          }
        );
        if (keepOpen) {
          setSelectedItemId(null);
          setSingleRefCost('');
          setSearch('');
          return;
        }
      } else if (mode === 'quick_cook' || mode === 'recipe') {
        const valid: CompositeIngredientInput[] = compItems.filter((c) => c.qty > 0);
        if (valid.length === 0) return;
        const autoTitle =
          dishTitle.trim() ||
          `现炒拼盘：${valid
            .slice(0, 2)
            .map((v) => {
              const name = v.custom?.name ?? resolveDisplayItem(v.foodItemId)?.name ?? '';
              return name.slice(0, 4);
            })
            .filter(Boolean)
            .join('+')}`;
        const created = await logCompositeMeal({
          date,
          mealType,
          title: autoTitle,
          sourceType: mode === 'recipe' ? 'recipe' : 'quick_cook',
          recipeId: selectedRecipe?.id,
          totalServings,
          eatenServings,
          ingredients: valid,
          saveAsRecipe: mode === 'quick_cook' ? saveAsRecipe : false,
        });
        const hasPantryItem = valid.some((v) => !v.custom && !isRefFoodId(v.foodItemId));
        showToast(
          hasPantryItem
            ? `已入账「${autoTitle}」并扣减库内食材`
            : `已免建档记入「${autoTitle}」`,
          'success',
          {
            label: '撤回',
            onClick: () => deleteDietLogWithRefund(created.id).then(() => undefined),
          }
        );
      } else {
        const kcal = parseFloat(outKcal) || 0;
        if (!outTitle.trim() && kcal <= 0) return;
        const created = await logDiningOut({
          date,
          mealType,
          title: outTitle.trim() || '外食记录',
          kcal,
          protein: parseFloat(outProtein) || 0,
          fat: parseFloat(outFat) || 0,
          carbs: parseFloat(outCarbs) || 0,
          cost: parseFloat(outCost) || 0,
        });
        showToast(`已记入外食「${outTitle.trim() || '外食记录'}」`, 'warm', {
          label: '撤回',
          onClick: () => deleteDietLogWithRefund(created.id).then(() => undefined),
        });
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="记录饮食"
      subtitle={`${date} · 支持食材库自动扣库 & 免建档国标直记`}
    >
      <div className="space-y-3.5 pb-4">
        {/* Meal type selector (Liquid Glass Sliding Capsule) */}
        <LiquidSegmentedControl
          options={MEAL_OPTIONS}
          value={mealType}
          onChange={setMealType}
          variant="accent"
          size="sm"
        />

        {/* 4 Logging Modes (Liquid Glass Sliding Capsule) */}
        <LiquidSegmentedControl
          options={[
            { id: 'item', label: '单品食材' },
            { id: 'quick_cook', label: '自由拼盘' },
            { id: 'recipe', label: '食谱' },
            { id: 'dining_out', label: '外食' },
          ]}
          value={mode}
          onChange={setMode}
          size="sm"
        />

        {/* Inline Bottle Tare (瓶身差重) Calculator */}
        {tareTarget && (
          <div className="apple-card p-3 border border-[#FA114F]/40 space-y-2">
            <div className="flex items-center justify-between text-[12px] font-semibold text-[#FA114F]">
              <span className="flex items-center gap-1">
                <Scale className="w-3.5 h-3.5" /> 瓶身减重计算器（零沾壁误差）
              </span>
              <button
                type="button"
                onClick={() => setTareTarget(null)}
                className="text-[#1C1C1E]/70 dark:text-white/80"
              >
                取消
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.1"
                value={tareBefore}
                onChange={(e) => setTareBefore(e.target.value)}
                placeholder="倒前瓶重 (g)"
                className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
              <input
                type="number"
                step="0.1"
                value={tareAfter}
                onChange={(e) => setTareAfter(e.target.value)}
                placeholder="倒后瓶重 (g)"
                className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
            </div>
            <button
              type="button"
              onClick={applyTare}
              className="tap-feedback w-full py-2 rounded-xl bg-[#FA114F] text-white text-[13px] font-medium"
            >
              自动填入差值
              {parseFloat(tareBefore) > parseFloat(tareAfter)
                ? `（${round1(parseFloat(tareBefore) - parseFloat(tareAfter))} g）`
                : ''}
            </button>
          </div>
        )}

        {/* === MODE 1: SINGLE ITEM (Pantry + Built-in China DB Direct Log) === */}
        {mode === 'item' && (
          <div className="space-y-3">
            {!selectedItem ? (
              <div className="apple-card p-3 space-y-2.5">
                {frequentFoods.length > 0 && !search.trim() && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-[#1C1C1E]/75 dark:text-white/80">
                      最近常吃（一键填入上次克数）
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {frequentFoods.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => {
                            setSelectedItemId(f.id);
                            setSingleQty(String(f.lastQty));
                            setSingleRefCost('');
                          }}
                          className="tap-feedback px-2.5 py-1 rounded-full bg-[#FA114F]/12 text-[#FA114F] text-[12px] font-semibold tabular-nums"
                        >
                          {f.name} · {f.lastQty}
                          {f.unit}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜我的食材库或离线国标库（支持拼音如 jxr / xhs / jd）..."
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
                />

                <div className="max-h-64 overflow-y-auto space-y-2">
                  {/* Section 1: User Pantry Items */}
                  {filteredSinglePantry.length > 0 && (
                    <div>
                      <div className="text-[11px] font-semibold text-[#34C759] px-1 pb-1">
                        我的食材库（记入自动扣库存与算成本）
                      </div>
                      <div className="divide-y divide-black/[0.05] dark:divide-white/[0.08]">
                        {filteredSinglePantry.map((item) => {
                          const st = getItemStockSummary(batches, item.id);
                          return (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => {
                                setSelectedItemId(item.id);
                                setSingleRefCost('');
                                setSingleQty(
                                  item.unit === '个' || item.unit === '勺' || item.unit === '粒'
                                    ? '1'
                                    : item.unit === 'ml'
                                      ? '250'
                                      : item.itemRole === 'condiment'
                                        ? '10'
                                        : '150'
                                );
                              }}
                              className="w-full py-2.5 px-1 flex items-center justify-between text-left active:bg-black/[0.03] dark:active:bg-white/[0.04]"
                            >
                              <div>
                                <div className="text-[14px] font-medium text-[#1C1C1E] dark:text-white">
                                  {item.name}
                                </div>
                                <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75 tabular-nums">
                                  {item.nutrition.kcal} kcal/
                                  {item.basisMode === 'per100' ? `100${item.unit}` : item.unit} · 蛋白
                                  {item.nutrition.protein}g
                                </div>
                              </div>
                              <span
                                className={`text-[12px] font-medium tabular-nums px-2 py-0.5 rounded-full ${
                                  st.remainingQty > 0
                                    ? 'bg-[#34C759]/15 text-[#34C759]'
                                    : 'bg-black/[0.06] dark:bg-white/[0.1] text-[#1C1C1E]/70 dark:text-white/75'
                                }`}
                              >
                                剩 {st.remainingQty} {item.unit}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Section 2: Built-in Offline China Food DB (No pantry needed!) */}
                  {filteredSingleRefs.length > 0 && (
                    <div>
                      <div className="text-[11px] font-semibold text-[#FF6B35] px-1 pt-1 pb-1">
                        内置国标库直记（免补食材库 · 不扣库存）
                      </div>
                      <div className="divide-y divide-black/[0.05] dark:divide-white/[0.08]">
                        {filteredSingleRefs.map((ref) => (
                          <button
                            key={ref.refId}
                            type="button"
                            onClick={() => {
                              setSelectedItemId(makeRefFoodId(ref.refId));
                              setSingleRefCost('');
                              setSingleQty(
                                ref.unit === '个' || ref.unit === '勺' || ref.unit === '粒'
                                  ? '1'
                                  : ref.unit === 'ml'
                                    ? '250'
                                    : ref.itemRole === 'condiment'
                                      ? '10'
                                      : '150'
                              );
                            }}
                            className="w-full py-2.5 px-1 flex items-center justify-between text-left active:bg-black/[0.03] dark:active:bg-white/[0.04]"
                          >
                            <div>
                              <div className="text-[14px] font-medium text-[#1C1C1E] dark:text-white">
                                {ref.name}
                              </div>
                              <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75 tabular-nums">
                                {ref.kcal} kcal/
                                {ref.basisMode === 'per100' ? `100${ref.unit}` : ref.unit} · 蛋白
                                {ref.protein}g · 含微量元素
                              </div>
                            </div>
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FF6B35]/15 text-[#FF6B35] shrink-0">
                              免建档
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {filteredSinglePantry.length === 0 && filteredSingleRefs.length === 0 && (
                    <p className="py-6 text-center text-[13px] text-[#1C1C1E]/75 dark:text-white/80">
                      未匹配到食材，可直接切到「自由拼盘」临时手填或「外食」估算
                    </p>
                  )}
                </div>
              </div>
            ) : (
              <div className="apple-card p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[16px] font-semibold text-[#1C1C1E] dark:text-white flex items-center gap-1.5">
                      <span>{selectedItem.name}</span>
                      {selectedItem.isRef && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#FF6B35]/15 text-[#FF6B35] font-semibold">
                          免建档直记
                        </span>
                      )}
                    </div>
                    <div className="text-[12px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
                      {selectedItem.isRef
                        ? '直接套用国标全套营养素（不入食材库、不扣库存）'
                        : `当前库剩 ${singlePreview?.stock?.remainingQty ?? 0} ${selectedItem.unit}`}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedItemId(null)}
                    className="text-[12px] text-[#FA114F] font-semibold"
                  >
                    重选食材
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="0.1"
                    value={singleQty}
                    onChange={(e) => setSingleQty(e.target.value)}
                    className="flex-1 rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3.5 py-2.5 text-[20px] font-bold font-rounded tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
                  />
                  <span className="text-[15px] font-medium text-[#1C1C1E]/80 dark:text-white/85">
                    {selectedItem.unit}
                  </span>
                  <button
                    type="button"
                    onClick={() => setTareTarget({ kind: 'single' })}
                    className="tap-feedback px-2.5 py-2 rounded-xl bg-[#FA114F]/12 text-[#FA114F] text-[12px] font-medium flex items-center gap-1"
                  >
                    <Scale className="w-3.5 h-3.5" /> 差重
                  </button>
                </div>

                {selectedItem.isRef && (
                  <div className="flex items-center gap-2">
                    <span className="text-[12px] text-[#1C1C1E]/75 dark:text-white/80 shrink-0">
                      估算花费（选填 ¥）
                    </span>
                    <input
                      type="number"
                      step="0.1"
                      value={singleRefCost}
                      onChange={(e) => setSingleRefCost(e.target.value)}
                      placeholder="0"
                      className="flex-1 rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-1.5 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                    />
                  </div>
                )}

                {selectedItem.customMeasures.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedItem.customMeasures.map((m) => (
                      <button
                        key={m.label}
                        type="button"
                        onClick={() => setSingleQty(String(m.amount))}
                        className="tap-feedback px-2.5 py-1 rounded-xl bg-[#F2F2F7] dark:bg-white/[0.1] text-[12px] font-medium text-[#1C1C1E] dark:text-white"
                      >
                        {m.label} ({m.amount}
                        {selectedItem.unit})
                      </button>
                    ))}
                  </div>
                )}

                {singlePreview && (
                  <div className="grid grid-cols-4 gap-2 pt-2 border-t border-black/[0.05] dark:border-white/[0.08] text-center">
                    <div>
                      <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">热量</div>
                      <div className="text-[15px] font-bold tabular-nums text-[#1C1C1E] dark:text-white">
                        {singlePreview.nutr.kcal}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#FF6B35]">蛋白</div>
                      <div className="text-[15px] font-bold tabular-nums text-[#FF6B35]">
                        {singlePreview.nutr.protein}g
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#FFB300]">碳水</div>
                      <div className="text-[15px] font-bold tabular-nums text-[#FFB300]">
                        {singlePreview.nutr.carbs}g
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#34C759]">预计成本</div>
                      <div className="text-[15px] font-bold tabular-nums text-[#34C759]">
                        ¥{singlePreview.estCost}
                      </div>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleSubmit(true)}
                    className="tap-feedback py-3 rounded-2xl bg-[#1C1C1E] dark:bg-white/15 text-white text-[14px] font-semibold"
                  >
                    记入并继续记
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleSubmit(false)}
                    className="tap-feedback py-3 rounded-2xl bg-[#34C759] text-white text-[14px] font-semibold"
                  >
                    {submitting ? '入账中...' : '确认记入'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* === MODE 2 & 3: QUICK COOK (MIX PANTRY + BUILT-IN DB + CUSTOM) / RECIPE === */}
        {(mode === 'quick_cook' || mode === 'recipe') && (
          <div className="space-y-3">
            {mode === 'recipe' && !selectedRecipe ? (
              <div className="apple-card p-3 space-y-2">
                {recipes.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-[#1C1C1E]/75 dark:text-white/80">
                    还没有保存的食谱，可以直接切到「自由拼盘」免建档拼出一顿饭。
                  </p>
                ) : (
                  recipes.map((rcp) => (
                    <button
                      key={rcp.id}
                      type="button"
                      onClick={() => handleSelectRecipe(rcp)}
                      className="tap-feedback w-full p-3 rounded-xl bg-[#F2F2F7]/70 dark:bg-white/[0.06] flex items-center justify-between text-left"
                    >
                      <div>
                        <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">
                          {rcp.name}
                        </div>
                        <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75 mt-0.5">
                          {rcp.items
                            .map((i) => resolveDisplayItem(i.foodItemId)?.name)
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>
                      <span className="text-[12px] font-semibold text-[#FA114F]">选用</span>
                    </button>
                  ))
                )}
              </div>
            ) : (
              <>
                <div className="apple-card p-3.5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <input
                      type="text"
                      value={dishTitle}
                      onChange={(e) => setDishTitle(e.target.value)}
                      placeholder="菜名（如：番茄炒蛋，选填自动拼接）"
                      className="flex-1 rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] font-medium outline-none text-[#1C1C1E] dark:text-white"
                    />
                    {mode === 'recipe' && (
                      <button
                        type="button"
                        onClick={() => setSelectedRecipe(null)}
                        className="text-[12px] text-[#FA114F] shrink-0 font-semibold"
                      >
                        换食谱
                      </button>
                    )}
                  </div>

                  {/* Servings & Meal Prep split */}
                  <div className="grid grid-cols-2 gap-2.5 text-[12px]">
                    <div className="bg-[#F2F2F7] dark:bg-black/30 rounded-xl p-2 flex items-center justify-between">
                      <span className="text-[#1C1C1E]/75 dark:text-white/80">本次做了</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const next = Math.max(1, totalServings - 1);
                            setTotalServings(next);
                            setEatenServings(Math.min(eatenServings, next));
                          }}
                          className="w-6 h-6 rounded-full bg-white dark:bg-[#2C2C2E] font-bold text-[#1C1C1E] dark:text-white"
                        >
                          -
                        </button>
                        <span className="font-bold tabular-nums text-[#1C1C1E] dark:text-white">
                          {totalServings} 份
                        </span>
                        <button
                          type="button"
                          onClick={() => setTotalServings(totalServings + 1)}
                          className="w-6 h-6 rounded-full bg-white dark:bg-[#2C2C2E] font-bold text-[#1C1C1E] dark:text-white"
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <div className="bg-[#F2F2F7] dark:bg-black/30 rounded-xl p-2 flex items-center justify-between">
                      <span className="text-[#1C1C1E]/75 dark:text-white/80">本顿先吃</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEatenServings(Math.max(0.5, eatenServings - 0.5))}
                          className="w-6 h-6 rounded-full bg-white dark:bg-[#2C2C2E] font-bold text-[#1C1C1E] dark:text-white"
                        >
                          -
                        </button>
                        <span className="font-bold tabular-nums text-[#1C1C1E] dark:text-white">
                          {eatenServings} 份
                        </span>
                        <button
                          type="button"
                          onClick={() => setEatenServings(Math.min(totalServings, eatenServings + 0.5))}
                          className="w-6 h-6 rounded-full bg-white dark:bg-[#2C2C2E] font-bold text-[#1C1C1E] dark:text-white"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                  {totalServings > eatenServings && (
                    <p className="text-[11px] text-[#34C759] bg-[#34C759]/12 rounded-lg px-2.5 py-1.5">
                      剩余 {round1(totalServings - eatenServings)} 份将自动存入首页「冰箱熟菜 / 备餐剩份」，下顿一键开吃。
                    </p>
                  )}

                  {/* Editable Ingredients & Quantified Condiments List */}
                  <div className="space-y-2">
                    {compItems.map((row, idx) => {
                      if (row.custom) {
                        return (
                          <div
                            key={`${row.foodItemId}-${idx}`}
                            className="p-2.5 rounded-xl bg-[#F2F2F7]/80 dark:bg-white/[0.06] flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-[13px] font-medium truncate text-[#1C1C1E] dark:text-white flex items-center gap-1">
                                <span>{row.custom.name}</span>
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#FFB300]/15 text-[#FFB300]">
                                  临时手填
                                </span>
                              </div>
                              <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75 tabular-nums">
                                {row.custom.nutrition.kcal} kcal · 蛋白 {row.custom.nutrition.protein}g
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setCompItems((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-[#FF3B30] p-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      }

                      const it = resolveDisplayItem(row.foodItemId);
                      if (!it) return null;
                      return (
                        <div
                          key={`${row.foodItemId}-${idx}`}
                          className="p-2.5 rounded-xl bg-[#F2F2F7]/80 dark:bg-white/[0.06] space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex items-center gap-1">
                              <span className="text-[13px] font-medium truncate text-[#1C1C1E] dark:text-white">
                                {it.name}
                              </span>
                              {it.isRef && (
                                <span className="shrink-0 text-[9px] px-1.5 py-0.5 rounded bg-[#FF6B35]/15 text-[#FF6B35] font-semibold">
                                  国标
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => setSwappingIdx(swappingIdx === idx ? null : idx)}
                                className="px-1.5 py-0.5 rounded-md bg-white dark:bg-[#2C2C2E] text-[11px] text-[#FA114F] flex items-center gap-0.5"
                                title="一键替换此食材"
                              >
                                <ArrowLeftRight className="w-3 h-3" /> 换
                              </button>
                              <button
                                type="button"
                                onClick={() => setTareTarget({ kind: 'comp', index: idx })}
                                className="px-1.5 py-1 rounded-md bg-white dark:bg-[#2C2C2E] text-[#1C1C1E]/80 dark:text-white"
                                title="瓶身差重"
                              >
                                <Scale className="w-3 h-3" />
                              </button>
                              <input
                                type="number"
                                step="0.5"
                                value={row.qty}
                                onChange={(e) => {
                                  const v = parseFloat(e.target.value) || 0;
                                  setCompItems((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, qty: v } : x))
                                  );
                                }}
                                className="w-16 text-right rounded-lg bg-white dark:bg-black/40 px-2 py-1 text-[13px] font-semibold tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                              />
                              <span className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 w-5">
                                {it.unit}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  setCompItems((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="text-[#FF3B30]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {it.customMeasures.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {it.customMeasures.map((m) => (
                                <button
                                  key={m.label}
                                  type="button"
                                  onClick={() =>
                                    setCompItems((prev) =>
                                      prev.map((x, i) => (i === idx ? { ...x, qty: m.amount } : x))
                                    )
                                  }
                                  className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-white/[0.1] text-[10px] text-[#1C1C1E]/80 dark:text-white/85"
                                >
                                  {m.label} {m.amount}
                                  {it.unit}
                                </button>
                              ))}
                            </div>
                          )}

                          {swappingIdx === idx && (
                            <div className="pt-1 border-t border-black/[0.06] dark:border-white/[0.08] max-h-32 overflow-y-auto space-y-1">
                              {activeItems
                                .filter((cand) => cand.id !== row.foodItemId)
                                .map((cand) => (
                                  <button
                                    key={cand.id}
                                    type="button"
                                    onClick={() => {
                                      setCompItems((prev) =>
                                        prev.map((x, i) =>
                                          i === idx ? { ...x, foodItemId: cand.id } : x
                                        )
                                      );
                                      setSwappingIdx(null);
                                    }}
                                    className="w-full text-left text-[12px] px-2 py-1 rounded-lg hover:bg-[#FA114F]/10 text-[#1C1C1E] dark:text-white"
                                  >
                                    换成库内：{cand.name}（{cand.unit}）
                                  </button>
                                ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Add ingredient / condiment from Pantry OR Built-in China DB OR Ad-hoc Custom */}
                  <div className="pt-1 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-[12px] text-[#FA114F] font-semibold">
                        <Plus className="w-3.5 h-3.5" /> 添加主食材或调料（支持免建档国标库）
                      </div>
                      <button
                        type="button"
                        onClick={() => setShowCustomAdd((v) => !v)}
                        className="text-[11px] font-semibold text-[#FFB300]"
                      >
                        {showCustomAdd ? '收起手填' : '+ 临时手填'}
                      </button>
                    </div>

                    {showCustomAdd && (
                      <div className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 p-2.5 space-y-2 border border-[#FFB300]/30">
                        <div className="grid grid-cols-2 gap-1.5">
                          <input
                            type="text"
                            value={customName}
                            onChange={(e) => setCustomName(e.target.value)}
                            placeholder="名称（如：自制酱料）"
                            className="rounded-lg bg-white dark:bg-[#1C1C1E] px-2.5 py-1.5 text-[12px] outline-none text-[#1C1C1E] dark:text-white"
                          />
                          <input
                            type="number"
                            value={customKcal}
                            onChange={(e) => setCustomKcal(e.target.value)}
                            placeholder="热量 (kcal)"
                            className="rounded-lg bg-white dark:bg-[#1C1C1E] px-2.5 py-1.5 text-[12px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                          />
                        </div>
                        <div className="grid grid-cols-4 gap-1.5">
                          <input
                            type="number"
                            value={customProtein}
                            onChange={(e) => setCustomProtein(e.target.value)}
                            placeholder="蛋白g"
                            className="rounded-lg bg-white dark:bg-[#1C1C1E] px-2 py-1 text-[11px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                          />
                          <input
                            type="number"
                            value={customCarbs}
                            onChange={(e) => setCustomCarbs(e.target.value)}
                            placeholder="碳水g"
                            className="rounded-lg bg-white dark:bg-[#1C1C1E] px-2 py-1 text-[11px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                          />
                          <input
                            type="number"
                            value={customFat}
                            onChange={(e) => setCustomFat(e.target.value)}
                            placeholder="脂肪g"
                            className="rounded-lg bg-white dark:bg-[#1C1C1E] px-2 py-1 text-[11px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                          />
                          <input
                            type="number"
                            step="0.1"
                            value={customCost}
                            onChange={(e) => setCustomCost(e.target.value)}
                            placeholder="¥选填"
                            className="rounded-lg bg-white dark:bg-[#1C1C1E] px-2 py-1 text-[11px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={handleAddCustomToComp}
                          className="tap-feedback w-full py-1.5 rounded-lg bg-[#FFB300] text-black text-[12px] font-bold"
                        >
                          加入本顿配料
                        </button>
                      </div>
                    )}

                    <input
                      type="text"
                      value={addingCompSearch}
                      onChange={(e) => setAddingCompSearch(e.target.value)}
                      placeholder="搜食材库或国标库（鸡胸/番茄/鸡蛋/油/生抽/盐）..."
                      className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] outline-none text-[#1C1C1E] dark:text-white"
                    />

                    {/* Pantry candidates */}
                    {filteredCompPantry.length > 0 && (
                      <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                        {filteredCompPantry.map((cand) => (
                          <button
                            key={cand.id}
                            type="button"
                            onClick={() => {
                              const defQty =
                                cand.unit === '个' || cand.unit === '勺'
                                  ? 1
                                  : cand.itemRole === 'condiment'
                                    ? 10
                                    : 150;
                              setCompItems((prev) => [...prev, { foodItemId: cand.id, qty: defQty }]);
                              setAddingCompSearch('');
                            }}
                            className="tap-feedback shrink-0 px-2.5 py-1.5 rounded-xl bg-[#34C759]/15 text-[#34C759] text-[12px] font-semibold"
                          >
                            + {cand.name}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Built-in China Food DB candidates (no pantry required!) */}
                    {filteredCompRefs.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[10px] text-[#1C1C1E]/70 dark:text-white/75">
                          免建档国标直选（不扣库存、完整算营养）：
                        </div>
                        <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-1">
                          {filteredCompRefs.map((ref) => (
                            <button
                              key={ref.refId}
                              type="button"
                              onClick={() => {
                                const defQty =
                                  ref.unit === '个' || ref.unit === '勺' || ref.unit === '粒'
                                    ? 1
                                    : ref.itemRole === 'condiment'
                                      ? 10
                                      : 150;
                                setCompItems((prev) => [
                                  ...prev,
                                  { foodItemId: makeRefFoodId(ref.refId), qty: defQty },
                                ]);
                                setAddingCompSearch('');
                              }}
                              className="tap-feedback shrink-0 px-2.5 py-1.5 rounded-xl bg-[#F2F2F7] dark:bg-white/[0.1] text-[12px] font-medium text-[#1C1C1E] dark:text-white"
                            >
                              + {ref.name}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {mode === 'quick_cook' && (
                    <label className="flex items-center gap-2 text-[12px] text-[#1C1C1E]/80 dark:text-white/85 pt-1">
                      <input
                        type="checkbox"
                        checked={saveAsRecipe}
                        onChange={(e) => setSaveAsRecipe(e.target.checked)}
                        className="accent-[#FA114F]"
                      />
                      顺便将本次组合存为「我的食谱」
                    </label>
                  )}
                </div>

                {/* Summary bar + submit */}
                <div className="apple-card p-3 flex items-center justify-between text-[12px] tabular-nums text-[#1C1C1E] dark:text-white">
                  <span>
                    本顿({eatenServings}份)：<strong>{compPreview.kcal} kcal</strong> · 蛋白{' '}
                    <strong>{compPreview.protein}g</strong> · 钠 {compPreview.sodium}mg
                  </span>
                  <span className="font-bold text-[#34C759]">¥{compPreview.cost}</span>
                </div>

                <button
                  type="button"
                  disabled={submitting || compItems.length === 0}
                  onClick={() => handleSubmit(false)}
                  className="tap-feedback w-full py-3.5 rounded-2xl bg-[#34C759] text-white text-[15px] font-semibold disabled:opacity-40"
                >
                  {submitting ? '入账中...' : '确认入账 · 计入今日营养'}
                </button>
              </>
            )}
          </div>
        )}

        {/* === MODE 4: DINING OUT === */}
        {mode === 'dining_out' && (
          <div className="apple-card p-4 space-y-3">
            <div>
              <label className="block text-[12px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                餐品名称
              </label>
              <input
                type="text"
                value={outTitle}
                onChange={(e) => setOutTitle(e.target.value)}
                placeholder="例如：外卖轻食碗 / 牛肉拉面"
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2.5 text-[14px] outline-none text-[#1C1C1E] dark:text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                  估算热量 (kcal)
                </label>
                <input
                  type="number"
                  value={outKcal}
                  onChange={(e) => setOutKcal(e.target.value)}
                  placeholder="650"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                  花费金额 (¥)
                </label>
                <input
                  type="number"
                  step="0.1"
                  value={outCost}
                  onChange={(e) => setOutCost(e.target.value)}
                  placeholder="32.0"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                  蛋白(g)
                </label>
                <input
                  type="number"
                  value={outProtein}
                  onChange={(e) => setOutProtein(e.target.value)}
                  placeholder="选填"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-2 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                  碳水(g)
                </label>
                <input
                  type="number"
                  value={outCarbs}
                  onChange={(e) => setOutCarbs(e.target.value)}
                  placeholder="选填"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-2 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                  脂肪(g)
                </label>
                <input
                  type="number"
                  value={outFat}
                  onChange={(e) => setOutFat(e.target.value)}
                  placeholder="选填"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-2 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
              </div>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={() => handleSubmit(false)}
              className="tap-feedback w-full py-3.5 rounded-2xl bg-[#FA114F] text-white text-[15px] font-semibold"
            >
              记入今日饮食与成本（不扣库存）
            </button>
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
