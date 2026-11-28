import React, { useMemo, useState } from 'react';
import { DEFAULT_CATEGORIES } from '../config/categories';
import { offsetDateISO, todayISO } from '../db/database';
import type { DailyMetric, DietLog, FoodItem, StockBatch, UserSettings } from '../db/schema';
import { calculateDailyTargets } from '../engine/adaptiveGoal';
import { getItemStockSummary } from '../engine/fifo';
import { round1 } from '../engine/nutrition';

interface TrendsPageProps {
  settings: UserSettings;
  foodItems: FoodItem[];
  batches: StockBatch[];
  dietLogs: DietLog[];
  dailyMetrics: DailyMetric[];
  onJumpToDate: (date: string) => void;
}

export const TrendsPage: React.FC<TrendsPageProps> = ({
  settings,
  foodItems,
  batches,
  dietLogs,
  dailyMetrics,
  onJumpToDate,
}) => {
  const [range, setRange] = useState<'7d' | '30d' | 'year'>('7d');
  const [costView, setCostView] = useState<'consumed' | 'purchased'>('consumed');
  const today = todayISO();

  const daysCount = range === '7d' ? 7 : range === '30d' ? 30 : 365;
  const startDate = useMemo(() => offsetDateISO(today, -(daysCount - 1)), [today, daysCount]);

  // Build daily series for diverging deficit chart, weight trend & stacked cost
  const dailySeries = useMemo(() => {
    const metricMap = new Map(dailyMetrics.map((m) => [m.date, m]));
    const count = range === 'year' ? 30 : daysCount;
    const list: Array<{
      date: string;
      label: string;
      intake: number;
      expenditure: number;
      deficit: number; // positive = deficit (green down), negative = surplus (red up)
      weight?: number;
      homeCost: number;
      outCost: number;
      purchasedCost: number;
    }> = [];

    for (let i = count - 1; i >= 0; i--) {
      const dt = offsetDateISO(today, -i);
      const dayLogs = dietLogs.filter((l) => l.date === dt);
      const m = metricMap.get(dt);
      const t = calculateDailyTargets(settings, m, dailyMetrics, dietLogs, dt);
      const intake = Math.round(dayLogs.reduce((s, l) => s + l.nutrition.kcal, 0));
      const homeCost = round1(
        dayLogs.filter((l) => l.sourceType !== 'dining_out').reduce((s, l) => s + l.cost, 0)
      );
      const outCost = round1(
        dayLogs.filter((l) => l.sourceType === 'dining_out').reduce((s, l) => s + l.cost, 0)
      );
      const purchasedCost = round1(
        batches.filter((b) => b.purchaseDate === dt).reduce((s, b) => s + b.totalPrice, 0)
      );

      list.push({
        date: dt,
        label: dt.slice(5),
        intake,
        expenditure: t.expenditureKcal,
        deficit: dayLogs.length > 0 ? t.expenditureKcal - intake : 0,
        weight: m?.weightKg,
        homeCost,
        outCost,
        purchasedCost,
      });
    }
    return list;
  }, [range, daysCount, today, dietLogs, dailyMetrics, settings, batches]);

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
      (costView === 'consumed' ? consumedTotal : purchasedTotal) /
        (costView === 'consumed' ? loggedDays : Math.min(daysCount, loggedDays))
    );

    return { consumedHome, consumedOut, consumedTotal, purchasedTotal, dailyAvg, loggedDays };
  }, [dietLogs, batches, startDate, today, costView, daysCount]);

  // Category spend breakdown (horizontal ranked bars — aggregates across milk brands!)
  const categorySpend = useMemo(() => {
    const itemMap = new Map(foodItems.map((f) => [f.id, f]));
    const catTotals = new Map<string, number>();

    const periodLogs = dietLogs.filter((l) => l.date >= startDate && l.date <= today);
    for (const l of periodLogs) {
      if (l.sourceType === 'dining_out') {
        catTotals.set('dining_out', (catTotals.get('dining_out') || 0) + l.cost);
      } else if (l.foodItemId) {
        const catId = itemMap.get(l.foodItemId)?.categoryId ?? 'other';
        catTotals.set(catId, (catTotals.get(catId) || 0) + l.cost);
      } else if (l.components?.length) {
        for (const c of l.components) {
          const catId = itemMap.get(c.foodItemId)?.categoryId ?? 'other';
          catTotals.set(catId, (catTotals.get(catId) || 0) + c.cost);
        }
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

  // Protein value ranking: ¥ per 10g Protein!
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
        dailyMetrics.find((m) => m.date === today),
        dailyMetrics,
        dietLogs,
        today
      ),
    [settings, dailyMetrics, dietLogs, today]
  );

  // Max absolute deficit for scaling diverging bars
  const maxAbsDeficit = Math.max(
    600,
    ...dailySeries.map((d) => Math.abs(d.deficit))
  );

  const weightsOnly = dailySeries.filter((d) => d.weight !== undefined);
  const maxCostDay = Math.max(
    30,
    ...dailySeries.map((d) =>
      costView === 'consumed' ? d.homeCost + d.outCost : d.purchasedCost
    )
  );

  return (
    <div className="space-y-4 pb-6">
      {/* Header + Time Range Segmented Picker */}
      <header className="pt-2 space-y-2.5">
        <h1 className="text-[30px] font-bold tracking-tight leading-tight">趋势</h1>
        <div className="grid grid-cols-3 gap-1 bg-black/[0.06] dark:bg-white/[0.1] p-1 rounded-2xl text-[13px]">
          {[
            { id: '7d', label: '近 7 天' },
            { id: '30d', label: '近 30 天' },
            { id: 'year', label: '本年全年' },
          ].map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id as typeof range)}
              className={`py-1.5 rounded-xl font-semibold transition ${
                range === r.id
                  ? 'bg-white dark:bg-[#2C2C2E] text-[#1C1C1E] dark:text-white shadow-sm'
                  : 'text-[#8E8E93]'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </header>

      {/* Card 1: Diverging Calorie Deficit Bar Chart (0-axis balance) */}
      <div className="apple-card p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-[14px] font-bold">热量盈亏缺口走势</div>
            <div className="text-[11px] text-[#8E8E93]">向下绿柱 = 制造缺口 · 向上红柱 = 热量超标</div>
          </div>
          <span className="text-[11px] px-2 py-0.5 rounded-full bg-[#34C759]/12 text-[#34C759] font-semibold tabular-nums">
            目标 -{latestTargets.targetDeficitKcal}
          </span>
        </div>

        <svg viewBox="0 0 320 120" className="w-full h-32">
          {/* 0 Balance axis */}
          <line x1="8" y1="60" x2="312" y2="60" stroke="currentColor" strokeOpacity="0.18" strokeWidth="1" />
          {/* Target deficit dashed line (below 0 axis) */}
          {(() => {
            const targetY = 60 + Math.min(50, (latestTargets.targetDeficitKcal / maxAbsDeficit) * 50);
            return (
              <line
                x1="8"
                y1={targetY}
                x2="312"
                y2={targetY}
                stroke="#34C759"
                strokeDasharray="4 3"
                strokeOpacity="0.55"
                strokeWidth="1"
              />
            );
          })()}

          {dailySeries.map((d, idx) => {
            const slotW = 304 / dailySeries.length;
            const barW = Math.max(4, slotW * 0.62);
            const x = 8 + idx * slotW + (slotW - barW) / 2;
            const h = (Math.abs(d.deficit) / maxAbsDeficit) * 50;
            if (d.intake === 0) {
              return <circle key={d.date} cx={x + barW / 2} cy={60} r="2" fill="#8E8E93" fillOpacity="0.4" />;
            }
            const isDeficit = d.deficit >= 0;
            const y = isDeficit ? 60 : 60 - h;
            return (
              <g key={d.date} onClick={() => onJumpToDate(d.date)} className="cursor-pointer">
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={Math.max(3, h)}
                  rx={Math.min(4, barW / 2)}
                  fill={isDeficit ? '#34C759' : '#FF3B30'}
                />
              </g>
            );
          })}
        </svg>

        <div className="flex justify-between text-[10px] text-[#8E8E93] tabular-nums">
          <span>{dailySeries[0]?.label}</span>
          <span>点击柱子可跳转回看当日明细</span>
          <span>{dailySeries[dailySeries.length - 1]?.label}</span>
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
          <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">体重变化趋势</div>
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
              const pts = weightsOnly
                .map((w, i) => {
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
                    <g key={p.w.date}>
                      <circle cx={p.x} cy={p.y} r="3.5" fill="#FF6B35" />
                      {weightsOnly.length <= 10 && (
                        <text
                          x={p.x}
                          y={p.y - 8}
                          textAnchor="middle"
                          fontSize="9"
                          fill="#8E8E93"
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
          <p className="text-[12px] text-[#8E8E93] py-4 text-center">
            连续记录 2 天以上体重后自动绘制平滑趋势曲线
          </p>
        )}
      </div>

      {/* Card 3: GitHub-style Heatmap Calendar (Last 28 days) */}
      <div className="apple-card p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">自律热力日历（近 28 天）</div>
          <div className="flex items-center gap-1.5 text-[10px] text-[#1C1C1E]/75 dark:text-white/80">
            <span className="w-2.5 h-2.5 rounded-[3px] bg-[#34C759]" /> 达标缺口
            <span className="w-2.5 h-2.5 rounded-[3px] bg-[#FF3B30]" /> 超标
            <span className="w-2.5 h-2.5 rounded-[3px] bg-black/10 dark:bg-white/10" /> 未记
          </div>
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: 28 }).map((_, idx) => {
            const dt = offsetDateISO(today, -(27 - idx));
            const dayLogs = dietLogs.filter((l) => l.date === dt);
            const intake = dayLogs.reduce((s, l) => s + l.nutrition.kcal, 0);
            const t = calculateDailyTargets(
              settings,
              dailyMetrics.find((m) => m.date === dt),
              dailyMetrics,
              dietLogs,
              dt
            );
            const deficit = t.expenditureKcal - intake;
            let bg = 'bg-black/[0.06] dark:bg-white/[0.08]';
            if (dayLogs.length > 0) {
              if (deficit >= t.targetDeficitKcal * 0.75) bg = 'bg-[#34C759]';
              else if (deficit >= 0) bg = 'bg-[#34C759]/45';
              else bg = 'bg-[#FF3B30]/80';
            }
            return (
              <button
                key={dt}
                type="button"
                onClick={() => onJumpToDate(dt)}
                className={`aspect-square rounded-lg ${bg} flex items-center justify-center text-[10px] font-medium ${
                  dayLogs.length > 0 ? 'text-white' : 'text-[#8E8E93]'
                }`}
                title={`${dt}: 摄入 ${Math.round(intake)} kcal`}
              >
                {Number(dt.slice(8))}
              </button>
            );
          })}
        </div>
      </div>

      {/* Card 4: Dual-View Food Cost Ledger (Consumed vs Purchased) */}
      <div className="apple-card p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">食材与饮食成本账本</div>
          <div className="flex bg-[#F2F2F7] dark:bg-white/[0.08] p-0.5 rounded-lg text-[11px]">
            <button
              type="button"
              onClick={() => setCostView('consumed')}
              className={`px-2 py-0.5 rounded-md font-medium ${
                costView === 'consumed' ? 'bg-white dark:bg-[#2C2C2E] shadow-sm' : 'text-[#8E8E93]'
              }`}
            >
              实际消耗
            </button>
            <button
              type="button"
              onClick={() => setCostView('purchased')}
              className={`px-2 py-0.5 rounded-md font-medium ${
                costView === 'purchased' ? 'bg-white dark:bg-[#2C2C2E] shadow-sm' : 'text-[#8E8E93]'
              }`}
            >
              采购支出
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 text-center bg-[#F7F5F2] dark:bg-white/[0.05] rounded-2xl p-2.5 tabular-nums">
          <div>
            <div className="text-[10px] text-[#8E8E93]">本周期总计</div>
            <div className="text-[16px] font-bold">
              ¥{(costView === 'consumed' ? periodCostStats.consumedTotal : periodCostStats.purchasedTotal).toFixed(1)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-[#8E8E93]">日均花费</div>
            <div className="text-[16px] font-bold text-[#FA114F]">¥{periodCostStats.dailyAvg.toFixed(1)}</div>
          </div>
          <div>
            <div className="text-[10px] text-[#8E8E93]">自制 / 外食</div>
            <div className="text-[12px] font-semibold mt-0.5">
              ¥{periodCostStats.consumedHome} / ¥{periodCostStats.consumedOut}
            </div>
          </div>
        </div>

        {/* Stacked Cost Bar Chart + Avg Reference Line */}
        <svg viewBox="0 0 320 96" className="w-full h-24">
          {(() => {
            const avgY = 84 - Math.min(76, (periodCostStats.dailyAvg / maxCostDay) * 76);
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

          {dailySeries.map((d, idx) => {
            const slotW = 304 / dailySeries.length;
            const barW = Math.max(4, slotW * 0.62);
            const x = 8 + idx * slotW + (slotW - barW) / 2;

            if (costView === 'purchased') {
              const h = (d.purchasedCost / maxCostDay) * 76;
              return (
                <rect
                  key={d.date}
                  x={x}
                  y={84 - h}
                  width={barW}
                  height={Math.max(0, h)}
                  rx={3}
                  fill="#FA114F"
                />
              );
            }

            const hHome = (d.homeCost / maxCostDay) * 76;
            const hOut = (d.outCost / maxCostDay) * 76;
            return (
              <g key={d.date}>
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
          <div className="flex justify-center gap-4 text-[10px] text-[#8E8E93]">
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#34C759]" /> 家里食材批次折算
            </span>
            <span className="flex items-center gap-1">
              <span className="w-2.5 h-2.5 rounded-sm bg-[#FF9500]" /> 外食/外卖
            </span>
          </div>
        )}
      </div>

      {/* Card 5: Horizontal Ranked Category Spend */}
      {categorySpend.length > 0 && (
        <div className="apple-card p-4 space-y-2.5">
          <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">品类花费结构（跨品牌聚合）</div>
          <div className="space-y-2">
            {categorySpend.map((row) => (
              <div key={row.id} className="space-y-1">
                <div className="flex justify-between text-[12px]">
                  <span className="font-medium text-[#1C1C1E] dark:text-white">{row.name}</span>
                  <span className="tabular-nums font-semibold">
                    ¥{row.amount.toFixed(1)}{' '}
                    <span className="text-[#1C1C1E]/65 dark:text-white/75 font-normal">({row.pct}%)</span>
                  </span>
                </div>
                <div className="h-2 rounded-full bg-black/[0.06] dark:bg-white/[0.08] overflow-hidden">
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
            <div className="text-[14px] font-bold text-[#1C1C1E] dark:text-white">蛋白性价比排行</div>
            <span className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80">每 10g 蛋白质成本</span>
          </div>
          <div className="divide-y divide-black/[0.05] dark:divide-white/[0.06]">
            {proteinValueRank.map((item, idx) => (
              <div key={item.id} className="py-2 flex items-center justify-between text-[13px]">
                <div className="flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-[#FA114F]/12 text-[#FA114F] text-[11px] font-bold flex items-center justify-center">
                    {idx + 1}
                  </span>
                  <span className="font-medium">{item.name}</span>
                </div>
                <span className="font-bold font-rounded tabular-nums text-[#34C759]">
                  ¥{item.costPer10gProtein.toFixed(2)}
                  <span className="text-[11px] font-normal text-[#8E8E93]"> / 10g</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
