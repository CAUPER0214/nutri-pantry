import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { DailyScienceTargets, NutrientStatus } from '../engine/adaptiveGoal';
import type { NutritionProfile } from '../db/schema';

interface MorphingRingsCardProps {
  intake: NutritionProfile;
  targets: DailyScienceTargets;
  microStatuses: NutrientStatus[];
  viewMode: 'rings' | 'bars';
  onToggleViewMode: () => void;
}

/**
 * Counter-Clockwise Unrolling Path (Bottom-Anchored -> Unfurls Counter-Clockwise into Flat Bar):
 *  t = 0: Perfect concentric circle starting at 6 o'clock (cx, cy + r), sweeping COUNTER-CLOCKWISE (right -> up -> left -> down).
 *  0 < t < 1: Left portion [0..t] lays flat horizontally while remaining tail [t..1] uncurls COUNTER-CLOCKWISE upward-right.
 *  t = 1: Crisp straight horizontal progress bar from barXStart to barXStart + barWidth at y = barY.
 */
function buildCounterClockwiseUnrollPath(
  cx: number,
  cy: number,
  r: number,
  barXStart: number,
  barWidth: number,
  barY: number,
  fraction: number,
  t: number
): string {
  const clampedFrac = Math.max(0.015, Math.min(1, fraction));
  const steps = Math.max(18, Math.round(54 * clampedFrac));
  const maxAngle = Math.PI * 2 * 0.996;

  // Delay vertical lift slightly (t^1.6) so the counter-clockwise coil stays 100% inside the SVG bounds at every frame
  const ax = cx + (barXStart - cx) * t;
  const ay = cy + r + (barY - (cy + r)) * Math.pow(t, 1.6);

  const uFlat = t;
  const rCoil = r * (1 - 0.14 * t);
  const hingeX = ax + uFlat * barWidth;

  let d = '';
  for (let i = 0; i <= steps; i++) {
    const u = (i / steps) * clampedFrac;
    let x: number;
    let y: number;

    if (u <= uFlat) {
      x = ax + u * barWidth;
      y = ay;
    } else {
      const rem = u - uFlat;
      const theta = rem * maxAngle;
      // Counter-clockwise sweep from 6 o'clock: +sin(theta) rightward, - (1 - cos(theta)) upward
      x = hingeX + rCoil * Math.sin(theta);
      y = ay - rCoil * (1 - Math.cos(theta));
    }

    d += i === 0 ? `M ${x.toFixed(2)} ${y.toFixed(2)}` : ` L ${x.toFixed(2)} ${y.toFixed(2)}`;
  }

  return d;
}

function easeOutCubic(x: number): number {
  return 1 - Math.pow(1 - x, 3);
}

function easeInOutCubic(x: number): number {
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function useAnimatedTuple(target: [number, number, number, number], duration = 520) {
  const [current, setCurrent] = useState<[number, number, number, number]>(target);
  const curRef = useRef<[number, number, number, number]>(target);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const start = curRef.current;
    const changed = target.some((v, i) => Math.abs(v - start[i]) > 0.001);
    if (!changed) return;

    const startTime = performance.now();
    const tick = (now: number) => {
      const raw = Math.min(1, (now - startTime) / duration);
      const e = easeOutCubic(raw);
      const next: [number, number, number, number] = [
        start[0] + (target[0] - start[0]) * e,
        start[1] + (target[1] - start[1]) * e,
        start[2] + (target[2] - start[2]) * e,
        start[3] + (target[3] - start[3]) * e,
      ];
      curRef.current = next;
      setCurrent(next);
      if (raw < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        curRef.current = target;
        setCurrent(target);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [target[0], target[1], target[2], target[3], duration]);

  return current;
}

export const MorphingRingsCard: React.FC<MorphingRingsCardProps> = ({
  intake,
  targets,
  microStatuses,
  viewMode,
  onToggleViewMode,
}) => {
  const [showMicros, setShowMicros] = useState(false);

  const [morphT, setMorphT] = useState<number>(viewMode === 'bars' ? 1 : 0);
  const morphRef = useRef<number>(viewMode === 'bars' ? 1 : 0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    const targetT = viewMode === 'bars' ? 1 : 0;
    const startT = morphRef.current;
    if (Math.abs(targetT - startT) < 0.001) return;

    const duration = 560;
    const startTime = performance.now();

    const tick = (now: number) => {
      const raw = Math.min(1, (now - startTime) / duration);
      const eased = easeInOutCubic(raw);
      const nextT = startT + (targetT - startT) * eased;
      morphRef.current = nextT;
      setMorphT(nextT);
      if (raw < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        morphRef.current = targetT;
        setMorphT(targetT);
      }
    };

    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [viewMode]);

  const [animKcal, animProtein, animCarbs, animFat] = useAnimatedTuple([
    intake.kcal,
    intake.protein,
    intake.carbs,
    intake.fat,
  ]);

  const actualDeficit = Math.round(targets.expenditureKcal - animKcal);
  const isOverExpenditure = animKcal > targets.expenditureKcal;
  const calColor = isOverExpenditure ? '#FF3B30' : '#FA114F';

  const calScaleMax = Math.max(targets.expenditureKcal * 1.12, targets.targetIntakeKcal, 1);
  const calRingFrac = targets.targetIntakeKcal > 0 ? animKcal / targets.targetIntakeKcal : 0;
  const calBarFrac = animKcal / calScaleMax;
  const calFrac = calRingFrac + (calBarFrac - calRingFrac) * morphT;

  const metrics = [
    {
      key: 'kcal',
      label: '今日摄入热量',
      short: '热量',
      value: Math.round(animKcal),
      target: targets.targetIntakeKcal,
      unit: 'kcal',
      color: calColor,
      frac: calFrac,
      radius: 68,
      barY: 46,
      hintLabel: actualDeficit >= 0 ? '缺口' : '超消耗',
      hintNum: actualDeficit >= 0 ? `-${actualDeficit}` : `+${Math.abs(actualDeficit)}`,
      hintUnit: 'kcal',
      hintColor: actualDeficit >= 0 ? '#34C759' : '#FF3B30',
    },
    {
      key: 'protein',
      label: '蛋白质',
      short: '蛋白质',
      value: Number(animProtein.toFixed(1)),
      target: targets.targetProteinG,
      unit: 'g',
      color: '#FF6B35',
      frac: targets.targetProteinG > 0 ? animProtein / targets.targetProteinG : 0,
      radius: 54,
      barY: 112,
      hintLabel: targets.targetProteinG - animProtein > 0 ? '还差' : '已达标',
      hintNum:
        targets.targetProteinG - animProtein > 0
          ? `${Math.round(targets.targetProteinG - animProtein)}`
          : '',
      hintUnit: targets.targetProteinG - animProtein > 0 ? 'g' : '',
      hintColor: '#FF6B35',
    },
    {
      key: 'carbs',
      label: '碳水化合物',
      short: '碳水',
      value: Number(animCarbs.toFixed(1)),
      target: targets.targetCarbsG,
      unit: 'g',
      color: '#FFB300',
      frac: targets.targetCarbsG > 0 ? animCarbs / targets.targetCarbsG : 0,
      radius: 40,
      barY: 178,
      hintLabel: targets.targetCarbsG - animCarbs >= 0 ? '剩余' : '超出',
      hintNum: `${Math.round(Math.abs(targets.targetCarbsG - animCarbs))}`,
      hintUnit: 'g',
      hintColor: '#FFB300',
    },
    {
      key: 'fat',
      label: '脂肪',
      short: '脂肪',
      value: Number(animFat.toFixed(1)),
      target: targets.targetFatG,
      unit: 'g',
      color: '#34C759',
      frac: targets.targetFatG > 0 ? animFat / targets.targetFatG : 0,
      radius: 26,
      barY: 244,
      hintLabel: targets.targetFatG - animFat >= 0 ? '剩余' : '超出',
      hintNum: `${Math.round(Math.abs(targets.targetFatG - animFat))}`,
      hintUnit: 'g',
      hintColor: '#34C759',
    },
  ];

  // Generous 268px stage so bar labels have crisp ~14px separation above each bar
  const svgW = 340;
  const svgH = 268;
  const cx = 78;
  const cy = 134;
  const barXStart = 10;
  const barWidth = 320;
  const strokeW = 10 + morphT * 1.5;

  const ringLegendOpacity = Math.max(0, 1 - morphT * 2.4);
  const barLabelOpacity = Math.max(0, (morphT - 0.52) / 0.48);

  const targetMarkerX = barXStart + Math.min(0.95, targets.targetIntakeKcal / calScaleMax) * barWidth;
  const expendMarkerX = barXStart + Math.min(0.98, targets.expenditureKcal / calScaleMax) * barWidth;

  const groupedMicros = [
    { id: 'gut', label: '肠道与控食欲' },
    { id: 'fluid', label: '消水肿与血压' },
    { id: 'cardio', label: '抗炎与心血管' },
    { id: 'vitality', label: '精力、睡眠与骨骼' },
  ];

  return (
    <div className="apple-card p-4 overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-2">
          <span className="text-[15px] font-bold tracking-tight text-[#1C1C1E] dark:text-white">
            今日核心营养看板
          </span>
          <span className="text-[11px] leading-none px-2 py-1 rounded-full bg-black/[0.06] dark:bg-white/[0.12] text-[#1C1C1E] dark:text-white font-medium">
            {targets.expenditureSource === 'watch' ? '手表实测' : '科学公式'}
          </span>
        </div>
      </div>

      {/* Unified Counter-Clockwise Unrolling Morph Stage */}
      <div
        role="button"
        tabIndex={0}
        onClick={onToggleViewMode}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onToggleViewMode();
        }}
        className="relative cursor-pointer select-none tap-feedback"
        style={{ height: `${svgH}px` }}
      >
        <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full h-full overflow-visible">
          {metrics.map((m) => (
            <g key={m.key}>
              <path
                d={buildCounterClockwiseUnrollPath(cx, cy, m.radius, barXStart, barWidth, m.barY, 1, morphT)}
                fill="none"
                stroke={m.color}
                strokeOpacity={0.18}
                strokeWidth={strokeW}
                strokeLinecap="round"
              />
              <path
                d={buildCounterClockwiseUnrollPath(cx, cy, m.radius, barXStart, barWidth, m.barY, m.frac, morphT)}
                fill="none"
                stroke={m.color}
                strokeWidth={strokeW}
                strokeLinecap="round"
              />
            </g>
          ))}

          {barLabelOpacity > 0.01 && (
            <g style={{ opacity: barLabelOpacity }}>
              <line
                x1={targetMarkerX}
                y1={38}
                x2={targetMarkerX}
                y2={54}
                stroke="currentColor"
                strokeOpacity="0.7"
                strokeWidth="2"
                strokeLinecap="round"
              />
              <line
                x1={expendMarkerX}
                y1={38}
                x2={expendMarkerX}
                y2={54}
                stroke="#FF3B30"
                strokeWidth="2.2"
                strokeLinecap="round"
              />
            </g>
          )}
        </svg>

        {/* Right-side Enlarged Legend (Rings mode) */}
        {ringLegendOpacity > 0.01 && (
          <div
            className="absolute top-0 right-0 bottom-0 left-[47%] flex flex-col justify-center gap-3 pl-2 pointer-events-none"
            style={{
              opacity: ringLegendOpacity,
              transform: `translateX(${morphT * 22}px)`,
            }}
          >
            {metrics.map((m) => (
              <div key={m.key} className="flex items-baseline justify-between gap-1.5">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: m.color }}
                  />
                  <span className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white truncate">
                    {m.short}
                  </span>
                </div>
                <div className="text-right tabular-nums shrink-0 leading-none">
                  <span className="text-[18px] font-bold font-rounded" style={{ color: m.color }}>
                    {m.value}
                  </span>
                  <span className="text-[12px] text-[#1C1C1E]/60 dark:text-white/70">
                    /{m.target}
                    {m.unit === 'kcal' ? '' : m.unit}
                  </span>
                </div>
              </div>
            ))}
            <div className="text-[12px] text-[#1C1C1E] dark:text-white tabular-nums pt-2 border-t border-black/[0.06] dark:border-white/[0.1] flex justify-between">
              <span>消耗 {targets.expenditureKcal}</span>
              <span className="font-bold">
                {actualDeficit >= 0 ? '缺口 ' : '超标 '}
                <span style={{ color: actualDeficit >= 0 ? '#34C759' : '#FF3B30' }}>
                  {actualDeficit >= 0 ? `-${actualDeficit}` : `+${Math.abs(actualDeficit)}`}
                </span>
              </span>
            </div>
          </div>
        )}

        {/* Enlarged Bar Headers cleanly separated above each bar */}
        {barLabelOpacity > 0.01 && (
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              opacity: barLabelOpacity,
              transform: `translateY(${(1 - barLabelOpacity) * 5}px)`,
            }}
          >
            {metrics.map((m) => (
              <div
                key={m.key}
                className="absolute left-2 right-2 flex items-baseline justify-between"
                style={{ top: `${((m.barY - 35) / svgH) * 100}%` }}
              >
                <span className="flex items-baseline gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-full self-center shrink-0"
                    style={{ backgroundColor: m.color }}
                  />
                  <span className="text-[14px] font-semibold text-[#1C1C1E] dark:text-white">
                    {m.label}
                  </span>
                  <span className="text-[16px] tabular-nums font-bold font-rounded" style={{ color: m.color }}>
                    {m.value}
                  </span>
                  <span className="text-[12px] font-normal text-[#1C1C1E]/65 dark:text-white/75 tabular-nums">
                    / {m.target} {m.unit}
                  </span>
                </span>
                <span className="text-[13px] font-semibold tabular-nums text-[#1C1C1E] dark:text-white">
                  {m.hintLabel}{' '}
                  {m.hintNum && (
                    <span style={{ color: m.hintColor }}>
                      {m.hintNum}
                      {m.hintUnit ? ` ${m.hintUnit}` : ''}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bottom Reference Strip */}
      <div className="flex items-center justify-between text-[12px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums mt-2 px-1">
        <span>目标缺口 -{targets.targetDeficitKcal} kcal</span>
        <span>今日总消耗 {targets.expenditureKcal} kcal</span>
      </div>

      {targets.guardrailTriggered && (
        <p className="mt-2.5 text-[12px] text-[#1C1C1E] dark:text-white bg-[#FF6B35]/15 rounded-xl px-3 py-2">
          已触发基础代谢保护底线，建议今日最低摄入不低于{' '}
          <span className="font-bold text-[#FF6B35]">{targets.targetIntakeKcal}</span> kcal 以保护代谢与肌肉。
        </p>
      )}

      {/* Expandable 10-Micronutrient Drawer (White text, no star icon) */}
      <button
        type="button"
        onClick={() => setShowMicros((v) => !v)}
        className="tap-feedback w-full mt-3 pt-2.5 border-t border-black/[0.05] dark:border-white/[0.08] flex items-center justify-center gap-1 text-[13px] font-semibold text-[#1C1C1E] dark:text-white"
      >
        <span className="leading-none">
          {showMicros ? '收起全部营养素' : `查看全部营养素 (${microStatuses.length} 项 · 日结/周储蓄)`}
        </span>
        {showMicros ? <ChevronUp className="w-3.5 h-3.5 shrink-0" /> : <ChevronDown className="w-3.5 h-3.5 shrink-0" />}
      </button>

      {showMicros && (
        <div className="mt-3 space-y-3.5 pt-2 border-t border-black/[0.05] dark:border-white/[0.08]">
          {groupedMicros.map((grp) => {
            const list = microStatuses.filter((m) => m.def.group === grp.id);
            return (
              <div key={grp.id}>
                <div className="text-[12px] font-semibold text-[#1C1C1E]/80 dark:text-white/85 mb-1.5">
                  {grp.label}
                </div>
                <div className="space-y-2">
                  {list.map((st) => {
                    const barColor =
                      st.status === 'high'
                        ? '#FF3B30'
                        : st.status === 'low'
                          ? '#FF9500'
                          : '#34C759';
                    return (
                      <div key={st.def.key} className="bg-[#F7F5F2] dark:bg-white/[0.05] rounded-xl px-3 py-2">
                        <div className="flex items-center justify-between text-[12px]">
                          <div className="flex items-center gap-1.5">
                            <span className="font-semibold text-[#1C1C1E] dark:text-white">{st.def.label}</span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.1] text-[#1C1C1E]/75 dark:text-white/80">
                              {st.periodLabel}
                            </span>
                          </div>
                          <span className="tabular-nums font-semibold" style={{ color: barColor }}>
                            {st.current}
                            <span className="text-[11px] font-normal text-[#1C1C1E]/65 dark:text-white/75">
                              {' '}
                              / {st.def.isUpperLimit ? `<${st.target}` : st.target} {st.def.unit}
                            </span>
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-black/[0.06] dark:bg-white/[0.1] overflow-hidden mt-1.5">
                          <div
                            className="h-full rounded-full spring-morph"
                            style={{ width: `${Math.min(100, st.pct)}%`, backgroundColor: barColor }}
                          />
                        </div>
                        <p className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75 mt-1 leading-snug">
                          {st.def.benefit}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
