import { CHINA_FOOD_DB } from '../config/chinaFoodDb';
import { MICRO_NUTRIENTS, type MicroNutrientDef } from '../config/nutrients';
import type { DailyMetric, DietLog, FoodItem, StockBatch, UserSettings } from '../db/schema';
import { getItemStockSummary } from './fifo';
import { round1 } from './nutrition';

export interface DailyScienceTargets {
  bmrKcal: number;
  expenditureKcal: number;
  expenditureSource: 'watch' | 'adaptive' | 'formula';
  targetDeficitKcal: number; // positive number means deficit (e.g., 400), negative means surplus
  targetIntakeKcal: number;
  targetProteinG: number;
  targetFatG: number;
  targetCarbsG: number;
  targetWaterMl: number;
  currentWeightKg: number;
  trendWeightKg: number | null;
  adaptiveTdeeKcal: number | null;
  adaptiveNote: string | null;
  guardrailTriggered: boolean;
}

/** Mifflin-St Jeor BMR formula */
export function calculateBMR(settings: UserSettings, weightKg: number, currentYear = new Date().getFullYear()): number {
  const age = Math.max(15, Math.min(90, currentYear - settings.birthYear));
  const base = 10 * weightKg + 6.25 * settings.heightCm - 5 * age;
  return Math.round(settings.sex === 'male' ? base + 5 : base - 161);
}

/** Compute 7-day rolling trend weight for a target date */
export function computeTrendWeight(metrics: DailyMetric[], targetDate: string): {
  latestWeight: number | null;
  trendWeight: number | null;
} {
  const sorted = metrics
    .filter((m) => m.weightKg && m.weightKg > 20 && m.date <= targetDate)
    .sort((a, b) => b.date.localeCompare(a.date));

  if (sorted.length === 0) return { latestWeight: null, trendWeight: null };

  const latestWeight = sorted[0].weightKg!;
  const recent7 = sorted.slice(0, 7);
  const avg = recent7.reduce((s, m) => s + (m.weightKg || 0), 0) / recent7.length;
  return { latestWeight, trendWeight: round1(avg) };
}

/**
 * Compute adaptive TDEE from past 14 days of intake + trend weight shift.
 * Formula: Real TDEE ≈ AvgDailyIntake - (DeltaTrendWeightKg * 7700 / days)
 */
export function computeAdaptiveTDEE(
  metrics: DailyMetric[],
  logs: DietLog[],
  targetDate: string
): { adaptiveTdee: number | null; note: string | null } {
  const [y, m, d] = targetDate.split('-').map(Number);
  const startDt = new Date(y, m - 1, d - 13);
  const startStr = `${startDt.getFullYear()}-${String(startDt.getMonth() + 1).padStart(2, '0')}-${String(startDt.getDate()).padStart(2, '0')}`;

  const windowWeights = metrics
    .filter((x) => x.weightKg && x.date >= startStr && x.date <= targetDate)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (windowWeights.length < 6) return { adaptiveTdee: null, note: null };

  // Compare first 3 weights average vs last 3 weights average to suppress water noise
  const first3 = windowWeights.slice(0, 3);
  const last3 = windowWeights.slice(-3);
  const firstAvg = first3.reduce((s, x) => s + x.weightKg!, 0) / 3;
  const lastAvg = last3.reduce((s, x) => s + x.weightKg!, 0) / 3;
  const deltaKg = lastAvg - firstAvg;

  const toDayNum = (iso: string) => {
    const [yy, mm, dd] = iso.split('-').map(Number);
    return Math.floor(Date.UTC(yy, mm - 1, dd) / 86400000);
  };
  const firstMidDay = first3.reduce((s, x) => s + toDayNum(x.date), 0) / 3;
  const lastMidDay = last3.reduce((s, x) => s + toDayNum(x.date), 0) / 3;
  const realDaySpan = Math.max(4, Math.round(lastMidDay - firstMidDay));

  const dailyKcalMap = new Map<string, number>();
  for (const l of logs) {
    if (l.date >= startStr && l.date <= targetDate) {
      dailyKcalMap.set(l.date, (dailyKcalMap.get(l.date) || 0) + l.nutrition.kcal);
    }
  }
  if (dailyKcalMap.size < 7) return { adaptiveTdee: null, note: null };

  const avgIntake =
    Array.from(dailyKcalMap.values()).reduce((s, v) => s + v, 0) / dailyKcalMap.size;

  const inferred = Math.round(avgIntake - (deltaKg * 7700) / realDaySpan);
  if (inferred < 1000 || inferred > 5000) return { adaptiveTdee: null, note: null };

  const direction =
    deltaKg < -0.15
      ? `近两周趋势体重下降 ${Math.abs(deltaKg).toFixed(1)}kg，实测消耗约 ${inferred} kcal/天`
      : deltaKg > 0.15
        ? `近两周趋势体重上升 ${deltaKg.toFixed(1)}kg，实测消耗约 ${inferred} kcal/天`
        : `近两周体重平稳，实测维持消耗约 ${inferred} kcal/天`;

  return { adaptiveTdee: inferred, note: direction };
}

/** Calculate today's scientific calorie & macro targets anchored to Watch expenditure & trend weight */
export function calculateDailyTargets(
  settings: UserSettings,
  todayMetric: DailyMetric | undefined,
  allMetrics: DailyMetric[],
  allLogs: DietLog[],
  targetDate: string,
  options?: { skipAdaptive?: boolean }
): DailyScienceTargets {
  const { latestWeight, trendWeight } = computeTrendWeight(allMetrics, targetDate);
  const currentWeightKg = todayMetric?.weightKg ?? latestWeight ?? 68;
  const weightForFormula = trendWeight ?? currentWeightKg;

  const bmrKcal = calculateBMR(settings, weightForFormula);

  const { adaptiveTdee, note } =
    settings.adaptiveCalibrationEnabled && !options?.skipAdaptive
      ? computeAdaptiveTDEE(allMetrics, allLogs, targetDate)
      : { adaptiveTdee: null, note: null };

  let expenditureKcal: number;
  let expenditureSource: 'watch' | 'adaptive' | 'formula' = 'formula';

  if (
    todayMetric &&
    ((todayMetric.watchRestingKcal ?? 0) > 0 || (todayMetric.watchActiveKcal ?? 0) > 0)
  ) {
    const resting = todayMetric.watchRestingKcal || bmrKcal;
    const active = todayMetric.watchActiveKcal || 0;
    expenditureKcal = Math.round(resting + active + (todayMetric.manualExerciseKcal || 0));
    expenditureSource = 'watch';
  } else if (settings.adaptiveCalibrationEnabled && adaptiveTdee !== null) {
    expenditureKcal = Math.round(adaptiveTdee + (todayMetric?.manualExerciseKcal || 0));
    expenditureSource = 'adaptive';
  } else {
    expenditureKcal = Math.round(bmrKcal * settings.activityFactor + (todayMetric?.manualExerciseKcal || 0));
  }

  // Science-based weekly weight change rate -> daily deficit
  let rawDeficit = 0;
  if (settings.goalMode === 'cut') {
    rawDeficit = Math.round((weightForFormula * (settings.weeklyRatePct / 100) * 7700) / 7);
  } else if (settings.goalMode === 'bulk') {
    rawDeficit = -Math.round((weightForFormula * (Math.min(0.4, settings.weeklyRatePct) / 100) * 7700) / 7);
  }

  // Safety floor: never recommend below BMR or hard floor (1200F / 1500M)
  const floorKcal = Math.max(bmrKcal, settings.sex === 'female' ? 1200 : 1500);
  let targetIntakeKcal = Math.round(expenditureKcal - rawDeficit);
  let guardrailTriggered = false;

  if (settings.goalMode === 'cut' && targetIntakeKcal < floorKcal) {
    targetIntakeKcal = floorKcal;
    guardrailTriggered = true;
  }

  const targetDeficitKcal = expenditureKcal - targetIntakeKcal;

  // Macro allocation: anchor Protein & minimum Fat, allocate remaining kcal to Carbs
  const targetProteinG = Math.round(weightForFormula * settings.proteinPerKg);
  const targetFatG = Math.round(Math.max(weightForFormula * settings.fatPerKg, (targetIntakeKcal * 0.2) / 9));
  const remainingCarbsKcal = Math.max(0, targetIntakeKcal - targetProteinG * 4 - targetFatG * 9);
  const targetCarbsG = Math.round(remainingCarbsKcal / 4);

  // Water target: weight * mlPerKg + bonus for high active burn
  const activeBonusMl = (todayMetric?.watchActiveKcal ?? 0) >= 400 ? 350 : 0;
  const targetWaterMl = Math.round((weightForFormula * settings.waterMlPerKg + activeBonusMl) / 50) * 50;

  return {
    bmrKcal,
    expenditureKcal,
    expenditureSource,
    targetDeficitKcal,
    targetIntakeKcal,
    targetProteinG,
    targetFatG,
    targetCarbsG,
    targetWaterMl,
    currentWeightKg,
    trendWeightKg: trendWeight,
    adaptiveTdeeKcal: adaptiveTdee,
    adaptiveNote: note,
    guardrailTriggered,
  };
}

export interface NutrientStatus {
  def: MicroNutrientDef;
  target: number;
  current: number;
  /** Percentage of target (0..200+) */
  pct: number;
  status: 'low' | 'ok' | 'high';
  periodLabel: string;
}

export interface NutrientSuggestion {
  nutrient: NutrientStatus;
  inStockFoods: Array<{ foodItemId: string; name: string; remainingQty: number; unit: string; per100Val: number }>;
  catalogFoods: Array<{ refId: string; name: string; categoryId: string; unit: 'g' | 'ml' | '个' | '袋' | '勺' | '粒'; per100Val: number }>;
}

/**
 * Evaluate all 10 micronutrients using their scientific cycle:
 * - 'daily': today's intake
 * - 'weekly_bank': cumulative 7-day bank (e.g. Omega-3)
 * - 'rolling_7d': 7-day average (e.g. Calcium, Iron, Magnesium)
 */
export function evaluateMicronutrients(
  settings: UserSettings,
  logs: DietLog[],
  targetDate: string
): NutrientStatus[] {
  const [y, m, d] = targetDate.split('-').map(Number);
  const weekStartDt = new Date(y, m - 1, d - 6);
  const weekStartStr = `${weekStartDt.getFullYear()}-${String(weekStartDt.getMonth() + 1).padStart(2, '0')}-${String(weekStartDt.getDate()).padStart(2, '0')}`;

  const todayLogs = logs.filter((l) => l.date === targetDate);
  const weekLogs = logs.filter((l) => l.date >= weekStartStr && l.date <= targetDate);
  const loggedDaysCount = Math.max(1, new Set(weekLogs.map((l) => l.date)).size);

  return MICRO_NUTRIENTS.map((def) => {
    const target =
      settings.sex === 'male' && def.targetMale
        ? def.targetMale
        : settings.sex === 'female' && def.targetFemale
          ? def.targetFemale
          : def.target;

    let current = 0;
    let periodLabel = '今日';

    if (def.cycle === 'daily') {
      current = todayLogs.reduce((s, l) => s + (l.nutrition.micros[def.key] || 0), 0);
      periodLabel = '今日';
    } else if (def.cycle === 'weekly_bank') {
      current = weekLogs.reduce((s, l) => s + (l.nutrition.micros[def.key] || 0), 0);
      periodLabel = '近7天储蓄';
    } else {
      const total7 = weekLogs.reduce((s, l) => s + (l.nutrition.micros[def.key] || 0), 0);
      current = total7 / loggedDaysCount;
      periodLabel = '7日日均';
    }

    current = round1(current);
    const pct = target > 0 ? Math.round((current / target) * 100) : 0;

    let status: 'low' | 'ok' | 'high' = 'ok';
    if (def.isUpperLimit) {
      status = pct > 100 ? 'high' : 'ok';
    } else {
      status = pct < 65 ? 'low' : 'ok';
    }

    return { def, target, current, pct, status, periodLabel };
  });
}

/**
 * Find clearly low micronutrients and recommend foods — PRIORITIZING edible items currently in stock!
 * Excludes condiments so we never recommend eating 150g of soy sauce or salt.
 */
export function buildNutrientSuggestions(
  statuses: NutrientStatus[],
  foodItems: FoodItem[],
  batches: StockBatch[],
  maxAlerts = 2,
  options?: { suppressDaily?: boolean }
): NutrientSuggestion[] {
  const lowItems = statuses
    .filter((s) => {
      if (s.def.isUpperLimit || s.status !== 'low') return false;
      if (options?.suppressDaily && s.def.cycle === 'daily') return false;
      return true;
    })
    .sort((a, b) => a.pct - b.pct)
    .slice(0, maxAlerts);

  return lowItems.map((nutrient) => {
    const key = nutrient.def.key;

    // 1. First priority: user's pantry edible items (excluding condiments) with remaining stock > 0
    const inStockFoods = foodItems
      .filter(
        (item) =>
          !item.isArchived &&
          item.itemRole !== 'condiment' &&
          item.categoryId !== 'condiments' &&
          (item.nutrition.micros[key] || 0) > 0
      )
      .map((item) => {
        const stock = getItemStockSummary(batches, item.id);
        const rawVal = item.nutrition.micros[key] || 0;
        const typicalPortion =
          item.basisMode === 'perServing'
            ? 1
            : item.unit === 'ml'
              ? 250
              : 150;
        const portionContribution =
          item.basisMode === 'perServing' ? rawVal * typicalPortion : (rawVal * typicalPortion) / 100;
        return {
          foodItemId: item.id,
          name: item.name,
          remainingQty: stock.remainingQty,
          unit: item.unit,
          per100Val: rawVal,
          _score: portionContribution,
        };
      })
      .filter((x) => x.remainingQty > 0)
      .sort((a, b) => b._score - a._score)
      .slice(0, 2)
      .map(({ _score: _omit, ...rest }) => rest);

    // 2. Fallback: built-in offline Chinese food DB (excluding condiments & items already suggested)
    const inStockNames = new Set(inStockFoods.map((f) => f.name));
    const catalogFoods = CHINA_FOOD_DB.filter(
      (ref) =>
        ref.itemRole !== 'condiment' &&
        ref.categoryId !== 'condiments' &&
        (ref.micros[key] || 0) > 0 &&
        !inStockNames.has(ref.name)
    )
      .sort((a, b) => (b.micros[key] || 0) - (a.micros[key] || 0))
      .slice(0, 2)
      .map((ref) => ({
        refId: ref.refId,
        name: ref.name,
        categoryId: ref.categoryId,
        unit: ref.unit,
        per100Val: ref.micros[key] || 0,
      }));

    return { nutrient, inStockFoods, catalogFoods };
  });
}

/** Parse clipboard payload from iOS Shortcut ("同步手表数据" — Energy ONLY, weight is manually logged) */
export interface WatchSyncPayload {
  date?: string;
  restingKcal?: number;
  activeKcal?: number;
}

export function parseWatchClipboardText(raw: string): WatchSyncPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Try JSON format: {"resting":1620,"active":480,"date":"2026-11-28"}
  try {
    const obj = JSON.parse(trimmed);
    if (obj && typeof obj === 'object') {
      const restingKcal = Number(obj.resting ?? obj.restingKcal ?? obj.basal ?? 0) || undefined;
      const activeKcal = Number(obj.active ?? obj.activeKcal ?? 0) || undefined;
      const date = typeof obj.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.date) ? obj.date : undefined;
      if (restingKcal !== undefined || activeKcal !== undefined) {
        return { date, restingKcal, activeKcal };
      }
    }
  } catch {
    // Fallback to labeled text parsing
  }

  // 2. Fallback plain text: "静息 1620 活动 480"
  const restM = trimmed.match(/(?:静息|基础|resting)[^\d]*(\d+(?:\.\d+)?)/i);
  const actM = trimmed.match(/(?:活动|运动|active)[^\d]*(\d+(?:\.\d+)?)/i);

  const restingKcal = restM ? Math.round(parseFloat(restM[1])) : undefined;
  const activeKcal = actM ? Math.round(parseFloat(actM[1])) : undefined;

  if (restingKcal !== undefined || activeKcal !== undefined) {
    return { restingKcal, activeKcal };
  }
  return null;
}
