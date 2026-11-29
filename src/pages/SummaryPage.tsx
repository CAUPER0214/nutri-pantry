import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Edit3,
  Plus,
  RotateCcw,
  Trash2,
  User,
} from 'lucide-react';
import { CHINA_FOOD_DB, type ReferenceFood } from '../config/chinaFoodDb';
import {
  addOrMergeShoppingItem,
  addWaterIntake,
  clearDailyMetricFields,
  consumeMealPrepServing,
  deleteDietLogWithRefund,
  deleteMealPrep,
  deleteMultipleDietLogs,
  deleteWaterLogEntry,
  duplicateMealLogsToDate,
  editCompositeDietLog,
  editDiningOutLog,
  editPrepDietLog,
  editSingleDietLog,
  getDefaultMealTypeByTime,
  getRefFoodById,
  isRefFoodId,
  logSingleFood,
  makeRefFoodId,
  restoreDailyMetric,
  restoreDeletedDietLog,
  restoreEditedDietLog,
  restoreMealPrep,
  setWaterTotal,
  undoLastWaterIntake,
  updateMealPrep,
  updateUserSettings,
  updateWaterLogEntry,
  upsertDailyMetric,
} from '../db/actions';
import { offsetDateISO } from '../db/database';
import type {
  DailyMetric,
  DietLog,
  DietLogComponent,
  FoodItem,
  FoodUnit,
  MealPrep,
  MealType,
  NutritionProfile,
  Recipe,
  StockBatch,
  UserSettings,
} from '../db/schema';
import {
  buildNutrientSuggestions,
  calculateDailyTargets,
  evaluateMicronutrients,
  parseWatchClipboardText,
} from '../engine/adaptiveGoal';
import {
  computeItemNutrition,
  round1,
  round2,
  scaleNutrition,
  sumNutrition,
} from '../engine/nutrition';
import { matchesFoodQuery } from '../engine/search';
import { BottomSheet } from '../components/BottomSheet';
import { LiquidSegmentedControl } from '../components/LiquidSegmentedControl';
import { MorphingRingsCard } from '../components/MorphingRingsCard';
import { QuickLogModal } from '../components/QuickLogModal';
import { FeedbackButton, useToast } from '../components/ToastContext';

interface SummaryPageProps {
  selectedDate: string;
  todayDate: string;
  onChangeDate: (d: string) => void;
  settings: UserSettings;
  foodItems: FoodItem[];
  batches: StockBatch[];
  recipes: Recipe[];
  mealPreps: MealPrep[];
  dietLogs: DietLog[];
  dailyMetrics: DailyMetric[];
  needsBackupReminder?: boolean;
  onOpenSettings: () => void;
}

const MEALS: Array<{ id: MealType; label: string }> = [
  { id: 'breakfast', label: '早餐' },
  { id: 'lunch', label: '午餐' },
  { id: 'dinner', label: '晚餐' },
  { id: 'snack', label: '加餐' },
];

function refFoodToCalcSource(ref: ReferenceFood): Pick<FoodItem, 'basisMode' | 'nutrition'> {
  return {
    basisMode: ref.basisMode,
    nutrition: {
      kcal: ref.kcal,
      protein: ref.protein,
      fat: ref.fat,
      carbs: ref.carbs,
      micros: ref.micros,
    },
  };
}

export const SummaryPage: React.FC<SummaryPageProps> = ({
  selectedDate,
  todayDate,
  onChangeDate,
  settings,
  foodItems,
  batches,
  recipes,
  mealPreps,
  dietLogs,
  dailyMetrics,
  needsBackupReminder = false,
  onOpenSettings,
}) => {
  const { showToast } = useToast();
  const [quickLogOpen, setQuickLogOpen] = useState(false);
  const [quickLogMeal, setQuickLogMeal] = useState<MealType>(() => getDefaultMealTypeByTime());

  // Watch Energy Sync Modal (ENERGY ONLY — never touches weight!)
  const [watchModalOpen, setWatchModalOpen] = useState(false);
  const [watchPasteText, setWatchPasteText] = useState('');
  const [manualResting, setManualResting] = useState('');
  const [manualActive, setManualActive] = useState('');
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  // Independent Manual Weight Modal (supports add / edit / delete + history management)
  const [weightModalOpen, setWeightModalOpen] = useState(false);
  const [weightDate, setWeightDate] = useState(selectedDate);
  const [manualWeight, setManualWeight] = useState('');

  // Water details drawer (edit/delete individual entries or set total)
  const [waterExpanded, setWaterExpanded] = useState(false);
  const [waterEditIdx, setWaterEditIdx] = useState<number | null>(null);
  const [waterEditVal, setWaterEditVal] = useState('');
  const [waterTotalInput, setWaterTotalInput] = useState('');
  const [editingWaterTotal, setEditingWaterTotal] = useState(false);

  // MealPrep management modal
  const [managingPrep, setManagingPrep] = useState<MealPrep | null>(null);
  const [prepEditName, setPrepEditName] = useState('');
  const [prepEditRemaining, setPrepEditRemaining] = useState('');
  const [prepEatServings, setPrepEatServings] = useState('1');
  const [prepEatMeal, setPrepEatMeal] = useState<MealType>(() => getDefaultMealTypeByTime());
  const [prepRefundOnDelete, setPrepRefundOnDelete] = useState(false);

  // Full DietLog Edit / Delete modal (supports ALL sourceTypes)
  const [editingLog, setEditingLog] = useState<DietLog | null>(null);
  const [editMealType, setEditMealType] = useState<MealType>('lunch');
  const [editQty, setEditQty] = useState('');
  const [editOutTitle, setEditOutTitle] = useState('');
  const [editOutKcal, setEditOutKcal] = useState('');
  const [editOutProtein, setEditOutProtein] = useState('');
  const [editOutFat, setEditOutFat] = useState('');
  const [editOutCarbs, setEditOutCarbs] = useState('');
  const [editOutCost, setEditOutCost] = useState('');
  const [editCompTitle, setEditCompTitle] = useState('');
  const [editCompRows, setEditCompRows] = useState<
    Array<{
      foodItemId: string;
      name: string;
      unit: FoodUnit;
      qty: number;
      fallbackComponent?: DietLogComponent;
    }>
  >([]);
  const [editPrepComponents, setEditPrepComponents] = useState<DietLogComponent[]>([]);
  const [editCompSearch, setEditCompSearch] = useState('');

  // Batch multi-select delete mode for removing multiple meal items & refunding nutrition
  const [batchDeleteMode, setBatchDeleteMode] = useState(false);
  const [selectedLogIds, setSelectedLogIds] = useState<string[]>([]);

  useEffect(() => {
    setBatchDeleteMode(false);
    setSelectedLogIds([]);
  }, [selectedDate]);

  const [expandedSugKey, setExpandedSugKey] = useState<string | null>(null);

  const activeItems = useMemo(() => foodItems.filter((f) => !f.isArchived), [foodItems]);
  const itemMap = useMemo(() => new Map(foodItems.map((f) => [f.id, f])), [foodItems]);

  const todayMetric = useMemo(
    () => dailyMetrics.find((m) => m.date === selectedDate),
    [dailyMetrics, selectedDate]
  );

  const todayLogs = useMemo(
    () => dietLogs.filter((l) => l.date === selectedDate),
    [dietLogs, selectedDate]
  );

  const yesterdayDate = useMemo(() => offsetDateISO(selectedDate, -1), [selectedDate]);
  const yesterdayMealMap = useMemo(() => {
    const map = new Map<MealType, DietLog[]>();
    for (const l of dietLogs) {
      if (l.date !== yesterdayDate) continue;
      const arr = map.get(l.mealType) ?? [];
      arr.push(l);
      map.set(l.mealType, arr);
    }
    return map;
  }, [dietLogs, yesterdayDate]);

  const intake = useMemo(() => sumNutrition(todayLogs.map((l) => l.nutrition)), [todayLogs]);

  const todayCost = useMemo(() => {
    let home = 0;
    let out = 0;
    for (const l of todayLogs) {
      if (l.sourceType === 'dining_out') out += l.cost;
      else home += l.cost;
    }
    return { total: round2(home + out), home: round2(home), out: round2(out) };
  }, [todayLogs]);

  const targets = useMemo(
    () => calculateDailyTargets(settings, todayMetric, dailyMetrics, dietLogs, selectedDate),
    [settings, todayMetric, dailyMetrics, dietLogs, selectedDate]
  );

  const microStatuses = useMemo(
    () => evaluateMicronutrients(settings, dietLogs, selectedDate),
    [settings, dietLogs, selectedDate]
  );

  const suggestions = useMemo(() => {
    if (todayLogs.length === 0) return [];
    const loggedMealTypes = new Set(todayLogs.map((l) => l.mealType)).size;
    const isEarlyToday = selectedDate === todayDate && new Date().getHours() < 14 && loggedMealTypes < 2;
    return buildNutrientSuggestions(microStatuses, foodItems, batches, 2, {
      suppressDaily: isEarlyToday,
    });
  }, [microStatuses, foodItems, batches, todayLogs, selectedDate, todayDate]);

  const activePreps = useMemo(
    () => mealPreps.filter((p) => p.status === 'active' && p.remainingServings > 0),
    [mealPreps]
  );

  const recentWeights = useMemo(
    () =>
      dailyMetrics
        .filter((m) => m.weightKg && m.date <= selectedDate)
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-7),
    [dailyMetrics, selectedDate]
  );

  const recentWeightHistory = useMemo(
    () =>
      dailyMetrics
        .filter((m) => m.weightKg && m.weightKg > 20)
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 10),
    [dailyMetrics]
  );

  // === WATCH ENERGY SYNC (ENERGY ONLY) ===
  const openWatchSheet = async () => {
    setManualResting(todayMetric?.watchRestingKcal ? String(todayMetric.watchRestingKcal) : '');
    setManualActive(todayMetric?.watchActiveKcal ? String(todayMetric.watchActiveKcal) : '');
    setWatchPasteText('');
    setSyncNotice(null);

    try {
      const clip = await navigator.clipboard.readText();
      const parsed = parseWatchClipboardText(clip);
      if (parsed) {
        if (parsed.restingKcal !== undefined) setManualResting(String(parsed.restingKcal));
        if (parsed.activeKcal !== undefined) setManualActive(String(parsed.activeKcal));
        setSyncNotice('已自动识别剪贴板里的手表能量数据，核对后点击保存即可！');
      }
    } catch {
      // Clipboard requires user paste fallback
    }
    setWatchModalOpen(true);
  };

  const handleParseManualWatchText = (text: string) => {
    setWatchPasteText(text);
    const parsed = parseWatchClipboardText(text);
    if (!parsed) return;
    if (parsed.restingKcal !== undefined) setManualResting(String(parsed.restingKcal));
    if (parsed.activeKcal !== undefined) setManualActive(String(parsed.activeKcal));
    setSyncNotice('已成功解析粘贴的手表能量数据！');
  };

  const handleSaveWatchEnergy = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = parseFloat(manualResting);
    const a = parseFloat(manualActive);
    const patch: Partial<DailyMetric> = {
      watchRestingKcal: Number.isFinite(r) && r > 0 ? Math.round(r) : undefined,
      watchActiveKcal: Number.isFinite(a) && a >= 0 ? Math.round(a) : undefined,
    };
    await upsertDailyMetric(selectedDate, patch);
    setWatchModalOpen(false);
    showToast('已更新今日手表能量数据', 'warm');
  };

  const handleClearWatchEnergy = async () => {
    const snap = await clearDailyMetricFields(selectedDate, ['watchRestingKcal', 'watchActiveKcal']);
    setWatchModalOpen(false);
    if (snap) {
      showToast('已清空当日手表能量数据', 'danger', {
        label: '撤回',
        onClick: () => restoreDailyMetric(snap),
      });
    }
  };

  // === MANUAL WEIGHT ENTRY ===
  const openWeightSheet = (date = selectedDate) => {
    const m = dailyMetrics.find((x) => x.date === date);
    setWeightDate(date);
    setManualWeight(m?.weightKg ? String(m.weightKg) : '');
    setWeightModalOpen(true);
  };

  const handleSaveWeight = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = manualWeight.trim();
    if (!trimmed) {
      await handleDeleteWeight(weightDate);
      return;
    }
    const w = parseFloat(trimmed);
    if (!Number.isFinite(w) || w <= 20 || w > 300) {
      showToast('请输入有效的体重数值（20 ~ 300 kg）', 'warm');
      return;
    }
    await upsertDailyMetric(weightDate, { weightKg: round1(w) });
    setWeightModalOpen(false);
    showToast(`已记录 ${weightDate.slice(5)} 体重 ${round1(w)} kg`);
  };

  const handleDeleteWeight = async (date: string) => {
    const snap = await clearDailyMetricFields(date, ['weightKg']);
    if (date === weightDate) setWeightModalOpen(false);
    if (snap) {
      showToast(`已删除 ${date.slice(5)} 体重记录`, 'danger', {
        label: '撤回',
        onClick: () => restoreDailyMetric(snap),
      });
    }
  };

  // === DIET LOG EDIT / DELETE ===
  const openEditLog = (log: DietLog) => {
    setEditingLog(log);
    setEditMealType(log.mealType);
    setEditQty(String(log.qty));
    setEditOutTitle(log.titleSnapshot);
    setEditOutKcal(String(log.nutrition.kcal));
    setEditOutProtein(String(log.nutrition.protein));
    setEditOutFat(String(log.nutrition.fat));
    setEditOutCarbs(String(log.nutrition.carbs));
    setEditOutCost(String(log.cost));
    setEditCompTitle(log.titleSnapshot);
    setEditCompRows(
      (log.components ?? []).map((c) => ({
        foodItemId: c.foodItemId,
        name: c.name,
        unit: c.unit,
        qty: c.qty,
        fallbackComponent: c,
      }))
    );
    setEditPrepComponents(log.components ? log.components.map((c) => ({ ...c })) : []);
    setEditCompSearch('');
  };

  // Real-time nutrition preview while editing a log (shows exact kcal/macro reduction when items are removed)
  const editPreviewNutrition = useMemo<NutritionProfile | null>(() => {
    if (!editingLog) return null;
    if (editingLog.sourceType === 'item') {
      const q = parseFloat(editQty);
      if (!Number.isFinite(q) || q <= 0) {
        return { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
      }
      const pantryFood = editingLog.foodItemId ? itemMap.get(editingLog.foodItemId) : undefined;
      if (pantryFood) return computeItemNutrition(pantryFood, q);
      const refFood = editingLog.foodItemId ? getRefFoodById(editingLog.foodItemId) : undefined;
      if (refFood) return computeItemNutrition(refFoodToCalcSource(refFood), q);
      const ratio = editingLog.qty > 0 ? q / editingLog.qty : 1;
      return scaleNutrition(editingLog.nutrition, ratio);
    }
    if (editingLog.sourceType === 'dining_out') {
      return {
        kcal: Math.max(0, parseFloat(editOutKcal) || 0),
        protein: Math.max(0, parseFloat(editOutProtein) || 0),
        fat: Math.max(0, parseFloat(editOutFat) || 0),
        carbs: Math.max(0, parseFloat(editOutCarbs) || 0),
        micros: editingLog.nutrition.micros ?? {},
      };
    }
    if (editingLog.sourceType === 'prep') {
      const s = parseFloat(editQty);
      if (!Number.isFinite(s) || s <= 0) {
        return { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
      }
      if ((editingLog.components?.length ?? 0) > 0) {
        if (editPrepComponents.length === 0) {
          return { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
        }
        const scale = editingLog.qty > 0 ? s / editingLog.qty : 1;
        return scaleNutrition(
          sumNutrition(editPrepComponents.map((c) => c.nutrition)),
          scale
        );
      }
      const ratio = editingLog.qty > 0 ? s / editingLog.qty : 1;
      return scaleNutrition(editingLog.nutrition, ratio);
    }
    // recipe / quick_cook
    const valid = editCompRows.filter((r) => r.qty > 0);
    if (valid.length === 0) {
      return { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
    }
    const parts = valid.map((row) => {
      const pantryFood = itemMap.get(row.foodItemId);
      if (pantryFood) return computeItemNutrition(pantryFood, row.qty);
      const refFood = getRefFoodById(row.foodItemId);
      if (refFood) return computeItemNutrition(refFoodToCalcSource(refFood), row.qty);
      if (row.fallbackComponent) {
        const ratio = row.fallbackComponent.qty > 0 ? row.qty / row.fallbackComponent.qty : 1;
        return scaleNutrition(row.fallbackComponent.nutrition, ratio);
      }
      return { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
    });
    return sumNutrition(parts);
  }, [
    editingLog,
    editQty,
    editOutKcal,
    editOutProtein,
    editOutFat,
    editOutCarbs,
    editCompRows,
    editPrepComponents,
    itemMap,
  ]);

  const editDeltaSummary = useMemo(() => {
    if (!editingLog || !editPreviewNutrition) return null;
    const kcal = Math.round(editPreviewNutrition.kcal - editingLog.nutrition.kcal);
    const protein = round1(editPreviewNutrition.protein - editingLog.nutrition.protein);
    const carbs = round1(editPreviewNutrition.carbs - editingLog.nutrition.carbs);
    const fat = round1(editPreviewNutrition.fat - editingLog.nutrition.fat);
    const changed =
      Math.abs(kcal) >= 1 ||
      Math.abs(protein) >= 0.1 ||
      Math.abs(carbs) >= 0.1 ||
      Math.abs(fat) >= 0.1;
    return { kcal, protein, carbs, fat, changed };
  }, [editingLog, editPreviewNutrition]);

  const isEditEmptyRemoval = useMemo(() => {
    if (!editingLog) return false;
    if (editingLog.sourceType === 'recipe' || editingLog.sourceType === 'quick_cook') {
      return editCompRows.filter((r) => r.qty > 0).length === 0;
    }
    if (editingLog.sourceType === 'prep' && (editingLog.components?.length ?? 0) > 0) {
      return editPrepComponents.length === 0;
    }
    return false;
  }, [editingLog, editCompRows, editPrepComponents]);

  // Batch multi-select helpers
  const selectedLogs = useMemo(
    () => todayLogs.filter((l) => selectedLogIds.includes(l.id)),
    [todayLogs, selectedLogIds]
  );

  const selectedBatchNutrition = useMemo(
    () => sumNutrition(selectedLogs.map((l) => l.nutrition)),
    [selectedLogs]
  );

  const toggleSelectLog = (logId: string) => {
    setSelectedLogIds((prev) =>
      prev.includes(logId) ? prev.filter((id) => id !== logId) : [...prev, logId]
    );
  };

  const toggleSelectMealLogs = (mealLogs: DietLog[]) => {
    const ids = mealLogs.map((l) => l.id);
    const allSelected = ids.every((id) => selectedLogIds.includes(id));
    if (allSelected) {
      setSelectedLogIds((prev) => prev.filter((id) => !ids.includes(id)));
    } else {
      setSelectedLogIds((prev) => Array.from(new Set([...prev, ...ids])));
    }
  };

  const handleBatchDeleteSelected = async () => {
    if (selectedLogIds.length === 0) return;
    const deletedLogs = await deleteMultipleDietLogs(selectedLogIds);
    setSelectedLogIds([]);
    setBatchDeleteMode(false);
    if (deletedLogs.length === 0) return;
    const removedKcal = Math.round(
      deletedLogs.reduce((s, l) => s + l.nutrition.kcal, 0)
    );
    showToast(
      `已删除 ${deletedLogs.length} 项记录，同步退减 ${removedKcal} kcal`,
      'danger',
      {
        label: '撤回',
        onClick: async () => {
          for (const d of deletedLogs) {
            await restoreDeletedDietLog(d);
          }
        },
      }
    );
  };

  const handleSaveEditedLog = async () => {
    if (!editingLog) return;
    const deltaKcal = editDeltaSummary?.kcal ?? 0;
    const deltaSuffix =
      deltaKcal < 0
        ? `，已同步退减 ${Math.abs(deltaKcal)} kcal`
        : deltaKcal > 0
          ? `，已增加 ${deltaKcal} kcal`
          : '';

    if (editingLog.sourceType === 'item') {
      const q = parseFloat(editQty);
      if (!Number.isFinite(q) || q <= 0) return;
      const prev = await editSingleDietLog(editingLog.id, { qty: q, mealType: editMealType });
      setEditingLog(null);
      if (prev) {
        showToast(`已更新「${editingLog.titleSnapshot}」${deltaSuffix}`, 'success', {
          label: '撤回',
          onClick: () => restoreEditedDietLog(prev),
        });
      }
      return;
    }

    if (editingLog.sourceType === 'dining_out') {
      const prev = await editDiningOutLog(editingLog.id, {
        title: editOutTitle,
        mealType: editMealType,
        kcal: parseFloat(editOutKcal) || 0,
        protein: parseFloat(editOutProtein) || 0,
        fat: parseFloat(editOutFat) || 0,
        carbs: parseFloat(editOutCarbs) || 0,
        cost: parseFloat(editOutCost) || 0,
      });
      setEditingLog(null);
      if (prev) {
        showToast(`已更新外食记录${deltaSuffix}`, 'success', {
          label: '撤回',
          onClick: () => restoreEditedDietLog(prev),
        });
      }
      return;
    }

    if (editingLog.sourceType === 'prep') {
      const s = parseFloat(editQty);
      if (!Number.isFinite(s) || s <= 0) return;
      const hasCompList = (editingLog.components?.length ?? 0) > 0;
      const res = await editPrepDietLog(editingLog.id, {
        servings: s,
        mealType: editMealType,
        keptComponents: hasCompList ? editPrepComponents : undefined,
      });
      setEditingLog(null);
      if (res) {
        if (res.deleted) {
          showToast(
            `已删除「${res.previousLog.titleSnapshot}」，同步退减 ${Math.round(res.previousLog.nutrition.kcal)} kcal`,
            'danger',
            {
              label: '撤回',
              onClick: () => restoreDeletedDietLog(res.previousLog),
            }
          );
        } else {
          showToast(`已更新备餐记录${deltaSuffix}`, 'success', {
            label: '撤回',
            onClick: () => restoreEditedDietLog(res.previousLog),
          });
        }
      }
      return;
    }

    // recipe / quick_cook
    const valid = editCompRows.filter((r) => r.qty > 0);
    const res = await editCompositeDietLog(editingLog.id, {
      title: editCompTitle,
      mealType: editMealType,
      ingredients: valid.map((r) => ({
        foodItemId: r.foodItemId,
        qty: r.qty,
        fallbackComponent: r.fallbackComponent,
      })),
    });
    setEditingLog(null);
    if (res) {
      if (res.deleted) {
        showToast(
          `配料已清空，已删除「${res.previousLog.titleSnapshot}」并退减 ${Math.round(res.previousLog.nutrition.kcal)} kcal`,
          'danger',
          {
            label: '撤回',
            onClick: () => restoreDeletedDietLog(res.previousLog),
          }
        );
      } else {
        showToast(`已更新「${editCompTitle || editingLog.titleSnapshot}」${deltaSuffix}`, 'success', {
          label: '撤回',
          onClick: () => restoreEditedDietLog(res.previousLog),
        });
      }
    }
  };

  const handleDeleteLog = async (logId: string) => {
    const deleted = await deleteDietLogWithRefund(logId);
    setEditingLog(null);
    if (deleted) {
      showToast(
        `已删除「${deleted.titleSnapshot}」，同步退减 ${Math.round(deleted.nutrition.kcal)} kcal`,
        'danger',
        {
          label: '撤回',
          onClick: () => restoreDeletedDietLog(deleted),
        }
      );
    }
  };

  // === MEAL PREP MANAGEMENT ===
  const openManagePrep = (prep: MealPrep) => {
    setManagingPrep(prep);
    setPrepEditName(prep.name);
    setPrepEditRemaining(String(prep.remainingServings));
    setPrepEatServings(String(Math.min(1, prep.remainingServings)));
    setPrepEatMeal(getDefaultMealTypeByTime());
    setPrepRefundOnDelete(false);
  };

  const handleToggleHeroMode = async () => {
    await updateUserSettings({
      heroViewMode: settings.heroViewMode === 'rings' ? 'bars' : 'rings',
    });
  };

  const handleQuickAddSuggestedToShop = async (food: {
    name: string;
    categoryId: string;
    unit: 'g' | 'ml' | '个' | '袋' | '勺' | '粒';
  }) => {
    const res = await addOrMergeShoppingItem({
      name: food.name,
      categoryId: food.categoryId,
      plannedQty: food.unit === '个' ? 10 : 300,
      unit: food.unit,
      estimatedTotalPrice: 0,
    });
    showToast(
      res.merged
        ? `已将「${food.name}」合并累加到待采购清单`
        : `已将「${food.name}」加入待采购清单`
    );
  };

  const handleDuplicateYesterdayMeal = async (mealType: MealType, label: string) => {
    const created = await duplicateMealLogsToDate(yesterdayDate, mealType, selectedDate);
    if (created.length === 0) return;
    showToast(`已复用昨日${label}（${created.length} 笔）并扣库存`, 'success', {
      label: '撤回',
      onClick: async () => {
        for (const l of created) {
          await deleteDietLogWithRefund(l.id);
        }
      },
    });
  };

  const waterMl = todayMetric?.waterMl ?? 0;
  const waterLogs = todayMetric?.waterLogs ?? [];
  const waterPct = Math.min(100, (waterMl / Math.max(targets.targetWaterMl, 1)) * 100);

  const formattedDate = useMemo(() => {
    const [y, m, d] = selectedDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getDay()];
    return `${m}月${d}日 ${weekday}${selectedDate === todayDate ? ' · 今天' : ''}`;
  }, [selectedDate, todayDate]);

  const currentDefaultMeal = getDefaultMealTypeByTime();
  const yesterdayDefaultMealLogs = yesterdayMealMap.get(currentDefaultMeal) ?? [];
  const currentDefaultMealLabel = MEALS.find((m) => m.id === currentDefaultMeal)?.label ?? '午餐';

  return (
    <div className="space-y-3.5 pb-6">
      {/* Apple Health Large Title Header with Liquid Glass Controls */}
      <header className="pt-2 pb-1 flex items-end justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[12px] font-medium text-[#1C1C1E]/80 dark:text-white/85">
            <button
              type="button"
              onClick={() => onChangeDate(offsetDateISO(selectedDate, -1))}
              className="tap-feedback p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10"
              aria-label="前一天"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="truncate">{formattedDate}</span>
            <button
              type="button"
              onClick={() => onChangeDate(offsetDateISO(selectedDate, 1))}
              className="tap-feedback p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10"
              aria-label="后一天"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            {selectedDate !== todayDate && (
              <button
                type="button"
                onClick={() => onChangeDate(todayDate)}
                className="tap-feedback ml-1 px-2 py-0.5 rounded-full bg-[#FA114F]/15 text-[#FA114F] text-[11px] font-semibold leading-none"
              >
                回今天
              </button>
            )}
          </div>
          <h1 className="text-[30px] font-bold tracking-tight leading-tight mt-0.5 text-[#1C1C1E] dark:text-white">
            摘要
          </h1>
        </div>
        <div className="flex items-center gap-2 pb-1 shrink-0">
          <button
            type="button"
            onClick={openWatchSheet}
            className="tap-feedback liquid-glass-pill h-9 px-3.5 rounded-full inline-flex items-center justify-center text-[12px] font-semibold text-[#1C1C1E] dark:text-white leading-none"
          >
            <span className="leading-none -translate-y-[0.5px]">同步手表</span>
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="tap-feedback liquid-glass-pill relative w-9 h-9 rounded-full flex items-center justify-center text-[#1C1C1E] dark:text-white"
            aria-label="身体档案与设置"
          >
            <User className="w-4 h-4" />
            {needsBackupReminder && (
              <span
                className="absolute top-1 right-1 w-2 h-2 rounded-full bg-[#FF6B35]"
                title="建议定期导出本地 JSON 备份"
              />
            )}
          </button>
        </div>
      </header>

      {/* Morphing Apple Fitness 4-Ring <-> 4-Bar Fluid Hero Card */}
      <MorphingRingsCard
        intake={intake}
        targets={targets}
        microStatuses={microStatuses}
        viewMode={settings.heroViewMode}
        onToggleViewMode={handleToggleHeroMode}
      />

      {/* Layered & Interactive Smart Nutrient Suggestion Card */}
      {suggestions.length > 0 && (
        <div className="apple-card p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
              营养补给建议
            </span>
            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#FF6B35]/15 text-[#FF6B35] tabular-nums">
              {suggestions.length} 项偏低 · 优先查库
            </span>
          </div>

          <div className="space-y-2.5">
            {suggestions.map((sug) => {
              const isExpanded = expandedSugKey === sug.nutrient.def.key;
              const pct = Math.min(100, sug.nutrient.pct);
              const gap = Math.max(
                0,
                Math.round((sug.nutrient.target - sug.nutrient.current) * 10) / 10
              );

              return (
                <div
                  key={sug.nutrient.def.key}
                  className="rounded-2xl bg-[#F7F5F2] dark:bg-white/[0.06] p-3 space-y-2.5 border border-black/[0.03] dark:border-white/[0.06]"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setExpandedSugKey(isExpanded ? null : sug.nutrient.def.key)
                    }
                    className="w-full text-left space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white truncate">
                          {sug.nutrient.def.label}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-black/[0.06] dark:bg-white/[0.1] text-[#1C1C1E]/80 dark:text-white/85 shrink-0">
                          {sug.nutrient.periodLabel}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 tabular-nums">
                        <span className="text-[13px] font-bold text-[#FF6B35]">
                          {sug.nutrient.current}
                        </span>
                        <span className="text-[11px] text-[#1C1C1E]/70 dark:text-white/80">
                          / {sug.nutrient.target} {sug.nutrient.def.unit}
                        </span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 text-[#1C1C1E]/55 dark:text-white/70 transition-transform duration-200 ${
                            isExpanded ? 'rotate-180' : ''
                          }`}
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-1.5 rounded-full bg-black/[0.08] dark:bg-white/[0.12] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#FF6B35] to-[#FFB300] spring-morph"
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                      <span className="text-[10px] tabular-nums text-[#1C1C1E]/75 dark:text-white/80 shrink-0">
                        还差 <strong className="text-[#FF6B35]">{gap}</strong> {sug.nutrient.def.unit}
                      </span>
                    </div>
                  </button>

                  {isExpanded && (
                    <p className="text-[11px] text-[#1C1C1E]/85 dark:text-white/85 bg-black/[0.04] dark:bg-white/[0.06] rounded-xl px-2.5 py-2 leading-relaxed">
                      {sug.nutrient.def.benefit}
                    </p>
                  )}

                  {sug.inStockFoods.length > 0 ? (
                    <div className="space-y-1.5 pt-1 border-t border-black/[0.05] dark:border-white/[0.08]">
                      <div className="text-[11px] font-medium text-[#1C1C1E]/80 dark:text-white/85">
                        你食材库现有可补食材（点右侧一键入账）
                      </div>
                      <div className="space-y-1.5">
                        {sug.inStockFoods.map((f) => {
                          const defaultPortion =
                            f.unit === '个' || f.unit === '勺' || f.unit === '粒'
                              ? 1
                              : f.unit === 'ml'
                                ? Math.min(250, f.remainingQty)
                                : Math.min(150, f.remainingQty);
                          return (
                            <div
                              key={f.foodItemId}
                              className="flex items-center justify-between gap-2 bg-white dark:bg-[#1C1C1E] rounded-xl px-3 py-2"
                            >
                              <div className="min-w-0">
                                <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white truncate">
                                  {f.name}
                                </div>
                                <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/80 tabular-nums">
                                  库剩 <span className="text-[#34C759] font-semibold">{f.remainingQty}</span> {f.unit}
                                </div>
                              </div>
                              <FeedbackButton
                                onClick={async () => {
                                  const created = await logSingleFood({
                                    date: selectedDate,
                                    mealType: getDefaultMealTypeByTime(),
                                    foodItemId: f.foodItemId,
                                    qty: defaultPortion,
                                  });
                                  showToast(`已记入 ${defaultPortion}${f.unit}「${f.name}」`, 'success', {
                                    label: '撤回',
                                    onClick: () => deleteDietLogWithRefund(created.id).then(() => undefined),
                                  });
                                }}
                                doneLabel="已入账"
                                className="shrink-0 h-7 px-2.5 rounded-full bg-[#34C759] text-white text-[11px] font-semibold inline-flex items-center justify-center leading-none"
                                doneClassName="shrink-0 h-7 px-2.5 rounded-full bg-[#1C1C1E] dark:bg-white text-white dark:text-black text-[11px] font-semibold inline-flex items-center justify-center leading-none"
                              >
                                <span className="leading-none -translate-y-[0.5px]">
                                  + 记 {defaultPortion}
                                  {f.unit}
                                </span>
                              </FeedbackButton>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : (
                    <div className="pt-1 border-t border-black/[0.05] dark:border-white/[0.08] space-y-1.5">
                      <div className="text-[11px] text-[#1C1C1E]/80 dark:text-white/85">
                        食材库暂无高含量食材，一键加入下次采购：
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {sug.catalogFoods.map((cf) => (
                          <FeedbackButton
                            key={cf.refId}
                            onClick={() => handleQuickAddSuggestedToShop(cf)}
                            doneLabel="已加采购"
                            className="h-7 px-3 rounded-full bg-[#FA114F] text-white text-[11px] font-semibold inline-flex items-center justify-center leading-none"
                            doneClassName="h-7 px-3 rounded-full bg-[#34C759] text-white text-[11px] font-semibold inline-flex items-center justify-center leading-none"
                          >
                            <span className="leading-none -translate-y-[0.5px]">+ 采购 {cf.name}</span>
                          </FeedbackButton>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dual KPI Cards: Independent Manual Weight + Daily Cost */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => openWeightSheet(selectedDate)}
          className="tap-feedback apple-card p-3.5 text-left"
        >
          <div className="flex items-center justify-between text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
            <span>体重</span>
            <span className="text-[11px] text-[#1C1C1E]/70 dark:text-white/80 font-normal">
              {todayMetric?.weightKg ? '编辑 / 删除' : '手动录入'}
            </span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className="text-[24px] font-bold font-rounded tabular-nums leading-none text-[#1C1C1E] dark:text-white">
              {todayMetric?.weightKg ? todayMetric.weightKg.toFixed(1) : targets.currentWeightKg.toFixed(1)}
            </span>
            <span className="text-[12px] text-[#1C1C1E]/75 dark:text-white/80">kg</span>
          </div>
          <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mt-1 tabular-nums">
            {todayMetric?.weightKg
              ? targets.trendWeightKg
                ? `7日均值 ${targets.trendWeightKg} kg`
                : '今日已手动录入'
              : targets.trendWeightKg
                ? `未记今日 · 7日均值 ${targets.trendWeightKg}`
                : '未录入今日体重'}
          </div>
          {recentWeights.length >= 2 && (
            <svg viewBox="0 0 120 24" className="w-full h-6 mt-1.5 overflow-visible">
              {(() => {
                const vals = recentWeights.map((w) => w.weightKg!);
                const min = Math.min(...vals);
                const max = Math.max(...vals);
                const pts = vals
                  .map((v, i) => {
                    const x = (i / (vals.length - 1)) * 116 + 2;
                    const y = max === min ? 12 : 20 - ((v - min) / (max - min)) * 16;
                    return `${x},${y}`;
                  })
                  .join(' ');
                return (
                  <polyline
                    fill="none"
                    stroke="#FF6B35"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={pts}
                  />
                );
              })()}
            </svg>
          )}
        </button>

        <div className="apple-card p-3.5 flex flex-col justify-between">
          <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">今日饮食成本</div>
          <div className="mt-1.5 flex items-baseline gap-0.5">
            <span className="text-[14px] font-semibold text-[#34C759]">¥</span>
            <span className="text-[24px] font-bold font-rounded tabular-nums leading-none text-[#34C759]">
              {todayCost.total.toFixed(1)}
            </span>
          </div>
          <div className="mt-2 space-y-0.5 text-[11px] text-[#1C1C1E]/80 dark:text-white/85 tabular-nums">
            <div>自制食材批次：¥{todayCost.home.toFixed(1)}</div>
            <div>外食 / 外卖：¥{todayCost.out.toFixed(1)}</div>
          </div>
        </div>
      </div>

      {/* Daily Water Intake Card (Accurate Undo + Expandable Edit/Delete Drawer) */}
      <div className="apple-card p-3.5 space-y-2">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => {
              setWaterExpanded((v) => !v);
              setWaterEditIdx(null);
              setEditingWaterTotal(false);
            }}
            className="flex items-baseline gap-2 text-left"
          >
            <span className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white flex items-center gap-1">
              今日饮水
              <ChevronDown
                className={`w-3.5 h-3.5 text-[#1C1C1E]/60 dark:text-white/75 transition-transform ${
                  waterExpanded ? 'rotate-180' : ''
                }`}
              />
            </span>
            <span className="text-[14px] font-bold font-rounded tabular-nums text-[#FF6B35]">
              {waterMl}
              <span className="text-[11px] font-normal text-[#1C1C1E]/75 dark:text-white/80">
                {' '}
                / {targets.targetWaterMl} ml
              </span>
            </span>
          </button>
          {waterMl > 0 && (
            <button
              type="button"
              onClick={async () => {
                const removed = await undoLastWaterIntake(selectedDate);
                if (removed > 0) {
                  showToast(`已撤回上一笔 ${removed} ml`, 'warm', {
                    label: '恢复',
                    onClick: () => addWaterIntake(selectedDate, removed),
                  });
                }
              }}
              className="tap-feedback text-[11px] text-[#1C1C1E]/85 dark:text-white flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.1]"
            >
              <RotateCcw className="w-3 h-3" /> 撤回
            </button>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          <div className="flex-1 h-2.5 rounded-full bg-[#FF6B35]/15 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#FFB300] to-[#FF6B35] spring-morph"
              style={{ width: `${waterPct}%` }}
            />
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {settings.waterQuickAmounts.map((amt, idx) => (
              <FeedbackButton
                key={idx}
                onClick={async () => {
                  await addWaterIntake(selectedDate, amt);
                  showToast(`已记录饮水 +${amt} ml`, 'success', {
                    label: '撤回',
                    onClick: () => undoLastWaterIntake(selectedDate).then(() => undefined),
                  });
                }}
                doneLabel={`+${amt}`}
                className="px-2.5 py-1 rounded-full bg-[#FF6B35]/15 text-[#FF6B35] text-[12px] font-semibold tabular-nums"
                doneClassName="px-2.5 py-1 rounded-full bg-[#34C759] text-white text-[12px] font-semibold tabular-nums"
              >
                +{amt}
              </FeedbackButton>
            ))}
          </div>
        </div>

        {/* Expandable Water Details: Edit/Delete individual records or calibrate total */}
        {waterExpanded && (
          <div className="pt-2.5 border-t border-black/[0.05] dark:border-white/[0.08] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[#1C1C1E]/80 dark:text-white/85">
                今日饮水明细（{waterLogs.length} 笔）
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditingWaterTotal((v) => !v);
                    setWaterTotalInput(String(waterMl));
                  }}
                  className="text-[11px] text-[#FA114F] font-semibold"
                >
                  手动改总量
                </button>
                {waterMl > 0 && (
                  <button
                    type="button"
                    onClick={async () => {
                      const snap = await setWaterTotal(selectedDate, 0);
                      if (snap) {
                        showToast('已清空今日饮水', 'danger', {
                          label: '撤回',
                          onClick: () => restoreDailyMetric(snap),
                        });
                      }
                    }}
                    className="text-[11px] text-[#FF3B30] font-semibold"
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            {editingWaterTotal && (
              <div className="flex items-center gap-2 bg-[#F7F5F2] dark:bg-white/[0.06] rounded-xl p-2">
                <input
                  type="number"
                  value={waterTotalInput}
                  onChange={(e) => setWaterTotalInput(e.target.value)}
                  placeholder="今日总饮水 (ml)"
                  className="flex-1 rounded-lg bg-white dark:bg-black/40 px-2.5 py-1.5 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const val = parseFloat(waterTotalInput);
                    if (Number.isFinite(val) && val >= 0) {
                      const snap = await setWaterTotal(selectedDate, val);
                      setEditingWaterTotal(false);
                      showToast(`已将今日饮水校准为 ${Math.round(val)} ml`, 'success', snap ? {
                        label: '撤回',
                        onClick: () => restoreDailyMetric(snap),
                      } : undefined);
                    }
                  }}
                  className="tap-feedback px-3 py-1.5 rounded-lg bg-[#FA114F] text-white text-[12px] font-semibold"
                >
                  保存
                </button>
              </div>
            )}

            {waterLogs.length === 0 ? (
              <div className="text-[11px] text-[#1C1C1E]/65 dark:text-white/70 text-center py-1">
                暂无单笔记录，点右侧快捷杯量或上方「手动改总量」录入
              </div>
            ) : (
              <div className="space-y-1.5 max-h-40 overflow-y-auto">
                {waterLogs.map((w, idx) => (
                  <div
                    key={`${w.time}-${idx}`}
                    className="flex items-center justify-between bg-[#F7F5F2] dark:bg-white/[0.05] rounded-xl px-2.5 py-1.5 text-[12px]"
                  >
                    <span className="text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">{w.time}</span>
                    {waterEditIdx === idx ? (
                      <div className="flex items-center gap-1.5">
                        <input
                          type="number"
                          value={waterEditVal}
                          onChange={(e) => setWaterEditVal(e.target.value)}
                          className="w-20 rounded-lg bg-white dark:bg-black/40 px-2 py-0.5 text-[12px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                        />
                        <button
                          type="button"
                          onClick={async () => {
                            const v = parseFloat(waterEditVal);
                            if (Number.isFinite(v) && v > 0) {
                              await updateWaterLogEntry(selectedDate, idx, v);
                              setWaterEditIdx(null);
                              showToast('已修改饮水记录');
                            }
                          }}
                          className="px-2 py-0.5 rounded-md bg-[#34C759] text-white text-[11px] font-semibold"
                        >
                          存
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2">
                        <span className="font-semibold tabular-nums text-[#FF6B35]">
                          {w.ml >= 0 ? `+${w.ml}` : w.ml} ml
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setWaterEditIdx(idx);
                            setWaterEditVal(String(Math.abs(w.ml)));
                          }}
                          className="p-1 text-[#1C1C1E]/70 dark:text-white/80"
                          aria-label="编辑饮水"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const snap = await deleteWaterLogEntry(selectedDate, idx);
                            if (snap) {
                              showToast('已删除该笔饮水记录', 'danger', {
                                label: '撤回',
                                onClick: () => restoreDailyMetric(snap),
                              });
                            }
                          }}
                          className="p-1 text-[#FF3B30]"
                          aria-label="删除饮水"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Active Fridge Meal Preps (with full Edit / Discard / Undo support) */}
      {activePreps.length > 0 && (
        <div className="apple-card p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
              冰箱熟菜 / 备餐剩份
            </span>
            <span className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75">
              点击条目可编辑或报废
            </span>
          </div>
          {activePreps.map((prep) => {
            const perServingKcal = Math.round(prep.totalNutrition.kcal / prep.totalServings);
            const perServingCost = round1(prep.totalCost / prep.totalServings);
            const eatUnit = Math.min(1, prep.remainingServings);
            return (
              <div
                key={prep.id}
                className="flex items-center justify-between gap-2 bg-[#F7F5F2] dark:bg-white/[0.06] rounded-2xl px-3 py-2.5"
              >
                <button
                  type="button"
                  onClick={() => openManagePrep(prep)}
                  className="tap-feedback text-left min-w-0 flex-1"
                >
                  <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white truncate">
                    {prep.name}
                  </div>
                  <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
                    剩 {prep.remainingServings}/{prep.totalServings} 份 · 每份 {perServingKcal} kcal · ¥{perServingCost}
                  </div>
                </button>
                <FeedbackButton
                  onClick={async () => {
                    const created = await consumeMealPrepServing({
                      prepId: prep.id,
                      date: selectedDate,
                      mealType: getDefaultMealTypeByTime(),
                      servings: eatUnit,
                    });
                    showToast(`已记入 ${eatUnit} 份「${prep.name}」`, 'success', {
                      label: '撤回',
                      onClick: () => deleteDietLogWithRefund(created.id).then(() => undefined),
                    });
                  }}
                  doneLabel="已入账"
                  className="shrink-0 px-3 py-1.5 rounded-full bg-[#34C759] text-white text-[12px] font-semibold"
                  doneClassName="shrink-0 px-3 py-1.5 rounded-full bg-[#1C1C1E] dark:bg-white text-white dark:text-black text-[12px] font-semibold"
                >
                  + 吃{eatUnit}份
                </FeedbackButton>
              </div>
            );
          })}
        </div>
      )}

      {/* Meal Logs Section */}
      <div className="space-y-2.5 pt-1">
        <div className="flex items-center justify-between px-1 gap-2">
          <h2 className="text-[18px] font-bold tracking-tight text-[#1C1C1E] dark:text-white">
            饮食记录
          </h2>
          <div className="flex items-center gap-1.5">
            {todayLogs.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setBatchDeleteMode((prev) => {
                    if (prev) setSelectedLogIds([]);
                    return !prev;
                  });
                }}
                className={`tap-feedback h-9 px-3 rounded-full text-[12px] font-semibold inline-flex items-center justify-center leading-none ${
                  batchDeleteMode
                    ? 'bg-black/[0.08] dark:bg-white/[0.16] text-[#1C1C1E] dark:text-white'
                    : 'liquid-glass-pill text-[#1C1C1E] dark:text-white'
                }`}
              >
                {batchDeleteMode ? '完成' : '多选删除'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setQuickLogMeal(getDefaultMealTypeByTime());
                setQuickLogOpen(true);
              }}
              className="tap-feedback h-9 px-3.5 rounded-full bg-[#FA114F] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-1 leading-none shadow-sm shadow-[#FA114F]/25"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span className="leading-none -translate-y-[0.5px]">快速记录</span>
            </button>
          </div>
        </div>

        {/* Batch Delete Live Nutrition Refund Bar */}
        {batchDeleteMode && todayLogs.length > 0 && (
          <div className="apple-card p-3 border border-[#FF3B30]/35 space-y-2">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="font-semibold text-[#1C1C1E] dark:text-white">
                {selectedLogs.length > 0
                  ? `已选 ${selectedLogs.length} 项记录`
                  : '请勾选要删除的餐食项（可跨餐次）'}
              </span>
              {selectedLogs.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedLogIds([])}
                  className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 underline"
                >
                  清空已选
                </button>
              )}
            </div>
            {selectedLogs.length > 0 && (
              <>
                <div className="text-[12px] text-[#FF3B30] font-semibold tabular-nums">
                  删除后同步退减：-{Math.round(selectedBatchNutrition.kcal)} kcal · 蛋白 -
                  {selectedBatchNutrition.protein}g · 碳水 -{selectedBatchNutrition.carbs}g · 脂肪 -
                  {selectedBatchNutrition.fat}g
                </div>
                <button
                  type="button"
                  onClick={handleBatchDeleteSelected}
                  className="tap-feedback w-full py-2.5 rounded-xl bg-[#FF3B30] text-white text-[13px] font-semibold flex items-center justify-center gap-1.5"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>
                    删除已选 {selectedLogs.length} 项并退减营养（可撤回）
                  </span>
                </button>
              </>
            )}
          </div>
        )}

        {todayLogs.length === 0 ? (
          <div className="apple-card p-6 text-center space-y-2.5">
            <p className="text-[14px] text-[#1C1C1E]/85 dark:text-white">今天还没有记录饮食</p>
            <p className="text-[12px] text-[#1C1C1E]/70 dark:text-white/75">
              点击上方「+ 快速记录」记一顿，或点右上角个人图标一键加载示范数据体验全部功能。
            </p>
            {yesterdayDefaultMealLogs.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  handleDuplicateYesterdayMeal(currentDefaultMeal, currentDefaultMealLabel)
                }
                className="tap-feedback inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#FA114F]/15 text-[#FA114F] text-[12px] font-semibold"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>一键复用昨日{currentDefaultMealLabel}（{yesterdayDefaultMealLogs.length} 笔）</span>
              </button>
            )}
          </div>
        ) : (
          <>
            {MEALS.map((meal) => {
              const logs = todayLogs.filter((l) => l.mealType === meal.id);
              const yLogs = yesterdayMealMap.get(meal.id) ?? [];
              if (logs.length === 0) return null;
              const mealKcal = Math.round(logs.reduce((s, l) => s + l.nutrition.kcal, 0));
              const mealCost = round1(logs.reduce((s, l) => s + l.cost, 0));
              const allMealSelected =
                batchDeleteMode && logs.every((l) => selectedLogIds.includes(l.id));

              return (
                <div key={meal.id} className="apple-card overflow-hidden">
                  <div className="px-4 py-2.5 flex items-center justify-between border-b border-black/[0.05] dark:border-white/[0.08]">
                    <div className="flex items-baseline gap-2">
                      <span className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">
                        {meal.label}
                      </span>
                      <span className="text-[12px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
                        {mealKcal} kcal · ¥{mealCost}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {batchDeleteMode ? (
                        <button
                          type="button"
                          onClick={() => toggleSelectMealLogs(logs)}
                          className="tap-feedback text-[11px] font-semibold text-[#FA114F] px-2.5 py-0.5 rounded-full bg-[#FA114F]/12"
                        >
                          {allMealSelected ? '取消全选本餐' : '全选本餐'}
                        </button>
                      ) : (
                        <>
                          {yLogs.length > 0 && (
                            <button
                              type="button"
                              onClick={() => handleDuplicateYesterdayMeal(meal.id, meal.label)}
                              className="tap-feedback text-[11px] font-medium text-[#1C1C1E]/80 dark:text-white/85 px-2 py-0.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08]"
                              title={`复制昨日${meal.label}`}
                            >
                              同昨日
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setQuickLogMeal(meal.id);
                              setQuickLogOpen(true);
                            }}
                            className="tap-feedback text-[12px] font-semibold text-[#1C1C1E] dark:text-white px-2.5 py-0.5 rounded-full bg-black/[0.06] dark:bg-white/[0.12]"
                          >
                            + 记一笔
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="divide-y divide-black/[0.04] dark:divide-white/[0.07]">
                    {logs.map((log) => {
                      const isChecked = selectedLogIds.includes(log.id);
                      return (
                        <button
                          key={log.id}
                          type="button"
                          onClick={() =>
                            batchDeleteMode ? toggleSelectLog(log.id) : openEditLog(log)
                          }
                          className={`tap-feedback w-full px-4 py-2.5 flex items-center justify-between text-left active:bg-black/[0.03] dark:active:bg-white/[0.04] ${
                            batchDeleteMode && isChecked ? 'bg-[#FA114F]/[0.08]' : ''
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0 pr-2">
                            {batchDeleteMode && (
                              <span
                                className={`w-5 h-5 rounded-full shrink-0 flex items-center justify-center border transition-colors ${
                                  isChecked
                                    ? 'bg-[#FA114F] border-[#FA114F] text-white'
                                    : 'border-black/25 dark:border-white/35'
                                }`}
                              >
                                {isChecked && <Check className="w-3 h-3" strokeWidth={3} />}
                              </span>
                            )}
                            <div className="min-w-0">
                              <div className="text-[14px] font-medium truncate text-[#1C1C1E] dark:text-white">
                                {log.titleSnapshot}
                              </div>
                              <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/80 tabular-nums">
                                {log.qty} {log.unit} · 蛋白 {log.nutrition.protein}g · 碳水{' '}
                                {log.nutrition.carbs}g
                                {(log.components?.length ?? 0) > 1
                                  ? ` · ${log.components!.length}项原料`
                                  : ''}
                              </div>
                            </div>
                          </div>
                          <div className="text-right shrink-0 tabular-nums">
                            <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">
                              {Math.round(log.nutrition.kcal)} kcal
                            </div>
                            <div className="text-[11px] text-[#34C759]">¥{log.cost.toFixed(1)}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}

            {/* Quick duplicate strip for any empty meal that had logs yesterday */}
            {(() => {
              const copyableEmpty = MEALS.filter(
                (m) =>
                  !todayLogs.some((l) => l.mealType === m.id) &&
                  (yesterdayMealMap.get(m.id)?.length ?? 0) > 0
              );
              if (copyableEmpty.length === 0) return null;
              return (
                <div className="flex flex-wrap gap-1.5 px-1 pt-0.5">
                  {copyableEmpty.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => handleDuplicateYesterdayMeal(m.id, m.label)}
                      className="tap-feedback liquid-glass-pill px-3 py-1.5 rounded-full text-[11px] font-semibold text-[#1C1C1E] dark:text-white inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3 text-[#FA114F]" />
                      <span>同昨日{m.label}</span>
                    </button>
                  ))}
                </div>
              );
            })()}
          </>
        )}
      </div>

      {quickLogOpen && (
        <QuickLogModal
          open={quickLogOpen}
          onClose={() => setQuickLogOpen(false)}
          date={selectedDate}
          initialMealType={quickLogMeal}
          foodItems={foodItems}
          batches={batches}
          recipes={recipes}
          dietLogs={dietLogs}
        />
      )}

      {/* === WATCH ENERGY ONLY MODAL === */}
      <BottomSheet
        open={watchModalOpen}
        onClose={() => setWatchModalOpen(false)}
        title="同步 Apple Watch 能量"
        subtitle={`${selectedDate} · 仅同步静息与活动能量，体重独立手动录入`}
      >
        <form onSubmit={handleSaveWatchEnergy} className="space-y-3.5 pb-4">
          {syncNotice && (
            <div className="text-[12px] text-[#34C759] bg-[#34C759]/12 rounded-xl px-3 py-2 font-medium">
              {syncNotice}
            </div>
          )}

          <div className="apple-card p-3.5 space-y-2">
            <label className="block text-[12px] font-semibold text-[#FA114F]">
              方式一：粘贴 iOS 快捷指令拷贝的能量文本
            </label>
            <input
              type="text"
              value={watchPasteText}
              onChange={(e) => handleParseManualWatchText(e.target.value)}
              placeholder='粘贴如 静息 1640 活动 480 或 {"resting":1640,"active":480}'
              className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[13px] outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
            />
          </div>

          <div className="apple-card p-3.5 space-y-3">
            <div className="text-[12px] font-semibold text-[#1C1C1E] dark:text-white">
              方式二：手动填写或编辑今日手表能量
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                  手表静息能量 (kcal)
                </label>
                <input
                  type="number"
                  value={manualResting}
                  onChange={(e) => setManualResting(e.target.value)}
                  placeholder={String(targets.bmrKcal)}
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[15px] font-semibold tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                  手表活动能量 (kcal)
                </label>
                <input
                  type="number"
                  value={manualActive}
                  onChange={(e) => setManualActive(e.target.value)}
                  placeholder="450"
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[15px] font-semibold tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
                />
              </div>
            </div>
          </div>

          <button
            type="submit"
            className="tap-feedback w-full py-3.5 rounded-2xl bg-[#FA114F] text-white text-[15px] font-semibold"
          >
            保存手表能量并刷新缺口
          </button>

          {(todayMetric?.watchRestingKcal || todayMetric?.watchActiveKcal) && (
            <button
              type="button"
              onClick={handleClearWatchEnergy}
              className="tap-feedback w-full py-2.5 rounded-2xl bg-[#FF3B30]/12 text-[#FF3B30] text-[13px] font-semibold flex items-center justify-center gap-1.5"
            >
              <Trash2 className="w-4 h-4" /> 清空当日手表能量数据
            </button>
          )}
        </form>
      </BottomSheet>

      {/* === INDEPENDENT MANUAL WEIGHT MODAL === */}
      <BottomSheet
        open={weightModalOpen}
        onClose={() => setWeightModalOpen(false)}
        title="手动记录体重"
        subtitle="体重仅由手动录入维护，不会受手表同步覆盖"
      >
        <div className="space-y-3.5 pb-4">
          <form onSubmit={handleSaveWeight} className="apple-card p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[12px] font-semibold text-[#1C1C1E] dark:text-white">
                记录日期
              </label>
              <input
                type="date"
                value={weightDate}
                onChange={(e) => {
                  const d = e.target.value;
                  setWeightDate(d);
                  const found = dailyMetrics.find((m) => m.date === d);
                  setManualWeight(found?.weightKg ? String(found.weightKg) : '');
                }}
                className="rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-1.5 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
            </div>

            <div>
              <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                清晨空腹体重 (kg)
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const base = parseFloat(manualWeight) || targets.currentWeightKg;
                    setManualWeight(round1(Math.max(20, base - 0.1)).toFixed(1));
                  }}
                  className="tap-feedback w-10 h-10 rounded-xl bg-[#F7F5F2] dark:bg-white/[0.1] font-bold text-[#1C1C1E] dark:text-white"
                >
                  -0.1
                </button>
                <input
                  type="number"
                  step="0.1"
                  value={manualWeight}
                  onChange={(e) => setManualWeight(e.target.value)}
                  placeholder={targets.currentWeightKg.toFixed(1)}
                  className="flex-1 text-center rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[22px] font-bold font-rounded tabular-nums outline-none focus:ring-2 focus:ring-[#FF6B35] text-[#1C1C1E] dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => {
                    const base = parseFloat(manualWeight) || targets.currentWeightKg;
                    setManualWeight(round1(base + 0.1).toFixed(1));
                  }}
                  className="tap-feedback w-10 h-10 rounded-xl bg-[#F7F5F2] dark:bg-white/[0.1] font-bold text-[#1C1C1E] dark:text-white"
                >
                  +0.1
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="submit"
                className="tap-feedback flex-1 py-3 rounded-2xl bg-[#FF6B35] text-white text-[14px] font-semibold"
              >
                保存体重
              </button>
              {dailyMetrics.find((m) => m.date === weightDate)?.weightKg && (
                <button
                  type="button"
                  onClick={() => handleDeleteWeight(weightDate)}
                  className="tap-feedback px-4 py-3 rounded-2xl bg-[#FF3B30]/12 text-[#FF3B30] text-[13px] font-semibold"
                >
                  删除该日
                </button>
              )}
            </div>
          </form>

          {recentWeightHistory.length > 0 && (
            <div className="apple-card p-3.5 space-y-2">
              <div className="text-[12px] font-semibold text-[#1C1C1E] dark:text-white">
                近期体重记录（点日期编辑，点右侧删除）
              </div>
              <div className="divide-y divide-black/[0.05] dark:divide-white/[0.08] max-h-48 overflow-y-auto">
                {recentWeightHistory.map((m) => (
                  <div
                    key={m.date}
                    className="py-2 flex items-center justify-between text-[13px] tabular-nums"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setWeightDate(m.date);
                        setManualWeight(String(m.weightKg));
                      }}
                      className="flex-1 text-left flex items-center justify-between pr-3"
                    >
                      <span className="text-[#1C1C1E]/80 dark:text-white/85">{m.date}</span>
                      <span className="font-bold text-[#FF6B35]">{m.weightKg?.toFixed(1)} kg</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteWeight(m.date)}
                      className="tap-feedback p-1 text-[#FF3B30]"
                      aria-label={`删除 ${m.date} 体重`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </BottomSheet>

      {/* === MEAL PREP MANAGEMENT MODAL === */}
      <BottomSheet
        open={Boolean(managingPrep)}
        onClose={() => setManagingPrep(null)}
        title={managingPrep?.name ?? '管理冰箱备餐'}
        subtitle="可调整剩余份数、自选餐次入账或报废清理"
      >
        {managingPrep && (
          <div className="space-y-3.5 pb-4">
            {/* Quick Eat custom servings */}
            <div className="apple-card p-3.5 space-y-2.5">
              <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
                记入本顿饮食
              </div>
              <LiquidSegmentedControl
                options={MEALS}
                value={prepEatMeal}
                onChange={setPrepEatMeal}
                variant="accent"
                size="sm"
              />
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  step="0.25"
                  value={prepEatServings}
                  onChange={(e) => setPrepEatServings(e.target.value)}
                  className="flex-1 rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[15px] font-bold tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
                <span className="text-[12px] text-[#1C1C1E]/75 dark:text-white/80">份</span>
                <button
                  type="button"
                  onClick={async () => {
                    const s = parseFloat(prepEatServings);
                    if (!Number.isFinite(s) || s <= 0) return;
                    const created = await consumeMealPrepServing({
                      prepId: managingPrep.id,
                      date: selectedDate,
                      mealType: prepEatMeal,
                      servings: s,
                    });
                    setManagingPrep(null);
                    showToast(`已记入 ${created.qty} 份「${managingPrep.name}」`, 'success', {
                      label: '撤回',
                      onClick: () => deleteDietLogWithRefund(created.id).then(() => undefined),
                    });
                  }}
                  className="tap-feedback px-4 py-2 rounded-xl bg-[#34C759] text-white text-[13px] font-semibold"
                >
                  确认吃掉
                </button>
              </div>
            </div>

            {/* Edit Name & Remaining */}
            <div className="apple-card p-3.5 space-y-2.5">
              <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
                编辑备餐信息
              </div>
              <input
                type="text"
                value={prepEditName}
                onChange={(e) => setPrepEditName(e.target.value)}
                className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[14px] outline-none text-[#1C1C1E] dark:text-white"
              />
              <div className="flex items-center gap-2">
                <span className="text-[12px] text-[#1C1C1E]/75 dark:text-white/80">剩余份数</span>
                <input
                  type="number"
                  step="0.25"
                  value={prepEditRemaining}
                  onChange={(e) => setPrepEditRemaining(e.target.value)}
                  className="flex-1 rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[14px] font-semibold tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                />
                <button
                  type="button"
                  onClick={async () => {
                    const rem = parseFloat(prepEditRemaining);
                    await updateMealPrep(managingPrep.id, {
                      name: prepEditName,
                      remainingServings: Number.isFinite(rem) ? rem : managingPrep.remainingServings,
                    });
                    setManagingPrep(null);
                    showToast('已更新备餐信息');
                  }}
                  className="tap-feedback px-4 py-2 rounded-xl bg-[#FA114F] text-white text-[13px] font-semibold"
                >
                  保存修改
                </button>
              </div>
            </div>

            {/* Discard / Delete MealPrep */}
            <div className="apple-card p-3.5 space-y-2.5">
              <label className="flex items-center gap-2 text-[12px] text-[#1C1C1E]/85 dark:text-white/85">
                <input
                  type="checkbox"
                  checked={prepRefundOnDelete}
                  onChange={(e) => setPrepRefundOnDelete(e.target.checked)}
                  className="accent-[#FA114F]"
                />
                删除时退还剩余份数对应的原始食材库存（误建备餐时勾选；放坏报废则不勾选）
              </label>
              <button
                type="button"
                onClick={async () => {
                  const snap = await deleteMealPrep(managingPrep.id, prepRefundOnDelete);
                  setManagingPrep(null);
                  if (snap) {
                    showToast(`已清理备餐「${snap.prep.name}」`, 'danger', {
                      label: '撤回',
                      onClick: () => restoreMealPrep(snap),
                    });
                  }
                }}
                className="tap-feedback w-full py-2.5 rounded-xl bg-[#FF3B30]/12 text-[#FF3B30] text-[13px] font-semibold flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-4 h-4" /> 删除 / 报废此备餐
              </button>
            </div>
          </div>
        )}
      </BottomSheet>

      {/* === FULL DIET LOG EDIT / DELETE SHEET === */}
      <BottomSheet
        open={Boolean(editingLog)}
        onClose={() => setEditingLog(null)}
        title={editingLog?.titleSnapshot ?? '编辑饮食记录'}
        subtitle="支持编辑全部参数或删除，自动按 FIFO 退还/重算库存与账本"
      >
        {editingLog && (
          <div className="space-y-3.5 pb-4">
            {/* Shared Meal Type Selector */}
            <div className="apple-card p-3 space-y-2">
              <label className="block text-[12px] font-semibold text-[#1C1C1E] dark:text-white">
                所属餐次
              </label>
              <LiquidSegmentedControl
                options={MEALS}
                value={editMealType}
                onChange={setEditMealType}
                variant="accent"
                size="sm"
              />
            </div>

            {/* Single Item Edit */}
            {editingLog.sourceType === 'item' && (
              <div className="apple-card p-3.5 space-y-2.5">
                <label className="block text-[12px] text-[#1C1C1E]/80 dark:text-white/85">
                  修改实际食用量 ({editingLog.unit})
                </label>
                <input
                  type="number"
                  step="0.1"
                  value={editQty}
                  onChange={(e) => setEditQty(e.target.value)}
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2.5 text-[18px] font-bold tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
                />
              </div>
            )}

            {/* Prep Serving Edit (with component-level removal) */}
            {editingLog.sourceType === 'prep' && (
              <div className="apple-card p-3.5 space-y-3">
                <div className="space-y-2">
                  <label className="block text-[12px] text-[#1C1C1E]/80 dark:text-white/85">
                    修改本次食用份数（自动联动冰箱剩份）
                  </label>
                  <input
                    type="number"
                    step="0.25"
                    value={editQty}
                    onChange={(e) => setEditQty(e.target.value)}
                    className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2.5 text-[18px] font-bold tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F] text-[#1C1C1E] dark:text-white"
                  />
                </div>
                {(editingLog.components?.length ?? 0) > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-black/[0.06] dark:border-white/[0.08]">
                    <div className="text-[12px] font-semibold text-[#1C1C1E] dark:text-white">
                      本份所含食材（删除未吃项将同步退减营养）
                    </div>
                    {editPrepComponents.length === 0 ? (
                      <div className="text-[12px] text-[#FF3B30] py-1">
                        已移除全部食材，点击保存将删除本条记录并退减全部营养。
                      </div>
                    ) : (
                      editPrepComponents.map((comp, idx) => (
                        <div
                          key={`${comp.foodItemId}-${idx}`}
                          className="flex items-center justify-between gap-2 text-[13px] bg-[#F7F5F2] dark:bg-white/[0.06] rounded-xl px-2.5 py-1.5"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-[#1C1C1E] dark:text-white">
                              {comp.name}
                            </div>
                            <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75 tabular-nums">
                              {comp.qty} {comp.unit} · {Math.round(comp.nutrition.kcal)} kcal · 蛋白{' '}
                              {comp.nutrition.protein}g
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setEditPrepComponents((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="tap-feedback p-1 text-[#FF3B30] shrink-0"
                            aria-label={`移除 ${comp.name}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Dining Out Full Edit */}
            {editingLog.sourceType === 'dining_out' && (
              <div className="apple-card p-3.5 space-y-2.5">
                <div>
                  <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                    餐品名称
                  </label>
                  <input
                    type="text"
                    value={editOutTitle}
                    onChange={(e) => setEditOutTitle(e.target.value)}
                    className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[14px] outline-none text-[#1C1C1E] dark:text-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                      热量 (kcal)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={editOutKcal}
                      onChange={(e) => setEditOutKcal(e.target.value)}
                      className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                      花费 (¥)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={editOutCost}
                      onChange={(e) => setEditOutCost(e.target.value)}
                      className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                      蛋白 (g)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={editOutProtein}
                      onChange={(e) => setEditOutProtein(e.target.value)}
                      className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-1.5 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                      碳水 (g)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={editOutCarbs}
                      onChange={(e) => setEditOutCarbs(e.target.value)}
                      className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-1.5 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                      脂肪 (g)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={editOutFat}
                      onChange={(e) => setEditOutFat(e.target.value)}
                      className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-2.5 py-1.5 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Composite (Recipe / Quick Cook) Full Edit */}
            {(editingLog.sourceType === 'recipe' || editingLog.sourceType === 'quick_cook') && (
              <div className="apple-card p-3.5 space-y-2.5">
                <div>
                  <label className="block text-[11px] text-[#1C1C1E]/75 dark:text-white/80 mb-1">
                    菜品名称
                  </label>
                  <input
                    type="text"
                    value={editCompTitle}
                    onChange={(e) => setEditCompTitle(e.target.value)}
                    className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[14px] outline-none text-[#1C1C1E] dark:text-white"
                  />
                </div>
                <div className="text-[12px] font-semibold text-[#1C1C1E] dark:text-white">
                  本顿原料明细（删除项或减量后将同步退减营养）
                </div>
                <div className="space-y-1.5">
                  {editCompRows.length === 0 ? (
                    <div className="text-[12px] text-[#FF3B30] py-1">
                      配料已全部移除，保存后将删除此记录并退减全部热量与营养素。
                    </div>
                  ) : (
                    editCompRows.map((row, idx) => {
                      const pantryItem = itemMap.get(row.foodItemId);
                      const refItem = !pantryItem ? getRefFoodById(row.foodItemId) : undefined;
                      const displayName = pantryItem?.name ?? refItem?.name ?? row.name;
                      const displayUnit = pantryItem?.unit ?? refItem?.unit ?? row.unit;
                      const sourceBadge = isRefFoodId(row.foodItemId)
                        ? '国标库'
                        : !pantryItem
                          ? '临时'
                          : null;

                      let rowKcal = 0;
                      if (pantryItem) {
                        rowKcal = computeItemNutrition(pantryItem, row.qty).kcal;
                      } else if (refItem) {
                        rowKcal = computeItemNutrition(refFoodToCalcSource(refItem), row.qty).kcal;
                      } else if (row.fallbackComponent) {
                        const r =
                          row.fallbackComponent.qty > 0
                            ? row.qty / row.fallbackComponent.qty
                            : 1;
                        rowKcal = row.fallbackComponent.nutrition.kcal * r;
                      }

                      return (
                        <div
                          key={`${row.foodItemId}-${idx}`}
                          className="flex items-center justify-between gap-2 text-[13px] bg-[#F7F5F2] dark:bg-white/[0.06] rounded-xl px-2.5 py-1.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-[#1C1C1E] dark:text-white">
                                {displayName}
                              </span>
                              {sourceBadge && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/[0.06] dark:bg-white/[0.12] text-[#1C1C1E]/80 dark:text-white/85 shrink-0">
                                  {sourceBadge}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-[#1C1C1E]/70 dark:text-white/75 tabular-nums">
                              约 {Math.round(rowKcal)} kcal
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <input
                              type="number"
                              step="0.5"
                              value={row.qty}
                              onChange={(e) => {
                                const v = parseFloat(e.target.value) || 0;
                                setEditCompRows((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, qty: v } : x))
                                );
                              }}
                              className="w-16 text-right rounded-lg bg-white dark:bg-black/40 px-2 py-1 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
                            />
                            <span className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 w-5">
                              {displayUnit}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setEditCompRows((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="tap-feedback p-1 text-[#FF3B30]"
                              aria-label={`删除 ${displayName}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                <input
                  type="text"
                  value={editCompSearch}
                  onChange={(e) => setEditCompSearch(e.target.value)}
                  placeholder="搜食材库或内置国标库追加配料..."
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-1.5 text-[12px] outline-none text-[#1C1C1E] dark:text-white"
                />
                {editCompSearch.trim() && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeItems
                      .filter((f) => matchesFoodQuery(f, editCompSearch))
                      .slice(0, 6)
                      .map((cand) => (
                        <button
                          key={cand.id}
                          type="button"
                          onClick={() => {
                            setEditCompRows((prev) => [
                              ...prev,
                              {
                                foodItemId: cand.id,
                                name: cand.name,
                                unit: cand.unit,
                                qty:
                                  cand.unit === '个'
                                    ? 1
                                    : cand.itemRole === 'condiment'
                                      ? 10
                                      : 100,
                              },
                            ]);
                            setEditCompSearch('');
                          }}
                          className="tap-feedback px-2.5 py-1 rounded-lg bg-[#F7F5F2] dark:bg-white/[0.1] text-[11px] text-[#1C1C1E] dark:text-white"
                        >
                          + {cand.name}
                        </button>
                      ))}
                    {CHINA_FOOD_DB.filter((f) =>
                      matchesFoodQuery({ name: f.name, aliases: f.aliases }, editCompSearch)
                    )
                      .slice(0, 6)
                      .map((refFood) => (
                        <button
                          key={`ref-${refFood.refId}`}
                          type="button"
                          onClick={() => {
                            setEditCompRows((prev) => [
                              ...prev,
                              {
                                foodItemId: makeRefFoodId(refFood.refId),
                                name: refFood.name,
                                unit: refFood.unit,
                                qty:
                                  refFood.unit === '个'
                                    ? 1
                                    : refFood.itemRole === 'condiment'
                                      ? 10
                                      : 100,
                              },
                            ]);
                            setEditCompSearch('');
                          }}
                          className="tap-feedback px-2.5 py-1 rounded-lg bg-[#34C759]/15 text-[11px] text-[#34C759]"
                        >
                          + {refFood.name}（国标库）
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}

            {/* Live Nutrition Delta Banner */}
            {editDeltaSummary && editPreviewNutrition && editDeltaSummary.changed && (
              <div
                className={`rounded-2xl px-3.5 py-2.5 text-[12px] space-y-1 tabular-nums ${
                  editDeltaSummary.kcal < 0
                    ? 'bg-[#FF3B30]/12 border border-[#FF3B30]/30'
                    : 'bg-[#34C759]/12 border border-[#34C759]/30'
                }`}
              >
                <div className="flex items-center justify-between font-semibold">
                  <span
                    className={
                      editDeltaSummary.kcal < 0 ? 'text-[#FF3B30]' : 'text-[#34C759]'
                    }
                  >
                    {editDeltaSummary.kcal < 0
                      ? `保存后将同步退减 ${Math.abs(editDeltaSummary.kcal)} kcal`
                      : `保存后将增加 ${editDeltaSummary.kcal} kcal`}
                  </span>
                  <span className="text-[#1C1C1E] dark:text-white">
                    新计 {Math.round(editPreviewNutrition.kcal)} kcal
                  </span>
                </div>
                <div className="text-[11px] text-[#1C1C1E]/85 dark:text-white/85">
                  蛋白 {editDeltaSummary.protein >= 0 ? `+${editDeltaSummary.protein}` : editDeltaSummary.protein}g · 碳水{' '}
                  {editDeltaSummary.carbs >= 0 ? `+${editDeltaSummary.carbs}` : editDeltaSummary.carbs}g · 脂肪{' '}
                  {editDeltaSummary.fat >= 0 ? `+${editDeltaSummary.fat}` : editDeltaSummary.fat}g（含 10 项微量营养素同步更新）
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={handleSaveEditedLog}
              className={`tap-feedback w-full py-3.5 rounded-2xl text-white text-[15px] font-semibold ${
                isEditEmptyRemoval ? 'bg-[#FF3B30]' : 'bg-[#FA114F]'
              }`}
            >
              {isEditEmptyRemoval
                ? '配料已清空 · 删除记录并退减全部营养'
                : editDeltaSummary && editDeltaSummary.kcal < 0
                  ? `保存修改（同步退减 ${Math.abs(editDeltaSummary.kcal)} kcal）`
                  : '保存修改并重算'}
            </button>

            {!isEditEmptyRemoval && (
              <button
                type="button"
                onClick={() => handleDeleteLog(editingLog.id)}
                className="tap-feedback w-full py-3 rounded-2xl bg-[#FF3B30]/12 text-[#FF3B30] text-[14px] font-semibold flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-4 h-4" /> 删除此条记录（退减 {Math.round(editingLog.nutrition.kcal)} kcal 并退还库存）
              </button>
            )}
          </div>
        )}
      </BottomSheet>
    </div>
  );
};
