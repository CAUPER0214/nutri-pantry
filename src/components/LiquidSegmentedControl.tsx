import { useLiquidScrub } from '../hooks/useLiquidScrub';

export interface LiquidSegmentOption<T extends string> {
  id: T;
  label: string;
}

interface LiquidSegmentedControlProps<T extends string> {
  options: Array<LiquidSegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  /** 'glass' = crystal translucent droplet; 'accent' = rose-pink tinted resting pill */
  variant?: 'glass' | 'accent';
  size?: 'xs' | 'sm' | 'md';
  className?: string;
}

/**
 * Native iOS 26 Liquid Glass segmented capsule control:
 * - Idle: subtle embedded pill inside translucent glass track
 * - Press & drag (or tap hop): lifts into an overflowing crystal magnifying lens with specular rim,
 *   glides smoothly across option midpoints with fluid elongation & optical text magnification,
 *   and commits + snaps neatly upon release.
 */
export function LiquidSegmentedControl<T extends string>({
  options,
  value,
  onChange,
  variant = 'glass',
  size = 'md',
  className = '',
}: LiquidSegmentedControlProps<T>) {
  const count = Math.max(1, options.length);
  const activeIdx = Math.max(
    0,
    options.findIndex((o) => o.id === value)
  );

  const {
    containerRef,
    pillIndex,
    highlightedIndex,
    isPressed,
    isScrubbing,
    isHopping,
    lensScaleX,
    lensScaleY,
    specularBoost,
    refractionShift,
    clickAnimKey,
    getLensCoverage,
    handlers,
  } = useLiquidScrub({
    count,
    activeIndex: activeIdx,
    onSelectIndex: (idx) => {
      const opt = options[idx];
      if (opt && opt.id !== value) onChange(opt.id);
    },
  });

  const padClass = size === 'xs' ? 'p-0.5 rounded-full' : 'p-1 rounded-full';
  const btnClass =
    size === 'xs'
      ? 'py-1 px-2 text-[11px]'
      : size === 'sm'
        ? 'py-1.5 px-2 text-[12px]'
        : 'py-2 px-2.5 text-[13px]';

  const restingPillClass =
    variant === 'accent' ? 'liquid-glass-active-accent' : 'liquid-glass-active-pill';

  const showCrystalLens = isPressed || isHopping;

  return (
    <div
      ref={containerRef}
      {...handlers}
      className={`liquid-glass-pill relative overflow-visible grid select-none touch-none cursor-grab active:cursor-grabbing ${padClass} ${className}`}
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
    >
      {/* Resting Embedded Pill OR Active Overflowing Crystal Magnifying Lens */}
      <div
        aria-hidden="true"
        className={`pointer-events-none absolute top-0 bottom-0 left-0 ${
          showCrystalLens ? 'z-20' : 'z-0'
        } ${size === 'xs' ? 'p-0.5' : 'p-1'} ${isScrubbing ? '' : 'liquid-slider-track'}`}
        style={{
          width: `${100 / count}%`,
          transform: `translateX(${pillIndex * 100}%)`,
        }}
      >
        <div
          key={isPressed ? 'lens' : clickAnimKey}
          className={`relative overflow-hidden w-full h-full rounded-full transition-[background,border-color,box-shadow] duration-200 ${
            showCrystalLens ? 'liquid-glass-lens' : restingPillClass
          } ${!isPressed && isHopping ? 'liquid-lens-hop' : ''}`}
          style={
            isPressed
              ? {
                  transform: `scaleX(${lensScaleX}) scaleY(${lensScaleY})`,
                  filter: `brightness(${specularBoost})`,
                  transition: isScrubbing
                    ? 'none'
                    : 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1), filter 150ms ease-out',
                }
              : undefined
          }
        >
          {showCrystalLens && (
            <div
              className="pointer-events-none absolute inset-0 rounded-full"
              style={{
                background:
                  'radial-gradient(ellipse 68% 82% at 50% 24%, rgba(255,255,255,0.44) 0%, rgba(255,255,255,0) 70%)',
                transform: `translateX(${refractionShift * 28}%)`,
              }}
            />
          )}
        </div>
      </div>

      {options.map((opt, idx) => {
        const active = idx === highlightedIndex;
        const coverage = getLensCoverage(idx);
        const textScale = isPressed ? 1 + coverage * 0.11 : 1;
        const textColor =
          active && variant === 'accent' && !showCrystalLens
            ? 'text-white'
            : active && variant === 'accent' && showCrystalLens
              ? 'text-[#FA114F]'
              : active
                ? 'text-[#1C1C1E] dark:text-white'
                : 'text-[#1C1C1E]/70 dark:text-white/75';
        return (
          <button
            key={opt.id}
            type="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onChange(opt.id);
              }
            }}
            className={`relative z-10 font-semibold leading-none rounded-full transition-colors duration-150 ${btnClass} ${textColor}`}
          >
            <span
              className="inline-block"
              style={{
                transform: `scale(${textScale.toFixed(3)})`,
                transition: isScrubbing ? 'none' : 'transform 160ms ease-out',
              }}
            >
              {opt.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
