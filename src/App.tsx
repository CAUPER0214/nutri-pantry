import React, { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { BarChart3, Heart, Package, ShoppingCart } from 'lucide-react';
import { SettingsModal } from './components/SettingsModal';
import { ToastProvider } from './components/ToastContext';
import { db, DEFAULT_USER_SETTINGS, initializeLocalDB, todayISO } from './db/database';
import { PantryPage } from './pages/PantryPage';
import { ShoppingPage } from './pages/ShoppingPage';
import { SummaryPage } from './pages/SummaryPage';
import { TrendsPage } from './pages/TrendsPage';

type TabId = 'summary' | 'pantry' | 'shopping' | 'trends';

export const App: React.FC = () => {
  const [ready, setReady] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>('summary');
  const [selectedDate, setSelectedDate] = useState(todayISO());
  const [settingsOpen, setSettingsOpen] = useState(false);

  useEffect(() => {
    initializeLocalDB().then(() => setReady(true));
  }, []);

  const settings =
    useLiveQuery(() => db.userSettings.get('default'), [], DEFAULT_USER_SETTINGS) ??
    DEFAULT_USER_SETTINGS;
  const foodItems = useLiveQuery(() => db.foodItems.toArray(), [], []) ?? [];
  const batches = useLiveQuery(() => db.stockBatches.toArray(), [], []) ?? [];
  const recipes = useLiveQuery(() => db.recipes.toArray(), [], []) ?? [];
  const mealPreps = useLiveQuery(() => db.mealPreps.toArray(), [], []) ?? [];
  const dietLogs = useLiveQuery(() => db.dietLogs.toArray(), [], []) ?? [];
  const dailyMetrics = useLiveQuery(() => db.dailyMetrics.toArray(), [], []) ?? [];
  const shoppingItems = useLiveQuery(() => db.shoppingItems.toArray(), [], []) ?? [];

  if (!ready) {
    return (
      <div className="min-h-screen flex items-center justify-center text-[14px] text-[#8E8E93] bg-[#F7F5F2] dark:bg-black">
        正在加载本地数据库...
      </div>
    );
  }

  const tabs: Array<{ id: TabId; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'summary', label: '摘要', icon: <Heart className="w-5 h-5" /> },
    { id: 'pantry', label: '食材库', icon: <Package className="w-5 h-5" /> },
    {
      id: 'shopping',
      label: '采购',
      icon: <ShoppingCart className="w-5 h-5" />,
      badge: shoppingItems.length > 0 ? shoppingItems.length : undefined,
    },
    { id: 'trends', label: '趋势', icon: <BarChart3 className="w-5 h-5" /> },
  ];

  return (
    <ToastProvider>
      <div className="min-h-screen bg-[#F7F5F2] dark:bg-black text-[#1C1C1E] dark:text-white">
        <main className="max-w-[440px] mx-auto px-4 pt-2 safe-pb">
          {activeTab === 'summary' && (
            <SummaryPage
              selectedDate={selectedDate}
              onChangeDate={setSelectedDate}
              settings={settings}
              foodItems={foodItems}
              batches={batches}
              recipes={recipes}
              mealPreps={mealPreps}
              dietLogs={dietLogs}
              dailyMetrics={dailyMetrics}
              onOpenSettings={() => setSettingsOpen(true)}
            />
          )}

          {activeTab === 'pantry' && (
            <PantryPage
              foodItems={foodItems}
              batches={batches}
              recipes={recipes}
              dietLogs={dietLogs}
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
              settings={settings}
              foodItems={foodItems}
              batches={batches}
              dietLogs={dietLogs}
              dailyMetrics={dailyMetrics}
              onJumpToDate={(d) => {
                setSelectedDate(d);
                setActiveTab('summary');
              }}
            />
          )}
        </main>

        {/* Apple Health + Fitness Frosted Glass Bottom Tab Bar */}
        <nav className="fixed bottom-0 inset-x-0 z-40 apple-glass border-t border-black/[0.07] dark:border-white/[0.12]">
          <div className="max-w-[440px] mx-auto grid grid-cols-4 pt-2 safe-bottom-bar">
            {tabs.map((t) => {
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`tap-feedback relative flex flex-col items-center gap-0.5 ${
                    active ? 'text-[#FA114F]' : 'text-[#8E8E93]'
                  }`}
                >
                  <div className={`relative ${active ? 'animate-pop' : ''}`}>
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
                  <span className="text-[10px] font-semibold">{t.label}</span>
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
