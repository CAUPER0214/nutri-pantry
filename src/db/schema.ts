import type { CustomMeasure } from '../config/categories';

export type FoodUnit = 'g' | 'ml' | '个' | '袋' | '勺' | '粒';
export type BasisMode = 'per100' | 'perServing';
export type ItemRole = 'food' | 'condiment' | 'supplement';
export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export interface NutritionProfile {
  kcal: number;
  protein: number;
  fat: number;
  carbs: number;
  /** Extensible micronutrient dictionary (fiber, sugar, sodium, potassium, satFat, omega3, calcium, iron, magnesium, vitC, ...) */
  micros: Record<string, number>;
}

export interface CategoryRecord {
  id: string;
  name: string;
  emoji: string;
  color: string;
  bgTint: string;
  sortOrder: number;
  hideWhenEmpty?: boolean;
  isCondimentZone?: boolean;
}

export interface FoodItem {
  id: string;
  categoryId: string;
  itemRole: ItemRole;
  name: string;
  pinyin?: string;
  aliases: string[];
  barcode?: string;
  unit: FoodUnit;
  basisMode: BasisMode;
  servingWeightG?: number;
  customMeasures: CustomMeasure[];
  nutrition: NutritionProfile;
  /** True when quickly added from shopping list before entering nutrition table */
  nutritionPending: boolean;
  lowStockThreshold: number;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
  meta?: Record<string, unknown>;
}

export interface StockBatch {
  id: string;
  foodItemId: string;
  purchaseDate: string; // YYYY-MM-DD
  initialQty: number;
  remainingQty: number;
  totalPrice: number;
  unitPrice: number; // totalPrice / initialQty
  expiryDate?: string;
  status: 'active' | 'depleted' | 'discarded';
  note?: string;
  createdAt: string;
  meta?: Record<string, unknown>;
}

export interface RecipeIngredient {
  foodItemId: string;
  defaultQty: number;
  optional?: boolean;
}

export interface Recipe {
  id: string;
  name: string;
  defaultServings: number;
  items: RecipeIngredient[];
  note?: string;
  createdAt: string;
  updatedAt: string;
  meta?: Record<string, unknown>;
}

export interface BatchAllocation {
  batchId: string;
  foodItemId: string;
  qty: number;
  unitPriceSnapshot: number;
  cost: number;
}

export interface MealPrep {
  id: string;
  name: string;
  createdDate: string; // YYYY-MM-DD
  totalServings: number;
  remainingServings: number;
  totalNutrition: NutritionProfile;
  totalCost: number;
  sourceItems: Array<{ foodItemId: string; name: string; qty: number; unit: FoodUnit }>;
  batchAllocations: BatchAllocation[];
  status: 'active' | 'finished';
  meta?: Record<string, unknown>;
}

export interface DietLogComponent {
  foodItemId: string;
  name: string;
  qty: number;
  unit: FoodUnit;
  nutrition: NutritionProfile;
  cost: number;
  batchAllocations: BatchAllocation[];
}

export interface DietLog {
  id: string;
  date: string; // YYYY-MM-DD
  mealType: MealType;
  sourceType: 'item' | 'recipe' | 'quick_cook' | 'prep' | 'dining_out';
  foodItemId?: string;
  recipeId?: string;
  prepId?: string;
  titleSnapshot: string;
  qty: number;
  unit: string;
  /** Immutable snapshot (recomputed only on explicit user edit) */
  nutrition: NutritionProfile;
  cost: number;
  batchAllocations: BatchAllocation[];
  /** Detailed sub-items when sourceType is 'recipe' or 'quick_cook' so every item can be re-edited later */
  components?: DietLogComponent[];
  createdAt: string;
  meta?: Record<string, unknown>;
}

export interface StockAdjustment {
  id: string;
  date: string; // YYYY-MM-DD
  foodItemId: string;
  batchId?: string;
  deltaQty: number; // negative for loss/calibration reduction
  reason: 'spoilage' | 'audit' | 'bone_peel' | 'bottle_empty';
  lossCost: number;
  /** Exact batches touched so any calibration/write-off can be cleanly reverted */
  batchAllocations?: BatchAllocation[];
  /** Snapshot of batch state before positive adjustment for exact undo */
  createdBatchId?: string;
  note?: string;
  createdAt: string;
}

export interface ShoppingItem {
  id: string;
  foodItemId?: string;
  name: string;
  categoryId: string;
  plannedQty: number;
  unit: FoodUnit;
  estimatedTotalPrice: number;
  checked: boolean;
  note?: string;
  createdAt: string;
}

export interface WaterLogEntry {
  time: string; // HH:mm
  ml: number;
}

export interface DailyMetric {
  date: string; // YYYY-MM-DD (Primary key)
  weightKg?: number;
  watchRestingKcal?: number;
  watchActiveKcal?: number;
  manualExerciseKcal?: number;
  waterMl: number;
  waterLogs: WaterLogEntry[];
  note?: string;
  updatedAt: string;
  meta?: Record<string, unknown>;
}

export type GoalMode = 'cut' | 'maintain' | 'bulk';

export interface UserSettings {
  id: 'default';
  schemaVersion: number;
  sex: 'male' | 'female';
  birthYear: number;
  heightCm: number;
  activityFactor: number; // 1.2 - 1.9 fallback when no Apple Watch data
  goalMode: GoalMode;
  /** Target weekly weight change as % of body weight (e.g., 0.5 = -0.5%/wk for cut) */
  weeklyRatePct: number;
  /** Protein target grams per kg body weight (1.6 - 2.2) */
  proteinPerKg: number;
  /** Minimum fat grams per kg body weight (0.7 - 0.9) */
  fatPerKg: number;
  /** Water target ml per kg body weight (30 - 35) */
  waterMlPerKg: number;
  waterQuickAmounts: [number, number];
  /** Remember user's preferred Hero view ('rings' | 'bars') */
  heroViewMode: 'rings' | 'bars';
  adaptiveCalibrationEnabled: boolean;
  lastBackupAt?: string;
  updatedAt: string;
}

export interface FullBackupPayload {
  app: 'nutri-pantry-pwa';
  schemaVersion: number;
  exportedAt: string;
  data: {
    categories: CategoryRecord[];
    foodItems: FoodItem[];
    stockBatches: StockBatch[];
    recipes: Recipe[];
    mealPreps: MealPrep[];
    dietLogs: DietLog[];
    stockAdjustments: StockAdjustment[];
    shoppingItems: ShoppingItem[];
    dailyMetrics: DailyMetric[];
    userSettings: UserSettings[];
  };
}
