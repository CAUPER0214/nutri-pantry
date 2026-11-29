import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { BarChart3, Heart, Package, ShoppingCart } from 'lucide-react';
import { SettingsModal } from './components/SettingsModal';
import { ToastProvider } from './components/ToastContext';
import { db, DEFAULT_USER_SETTINGS, initializeLocalDB, todayISO } from './db/database';
import { useLiquidScrub } from './hooks/useLiquidScrub';
import { PantryPage } from './pages/PantryPage';
import { ShoppingPage } from './pages/ShoppingPage';
import { SummaryPage } from './pages/SummaryPage';
import { TrendsPage } from './pages/TrendsPage';

type TabId = 'summary' | 'pantry' | 'shopping' | 'trends';

export const App: React.FC = () => {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>('summary');
  const [selectedDate, setSelectedDate] = useState(todayISO());
  const [todayKey, setTodayKey] = useState(todayISO());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const lastTodayRef = useRef(todayISO());

  useEffect(() => {
    initializeLocalDB().then(() => setReady(true));
  }, []);

  // Automatically roll over selectedDate when iOS PWA resumes past midnight
  useEffect(() => {
    const syncMidnight = () => {
      const nowToday = todayISO();
      if (nowToday !== lastTodayRef.current) {
        const prevToday = lastTodayRef.current;
        lastTodayRef.current = nowToday;
        setTodayKey(nowToday);
        setSelectedDate((curr) => (curr === prevToday ? nowToday : curr));
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncMidnight();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', syncMidnight);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', syncMidnight);
    };
  }, []);

  const settings =
    useLiveQuery(() => db.userSettings.get('default'), [], DEFAULT_USER_SETTINGS) ??
    DEFAULT_USER_SETTINGS;
  const foodItems = useLiveQuery(() => db.foodItems.toArray(), [], []) ?? [];
  const batches = useLiveQuery(() => db.stockBatches.toArray(), [], []) ?? [];
  const recipes = useLiveQuery(() => db.recipes.toArray(), [], []) ?? [];
  const mealPreps = useLiveQuery(() => db.mealPreps.toArray(), [], []) ?? [];
  const dietLogs = useLiveQuery(() => db.dietLogs.toArray(), [], []) ?? [];
  const stockAdjustments = useLiveQuery(() => db.stockAdjustments.toArray(), [], []) ?? [];
  const dailyMetrics = useLiveQuery(() => db.dailyMetrics.toArray(), [], []) ?? [];
  const shoppingItems = useLiveQuery(() => db.shoppingItems.toArray(), [], []) ?? [];

  // Gentle backup reminder dot when user has meaningful logs and hasn't backed up in 30 days
  const needsBackupReminder = useMemo(() => {
    if (dietLogs.length < 5) return false;
    if (!settings.lastBackupAt) return true;
    const diffMs = Date.now() - new Date(settings.lastBackupAt).getTime();
    return diffMs > 30 * 86400000;
  }, [dietLogs.length, settings.lastBackupAt]);

  const tabOrder: TabId[] = ['summary', 'pantry', 'shopping', 'trends'];
  const activeTabIdx = Math.max(0, tabOrder.indexOf(activeTab));

  const tabScrub = useLiquidScrub({
    count: tabOrder.length,
    activeIndex: activeTabIdx,
    onSelectIndex: (idx) => {
      const next = tabOrder[idx];
      if (next && next !== activeTab) setActiveTab(next);
    },
  });

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center text-[14px] text-[#1C1C1E]/75 dark:text-white/80 bg-[#F7F5F2] dark:bg-black">
        正在加载本地数据库...
      </div>
    );
  }

  const tabs: Array<{ id: TabId; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'summary', label: '摘要', icon: <Heart className="w-[19px] h-[19px]" /> },
    { id: 'pantry', label: '食材库', icon: <Package className="w-[19px] h-[19px]" /> },
    {
      id: 'shopping',
      label: '采购',
      icon: <ShoppingCart className="w-[19px] h-[19px]" />,
      badge: shoppingItems.length > 0 ? shoppingItems.length : undefined,
    },
    { id: 'trends', label: '趋势', icon: <BarChart3 className="w-[19px] h-[19px]" /> },
  ];

  const handleSelectTab = (id: TabId) => {
    if (id !== activeTab) setActiveTab(id);
  };

  const showCrystalLens = tabScrub.isPressed || tabScrub.isHopping;

  return (
    <ToastProvider>
      <div className="min-h-screen bg-[#F7F5F2] dark:bg-black text-[#1C1C1E] dark:text-white">
        <main className="max-w-[440px] mx-auto px-4 safe-pt safe-pb">
          {activeTab === 'summary' && (
            <SummaryPage
              selectedDate={selectedDate}
              todayDate={todayKey}
              onChangeDate={setSelectedDate}
              settings={settings}
              foodItems={foodItems}
              batches={batches}
              recipes={recipes}
              mealPreps={mealPreps}
              dietLogs={dietLogs}
              dailyMetrics={dailyMetrics}
              needsBackupReminder={needsBackupReminder}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}

          {activeTab === 'pantry' && (
            <PantryPage
              foodItems={foodItems}
              batches={batches}
              recipes={recipes}
              dietLogs={dietLogs}
              stockAdjustments={stockAdjustments}
              selectedDate={selectedDate}
            />
          )}

          {activeTab === 'shopping' && (
            <ShoppingPage
              shoppingItems={shoppingItems}
              foodItems={foodItems}
              batches={batches}
            />
          )}

          {activeTab === 'trends' && (
            <TrendsPage
              todayDate={todayKey}
              settings={settings}
              foodItems={foodItems}
              batches={batches}
              dietLogs={dietLogs}
              dailyMetrics={dailyMetrics}
              onJumpToDate={(d) => {
                setSelectedDate(d);
                handleSelectTab('summary');
              }}
            />
          )}
        </main>

        {/* iOS 26 Liquid Glass Floating Capsule Bottom Tab Bar with Overflowing Crystal Magnifying Lens */}
        <nav className="fixed inset-x-0 safe-bottom-float z-40 px-4 pointer-events-none">
          <div
            ref={tabScrub.containerRef}
            {...tabScrub.handlers}
            className="max-w-[408px] mx-auto liquid-glass-bar relative overflow-visible rounded-[32px] p-1.5 grid grid-cols-4 pointer-events-auto select-none touch-none cursor-grab active:cursor-grabbing"
          >
            {/* Resting Embedded Pill OR Active Overflowing Crystal Magnifying Lens */}
            <div
              aria-hidden="true"
              className={`pointer-events-none absolute top-1.5 bottom-1.5 left-1.5 w-[calc((100%-12px)/4)] ${
                showCrystalLens ? 'z-20' : 'z-0'
              } ${tabScrub.isScrubbing ? '' : 'liquid-slider-track'}`}
              style={{ transform: `translateX(${tabScrub.pillIndex * 100}%)` }}
            >
              <div
                key={tabScrub.isPressed ? 'lens' : tabScrub.clickAnimKey}
                className={`relative overflow-hidden w-full h-full rounded-[28px] transition-[background,border-color,box-shadow] duration-200 ${
                  showCrystalLens ? 'liquid-glass-lens' : 'liquid-glass-active-pill'
                } ${!tabScrub.isPressed && tabScrub.isHopping ? 'liquid-lens-hop' : ''}`}
                style={
                  tabScrub.isPressed
                    ? {
                        transform: `scaleX(${tabScrub.lensScaleX}) scaleY(${tabScrub.lensScaleY})`,
                        filter: `brightness(${tabScrub.specularBoost})`,
                        transition: tabScrub.isScrubbing
                          ? 'none'
                          : 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1), filter 150ms ease-out',
                      }
                    : undefined
                }
              >
                {showCrystalLens && (
                  <div
                    className="pointer-events-none absolute inset-0 rounded-[28px]"
                    style={{
                      background:
                        'radial-gradient(ellipse 68% 82% at 50% 22%, rgba(255,255,255,0.46) 0%, rgba(255,255,255,0) 70%)',
                      transform: `translateX(${tabScrub.refractionShift * 28}%)`,
                    }}
                  />
                )}
              </div>
            </div>

            {tabs.map((t, idx) => {
              const active = idx === tabScrub.highlightedIndex;
              const coverage = tabScrub.getLensCoverage(idx);
              const itemScale = tabScrub.isPressed ? 1 + coverage * 0.14 : active ? 1.03 : 1;
              return (
                <button
                  key={t.id}
                  type="button"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleSelectTab(t.id);
                    }
                  }}
                  className={`relative z-10 flex flex-col items-center justify-center gap-0.5 py-2 rounded-[26px] transition-colors duration-150 ${
                    active
                      ? 'text-[#FA114F]'
                      : 'text-[#1C1C1E]/75 dark:text-white/85'
                  }`}
                >
                  <div
                    className="flex flex-col items-center justify-center gap-0.5"
                    style={{
                      transform: `scale(${itemScale.toFixed(3)})`,
                      transition: tabScrub.isScrubbing ? 'none' : 'transform 160ms ease-out',
                    }}
                  >
                    <div className="relative">
                      {t.icon}
                      {t.badge !== undefined && (
                        <span
                          key={t.badge}
                          className="animate-pop absolute -top-1.5 -right-2.5 min-w-[16px] h-4 px-1 rounded-full bg-[#FA114F] text-white text-[10px] font-bold flex items-center justify-center tabular-nums"
                        >
                          {t.badge}
                        </span>
                      )}
                    </div>
                    <span className="text-[10px] font-semibold leading-none mt-0.5">{t.label}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </nav>

        {settingsOpen && (
          <SettingsModal
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            settings={settings}
          />
        )}
      </div>
    </ToastProvider>
  );
};

export default App;
