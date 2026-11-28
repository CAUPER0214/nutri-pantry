export interface CategoryConfig {
  id: string;
  name: string;
  emoji: string;
  color: string;
  bgTint: string;
  sortOrder: number;
  /** Hidden in pantry grid until at least one item belongs to it */
  hideWhenEmpty?: boolean;
  /** Shown as the dedicated bottom condiment section */
  isCondimentZone?: boolean;
  keywords: string[];
  defaultUnit: 'g' | 'ml' | '个' | '袋' | '勺' | '粒';
}

export const DEFAULT_CATEGORIES: CategoryConfig[] = [
  {
    id: 'meat_egg_seafood',
    name: '肉蛋水产',
    emoji: '🥩',
    color: '#FF3B30',
    bgTint: 'rgba(255,59,48,0.10)',
    sortOrder: 1,
    defaultUnit: 'g',
    keywords: [
      '鸡', '牛', '猪', '羊', '鸭', '鹅', '肉', '蛋', '鱼', '虾', '蟹', '贝',
      '三文鱼', '青花鱼', '鳕鱼', '金枪鱼', '牛肉', '鸡胸', '鸡腿', '排骨', '里脊',
      '培根', '火腿', '豆腐', '豆干', '腐竹', '千张',
    ],
  },
  {
    id: 'dairy_drink',
    name: '乳品饮品',
    emoji: '🥛',
    color: '#FF6B35',
    bgTint: 'rgba(255,107,53,0.12)',
    sortOrder: 2,
    defaultUnit: 'ml',
    keywords: [
      '奶', '牛奶', '酸奶', '鲜奶', '纯奶', '脱脂', '全脂', '羊奶', '豆浆',
      '燕麦奶', '椰奶', '奶酪', '芝士', '咖啡', '拿铁', '茶', '果汁', '饮料',
    ],
  },
  {
    id: 'veg_fruit',
    name: '蔬菜水果',
    emoji: '🥬',
    color: '#34C759',
    bgTint: 'rgba(52,199,89,0.10)',
    sortOrder: 3,
    defaultUnit: 'g',
    keywords: [
      '菜', '青菜', '菠菜', '西兰花', '花菜', '生菜', '油麦', '西红柿', '番茄',
      '黄瓜', '西葫芦', '萝卜', '土豆', '洋葱', '茄子', '辣椒', '彩椒', '青椒',
      '芦笋', '蘑菇', '香菇', '金针菇', '木耳', '海带', '豆芽', '玉米',
      '苹果', '香蕉', '橙', '橘', '猕猴桃', '草莓', '蓝莓', '牛油果', '葡萄', '梨', '柚子', '瓜',
    ],
  },
  {
    id: 'staple_grain',
    name: '主食谷物',
    emoji: '🍚',
    color: '#FF9500',
    bgTint: 'rgba(255,149,0,0.10)',
    sortOrder: 4,
    defaultUnit: 'g',
    keywords: [
      '米', '大米', '糙米', '藜麦', '燕麦', '麦片', '面', '面条', '意面', '挂面',
      '荞麦', '全麦', '吐司', '面包', '馒头', '包子', '饺子', '红薯', '紫薯',
      '山药', '芋头', '南瓜', '粉条', '粉丝', '年糕', '杂粮', '绿豆', '红豆', '黑豆',
    ],
  },
  {
    id: 'snacks_supplements',
    name: '坚果零食与补剂',
    emoji: '✨',
    color: '#FA114F',
    bgTint: 'rgba(250,17,79,0.10)',
    sortOrder: 5,
    hideWhenEmpty: true,
    defaultUnit: 'g',
    keywords: [
      '蛋白粉', '乳清', '肌酸', '鱼油', '维生', '钙片', '镁片', '补剂', '胶囊',
      '坚果', '核桃', '巴旦木', '杏仁', '腰果', '开心果', '花生', '瓜子',
      '奇亚籽', '亚麻籽', '黑巧', '巧克力', '能量棒', '饼干', '零食',
    ],
  },
  {
    id: 'condiments',
    name: '调味品区',
    emoji: '🧂',
    color: '#8E8E93',
    bgTint: 'rgba(142,142,147,0.12)',
    sortOrder: 6,
    isCondimentZone: true,
    defaultUnit: 'g',
    keywords: [
      '油', '橄榄油', '花生油', '菜籽油', '玉米油', '香油', '麻油', '亚麻籽油', '黄油',
      '盐', '生抽', '老抽', '酱油', '蚝油', '醋', '陈醋', '米醋', '料酒',
      '糖', '白糖', '冰糖', '蜂蜜', '酱', '番茄酱', '豆瓣酱', '芝麻酱', '花生酱',
      '沙拉酱', '胡椒', '辣椒粉', '孜然', '咖喱', '淀粉', '生粉', '鸡精', '味精',
    ],
  },
];

export interface CustomMeasure {
  label: string;
  amount: number;
}

/** Default kitchen utensil shortcuts for fast quantified condiment tracking */
export const DEFAULT_CONDIMENT_MEASURES: Record<string, CustomMeasure[]> = {
  oil: [
    { label: '1喷', amount: 1.5 },
    { label: '1茶匙', amount: 4.5 },
    { label: '1瓷勺', amount: 13.5 },
  ],
  salt: [
    { label: '1撮', amount: 1 },
    { label: '1限盐勺', amount: 2 },
    { label: '1茶匙', amount: 5 },
  ],
  liquidSauce: [
    { label: '半茶匙', amount: 2.5 },
    { label: '1茶匙', amount: 5 },
    { label: '1汤匙', amount: 15 },
  ],
  thickSauce: [
    { label: '半勺', amount: 7.5 },
    { label: '1勺', amount: 15 },
    { label: '2勺', amount: 30 },
  ],
};

/** Offline rule-based category & default unit guesser */
export function guessCategoryByName(name: string): {
  categoryId: string;
  unit: 'g' | 'ml' | '个' | '袋' | '勺' | '粒';
  itemRole: 'food' | 'condiment' | 'supplement';
  suggestedMeasures?: CustomMeasure[];
} {
  const clean = name.trim().toLowerCase();
  if (!clean) {
    return { categoryId: 'meat_egg_seafood', unit: 'g', itemRole: 'food' };
  }

  // Check supplements first
  if (/(蛋白粉|乳清|肌酸)/.test(clean)) {
    return {
      categoryId: 'snacks_supplements',
      unit: '勺',
      itemRole: 'supplement',
      suggestedMeasures: [{ label: '1勺', amount: 1 }],
    };
  }
  if (/(鱼油|胶囊|维生|钙片|镁片)/.test(clean)) {
    return {
      categoryId: 'snacks_supplements',
      unit: '粒',
      itemRole: 'supplement',
      suggestedMeasures: [{ label: '1粒', amount: 1 }],
    };
  }

  // Check condiments before general foods (e.g. 花生油 vs 花生)
  const condCat = DEFAULT_CATEGORIES.find((c) => c.id === 'condiments')!;
  if (condCat.keywords.some((k) => clean.includes(k))) {
    const isOil = /(油|黄油)/.test(clean) && !/(蚝油|酱油)/.test(clean);
    const isSalt = /(盐|糖|淀粉|生粉|胡椒|孜然)/.test(clean);
    const isLiquid = /(生抽|老抽|酱油|醋|料酒)/.test(clean);
    return {
      categoryId: 'condiments',
      unit: isLiquid ? 'ml' : 'g',
      itemRole: 'condiment',
      suggestedMeasures: isOil
        ? DEFAULT_CONDIMENT_MEASURES.oil
        : isSalt
          ? DEFAULT_CONDIMENT_MEASURES.salt
          : isLiquid
            ? DEFAULT_CONDIMENT_MEASURES.liquidSauce
            : DEFAULT_CONDIMENT_MEASURES.thickSauce,
    };
  }

  for (const cat of DEFAULT_CATEGORIES) {
    if (cat.id === 'condiments') continue;
    if (cat.keywords.some((k) => clean.includes(k))) {
      let unit = cat.defaultUnit;
      if (clean.includes('蛋') && !clean.includes('蛋白粉')) unit = '个';
      return {
        categoryId: cat.id,
        unit,
        itemRole: cat.id === 'snacks_supplements' ? 'supplement' : 'food',
      };
    }
  }

  return { categoryId: 'veg_fruit', unit: 'g', itemRole: 'food' };
}
