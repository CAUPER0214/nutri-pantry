import React, { createContext, useCallback, useContext, useState } from 'react';
import { Check } from 'lucide-react';

interface ToastItem {
  id: number;
  message: string;
  tone: 'success' | 'warm' | 'danger';
}

interface ToastContextValue {
  showToast: (message: string, tone?: 'success' | 'warm' | 'danger') => void;
}

const ToastContext = createContext<ToastContextValue>({ showToast: () => {} });

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toast, setToast] = useState<ToastItem | null>(null);

  const showToast = useCallback((message: string, tone: 'success' | 'warm' | 'danger' = 'success') => {
    const id = Date.now();
    setToast({ id, message, tone });
    window.setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 1800);
  }, []);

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
          className="fixed top-4 left-1/2 z-[100] animate-toast pointer-events-none"
        >
          <div className="flex items-center gap-2 px-4 py-2.5 rounded-full bg-[#1C1C1E]/95 dark:bg-white/95 text-white dark:text-[#1C1C1E] shadow-xl text-[13px] font-semibold whitespace-nowrap">
            <span className={`w-5 h-5 rounded-full ${badgeColor} text-white flex items-center justify-center shrink-0`}>
              <Check className="w-3 h-3 stroke-[3]" />
            </span>
            <span>{toast.message}</span>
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
