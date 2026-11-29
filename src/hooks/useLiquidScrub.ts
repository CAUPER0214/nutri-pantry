import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

interface UseLiquidScrubParams {
  count: number;
  activeIndex: number;
  onSelectIndex: (index: number) => void;
  /**
   * When true (default, matching native iOS 26 Fitness Tab Bar):
   * dragging moves the overflowing magnifying glass lens and highlights/magnifies items live,
   * then commits the actual tab/segment switch smoothly upon pointer release!
   */
  commitOnRelease?: boolean;
}

export interface LiquidScrubState {
  containerRef: React.RefObject<HTMLDivElement>;
  /** Smooth rAF-tracked continuous lens position in index units [0..count-1] */
  pillIndex: number;
  /** Live highlighted index under the glass lens during drag, otherwise activeIndex */
  highlightedIndex: number;
  /** True while pointer is held down on the capsule */
  isPressed: boolean;
  /** True while actively scrubbing horizontally */
  isScrubbing: boolean;
  /** True briefly during a tap-switch hop so the lens lifts and glides cleanly */
  isHopping: boolean;
  /** Dynamic fluid lens scaleX (overflows & elongates across option midpoints) */
  lensScaleX: number;
  /** Dynamic fluid lens scaleY (overflows vertically like iOS 26 Liquid Glass lens) */
  lensScaleY: number;
  /** Specular brightness boost [1.0..1.35] */
  specularBoost: number;
  /** Directional caustic refraction shift (-1..1) */
  refractionShift: number;
  /** Increments on click-based switches to replay CSS lens hop */
  clickAnimKey: number;
  /** Returns [0..1] continuous optical magnification coverage of slot `idx` by the moving lens */
  getLensCoverage: (idx: number) => number;
  handlers: {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
    onPointerCancel: (e: React.PointerEvent<HTMLDivElement>) => void;
  };
}

function rubberBand(val: number, min: number, max: number): number {
  if (val < min) return min - Math.atan((min - val) * 3.2) * 0.16;
  if (val > max) return max + Math.atan((val - max) * 3.2) * 0.16;
  return val;
}

/**
 * Native iOS 26 Liquid Glass Magnifying Lens Scrub Engine.
 * Matches iOS 26 Fitness Tab Bar behavior:
 * 1. Idle: subtle embedded translucent pill inside the outer capsule.
 * 2. Press & Drag: pill instantaneously lifts & inflates into a crystal-clear overflowing glass lens
 *    with bright specular refraction rim, glides fluidly with rAF spring inertia, stretches across
 *    the midpoint between two options, magnifies underlying icons continuously, and commits + snaps
 *    cleanly back into embedded state upon release!
 * 3. Tap: briefly lifts into the crystal glass lens, glides to target slot, and settles back.
 */
export function useLiquidScrub({
  count,
  activeIndex,
  onSelectIndex,
  commitOnRelease = true,
}: UseLiquidScrubParams): LiquidScrubState {
  const containerRef = useRef<HTMLDivElement>(null);

  const [isPressed, setIsPressed] = useState(false);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [isHopping, setIsHopping] = useState(false);
  const [renderedPos, setRenderedPos] = useState(activeIndex);
  const [fluidState, setFluidState] = useState({
    sx: 1,
    sy: 1,
    specular: 1,
    refraction: 0,
  });
  const [clickAnimKey, setClickAnimKey] = useState(0);

  const draggingRef = useRef(false);
  const scrubbingRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const startXRef = useRef(0);
  const targetPosRef = useRef(activeIndex);
  const currentPosRef = useRef(activeIndex);
  const velocityPosRef = useRef(0);
  const lastCommittedRef = useRef(activeIndex);
  const prevActiveRef = useRef(activeIndex);
  const rafRef = useRef<number | null>(null);
  const hopTimerRef = useRef<number | null>(null);
  const lastFrameRef = useRef<number>(0);

  const triggerHop = useCallback(() => {
    if (hopTimerRef.current !== null) window.clearTimeout(hopTimerRef.current);
    setIsHopping(true);
    setClickAnimKey((k) => k + 1);
    hopTimerRef.current = window.setTimeout(() => {
      setIsHopping(false);
      hopTimerRef.current = null;
    }, 430);
  }, []);

  useEffect(() => {
    if (!draggingRef.current && prevActiveRef.current !== activeIndex) {
      prevActiveRef.current = activeIndex;
      currentPosRef.current = activeIndex;
      targetPosRef.current = activeIndex;
      setRenderedPos(activeIndex);
      triggerHop();
    }
    lastCommittedRef.current = activeIndex;
  }, [activeIndex, triggerHop]);

  const stopLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopLoop();
      if (hopTimerRef.current !== null) window.clearTimeout(hopTimerRef.current);
    };
  }, [stopLoop]);

  const startFluidLoop = useCallback(() => {
    if (rafRef.current !== null) return;
    lastFrameRef.current = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.032, Math.max(0.004, (now - lastFrameRef.current) / 1000));
      lastFrameRef.current = now;

      const target = targetPosRef.current;
      const cur = currentPosRef.current;
      const diff = target - cur;

      // Responsive critically-damped fluid follow
      const followRate = 26;
      const alpha = 1 - Math.exp(-followRate * dt);
      const next = Math.abs(diff) < 0.0004 ? target : cur + diff * alpha;
      const instVel = (next - cur) / dt;
      velocityPosRef.current = velocityPosRef.current * 0.62 + instVel * 0.38;
      currentPosRef.current = next;

      // Inter-option midpoint surface tension wave (0 at slot center, 1.0 exactly midway between two options)
      const nearestSlot = Math.round(next);
      const signedOffset = next - nearestSlot;
      const distFromCenter = Math.min(0.5, Math.abs(signedOffset));
      const bridge = Math.pow(Math.sin(Math.PI * distFromCenter), 1.1);

      // Edge rubber-band squish when pulling past first/last option
      const overscroll =
        next < 0 ? Math.abs(next) : next > count - 1 ? next - (count - 1) : 0;

      const speedStretch = Math.min(0.16, Math.abs(velocityPosRef.current) * 0.02);

      // iOS 26 active lens overflows both horizontally and vertically, and elongates noticeably across midpoints
      const sx = 1.14 + bridge * 0.16 + speedStretch + overscroll * 0.22;
      const sy = Math.max(1.12, 1.24 - bridge * 0.08 - speedStretch * 0.35 - overscroll * 0.1);
      const specular = 1.08 + bridge * 0.16 + speedStretch * 0.4;
      const refraction = Math.max(-1, Math.min(1, signedOffset * 2 + velocityPosRef.current * 0.09));

      setRenderedPos(next);
      setFluidState({ sx, sy, specular, refraction });

      if (draggingRef.current || Math.abs(diff) > 0.001) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(step);
  }, [count]);

  const computeContinuousIndex = useCallback(
    (clientX: number): { rawFloat: number; clampedIdx: number } => {
      const el = containerRef.current;
      if (!el || count <= 1) return { rawFloat: 0, clampedIdx: 0 };
      const rect = el.getBoundingClientRect();
      const slotW = rect.width / count;
      const rawFloat = (clientX - rect.left) / slotW - 0.5;
      const clampedIdx = Math.max(0, Math.min(count - 1, Math.round(rawFloat)));
      return { rawFloat, clampedIdx };
    },
    [count]
  );

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const el = containerRef.current;
      if (!el) return;

      if (hopTimerRef.current !== null) {
        window.clearTimeout(hopTimerRef.current);
        hopTimerRef.current = null;
        setIsHopping(false);
      }

      pointerIdRef.current = e.pointerId;
      startXRef.current = e.clientX;
      draggingRef.current = true;
      scrubbingRef.current = false;

      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture is unsupported
      }

      // Immediately lift into the crystal magnifying glass lens on press
      const { rawFloat, clampedIdx } = computeContinuousIndex(e.clientX);
      const startPos = clampedIdx === activeIndex ? activeIndex : activeIndex;
      currentPosRef.current = startPos;
      targetPosRef.current = clampedIdx === activeIndex ? rubberBand(rawFloat, 0, Math.max(0, count - 1)) : activeIndex;
      velocityPosRef.current = 0;

      setIsPressed(true);
      setIsScrubbing(false);
      setRenderedPos(startPos);
      setFluidState({ sx: 1.13, sy: 1.24, specular: 1.1, refraction: 0 });
    },
    [activeIndex, computeContinuousIndex, count]
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!draggingRef.current || pointerIdRef.current !== e.pointerId) return;

      const dxFromStart = Math.abs(e.clientX - startXRef.current);
      if (!scrubbingRef.current && dxFromStart > 4) {
        scrubbingRef.current = true;
        setIsScrubbing(true);
        startFluidLoop();
      }
      if (!scrubbingRef.current) return;

      const { rawFloat, clampedIdx } = computeContinuousIndex(e.clientX);
      targetPosRef.current = rubberBand(rawFloat, 0, Math.max(0, count - 1));

      if (!commitOnRelease && clampedIdx !== lastCommittedRef.current) {
        lastCommittedRef.current = clampedIdx;
        prevActiveRef.current = clampedIdx;
        onSelectIndex(clampedIdx);
      }
    },
    [commitOnRelease, computeContinuousIndex, count, onSelectIndex, startFluidLoop]
  );

  const finishDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
      if (!draggingRef.current || pointerIdRef.current !== e.pointerId) return;
      const wasScrubbing = scrubbingRef.current;
      draggingRef.current = false;
      scrubbingRef.current = false;
      pointerIdRef.current = null;
      stopLoop();

      const el = containerRef.current;
      if (el) {
        try {
          if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore
        }
      }

      if (!cancelled) {
        const { clampedIdx } = computeContinuousIndex(e.clientX);
        if (clampedIdx !== activeIndex) {
          lastCommittedRef.current = clampedIdx;
          prevActiveRef.current = clampedIdx;
          onSelectIndex(clampedIdx);
          if (!wasScrubbing) {
            triggerHop();
          }
        }
      }

      setIsPressed(false);
      setIsScrubbing(false);
      setFluidState({ sx: 1, sy: 1, specular: 1, refraction: 0 });
    },
    [activeIndex, computeContinuousIndex, onSelectIndex, stopLoop, triggerHop]
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => finishDrag(e, false),
    [finishDrag]
  );

  const onPointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => finishDrag(e, true),
    [finishDrag]
  );

  const pillIndex = isScrubbing ? renderedPos : activeIndex;
  const highlightedIndex = isScrubbing
    ? Math.max(0, Math.min(count - 1, Math.round(renderedPos)))
    : activeIndex;

  const getLensCoverage = useCallback(
    (idx: number) => {
      if (!isPressed && !isHopping) return idx === activeIndex ? 1 : 0;
      const dist = Math.abs(idx - pillIndex);
      return Math.max(0, 1 - dist);
    },
    [activeIndex, isHopping, isPressed, pillIndex]
  );

  return {
    containerRef,
    pillIndex,
    highlightedIndex,
    isPressed,
    isScrubbing,
    isHopping,
    lensScaleX: fluidState.sx,
    lensScaleY: fluidState.sy,
    specularBoost: fluidState.specular,
    refractionShift: fluidState.refraction,
    clickAnimKey,
    getLensCoverage,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    },
  };
}
