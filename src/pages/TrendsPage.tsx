import React, { useMemo, useState } from 'react';
import { LiquidSegmentedControl } from '../components/LiquidSegmentedControl';
import { DEFAULT_CATEGORIES } from '../config/categories';
import { getRefFoodById } from '../db/actions';
import { offsetDateISO } from '../db/database';
import type { DailyMetric, DietLog, FoodItem, StockBatch, UserSettings } from '../db/schema';
import { calculateDailyTargets } from '../engine/adaptiveGoal';
import { getItemStockSummary } from '../engine/fifo';
import { round1 } from '../engine/nutrition';

interface TrendsPageProps {
  todayDate: string;
  settings: UserSettings;
  foodItems: FoodItem[];
  batches: StockBatch[];
  dietLogs: DietLog[];
  dailyMetrics: DailyMetric[];
  onJumpToDate: (date: string) => void;
}

interface SeriesPoint {
  key: string;
  jumpDate?: string;
  label: string;
  intake: number;
  expenditure: number;
  deficit: number; // positive = deficit (kcal burned > eaten), negative = surplus
  hasLogs: boolean;
  weight?: number;
  homeCost: number;
  outCost: number;
  purchasedCost: number;
}

export const TrendsPage: React.FC<TrendsPageProps> = ({
  todayDate,
  settings,
  foodItems,
  batches,
  dietLogs,
  dailyMetrics,
  onJumpToDate,
}) => {
  const [range, setRange] = useState<'7d' | '30d' | 'year'>('7d');
  const [costView, setCostView] = useState<'consumed' | 'purchased'>('consumed');
  const today = todayDate;

  const daysCount = range === '7d' ? 7 : range === '30d' ? 30 : 365;
  const startDate = useMemo(() => offsetDateISO(today, -(daysCount - 1)), [today, daysCount]);

  // Pre-index logs, batches, and metrics by date once (eliminates O(D * N) full scans)
  const { logsByDate, batchesByDate, metricMap } = useMemo(() => {
    const lMap = new Map<string, DietLog[]>();
    for (const l of dietLogs) {
      const arr = lMap.get(l.date);
      if (arr) arr.push(l);
      else lMap.set(l.date, [l]);
    }
    const bMap = new Map<string, StockBatch[]>();
    for (const b of batches) {
      const arr = bMap.get(b.purchaseDate);
      if (arr) arr.push(b);
      else bMap.set(b.purchaseDate, [b]);
    }
    const mMap = new Map(dailyMetrics.map((m) => [m.date, m]));
    return { logsByDate: lMap, batchesByDate: bMap, metricMap: mMap };
  }, [dietLogs, batches, dailyMetrics]);

  // Build chart series: daily for 7d/30d, true 12-month monthly aggregation for 'year'
  const chartSeries = useMemo<SeriesPoint[]>(() => {
    if (range !== 'year') {
      const list: SeriesPoint[] = [];
      for (let i = daysCount - 1; i >= 0; i--) {
        const dt = offsetDateISO(today, -i);
        const dayLogs = logsByDate.get(dt) ?? [];
        const dayBatches = batchesByDate.get(dt) ?? [];
        const m = metricMap.get(dt);
        const t = calculateDailyTargets(settings, m, dailyMetrics, dietLogs, dt, {
          skipAdaptive: true,
        });
        const intake = Math.round(dayLogs.reduce((s, l) => s + l.nutrition.kcal, 0));
        const homeCost = round1(
          dayLogs.filter((l) => l.sourceType !== 'dining_out').reduce((s, l) => s + l.cost, 0)
        );
        const outCost = round1(
          dayLogs.filter((l) => l.sourceType === 'dining_out').reduce((s, l) => s + l.cost, 0)
        );
        const purchasedCost = round1(dayBatches.reduce((s, b) => s + b.totalPrice, 0));

        list.push({
          key: dt,
          jumpDate: dt,
          label: dt.slice(5),
          intake,
          expenditure: t.expenditureKcal,
          deficit: dayLogs.length > 0 ? t.expenditureKcal - intake : 0,
          hasLogs: dayLogs.length > 0,
          weight: m?.weightKg,
          homeCost,
          outCost,
          purchasedCost,
        });
      }
      return list;
    }

    // 12-month monthly buckets ending at current month
    const [ty, tm] = today.split('-').map(Number);
    const months: string[] = [];
    for (let i = 11; i >= 0; i--) {
      const dt = new Date(ty, tm - 1 - i, 1);
      months.push(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`);
    }

    return months.map((ym) => {
      let loggedDays = 0;
      let sumDeficit = 0;
      let sumIntake = 0;
      let sumExpend = 0;
      let homeCost = 0;
      let outCost = 0;

      for (const [dateStr, dayLogs] of logsByDate.entries()) {
        if (!dateStr.startsWith(ym) || dayLogs.length === 0) continue;
        loggedDays += 1;
        const m = metricMap.get(dateStr);
        const t = calculateDailyTargets(settings, m, dailyMetrics, dietLogs, dateStr, {
          skipAdaptive: true,
        });
        const dayIntake = dayLogs.reduce((s, l) => s + l.nutrition.kcal, 0);
        sumIntake += dayIntake;
        sumExpend += t.expenditureKcal;
        sumDeficit += t.expenditureKcal - dayIntake;
        for (const l of dayLogs) {
          if (l.sourceType === 'dining_out') outCost += l.cost;
          else homeCost += l.cost;
        }
      }

      let purchasedCost = 0;
      for (const [dateStr, dayBatches] of batchesByDate.entries()) {
        if (!dateStr.startsWith(ym)) continue;
        purchasedCost += dayBatches.reduce((s, b) => s + b.totalPrice, 0);
      }

      const monthWeights = dailyMetrics
        .filter((m) => m.date.startsWith(ym) && m.weightKg && m.weightKg > 20)
        .map((m) => m.weightKg!);
      const avgWeight =
        monthWeights.length > 0
          ? round1(monthWeights.reduce((s, v) => s + v, 0) / monthWeights.length)
          : undefined;

      return {
        key: ym,
        label: `${Number(ym.slice(5))}月`,
        intake: loggedDays > 0 ? Math.round(sumIntake / loggedDays) : 0,
        expenditure: loggedDays > 0 ? Math.round(sumExpend / loggedDays) : 0,
        deficit: loggedDays > 0 ? Math.round(sumDeficit / loggedDays) : 0,
        hasLogs: loggedDays > 0,
        weight: avgWeight,
        homeCost: round1(homeCost),
        outCost: round1(outCost),
        purchasedCost: round1(purchasedCost),
      };
    });
  }, [range, daysCount, today, logsByDate, batchesByDate, metricMap, settings, dailyMetrics, dietLogs]);

  // Period Totals (accurately over full 7d / 30d / 365d window!)
  const periodCostStats = useMemo(() => {
    const periodLogs = dietLogs.filter((l) => l.date >= startDate && l.date <= today);
    const periodBatches = batches.filter((b) => b.purchaseDate >= startDate && b.purchaseDate <= today);
    const consumedHome = round1(
      periodLogs.filter((l) => l.sourceType !== 'dining_out').reduce((s, l) => s + l.cost, 0)
    );
    const consumedOut = round1(
      periodLogs.filter((l) => l.sourceType === 'dining_out').reduce((s, l) => s + l.cost, 0)
    );
    const consumedTotal = round1(consumedHome + consumedOut);
    const purchasedTotal = round1(periodBatches.reduce((s, b) => s + b.totalPrice, 0));

    const loggedDays = Math.max(1, new Set(periodLogs.map((l) => l.date)).size);
    const dailyAvg = round1(
      costView === 'consumed' ? consumedTotal / loggedDays : purchasedTotal / daysCount
    );

    return { consumedHome, consumedOut, consumedTotal, purchasedTotal, dailyAvg, loggedDays };
  }, [dietLogs, batches, startDate, today, costView, daysCount]);

  // Category spend breakdown (keeps category emoji icons per user spec!)
  const categorySpend = useMemo(() => {
    const itemMap = new Map(foodItems.map((f) => [f.id, f]));
    const catTotals = new Map<string, number>();

    const periodLogs = dietLogs.filter((l) => l.date >= startDate && l.date <= today);
    for (const l of periodLogs) {
      if (l.sourceType === 'dining_out') {
        catTotals.set('dining_out', (catTotals.get('dining_out') || 0) + l.cost);
      } else if (l.foodItemId) {
        const catId =
          itemMap.get(l.foodItemId)?.categoryId ??
          getRefFoodById(l.foodItemId)?.categoryId ??
          'other';
        catTotals.set(catId, (catTotals.get(catId) || 0) + l.cost);
      } else if (l.components?.length) {
        for (const c of l.components) {
          const catId =
            itemMap.get(c.foodItemId)?.categoryId ??
            getRefFoodById(c.foodItemId)?.categoryId ??
            'other';
          catTotals.set(catId, (catTotals.get(catId) || 0) + c.cost);
        }
      } else if (l.cost > 0) {
        catTotals.set('other', (catTotals.get('other') || 0) + l.cost);
      }
    }

    const rows = Array.from(catTotals.entries())
      .map(([catId, amount]) => {
        if (catId === 'dining_out') {
          return { id: catId, name: '🍜 外食与外卖', color: '#FF9500', amount: round1(amount) };
        }
        const def = DEFAULT_CATEGORIES.find((c) => c.id === catId);
        return {
          id: catId,
          name: def ? `${def.emoji} ${def.name}` : '📦 其他',
          color: def?.color ?? '#8E8E93',
          amount: round1(amount),
        };
      })
      .filter((r) => r.amount > 0)
      .sort((a, b) => b.amount - a.amount);

    const maxAmt = rows[0]?.amount ?? 1;
    const sumAmt = rows.reduce((s, r) => s + r.amount, 0) || 1;
    return rows.map((r) => ({
      ...r,
      pct: Math.round((r.amount / sumAmt) * 100),
      barWidth: (r.amount / maxAmt) * 100,
    }));
  }, [foodItems, dietLogs, startDate, today]);

  // Protein value ranking: ¥ per 10g Protein
  const proteinValueRank = useMemo(() => {
    return foodItems
      .filter((f) => !f.isArchived && f.nutrition.protein >= 3)
      .map((f) => {
        const st = getItemStockSummary(batches, f.id);
        if (st.latestUnitPrice <= 0) return null;
        const baseUnits = f.basisMode === 'per100' ? 100 : 1;
        const pricePerBasis = st.latestUnitPrice * baseUnits;
        const costPer10gProtein = round1((pricePerBasis / f.nutrition.protein) * 10);
        return { id: f.id, name: f.name, costPer10gProtein, protein: f.nutrition.protein };
      })
      .filter(Boolean)
      .sort((a, b) => a!.costPer10gProtein - b!.costPer10gProtein)
      .slice(0, 5) as Array<{ id: string; name: string; costPer10gProtein: number; protein: number }>;
  }, [foodItems, batches]);

  const latestTargets = useMemo(
    () =>
      calculateDailyTargets(
        settings,
        metricMap.get(today),
        dailyMetrics,
        dietLogs,
        today
      ),
    [settings, metricMap, dailyMetrics, dietLogs, today]
  );

  // Precompute 28-day heatmap efficiently
  const heatmapDays = useMemo(() => {
    return Array.from({ length: 28 }).map((_, idx) => {
      const dt = offsetDateISO(today, -(27 - idx));
      const dayLogs = logsByDate.get(dt) ?? [];
      const intake = dayLogs.reduce((s, l) => s + l.nutrition.kcal, 0);
      const t = calculateDailyTargets(settings, metricMap.get(dt), dailyMetrics, dietLogs, dt, {
        skipAdaptive: true,
      });
      const deficit = t.expenditureKcal - intake;
      let bg = 'bg-black/[0.06] dark:bg-white/[0.1]';
      if (dayLogs.length > 0) {
        if (settings.goalMode === 'cut') {
          if (deficit >= t.targetDeficitKcal * 0.75) bg = 'bg-[#34C759]';
          else if (deficit >= 0) bg = 'bg-[#34C759]/45';
          else bg = 'bg-[#FF3B30]/80';
        } else if (settings.goalMode === 'bulk') {
          const surplus = -deficit;
          const targetSurplus = Math.max(100, -t.targetDeficitKcal);
          if (surplus >= targetSurplus * 0.6 && surplus <= targetSurplus * 1.6) bg = 'bg-[#34C759]';
          else if (surplus >= 0) bg = 'bg-[#FFB300]/75';
          else bg = 'bg-[#FF3B30]/75';
        } else {
          if (Math.abs(deficit) <= 180) bg = 'bg-[#34C759]';
          else if (Math.abs(deficit) <= 350) bg = 'bg-[#FFB300]/75';
          else bg = 'bg-[#FF3B30]/75';
        }
      }
      return { dt, intake, hasLogs: dayLogs.length > 0, bg };
    });
  }, [today, logsByDate, metricMap, settings, dailyMetrics, dietLogs]);

  const maxAbsDeficit = Math.max(600, ...chartSeries.map((d) => Math.abs(d.deficit)));
  const weightsOnly = chartSeries.filter((d) => d.weight !== undefined);
  const maxCostBucket = Math.max(
    range === 'year' ? 300 : 30,
    ...chartSeries.map((d) =>
      costView === 'consumed' ? d.homeCost + d.outCost : d.purchasedCost
    )
  );

  const isBarGood = (deficit: number) => {
    if (settings.goalMode === 'cut') return deficit >= 0;
    if (settings.goalMode === 'bulk') return deficit <= 0;
    return Math.abs(deficit) <= 200;
  };

  const goalBadgeText =
    settings.goalMode === 'cut'
      ? `目标缺口 -${latestTargets.targetDeficitKcal}`
      : settings.goalMode === 'bulk'
        ? `目标盈余 +${Math.abs(latestTargets.targetDeficitKcal)}`
        : '目标平衡 ±180';

  const chartSubtitle =
    settings.goalMode === 'cut'
      ? `${range === 'year' ? '月均 · ' : ''}向下绿柱 = 缺口 · 向上红柱 = 超标`
      : settings.goalMode === 'bulk'
        ? `${range === 'year' ? '月均 · ' : ''}向上绿柱 = 增肌盈余 · 向下红柱 = 热量不足`
        : `${range === 'year' ? '月均 · ' : ''}靠近中轴 = 热量平衡`;

  return (
    <div className="space-y-4 pb-6">
      {/* Header + Liquid Glass Segmented Picker */}
      <header className="pt-2 space-y-2.5">
        <h1 className="text-[30px] font-bold tracking-tight leading-tight text-[#1C1C1E] dark:text-white">
          趋势
        </h1>
        <LiquidSegmentedControl
          options={[
            { id: '7d', label: '近 7 天' },
            { id: '30d', label: '近 30 天' },
            { id: 'year', label: '近 12 个月' },
          ]}
          value={range}
          onChange={(v) => setRange(v)}
        />
      </header>

      {/* Card 1: Diverging Calorie Balance Bar Chart */}
      <div className="apple-card p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
              热量盈亏走势
            </div>
            <div className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">
              {chartSubtitle}
            </div>
          </div>
          <span className="shrink-0 text-[11px] px-2 py-0.5 rounded-full bg-[#34C759]/15 text-[#34C759] font-semibold tabular-nums">
            {goalBadgeText}
          </span>
        </div>

        <svg viewBox="0 0 320 120" className="w-full h-32">
          <line x1="8" y1="60" x2="312" y2="60" stroke="currentColor" strokeOpacity="0.22" strokeWidth="1" />
          {settings.goalMode !== 'maintain' && (() => {
            const offset = Math.min(50, (Math.abs(latestTargets.targetDeficitKcal) / maxAbsDeficit) * 50);
            const targetY = settings.goalMode === 'cut' ? 60 + offset : 60 - offset;
            return (
              <line
                x1="8"
                y1={targetY}
                x2="312"
                y2={targetY}
                stroke="#34C759"
                strokeDasharray="4 3"
                strokeOpacity="0.6"
                strokeWidth="1"
              />
            );
          })()}

          {chartSeries.map((d, idx) => {
            const slotW = 304 / chartSeries.length;
            const barW = Math.max(4, slotW * 0.62);
            const x = 8 + idx * slotW + (slotW - barW) / 2;
            const h = (Math.abs(d.deficit) / maxAbsDeficit) * 50;
            if (!d.hasLogs) {
              return <circle key={d.key} cx={x + barW / 2} cy={60} r="2" fill="#8E8E93" fillOpacity="0.45" />;
            }
            const isDown = d.deficit >= 0;
            const y = isDown ? 60 : 60 - h;
            const good = isBarGood(d.deficit);
            return (
              <g
                key={d.key}
                onClick={() => d.jumpDate && onJumpToDate(d.jumpDate)}
                className={d.jumpDate ? 'cursor-pointer' : undefined}
              >
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={Math.max(3, h)}
                  rx={Math.min(4, barW / 2)}
                  fill={good ? '#34C759' : '#FF3B30'}
                />
              </g>
            );
          })}
        </svg>

        <div className="flex justify-between text-[10px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
          <span>{chartSeries[0]?.label}</span>
          <span>{range === 'year' ? '按自然月聚合日均盈亏' : '点击柱子可跳转回看当日明细'}</span>
          <span>{chartSeries[chartSeries.length - 1]?.label}</span>
        </div>

        {latestTargets.adaptiveNote && (
          <div className="text-[12px] text-[#1C1C1E] dark:text-white bg-[#F7F5F2] dark:bg-white/[0.08] rounded-xl px-3 py-2">
            <strong>科学自适应诊断：</strong>
            {latestTargets.adaptiveNote}
          </div>
        )}
      </div>

      {/* Card 2: Weight Trend Line */}
      <div className="apple-card p-4 space-y-2">
        <div className="flex items-center justify-between">
          <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
            体重变化趋势{range === 'year' ? '（月均）' : ''}
          </div>
          <span className="text-[12px] font-semibold text-[#1C1C1E] dark:text-white tabular-nums">
            {latestTargets.trendWeightKg ? (
              <>
                7日平滑 <span className="text-[#FF6B35]">{latestTargets.trendWeightKg}</span> kg
              </>
            ) : (
              '待录入体重'
            )}
          </span>
        </div>
        {weightsOnly.length >= 2 ? (
          <svg viewBox="0 0 320 90" className="w-full h-24 overflow-visible">
            {(() => {
              const vals = weightsOnly.map((w) => w.weight!);
              const min = Math.min(...vals) - 0.3;
              const max = Math.max(...vals) + 0.3;
              const pts = weightsOnly.map((w, i) => {
                const x = (i / Math.max(1, weightsOnly.length - 1)) * 296 + 12;
                const y = 74 - ((w.weight! - min) / Math.max(0.1, max - min)) * 58;
                return { x, y, w };
              });
              return (
                <>
                  <polyline
                    fill="none"
                    stroke="#FF6B35"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={pts.map((p) => `${p.x},${p.y}`).join(' ')}
                  />
                  {pts.map((p) => (
                    <g key={p.w.key}>
                      <circle cx={p.x} cy={p.y} r="3.5" fill="#FF6B35" />
                      {weightsOnly.length <= 12 && (
                        <text
                          x={p.x}
                          y={p.y - 8}
                          textAnchor="middle"
                          fontSize="9"
                          fill="currentColor"
                          fillOpacity="0.8"
                        >
                          {p.w.weight}
                        </text>
                      )}
                    </g>
                  ))}
                </>
              );
            })()}
          </svg>
        ) : (
          <p className="text-[12px] text-[#1C1C1E]/75 dark:text-white/80 py-4 text-center">
            连续记录 2 天以上体重后自动绘制平滑趋势曲线
          </p>
        )}
      </div>

      {/* Card 3: GitHub-style Heatmap Calendar (Last 28 days) */}
      <div className="apple-card p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
            自律热力日历（近 28 天）
          </div>
          <div className="flex items-center gap-1.5 text-[10px] text-[#1C1C1E]/80 dark:text-white/85 shrink-0">
            <span className="w-2.5 h-2.5 rounded-[3px] bg-[#34C759]" /> 达标
            <span className="w-2.5 h-2.5 rounded-[3px] bg-[#FF3B30]" /> 偏离
            <span className="w-2.5 h-2.5 rounded-[3px] bg-black/10 dark:bg-white/15" /> 未记
          </div>
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {heatmapDays.map((day) => (
            <button
              key={day.dt}
              type="button"
              onClick={() => onJumpToDate(day.dt)}
              className={`tap-feedback aspect-square rounded-lg ${day.bg} flex items-center justify-center text-[10px] font-medium ${
                day.hasLogs ? 'text-white' : 'text-[#1C1C1E]/65 dark:text-white/75'
              }`}
              title={`${day.dt}: 摄入 ${Math.round(day.intake)} kcal`}
            >
              {Number(day.dt.slice(8))}
            </button>
          ))}
        </div>
      </div>

      {/* Card 4: Dual-View Food Cost Ledger (Consumed vs Purchased) */}
      <div className="apple-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
            食材与饮食成本账本
          </div>
          <LiquidSegmentedControl
            size="xs"
            options={[
              { id: 'consumed', label: '实际消耗' },
              { id: 'purchased', label: '采购支出' },
            ]}
            value={costView}
            onChange={(v) => setCostView(v)}
            className="w-36"
          />
        </div>

        <div className="grid grid-cols-3 gap-2 text-center bg-[#F7F5F2] dark:bg-white/[0.06] rounded-2xl p-2.5 tabular-nums">
          <div>
            <div className="text-[10px] text-[#1C1C1E]/75 dark:text-white/80">本周期总计</div>
            <div className="text-[16px] font-bold text-[#1C1C1E] dark:text-white">
              ¥{(costView === 'consumed' ? periodCostStats.consumedTotal : periodCostStats.purchasedTotal).toFixed(1)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#1C1C1E]/75 dark:text-white/80">
              {costView === 'consumed' ? '记账日均' : '周期日均'}
            </div>
            <div className="text-[16px] font-bold text-[#FA114F]">
              ¥{periodCostStats.dailyAvg.toFixed(1)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#1C1C1E]/75 dark:text-white/80">自制 / 外食</div>
            <div className="text-[12px] font-semibold mt-0.5 text-[#1C1C1E] dark:text-white">
              ¥{periodCostStats.consumedHome} / ¥{periodCostStats.consumedOut}
            </div>
          </div>
        </div>

        {/* Stacked Cost Bar Chart + Avg Reference Line */}
        <svg viewBox="0 0 320 96" className="w-full h-24">
          {range !== 'year' && (() => {
            const avgY = 84 - Math.min(76, (periodCostStats.dailyAvg / maxCostBucket) * 76);
            return (
              <line
                x1="8"
                y1={avgY}
                x2="312"
                y2={avgY}
                stroke="#FA114F"
                strokeDasharray="4 3"
                strokeOpacity="0.6"
                strokeWidth="1"
              />
            );
          })()}

          {chartSeries.map((d, idx) => {
            const slotW = 304 / chartSeries.length;
            const barW = Math.max(4, slotW * 0.62);
            const x = 8 + idx * slotW + (slotW - barW) / 2;

            if (costView === 'purchased') {
              const h = (d.purchasedCost / maxCostBucket) * 76;
              return (
                <rect
                  key={d.key}
                  x={x}
                  y={84 - h}
                  width={barW}
                  height={Math.max(0, h)}
                  rx={3}
                  fill="#FA114F"
                />
              );
            }

            const hHome = (d.homeCost / maxCostBucket) * 76;
            const hOut = (d.outCost / maxCostBucket) * 76;
            return (
              <g key={d.key}>
                {hHome > 0 && (
                  <rect x={x} y={84 - hHome} width={barW} height={hHome} rx={2} fill="#34C759" />
                )}
                {hOut > 0 && (
                  <rect x={x} y={84 - hHome - hOut} width={barW} height={hOut} rx={2} fill="#FF9500" />
                )}
              </g>
            );
          })}
        </svg>
        {costView === 'consumed' && (
          <div className="flex justify-center gap-4 text-[10px] text-[#1C1C1E]/75 dark:text-white/80">
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#34C759]" /> 家里食材批次折算
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#FF9500]" /> 外食/外卖
            </span>
          </div>
        )}
      </div>

      {/* Card 5: Horizontal Ranked Category Spend (KEEP category emoji icons per spec) */}
      {categorySpend.length > 0 && (
        <div className="apple-card p-4 space-y-2.5">
          <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
            品类花费结构（跨品牌聚合）
          </div>
          <div className="space-y-2">
            {categorySpend.map((row) => (
              <div key={row.id} className="space-y-1">
                <div className="flex justify-between text-[12px]">
                  <span className="font-medium text-[#1C1C1E] dark:text-white">{row.name}</span>
                  <span className="tabular-nums font-semibold text-[#1C1C1E] dark:text-white">
                    ¥{row.amount.toFixed(1)}{' '}
                    <span className="text-[#1C1C1E]/70 dark:text-white/80 font-normal">
                      ({row.pct}%)
                    </span>
                  </span>
                </div>
                <div className="h-2 rounded-full bg-black/[0.06] dark:bg-white/[0.1] overflow-hidden">
                  <div
                    className="h-full rounded-full spring-morph"
                    style={{ width: `${row.barWidth}%`, backgroundColor: row.color }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Card 6: Protein Cost Efficiency Leaderboard */}
      {proteinValueRank.length > 0 && (
        <div className="apple-card p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">
              蛋白性价比排行
            </div>
            <span className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">
              每 10g 蛋白质成本
            </span>
          </div>
          <div className="divide-y divide-black/[0.05] dark:divide-white/[0.08]">
            {proteinValueRank.map((item, idx) => (
              <div key={item.id} className="py-2 flex items-center justify-between text-[13px]">
                <div className="flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-[#FA114F]/15 text-[#FA114F] text-[11px] font-bold flex items-center justify-center">
                    {idx + 1}
                  </span>
                  <span className="font-medium text-[#1C1C1E] dark:text-white">{item.name}</span>
                </div>
                <span className="font-bold font-rounded tabular-nums text-[#34C759]">
                  ¥{item.costPer10gProtein.toFixed(2)}
                  <span className="text-[11px] font-normal text-[#1C1C1E]/70 dark:text-white/80">
                    {' '}
                    / 10g
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
