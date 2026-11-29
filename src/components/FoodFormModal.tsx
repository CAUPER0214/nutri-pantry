import React, { useMemo, useState } from 'react';
import { AlertTriangle, BookOpen, Camera, Check } from 'lucide-react';
import { CHINA_FOOD_DB, type ReferenceFood } from '../config/chinaFoodDb';
import { DEFAULT_CATEGORIES, guessCategoryByName, type CustomMeasure } from '../config/categories';
import { MICRO_NUTRIENTS } from '../config/nutrients';
import { addStockBatch, updateFoodItemWithCascade } from '../db/actions';
import { createId, db, todayISO } from '../db/database';
import type { BasisMode, FoodItem, FoodUnit, ItemRole } from '../db/schema';
import { parseChineseNutritionText } from '../engine/nutritionParser';
import { findSimilarExistingItems, matchesFoodQuery } from '../engine/search';
import { BottomSheet } from './BottomSheet';
import { LiquidSegmentedControl } from './LiquidSegmentedControl';
import { useToast } from './ToastContext';

interface FoodFormModalProps {
  open: boolean;
  onClose: () => void;
  editingItem?: FoodItem | null;
  existingItems: FoodItem[];
  defaultCategoryId?: string;
}

const UNITS: FoodUnit[] = ['g', 'ml', '个', '袋', '勺', '粒'];

export const FoodFormModal: React.FC<FoodFormModalProps> = ({
  open,
  onClose,
  editingItem,
  existingItems,
  defaultCategoryId,
}) => {
  const { showToast } = useToast();
  const [name, setName] = useState(editingItem?.name ?? '');
  const [categoryId, setCategoryId] = useState(
    editingItem?.categoryId ?? defaultCategoryId ?? 'meat_egg_seafood'
  );
  const [itemRole, setItemRole] = useState<ItemRole>(editingItem?.itemRole ?? 'food');
  const [unit, setUnit] = useState<FoodUnit>(editingItem?.unit ?? 'g');
  const [basisMode, setBasisMode] = useState<BasisMode>(editingItem?.basisMode ?? 'per100');
  const [barcode, setBarcode] = useState(editingItem?.barcode ?? '');
  const [lowStockThreshold, setLowStockThreshold] = useState(
    String(editingItem?.lowStockThreshold ?? 200)
  );

  // Energy input supports switching kJ <-> kcal
  const [energyUnit, setEnergyUnit] = useState<'kcal' | 'kj'>('kcal');
  const [energyInput, setEnergyInput] = useState(String(editingItem?.nutrition.kcal ?? ''));
  const [protein, setProtein] = useState(String(editingItem?.nutrition.protein ?? ''));
  const [fat, setFat] = useState(String(editingItem?.nutrition.fat ?? ''));
  const [carbs, setCarbs] = useState(String(editingItem?.nutrition.carbs ?? ''));
  const [micros, setMicros] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    if (editingItem) {
      for (const [k, v] of Object.entries(editingItem.nutrition.micros || {})) {
        if (v) init[k] = String(v);
      }
    }
    return init;
  });
  const [customMeasures, setCustomMeasures] = useState<CustomMeasure[]>(
    editingItem?.customMeasures ?? []
  );

  // First purchase batch (optional when creating)
  const [addFirstBatch, setAddFirstBatch] = useState(!editingItem);
  const [batchQty, setBatchQty] = useState('');
  const [batchPrice, setBatchPrice] = useState('');
  const [batchExpiry, setBatchExpiry] = useState('');

  // Edit cascade option
  const [recalcHistory, setRecalcHistory] = useState(true);

  // Helpers: iOS Live Text OCR box & Offline China Food DB picker
  const [showOcrBox, setShowOcrBox] = useState(false);
  const [ocrText, setOcrText] = useState('');
  const [ocrFeedback, setOcrFeedback] = useState<string[]>([]);
  const [showRefPicker, setShowRefPicker] = useState(false);
  const [refQuery, setRefQuery] = useState('');
  const [showMoreMicros, setShowMoreMicros] = useState(false);
  const [saving, setSaving] = useState(false);

  const similarItems = useMemo(() => {
    if (editingItem) return [];
    return findSimilarExistingItems(existingItems, name);
  }, [editingItem, existingItems, name]);

  const filteredRefs = useMemo(
    () => CHINA_FOOD_DB.filter((r) => matchesFoodQuery(r, refQuery)),
    [refQuery]
  );

  const handleNameChange = (val: string) => {
    setName(val);
    if (!editingItem && val.trim().length >= 2) {
      const guessed = guessCategoryByName(val);
      setCategoryId(guessed.categoryId);
      setUnit(guessed.unit);
      setItemRole(guessed.itemRole);
      if (guessed.unit === '勺' || guessed.unit === '粒' || guessed.unit === '个') {
        setBasisMode('perServing');
      } else {
        setBasisMode('per100');
      }
      if (guessed.suggestedMeasures) {
        setCustomMeasures(guessed.suggestedMeasures);
      }
    }
  };

  const applyReferenceFood = (ref: ReferenceFood) => {
    if (!name.trim()) setName(ref.name);
    setCategoryId(ref.categoryId);
    setItemRole(ref.itemRole);
    setUnit(ref.unit);
    setBasisMode(ref.basisMode);
    setEnergyUnit('kcal');
    setEnergyInput(String(ref.kcal));
    setProtein(String(ref.protein));
    setFat(String(ref.fat));
    setCarbs(String(ref.carbs));
    const m: Record<string, string> = {};
    for (const [k, v] of Object.entries(ref.micros)) {
      if (v > 0) m[k] = String(v);
    }
    setMicros(m);
    setCustomMeasures(ref.customMeasures ?? []);
    setShowRefPicker(false);
  };

  const handleParseOcr = (val: string) => {
    setOcrText(val);
    if (!val.trim()) {
      setOcrFeedback([]);
      return;
    }
    const parsed = parseChineseNutritionText(val);
    setOcrFeedback(parsed.detectedFields);
    // Parser normalizes all values to per 100g / 100ml
    setBasisMode('per100');
    if (parsed.unit) setUnit(parsed.unit);
    if (parsed.kcal !== undefined) {
      setEnergyUnit('kcal');
      setEnergyInput(String(parsed.kcal));
    }
    if (parsed.protein !== undefined) setProtein(String(parsed.protein));
    if (parsed.fat !== undefined) setFat(String(parsed.fat));
    if (parsed.carbs !== undefined) setCarbs(String(parsed.carbs));
    if (Object.keys(parsed.micros).length > 0) {
      setMicros((prev) => {
        const next = { ...prev };
        for (const [k, v] of Object.entries(parsed.micros)) {
          next[k] = String(v);
        }
        return next;
      });
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const rawEnergy = parseFloat(energyInput) || 0;
      const kcal = energyUnit === 'kj' ? Math.round((rawEnergy / 4.184) * 10) / 10 : rawEnergy;

      const parsedMicros: Record<string, number> = {};
      for (const [k, v] of Object.entries(micros)) {
        const num = parseFloat(v);
        if (Number.isFinite(num) && num > 0) parsedMicros[k] = num;
      }

      const parsedThreshold = parseFloat(lowStockThreshold);
      const safeThreshold = Number.isFinite(parsedThreshold) && parsedThreshold >= 0 ? parsedThreshold : 0;

      const now = new Date().toISOString();
      const item: FoodItem = {
        id: editingItem?.id ?? createId('food'),
        categoryId,
        itemRole: categoryId === 'condiments' ? 'condiment' : itemRole,
        name: name.trim(),
        pinyin: editingItem?.pinyin,
        aliases: editingItem?.aliases ?? [],
        barcode: barcode.trim() || undefined,
        unit,
        basisMode,
        customMeasures,
        nutrition: {
          kcal,
          protein: parseFloat(protein) || 0,
          fat: parseFloat(fat) || 0,
          carbs: parseFloat(carbs) || 0,
          micros: parsedMicros,
        },
        nutritionPending: false,
        lowStockThreshold: safeThreshold,
        isArchived: editingItem?.isArchived ?? false,
        createdAt: editingItem?.createdAt ?? now,
        updatedAt: now,
      };

      if (editingItem) {
        await updateFoodItemWithCascade(item, recalcHistory);
        showToast(`已更新「${item.name}」${recalcHistory ? '并重算历史记录' : ''}`);
      } else {
        await db.foodItems.put(item);
        const qtyNum = parseFloat(batchQty);
        const priceNum = parseFloat(batchPrice) || 0;
        if (addFirstBatch && qtyNum > 0) {
          await addStockBatch({
            foodItemId: item.id,
            purchaseDate: todayISO(),
            initialQty: qtyNum,
            totalPrice: priceNum,
            expiryDate: batchExpiry || undefined,
          });
        }
        showToast(`已将「${item.name}」存入食材库`);
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={editingItem ? '编辑食材与提醒参数' : '新建食材档案'}
      subtitle="一次录入永久记忆，营养表与低库存阈值随时可改"
    >
      <form onSubmit={handleSave} className="space-y-3.5 pb-4">
        {/* Quick Assist Bar: iOS Live Text Scan + Offline China Food DB */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => {
              setShowOcrBox((v) => !v);
              setShowRefPicker(false);
            }}
            className={`tap-feedback flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-2xl text-[13px] font-medium transition ${
              showOcrBox
                ? 'bg-[#FA114F] text-white'
                : 'bg-white dark:bg-[#2C2C2E] text-[#FA114F]'
            }`}
          >
            <Camera className="w-4 h-4" />
            <span>扫描包装营养表</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowRefPicker((v) => !v);
              setShowOcrBox(false);
            }}
            className={`tap-feedback flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-2xl text-[13px] font-medium transition ${
              showRefPicker
                ? 'bg-[#34C759] text-white'
                : 'bg-white dark:bg-[#2C2C2E] text-[#34C759]'
            }`}
          >
            <BookOpen className="w-4 h-4" />
            <span>套用离线国标库</span>
          </button>
        </div>

        {/* iOS Live Text OCR Box */}
        {showOcrBox && (
          <div className="apple-card p-3 space-y-2 border border-[#FA114F]/30">
            <div className="text-[12px] font-medium text-[#FA114F]">
              轻点下方输入框 → 点 iPhone「扫描文本」直接拍包装背面（自动换算为每100g/ml）
            </div>
            <textarea
              rows={3}
              value={ocrText}
              onChange={(e) => handleParseOcr(e.target.value)}
              placeholder="例如：每100毫升 能量274千焦 蛋白质3.2克 脂肪3.6克 碳水化合物4.8克 钠60毫克 钙110毫克"
              className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 p-2.5 text-[13px] outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
            />
            {ocrFeedback.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {ocrFeedback.map((f) => (
                  <span
                    key={f}
                    className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[#34C759]/15 text-[#34C759] font-medium"
                  >
                    <Check className="w-3 h-3" />
                    {f}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Offline China Food Reference Picker */}
        {showRefPicker && (
          <div className="apple-card p-3 space-y-2 border border-[#34C759]/30">
            <input
              type="text"
              value={refQuery}
              onChange={(e) => setRefQuery(e.target.value)}
              placeholder="离线搜生鲜/主食/调料（支持拼音如 jxr / nn / bc）..."
              className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] outline-none focus:ring-2 focus:ring-[#34C759] text-[#1C1C1E] dark:text-white"
            />
            <div className="max-h-44 overflow-y-auto divide-y divide-black/[0.05] dark:divide-white/[0.08]">
              {filteredRefs.slice(0, 15).map((ref) => (
                <button
                  key={ref.refId}
                  type="button"
                  onClick={() => applyReferenceFood(ref)}
                  className="w-full py-2 px-1 flex items-center justify-between text-left hover:bg-black/[0.03] dark:hover:bg-white/[0.04] rounded-lg"
                >
                  <div>
                    <div className="text-[13px] font-medium text-[#1C1C1E] dark:text-white">
                      {ref.name}
                    </div>
                    <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75 tabular-nums">
                      {ref.kcal} kcal · 蛋白{ref.protein}g · 含全套微量元素
                    </div>
                  </div>
                  <span className="text-[12px] text-[#34C759] font-semibold">套用</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Basic Info Card */}
        <div className="apple-card p-3.5 space-y-3">
          <div>
            <label className="block text-[12px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
              食材名称（具体单品，如：三元特品纯牛奶）
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder="输入后自动智能推荐品类与单位"
              className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2.5 text-[15px] font-medium outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
            />
            {similarItems.length > 0 && (
              <div className="mt-1.5 flex items-start gap-1.5 text-[11px] text-[#FF9500] bg-[#FF9500]/12 rounded-xl px-2.5 py-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>
                  食材库已有相似单品：{similarItems.map((s) => `「${s.name}」`).join('、')}。如果是同款复购，直接去补货即可；若换了不同营养成分的品牌则继续新建。
                </span>
              </div>
            )}
          </div>

          {/* Category pills */}
          <div>
            <label className="block text-[12px] text-[#1C1C1E]/80 dark:text-white/85 mb-1.5">
              所属品类（可点击更改）
            </label>
            <div className="flex flex-wrap gap-1.5">
              {DEFAULT_CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCategoryId(c.id)}
                  className={`tap-feedback px-2.5 py-1.5 rounded-xl text-[12px] font-medium transition ${
                    categoryId === c.id
                      ? 'bg-[#1C1C1E] dark:bg-white text-white dark:text-black'
                      : 'bg-[#F2F2F7] dark:bg-white/[0.1] text-[#1C1C1E] dark:text-white'
                  }`}
                >
                  {c.name}
                </button>
              ))}
            </div>
          </div>

          {/* Unit & Basis Mode */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                计量单位
              </label>
              <div className="flex flex-wrap gap-1">
                {UNITS.map((u) => (
                  <button
                    key={u}
                    type="button"
                    onClick={() => {
                      setUnit(u);
                      setBasisMode(u === 'g' || u === 'ml' ? 'per100' : 'perServing');
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[12px] font-medium ${
                      unit === u
                        ? 'bg-[#FA114F] text-white'
                        : 'bg-[#F2F2F7] dark:bg-white/[0.1] text-[#1C1C1E] dark:text-white'
                    }`}
                  >
                    {u}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-[12px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                营养表基准
              </label>
              <LiquidSegmentedControl
                size="xs"
                options={[
                  { id: 'per100', label: `每 100${unit}` },
                  { id: 'perServing', label: `每 1${unit}` },
                ]}
                value={basisMode}
                onChange={setBasisMode}
              />
            </div>
          </div>

          {/* Low-stock Alert Threshold & Barcode — ALWAYS Editable in BOTH Create & Edit Mode */}
          <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-black/[0.05] dark:border-white/[0.08]">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] text-[#1C1C1E]/80 dark:text-white/85">
                  低库存提醒阈值 ({unit})
                </label>
                {parseFloat(lowStockThreshold) > 0 && (
                  <button
                    type="button"
                    onClick={() => setLowStockThreshold('0')}
                    className="text-[10px] text-[#FA114F] font-semibold"
                  >
                    关闭提醒
                  </button>
                )}
              </div>
              <input
                type="number"
                min="0"
                step="1"
                value={lowStockThreshold}
                onChange={(e) => setLowStockThreshold(e.target.value)}
                placeholder="设为 0 关闭提醒"
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
              />
              <p className="text-[10px] text-[#1C1C1E]/65 dark:text-white/70 mt-1">
                {parseFloat(lowStockThreshold) <= 0
                  ? '已关闭该食材的低库存提醒'
                  : `低于 ${lowStockThreshold}${unit} 时预警（设为 0 可关闭）`}
              </p>
            </div>
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                条形码编号（选填）
              </label>
              <input
                type="text"
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="可绑定条形码搜索"
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
              />
            </div>
          </div>
        </div>

        {/* Core Nutrition Facts Card */}
        <div className="apple-card p-3.5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
              营养成分表（{basisMode === 'per100' ? `每 100 ${unit}` : `每 1 ${unit}`}）
            </span>
            <LiquidSegmentedControl
              size="xs"
              options={[
                { id: 'kcal', label: '千卡 kcal' },
                { id: 'kj', label: '千焦 kJ' },
              ]}
              value={energyUnit}
              onChange={setEnergyUnit}
              className="w-36"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                能量 ({energyUnit === 'kj' ? 'kJ · 自动转kcal' : 'kcal'})
              </label>
              <input
                type="number"
                step="0.1"
                value={energyInput}
                onChange={(e) => setEnergyInput(e.target.value)}
                placeholder="0"
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                蛋白质 (g)
              </label>
              <input
                type="number"
                step="0.1"
                value={protein}
                onChange={(e) => setProtein(e.target.value)}
                placeholder="0"
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                脂肪 (g)
              </label>
              <input
                type="number"
                step="0.1"
                value={fat}
                onChange={(e) => setFat(e.target.value)}
                placeholder="0"
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none focus:ring-2 focus:ring-[#FF9500] text-[#1C1C1E] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                碳水化合物 (g)
              </label>
              <input
                type="number"
                step="0.1"
                value={carbs}
                onChange={(e) => setCarbs(e.target.value)}
                placeholder="0"
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={() => setShowMoreMicros((v) => !v)}
            className="text-[12px] font-medium text-[#FA114F]"
          >
            {showMoreMicros ? '收起扩展微量元素' : '展开 10 项扩展营养素（纤维/钠/钾/Omega-3/钙/铁/镁/维C）'}
          </button>

          {showMoreMicros && (
            <div className="grid grid-cols-2 gap-2 pt-1">
              {MICRO_NUTRIENTS.map((m) => (
                <div key={m.key}>
                  <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-0.5">
                    {m.shortLabel} ({m.unit})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={micros[m.key] ?? ''}
                    onChange={(e) =>
                      setMicros((prev) => ({ ...prev, [m.key]: e.target.value }))
                    }
                    placeholder="选填"
                    className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-1.5 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Initial Batch (Create mode) OR Cascade Recalc Option (Edit mode) */}
        {!editingItem ? (
          <div className="apple-card p-3.5 space-y-2.5">
            <label className="flex items-center justify-between cursor-pointer">
              <span className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
                同步登记本次购入库存与价格
              </span>
              <input
                type="checkbox"
                checked={addFirstBatch}
                onChange={(e) => setAddFirstBatch(e.target.checked)}
                className="w-4 h-4 accent-[#34C759]"
              />
            </label>
            {addFirstBatch && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                      购入数量 ({unit})
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={batchQty}
                      onChange={(e) => setBatchQty(e.target.value)}
                      placeholder={unit === 'ml' ? '1000' : unit === '个' ? '15' : '500'}
                      className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none focus:ring-2 focus:ring-[#34C759] text-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                      购入总价 (¥)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={batchPrice}
                      onChange={(e) => setBatchPrice(e.target.value)}
                      placeholder="如 18.5"
                      className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none focus:ring-2 focus:ring-[#34C759] text-[#1C1C1E] dark:text-white"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                    保质期 / 赏味截止日（选填，临期 3 天自动提醒）
                  </label>
                  <input
                    type="date"
                    value={batchExpiry}
                    onChange={(e) => setBatchExpiry(e.target.value)}
                    className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-2 text-[13px] outline-none text-[#1C1C1E] dark:text-white"
                  />
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="apple-card p-3.5 space-y-2">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={recalcHistory}
                onChange={(e) => setRecalcHistory(e.target.checked)}
                className="mt-1 w-4 h-4 accent-[#FA114F]"
              />
              <div>
                <div className="text-[13px] font-medium text-[#1C1C1E] dark:text-white">
                  同步重算该单品全部历史饮食记录
                </div>
                <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">
                  勾选后，如果修改了营养数值，历史热量与缺口（含备餐）会自动同步更新；取消勾选则仅对以后新记录生效。
                </div>
              </div>
            </label>
          </div>
        )}

        <button
          type="submit"
          disabled={saving || !name.trim()}
          className="tap-feedback w-full py-3.5 rounded-2xl bg-[#FA114F] text-white text-[15px] font-semibold disabled:opacity-40"
        >
          {saving ? '保存中...' : editingItem ? '保存修改' : '保存到食材库'}
        </button>
      </form>
    </BottomSheet>
  );
};
