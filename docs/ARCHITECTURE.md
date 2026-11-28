# 食记 (NutriPantry PWA) 架构文档

## 核心工程原则（防返工、易迭代）
1. **100% 本地优先**：所有个人数据持久化在 iPhone 本地 IndexedDB（Dexie.js），不发送任何公网请求。
2. **数据与界面彻底解耦**：
   - `src/config/`：配置驱动（营养素定义、品类词表、默认量具、离线国标食物参考库）。新增营养素或量具只需改配置，无需改动计算逻辑。
   - `src/db/`：9 张统一 IndexedDB 表定义 + Schema 版本迁移 + 带版本号 JSON 全量备份导出/恢复。
   - `src/engine/`：纯 TypeScript 核心计算引擎（FIFO 批次扣减与可逆重算、科学自适应缺口、双周期营养提醒与查库推荐、国标中文营养表解析、离线拼音搜索）。全部配有 Vitest 单元测试。
   - `src/components/` & `src/pages/`：Apple 健康 + 健身双风格 UI 组件与 4 大主页面。

## 后续迭代指南
- 新增营养素：编辑 `src/config/nutrients.ts`，`food_items.nutrition.micros` 已预留键值字典，无需迁移数据库。
- 新增数据库字段：可在 `meta` 扩展口袋存储，或在 `src/db/database.ts` 递增 `this.version(N)` 编写无损 `upgrade()` 迁移。
- 部署到 iPhone：推送到 GitHub `main` 分支，GitHub Actions 自动测试并部署至 GitHub Pages，iPhone Safari 添加到主屏幕后即可完全离线运行。
