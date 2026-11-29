import React, { useMemo, useState } from 'react';
import { Archive, Edit3, Plus, RotateCcw, ShoppingCart, Sliders, Trash2 } from 'lucide-react';
import {
  addOrMergeShoppingItem,
  addStockBatch,
  adjustItemStock,
  deleteFoodItemWithBatches,
  deleteStockBatch,
  restoreFoodItemWithBatches,
  restoreStockBatch,
  revertStockAdjustment,
  updateStockBatchWithCascade,
} from '../db/actions';
import { db, todayISO } from '../db/database';
import type { DietLog, FoodItem, StockAdjustment, StockBatch } from '../db/schema';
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
  stockAdjustments?: StockAdjustment[];
  onEditFood: (item: FoodItem) => void;
}

const ADJUST_REASON_LABEL: Record<StockAdjustment['reason'], string> = {
  audit: '称重校准',
  bottle_empty: '空瓶归零',
  spoilage: '变质报废',
  bone_peel: '去骨去皮',
};

export const FoodDetailModal: React.FC<FoodDetailModalProps> = ({
  open,
  onClose,
  item,
  batches,
  logs,
  stockAdjustments = [],
  onEditFood,
}) => {
  const { showToast } = useToast();
  const [showRestock, setShowRestock] = useState(false);
  const [restockQty, setRestockQty] = useState('');
  const [restockPrice, setRestockPrice] = useState('');
  const [restockDate, setRestockDate] = useState(todayISO());
  const [restockExpiry, setRestockExpiry] = useState('');

  const [showAdjust, setShowAdjust] = useState(false);
  const [adjustTarget, setAdjustTarget] = useState('');
  const [adjustReason, setAdjustReason] = useState<'audit' | 'spoilage' | 'bone_peel' | 'bottle_empty'>('audit');

  // Inline quick threshold editor
  const [editingThreshold, setEditingThreshold] = useState(false);
  const [thresholdInput, setThresholdInput] = useState('');

  const [editingBatch, setEditingBatch] = useState<StockBatch | null>(null);
  const [ebQty, setEbQty] = useState('');
  const [ebRem, setEbRem] = useState('');
  const [ebPrice, setEbPrice] = useState('');
  const [ebDate, setEbDate] = useState('');
  const [ebExpiry, setEbExpiry] = useState('');

  const itemBatches = useMemo(() => {
    if (!item) return [];
    return batches
      .filter((b) => b.foodItemId === item.id)
      .sort((a, b) => b.purchaseDate.localeCompare(a.purchaseDate));
  }, [batches, item]);

  const itemAdjustments = useMemo(() => {
    if (!item) return [];
    return stockAdjustments
      .filter((a) => a.foodItemId === item.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 6);
  }, [stockAdjustments, item]);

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

  const pricePoints = [...itemBatches].reverse().slice(-8);
  const minP = pricePoints.length ? Math.min(...pricePoints.map((b) => b.unitPrice)) : 0;
  const maxP = pricePoints.length ? Math.max(...pricePoints.map((b) => b.unitPrice)) : 1;

  const handleRestock = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = parseFloat(restockQty);
    const p = parseFloat(restockPrice) || 0;
    if (!q || q <= 0) return;
    const created = await addStockBatch({
      foodItemId: item.id,
      purchaseDate: restockDate,
      initialQty: q,
      totalPrice: p,
      expiryDate: restockExpiry || undefined,
    });
    showToast(`「${item.name}」已补货入库 ${q}${item.unit}`, 'success', {
      label: '撤回',
      onClick: () => deleteStockBatch(created.id).then(() => undefined),
    });
    setRestockQty('');
    setRestockPrice('');
    setRestockExpiry('');
    setShowRestock(false);
  };

  const handleAdjust = async (e: React.FormEvent) => {
    e.preventDefault();
    const t = adjustReason === 'bottle_empty' ? 0 : parseFloat(adjustTarget);
    if (!Number.isFinite(t) || t < 0) return;
    const adj = await adjustItemStock({
      foodItemId: item.id,
      targetRemainingQty: t,
      reason: adjustReason,
    });
    setShowAdjust(false);
    if (adj) {
      showToast(`已完成${ADJUST_REASON_LABEL[adjustReason]}（${adj.deltaQty > 0 ? `+${adj.deltaQty}` : adj.deltaQty}${item.unit}）`, 'warm', {
        label: '撤回',
        onClick: () => revertStockAdjustment(adj.id).then(() => undefined),
      });
    } else {
      showToast('库存数量未变化', 'warm');
    }
  };

  const handleSaveBatchEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBatch) return;
    await updateStockBatchWithCascade(editingBatch.id, {
      initialQty: parseFloat(ebQty) || editingBatch.initialQty,
      remainingQty: parseFloat(ebRem) || 0,
      totalPrice: parseFloat(ebPrice) || 0,
      purchaseDate: ebDate || editingBatch.purchaseDate,
      expiryDate: ebExpiry || undefined,
    });
    setEditingBatch(null);
    showToast('已更新采购批次并重算相关成本');
  };

  const handleDeleteBatch = async (batch: StockBatch) => {
    const deleted = await deleteStockBatch(batch.id);
    setEditingBatch(null);
    if (deleted) {
      showToast('已删除该采购批次', 'danger', {
        label: '撤回',
        onClick: () => restoreStockBatch(deleted),
      });
    }
  };

  const handleSaveThreshold = async () => {
    const v = parseFloat(thresholdInput);
    const safe = Number.isFinite(v) && v >= 0 ? v : 0;
    await db.foodItems.update(item.id, {
      lowStockThreshold: safe,
      updatedAt: new Date().toISOString(),
    });
    setEditingThreshold(false);
    showToast(
      safe <= 0
        ? `已关闭「${item.name}」的低库存提醒`
        : `已将低库存提醒调整为 ${safe}${item.unit}`
    );
  };

  const handleAddToShopping = async () => {
    const lastBatch = itemBatches[0];
    const res = await addOrMergeShoppingItem({
      foodItemId: item.id,
      name: item.name,
      categoryId: item.categoryId,
      plannedQty: lastBatch?.initialQty ?? (item.unit === '个' ? 15 : 500),
      unit: item.unit,
      estimatedTotalPrice: lastBatch?.totalPrice ?? 0,
    });
    showToast(
      res.merged
        ? `已在采购清单中累加「${item.name}」数量`
        : `已将「${item.name}」加入待采购清单`
    );
    onClose();
  };

  const handleToggleArchive = async () => {
    const nextArchived = !item.isArchived;
    await db.foodItems.update(item.id, {
      isArchived: nextArchived,
      updatedAt: new Date().toISOString(),
    });
    showToast(nextArchived ? `已归档「${item.name}」` : `已恢复「${item.name}」到常购库`, 'warm', {
      label: '撤回',
      onClick: () =>
        db.foodItems
          .update(item.id, { isArchived: !nextArchived, updatedAt: new Date().toISOString() })
          .then(() => undefined),
    });
    onClose();
  };

  const handleDeleteFood = async () => {
    if (!window.confirm(`确定彻底删除「${item.name}」及其所有库存批次吗？（历史饮食记录中的快照不会被删除）`)) {
      return;
    }
    const snap = await deleteFoodItemWithBatches(item.id);
    onClose();
    if (snap) {
      showToast(`已删除食材「${snap.item.name}」`, 'danger', {
        label: '撤回',
        onClick: () => restoreFoodItemWithBatches(snap),
      });
    }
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
          className="tap-feedback px-2.5 py-1 rounded-full bg-[#FA114F]/15 text-[#FA114F] text-[12px] font-semibold flex items-center gap-1"
        >
          <Edit3 className="w-3.5 h-3.5" /> 编辑食材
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
            className="tap-feedback py-2.5 rounded-2xl bg-[#34C759] text-white text-[13px] font-semibold flex items-center justify-center gap-1"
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
            className="tap-feedback py-2.5 rounded-2xl bg-white dark:bg-[#2C2C2E] text-[13px] font-medium text-[#1C1C1E] dark:text-white flex items-center justify-center gap-1"
          >
            <Sliders className="w-3.5 h-3.5 text-[#FF9500]" /> 盘点/空瓶
          </button>
          <button
            type="button"
            onClick={handleAddToShopping}
            className="tap-feedback py-2.5 rounded-2xl bg-white dark:bg-[#2C2C2E] text-[13px] font-medium text-[#1C1C1E] dark:text-white flex items-center justify-center gap-1"
          >
            <ShoppingCart className="w-3.5 h-3.5 text-[#FA114F]" /> 加采购
          </button>
        </div>

        {/* Inline Low-Stock Threshold Quick Config */}
        <div className="apple-card p-3 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-[#1C1C1E] dark:text-white">
              低库存提醒阈值
            </div>
            <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
              {item.lowStockThreshold <= 0
                ? '已关闭提醒（设为正数可重新开启）'
                : `库存低于 ${item.lowStockThreshold} ${item.unit} 时提醒补货`}
            </div>
          </div>
          {editingThreshold ? (
            <div className="flex items-center gap-1.5 shrink-0">
              <input
                type="number"
                min="0"
                step="1"
                value={thresholdInput}
                onChange={(e) => setThresholdInput(e.target.value)}
                className="w-20 rounded-lg bg-[#F2F2F7] dark:bg-black/40 px-2 py-1 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
              <button
                type="button"
                onClick={handleSaveThreshold}
                className="tap-feedback px-2.5 py-1 rounded-lg bg-[#FA114F] text-white text-[12px] font-semibold"
              >
                保存
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setThresholdInput(String(item.lowStockThreshold));
                setEditingThreshold(true);
              }}
              className="tap-feedback shrink-0 px-3 py-1 rounded-full bg-black/[0.06] dark:bg-white/[0.12] text-[12px] font-semibold text-[#1C1C1E] dark:text-white"
            >
              修改
            </button>
          )}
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
                className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
              <input
                type="number"
                step="0.01"
                required
                value={restockPrice}
                onChange={(e) => setRestockPrice(e.target.value)}
                placeholder="本次总价 (¥)"
                className="rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[10px] text-[#1C1C1E]/75 dark:text-white/80 mb-0.5">
                  采购日期
                </label>
                <input
                  type="date"
                  value={restockDate}
                  onChange={(e) => setRestockDate(e.target.value)}
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-1.5 text-[12px] outline-none text-[#1C1C1E] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[10px] text-[#1C1C1E]/75 dark:text-white/80 mb-0.5">
                  保质期截止（选填）
                </label>
                <input
                  type="date"
                  value={restockExpiry}
                  onChange={(e) => setRestockExpiry(e.target.value)}
                  className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-1.5 text-[12px] outline-none text-[#1C1C1E] dark:text-white"
                />
              </div>
            </div>
            <button
              type="submit"
              className="tap-feedback w-full py-2.5 rounded-xl bg-[#34C759] text-white text-[13px] font-semibold"
            >
              确认补货入库
            </button>
          </form>
        )}

        {/* Stock Calibration / Empty Bottle Form */}
        {showAdjust && (
          <form onSubmit={handleAdjust} className="apple-card p-3.5 space-y-2.5 border border-[#FF9500]/40">
            <div className="text-[13px] font-semibold text-[#FF9500]">
              库存盘点校准 / 空瓶核销（随时可撤回）
            </div>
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
                      : 'bg-[#F2F2F7] dark:bg-white/[0.1] text-[#1C1C1E] dark:text-white'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
            {adjustReason !== 'bottle_empty' && (
              <div className="flex items-center gap-2">
                <span className="text-[12px] text-[#1C1C1E]/80 dark:text-white/85">当前实际剩余：</span>
                <input
                  type="number"
                  step="0.1"
                  value={adjustTarget}
                  onChange={(e) => setAdjustTarget(e.target.value)}
                  className="flex-1 rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
                <span className="text-[12px] text-[#1C1C1E]/80 dark:text-white/85">{item.unit}</span>
              </div>
            )}
            <button
              type="submit"
              className="tap-feedback w-full py-2 rounded-xl bg-[#FF9500] text-white text-[13px] font-semibold"
            >
              确认校准
            </button>
          </form>
        )}

        {/* Nutrition Snapshot Card */}
        <div className="apple-card p-3.5">
          <div className="text-[12px] text-[#1C1C1E]/80 dark:text-white/85 mb-2">
            营养成分（{item.basisMode === 'per100' ? `每 100 ${item.unit}` : `每 1 ${item.unit}`}）
          </div>
          <div className="grid grid-cols-4 gap-2 text-center">
            <div className="bg-[#F2F2F7]/70 dark:bg-white/[0.06] rounded-xl py-2">
              <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">热量</div>
              <div className="text-[15px] font-bold tabular-nums text-[#1C1C1E] dark:text-white">
                {item.nutrition.kcal}
              </div>
            </div>
            <div className="bg-[#F2F2F7]/70 dark:bg-white/[0.06] rounded-xl py-2">
              <div className="text-[11px] text-[#FF6B35]">蛋白</div>
              <div className="text-[15px] font-bold tabular-nums text-[#FF6B35]">
                {item.nutrition.protein}g
              </div>
            </div>
            <div className="bg-[#F2F2F7]/70 dark:bg-white/[0.06] rounded-xl py-2">
              <div className="text-[11px] text-[#FFB300]">碳水</div>
              <div className="text-[15px] font-bold tabular-nums text-[#FFB300]">
                {item.nutrition.carbs}g
              </div>
            </div>
            <div className="bg-[#F2F2F7]/70 dark:bg-white/[0.06] rounded-xl py-2">
              <div className="text-[11px] text-[#34C759]">脂肪</div>
              <div className="text-[15px] font-bold tabular-nums text-[#34C759]">
                {item.nutrition.fat}g
              </div>
            </div>
          </div>
        </div>

        {/* Historical Purchase Price Fluctuation Sparkline */}
        {pricePoints.length >= 2 && (
          <div className="apple-card p-3.5">
            <div className="flex items-center justify-between text-[12px] mb-2">
              <span className="font-semibold text-[#1C1C1E] dark:text-white">历史采购单价波动</span>
              <span className="text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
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

        {/* FIFO Batches List (Editable + Deletable with Undo!) */}
        <div className="apple-card p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
              采购批次明细（FIFO 独立计价）
            </span>
            <span className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75">
              点批次可编辑或删除
            </span>
          </div>

          {editingBatch && (
            <form
              onSubmit={handleSaveBatchEdit}
              className="p-3 rounded-xl bg-[#FA114F]/10 space-y-2 border border-[#FA114F]/30"
            >
              <div className="text-[12px] font-semibold text-[#FA114F]">
                编辑批次（改总价将自动重算历史消耗与备餐成本）
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="text-[10px] text-[#1C1C1E]/75 dark:text-white/80">购入量</label>
                  <input
                    type="number"
                    step="0.1"
                    value={ebQty}
                    onChange={(e) => setEbQty(e.target.value)}
                    className="w-full rounded-lg bg-white dark:bg-black/40 px-2 py-1.5 text-[13px] tabular-nums text-[#1C1C1E] dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-[#1C1C1E]/75 dark:text-white/80">剩余量</label>
                  <input
                    type="number"
                    step="0.1"
                    value={ebRem}
                    onChange={(e) => setEbRem(e.target.value)}
                    className="w-full rounded-lg bg-white dark:bg-black/40 px-2 py-1.5 text-[13px] tabular-nums text-[#1C1C1E] dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-[#1C1C1E]/75 dark:text-white/80">总价 (¥)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={ebPrice}
                    onChange={(e) => setEbPrice(e.target.value)}
                    className="w-full rounded-lg bg-white dark:bg-black/40 px-2 py-1.5 text-[13px] tabular-nums text-[#1C1C1E] dark:text-white"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[10px] text-[#1C1C1E]/75 dark:text-white/80">采购日期</label>
                  <input
                    type="date"
                    value={ebDate}
                    onChange={(e) => setEbDate(e.target.value)}
                    className="w-full rounded-lg bg-white dark:bg-black/40 px-2 py-1 text-[12px] text-[#1C1C1E] dark:text-white"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-[#1C1C1E]/75 dark:text-white/80">保质期（选填）</label>
                  <input
                    type="date"
                    value={ebExpiry}
                    onChange={(e) => setEbExpiry(e.target.value)}
                    className="w-full rounded-lg bg-white dark:bg-black/40 px-2 py-1 text-[12px] text-[#1C1C1E] dark:text-white"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => handleDeleteBatch(editingBatch)}
                  className="tap-feedback px-2.5 py-1 rounded-lg bg-[#FF3B30]/15 text-[#FF3B30] text-[12px] font-semibold flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" /> 删除批次
                </button>
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEditingBatch(null)}
                    className="px-3 py-1 rounded-lg text-[12px] text-[#1C1C1E]/75 dark:text-white/80"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="tap-feedback px-3 py-1 rounded-lg bg-[#FA114F] text-white text-[12px] font-semibold"
                  >
                    保存重算
                  </button>
                </div>
              </div>
            </form>
          )}

          {itemBatches.length === 0 ? (
            <p className="text-[12px] text-[#1C1C1E]/70 dark:text-white/75 py-2 text-center">
              暂无采购批次，点上方「复购补货」入库
            </p>
          ) : (
            <div className="divide-y divide-black/[0.05] dark:divide-white/[0.08]">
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
                    setEbExpiry(b.expiryDate ?? '');
                  }}
                  className="w-full py-2 flex items-center justify-between text-left"
                >
                  <div>
                    <div className="text-[13px] font-medium tabular-nums flex items-center gap-1.5 text-[#1C1C1E] dark:text-white">
                      <span>{b.purchaseDate}</span>
                      <span
                        className={`text-[10px] px-1.5 py-0.5 rounded-md ${
                          b.status === 'active'
                            ? 'bg-[#34C759]/15 text-[#34C759]'
                            : 'bg-black/[0.06] dark:bg-white/[0.1] text-[#1C1C1E]/70 dark:text-white/75'
                        }`}
                      >
                        {b.status === 'active' ? '在库' : b.status === 'discarded' ? '已报废' : '已耗尽'}
                      </span>
                      {b.expiryDate && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#FF6B35]/15 text-[#FF6B35]">
                          至 {b.expiryDate.slice(5)}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
                      剩 {b.remainingQty} / {b.initialQty} {item.unit} · 单价 ¥
                      {round2(b.unitPrice * priceDisplayUnit)}/{priceDisplayUnit}
                      {item.unit}
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">
                      ¥{b.totalPrice.toFixed(2)}
                    </div>
                    <div className="text-[10px] text-[#FA114F]">点击编辑</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Stock Calibration / Adjustment History (Supports exact Undo!) */}
        {itemAdjustments.length > 0 && (
          <div className="apple-card p-3.5 space-y-2">
            <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
              近期盘点 / 核销记录
            </div>
            <div className="divide-y divide-black/[0.05] dark:divide-white/[0.08]">
              {itemAdjustments.map((adj) => (
                <div
                  key={adj.id}
                  className="py-2 flex items-center justify-between gap-2 text-[12px] tabular-nums"
                >
                  <div>
                    <div className="font-medium text-[#1C1C1E] dark:text-white">
                      {ADJUST_REASON_LABEL[adj.reason]} ·{' '}
                      <span className={adj.deltaQty < 0 ? 'text-[#FF6B35]' : 'text-[#34C759]'}>
                        {adj.deltaQty > 0 ? `+${adj.deltaQty}` : adj.deltaQty} {item.unit}
                      </span>
                    </div>
                    <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75">
                      {adj.date}
                      {adj.lossCost > 0 ? ` · 核销成本 ¥${adj.lossCost.toFixed(2)}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await revertStockAdjustment(adj.id);
                      if (ok) showToast('已撤回该次盘点校准并还原库存', 'warm');
                    }}
                    className="tap-feedback px-2.5 py-1 rounded-full bg-black/[0.06] dark:bg-white/[0.12] text-[11px] font-semibold text-[#1C1C1E] dark:text-white inline-flex items-center gap-1"
                  >
                    <RotateCcw className="w-3 h-3" /> 撤回
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Archive / Restore + Delete */}
        <div className="space-y-2">
          <button
            type="button"
            onClick={handleToggleArchive}
            className="tap-feedback w-full py-3 rounded-2xl bg-white dark:bg-[#2C2C2E] text-[13px] font-medium text-[#1C1C1E]/85 dark:text-white flex items-center justify-center gap-1.5"
          >
            {item.isArchived ? (
              <>
                <RotateCcw className="w-4 h-4 text-[#FA114F]" /> 恢复到常购食材库
              </>
            ) : (
              <>
                <Archive className="w-4 h-4" /> 归档此单品（隐藏但永久保留营养表）
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDeleteFood}
            className="tap-feedback w-full py-2.5 rounded-2xl bg-[#FF3B30]/12 text-[#FF3B30] text-[13px] font-semibold flex items-center justify-center gap-1.5"
          >
            <Trash2 className="w-4 h-4" /> 彻底删除此食材
          </button>
        </div>
      </div>
    </BottomSheet>
  );
};
