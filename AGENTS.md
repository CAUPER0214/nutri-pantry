# 食记 (NutriPantry PWA) — 项目上下文与开发规范

本文件供 Antigravity 在本项目的新对话中自动加载，沉淀已确认的架构边界、视觉偏好、部署信息与待办事项。

---

## 1. 产品定位与绝对红线

- **产品形态**：个人单用户 iPhone 饮食热量缺口追踪 + 食材库存（食材库）+ 采购清单 + 趋势分析 App。
- **架构路线**：纯静态客户端离线 PWA（`Vite + React 18 + TypeScript + Tailwind CSS + Dexie.js IndexedDB + vite-plugin-pwa`），零后端、零成本（¥0）。
- **隐私红线（不可违反）**：
  - **100% 数据留在用户本机 IndexedDB**，绝不引入云端数据库、账号登录、统计埋点或任何将个人饮食/健康/花费数据上传公网的逻辑。
  - GitHub 公开仓库仅存放空白前端程序代码；数据迁移与备份仅通过应用内「版本号 JSON 全量导出/导入」完成。

---

## 2. 线上部署与真机环境

- **GitHub 仓库**：`https://github.com/CAUPER0214/nutri-pantry`（Public）
- **线上 HTTPS 地址**：`https://cauper0214.github.io/nutri-pantry/`
- **自动化部署**：`.github/workflows/deploy.yml`（推送到 `main` 自动 `npm ci → npm test → npm run build → deploy-pages`）。
- **PWA 配置要点**（`vite.config.ts`）：
  - 必须保持 `base: './'`、`start_url: './'`（适配 GitHub Pages 子路径）。
  - `registerType: 'autoUpdate'`（代码更新后 iPhone 主屏幕 PWA 静默自动刷新）。
- **iPhone 使用方式**：已通过 Safari「添加到主屏幕」作为独立 Web App 运行。
  - 注意：iOS 上 Safari 与主屏幕 App 的 IndexedDB **相互隔离**，切勿引导用户在快捷指令里用「打开 URL」跳进 Safari。
- **Apple Watch 同步（仅能量）**：通过 iPhone 快捷指令读取健康数据，拼成纯文本 `静息 X\n活动 Y` 复制到剪贴板，由 `src/engine/adaptiveGoal.ts` 的 `parseWatchClipboardText` 解析；**体重已彻底解耦，仅通过首页体重卡片独立手动录入、编辑与删除，手表同步绝不读取或覆盖体重**。

---

## 3. 本机 Windows 开发环境注意

- **PowerShell 限制**：执行策略禁止直接运行 `npm.ps1` / `npx.ps1`，运行命令时**必须使用 `npm.cmd` 和 `npx.cmd`**（例如 `npm.cmd test`、`npm.cmd run build`、`npx.cmd vite --host --port 5173`）。
- **Git 与推送**：本机已安装 Git（`C:\Program Files\Git\cmd\git.exe`），当前目录已关联远程仓库 `origin`（`https://github.com/CAUPER0214/nutri-pantry.git`），可直接通过 `git` 提交、打标签并推送至 `main` 触发 GitHub Actions 自动部署（若新终端 PATH 未刷新，使用完整路径 `"C:\Program Files\Git\cmd\git.exe"`）。
- **验证要求**：每次改完代码需运行 `npm.cmd test` 与 `npm.cmd run build` 验证通过。

---

## 4. 已敲定的 UI / 视觉规范

用户主要在 **iPhone 暗色模式（Dark Mode）** 下使用与验收，修改界面时必须遵守：

1. **色彩体系（Apple Health + Fitness 暖色系）**：
   - 背景：浅色 `#F7F5F2` / 深色 `#000000`；卡片深色 `#1C1C1E`。
   - 语义强调色：`#FA114F`（玫红主色）、`#FF6B35`（活力橙）、`#FFB300`（琥珀黄）、`#34C759`（苹果绿）；克制使用冷蓝。
2. **文字颜色铁律**：
   - **暗色模式下所有普通文字与标签统一使用纯白（`text-[#1C1C1E] dark:text-white`）**，不要把关键说明/标签压得过灰看不清；
   - **已有语义数字的颜色保持不变**（热量/蛋白/碳水/脂肪/花费/达标色等）。
3. **图标克制原则**：
   - 标题、按钮、标签前**不要加装饰性小图标/星星/emoji**（如「查看全部营养素」用纯白文字，不要前缀图标）；
   - **唯一保留的图标例外**：`TrendsPage.tsx` 中「品类花费结构」的食材分类图标（`🥩 / 🥛 / 🥬 / 🍚 / 🍜`）按用户明确要求保留。
4. **核心看板与交互细节**：
   - **iOS 液体玻璃（Liquid Glass）视觉适配**：底部导航栏采用悬浮圆角液体玻璃胶囊（`.liquid-glass-bar` + 选中玻璃药丸 `.liquid-glass-active-pill`），顶部悬浮按钮、分段控件、抽屉弹窗与顶部撤回 Toast 采用液体玻璃材质（`.liquid-glass-pill` / `.liquid-glass-sheet`）；内容卡片保持深色高可读底色加微高光顶边。不做系统/应用内灵动岛效果。
   - **全应用可编辑、可删除、可撤回**：饮食记录（全部类型）、体重、手表能量、饮水明细、食材档案（含低库存阈值可随时修改与设 0 关闭提醒）、采购批次、库存盘点校准、冰箱备餐、食谱、采购清单均完整支持编辑、删除与顶部 Toast 一键撤回。
   - `MorphingRingsCard.tsx`：4 项核心指标（今日摄入热量、蛋白质、碳水化合物、脂肪），点击在「4 环 ⇄ 4 横条」间切换，采用**逆时针底部锚定展开/收回** SVG 变形动画，进度条与文字之间保留清晰间距，不粘连。
   - 营养补给建议卡片保持层次感与直接交互（排除调味品、优先推荐食材库有库存项并支持一键 `+ 记 Xg` + 撤回，缺货时回退内置中国食物库 `+ 采购`）。
   - 顶部胶囊按钮统一 `inline-flex items-center justify-center leading-none`，配合 `tap-feedback` 按压回弹与 `ToastContext` 顶部安全区胶囊反馈。

---

## 5. 核心代码地图

- `src/db/`：`schema.ts`（数据模型）、`database.ts`（Dexie v1 + JSON/CSV 备份恢复）、`actions.ts`（FIFO 扣减/回滚、批次改价联动重算、备餐拆分、食谱/拼盘记账）。
- `src/engine/`：`nutrition.ts`、`fifo.ts`、`nutritionParser.ts`（离线 GB 28050 营养表文本解析，适配 iPhone 实况文本）、`adaptiveGoal.ts`（Mifflin-St Jeor BMR + BMR 安全底线 + 7日趋势体重 + 14日自适应 TDEE + 10 项微量营养素评估 + 手表剪贴板解析）、`search.ts`、`engine.test.ts`（单元测试）。
- `src/config/`：`nutrients.ts`（10 项微量营养素：日结型 / 周储蓄型 Omega-3 / 7日日均 钙铁镁）、`categories.ts`、`chinaFoodDb.ts`（内置离线中国食物库）。
- `src/pages/`：`SummaryPage.tsx`、`PantryPage.tsx`（含「我的食谱」子视图）、`ShoppingPage.tsx`、`TrendsPage.tsx`。
- `src/components/`：`MorphingRingsCard.tsx`、`BottomSheet.tsx`、`ToastContext.tsx`、`FoodFormModal.tsx`、`FoodDetailModal.tsx`、`QuickLogModal.tsx`、`SettingsModal.tsx`。
- `docs/`：`ARCHITECTURE.md`、`CHANGELOG.md`。

---

## 6. 版本建档与后续可选方向

- ✅ **v0.0.1（2026-11-28）**：初版建档，归档见 `docs/releases/v0.0.1/RELEASE_NOTES.md`。
- ✅ **v0.0.2（2026-11-30）**：详细更新日志见 `docs/releases/v0.0.2/CHANGELOG.md`：
  - 免食材库直记（单品与自由拼盘直选内置 44 种国标库 + 临时手填，不污染食材库、不扣库存）；
  - 餐食删项同步退减营养（组合菜/备餐逐项删配料 + 实时营养退减预览 + 清空自动删记录 + 首页多选批量删除 + 全链路一键撤回）；
  - 体重（独立手动录入+历史管理）与手表能量同步彻底解耦；
  - 低库存警戒线在新建/编辑/详情页均可随时修改，设为 `0` 即关闭提醒；
  - 全应用 10 类手动输入全部补齐编辑/删除/撤回闭环；
  - 适配 iOS 26 液体玻璃（Liquid Glass）视觉与按住滑动放大镜胶囊交互、核心看板同步零碰撞同心弧变形、真实 PNG 图标、跨午夜切日、iOS 原生分享导出与备份导入预览确认；
  - 升级高频减阻（按时间默认餐次、最近常吃 Top 6、连续记账、同昨日此餐、临期 3 天生鲜提醒）与趋势页 12 个月聚合、增肌/维持适配及按日期预聚合性能优化。
- **可选后续项**：如需进一步提高回归保障，可在开发环境引入 `fake-indexeddb` 对 `src/db/actions.ts` 增加自动化 IndexedDB 事务测试。
