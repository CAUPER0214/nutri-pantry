import type { FoodUnit } from '../db/schema';
import { round1 } from './nutrition';

export interface ParsedNutritionLabel {
  basisAmount: number;
  unit: FoodUnit;
  kcal?: number;
  energyKj?: number;
  protein?: number;
  fat?: number;
  carbs?: number;
  micros: Record<string, number>;
  detectedFields: string[];
}

/**
 * Pure offline parser tailored for Chinese GB 28050 nutrition labels scanned via iPhone Live Text ("扫描文本").
 * Handles:
 * - "每100克" / "每100毫升" / "每份(30克)" -> normalizes all numbers to per 100g/ml automatically!
 * - Energy in kJ -> automatically converts to kcal (÷ 4.184)
 * - Protein, Fat, Saturated Fat, Carbs, Sugar, Dietary Fiber, Sodium, Calcium, Potassium, Iron, Magnesium, Vitamin C
 */
export function parseChineseNutritionText(rawText: string): ParsedNutritionLabel {
  const text = rawText
    .replace(/[：:]/g, ' ')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/\s+/g, ' ')
    .trim();

  // 1. Detect basis (每100g / 每100ml / 每份30g)
  let basisAmount = 100;
  let unit: FoodUnit = 'g';

  const mlBasis = text.match(/每\s*(\d+(?:\.\d+)?)\s*(?:毫升|ml|mL)/i);
  const gBasis = text.match(/每\s*(\d+(?:\.\d+)?)\s*(?:克|g)/i);
  const servingBasis = text.match(/每份\s*\(?\s*(\d+(?:\.\d+)?)\s*(克|g|毫升|ml|mL)/i);

  if (servingBasis) {
    basisAmount = parseFloat(servingBasis[1]) || 100;
    unit = /毫升|ml/i.test(servingBasis[2]) ? 'ml' : 'g';
  } else if (mlBasis) {
    basisAmount = parseFloat(mlBasis[1]) || 100;
    unit = 'ml';
  } else if (gBasis) {
    basisAmount = parseFloat(gBasis[1]) || 100;
    unit = 'g';
  }

  const normFactor = basisAmount > 0 ? 100 / basisAmount : 1;
  const detectedFields: string[] = [];
  const micros: Record<string, number> = {};

  // Helper to extract numeric value after a keyword
  const extract = (pattern: RegExp): number | undefined => {
    const m = text.match(pattern);
    if (!m) return undefined;
    const val = parseFloat(m[1]);
    return Number.isFinite(val) ? val : undefined;
  };

  // 2. Energy (kJ vs kcal)
  let kcal: number | undefined;
  let energyKj: number | undefined;
  const kjVal = extract(/能量\s*(\d+(?:\.\d+)?)\s*(?:千焦|kj)/i);
  const kcalVal = extract(/能量\s*(\d+(?:\.\d+)?)\s*(?:千卡|大卡|kcal)/i);
  const bareEnergy = extract(/能量\s*(\d+(?:\.\d+)?)/);

  if (kcalVal !== undefined) {
    kcal = round1(kcalVal * normFactor);
    detectedFields.push(`能量 ${kcal} kcal`);
  } else if (kjVal !== undefined) {
    energyKj = round1(kjVal * normFactor);
    kcal = round1((kjVal / 4.184) * normFactor);
    detectedFields.push(`能量 ${energyKj} kJ → ${kcal} kcal`);
  } else if (bareEnergy !== undefined) {
    // Chinese labels default to kJ when > 100 without unit; heuristic safely treats as kJ if >= 200 or explicit kJ exists in text
    if (/千焦|kj/i.test(text) || bareEnergy >= 200) {
      energyKj = round1(bareEnergy * normFactor);
      kcal = round1((bareEnergy / 4.184) * normFactor);
      detectedFields.push(`能量 ${energyKj} kJ → ${kcal} kcal`);
    } else {
      kcal = round1(bareEnergy * normFactor);
      detectedFields.push(`能量 ${kcal} kcal`);
    }
  }

  // 3. Macros
  const proteinRaw = extract(/蛋白质?\s*(\d+(?:\.\d+)?)\s*(?:克|g)?/i);
  const protein = proteinRaw !== undefined ? round1(proteinRaw * normFactor) : undefined;
  if (protein !== undefined) detectedFields.push(`蛋白质 ${protein}g`);

  // Match total fat without accidentally matching saturated/trans fat (even when OCR inserts spaces)
  const textWithoutSubFats = text
    .replace(/(?:饱和|反式)\s*脂肪(?:酸)?\s*\d+(?:\.\d+)?\s*(?:克|g)?/gi, ' ')
    .replace(/不饱和\s*脂肪(?:酸)?\s*\d+(?:\.\d+)?\s*(?:克|g)?/gi, ' ');
  const fatMatch = textWithoutSubFats.match(/脂肪\s*(\d+(?:\.\d+)?)\s*(?:克|g)?/i);
  const fat = fatMatch ? round1(parseFloat(fatMatch[1]) * normFactor) : undefined;
  if (fat !== undefined) detectedFields.push(`脂肪 ${fat}g`);

  const carbsRaw = extract(/(?:总)?碳水(?:化合物)?\s*(\d+(?:\.\d+)?)\s*(?:克|g)?/i);
  const carbs = carbsRaw !== undefined ? round1(carbsRaw * normFactor) : undefined;
  if (carbs !== undefined) detectedFields.push(`碳水 ${carbs}g`);

  // 4. Micros
  const satFatRaw = extract(/饱和\s*脂肪(?:酸)?\s*(\d+(?:\.\d+)?)\s*(?:克|g)?/i);
  if (satFatRaw !== undefined) {
    micros.satFat = round1(satFatRaw * normFactor);
    detectedFields.push(`饱和脂肪 ${micros.satFat}g`);
  }

  const omega3Mg = extract(/(?:omega[-\s]*3|ω[-\s]*3|epa\s*\+\s*dha|α[-\s]*亚麻酸)\s*(\d+(?:\.\d+)?)\s*(?:毫克|mg)/i);
  const omega3G = extract(/(?:omega[-\s]*3|ω[-\s]*3|epa\s*\+\s*dha|α[-\s]*亚麻酸)\s*(\d+(?:\.\d+)?)\s*(?:克|g)/i);
  if (omega3G !== undefined) {
    micros.omega3 = round1(omega3G * normFactor);
    detectedFields.push(`Omega-3 ${micros.omega3}g`);
  } else if (omega3Mg !== undefined) {
    micros.omega3 = Math.round((omega3Mg / 1000) * normFactor * 100) / 100;
    detectedFields.push(`Omega-3 ${micros.omega3}g`);
  }

  const fiberRaw = extract(/膳食纤维\s*(\d+(?:\.\d+)?)\s*(?:克|g)?/i);
  if (fiberRaw !== undefined) {
    micros.fiber = round1(fiberRaw * normFactor);
    detectedFields.push(`膳食纤维 ${micros.fiber}g`);
  }

  const sugarRaw = extract(/(?:添加糖|游离糖|(?<!无)糖)\s*(\d+(?:\.\d+)?)\s*(?:克|g)/i);
  if (sugarRaw !== undefined) {
    micros.sugar = round1(sugarRaw * normFactor);
    detectedFields.push(`糖 ${micros.sugar}g`);
  }

  const sodiumRaw = extract(/钠\s*(\d+(?:\.\d+)?)\s*(?:毫克|mg)?/i);
  if (sodiumRaw !== undefined) {
    micros.sodium = round1(sodiumRaw * normFactor);
    detectedFields.push(`钠 ${micros.sodium}mg`);
  }

  const calciumRaw = extract(/钙\s*(\d+(?:\.\d+)?)\s*(?:毫克|mg)?/i);
  if (calciumRaw !== undefined) {
    micros.calcium = round1(calciumRaw * normFactor);
    detectedFields.push(`钙 ${micros.calcium}mg`);
  }

  const potassiumRaw = extract(/钾\s*(\d+(?:\.\d+)?)\s*(?:毫克|mg)?/i);
  if (potassiumRaw !== undefined) {
    micros.potassium = round1(potassiumRaw * normFactor);
    detectedFields.push(`钾 ${micros.potassium}mg`);
  }

  const ironRaw = extract(/铁\s*(\d+(?:\.\d+)?)\s*(?:毫克|mg)?/i);
  if (ironRaw !== undefined) {
    micros.iron = round1(ironRaw * normFactor);
    detectedFields.push(`铁 ${micros.iron}mg`);
  }

  const magnesiumRaw = extract(/镁\s*(\d+(?:\.\d+)?)\s*(?:毫克|mg)?/i);
  if (magnesiumRaw !== undefined) {
    micros.magnesium = round1(magnesiumRaw * normFactor);
    detectedFields.push(`镁 ${micros.magnesium}mg`);
  }

  const vitCRaw = extract(/(?:维生素\s*C|维C)\s*(\d+(?:\.\d+)?)\s*(?:毫克|mg)?/i);
  if (vitCRaw !== undefined) {
    micros.vitC = round1(vitCRaw * normFactor);
    detectedFields.push(`维C ${micros.vitC}mg`);
  }

  return {
    basisAmount,
    unit,
    kcal,
    energyKj,
    protein,
    fat,
    carbs,
    micros,
    detectedFields,
  };
}
