import React, { useMemo, useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import { guessCategoryByName } from '../config/categories';
import { checkoutShoppingItems } from '../db/actions';
import { createId, db, todayISO } from '../db/database';
import type { FoodItem, FoodUnit, ShoppingItem, StockBatch } from '../db/schema';
import { round1 } from '../engine/nutrition';
import { matchesFoodQuery } from '../engine/search';
import { BottomSheet } from '../components/BottomSheet';
import { useToast } from '../components/ToastContext';

interface ShoppingPageProps {
  shoppingItems: ShoppingItem[];
  foodItems: FoodItem[];
  batches: StockBatch[];
}

export const ShoppingPage: React.FC<ShoppingPageProps> = ({
  shoppingItems,
  foodItems,
  batches,
}) => {
  const { showToast } = useToast();
  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState('');
  const [selectedFoodId, setSelectedFoodId] = useState<string | undefined>(undefined);
  const [plannedQty, setPlannedQty] = useState('500');
  const [unit, setUnit] = useState<FoodUnit>('g');
  const [estPrice, setEstPrice] = useState('');

  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [checkoutDrafts, setCheckoutDrafts] = useState<
    Array<ShoppingItem & { actualQty: number; actualPrice: number }>
  >([]);

  const checkedItems = useMemo(() => shoppingItems.filter((i) => i.checked), [shoppingItems]);
  const totalExpected = useMemo(
    () => round1(shoppingItems.reduce((s, i) => s + (i.estimatedTotalPrice || 0), 0)),
    [shoppingItems]
  );
  const checkedExpected = useMemo(
    () => round1(checkedItems.reduce((s, i) => s + (i.estimatedTotalPrice || 0), 0)),
    [checkedItems]
  );

  const thisMonthSpent = useMemo(() => {
    const prefix = todayISO().slice(0, 7);
    return round1(
      batches
        .filter((b) => b.purchaseDate.startsWith(prefix))
        .reduce((s, b) => s + b.totalPrice, 0)
    );
  }, [batches]);

  const matchingExisting = useMemo(() => {
    if (!name.trim()) return [];
    return foodItems.filter((f) => matchesFoodQuery(f, name)).slice(0, 5);
  }, [foodItems, name]);

  const pickExistingFood = (f: FoodItem) => {
    setSelectedFoodId(f.id);
    setName(f.name);
    setUnit(f.unit);
    const lastBatch = batches
      .filter((b) => b.foodItemId === f.id)
      .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate))[0];
    if (lastBatch) {
      setPlannedQty(String(lastBatch.initialQty));
      setEstPrice(String(lastBatch.totalPrice));
    }
  };

  const handleAddItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const guessed = guessCategoryByName(name);
    const existing = selectedFoodId ? foodItems.find((f) => f.id === selectedFoodId) : undefined;

    await db.shoppingItems.put({
      id: createId('shop'),
      foodItemId: existing?.id,
      name: name.trim(),
      categoryId: existing?.categoryId ?? guessed.categoryId,
      plannedQty: parseFloat(plannedQty) || 1,
      unit: existing?.unit ?? unit,
      estimatedTotalPrice: parseFloat(estPrice) || 0,
      checked: false,
      createdAt: new Date().toISOString(),
    });
    showToast(`已添加「${name.trim()}」到待采购清单`);
    setName('');
    setSelectedFoodId(undefined);
    setPlannedQty('500');
    setEstPrice('');
    setAddOpen(false);
  };

  const openCheckout = () => {
    setCheckoutDrafts(
      checkedItems.map((i) => ({
        ...i,
        actualQty: i.plannedQty,
        actualPrice: i.estimatedTotalPrice,
      }))
    );
    setCheckoutOpen(true);
  };

  const confirmCheckout = async () => {
    const count = checkoutDrafts.length;
    await checkoutShoppingItems(checkoutDrafts);
    setCheckoutOpen(false);
    showToast(`已将 ${count} 项食材按独立批次入库`);
  };

  return (
    <div className="space-y-4 pb-6">
      <header className="pt-2 flex items-center justify-between">
        <h1 className="text-[30px] font-bold tracking-tight leading-tight">采购</h1>
        <button
          type="button"
          onClick={() => setAddOpen(true)}
          className="tap-feedback h-9 px-3.5 rounded-full bg-[#FA114F] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-1 leading-none shadow-sm shadow-[#FA114F]/25"
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span className="leading-none -translate-y-[0.5px]">加入想买的</span>
        </button>
      </header>

      {/* Budget Expectation Hero Card */}
      <div className="apple-card p-4 space-y-2">
        <div className="flex items-center justify-between text-[12px] text-[#1C1C1E]/75 dark:text-white/80">
          <span className="font-semibold text-[13px] text-[#1C1C1E] dark:text-white leading-none">
            本次采购成本期望
          </span>
          <span className="tabular-nums">
            共 {shoppingItems.length} 项 · 已勾 {checkedItems.length} 项
          </span>
        </div>
        <div className="flex items-baseline gap-1">
          <span className="text-[16px] font-semibold text-[#8E8E93]">¥</span>
          <span className="text-[32px] font-bold font-rounded tabular-nums leading-none">
            {totalExpected.toFixed(1)}
          </span>
          {checkedItems.length > 0 && checkedItems.length < shoppingItems.length && (
            <span className="text-[12px] text-[#34C759] font-semibold ml-2 tabular-nums">
              已勾 ¥{checkedExpected.toFixed(1)}
            </span>
          )}
        </div>
        <p className="text-[12px] text-[#8E8E93] tabular-nums">
          本月已采买 ¥{thisMonthSpent.toFixed(1)} + 本次预期 ≈{' '}
          <strong className="text-[#1C1C1E] dark:text-white">
            ¥{round1(thisMonthSpent + totalExpected).toFixed(1)}
          </strong>
        </p>
      </div>

      {/* Shopping Items List */}
      {shoppingItems.length === 0 ? (
        <div className="apple-card p-8 text-center space-y-2">
          <p className="text-[14px] text-[#8E8E93]">待采购清单是空的</p>
          <p className="text-[12px] text-[#8E8E93]/80">
            你可以从「食材库」一键转入快见底的食材，或点右上角随时自由添加想买的东西并估算价格。
          </p>
        </div>
      ) : (
        <div className="apple-card divide-y divide-black/[0.05] dark:divide-white/[0.06]">
          {shoppingItems.map((si) => (
            <div key={si.id} className="p-3.5 flex items-center gap-3">
              <button
                type="button"
                onClick={() => db.shoppingItems.update(si.id, { checked: !si.checked })}
                className={`tap-feedback w-6 h-6 rounded-full border-2 flex items-center justify-center shrink-0 ${
                  si.checked
                    ? 'bg-[#34C759] border-[#34C759] text-white animate-pop'
                    : 'border-[#8E8E93]/40'
                }`}
              >
                {si.checked && <Check className="w-3.5 h-3.5 stroke-[3]" />}
              </button>

              <div className="flex-1 min-w-0">
                <div
                  className={`text-[15px] font-medium truncate ${
                    si.checked ? 'line-through text-[#8E8E93]' : ''
                  }`}
                >
                  {si.name}
                  {!si.foodItemId && (
                    <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded-md bg-[#FF6B35]/12 text-[#FF6B35] no-underline inline-block">
                      新食材
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-1 text-[12px] text-[#8E8E93] tabular-nums">
                  <span>
                    计划 {si.plannedQty} {si.unit}
                  </span>
                  <span>·</span>
                  <label className="inline-flex items-center gap-1">
                    <span>预期 ¥</span>
                    <input
                      type="number"
                      step="0.5"
                      value={si.estimatedTotalPrice || ''}
                      onChange={(e) =>
                        db.shoppingItems.update(si.id, {
                          estimatedTotalPrice: parseFloat(e.target.value) || 0,
                        })
                      }
                      placeholder="0"
                      className="w-16 rounded-lg bg-[#F7F5F2] dark:bg-black/40 px-1.5 py-0.5 text-[12px] font-semibold text-[#1C1C1E] dark:text-white tabular-nums outline-none"
                    />
                  </label>
                </div>
              </div>

              <button
                type="button"
                onClick={async () => {
                  await db.shoppingItems.delete(si.id);
                  showToast(`已移出「${si.name}」`, 'danger');
                }}
                className="tap-feedback p-1.5 text-[#8E8E93] hover:text-[#FF3B30]"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}

      {checkedItems.length > 0 && (
        <button
          type="button"
          onClick={openCheckout}
          className="tap-feedback w-full py-3.5 rounded-2xl bg-[#34C759] text-white text-[15px] font-semibold shadow-lg shadow-[#34C759]/25"
        >
          确认已勾选 {checkedItems.length} 项并一键入库（预计 ¥{checkedExpected.toFixed(1)}）
        </button>
      )}

      <BottomSheet open={addOpen} onClose={() => setAddOpen(false)} title="加入待采购清单">
        <form onSubmit={handleAddItem} className="space-y-3 pb-4">
          <div className="apple-card p-3.5 space-y-2.5">
            <div>
              <label className="block text-[12px] text-[#8E8E93] mb-1">食材名称（支持搜老食材或自由填新食材）</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setSelectedFoodId(undefined);
                }}
                placeholder="例如：三元纯牛奶 / 西兰花 / 三文鱼"
                className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2.5 text-[14px] outline-none focus:ring-2 focus:ring-[#FA114F]"
              />
              {matchingExisting.length > 0 && !selectedFoodId && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {matchingExisting.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => pickExistingFood(f)}
                      className="tap-feedback text-[11px] px-2.5 py-1 rounded-full bg-[#FA114F]/12 text-[#FA114F] font-semibold"
                    >
                      关联已有：{f.name}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">计划买多少</label>
                <input
                  type="number"
                  step="0.1"
                  value={plannedQty}
                  onChange={(e) => setPlannedQty(e.target.value)}
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-2 text-[14px] tabular-nums outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">单位</label>
                <select
                  value={unit}
                  onChange={(e) => setUnit(e.target.value as FoodUnit)}
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-2 text-[14px] outline-none"
                >
                  {(['g', 'ml', '个', '袋', '勺', '粒'] as FoodUnit[]).map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">预期总价 (¥)</label>
                <input
                  type="number"
                  step="0.5"
                  value={estPrice}
                  onChange={(e) => setEstPrice(e.target.value)}
                  placeholder="0"
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-2 text-[14px] tabular-nums outline-none"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            className="tap-feedback w-full py-3.5 rounded-2xl bg-[#FA114F] text-white text-[15px] font-semibold"
          >
            加入清单
          </button>
        </form>
      </BottomSheet>

      <BottomSheet
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        title="核对实付金额并一键入库"
        subtitle="按小票微调实际购入量与价格，每项将作为独立 FIFO 批次入库"
      >
        <div className="space-y-3 pb-4">
          <div className="apple-card divide-y divide-black/[0.05] dark:divide-white/[0.06]">
            {checkoutDrafts.map((d, idx) => (
              <div key={d.id} className="p-3 space-y-2">
                <div className="text-[14px] font-semibold">{d.name}</div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] text-[#8E8E93]">实买数量 ({d.unit})</label>
                    <input
                      type="number"
                      step="0.1"
                      value={d.actualQty}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value) || 0;
                        setCheckoutDrafts((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, actualQty: v } : x))
                        );
                      }}
                      className="w-full rounded-lg bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-1.5 text-[13px] tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] text-[#8E8E93]">实付总价 (¥)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={d.actualPrice}
                      onChange={(e) => {
                        const v = parseFloat(e.target.value) || 0;
                        setCheckoutDrafts((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, actualPrice: v } : x))
                        );
                      }}
                      className="w-full rounded-lg bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-1.5 text-[13px] tabular-nums"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={confirmCheckout}
            className="tap-feedback w-full py-3.5 rounded-2xl bg-[#34C759] text-white text-[15px] font-semibold"
          >
            确认入库（合计 ¥
            {round1(checkoutDrafts.reduce((s, x) => s + x.actualPrice, 0)).toFixed(2)}）
          </button>
        </div>
      </BottomSheet>
    </div>
  );
};
