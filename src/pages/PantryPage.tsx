import React, { useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Edit3,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { DEFAULT_CATEGORIES } from '../config/categories';
import {
  addOrMergeShoppingItem,
  deleteRecipe,
  restoreRecipe,
} from '../db/actions';
import { createId, db, offsetDateISO, todayISO } from '../db/database';
import type { DietLog, FoodItem, Recipe, StockAdjustment, StockBatch } from '../db/schema';
import { estimateRunwayDays, getItemStockSummary } from '../engine/fifo';
import { computeItemNutrition, round1, sumNutrition } from '../engine/nutrition';
import { matchesFoodQuery } from '../engine/search';
import { BottomSheet } from '../components/BottomSheet';
import { FoodDetailModal } from '../components/FoodDetailModal';
import { FoodFormModal } from '../components/FoodFormModal';
import { LiquidSegmentedControl } from '../components/LiquidSegmentedControl';
import { QuickLogModal } from '../components/QuickLogModal';
import { FeedbackButton, useToast } from '../components/ToastContext';

interface PantryPageProps {
  foodItems: FoodItem[];
  batches: StockBatch[];
  recipes: Recipe[];
  dietLogs: DietLog[];
  stockAdjustments: StockAdjustment[];
  selectedDate: string;
}

export const PantryPage: React.FC<PantryPageProps> = ({
  foodItems,
  batches,
  recipes,
  dietLogs,
  stockAdjustments,
  selectedDate,
}) => {
  const { showToast } = useToast();
  const [search, setSearch] = useState('');
  const [activeCategoryView, setActiveCategoryView] = useState<string | null>(null);
  const [showArchiveView, setShowArchiveView] = useState(false);
  const [showRecipesView, setShowRecipesView] = useState(false);

  const [formOpen, setFormOpen] = useState(false);
  const [editingFood, setEditingFood] = useState<FoodItem | null>(null);
  const [detailFoodId, setDetailFoodId] = useState<string | null>(null);

  // Recipe create / edit / cook
  const [cookingRecipe, setCookingRecipe] = useState<Recipe | null>(null);
  const [recipeFilter, setRecipeFilter] = useState<'all' | 'ready'>('all');
  const [recipeModalOpen, setRecipeModalOpen] = useState(false);
  const [editingRecipeId, setEditingRecipeId] = useState<string | null>(null);
  const [rcpName, setRcpName] = useState('');
  const [rcpServings, setRcpServings] = useState(1);
  const [rcpItems, setRcpItems] = useState<Array<{ foodItemId: string; defaultQty: number }>>([]);
  const [rcpSearch, setRcpSearch] = useState('');

  const itemMap = useMemo(() => new Map(foodItems.map((f) => [f.id, f])), [foodItems]);
  const activeFoods = useMemo(() => foodItems.filter((f) => !f.isArchived), [foodItems]);
  const archivedFoods = useMemo(() => foodItems.filter((f) => f.isArchived), [foodItems]);

  const enrichedFoods = useMemo(() => {
    const today = todayISO();
    const soonLimit = offsetDateISO(today, 3);
    return activeFoods.map((item) => {
      const summary = getItemStockSummary(batches, item.id);
      const runway = estimateRunwayDays(summary.remainingQty, dietLogs, item.id, today);
      // Respect user threshold: lowStockThreshold <= 0 explicitly disables low-stock alerts
      const alertsEnabled = item.lowStockThreshold > 0;
      const isLow =
        alertsEnabled &&
        (summary.remainingQty <= item.lowStockThreshold || (runway !== null && runway <= 3));

      // Check soonest active expiry date within 3 days
      const expiringBatches = batches
        .filter(
          (b) =>
            b.foodItemId === item.id &&
            b.status === 'active' &&
            b.remainingQty > 0 &&
            b.expiryDate &&
            b.expiryDate <= soonLimit
        )
        .sort((a, b) => (a.expiryDate ?? '').localeCompare(b.expiryDate ?? ''));
      const soonestExpiry = expiringBatches[0]?.expiryDate ?? null;

      return { item, summary, runway, isLow, soonestExpiry };
    });
  }, [activeFoods, batches, dietLogs]);

  const totalInventoryValue = useMemo(
    () => round1(enrichedFoods.reduce((s, e) => s + e.summary.stockValue, 0)),
    [enrichedFoods]
  );

  const expiringFoods = useMemo(
    () =>
      enrichedFoods
        .filter((e) => e.soonestExpiry !== null)
        .sort((a, b) => (a.soonestExpiry ?? '').localeCompare(b.soonestExpiry ?? '')),
    [enrichedFoods]
  );

  const pendingNutritionFoods = useMemo(
    () => activeFoods.filter((f) => f.nutritionPending),
    [activeFoods]
  );

  const lowStockFoods = useMemo(
    () =>
      enrichedFoods
        .filter((e) => e.isLow && e.item.categoryId !== 'condiments')
        .sort((a, b) => (a.runway ?? 99) - (b.runway ?? 99)),
    [enrichedFoods]
  );

  const searchResults = useMemo(() => {
    if (!search.trim()) return [];
    return enrichedFoods.filter((e) => matchesFoodQuery(e.item, search));
  }, [enrichedFoods, search]);

  const detailFood = detailFoodId ? itemMap.get(detailFoodId) ?? null : null;

  const quickAddToShopping = async (item: FoodItem) => {
    const itemBatches = batches
      .filter((b) => b.foodItemId === item.id)
      .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate));
    const last = itemBatches[0];
    const res = await addOrMergeShoppingItem({
      foodItemId: item.id,
      name: item.name,
      categoryId: item.categoryId,
      plannedQty: last?.initialQty ?? (item.unit === '个' ? 15 : 500),
      unit: item.unit,
      estimatedTotalPrice: last?.totalPrice ?? 0,
    });
    return res;
  };

  const openNewRecipeModal = () => {
    setEditingRecipeId(null);
    setRcpName('');
    setRcpServings(1);
    setRcpItems([]);
    setRcpSearch('');
    setRecipeModalOpen(true);
  };

  const openEditRecipeModal = (rcp: Recipe) => {
    setEditingRecipeId(rcp.id);
    setRcpName(rcp.name);
    setRcpServings(rcp.defaultServings);
    setRcpItems(rcp.items.map((i) => ({ foodItemId: i.foodItemId, defaultQty: i.defaultQty })));
    setRcpSearch('');
    setRecipeModalOpen(true);
  };

  const handleSaveRecipe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rcpName.trim() || rcpItems.length === 0) return;
    const now = new Date().toISOString();
    const existing = editingRecipeId ? recipes.find((r) => r.id === editingRecipeId) : undefined;
    await db.recipes.put({
      id: existing?.id ?? createId('rcp'),
      name: rcpName.trim(),
      defaultServings: Math.max(1, rcpServings),
      items: rcpItems.filter((x) => x.defaultQty > 0),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    showToast(existing ? `已更新食谱「${rcpName.trim()}」` : `已保存食谱「${rcpName.trim()}」`);
    setRecipeModalOpen(false);
    setEditingRecipeId(null);
  };

  // === SUB-VIEW: RECIPES GALLERY ===
  if (showRecipesView) {
    const enrichedRecipes = recipes.map((rcp) => {
      const missing: FoodItem[] = [];
      const nutrs = rcp.items.map((ri) => {
        const f = itemMap.get(ri.foodItemId);
        if (!f) return { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
        const st = getItemStockSummary(batches, f.id);
        if (st.remainingQty < ri.defaultQty) missing.push(f);
        return computeItemNutrition(f, ri.defaultQty);
      });
      const totalNutr = sumNutrition(nutrs);
      const totalCost = rcp.items.reduce((s, ri) => {
        const st = getItemStockSummary(batches, ri.foodItemId);
        return s + ri.defaultQty * st.currentUnitPrice;
      }, 0);
      return {
        rcp,
        missing,
        isReady: missing.length === 0,
        perServingKcal: Math.round(totalNutr.kcal / Math.max(1, rcp.defaultServings)),
        perServingProtein: round1(totalNutr.protein / Math.max(1, rcp.defaultServings)),
        perServingCost: round1(totalCost / Math.max(1, rcp.defaultServings)),
      };
    });

    const visibleRecipes =
      recipeFilter === 'ready' ? enrichedRecipes.filter((r) => r.isReady) : enrichedRecipes;

    return (
      <div className="space-y-3.5 pb-6">
        <header className="pt-2 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setShowRecipesView(false)}
            className="tap-feedback flex items-center gap-0.5 text-[15px] font-semibold text-[#FA114F]"
          >
            <ChevronLeft className="w-5 h-5" /> 食材库
          </button>
          <h1 className="text-[17px] font-bold text-[#1C1C1E] dark:text-white">我的食谱</h1>
          <button
            type="button"
            onClick={openNewRecipeModal}
            className="tap-feedback h-8 px-3 rounded-full bg-[#FA114F] text-white text-[13px] font-semibold inline-flex items-center justify-center leading-none"
          >
            <span className="leading-none -translate-y-[0.5px]">+ 新建</span>
          </button>
        </header>

        <LiquidSegmentedControl
          size="sm"
          options={[
            { id: 'all', label: `全部 (${enrichedRecipes.length})` },
            { id: 'ready', label: `今晚食材齐备 (${enrichedRecipes.filter((r) => r.isReady).length})` },
          ]}
          value={recipeFilter}
          onChange={setRecipeFilter}
        />

        {visibleRecipes.length === 0 ? (
          <div className="apple-card p-6 text-center text-[13px] text-[#1C1C1E]/75 dark:text-white/80">
            暂无符合条件的食谱，点右上角「+ 新建」或日常做菜直接用首页「自由拼盘」。
          </div>
        ) : (
          <div className="space-y-3">
            {visibleRecipes.map(({ rcp, missing, isReady, perServingKcal, perServingProtein, perServingCost }) => (
              <div key={rcp.id} className="apple-card p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-[16px] font-bold flex items-center gap-1.5 text-[#1C1C1E] dark:text-white">
                      <span>{rcp.name}</span>
                      <span className="text-[11px] font-normal text-[#1C1C1E]/75 dark:text-white/80">
                        默认 {rcp.defaultServings} 份
                      </span>
                    </div>
                    <div className="text-[12px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums mt-0.5">
                      每份 {perServingKcal} kcal · 蛋白 {perServingProtein}g · 参考成本 ¥{perServingCost}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditRecipeModal(rcp)}
                      className="tap-feedback p-1.5 text-[#1C1C1E]/75 dark:text-white/85"
                      title="编辑食谱"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const deleted = await deleteRecipe(rcp.id);
                        if (deleted) {
                          showToast(`已删除食谱「${deleted.name}」`, 'danger', {
                            label: '撤回',
                            onClick: () => restoreRecipe(deleted),
                          });
                        }
                      }}
                      className="tap-feedback p-1.5 text-[#FF3B30]"
                      title="删除食谱"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="text-[12px] text-[#1C1C1E]/80 dark:text-white/85 leading-relaxed">
                  {rcp.items
                    .map((ri) => {
                      const f = itemMap.get(ri.foodItemId);
                      return f ? `${f.name} ${ri.defaultQty}${f.unit}` : '';
                    })
                    .filter(Boolean)
                    .join(' · ')}
                </div>

                <div className="flex items-center justify-between pt-1.5 border-t border-black/[0.05] dark:border-white/[0.08]">
                  {isReady ? (
                    <span className="text-[12px] font-medium text-[#34C759]">当前库存食材齐备</span>
                  ) : (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[12px] font-medium text-[#1C1C1E] dark:text-white">
                        缺：{missing.map((m) => m.name).join('、')}
                      </span>
                      <FeedbackButton
                        onClick={async () => {
                          await Promise.all(missing.map(quickAddToShopping));
                        }}
                        doneLabel="已加采购"
                        toastMessage={`已将缺少的 ${missing.length} 样食材加入采购清单`}
                        className="text-[11px] px-2.5 py-1 rounded-full bg-[#FF6B35] text-white font-semibold"
                        doneClassName="text-[11px] px-2.5 py-1 rounded-full bg-[#34C759] text-white font-semibold"
                      >
                        + 缺料加购
                      </FeedbackButton>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => setCookingRecipe(rcp)}
                    className="tap-feedback px-3.5 py-1.5 rounded-full bg-[#FA114F] text-white text-[12px] font-semibold shrink-0"
                  >
                    做这道菜
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {cookingRecipe && (
          <QuickLogModal
            open={Boolean(cookingRecipe)}
            onClose={() => setCookingRecipe(null)}
            date={selectedDate}
            initialMode="recipe"
            initialRecipe={cookingRecipe}
            foodItems={foodItems}
            batches={batches}
            recipes={recipes}
            dietLogs={dietLogs}
          />
        )}

        <BottomSheet
          open={recipeModalOpen}
          onClose={() => setRecipeModalOpen(false)}
          title={editingRecipeId ? '编辑食谱' : '新建常用食谱'}
        >
          <form onSubmit={handleSaveRecipe} className="space-y-3 pb-4">
            <div className="apple-card p-3.5 space-y-2.5">
              <input
                type="text"
                required
                value={rcpName}
                onChange={(e) => setRcpName(e.target.value)}
                placeholder="食谱名称（如：番茄炒蛋）"
                className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2.5 text-[15px] font-medium outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
              />
              <div className="flex items-center justify-between text-[13px]">
                <span className="text-[#1C1C1E]/80 dark:text-white/85">默认制作份数</span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setRcpServings(Math.max(1, rcpServings - 1))}
                    className="tap-feedback w-7 h-7 rounded-full bg-[#F7F5F2] dark:bg-white/12 font-bold text-[#1C1C1E] dark:text-white"
                  >
                    -
                  </button>
                  <span className="font-bold tabular-nums text-[#1C1C1E] dark:text-white">
                    {rcpServings} 份
                  </span>
                  <button
                    type="button"
                    onClick={() => setRcpServings(rcpServings + 1)}
                    className="tap-feedback w-7 h-7 rounded-full bg-[#F7F5F2] dark:bg-white/12 font-bold text-[#1C1C1E] dark:text-white"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            <div className="apple-card p-3.5 space-y-2.5">
              <div className="text-[12px] font-semibold text-[#1C1C1E] dark:text-white">
                已选食材与默认量
              </div>
              {rcpItems.map((row, idx) => {
                const f = itemMap.get(row.foodItemId);
                if (!f) return null;
                return (
                  <div key={idx} className="flex items-center justify-between gap-2 text-[13px]">
                    <span className="truncate text-[#1C1C1E] dark:text-white">{f.name}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <input
                        type="number"
                        step="0.5"
                        value={row.defaultQty}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value) || 0;
                          setRcpItems((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, defaultQty: v } : x))
                          );
                        }}
                        className="w-16 text-right rounded-lg bg-[#F7F5F2] dark:bg-black/40 px-2 py-1 tabular-nums text-[#1C1C1E] dark:text-white"
                      />
                      <span className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">{f.unit}</span>
                      <button
                        type="button"
                        onClick={() => setRcpItems((prev) => prev.filter((_, i) => i !== idx))}
                        className="tap-feedback text-[#FF3B30]"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              <input
                type="text"
                value={rcpSearch}
                onChange={(e) => setRcpSearch(e.target.value)}
                placeholder="搜食材库添加主料或调料..."
                className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[13px] outline-none text-[#1C1C1E] dark:text-white"
              />
              <div className="flex flex-wrap gap-1.5">
                {activeFoods
                  .filter((f) => matchesFoodQuery(f, rcpSearch))
                  .slice(0, 12)
                  .map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      onClick={() => {
                        setRcpItems((prev) => [
                          ...prev,
                          {
                            foodItemId: cand.id,
                            defaultQty:
                              cand.unit === '个' ? 2 : cand.itemRole === 'condiment' ? 10 : 150,
                          },
                        ]);
                        setRcpSearch('');
                      }}
                      className="tap-feedback px-2.5 py-1 rounded-xl bg-[#F7F5F2] dark:bg-white/[0.1] text-[12px] font-medium text-[#1C1C1E] dark:text-white"
                    >
                      + {cand.name}
                    </button>
                  ))}
              </div>
            </div>

            <button
              type="submit"
              disabled={!rcpName.trim() || rcpItems.length === 0}
              className="tap-feedback w-full py-3.5 rounded-2xl bg-[#FA114F] text-white text-[15px] font-semibold disabled:opacity-40"
            >
              {editingRecipeId ? '保存食谱修改' : '保存食谱模板'}
            </button>
          </form>
        </BottomSheet>
      </div>
    );
  }

  // === SUB-VIEW: CATEGORY DETAIL OR ARCHIVE ===
  if (activeCategoryView || showArchiveView) {
    const cat = DEFAULT_CATEGORIES.find((c) => c.id === activeCategoryView);
    const list = showArchiveView
      ? archivedFoods.map((item) => ({
          item,
          summary: getItemStockSummary(batches, item.id),
          runway: null,
          isLow: false,
          soonestExpiry: null,
        }))
      : enrichedFoods.filter((e) => e.item.categoryId === activeCategoryView);

    return (
      <div className="space-y-3.5 pb-6">
        <header className="pt-2 flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setActiveCategoryView(null);
              setShowArchiveView(false);
            }}
            className="tap-feedback flex items-center gap-0.5 text-[15px] font-semibold text-[#FA114F]"
          >
            <ChevronLeft className="w-5 h-5" /> 食材库
          </button>
          <h1 className="text-[17px] font-bold text-[#1C1C1E] dark:text-white">
            {showArchiveView ? '已归档记忆库' : cat?.name}
          </h1>
          {!showArchiveView ? (
            <button
              type="button"
              onClick={() => {
                setEditingFood(null);
                setFormOpen(true);
              }}
              className="tap-feedback h-8 px-3 rounded-full bg-[#FA114F] text-white text-[13px] font-semibold inline-flex items-center justify-center leading-none"
            >
              <span className="leading-none -translate-y-[0.5px]">+ 添加</span>
            </button>
          ) : (
            <div className="w-12" />
          )}
        </header>

        {list.length === 0 ? (
          <div className="apple-card p-6 text-center text-[13px] text-[#1C1C1E]/75 dark:text-white/80">
            该分类下还没有食材
          </div>
        ) : (
          <div className="space-y-2.5">
            {list.map(({ item, summary, runway, isLow, soonestExpiry }) => {
              const pct =
                summary.initialTotalQty > 0
                  ? Math.min(100, (summary.remainingQty / summary.initialTotalQty) * 100)
                  : 0;
              const pricePerUnit = item.basisMode === 'per100' ? 100 : 1;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setDetailFoodId(item.id)}
                  className="tap-feedback w-full apple-card p-3.5 text-left space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[15px] font-semibold flex items-center gap-1.5 flex-wrap text-[#1C1C1E] dark:text-white">
                        <span>{item.name}</span>
                        {item.nutritionPending && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#FF6B35]/15 text-[#FF6B35]">
                            待补营养表
                          </span>
                        )}
                        {soonestExpiry && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#FF3B30]/15 text-[#FF3B30]">
                            临期 {soonestExpiry.slice(5)}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums mt-0.5">
                        {item.nutrition.kcal} kcal · 蛋白 {item.nutrition.protein}g · 现批 ¥
                        {round1(summary.currentUnitPrice * pricePerUnit)}/{pricePerUnit}
                        {item.unit}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div
                        className={`text-[15px] font-bold font-rounded tabular-nums ${
                          isLow ? 'text-[#FF6B35]' : 'text-[#1C1C1E] dark:text-white'
                        }`}
                      >
                        {summary.remainingQty} {item.unit}
                      </div>
                      {runway !== null && (
                        <div className="text-[10px] text-[#1C1C1E]/70 dark:text-white/75">
                          预计够 {runway} 天
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="h-2 rounded-full bg-black/[0.06] dark:bg-white/[0.1] overflow-hidden">
                    <div
                      className="h-full rounded-full spring-morph"
                      style={{
                        width: `${pct}%`,
                        backgroundColor: isLow ? '#FF6B35' : '#34C759',
                      }}
                    />
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {formOpen && (
          <FoodFormModal
            open={formOpen}
            onClose={() => {
              setFormOpen(false);
              setEditingFood(null);
            }}
            editingItem={editingFood}
            existingItems={foodItems}
            defaultCategoryId={activeCategoryView ?? undefined}
          />
        )}

        <FoodDetailModal
          open={Boolean(detailFood)}
          onClose={() => setDetailFoodId(null)}
          item={detailFood}
          batches={batches}
          logs={dietLogs}
          stockAdjustments={stockAdjustments}
          onEditFood={(it) => {
            setDetailFoodId(null);
            setEditingFood(it);
            setFormOpen(true);
          }}
        />
      </div>
    );
  }

  // === MAIN VIEW: APPLE HEALTH GALLERY ===
  const galleryCategories = DEFAULT_CATEGORIES.filter((c) => {
    if (c.isCondimentZone) return false;
    if (c.hideWhenEmpty) {
      return enrichedFoods.some((e) => e.item.categoryId === c.id);
    }
    return true;
  });

  const condimentItems = enrichedFoods.filter((e) => e.item.categoryId === 'condiments');

  return (
    <div className="space-y-4 pb-6">
      {/* Large Header */}
      <header className="pt-2 flex items-center justify-between">
        <h1 className="text-[30px] font-bold tracking-tight leading-tight text-[#1C1C1E] dark:text-white">
          食材库
        </h1>
        <button
          type="button"
          onClick={() => {
            setEditingFood(null);
            setFormOpen(true);
          }}
          className="tap-feedback h-9 px-3.5 rounded-full bg-[#FA114F] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-1 leading-none shadow-sm shadow-[#FA114F]/25"
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span className="leading-none -translate-y-[0.5px]">添加食材</span>
        </button>
      </header>

      {/* Search Bar (Liquid Glass) */}
      <div className="relative">
        <Search className="w-4 h-4 text-[#1C1C1E]/60 dark:text-white/70 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="搜索食材名称、拼音或条形码..."
          className="liquid-glass-pill w-full rounded-2xl pl-9 pr-4 py-2.5 text-[14px] outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white placeholder:text-[#1C1C1E]/55 dark:placeholder:text-white/60"
        />
      </div>

      {search.trim() ? (
        <div className="apple-card divide-y divide-black/[0.05] dark:divide-white/[0.08]">
          {searchResults.length === 0 ? (
            <div className="p-6 text-center text-[13px] text-[#1C1C1E]/75 dark:text-white/80">
              未找到匹配食材
            </div>
          ) : (
            searchResults.map(({ item, summary }) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setDetailFoodId(item.id)}
                className="tap-feedback w-full px-4 py-3 flex items-center justify-between text-left"
              >
                <div>
                  <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">
                    {item.name}
                  </div>
                  <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">
                    {item.nutrition.kcal} kcal · 蛋白 {item.nutrition.protein}g
                  </div>
                </div>
                <span className="text-[14px] font-bold tabular-nums text-[#FA114F]">
                  {summary.remainingQty} {item.unit}
                </span>
              </button>
            ))
          )}
        </div>
      ) : (
        <>
          {/* Top 3-Tile Apple Summary Strip */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="apple-card p-3">
              <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">库存总值</div>
              <div className="text-[18px] font-bold font-rounded tabular-nums mt-0.5 text-[#34C759]">
                ¥{totalInventoryValue}
              </div>
            </div>
            <div className="apple-card p-3">
              <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">即将见底</div>
              <div
                className={`text-[18px] font-bold font-rounded tabular-nums mt-0.5 ${
                  lowStockFoods.length > 0 ? 'text-[#FF6B35]' : 'text-[#1C1C1E] dark:text-white'
                }`}
              >
                {lowStockFoods.length} 项
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowRecipesView(true)}
              className="tap-feedback apple-card p-3 text-left"
            >
              <div className="text-[11px] text-[#1C1C1E] dark:text-white font-semibold leading-none">
                我的食谱
              </div>
              <div className="text-[18px] font-bold font-rounded tabular-nums mt-1 text-[#1C1C1E] dark:text-white">
                {recipes.length} 道
              </div>
            </button>
          </div>

          {/* Pending Nutrition Prompt */}
          {pendingNutritionFoods.length > 0 && (
            <div className="apple-card p-3.5 space-y-2 border border-[#FFB300]/35">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
                  待补充营养表（{pendingNutritionFoods.length} 项）
                </span>
                <span className="text-[11px] text-[#FFB300] font-semibold">点击快速补录</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {pendingNutritionFoods.slice(0, 5).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => {
                      setEditingFood(f);
                      setFormOpen(true);
                    }}
                    className="tap-feedback px-2.5 py-1 rounded-full bg-[#FFB300]/15 text-[#FFB300] text-[12px] font-semibold"
                  >
                    补录：{f.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Expiring Soon Alert (Within 3 Days) */}
          {expiringFoods.length > 0 && (
            <section className="space-y-2">
              <div className="px-1 text-[13px] font-bold text-[#FF3B30]">
                临期提醒 · 3 天内到期生鲜
              </div>
              <div className="apple-card divide-y divide-black/[0.05] dark:divide-white/[0.08]">
                {expiringFoods.slice(0, 3).map(({ item, summary, soonestExpiry }) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDetailFoodId(item.id)}
                    className="tap-feedback w-full p-3.5 flex items-center justify-between text-left"
                  >
                    <div className="min-w-0">
                      <div className="text-[14px] font-semibold truncate text-[#1C1C1E] dark:text-white">
                        {item.name}
                      </div>
                      <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
                        剩 {summary.remainingQty} {item.unit} · 赏味截止 {soonestExpiry}
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] px-2.5 py-1 rounded-full bg-[#FF3B30]/15 text-[#FF3B30] font-semibold">
                      优先吃掉
                    </span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {/* Pinned Low-Stock Highlights */}
          {lowStockFoods.length > 0 && (
            <section className="space-y-2">
              <div className="px-1 flex items-center justify-between">
                <span className="text-[13px] font-bold text-[#1C1C1E] dark:text-white">
                  重点关注 · 库存偏低 / 即将见底
                </span>
                <span className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75">
                  点食材可改阈值或关闭
                </span>
              </div>
              <div className="apple-card divide-y divide-black/[0.05] dark:divide-white/[0.08]">
                {lowStockFoods.slice(0, 3).map(({ item, summary, runway }) => {
                  const pct =
                    summary.initialTotalQty > 0
                      ? Math.min(100, (summary.remainingQty / summary.initialTotalQty) * 100)
                      : 0;
                  return (
                    <div key={item.id} className="p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setDetailFoodId(item.id)}
                          className="tap-feedback text-left min-w-0"
                        >
                          <div className="text-[14px] font-semibold truncate text-[#1C1C1E] dark:text-white">
                            {item.name}
                          </div>
                          <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
                            剩 {summary.remainingQty} {item.unit}
                            {runway !== null
                              ? ` · 预计够 ${runway} 天`
                              : ` · 低于警戒线 ${item.lowStockThreshold}`}
                          </div>
                        </button>
                        <FeedbackButton
                          onClick={async () => {
                            const res = await quickAddToShopping(item);
                            showToast(
                              res.merged
                                ? `已在采购清单累加「${item.name}」`
                                : `已将「${item.name}」加入待采购清单`
                            );
                          }}
                          doneLabel="已加入"
                          className="shrink-0 h-8 px-3 rounded-full bg-[#FF6B35] text-white text-[12px] font-semibold inline-flex items-center justify-center leading-none"
                          doneClassName="shrink-0 h-8 px-3 rounded-full bg-[#34C759] text-white text-[12px] font-semibold inline-flex items-center justify-center leading-none"
                        >
                          <span className="leading-none -translate-y-[0.5px]">+ 加采购</span>
                        </FeedbackButton>
                      </div>
                      <div className="h-2 rounded-full bg-[#FF6B35]/15 overflow-hidden">
                        <div
                          className="h-full rounded-full bg-[#FF6B35] spring-morph"
                          style={{ width: `${Math.max(5, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* 2-Column Apple Health Category Gallery */}
          <section className="space-y-2">
            <h2 className="text-[15px] font-bold px-1 text-[#1C1C1E] dark:text-white">按品类浏览</h2>
            <div className="grid grid-cols-2 gap-3">
              {galleryCategories.map((cat) => {
                const itemsInCat = enrichedFoods.filter((e) => e.item.categoryId === cat.id);
                const lowCount = itemsInCat.filter((e) => e.isLow).length;
                const val = round1(itemsInCat.reduce((s, e) => s + e.summary.stockValue, 0));

                return (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setActiveCategoryView(cat.id)}
                    className="tap-feedback apple-card p-3.5 text-left flex flex-col justify-between min-h-[100px]"
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="w-3 h-3 rounded-full"
                        style={{ backgroundColor: cat.color }}
                      />
                      {lowCount > 0 && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full bg-[#FF6B35]/15 text-[#FF6B35]">
                          {lowCount} 预警
                        </span>
                      )}
                    </div>
                    <div className="mt-3">
                      <div className="text-[15px] font-semibold text-[#1C1C1E] dark:text-white">
                        {cat.name}
                      </div>
                      <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums mt-0.5">
                        {itemsInCat.length} 种在库 · ¥{val}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Dedicated Bottom Zones */}
          <section className="apple-card divide-y divide-black/[0.05] dark:divide-white/[0.08] overflow-hidden">
            <button
              type="button"
              onClick={() => setActiveCategoryView('condiments')}
              className="tap-feedback w-full px-4 py-3.5 flex items-center justify-between text-left"
            >
              <div>
                <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">
                  调味品区（量具换算 · 差重量化）
                </div>
                <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums mt-0.5">
                  {condimentItems.length} 瓶在用 · 支持 FIFO 扣减与空瓶校准
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#1C1C1E]/60 dark:text-white/75 shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => setShowArchiveView(true)}
              className="tap-feedback w-full px-4 py-3.5 flex items-center justify-between text-left"
            >
              <div>
                <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">
                  已归档记忆库
                </div>
                <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mt-0.5">
                  {archivedFoods.length} 款历史单品（营养表永久保留，随时一键复购）
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#1C1C1E]/60 dark:text-white/75 shrink-0" />
            </button>
          </section>
        </>
      )}

      {formOpen && (
        <FoodFormModal
          open={formOpen}
          onClose={() => {
            setFormOpen(false);
            setEditingFood(null);
          }}
          editingItem={editingFood}
          existingItems={foodItems}
        />
      )}

      <FoodDetailModal
        open={Boolean(detailFood)}
        onClose={() => setDetailFoodId(null)}
        item={detailFood}
        batches={batches}
        logs={dietLogs}
        stockAdjustments={stockAdjustments}
        onEditFood={(it) => {
          setDetailFoodId(null);
          setEditingFood(it);
          setFormOpen(true);
        }}
      />
    </div>
  );
};
