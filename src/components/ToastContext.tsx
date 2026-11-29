import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { Check, RotateCcw } from 'lucide-react';

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

interface ToastItem {
  id: number;
  message: string;
  tone: 'success' | 'warm' | 'danger';
  action?: ToastAction;
}

interface ToastContextValue {
  showToast: (
    message: string,
    tone?: 'success' | 'warm' | 'danger',
    action?: ToastAction
  ) => void;
}

const ToastContext = createContext<ToastContextValue>({ showToast: () => {} });

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toast, setToast] = useState<ToastItem | null>(null);
  const timerRef = useRef<number | null>(null);

  const dismiss = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setToast(null);
  }, []);

  const showToast = useCallback(
    (
      message: string,
      tone: 'success' | 'warm' | 'danger' = 'success',
      action?: ToastAction
    ) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      const id = Date.now() + Math.random();
      setToast({ id, message, tone, action });
      const duration = action ? 4500 : 2000;
      timerRef.current = window.setTimeout(() => {
        setToast((curr) => (curr?.id === id ? null : curr));
        timerRef.current = null;
      }, duration);
    },
    []
  );

  const badgeColor =
    toast?.tone === 'danger'
      ? 'bg-[#FF3B30]'
      : toast?.tone === 'warm'
        ? 'bg-[#FF6B35]'
        : 'bg-[#34C759]';

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      {toast && (
        <div
          key={toast.id}
          className="fixed safe-toast-top left-1/2 z-[100] animate-toast max-w-[92vw]"
        >
          <div className="liquid-glass-pill flex items-center gap-2 px-3.5 py-2 rounded-full text-[#1C1C1E] dark:text-white text-[13px] font-semibold">
            <span
              className={`w-5 h-5 rounded-full ${badgeColor} text-white flex items-center justify-center shrink-0`}
            >
              <Check className="w-3 h-3 stroke-[3]" />
            </span>
            <span className="truncate">{toast.message}</span>
            {toast.action && (
              <button
                type="button"
                onClick={async () => {
                  const fn = toast.action?.onClick;
                  dismiss();
                  if (fn) {
                    await fn();
                    showToast('已撤回操作', 'warm');
                  }
                }}
                className="tap-feedback shrink-0 ml-1 px-2.5 py-1 rounded-full bg-[#FA114F] text-white text-[11px] font-bold inline-flex items-center gap-1 leading-none"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{toast.action.label}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </ToastContext.Provider>
  );
};

export function useToast(): ToastContextValue {
  return useContext(ToastContext);
}

/**
 * Tactile action button that pops & temporarily morphs into a crisp "✓ Done" state on click,
 * so the user always knows immediately that their tap registered!
 */
interface FeedbackButtonProps {
  onClick: () => void | Promise<void>;
  doneLabel?: string;
  toastMessage?: string;
  className?: string;
  doneClassName?: string;
  children: React.ReactNode;
  title?: string;
}

export const FeedbackButton: React.FC<FeedbackButtonProps> = ({
  onClick,
  doneLabel = '已加入',
  toastMessage,
  className = '',
  doneClassName = 'bg-[#34C759] text-white',
  children,
  title,
}) => {
  const [done, setDone] = useState(false);
  const { showToast } = useToast();

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (done) return;
    await onClick();
    setDone(true);
    if (toastMessage) showToast(toastMessage);
    window.setTimeout(() => setDone(false), 1200);
  };

  return (
    <button
      type="button"
      title={title}
      onClick={handleClick}
      className={`tap-feedback ${done ? `animate-pop ${doneClassName}` : className}`}
    >
      {done ? (
        <span className="inline-flex items-center gap-1">
          <Check className="w-3.5 h-3.5 stroke-[2.8]" />
          <span>{doneLabel}</span>
        </span>
      ) : (
        children
      )}
    </button>
  );
};
