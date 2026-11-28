import React, { useRef, useState } from 'react';
import { Database, Download, FileSpreadsheet, ShieldCheck, Sparkles, Trash2, Upload } from 'lucide-react';
import { seedSampleDemoData, updateUserSettings } from '../db/actions';
import { db, exportDietLogsCSV, exportFullBackup, importFullBackup, initializeLocalDB } from '../db/database';
import type { GoalMode, UserSettings } from '../db/schema';
import { BottomSheet } from './BottomSheet';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: UserSettings;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose, settings }) => {
  const [sex, setSex] = useState<'male' | 'female'>(settings.sex);
  const [birthYear, setBirthYear] = useState(String(settings.birthYear));
  const [heightCm, setHeightCm] = useState(String(settings.heightCm));
  const [goalMode, setGoalMode] = useState<GoalMode>(settings.goalMode);
  const [weeklyRatePct, setWeeklyRatePct] = useState(settings.weeklyRatePct);
  const [proteinPerKg, setProteinPerKg] = useState(settings.proteinPerKg);
  const [cup1, setCup1] = useState(String(settings.waterQuickAmounts[0]));
  const [cup2, setCup2] = useState(String(settings.waterQuickAmounts[1]));
  const [message, setMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true);

  const handleSaveSettings = async () => {
    await updateUserSettings({
      sex,
      birthYear: parseInt(birthYear, 10) || 1996,
      heightCm: parseFloat(heightCm) || 175,
      goalMode,
      weeklyRatePct,
      proteinPerKg,
      waterQuickAmounts: [Math.max(50, parseInt(cup1, 10) || 250), Math.max(50, parseInt(cup2, 10) || 500)],
    });
    setMessage('身体档案与科学目标已更新');
  };

  const handleExportJson = async () => {
    const payload = await exportFullBackup();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `食记本地备份-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMessage('已导出全量 JSON 备份，可存入 iPhone「文件」或隔空投送给 Mac。');
  };

  const handleExportCsv = async () => {
    const csv = await exportDietLogsCSV();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `食记饮食明细-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    setMessage('已导出 CSV 表格（兼容 Excel / Apple Numbers）。');
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      await importFullBackup(parsed);
      setMessage('备份已无损恢复！');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '导入失败，请检查文件格式。');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleLoadDemo = async () => {
    await seedSampleDemoData();
    setMessage('已注入示范数据（含牛奶双批次价格波动、7天体重与手表消耗、食谱与备餐），关闭弹窗即可体验！');
  };

  const handleClearAll = async () => {
    if (!window.confirm('确定清空本机所有数据吗？建议先点击上方导出 JSON 备份。')) return;
    await db.delete();
    await db.open();
    await initializeLocalDB();
    setMessage('已清空全部本地数据。');
  };

  return (
    <BottomSheet open={open} onClose={onClose} title="身体档案与本地数据" subtitle="所有数据仅存设备本地 IndexedDB，绝不上网">
      <div className="space-y-3.5 pb-6">
        {message && (
          <div className="text-[12px] text-[#34C759] bg-[#34C759]/12 rounded-2xl px-3.5 py-2.5 font-medium">
            {message}
          </div>
        )}

        {/* PWA Standalone Status Banner */}
        <div className="apple-card p-3.5 flex items-start gap-2.5">
          <ShieldCheck
            className={`w-5 h-5 shrink-0 mt-0.5 ${isStandalone ? 'text-[#34C759]' : 'text-[#FF9500]'}`}
          />
          <div className="text-[12px]">
            <div className="font-semibold">
              {isStandalone ? '已运行在 iPhone 独立主屏幕模式（永久存储）' : '当前为浏览器标签页预览模式'}
            </div>
            <p className="text-[#8E8E93] mt-0.5 leading-relaxed">
              {isStandalone
                ? '已豁免 Safari 7 天清理限制，离线可用。建议每月导出一次 JSON 留底。'
                : '在 iPhone Safari 正式使用时，请先点底部分享 →「添加到主屏幕」，再从桌面图标打开开始记账！'}
            </p>
          </div>
        </div>

        {/* Science Body & Deficit Settings */}
        <div className="apple-card p-3.5 space-y-3">
          <div className="text-[13px] font-semibold">身体档案 & 科学缺口引擎</div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] text-[#8E8E93] mb-1">性别</label>
              <div className="grid grid-cols-2 bg-[#F2F2F7] dark:bg-black/40 p-0.5 rounded-xl text-[12px]">
                <button
                  type="button"
                  onClick={() => setSex('male')}
                  className={`py-1.5 rounded-lg font-medium ${sex === 'male' ? 'bg-white dark:bg-[#2C2C2E] shadow-sm' : 'text-[#8E8E93]'}`}
                >
                  男
                </button>
                <button
                  type="button"
                  onClick={() => setSex('female')}
                  className={`py-1.5 rounded-lg font-medium ${sex === 'female' ? 'bg-white dark:bg-[#2C2C2E] shadow-sm' : 'text-[#8E8E93]'}`}
                >
                  女
                </button>
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-[#8E8E93] mb-1">出生年份</label>
              <input
                type="number"
                value={birthYear}
                onChange={(e) => setBirthYear(e.target.value)}
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-1.5 text-[14px] tabular-nums outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#8E8E93] mb-1">身高 (cm)</label>
              <input
                type="number"
                value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)}
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-1.5 text-[14px] tabular-nums outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[#8E8E93] mb-1">当前阶段目标</label>
            <div className="grid grid-cols-3 gap-1.5 bg-[#F2F2F7] dark:bg-black/40 p-1 rounded-xl text-[12px]">
              {[
                { id: 'cut', label: '科学减脂' },
                { id: 'maintain', label: '体重维持' },
                { id: 'bulk', label: '干净增肌' },
              ].map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setGoalMode(g.id as GoalMode)}
                  className={`py-1.5 rounded-lg font-medium ${
                    goalMode === g.id ? 'bg-white dark:bg-[#2C2C2E] shadow-sm' : 'text-[#8E8E93]'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          </div>

          {goalMode !== 'maintain' && (
            <div>
              <div className="flex justify-between text-[12px] mb-1">
                <span className="text-[#8E8E93]">每周目标速率（体重百分比）</span>
                <span className="font-semibold text-[#FA114F] tabular-nums">{weeklyRatePct.toFixed(2)}% / 周</span>
              </div>
              <input
                type="range"
                min="0.3"
                max="1.0"
                step="0.05"
                value={weeklyRatePct}
                onChange={(e) => setWeeklyRatePct(parseFloat(e.target.value))}
                className="w-full accent-[#FA114F]"
              />
              <div className="flex justify-between text-[10px] text-[#8E8E93]">
                <span>0.3% 极温和保肌</span>
                <span>0.6% 推荐平衡</span>
                <span>1.0% 积极</span>
              </div>
            </div>
          )}

          <div>
            <div className="flex justify-between text-[12px] mb-1">
              <span className="text-[#8E8E93]">蛋白质目标系数</span>
              <span className="font-semibold text-[#FA114F] tabular-nums">{proteinPerKg.toFixed(1)} g / kg 体重</span>
            </div>
            <input
              type="range"
              min="1.4"
              max="2.2"
              step="0.1"
              value={proteinPerKg}
              onChange={(e) => setProteinPerKg(parseFloat(e.target.value))}
              className="w-full accent-[#FA114F]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-[#8E8E93] mb-1">常用水杯 1 (ml)</label>
              <input
                type="number"
                value={cup1}
                onChange={(e) => setCup1(e.target.value)}
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-1.5 text-[13px] tabular-nums outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#8E8E93] mb-1">常用水杯 2 (ml)</label>
              <input
                type="number"
                value={cup2}
                onChange={(e) => setCup2(e.target.value)}
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-1.5 text-[13px] tabular-nums outline-none"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleSaveSettings}
            className="w-full py-2.5 rounded-xl bg-[#FA114F] text-white text-[14px] font-semibold"
          >
            保存身体与目标参数
          </button>
        </div>

        {/* Local Backup Center */}
        <div className="apple-card p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold flex items-center gap-1.5">
              <Database className="w-4 h-4 text-[#FA114F]" /> 本地数据保险箱
            </span>
            {settings.lastBackupAt && (
              <span className="text-[11px] text-[#8E8E93]">
                上次备份：{settings.lastBackupAt.slice(0, 10)}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleExportJson}
              className="py-2.5 px-3 rounded-xl bg-[#FA114F]/12 text-[#FA114F] text-[13px] font-medium flex items-center justify-center gap-1.5"
            >
              <Download className="w-4 h-4" /> 导出 JSON 备份
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="py-2.5 px-3 rounded-xl bg-[#34C759]/12 text-[#34C759] text-[13px] font-medium flex items-center justify-center gap-1.5"
            >
              <Upload className="w-4 h-4" /> 导入 JSON 恢复
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleImportJson}
              className="hidden"
            />
          </div>
          <button
            type="button"
            onClick={handleExportCsv}
            className="w-full py-2 rounded-xl bg-[#F2F2F7] dark:bg-white/[0.06] text-[12px] font-medium flex items-center justify-center gap-1.5"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#8E8E93]" /> 导出饮食记录 CSV 表格（Excel/Numbers）
          </button>
        </div>

        {/* Demo Data & Reset */}
        <div className="apple-card p-3.5 space-y-2">
          <div className="text-[12px] font-semibold text-[#8E8E93]">体验与重置工具</div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleLoadDemo}
              className="py-2 px-3 rounded-xl bg-[#FF6B35]/12 text-[#FF6B35] text-[12px] font-medium flex items-center justify-center gap-1"
            >
              <Sparkles className="w-3.5 h-3.5" /> 加载示范体验数据
            </button>
            <button
              type="button"
              onClick={handleClearAll}
              className="py-2 px-3 rounded-xl bg-[#FF3B30]/10 text-[#FF3B30] text-[12px] font-medium flex items-center justify-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" /> 清空全部数据
            </button>
          </div>
        </div>
      </div>
    </BottomSheet>
  );
};
