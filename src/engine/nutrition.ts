import type { FoodItem, NutritionProfile } from '../db/schema';

export function emptyNutrition(): NutritionProfile {
  return { kcal: 0, protein: 0, fat: 0, carbs: 0, micros: {} };
}

/** Scale an item's nutrition profile for a given consumed quantity */
export function computeItemNutrition(item: Pick<FoodItem, 'basisMode' | 'nutrition'>, qty: number): NutritionProfile {
  const factor = item.basisMode === 'perServing' ? qty : qty / 100;
  const micros: Record<string, number> = {};
  for (const [k, v] of Object.entries(item.nutrition.micros || {})) {
    if (typeof v === 'number' && !Number.isNaN(v)) {
      micros[k] = round2(v * factor);
    }
  }
  return {
    kcal: round1(item.nutrition.kcal * factor),
    protein: round1(item.nutrition.protein * factor),
    fat: round1(item.nutrition.fat * factor),
    carbs: round1(item.nutrition.carbs * factor),
    micros,
  };
}

/** Scale any NutritionProfile by a multiplier (e.g. servingsEaten / totalServings) */
export function scaleNutrition(profile: NutritionProfile, factor: number): NutritionProfile {
  const micros: Record<string, number> = {};
  for (const [k, v] of Object.entries(profile.micros || {})) {
    micros[k] = round2(v * factor);
  }
  return {
    kcal: round1(profile.kcal * factor),
    protein: round1(profile.protein * factor),
    fat: round1(profile.fat * factor),
    carbs: round1(profile.carbs * factor),
    micros,
  };
}

/** Sum an array of NutritionProfiles */
export function sumNutrition(list: NutritionProfile[]): NutritionProfile {
  const acc = emptyNutrition();
  for (const item of list) {
    acc.kcal += item.kcal || 0;
    acc.protein += item.protein || 0;
    acc.fat += item.fat || 0;
    acc.carbs += item.carbs || 0;
    for (const [k, v] of Object.entries(item.micros || {})) {
      acc.micros[k] = (acc.micros[k] || 0) + (v || 0);
    }
  }
  acc.kcal = round1(acc.kcal);
  acc.protein = round1(acc.protein);
  acc.fat = round1(acc.fat);
  acc.carbs = round1(acc.carbs);
  for (const k of Object.keys(acc.micros)) {
    acc.micros[k] = round2(acc.micros[k]);
  }
  return acc;
}

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
