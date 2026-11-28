export type NutrientCycle = 'daily' | 'weekly_bank' | 'rolling_7d';

export interface MicroNutrientDef {
  key: string;
  label: string;
  shortLabel: string;
  unit: string;
  group: 'gut' | 'fluid' | 'cardio' | 'vitality';
  groupLabel: string;
  cycle: NutrientCycle;
  /** Default daily target (or weekly target if cycle === 'weekly_bank') */
  target: number;
  /** Optional upper limit (for sodium, sugar, satFat) */
  isUpperLimit?: boolean;
  /** Optional male/female daily overrides */
  targetMale?: number;
  targetFemale?: number;
  benefit: string;
  color: string;
}

/**
 * 10 high-leverage micronutrients that respond noticeably to diet adjustments.
 * Adding a new nutrient in future iterations only requires adding an entry here.
 */
export const MICRO_NUTRIENTS: MicroNutrientDef[] = [
  {
    key: 'fiber',
    label: '膳食纤维',
    shortLabel: '纤维',
    unit: 'g',
    group: 'gut',
    groupLabel: '肠道与控食欲',
    cycle: 'daily',
    target: 28,
    benefit: '改善排便、稳餐后血糖、提升减脂期饱腹感',
    color: '#34C759',
  },
  {
    key: 'sugar',
    label: '添加糖 / 游离糖',
    shortLabel: '添加糖',
    unit: 'g',
    group: 'gut',
    groupLabel: '肠道与控食欲',
    cycle: 'daily',
    target: 25,
    isUpperLimit: true,
    benefit: '减少午后犯困、控痘抗糖化、减少暴食波动',
    color: '#FF9500',
  },
  {
    key: 'sodium',
    label: '钠 (Sodium)',
    shortLabel: '钠',
    unit: 'mg',
    group: 'fluid',
    groupLabel: '消水肿与血压',
    cycle: 'daily',
    target: 2000,
    isUpperLimit: true,
    benefit: '控制水肿与体重假性暴涨、稳定血压',
    color: '#FF3B30',
  },
  {
    key: 'potassium',
    label: '钾 (Potassium)',
    shortLabel: '钾',
    unit: 'mg',
    group: 'fluid',
    groupLabel: '消水肿与血压',
    cycle: 'daily',
    target: 2500,
    benefit: '钠的黄金拮抗剂，高效消水肿、防运动抽筋',
    color: '#30B0C7',
  },
  {
    key: 'satFat',
    label: '饱和脂肪',
    shortLabel: '饱和脂',
    unit: 'g',
    group: 'cardio',
    groupLabel: '抗炎与心血管',
    cycle: 'daily',
    target: 20,
    isUpperLimit: true,
    benefit: '控制坏胆固醇 (LDL) 与慢性炎症风险',
    color: '#FF9500',
  },
  {
    key: 'omega3',
    label: 'Omega-3',
    shortLabel: 'Omega-3',
    unit: 'g',
    group: 'cardio',
    groupLabel: '抗炎与心血管',
    cycle: 'weekly_bank',
    /** Weekly bank target: ~2.5g EPA+DHA or ~7g total Omega-3 per week; here unified on total Omega-3 grams/week */
    target: 7.0,
    benefit: '按周储蓄即可（每周 1~2 次深海鱼或坚果/鱼油），抗炎护脑护心血管',
    color: '#007AFF',
  },
  {
    key: 'calcium',
    label: '钙 (Calcium)',
    shortLabel: '钙',
    unit: 'mg',
    group: 'vitality',
    groupLabel: '精力、睡眠与骨骼',
    cycle: 'rolling_7d',
    target: 800,
    benefit: '维护骨密度与神经肌肉放松，国人饮食最常偏低项',
    color: '#5856D6',
  },
  {
    key: 'iron',
    label: '铁 (Iron)',
    shortLabel: '铁',
    unit: 'mg',
    group: 'vitality',
    groupLabel: '精力、睡眠与骨骼',
    cycle: 'rolling_7d',
    target: 12,
    targetMale: 12,
    targetFemale: 18,
    benefit: '改善易疲劳乏力、提升运动耐力与红润气色',
    color: '#AF52DE',
  },
  {
    key: 'magnesium',
    label: '镁 (Magnesium)',
    shortLabel: '镁',
    unit: 'mg',
    group: 'vitality',
    groupLabel: '精力、睡眠与骨骼',
    cycle: 'rolling_7d',
    target: 350,
    targetMale: 380,
    targetFemale: 320,
    benefit: '改善深度睡眠、缓解紧张焦虑、加速肌肉恢复',
    color: '#00C7BE',
  },
  {
    key: 'vitC',
    label: '维生素 C',
    shortLabel: '维C',
    unit: 'mg',
    group: 'vitality',
    groupLabel: '精力、睡眠与骨骼',
    cycle: 'daily',
    target: 100,
    benefit: '促铁吸收与免疫抗氧化（烹调约有 20~30% 热损耗，宜搭生鲜果蔬）',
    color: '#FF9500',
  },
];

export const MICRO_MAP: Record<string, MicroNutrientDef> = Object.fromEntries(
  MICRO_NUTRIENTS.map((m) => [m.key, m])
);
