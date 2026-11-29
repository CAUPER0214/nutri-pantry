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

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function easeOutCubic(x: number): number {
  return 1 - Math.pow(1 - x, 3);
}

/** Silky quintic-like smooth S-curve for fluid zero-jerk ring <-> bar morphing */
function easeInOutQuart(x: number): number {
  return x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2;
}

const RING_RADII = [68, 54, 40, 26] as const;
const BAR_YS = [46, 112, 178, 244] as const;
const SVG_W = 340;
const SVG_H = 268;
const CX = 78;
const CY = 134;
const BAR_X_START = 10;
const BAR_WIDTH = 320;
const BAR_X_END = BAR_X_START + BAR_WIDTH;
const MAX_ANGLE = Math.PI * 2 * 0.996;

/**
 * Pure Synchronized Concentric Constant-Curvature Arc Morph:
 * - ALL 4 rings share the exact same synchronized progress `t` (no stagger).
 * - At EVERY frame t in [0, 1], all 4 curves are strictly concentric circular arcs sharing the
 *   exact same center (rx(t), Cy(t)) with exact radial separation dR(t) = 14 + 52 * t^2.6 >= 14px.
 *   Since strokeWidth <= 11.5px < 14px, collision or crossing between ANY two rings is
 *   MATHEMATICALLY IMPOSSIBLE at every point of every frame!
 * - Direction: right end (u = 1) converges cleanly to 12 o'clock top; left end (u = 0) sweeps
 *   from left downward counter-clockwise (9 -> 6 -> 3 -> 12 o'clock) into perfect concentric rings.
 */
function buildSynchronizedConcentricArcPath(
  ringIdx: number,
  fraction: number,
  t: number
): string {
  const clampedFrac = Math.max(0.015, Math.min(1, fraction));
  const steps = Math.max(24, Math.round(64 * clampedFrac));

  const tSpread = Math.pow(t, 2.6);
  const dR = 14 + (66 - 14) * tSpread; // Exact spacing between adjacent curves >= 14px everywhere
  const bell = Math.sin(Math.PI * t);
  const lift = 34 * Math.sin(Math.PI * Math.pow(t, 0.72));

  const ry0 = (CY - RING_RADII[0]) * (1 - tSpread) + BAR_YS[0] * tSpread - lift;
  const ryk = ry0 + ringIdx * dR;

  const rx = CX + (BAR_X_END - CX) * Math.pow(t, 0.36);
  const theta0 = MAX_ANGLE * Math.pow(1 - t, 1.7);

  const elasticScale = 1 - 0.18 * bell;
  const L0 = (MAX_ANGLE * RING_RADII[0] * (1 - t) + BAR_WIDTH * t) * elasticScale;
  const Lk = (MAX_ANGLE * RING_RADII[ringIdx] * (1 - t) + BAR_WIDTH * t) * elasticScale;

  let d = '';
  if (theta0 < 1e-4) {
    // Crisp flat horizontal bar at t = 1
    const xStart = rx - Lk;
    const xEnd = rx - (1 - clampedFrac) * Lk;
    return `M ${xStart.toFixed(2)} ${ryk.toFixed(2)} L ${xEnd.toFixed(2)} ${ryk.toFixed(2)}`;
  }

  // Common concentric center (rx, Cy) shared across all 4 rings
  const R0 = Math.max(L0 / theta0, 3 * dR + 24);
  const Cy = ry0 + R0;
  const Rk = Cy - ryk;

  for (let i = 0; i <= steps; i++) {
    const u = (i / steps) * clampedFrac;
    const s = 1 - u; // s = 0 at right end (12 o'clock), s = 1 at left end
    const th = Math.min(MAX_ANGLE, (s * Lk) / Rk);
    const x = rx - Rk * Math.sin(th);
    const y = Cy - Rk * Math.cos(th);
    d += i === 0 ? `M ${x.toFixed(2)} ${y.toFixed(2)}` : ` L ${x.toFixed(2)} ${y.toFixed(2)}`;
  }

  return d;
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

    const duration = 640;
    const startTime = performance.now();

    const tick = (now: number) => {
      const raw = Math.min(1, (now - startTime) / duration);
      const eased = easeInOutQuart(raw);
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
      label: '摄入热量',
      short: '热量',
      value: Math.round(animKcal),
      target: targets.targetIntakeKcal,
      unit: 'kcal',
      color: calColor,
      frac: calFrac,
      barY: BAR_YS[0],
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
      barY: BAR_YS[1],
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
      barY: BAR_YS[2],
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
      barY: BAR_YS[3],
      hintLabel: targets.targetFatG - animFat >= 0 ? '剩余' : '超出',
      hintNum: `${Math.round(Math.abs(targets.targetFatG - animFat))}`,
      hintUnit: 'g',
      hintColor: '#34C759',
    },
  ];

  const strokeW = 10 + morphT * 1.2;
  const ringLegendOpacity = clamp01(1 - morphT * 2.8);
  const barLabelOpacity = clamp01((morphT - 0.62) / 0.38);

  const targetMarkerX = BAR_X_START + Math.min(0.95, targets.targetIntakeKcal / calScaleMax) * BAR_WIDTH;
  const expendMarkerX = BAR_X_START + Math.min(0.98, targets.expenditureKcal / calScaleMax) * BAR_WIDTH;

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
            {targets.expenditureSource === 'watch'
              ? '手表实测'
              : targets.expenditureSource === 'adaptive'
                ? '自适应实测'
                : '科学公式'}
          </span>
        </div>
      </div>

      {/* Synchronized Zero-Collision Concentric Arc Morph Stage */}
      <div
        role="button"
        tabIndex={0}
        onClick={onToggleViewMode}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') onToggleViewMode();
        }}
        className="relative w-full cursor-pointer select-none tap-feedback"
        style={{ aspectRatio: `${SVG_W} / ${SVG_H}` }}
      >
        <svg viewBox={`0 0 ${SVG_W} ${SVG_H}`} className="w-full h-full overflow-visible">
          {metrics.map((m, idx) => (
            <g key={m.key}>
              <path
                d={buildSynchronizedConcentricArcPath(idx, 1, morphT)}
                fill="none"
                stroke={m.color}
                strokeOpacity={0.18}
                strokeWidth={strokeW}
                strokeLinecap="round"
              />
              <path
                d={buildSynchronizedConcentricArcPath(idx, m.frac, morphT)}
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
              transform: `translateX(${(1 - ringLegendOpacity) * 18}px)`,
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

        {/* Synchronized Bar Headers cleanly separated above each bar */}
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
                className="absolute left-2 right-2 flex items-baseline justify-between gap-2"
                style={{ top: `${((m.barY - 36) / SVG_H) * 100}%` }}
              >
                <span className="flex items-baseline gap-1.5 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full self-center shrink-0"
                    style={{ backgroundColor: m.color }}
                  />
                  <span className="text-[13.5px] font-semibold text-[#1C1C1E] dark:text-white shrink-0">
                    {m.label}
                  </span>
                  <span
                    className="text-[15.5px] tabular-nums font-bold font-rounded shrink-0"
                    style={{ color: m.color }}
                  >
                    {m.value}
                  </span>
                  <span className="text-[11.5px] font-normal text-[#1C1C1E]/65 dark:text-white/75 tabular-nums truncate">
                    /{m.target}
                    {m.unit === 'kcal' ? '' : m.unit}
                  </span>
                </span>
                <span className="text-[12.5px] font-semibold tabular-nums text-[#1C1C1E] dark:text-white shrink-0">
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
      <div className="flex items-center justify-between text-[12px] text-[#1C1C1E]/80 dark:text-white/85 tabular-nums mt-2 px-1">
        <span>
          {targets.targetDeficitKcal > 0
            ? `目标缺口 -${targets.targetDeficitKcal} kcal`
            : targets.targetDeficitKcal < 0
              ? `目标盈余 +${Math.abs(targets.targetDeficitKcal)} kcal`
              : '目标热量平衡'}
        </span>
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
