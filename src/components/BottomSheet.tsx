import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface BottomSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
}

export const BottomSheet: React.FC<BottomSheetProps> = ({
  open,
  onClose,
  title,
  subtitle,
  headerRight,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-[4px] transition-opacity"
        onClick={onClose}
      />

      {/* Sheet container (iOS Liquid Glass drawer) */}
      <div className="liquid-glass-sheet relative z-10 w-full max-w-[460px] max-h-[90vh] flex flex-col rounded-t-[30px] sm:rounded-[30px] overflow-hidden animate-sheet-up">
        {/* Drag handle */}
        <div className="flex justify-center pt-2.5 pb-1">
          <div className="w-9 h-1 rounded-full bg-black/15 dark:bg-white/25" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-5 pb-3 pt-1 border-b border-black/[0.06] dark:border-white/[0.1]">
          <div className="min-w-0">
            <h3 className="text-[17px] font-semibold tracking-tight truncate text-[#1C1C1E] dark:text-white">{title}</h3>
            {subtitle && (
              <p className="text-[12px] text-[#1C1C1E]/70 dark:text-white/75 truncate mt-0.5">{subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {headerRight}
            <button
              type="button"
              onClick={onClose}
              className="tap-feedback w-8 h-8 rounded-full bg-black/[0.06] dark:bg-white/[0.12] flex items-center justify-center text-[#1C1C1E]/75 dark:text-white"
              aria-label="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-3.5">{children}</div>
      </div>
    </div>
  );
};
