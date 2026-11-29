import Dexie, { type Table } from 'dexie';
import { DEFAULT_CATEGORIES } from '../config/categories';
import type {
  CategoryRecord,
  DailyMetric,
  DietLog,
  FoodItem,
  FullBackupPayload,
  MealPrep,
  Recipe,
  ShoppingItem,
  StockAdjustment,
  StockBatch,
  UserSettings,
} from './schema';

export const CURRENT_SCHEMA_VERSION = 1;

export class NutriPantryDB extends Dexie {
  categories!: Table<CategoryRecord, string>;
  foodItems!: Table<FoodItem, string>;
  stockBatches!: Table<StockBatch, string>;
  recipes!: Table<Recipe, string>;
  mealPreps!: Table<MealPrep, string>;
  dietLogs!: Table<DietLog, string>;
  stockAdjustments!: Table<StockAdjustment, string>;
  shoppingItems!: Table<ShoppingItem, string>;
  dailyMetrics!: Table<DailyMetric, string>;
  userSettings!: Table<UserSettings, string>;

  constructor() {
    super('NutriPantryLocalDB');

    this.version(1).stores({
      categories: 'id, sortOrder',
      foodItems: 'id, categoryId, itemRole, barcode, isArchived, name',
      stockBatches: 'id, foodItemId, purchaseDate, status',
      recipes: 'id, name, updatedAt',
      mealPreps: 'id, createdDate, status',
      dietLogs: 'id, date, mealType, foodItemId, sourceType, createdAt',
      stockAdjustments: 'id, date, foodItemId, batchId',
      shoppingItems: 'id, foodItemId, categoryId, checked',
      dailyMetrics: 'date',
      userSettings: 'id',
    });
  }
}

export const db = new NutriPantryDB();

export const DEFAULT_USER_SETTINGS: UserSettings = {
  id: 'default',
  schemaVersion: CURRENT_SCHEMA_VERSION,
  sex: 'male',
  birthYear: 1996,
  heightCm: 175,
  activityFactor: 1.4,
  goalMode: 'cut',
  weeklyRatePct: 0.6,
  proteinPerKg: 1.8,
  fatPerKg: 0.8,
  waterMlPerKg: 33,
  waterQuickAmounts: [250, 500],
  heroViewMode: 'rings',
  adaptiveCalibrationEnabled: true,
  updatedAt: new Date().toISOString(),
};

export function createId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export function todayISO(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function offsetDateISO(baseDate: string, deltaDays: number): string {
  const [y, m, d] = baseDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** Ensure default categories and user settings exist on first boot */
export async function initializeLocalDB(): Promise<void> {
  const catCount = await db.categories.count();
  if (catCount === 0) {
    await db.categories.bulkPut(
      DEFAULT_CATEGORIES.map((c) => ({
        id: c.id,
        name: c.name,
        emoji: c.emoji,
        color: c.color,
        bgTint: c.bgTint,
        sortOrder: c.sortOrder,
        hideWhenEmpty: c.hideWhenEmpty,
        isCondimentZone: c.isCondimentZone,
      }))
    );
  }

  const settings = await db.userSettings.get('default');
  if (!settings) {
    await db.userSettings.put({ ...DEFAULT_USER_SETTINGS, updatedAt: new Date().toISOString() });
  }
}

/** Export complete versioned JSON backup (100% local, zero cloud) */
export async function exportFullBackup(): Promise<FullBackupPayload> {
  const [
    categories,
    foodItems,
    stockBatches,
    recipes,
    mealPreps,
    dietLogs,
    stockAdjustments,
    shoppingItems,
    dailyMetrics,
    userSettings,
  ] = await Promise.all([
    db.categories.toArray(),
    db.foodItems.toArray(),
    db.stockBatches.toArray(),
    db.recipes.toArray(),
    db.mealPreps.toArray(),
    db.dietLogs.toArray(),
    db.stockAdjustments.toArray(),
    db.shoppingItems.toArray(),
    db.dailyMetrics.toArray(),
    db.userSettings.toArray(),
  ]);

  const now = new Date().toISOString();
  await db.userSettings.update('default', { lastBackupAt: now });

  return {
    app: 'nutri-pantry-pwa',
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: now,
    data: {
      categories,
      foodItems,
      stockBatches,
      recipes,
      mealPreps,
      dietLogs,
      stockAdjustments,
      shoppingItems,
      dailyMetrics,
      userSettings,
    },
  };
}

export interface BackupSummary {
  exportedAt: string;
  schemaVersion: number;
  foodCount: number;
  batchCount: number;
  dietLogCount: number;
  metricCount: number;
  recipeCount: number;
}

/** Validate a parsed JSON backup object before allowing restore */
export function validateBackupPayload(raw: unknown): FullBackupPayload {
  if (!raw || typeof raw !== 'object') {
    throw new Error('无效的备份文件格式，请选择本应用导出的 JSON 备份。');
  }
  const payload = raw as Partial<FullBackupPayload>;
  if (payload.app !== 'nutri-pantry-pwa' || !payload.data || typeof payload.data !== 'object') {
    throw new Error('无效的备份文件格式，请选择本应用导出的 JSON 备份。');
  }
  if (typeof payload.schemaVersion === 'number' && payload.schemaVersion > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `该备份来自更新版本（v${payload.schemaVersion}），请先升级应用后再导入。`
    );
  }
  const tableKeys = [
    'categories',
    'foodItems',
    'stockBatches',
    'recipes',
    'mealPreps',
    'dietLogs',
    'stockAdjustments',
    'shoppingItems',
    'dailyMetrics',
    'userSettings',
  ] as const;

  for (const key of tableKeys) {
    const val = payload.data[key];
    if (val !== undefined && !Array.isArray(val)) {
      throw new Error(`备份文件数据损坏（字段 ${key} 格式异常），已阻止导入以保护本机数据。`);
    }
  }

  return payload as FullBackupPayload;
}

export function summarizeBackupPayload(payload: FullBackupPayload): BackupSummary {
  const d = payload.data;
  return {
    exportedAt: payload.exportedAt || '未知时间',
    schemaVersion: payload.schemaVersion || 1,
    foodCount: d.foodItems?.length ?? 0,
    batchCount: d.stockBatches?.length ?? 0,
    dietLogCount: d.dietLogs?.length ?? 0,
    metricCount: d.dailyMetrics?.length ?? 0,
    recipeCount: d.recipes?.length ?? 0,
  };
}

/** Restore complete database from a versioned JSON backup */
export async function importFullBackup(rawPayload: FullBackupPayload): Promise<void> {
  const payload = validateBackupPayload(rawPayload);

  await db.transaction(
    'rw',
    [
      db.categories,
      db.foodItems,
      db.stockBatches,
      db.recipes,
      db.mealPreps,
      db.dietLogs,
      db.stockAdjustments,
      db.shoppingItems,
      db.dailyMetrics,
      db.userSettings,
    ],
    async () => {
      await Promise.all([
        db.categories.clear(),
        db.foodItems.clear(),
        db.stockBatches.clear(),
        db.recipes.clear(),
        db.mealPreps.clear(),
        db.dietLogs.clear(),
        db.stockAdjustments.clear(),
        db.shoppingItems.clear(),
        db.dailyMetrics.clear(),
        db.userSettings.clear(),
      ]);

      const d = payload.data;
      if (d.categories?.length) await db.categories.bulkPut(d.categories);
      if (d.foodItems?.length) await db.foodItems.bulkPut(d.foodItems);
      if (d.stockBatches?.length) await db.stockBatches.bulkPut(d.stockBatches);
      if (d.recipes?.length) await db.recipes.bulkPut(d.recipes);
      if (d.mealPreps?.length) await db.mealPreps.bulkPut(d.mealPreps);
      if (d.dietLogs?.length) await db.dietLogs.bulkPut(d.dietLogs);
      if (d.stockAdjustments?.length) await db.stockAdjustments.bulkPut(d.stockAdjustments);
      if (d.shoppingItems?.length) await db.shoppingItems.bulkPut(d.shoppingItems);
      if (d.dailyMetrics?.length) await db.dailyMetrics.bulkPut(d.dailyMetrics);
      if (d.userSettings?.length) await db.userSettings.bulkPut(d.userSettings);
    }
  );

  await initializeLocalDB();
}

/** Export diet logs as UTF-8 BOM CSV for Excel / Apple Numbers */
export async function exportDietLogsCSV(): Promise<string> {
  const logs = await db.dietLogs.orderBy('date').reverse().toArray();
  const header = ['日期', '餐次', '名称', '数量', '单位', '热量(kcal)', '蛋白质(g)', '脂肪(g)', '碳水(g)', '膳食纤维(g)', '钠(mg)', '成本(¥)'];
  const mealMap: Record<string, string> = {
    breakfast: '早餐',
    lunch: '午餐',
    dinner: '晚餐',
    snack: '加餐',
  };
  const rows = logs.map((l) => [
    l.date,
    mealMap[l.mealType] || l.mealType,
    `"${l.titleSnapshot.replace(/"/g, '""')}"`,
    l.qty,
    l.unit,
    l.nutrition.kcal.toFixed(1),
    l.nutrition.protein.toFixed(1),
    l.nutrition.fat.toFixed(1),
    l.nutrition.carbs.toFixed(1),
    (l.nutrition.micros.fiber ?? 0).toFixed(1),
    (l.nutrition.micros.sodium ?? 0).toFixed(0),
    l.cost.toFixed(2),
  ]);
  return '\uFEFF' + [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
}
