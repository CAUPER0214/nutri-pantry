import React, { useMemo, useState } from 'react';
import { Archive, Edit3, Plus, RotateCcw, ShoppingCart, Sliders } from 'lucide-react';
import { addStockBatch, adjustItemStock, updateStockBatchWithCascade } from '../db/actions';
import { createId, db, todayISO } from '../db/database';
import type { DietLog, FoodItem, StockBatch } from '../db/schema';
import { estimateRunwayDays, getItemStockSummary } from '../engine/fifo';
import { round2 } from '../engine/nutrition';
import { BottomSheet } from './BottomSheet';
import { useToast } from './ToastContext';

interface FoodDetailModalProps {
  open: boolean;
  onClose: () => void;
  item: FoodItem | null;
  batches: StockBatch[];
  logs: DietLog[];
  onEditFood: (item: FoodItem) => void;
}

export const FoodDetailModal: React.FC<FoodDetailModalProps> = ({
  open,
  onClose,
  item,
  batches,
  logs,
  onEditFood,
}) => {
  const { showToast } = useToast();
  const [showRestock, setShowRestock] = useState(false);
  const [restockQty, setRestockQty] = useState('');
  const [restockPrice, setRestockPrice] = useState('');
  const [restockDate, setRestockDate] = useState(todayISO());

  const [showAdjust, setShowAdjust] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState('');
  const [adjustReason, setAdjustReason] = useState<'audit' | 'spoilage' | 'bone_peel' | 'bottle_empty'>('audit');

  const [editingBatch, setEditingBatch] = useState<StockBatch | null>(null);
  const [ebQty, setEbQty] = useState('');
  const [ebRem, setEbRem] = useState('');
  const [ebPrice, setEbPrice] = useState('');
  const [ebDate, setEbDate] = useState('');

  const itemBatches = useMemo(() => {
    if (!item) return [];
    return batches
      .filter((b) => b.foodItemId === item.id)
      .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate));
  }, [batches, item]);

  const summary = useMemo(
    () => (item ? getItemStockSummary(batches, item.id) : null),
    [batches, item]
  );

  const runway = useMemo(
    () =>
      item && summary
        ? estimateRunwayDays(summary.remainingQty, logs, item.id, todayISO())
        : null,
    [item, summary, logs]
  );

  if (!item || !summary) return null;

  // Price history sparkline data (oldest -> newest)
  const pricePoints = [...itemBatches].reverse().slice(-8);
  const minP = pricePoints.length ? Math.min(...pricePoints.map((b) => b.unitPrice)) : 0;
  const maxP = pricePoints.length ? Math.max(...pricePoints.map((b) => b.unitPrice)) : 1;

  const handleRestock = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = parseFloat(restockQty);
    const p = parseFloat(restockPrice) || 0;
    if (!q || q <= 0) return;
    await addStockBatch({
      foodItemId: item.id,
      purchaseDate: restockDate,
      initialQty: q,
      totalPrice: p,
    });
    showToast(`「${item.name}」已补货入库 ${q}${item.unit}`);
    setRestockQty('');
    setRestockPrice('');
    setShowRestock(false);
  };

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = adjustReason === 'bottle_empty' ? 0 : parseFloat(adjustTarget);
    if (!Number.isFinite(t) || t < 0) return;
    await adjustItemStock({
      foodItemId: item.id,
      targetRemainingQty: t,
      reason: adjustReason,
    });
    setShowAdjust(false);
  };

  const handleSaveBatchEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBatch) return;
    await updateStockBatchWithCascade(editingBatch.id, {
      initialQty: parseFloat(ebQty) || editingBatch.initialQty,
      remainingQty: parseFloat(ebRem) || 0,
      totalPrice: parseFloat(ebPrice) || 0,
      purchaseDate: ebDate || editingBatch.purchaseDate,
    });
    setEditingBatch(null);
  };

  const handleAddToShopping = async () => {
    const lastBatch = itemBatches[0];
    await db.shoppingItems.put({
      id: createId('shop'),
      foodItemId: item.id,
      name: item.name,
      categoryId: item.categoryId,
      plannedQty: lastBatch?.initialQty ?? (item.unit === '个' ? 15 : 500),
      unit: item.unit,
      estimatedTotalPrice: lastBatch?.totalPrice ?? 0,
      checked: false,
      createdAt: new Date().toISOString(),
    });
    showToast(`已将「${item.name}」加入待采购清单`);
    onClose();
  };

  const handleToggleArchive = async () => {
    await db.foodItems.update(item.id, {
      isArchived: !item.isArchived,
      updatedAt: new Date().toISOString(),
    });
    onClose();
  };

  const priceDisplayUnit = item.basisMode === 'per100' ? 100 : 1;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={item.name}
      subtitle={`剩余 ${summary.remainingQty} ${item.unit}${runway !== null ? ` · 预计可用 ${runway} 天` : ''}`}
      headerRight={
        <button
          type="button"
          onClick={() => onEditFood(item)}
          className="px-2.5 py-1 rounded-full bg-[#FA114F]/12 text-[#FA114F] text-[12px] font-medium flex items-center gap-1"
        >
          <Edit3 className="w-3.5 h-3.5" /> 改营养表
        </button>
      }
    >
      <div className="space-y-3.5 pb-4">
        {/* Top Action Pills */}
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => {
              setShowRestock((v) => !v);
              setShowAdjust(false);
            }}
            className="py-2.5 rounded-2xl bg-[#34C759] text-white text-[13px] font-semibold flex items-center justify-center gap-1"
          >
            <Plus className="w-4 h-4" /> 复购补货
          </button>
          <button
            type="button"
            onClick={() => {
              setAdjustTarget(String(summary.remainingQty));
              setShowAdjust((v) => !v);
              setShowRestock(false);
            }}
            className="py-2.5 rounded-2xl bg-white dark:bg-[#2C2C2E] text-[13px] font-medium flex items-center justify-center gap-1"
          >
            <Sliders className="w-3.5 h-3.5 text-[#FF9500]" /> 盘点/空瓶
          </button>
          <button
            type="button"
            onClick={handleAddToShopping}
            className="py-2.5 rounded-2xl bg-white dark:bg-[#2C2C2E] text-[13px] font-medium flex items-center justify-center gap-1"
          >
            <ShoppingCart className="w-3.5 h-3.5 text-[#FA114F]" /> 加采购
          </button>
        </div>

        {/* Restock Form */}
        {showRestock && (
          <form onSubmit={handleRestock} className="apple-card p-3.5 space-y-2.5 border border-[#34C759]/40">
            <div className="text-[13px] font-semibold text-[#34C759]">新增采购批次（FIFO 独立计价）</div>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.1"
                required
                value={restockQty}
                onChange={(e) => setRestockQty(e.target.value)}
                placeholder={`本次购入量 (${item.unit})`}
                className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none"
              />
              <input
                type="number"
                step="0.01"
                required
                value={restockPrice}
                onChange={(e) => setRestockPrice(e.target.value)}
                placeholder="本次总价 (¥)"
                className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none"
              />
            </div>
            <div className="flex items-center gap-2">
              <input
                type="date"
                value={restockDate}
                onChange={(e) => setRestockDate(e.target.value)}
                className="flex-1 rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] outline-none"
              />
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#34C759] text-white text-[13px] font-semibold"
              >
                入库
              </button>
            </div>
          </form>
        )}

        {/* Stock Calibration / Empty Bottle Form */}
        {showAdjust && (
          <form onSubmit={handleAdjust} className="apple-card p-3.5 space-y-2.5 border border-[#FF9500]/40">
            <div className="text-[13px] font-semibold text-[#FF9500]">库存盘点校准 / 空瓶误差归零</div>
            <div className="grid grid-cols-2 gap-1.5 text-[12px]">
              {[
                { id: 'audit', label: '实际称重校准' },
                { id: 'bottle_empty', label: '空瓶归零核销' },
                { id: 'spoilage', label: '变质/报废损耗' },
                { id: 'bone_peel', label: '去骨去皮损耗' },
              ].map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setAdjustReason(r.id as typeof adjustReason);
                    if (r.id === 'bottle_empty') setAdjustTarget('0');
                  }}
                  className={`py-1.5 px-2 rounded-xl font-medium ${
                    adjustReason === r.id
                      ? 'bg-[#FF9500] text-white'
                      : 'bg-[#F2F2F7] dark:bg-white/[0.08]'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            {adjustReason !== 'bottle_empty' && (
              <div className="flex items-center gap-2">
                <span className="text-[12px] text-[#8E8E93]">当前实际剩余：</span>
                <input
                  type="number"
                  step="0.1"
                  value={adjustTarget}
                  onChange={(e) => setAdjustTarget(e.target.value)}
                  className="flex-1 rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none"
                />
                <span className="text-[12px] text-[#8E8E93]">{item.unit}</span>
              </div>
            )}
            <button
              type="submit"
              className="w-full py-2 rounded-xl bg-[#FF9500] text-white text-[13px] font-semibold"
            >
              确认校准
            </button>
          </form>
        )}

        {/* Nutrition Snapshot Card */}
        <div className="apple-card p-3.5">
          <div className="text-[12px] text-[#8E8E93] mb-2">
            营养成分（{item.basisMode === 'per100' ? `每 100 ${item.unit}` : `每 1 ${item.unit}`}）
          </div>
          <div className="grid grid-cols-4 gap-2 text-center">
            <div className="bg-[#F2F2F7]/70 dark:bg-white/[0.05] rounded-xl py-2">
              <div className="text-[11px] text-[#8E8E93]">热量</div>
              <div className="text-[15px] font-bold tabular-nums">{item.nutrition.kcal}</div>
            </div>
            <div className="bg-[#F2F2F7]/70 dark:bg-white/[0.05] rounded-xl py-2">
              <div className="text-[11px] text-[#FA114F]">蛋白</div>
              <div className="text-[15px] font-bold tabular-nums">{item.nutrition.protein}g</div>
            </div>
            <div className="bg-[#F2F2F7]/70 dark:bg-white/[0.05] rounded-xl py-2">
              <div className="text-[11px] text-[#FA114F]">碳水</div>
              <div className="text-[15px] font-bold tabular-nums">{item.nutrition.carbs}g</div>
            </div>
            <div className="bg-[#F2F2F7]/70 dark:bg-white/[0.05] rounded-xl py-2">
              <div className="text-[11px] text-[#FF9500]">脂肪</div>
              <div className="text-[15px] font-bold tabular-nums">{item.nutrition.fat}g</div>
            </div>
          </div>
        </div>

        {/* Historical Purchase Price Fluctuation Sparkline */}
        {pricePoints.length >= 2 && (
          <div className="apple-card p-3.5">
            <div className="flex items-center justify-between text-[12px] mb-2">
              <span className="font-semibold">历史采购单价波动</span>
              <span className="text-[#8E8E93] tabular-nums">
                ¥{round2(minP * priceDisplayUnit)} ~ ¥{round2(maxP * priceDisplayUnit)} / {priceDisplayUnit}
                {item.unit}
              </span>
            </div>
            <svg viewBox="0 0 280 56" className="w-full h-14 overflow-visible">
              <polyline
                fill="none"
                stroke="#FA114F"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={pricePoints
                  .map((b, i) => {
                    const x = (i / Math.max(1, pricePoints.length - 1)) * 260 + 10;
                    const norm = maxP === minP ? 0.5 : (b.unitPrice - minP) / (maxP - minP);
                    const y = 46 - norm * 34;
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
              {pricePoints.map((b, i) => {
                const x = (i / Math.max(1, pricePoints.length - 1)) * 260 + 10;
                const norm = maxP === minP ? 0.5 : (b.unitPrice - minP) / (maxP - minP);
                const y = 46 - norm * 34;
                return <circle key={b.id} cx={x} cy={y} r="3.5" fill="#FA114F" />;
              })}
            </svg>
          </div>
        )}

        {/* FIFO Batches List (Editable with cascading cost recalc!) */}
        <div className="apple-card p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold">采购批次明细（FIFO 独立计价）</span>
            <span className="text-[11px] text-[#8E8E93]">点批次可改价重算</span>
          </div>

          {editingBatch && (
            <form
              onSubmit={handleSaveBatchEdit}
              className="p-3 rounded-xl bg-[#FA114F]/10 space-y-2 border border-[#FA114F]/30"
            >
              <div className="text-[12px] font-semibold text-[#FA114F]">
                编辑批次（改总价将自动重算历史消耗成本）
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[10px] text-[#8E8E93]">购入量</label>
                  <input
                    type="number"
                    step="0.1"
                    value={ebQty}
                    onChange={(e) => setEbQty(e.target.value)}
                    className="w-full rounded-lg bg-white dark:bg-black/40 px-2 py-1.5 text-[13px] tabular-nums"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-[#8E8E93]">剩余量</label>
                  <input
                    type="number"
                    step="0.1"
                    value={ebRem}
                    onChange={(e) => setEbRem(e.target.value)}
                    className="w-full rounded-lg bg-white dark:bg-black/40 px-2 py-1.5 text-[13px] tabular-nums"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-[#8E8E93]">总价 (¥)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={ebPrice}
                    onChange={(e) => setEbPrice(e.target.value)}
                    className="w-full rounded-lg bg-white dark:bg-black/40 px-2 py-1.5 text-[13px] tabular-nums"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <input
                  type="date"
                  value={ebDate}
                  onChange={(e) => setEbDate(e.target.value)}
                  className="rounded-lg bg-white dark:bg-black/40 px-2 py-1 text-[12px]"
                />
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEditingBatch(null)}
                    className="px-3 py-1 rounded-lg text-[12px] text-[#8E8E93]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="px-3 py-1 rounded-lg bg-[#FA114F] text-white text-[12px] font-medium"
                  >
                    保存重算
                  </button>
                </div>
              </div>
            </form>
          )}

          {itemBatches.length === 0 ? (
            <p className="text-[12px] text-[#8E8E93] py-2 text-center">暂无采购批次，点上方「复购补货」入库</p>
          ) : (
            <div className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
              {itemBatches.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    setEditingBatch(b);
                    setEbQty(String(b.initialQty));
                    setEbRem(String(b.remainingQty));
                    setEbPrice(String(b.totalPrice));
                    setEbDate(b.purchaseDate);
                  }}
                  className="w-full py-2 flex items-center justify-between text-left"
                >
                  <div>
                    <div className="text-[13px] font-medium tabular-nums flex items-center gap-1.5">
                      <span>{b.purchaseDate}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-md ${
                          b.status === 'active'
                            ? 'bg-[#34C759]/15 text-[#34C759]'
                            : 'bg-black/[0.06] dark:bg-white/[0.08] text-[#8E8E93]'
                        }`}
                      >
                        {b.status === 'active' ? '在库' : '已耗尽'}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#8E8E93] tabular-nums">
                      剩 {b.remainingQty} / {b.initialQty} {item.unit} · 单价 ¥
                      {round2(b.unitPrice * priceDisplayUnit)}/{priceDisplayUnit}
                      {item.unit}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="text-[14px] font-semibold">¥{b.totalPrice.toFixed(2)}</div>
                    <div className="text-[10px] text-[#FA114F]">点击编辑</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Archive / Restore */}
        <button
          type="button"
          onClick={handleToggleArchive}
          className="w-full py-3 rounded-2xl bg-white dark:bg-[#2C2C2E] text-[13px] font-medium text-[#8E8E93] flex items-center justify-center gap-1.5"
        >
          {item.isArchived ? (
            <>
              <RotateCcw className="w-4 h-4 text-[#FA114F]" /> 恢复到常购食材库
            </>
          ) : (
            <>
              <Archive className="w-4 h-4" /> 归档此单品（旧款换牌后隐藏，营养表永久保留）
            </>
          )}
        </button>
      </div>
    </BottomSheet>
  );
};
