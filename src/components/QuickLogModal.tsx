import React, { useMemo, useState } from 'react';
import { ArrowLeftRight, Plus, Scale, Trash2 } from 'lucide-react';
import { logCompositeMeal, logDiningOut, logSingleFood } from '../db/actions';
import type { FoodItem, MealType, Recipe, StockBatch } from '../db/schema';
import { getItemStockSummary } from '../engine/fifo';
import { computeItemNutrition, round1, sumNutrition } from '../engine/nutrition';
import { matchesFoodQuery } from '../engine/search';
import { BottomSheet } from './BottomSheet';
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
}

const MEAL_OPTIONS: Array<{ id: MealType; label: string }> = [
  { id: 'breakfast', label: '早餐' },
  { id: 'lunch', label: '午餐' },
  { id: 'dinner', label: '晚餐' },
  { id: 'snack', label: '加餐' },
];

export const QuickLogModal: React.FC<QuickLogModalProps> = ({
  open,
  onClose,
  date,
  initialMealType = 'lunch',
  initialMode = 'item',
  initialRecipe = null,
  foodItems,
  batches,
  recipes,
}) => {
  const { showToast } = useToast();
  const [mealType, setMealType] = useState<MealType>(initialMealType);
  const [mode, setMode] = useState<'item' | 'quick_cook' | 'recipe' | 'dining_out'>(
    initialRecipe ? 'recipe' : initialMode
  );

  // Single item mode
  const [search, setSearch] = useState('');
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [singleQty, setSingleQty] = useState('100');

  // Bottle tare (差重) calculator state
  const [tareTarget, setTareTarget] = useState<{ kind: 'single' } | { kind: 'comp'; index: number } | null>(null);
  const [tareBefore, setTareBefore] = useState('');
  const [tareAfter, setTareAfter] = useState('');

  // Composite / Recipe mode
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(initialRecipe);
  const [dishTitle, setDishTitle] = useState(initialRecipe?.name ?? '');
  const [totalServings, setTotalServings] = useState(initialRecipe?.defaultServings ?? 1);
  const [eatenServings, setEatenServings] = useState(1);
  const [saveAsRecipe, setSaveAsRecipe] = useState(false);
  const [compItems, setCompItems] = useState<Array<{ foodItemId: string; qty: number }>>(() =>
    initialRecipe ? initialRecipe.items.map((i) => ({ foodItemId: i.foodItemId, qty: i.defaultQty })) : []
  );
  const [swappingIdx, setSwappingIdx] = useState<number | null>(null);
  const [addingCompSearch, setAddingCompSearch] = useState('');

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

  const filteredSingle = useMemo(
    () => activeItems.filter((f) => matchesFoodQuery(f, search)),
    [activeItems, search]
  );

  const selectedItem = selectedItemId ? itemMap.get(selectedItemId) : undefined;

  const singlePreview = useMemo(() => {
    if (!selectedItem) return null;
    const q = parseFloat(singleQty) || 0;
    const nutr = computeItemNutrition(selectedItem, q);
    const stock = getItemStockSummary(batches, selectedItem.id);
    return { nutr, estCost: round1(q * stock.currentUnitPrice), stock };
  }, [selectedItem, singleQty, batches]);

  const compPreview = useMemo(() => {
    const nutrs = compItems.map((c) => {
      const it = itemMap.get(c.foodItemId);
      return it ? computeItemNutrition(it, c.qty) : { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
    });
    const potNutr = sumNutrition(nutrs);
    const potCost = compItems.reduce((s, c) => {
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

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      if (mode === 'item') {
        const q = parseFloat(singleQty);
        if (!selectedItemId || !q || q <= 0) return;
        await logSingleFood({ date, mealType, foodItemId: selectedItemId, qty: q });
        showToast(`已记入「${selectedItem?.name ?? '食材'}」并自动扣库存`);
      } else if (mode === 'quick_cook' || mode === 'recipe') {
        const valid = compItems.filter((c) => c.qty > 0);
        if (valid.length === 0) return;
        const autoTitle =
          dishTitle.trim() ||
          `现炒拼盘：${valid
            .slice(0, 2)
            .map((v) => itemMap.get(v.foodItemId)?.name.slice(0, 4) ?? '')
            .join('+')}`;
        await logCompositeMeal({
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
        showToast(`已入账「${autoTitle}」并扣减全套库存`);
      } else {
        const kcal = parseFloat(outKcal) || 0;
        if (!outTitle.trim() && kcal <= 0) return;
        await logDiningOut({
          date,
          mealType,
          title: outTitle.trim() || '外食记录',
          kcal,
          protein: parseFloat(outProtein) || 0,
          fat: parseFloat(outFat) || 0,
          carbs: parseFloat(outCarbs) || 0,
          cost: parseFloat(outCost) || 0,
        });
        showToast(`已记入外食「${outTitle.trim() || '外食记录'}」`, 'warm');
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="记录饮食" subtitle={`${date} · 自动扣库存与算成本`}>
      <div className="space-y-3.5 pb-4">
        {/* Meal type selector */}
        <div className="grid grid-cols-4 gap-1.5 bg-white dark:bg-[#2C2C2E] p-1 rounded-2xl">
          {MEAL_OPTIONS.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMealType(m.id)}
              className={`py-1.5 rounded-xl text-[13px] font-medium transition ${
                mealType === m.id
                  ? 'bg-[#FA114F] text-white shadow-sm'
                  : 'text-[#8E8E93]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        {/* 4 Logging Modes */}
        <div className="grid grid-cols-4 gap-1 bg-black/[0.05] dark:bg-white/[0.08] p-1 rounded-2xl text-[12px]">
          {[
            { id: 'item', label: '单品食材' },
            { id: 'quick_cook', label: '自由拼盘' },
            { id: 'recipe', label: '食谱' },
            { id: 'dining_out', label: '外食' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMode(tab.id as typeof mode)}
              className={`py-1.5 rounded-xl font-medium transition ${
                mode === tab.id
                  ? 'bg-white dark:bg-[#2C2C2E] text-[#1C1C1E] dark:text-white shadow-sm'
                  : 'text-[#8E8E93]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Inline Bottle Tare (瓶身差重) Calculator */}
        {tareTarget && (
          <div className="apple-card p-3 border border-[#FA114F]/40 space-y-2">
            <div className="flex items-center justify-between text-[12px] font-semibold text-[#FA114F]">
              <span className="flex items-center gap-1">
                <Scale className="w-3.5 h-3.5" /> 瓶身减重计算器（零沾壁误差）
              </span>
              <button type="button" onClick={() => setTareTarget(null)} className="text-[#8E8E93]">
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
                className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] tabular-nums outline-none"
              />
              <input
                type="number"
                step="0.1"
                value={tareAfter}
                onChange={(e) => setTareAfter(e.target.value)}
                placeholder="倒后瓶重 (g)"
                className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] tabular-nums outline-none"
              />
            </div>
            <button
              type="button"
              onClick={applyTare}
              className="w-full py-2 rounded-xl bg-[#FA114F] text-white text-[13px] font-medium"
            >
              自动填入差值
              {parseFloat(tareBefore) > parseFloat(tareAfter)
                ? `（${round1(parseFloat(tareBefore) - parseFloat(tareAfter))} g）`
                : ''}
            </button>
          </div>
        )}

        {/* === MODE 1: SINGLE ITEM === */}
        {mode === 'item' && (
          <div className="space-y-3">
            {!selectedItem ? (
              <div className="apple-card p-3 space-y-2">
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜食材库（名称/拼音/条码）..."
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] outline-none focus:ring-2 focus:ring-[#FA114F]"
                />
                <div className="max-h-60 overflow-y-auto divide-y divide-black/[0.05] dark:divide-white/[0.06]">
                  {filteredSingle.length === 0 ? (
                    <p className="py-6 text-center text-[13px] text-[#8E8E93]">
                      暂无匹配食材，可先去「食材库」新建
                    </p>
                  ) : (
                    filteredSingle.map((item) => {
                      const st = getItemStockSummary(batches, item.id);
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            setSelectedItemId(item.id);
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
                          className="w-full py-2.5 px-1 flex items-center justify-between text-left active:bg-black/[0.03]"
                        >
                          <div>
                            <div className="text-[14px] font-medium">{item.name}</div>
                            <div className="text-[11px] text-[#8E8E93] tabular-nums">
                              {item.nutrition.kcal} kcal/{item.basisMode === 'per100' ? `100${item.unit}` : item.unit} · 蛋白{item.nutrition.protein}g
                            </div>
                          </div>
                          <span
                            className={`text-[12px] font-medium tabular-nums px-2 py-0.5 rounded-full ${
                              st.remainingQty > 0
                                ? 'bg-[#34C759]/12 text-[#34C759]'
                                : 'bg-black/[0.05] dark:bg-white/[0.08] text-[#8E8E93]'
                            }`}
                          >
                            剩 {st.remainingQty} {item.unit}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            ) : (
              <div className="apple-card p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-[16px] font-semibold">{selectedItem.name}</div>
                    <div className="text-[12px] text-[#8E8E93] tabular-nums">
                      当前库剩 {singlePreview?.stock.remainingQty ?? 0} {selectedItem.unit}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedItemId(null)}
                    className="text-[12px] text-[#FA114F] font-medium"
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
                    className="flex-1 rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3.5 py-2.5 text-[20px] font-bold font-rounded tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F]"
                  />
                  <span className="text-[15px] font-medium text-[#8E8E93]">{selectedItem.unit}</span>
                  <button
                    type="button"
                    onClick={() => setTareTarget({ kind: 'single' })}
                    className="px-2.5 py-2 rounded-xl bg-[#FA114F]/10 text-[#FA114F] text-[12px] font-medium flex items-center gap-1"
                  >
                    <Scale className="w-3.5 h-3.5" /> 差重
                  </button>
                </div>

                {/* Custom utensil measure chips */}
                {selectedItem.customMeasures.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selectedItem.customMeasures.map((m) => (
                      <button
                        key={m.label}
                        type="button"
                        onClick={() => setSingleQty(String(m.amount))}
                        className="px-2.5 py-1 rounded-xl bg-[#F2F2F7] dark:bg-white/[0.08] text-[12px] font-medium"
                      >
                        {m.label} ({m.amount}
                        {selectedItem.unit})
                      </button>
                    ))}
                  </div>
                )}

                {singlePreview && (
                  <div className="grid grid-cols-4 gap-2 pt-2 border-t border-black/[0.05] dark:border-white/[0.07] text-center">
                    <div>
                      <div className="text-[11px] text-[#8E8E93]">热量</div>
                      <div className="text-[15px] font-bold tabular-nums">{singlePreview.nutr.kcal}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#FA114F]">蛋白</div>
                      <div className="text-[15px] font-bold tabular-nums">{singlePreview.nutr.protein}g</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#FA114F]">碳水</div>
                      <div className="text-[15px] font-bold tabular-nums">{singlePreview.nutr.carbs}g</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-[#34C759]">预计成本</div>
                      <div className="text-[15px] font-bold tabular-nums">¥{singlePreview.estCost}</div>
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleSubmit}
                  className="w-full py-3.5 rounded-2xl bg-[#34C759] text-white text-[15px] font-semibold active:scale-[0.99] transition"
                >
                  {submitting ? '入账中...' : '确认记录并自动扣库存'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* === MODE 2 & 3: QUICK COOK / RECIPE === */}
        {(mode === 'quick_cook' || mode === 'recipe') && (
          <div className="space-y-3">
            {mode === 'recipe' && !selectedRecipe ? (
              <div className="apple-card p-3 space-y-2">
                {recipes.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-[#8E8E93]">
                    还没有保存的食谱，可以直接切到「🥘 自由拼盘」现炒组合！
                  </p>
                ) : (
                  recipes.map((rcp) => (
                    <button
                      key={rcp.id}
                      type="button"
                      onClick={() => handleSelectRecipe(rcp)}
                      className="w-full p-3 rounded-xl bg-[#F2F2F7]/70 dark:bg-white/[0.05] flex items-center justify-between text-left"
                    >
                      <div>
                        <div className="text-[14px] font-semibold">🍳 {rcp.name}</div>
                        <div className="text-[11px] text-[#8E8E93] mt-0.5">
                          {rcp.items.map((i) => itemMap.get(i.foodItemId)?.name).filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <span className="text-[12px] font-medium text-[#FA114F]">选用</span>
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
                      placeholder="菜名（选填，不填自动按食材拼接）"
                      className="flex-1 rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] font-medium outline-none"
                    />
                    {mode === 'recipe' && (
                      <button
                        type="button"
                        onClick={() => setSelectedRecipe(null)}
                        className="text-[12px] text-[#FA114F] shrink-0"
                      >
                        换食谱
                      </button>
                    )}
                  </div>

                  {/* Servings & Meal Prep split */}
                  <div className="grid grid-cols-2 gap-2.5 text-[12px]">
                    <div className="bg-[#F2F2F7] dark:bg-black/30 rounded-xl p-2 flex items-center justify-between">
                      <span className="text-[#8E8E93]">本次做了</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            const next = Math.max(1, totalServings - 1);
                            setTotalServings(next);
                            setEatenServings(Math.min(eatenServings, next));
                          }}
                          className="w-6 h-6 rounded-full bg-white dark:bg-[#2C2C2E] font-bold"
                        >
                          -
                        </button>
                        <span className="font-bold tabular-nums">{totalServings} 份</span>
                        <button
                          type="button"
                          onClick={() => setTotalServings(totalServings + 1)}
                          className="w-6 h-6 rounded-full bg-white dark:bg-[#2C2C2E] font-bold"
                        >
                          +
                        </button>
                      </div>
                    </div>
                    <div className="bg-[#F2F2F7] dark:bg-black/30 rounded-xl p-2 flex items-center justify-between">
                      <span className="text-[#8E8E93]">本顿先吃</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEatenServings(Math.max(0.5, eatenServings - 0.5))}
                          className="w-6 h-6 rounded-full bg-white dark:bg-[#2C2C2E] font-bold"
                        >
                          -
                        </button>
                        <span className="font-bold tabular-nums">{eatenServings} 份</span>
                        <button
                          type="button"
                          onClick={() => setEatenServings(Math.min(totalServings, eatenServings + 0.5))}
                          className="w-6 h-6 rounded-full bg-white dark:bg-[#2C2C2E] font-bold"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                  {totalServings > eatenServings && (
                    <p className="text-[11px] text-[#34C759] bg-[#34C759]/10 rounded-lg px-2.5 py-1">
                      剩余 {round1(totalServings - eatenServings)} 份将自动存入首页「🍱 冰箱熟菜 / 备餐剩份」，下顿一键开吃！
                    </p>
                  )}

                  {/* Editable Ingredients & Quantified Condiments List */}
                  <div className="space-y-2">
                    {compItems.map((row, idx) => {
                      const it = itemMap.get(row.foodItemId);
                      if (!it) return null;
                      return (
                        <div
                          key={`${row.foodItemId}-${idx}`}
                          className="p-2.5 rounded-xl bg-[#F2F2F7]/80 dark:bg-white/[0.05] space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[13px] font-medium truncate">{it.name}</span>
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
                                className="px-1.5 py-0.5 rounded-md bg-white dark:bg-[#2C2C2E] text-[11px] text-[#8E8E93]"
                                title="瓶身差重"
                              >
                                ⚖️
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
                                className="w-16 text-right rounded-lg bg-white dark:bg-black/40 px-2 py-1 text-[13px] font-semibold tabular-nums outline-none"
                              />
                              <span className="text-[11px] text-[#8E8E93] w-5">{it.unit}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setCompItems((prev) => prev.filter((_, i) => i !== idx))
                                }
                                className="text-[#FF3B30]/70 hover:text-[#FF3B30]"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* Quick utensil shortcuts for condiments */}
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
                                  className="px-2 py-0.5 rounded-md bg-white/80 dark:bg-white/[0.08] text-[10px] text-[#8E8E93]"
                                >
                                  {m.label} {m.amount}
                                  {it.unit}
                                </button>
                              ))}
                            </div>
                          )}

                          {/* Swap inline selector */}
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
                                    className="w-full text-left text-[12px] px-2 py-1 rounded-lg hover:bg-[#FA114F]/10"
                                  >
                                    换成：{cand.name}（{cand.unit}）
                                  </button>
                                ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Add ingredient / condiment to this pot */}
                  <div className="pt-1 space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[12px] text-[#FA114F] font-medium">
                      <Plus className="w-3.5 h-3.5" /> 添加主食材或量化调料
                    </div>
                    <input
                      type="text"
                      value={addingCompSearch}
                      onChange={(e) => setAddingCompSearch(e.target.value)}
                      placeholder="搜食材/油/生抽/盐..."
                      className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] outline-none"
                    />
                    <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-1">
                      {activeItems
                        .filter((f) => matchesFoodQuery(f, addingCompSearch))
                        .slice(0, 10)
                        .map((cand) => (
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
                            className="shrink-0 px-2.5 py-1.5 rounded-xl bg-[#F2F2F7] dark:bg-white/[0.08] text-[12px] font-medium"
                          >
                            + {cand.name}
                          </button>
                        ))}
                    </div>
                  </div>

                  {mode === 'quick_cook' && (
                    <label className="flex items-center gap-2 text-[12px] text-[#8E8E93] pt-1">
                      <input
                        type="checkbox"
                        checked={saveAsRecipe}
                        onChange={(e) => setSaveAsRecipe(e.target.checked)}
                        className="accent-[#FA114F]"
                      />
                      顺便将本次组合存为「我的食谱」（默认不存，保持食谱库清爽）
                    </label>
                  )}
                </div>

                {/* Summary bar + submit */}
                <div className="apple-card p-3 flex items-center justify-between text-[12px] tabular-nums">
                  <span>
                    本顿({eatenServings}份)：<strong>{compPreview.kcal} kcal</strong> · 蛋白{' '}
                    <strong>{compPreview.protein}g</strong> · 钠 {compPreview.sodium}mg
                  </span>
                  <span className="font-bold text-[#34C759]">¥{compPreview.cost}</span>
                </div>

                <button
                  type="button"
                  disabled={submitting || compItems.length === 0}
                  onClick={handleSubmit}
                  className="w-full py-3.5 rounded-2xl bg-[#34C759] text-white text-[15px] font-semibold disabled:opacity-40"
                >
                  {submitting ? '扣减入账中...' : '确认入账 · 自动扣减全套库存'}
                </button>
              </>
            )}
          </div>
        )}

        {/* === MODE 4: DINING OUT === */}
        {mode === 'dining_out' && (
          <div className="apple-card p-4 space-y-3">
            <div>
              <label className="block text-[12px] text-[#8E8E93] mb-1">餐品名称</label>
              <input
                type="text"
                value={outTitle}
                onChange={(e) => setOutTitle(e.target.value)}
                placeholder="例如：外卖轻食碗 / 牛肉拉面"
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2.5 text-[14px] outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">估算热量 (kcal)</label>
                <input
                  type="number"
                  value={outKcal}
                  onChange={(e) => setOutKcal(e.target.value)}
                  placeholder="650"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">花费金额 (¥)</label>
                <input
                  type="number"
                  step="0.1"
                  value={outCost}
                  onChange={(e) => setOutCost(e.target.value)}
                  placeholder="32.0"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none"
                />
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">蛋白(g)</label>
                <input
                  type="number"
                  value={outProtein}
                  onChange={(e) => setOutProtein(e.target.value)}
                  placeholder="选填"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-2 text-[13px] tabular-nums outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">碳水(g)</label>
                <input
                  type="number"
                  value={outCarbs}
                  onChange={(e) => setOutCarbs(e.target.value)}
                  placeholder="选填"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-2 text-[13px] tabular-nums outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">脂肪(g)</label>
                <input
                  type="number"
                  value={outFat}
                  onChange={(e) => setOutFat(e.target.value)}
                  placeholder="选填"
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-2 text-[13px] tabular-nums outline-none"
                />
              </div>
            </div>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="w-full py-3.5 rounded-2xl bg-[#FA114F] text-white text-[15px] font-semibold"
            >
              记入今日饮食与成本（不扣库存）
            </button>
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
