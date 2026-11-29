import React, { useEffect, useRef, useState } from 'react';
import { Check, Database, Download, FileSpreadsheet, ShieldCheck, Trash2, Upload } from 'lucide-react';
import { seedSampleDemoData, updateUserSettings } from '../db/actions';
import {
  db,
  exportDietLogsCSV,
  exportFullBackup,
  importFullBackup,
  initializeLocalDB,
  summarizeBackupPayload,
  validateBackupPayload,
  type BackupSummary,
} from '../db/database';
import type { FullBackupPayload, GoalMode, UserSettings } from '../db/schema';
import { BottomSheet } from './BottomSheet';
import { LiquidSegmentedControl } from './LiquidSegmentedControl';
import { useToast } from './ToastContext';

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  settings: UserSettings;
}

const ACTIVITY_OPTIONS = [
  { value: 1.2, label: '久坐办公', desc: '很少运动' },
  { value: 1.375, label: '轻度活动', desc: '每周1-3次' },
  { value: 1.55, label: '中度训练', desc: '每周3-5次' },
  { value: 1.725, label: '高强度', desc: '几乎每天练' },
];

async function saveOrShareBlob(blob: Blob, filename: string, title: string): Promise<'shared' | 'downloaded'> {
  // Prefer native Web Share with Files on iOS standalone PWA so user can save directly to Files / AirDrop
  try {
    const file = new File([blob], filename, { type: blob.type });
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] })
    ) {
      await navigator.share({ files: [file], title });
      return 'shared';
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    // Fall through to anchor download
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Delay revoking URL so iOS Safari completes download
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'downloaded';
}

export const SettingsModal: React.FC<SettingsModalProps> = ({ open, onClose, settings }) => {
  const { showToast } = useToast();
  const [sex, setSex] = useState<'male' | 'female'>(settings.sex);
  const [birthYear, setBirthYear] = useState(String(settings.birthYear));
  const [heightCm, setHeightCm] = useState(String(settings.heightCm));
  const [activityFactor, setActivityFactor] = useState(settings.activityFactor);
  const [goalMode, setGoalMode] = useState<GoalMode>(settings.goalMode);
  const [weeklyRatePct, setWeeklyRatePct] = useState(settings.weeklyRatePct);
  const [proteinPerKg, setProteinPerKg] = useState(settings.proteinPerKg);
  const [adaptiveEnabled, setAdaptiveEnabled] = useState(settings.adaptiveCalibrationEnabled);
  const [cup1, setCup1] = useState(String(settings.waterQuickAmounts[0]));
  const [cup2, setCup2] = useState(String(settings.waterQuickAmounts[1]));
  const [savedJustNow, setSavedJustNow] = useState(false);

  // Two-step safe backup restore preview
  const [pendingImport, setPendingImport] = useState<{
    payload: FullBackupPayload;
    summary: BackupSummary;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Keep form in sync if settings change externally (e.g. after JSON import)
  useEffect(() => {
    setSex(settings.sex);
    setBirthYear(String(settings.birthYear));
    setHeightCm(String(settings.heightCm));
    setActivityFactor(settings.activityFactor);
    setGoalMode(settings.goalMode);
    setWeeklyRatePct(settings.weeklyRatePct);
    setProteinPerKg(settings.proteinPerKg);
    setAdaptiveEnabled(settings.adaptiveCalibrationEnabled);
    setCup1(String(settings.waterQuickAmounts[0]));
    setCup2(String(settings.waterQuickAmounts[1]));
  }, [settings]);

  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true);

  const handleSaveSettings = async () => {
    await updateUserSettings({
      sex,
      birthYear: Math.max(1930, Math.min(2020, parseInt(birthYear, 10) || 1996)),
      heightCm: Math.max(100, Math.min(230, parseFloat(heightCm) || 175)),
      activityFactor,
      goalMode,
      weeklyRatePct,
      proteinPerKg,
      adaptiveCalibrationEnabled: adaptiveEnabled,
      waterQuickAmounts: [
        Math.max(50, parseInt(cup1, 10) || 250),
        Math.max(50, parseInt(cup2, 10) || 500),
      ],
    });
    setSavedJustNow(true);
    showToast('身体档案与目标参数已保存');
    window.setTimeout(() => {
      setSavedJustNow(false);
      onClose();
    }, 360);
  };

  const handleExportJson = async () => {
    try {
      const payload = await exportFullBackup();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const filename = `食记本地备份-${new Date().toISOString().slice(0, 10)}.json`;
      await saveOrShareBlob(blob, filename, '食记本地全量备份');
      showToast('已导出全量 JSON 备份');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showToast('导出备份失败，请重试', 'danger');
    }
  };

  const handleExportCsv = async () => {
    try {
      const csv = await exportDietLogsCSV();
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const filename = `食记饮食明细-${new Date().toISOString().slice(0, 10)}.csv`;
      await saveOrShareBlob(blob, filename, '食记饮食记录 CSV');
      showToast('已导出 CSV 表格');
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      showToast('导出 CSV 失败，请重试', 'danger');
    }
  };

  const handleSelectImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const raw = JSON.parse(text);
      const validated = validateBackupPayload(raw);
      const summary = summarizeBackupPayload(validated);
      setPendingImport({ payload: validated, summary });
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入失败，请检查备份文件格式', 'danger');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleConfirmImport = async () => {
    if (!pendingImport) return;
    try {
      await importFullBackup(pendingImport.payload);
      setPendingImport(null);
      showToast('备份已无损恢复');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '恢复失败', 'danger');
    }
  };

  const handleLoadDemo = async () => {
    await seedSampleDemoData();
    showToast('已加载示范体验数据');
    onClose();
  };

  const handleClearAll = async () => {
    if (!window.confirm('确定清空本机所有数据吗？建议先点击上方导出 JSON 备份。')) return;
    await db.delete();
    await db.open();
    await initializeLocalDB();
    showToast('已清空全部本地数据', 'danger');
    onClose();
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="身体档案与本地数据"
      subtitle="所有数据仅存设备本地 IndexedDB，绝不上网"
    >
      <div className="space-y-3.5 pb-6">
        {/* PWA Standalone Status Banner */}
        <div className="apple-card p-3.5 flex items-start gap-2.5">
          <ShieldCheck
            className={`w-5 h-5 shrink-0 mt-0.5 ${isStandalone ? 'text-[#34C759]' : 'text-[#FF9500]'}`}
          />
          <div className="text-[12px]">
            <div className="font-semibold text-[#1C1C1E] dark:text-white">
              {isStandalone ? '已运行在 iPhone 独立主屏幕模式（永久存储）' : '当前为浏览器标签页预览模式'}
            </div>
            <p className="text-[#1C1C1E]/75 dark:text-white/80 mt-0.5 leading-relaxed">
              {isStandalone
                ? '已豁免 Safari 7 天清理限制，离线可用。建议每月导出一次 JSON 留底。'
                : '在 iPhone Safari 正式使用时，请先点底部分享 →「添加到主屏幕」，再从桌面图标打开开始记账。'}
            </p>
          </div>
        </div>

        {/* Science Body & Deficit Settings */}
        <div className="apple-card p-3.5 space-y-3">
          <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white">
            身体档案与科学目标引擎
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">性别</label>
              <LiquidSegmentedControl
                size="sm"
                options={[
                  { id: 'male', label: '男' },
                  { id: 'female', label: '女' },
                ]}
                value={sex}
                onChange={setSex}
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                出生年份
              </label>
              <input
                type="number"
                value={birthYear}
                onChange={(e) => setBirthYear(e.target.value)}
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-1.5 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                身高 (cm)
              </label>
              <input
                type="number"
                value={heightCm}
                onChange={(e) => setHeightCm(e.target.value)}
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-2.5 py-1.5 text-[14px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
            </div>
          </div>

          {/* Activity Factor */}
          <div>
            <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
              日常活动量（未同步手表时的消耗系数）
            </label>
            <LiquidSegmentedControl
              size="xs"
              options={ACTIVITY_OPTIONS.map((opt) => ({
                id: String(opt.value),
                label: opt.label,
              }))}
              value={String(
                ACTIVITY_OPTIONS.reduce((best, cur) =>
                  Math.abs(cur.value - activityFactor) < Math.abs(best.value - activityFactor)
                    ? cur
                    : best
                ).value
              )}
              onChange={(v) => setActivityFactor(parseFloat(v))}
            />
          </div>

          <div>
            <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
              当前阶段目标
            </label>
            <LiquidSegmentedControl
              size="sm"
              options={[
                { id: 'cut', label: '科学减脂' },
                { id: 'maintain', label: '体重维持' },
                { id: 'bulk', label: '干净增肌' },
              ]}
              value={goalMode}
              onChange={setGoalMode}
            />
          </div>

          {goalMode !== 'maintain' && (
            <div>
              <div className="flex justify-between text-[12px] mb-1">
                <span className="text-[#1C1C1E]/80 dark:text-white/85">每周目标速率（体重百分比）</span>
                <span className="font-semibold text-[#FA114F] tabular-nums">
                  {weeklyRatePct.toFixed(2)}% / 周
                </span>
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
              <div className="flex justify-between text-[10px] text-[#1C1C1E]/70 dark:text-white/75">
                <span>0.3% 极温和保肌</span>
                <span>0.6% 推荐平衡</span>
                <span>1.0% 积极</span>
              </div>
            </div>
          )}

          <div>
            <div className="flex justify-between text-[12px] mb-1">
              <span className="text-[#1C1C1E]/80 dark:text-white/85">蛋白质目标系数</span>
              <span className="font-semibold text-[#FA114F] tabular-nums">
                {proteinPerKg.toFixed(1)} g / kg 体重
              </span>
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

          <label className="flex items-start justify-between gap-3 pt-1 cursor-pointer">
            <div>
              <div className="text-[12px] font-medium text-[#1C1C1E] dark:text-white">
                启用 14 日自适应 TDEE 校准
              </div>
              <div className="text-[11px] text-[#1C1C1E]/70 dark:text-white/75">
                结合近两周手动体重趋势与饮食摄入反推实测代谢（未同步手表时生效）
              </div>
            </div>
            <input
              type="checkbox"
              checked={adaptiveEnabled}
              onChange={(e) => setAdaptiveEnabled(e.target.checked)}
              className="mt-1 w-4 h-4 accent-[#FA114F]"
            />
          </label>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                常用水杯 1 (ml)
              </label>
              <input
                type="number"
                value={cup1}
                onChange={(e) => setCup1(e.target.value)}
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-1.5 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[#1C1C1E]/80 dark:text-white/85 mb-1">
                常用水杯 2 (ml)
              </label>
              <input
                type="number"
                value={cup2}
                onChange={(e) => setCup2(e.target.value)}
                className="w-full rounded-xl bg-[#F2F2F7] dark:bg-black/40 px-3 py-1.5 text-[13px] tabular-nums outline-none text-[#1C1C1E] dark:text-white"
              />
            </div>
          </div>

          <button
            type="button"
            onClick={handleSaveSettings}
            className={`tap-feedback w-full py-3 rounded-xl text-white text-[14px] font-semibold flex items-center justify-center gap-1.5 transition ${
              savedJustNow ? 'bg-[#34C759] animate-pop' : 'bg-[#FA114F]'
            }`}
          >
            {savedJustNow ? (
              <>
                <Check className="w-4 h-4 stroke-[3]" /> 已保存
              </>
            ) : (
              '保存身体与目标参数'
            )}
          </button>
        </div>

        {/* Local Backup Center with Two-Step Safe Restore Preview */}
        <div className="apple-card p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-[#1C1C1E] dark:text-white flex items-center gap-1.5">
              <Database className="w-4 h-4 text-[#FA114F]" /> 本地数据保险箱
            </span>
            {settings.lastBackupAt && (
              <span className="text-[11px] text-[#1C1C1E]/75 dark:text-white/80 tabular-nums">
                上次备份：{settings.lastBackupAt.slice(0, 10)}
              </span>
            )}
          </div>

          {pendingImport && (
            <div className="rounded-2xl bg-[#FF6B35]/12 border border-[#FF6B35]/40 p-3 space-y-2">
              <div className="text-[12px] font-bold text-[#FF6B35]">
                确认恢复以下备份？（将覆盖本机现有数据）
              </div>
              <div className="text-[11px] text-[#1C1C1E] dark:text-white space-y-0.5 tabular-nums">
                <div>导出时间：{pendingImport.summary.exportedAt.slice(0, 19).replace('T', ' ')}</div>
                <div>
                  包含：{pendingImport.summary.dietLogCount} 条饮食 · {pendingImport.summary.foodCount} 种食材 ·{' '}
                  {pendingImport.summary.batchCount} 个批次 · {pendingImport.summary.metricCount} 天体重/指标
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setPendingImport(null)}
                  className="tap-feedback py-2 rounded-xl bg-black/[0.08] dark:bg-white/[0.12] text-[12px] font-semibold text-[#1C1C1E] dark:text-white"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={handleConfirmImport}
                  className="tap-feedback py-2 rounded-xl bg-[#34C759] text-white text-[12px] font-semibold"
                >
                  确认覆盖恢复
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleExportJson}
              className="tap-feedback py-2.5 px-3 rounded-xl bg-[#FA114F]/15 text-[#FA114F] text-[13px] font-semibold flex items-center justify-center gap-1.5"
            >
              <Download className="w-4 h-4" /> 导出 JSON 备份
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="tap-feedback py-2.5 px-3 rounded-xl bg-[#34C759]/15 text-[#34C759] text-[13px] font-semibold flex items-center justify-center gap-1.5"
            >
              <Upload className="w-4 h-4" /> 导入 JSON 恢复
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleSelectImportFile}
              className="hidden"
            />
          </div>
          <button
            type="button"
            onClick={handleExportCsv}
            className="tap-feedback w-full py-2.5 rounded-xl bg-[#F2F2F7] dark:bg-white/[0.08] text-[12px] font-medium text-[#1C1C1E] dark:text-white flex items-center justify-center gap-1.5"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-[#1C1C1E]/75 dark:text-white/80" /> 导出饮食记录 CSV 表格（Excel / Numbers）
          </button>
        </div>

        {/* Demo Data & Reset */}
        <div className="apple-card p-3.5 space-y-2">
          <div className="text-[12px] font-semibold text-[#1C1C1E]/80 dark:text-white/85">
            体验与重置工具
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={handleLoadDemo}
              className="tap-feedback py-2.5 px-3 rounded-xl bg-[#FF6B35]/15 text-[#FF6B35] text-[12px] font-semibold"
            >
              加载示范体验数据
            </button>
            <button
              type="button"
              onClick={handleClearAll}
              className="tap-feedback py-2.5 px-3 rounded-xl bg-[#FF3B30]/12 text-[#FF3B30] text-[12px] font-semibold flex items-center justify-center gap-1"
            >
              <Trash2 className="w-3.5 h-3.5" /> 清空全部数据
            </button>
          </div>
        </div>
      </div>
    </BottomSheet>
  );
};
