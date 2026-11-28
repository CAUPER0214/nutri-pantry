import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  RotateCcw,
  Trash2,
  User,
} from 'lucide-react';
import {
  addWaterIntake,
  consumeMealPrepServing,
  deleteDietLogWithRefund,
  editSingleDietLogQty,
  logSingleFood,
  updateUserSettings,
  upsertDailyMetric,
} from '../db/actions';
import { createId, db, offsetDateISO, todayISO } from '../db/database';
import type {
  DailyMetric,
  DietLog,
  FoodItem,
  MealPrep,
  MealType,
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
import { round1, round2, sumNutrition } from '../engine/nutrition';
import { BottomSheet } from '../components/BottomSheet';
import { MorphingRingsCard } from '../components/MorphingRingsCard';
import { QuickLogModal } from '../components/QuickLogModal';
import { FeedbackButton, useToast } from '../components/ToastContext';

interface SummaryPageProps {
  selectedDate: string;
  onChangeDate: (d: string) => void;
  settings: UserSettings;
  foodItems: FoodItem[];
  batches: StockBatch[];
  recipes: Recipe[];
  mealPreps: MealPrep[];
  dietLogs: DietLog[];
  dailyMetrics: DailyMetric[];
  onOpenSettings: () => void;
}

const MEALS: Array<{ id: MealType; label: string }> = [
  { id: 'breakfast', label: '早餐' },
  { id: 'lunch', label: '午餐' },
  { id: 'dinner', label: '晚餐' },
  { id: 'snack', label: '加餐' },
];

export const SummaryPage: React.FC<SummaryPageProps> = ({
  selectedDate,
  onChangeDate,
  settings,
  foodItems,
  batches,
  recipes,
  mealPreps,
  dietLogs,
  dailyMetrics,
  onOpenSettings,
}) => {
  const { showToast } = useToast();
  const [quickLogOpen, setQuickLogOpen] = useState(false);
  const [quickLogMeal, setQuickLogMeal] = useState<MealType>('lunch');

  const [watchModalOpen, setWatchModalOpen] = useState(false);
  const [watchPasteText, setWatchPasteText] = useState('');
  const [manualResting, setManualResting] = useState('');
  const [manualActive, setManualActive] = useState('');
  const [manualWeight, setManualWeight] = useState('');
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  const [editingLog, setEditingLog] = useState<DietLog | null>(null);
  const [editQty, setEditQty] = useState('');
  const [expandedSugKey, setExpandedSugKey] = useState<string | null>(null);

  const todayMetric = useMemo(
    () => dailyMetrics.find((m) => m.date === selectedDate),
    [dailyMetrics, selectedDate]
  );

  const todayLogs = useMemo(
    () => dietLogs.filter((l) => l.date === selectedDate),
    [dietLogs, selectedDate]
  );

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

  const suggestions = useMemo(
    () =>
      todayLogs.length > 0
        ? buildNutrientSuggestions(microStatuses, foodItems, batches, 2)
        : [],
    [microStatuses, foodItems, batches, todayLogs.length]
  );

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

  const openWatchSheet = async () => {
    setManualResting(todayMetric?.watchRestingKcal ? String(todayMetric.watchRestingKcal) : '');
    setManualActive(todayMetric?.watchActiveKcal ? String(todayMetric.watchActiveKcal) : '');
    setManualWeight(todayMetric?.weightKg ? String(todayMetric.weightKg) : '');
    setSyncNotice(null);

    try {
      const clip = await navigator.clipboard.readText();
      const parsed = parseWatchClipboardText(clip);
      if (parsed) {
        if (parsed.restingKcal) setManualResting(String(parsed.restingKcal));
        if (parsed.activeKcal) setManualActive(String(parsed.activeKcal));
        if (parsed.weightKg) setManualWeight(String(parsed.weightKg));
        setSyncNotice('已自动识别剪贴板里的手表数据，核对后点击保存即可！');
      }
    } catch {
      // Clipboard requires user paste fallback
    }
    setWatchModalOpen(true);
  };

  const handleSaveWatchAndWeight = async (e: React.FormEvent) => {
    e.preventDefault();
    const patch: Partial<DailyMetric> = {};
    const r = parseFloat(manualResting);
    const a = parseFloat(manualActive);
    const w = parseFloat(manualWeight);
    if (Number.isFinite(r) && r > 0) patch.watchRestingKcal = Math.round(r);
    if (Number.isFinite(a) && a >= 0) patch.watchActiveKcal = Math.round(a);
    if (Number.isFinite(w) && w > 20) patch.weightKg = round1(w);
    await upsertDailyMetric(selectedDate, patch);
    setWatchModalOpen(false);
    showToast('已更新手表消耗与体重', 'warm');
  };

  const handleParseManualWatchText = (text: string) => {
    setWatchPasteText(text);
    const parsed = parseWatchClipboardText(text);
    if (!parsed) return;
    if (parsed.restingKcal) setManualResting(String(parsed.restingKcal));
    if (parsed.activeKcal) setManualActive(String(parsed.activeKcal));
    if (parsed.weightKg) setManualWeight(String(parsed.weightKg));
    setSyncNotice('已成功解析粘贴的手表数据！');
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
    await db.shoppingItems.put({
      id: createId('shop'),
      name: food.name,
      categoryId: food.categoryId,
      plannedQty: food.unit === '个' ? 10 : 300,
      unit: food.unit,
      estimatedTotalPrice: 0,
      checked: false,
      createdAt: new Date().toISOString(),
    });
  };

  const waterMl = todayMetric?.waterMl ?? 0;
  const waterPct = Math.min(100, (waterMl / Math.max(targets.targetWaterMl, 1)) * 100);

  const formattedDate = useMemo(() => {
    const [y, m, d] = selectedDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][dt.getDay()];
    return `${m}月${d}日 ${weekday}${selectedDate === todayISO() ? ' · 今天' : ''}`;
  }, [selectedDate]);

  return (
    <div className="space-y-3.5 pb-6">
      {/* Apple Health Large Title Header */}
      <header className="pt-2 pb-1 flex items-end justify-between">
        <div>
          <div className="flex items-center gap-1 text-[12px] font-medium text-[#1C1C1E]/75 dark:text-white/80">
            <button
              type="button"
              onClick={() => onChangeDate(offsetDateISO(selectedDate, -1))}
              className="tap-feedback p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span>{formattedDate}</span>
            <button
              type="button"
              onClick={() => onChangeDate(offsetDateISO(selectedDate, 1))}
              className="tap-feedback p-1 rounded-full hover:bg-black/5 dark:hover:bg-white/10"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <h1 className="text-[30px] font-bold tracking-tight leading-tight mt-0.5 text-[#1C1C1E] dark:text-white">摘要</h1>
        </div>
        <div className="flex items-center gap-2 pb-1">
          <button
            type="button"
            onClick={openWatchSheet}
            className="tap-feedback h-9 px-3.5 rounded-full bg-white dark:bg-[#1C1C1E] shadow-sm border border-black/[0.04] dark:border-white/[0.08] inline-flex items-center justify-center text-[12px] font-semibold text-[#1C1C1E] dark:text-white leading-none"
          >
            <span className="leading-none -translate-y-[0.5px]">同步手表</span>
          </button>
          <button
            type="button"
            onClick={onOpenSettings}
            className="tap-feedback w-9 h-9 rounded-full bg-white dark:bg-[#1C1C1E] shadow-sm border border-black/[0.04] dark:border-white/[0.08] flex items-center justify-center text-[#1C1C1E] dark:text-white"
            aria-label="身体档案与设置"
          >
            <User className="w-4 h-4" />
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
                  {/* Clickable top section: progress bar + expand benefit detail */}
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
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-black/[0.06] dark:bg-white/[0.1] text-[#1C1C1E]/75 dark:text-white/80 shrink-0">
                          {sug.nutrient.periodLabel}
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0 tabular-nums">
                        <span className="text-[13px] font-bold text-[#FF6B35]">
                          {sug.nutrient.current}
                        </span>
                        <span className="text-[11px] text-[#1C1C1E]/65 dark:text-white/70">
                          / {sug.nutrient.target} {sug.nutrient.def.unit}
                        </span>
                        <ChevronDown
                          className={`w-3.5 h-3.5 text-[#1C1C1E]/50 dark:text-white/60 transition-transform duration-200 ${
                            isExpanded ? 'rotate-180' : ''
                          }`}
                        />
                      </div>
                    </div>

                    {/* Visual gap progress bar */}
                    <div className="flex items-center gap-2">
                      <div className="flex-1 h-1.5 rounded-full bg-black/[0.08] dark:bg-white/[0.12] overflow-hidden">
                        <div
                          className="h-full rounded-full bg-gradient-to-r from-[#FF6B35] to-[#FFB300] spring-morph"
                          style={{ width: `${Math.max(4, pct)}%` }}
                        />
                      </div>
                      <span className="text-[10px] tabular-nums text-[#1C1C1E]/70 dark:text-white/75 shrink-0">
                        还差 <strong className="text-[#FF6B35]">{gap}</strong> {sug.nutrient.def.unit}
                      </span>
                    </div>
                  </button>

                  {/* Collapsible science explanation */}
                  {isExpanded && (
                    <p className="text-[11px] text-[#1C1C1E]/80 dark:text-white/80 bg-black/[0.04] dark:bg-white/[0.06] rounded-xl px-2.5 py-2 leading-relaxed">
                      {sug.nutrient.def.benefit}
                    </p>
                  )}

                  {/* Interactive Action Strip: 1-tap quick log from pantry OR 1-tap add to shopping */}
                  {sug.inStockFoods.length > 0 ? (
                    <div className="space-y-1.5 pt-1 border-t border-black/[0.05] dark:border-white/[0.08]">
                      <div className="text-[11px] font-medium text-[#1C1C1E]/75 dark:text-white/80">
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
                                <div className="text-[11px] text-[#1C1C1E]/65 dark:text-white/70 tabular-nums">
                                  库剩 <span className="text-[#34C759] font-semibold">{f.remainingQty}</span> {f.unit}
                                </div>
                              </div>
                              <FeedbackButton
                                onClick={async () => {
                                  await logSingleFood({
                                    date: selectedDate,
                                    mealType: 'snack',
                                    foodItemId: f.foodItemId,
                                    qty: defaultPortion,
                                  });
                                }}
                                doneLabel="已入账"
                                toastMessage={`已快速记入 ${defaultPortion}${f.unit}「${f.name}」并扣减库存`}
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
                      <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">
                        食材库暂无高含量食材，一键加入下次采购：
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {sug.catalogFoods.map((cf) => (
                          <FeedbackButton
                            key={cf.refId}
                            onClick={() => handleQuickAddSuggestedToShop(cf)}
                            doneLabel="已加采购"
                            toastMessage={`已将「${cf.name}」加入待采购清单`}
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

      {/* Dual KPI Cards: Weight + Daily Cost */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={openWatchSheet}
          className="tap-feedback apple-card p-3.5 text-left"
        >
          <div className="flex items-center justify-between text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
            <span>体重</span>
            <span className="text-[11px] text-[#1C1C1E]/65 dark:text-white/70 font-normal">点击录入</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1">
            <span className="text-[24px] font-bold font-rounded tabular-nums leading-none text-[#1C1C1E] dark:text-white">
              {todayMetric?.weightKg ? todayMetric.weightKg.toFixed(1) : targets.currentWeightKg.toFixed(1)}
            </span>
            <span className="text-[12px] text-[#1C1C1E]/70 dark:text-white/75">kg</span>
          </div>
          <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75 mt-1 tabular-nums">
            {targets.trendWeightKg ? `7日均值 ${targets.trendWeightKg} kg` : '未录入今日体重'}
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
          <div className="mt-2 space-y-0.5 text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
            <div>自制食材批次：¥{todayCost.home.toFixed(1)}</div>
            <div>外食 / 外卖：¥{todayCost.out.toFixed(1)}</div>
          </div>
        </div>
      </div>

      {/* Daily Water Intake Card */}
      <div className="apple-card p-3.5">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-baseline gap-2">
            <span className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">今日饮水</span>
            <span className="text-[14px] font-bold font-rounded tabular-nums text-[#FF6B35]">
              {waterMl}
              <span className="text-[11px] font-normal text-[#1C1C1E]/70 dark:text-white/75">
                {' '}
                / {targets.targetWaterMl} ml
              </span>
            </span>
          </div>
          {waterMl > 0 && (
            <button
              type="button"
              onClick={async () => {
                await addWaterIntake(selectedDate, -settings.waterQuickAmounts[0]);
                showToast(`已撤回 ${settings.waterQuickAmounts[0]} ml`, 'warm');
              }}
              className="tap-feedback text-[11px] text-[#1C1C1E]/80 dark:text-white/85 flex items-center gap-0.5 px-1.5 py-0.5 rounded-lg"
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
                onClick={() => addWaterIntake(selectedDate, amt)}
                doneLabel={`+${amt}`}
                toastMessage={`已记录饮水 +${amt} ml`}
                className="px-2.5 py-1 rounded-full bg-[#FF6B35]/15 text-[#FF6B35] text-[12px] font-semibold tabular-nums"
                doneClassName="px-2.5 py-1 rounded-full bg-[#34C759] text-white text-[12px] font-semibold tabular-nums"
              >
                +{amt}
              </FeedbackButton>
            ))}
          </div>
        </div>
      </div>

      {/* Active Fridge Meal Preps */}
      {activePreps.length > 0 && (
        <div className="apple-card p-3.5 space-y-2">
          <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">冰箱熟菜 / 备餐剩份</div>
          {activePreps.map((prep) => {
            const perServingKcal = Math.round(prep.totalNutrition.kcal / prep.totalServings);
            const perServingCost = round1(prep.totalCost / prep.totalServings);
            return (
              <div
                key={prep.id}
                className="flex items-center justify-between bg-[#F7F5F2] dark:bg-white/[0.05] rounded-2xl px-3 py-2.5"
              >
                <div>
                  <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">{prep.name}</div>
                  <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
                    剩 {prep.remainingServings}/{prep.totalServings} 份 · 每份 {perServingKcal} kcal · ¥{perServingCost}
                  </div>
                </div>
                <FeedbackButton
                  onClick={() =>
                    consumeMealPrepServing({
                      prepId: prep.id,
                      date: selectedDate,
                      mealType: 'dinner',
                      servings: 1,
                    }).then(() => undefined)
                  }
                  doneLabel="已入账"
                  toastMessage={`已记录 1 份「${prep.name}」`}
                  className="px-3 py-1.5 rounded-full bg-[#34C759] text-white text-[12px] font-semibold"
                  doneClassName="px-3 py-1.5 rounded-full bg-[#1C1C1E] dark:bg-white text-white dark:text-black text-[12px] font-semibold"
                >
                  + 吃1份
                </FeedbackButton>
              </div>
            );
          })}
        </div>
      )}

      {/* Meal Logs Section */}
      <div className="space-y-2.5 pt-1">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-[18px] font-bold tracking-tight">饮食记录</h2>
          <button
            type="button"
            onClick={() => {
              setQuickLogMeal('lunch');
              setQuickLogOpen(true);
            }}
            className="tap-feedback h-9 px-3.5 rounded-full bg-[#FA114F] text-white text-[13px] font-semibold inline-flex items-center justify-center gap-1 leading-none shadow-sm shadow-[#FA114F]/25"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span className="leading-none -translate-y-[0.5px]">快速记录</span>
          </button>
        </div>

        {todayLogs.length === 0 ? (
          <div className="apple-card p-6 text-center space-y-2">
            <p className="text-[14px] text-[#8E8E93]">今天还没有记录饮食</p>
            <p className="text-[12px] text-[#8E8E93]/80">
              点击上方「+ 快速记录」记一顿，或点右上角 👤 一键加载示范数据体验全部功能！
            </p>
          </div>
        ) : (
          MEALS.map((meal) => {
            const logs = todayLogs.filter((l) => l.mealType === meal.id);
            if (logs.length === 0) return null;
            const mealKcal = Math.round(logs.reduce((s, l) => s + l.nutrition.kcal, 0));
            const mealCost = round1(logs.reduce((s, l) => s + l.cost, 0));

            return (
              <div key={meal.id} className="apple-card overflow-hidden">
                <div className="px-4 py-2.5 flex items-center justify-between border-b border-black/[0.05] dark:border-white/[0.06]">
                  <div className="flex items-baseline gap-2">
                    <span className="text-[14px] font-semibold">{meal.label}</span>
                    <span className="text-[12px] text-[#8E8E93] tabular-nums">
                      {mealKcal} kcal · ¥{mealCost}
                    </span>
                  </div>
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
                </div>

                <div className="divide-y divide-black/[0.04] dark:divide-white/[0.06]">
                  {logs.map((log) => (
                    <button
                      key={log.id}
                      type="button"
                      onClick={() => {
                        setEditingLog(log);
                        setEditQty(String(log.qty));
                      }}
                      className="tap-feedback w-full px-4 py-2.5 flex items-center justify-between text-left active:bg-black/[0.03] dark:active:bg-white/[0.04]"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="text-[14px] font-medium truncate">{log.titleSnapshot}</div>
                        <div className="text-[11px] text-[#8E8E93] tabular-nums">
                          {log.qty} {log.unit} · 蛋白 {log.nutrition.protein}g · 碳水 {log.nutrition.carbs}g
                        </div>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <div className="text-[14px] font-semibold">{Math.round(log.nutrition.kcal)} kcal</div>
                        <div className="text-[11px] text-[#34C759]">¥{log.cost.toFixed(1)}</div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            );
          })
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
        />
      )}

      {/* Watch Sync & Weight Modal */}
      <BottomSheet
        open={watchModalOpen}
        onClose={() => setWatchModalOpen(false)}
        title="同步 Apple Watch 与每日体重"
        subtitle={`${selectedDate} · 零公网，通过本地剪贴板 2 秒同步`}
      >
        <form onSubmit={handleSaveWatchAndWeight} className="space-y-3.5 pb-4">
          {syncNotice && (
            <div className="text-[12px] text-[#34C759] bg-[#34C759]/12 rounded-xl px-3 py-2 font-medium">
              {syncNotice}
            </div>
          )}

          <div className="apple-card p-3.5 space-y-2">
            <label className="block text-[12px] font-semibold text-[#FA114F]">
              方式一：粘贴 iOS 快捷指令拷贝的文本
            </label>
            <input
              type="text"
              value={watchPasteText}
              onChange={(e) => handleParseManualWatchText(e.target.value)}
              placeholder='粘贴如 {"resting":1640,"active":480,"weight":68.4}'
              className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[13px] outline-none focus:ring-2 focus:ring-[#FA114F]"
            />
          </div>

          <div className="apple-card p-3.5 space-y-3">
            <div className="text-[12px] font-semibold text-[#8E8E93]">方式二：直接填写或微调今日实测数据</div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">手表静息能量 (kcal)</label>
                <input
                  type="number"
                  value={manualResting}
                  onChange={(e) => setManualResting(e.target.value)}
                  placeholder={String(targets.bmrKcal)}
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[15px] font-semibold tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F]"
                />
              </div>
              <div>
                <label className="block text-[11px] text-[#8E8E93] mb-1">手表活动能量 (kcal)</label>
                <input
                  type="number"
                  value={manualActive}
                  onChange={(e) => setManualActive(e.target.value)}
                  placeholder="450"
                  className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[15px] font-semibold tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F]"
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-[#8E8E93] mb-1">今日清晨体重 (kg)</label>
              <input
                type="number"
                step="0.1"
                value={manualWeight}
                onChange={(e) => setManualWeight(e.target.value)}
                placeholder="68.4"
                className="w-full rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2 text-[18px] font-bold font-rounded tabular-nums outline-none focus:ring-2 focus:ring-[#FF6B35]"
              />
            </div>
          </div>

          <button
            type="submit"
            className="tap-feedback w-full py-3.5 rounded-2xl bg-[#FA114F] text-white text-[15px] font-semibold"
          >
            保存并刷新科学缺口
          </button>
        </form>
      </BottomSheet>

      {/* Edit / Delete Logged Diet Entry Sheet */}
      <BottomSheet
        open={Boolean(editingLog)}
        onClose={() => setEditingLog(null)}
        title={editingLog?.titleSnapshot ?? '编辑饮食记录'}
        subtitle="修改或删除后将自动按 FIFO 退还/补扣库存并重算账本"
      >
        {editingLog && (
          <div className="space-y-3.5 pb-4">
            {editingLog.sourceType === 'item' && (
              <div className="apple-card p-3.5 space-y-2.5">
                <label className="block text-[12px] text-[#8E8E93]">修改实际食用量 ({editingLog.unit})</label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="0.1"
                    value={editQty}
                    onChange={(e) => setEditQty(e.target.value)}
                    className="flex-1 rounded-xl bg-[#F7F5F2] dark:bg-black/40 px-3 py-2.5 text-[18px] font-bold tabular-nums outline-none focus:ring-2 focus:ring-[#FA114F]"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const q = parseFloat(editQty);
                      if (q > 0) {
                        await editSingleDietLogQty(editingLog.id, q);
                        setEditingLog(null);
                        showToast('已修改用量并重算库存与成本');
                      }
                    }}
                    className="tap-feedback px-5 py-2.5 rounded-xl bg-[#FA114F] text-white text-[14px] font-semibold"
                  >
                    保存重算
                  </button>
                </div>
              </div>
            )}

            {editingLog.components && editingLog.components.length > 0 && (
              <div className="apple-card p-3.5 space-y-1.5">
                <div className="text-[12px] font-semibold text-[#8E8E93]">本顿包含原料明细</div>
                {editingLog.components.map((c, idx) => (
                  <div key={idx} className="flex justify-between text-[13px] tabular-nums">
                    <span>
                      {c.name} × {c.qty} {c.unit}
                    </span>
                    <span className="text-[#8E8E93]">
                      {Math.round(c.nutrition.kcal)} kcal · ¥{c.cost.toFixed(2)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <button
              type="button"
              onClick={async () => {
                await deleteDietLogWithRefund(editingLog.id);
                setEditingLog(null);
                showToast('已删除并退还对应库存', 'danger');
              }}
              className="tap-feedback w-full py-3 rounded-2xl bg-[#FF3B30]/12 text-[#FF3B30] text-[14px] font-semibold flex items-center justify-center gap-1.5"
            >
              <Trash2 className="w-4 h-4" /> 删除此条记录（自动退还库存）
            </button>
          </div>
        )}
      </BottomSheet>
    </div>
  );
};
