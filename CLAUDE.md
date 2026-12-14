# CLAUDE.md — FamBean 工作约定

> 给 Claude 系工具的项目速查。**权威技术上下文在 [`AGENTS.md`](AGENTS.md)**；本文只记「怎么干活」与「不要做什么」。
> 长期文档只写特性、约束、真实待办；交付过程 / 批次 / 日期 / commit / 实测数字不写入，历史看 `git log` 与 [`CHANGELOG.md`](CHANGELOG.md)。

## 先读这四件事

1. **唯一前端是 Vue 3 + Vite 纯 SPA**（`frontend/src/` → `frontend/dist`，由 `LEDGER_WEB_ROOT` 托管）。
   Flutter Web 源码与构建链已清退（git 历史可查），`/legacy/` 回滚通道已废弃——无静态托管、无产物目录、无校验脚本。
2. **别把方案当现状，也别把旧文档当现状**：页面、端点、同步内核、恢复 / 导入、PWA、CI 前端门禁、Dockerfile Node 构建均已实现。
   判断「有没有」**以代码为准**（`router.go` / `routes.ts` / `migrations` 数组）。
3. **账芯不可动**：复式借贷平衡、append-only 不可变交易（两个例外：owner 永久删除、标签注解原地更新）、导出必须过 `bean-check`、定点十进制金额。
4. **状态性事实写「以 X 为准」**：端点数 / 方法数以 `router.go` 为准；测试下限以 CI workflow 为准；版本以 tag / CHANGELOG / package.json 为准；
   迁移号以 `migrate.go` 为准。引用「当前 / 尚未 / 下限 / 版本」前先跑源头命令，跑不了标注「未验证」。

## 命令速查

统一入口 `bash scripts/local.sh <cmd>`；Linux/CI 等价目标在 `Makefile`。

| 目的 | 命令 |
|---|---|
| 后端全量测试（严格 bean-check） | `bash scripts/local.sh test` |
| CI 同款全量校验 | `bash scripts/local.sh check` |
| 端到端冒烟 | `bash scripts/local.sh smoke` |
| 起后端（托管 `frontend/dist`） | `bash scripts/local.sh dev` |
| Vue 构建 / 开发服务器 | `bash scripts/local.sh web-build` / `web-dev` |
| Vue 单测 / 类型 / 兼容扫描 | `bash scripts/local.sh web-test` / `web-typecheck` / `web-compat` |
| bundle / 主题 / i18n 字典 | `npm run check:bundle` / `check:theme` / `gen:i18n`（在 `frontend/` 下） |

- `web-dev` 的 `/api` 已由 `vite.config.ts` 代理到 `127.0.0.1:8080`，**前端代码一律用相对 `/api`**。
- **`web-build` 会清空 `frontend/dist`**（`emptyOutDir`）。`/legacy/` 回滚通道已废弃，不需要再备份旧产物。
- Node 需 22.x（`engines >=22.22 <23`，`engine-strict=true`，`.nvmrc` 钉版），仅构建阶段需要。
- Python 只用于 `bean-check`，**一律用项目内 `.venv` 的 Python 以模块方式调用**（`-m beancount.scripts.check <file>`）。
  不在项目外创建 venv / 装包 / 跑脚本。
- **测试 / 构建超过 5 分钟未结束视为卡死**：立即终止进程及子进程，不要把命令反复重跑；把命令交给用户在本机执行。

## 关键文件索引

| 关心什么 | 看哪里 |
|---|---|
| 后端路由与端点（数量 / 方法以源码为准） | `internal/server/router.go`、`AGENTS.md` §7、`frontend/src/api/routes.ts` |
| CORS / CSRF / Cookie / 请求日志 | `internal/server/middleware.go`、`internal/config/config.go` |
| 认证与会话 | `internal/handler/auth.go`、`internal/service/auth.go` |
| 交易与幂等 | `internal/service/transaction.go`、`internal/repository/transaction.go`、`internal/db/migrate013.go` |
| 标签原地更新 / 审计 | `internal/handler` 的 tags 端点、`internal/db/migrate018.go`、`core/tagEvents/`、`api/routes.ts` 的 `transactionTags` |
| 永久删除审计 | `internal/repository/purge.go`、`internal/db/migrate017.go` |
| 迁移清单 | `internal/db/migrate.go` 的 `migrations` 数组（下一个编号以源码为准） |
| 库世代 | `internal/db/db_instance.go`、`internal/service/instance.go`、`GET /api/db/instance` |
| 恢复 / 导入 | `internal/restore/`、`internal/beancount/`、`internal/service/{restore,imports}.go`、`internal/handler/{restore,import}.go` |
| 同步裁决 | `internal/service/sync.go`（稳定码 `account_not_found` / `account_closed`） |
| 静态托管 / SPA 回退 | `internal/server/static.go` |
| 导出器 | `internal/export/{beancount,files}.go` |
| Vue 定点金额 | `frontend/src/core/Money.ts` + `Money.test.ts` |
| Vue 端点契约 | `frontend/src/api/{types,routes,errors,client}.ts` |
| 离线同步内核 | `frontend/src/core/sync/{models,localStore,idbStore,engine,errorMessages}.ts` + `fixtures/` |
| 离线读兜底 / 离线标签合并 | `frontend/src/core/offlineFallback/`、`frontend/src/core/tagEvents/` |
| 问一问 NLQ / 小票分享 | `frontend/src/core/nlq/`、`frontend/src/core/receipt{Canvas,Image}.ts`、`shareReceiptData.ts` |
| 主题三态 / 多语言 | `frontend/src/composables/useTheme.ts`、`frontend/src/i18n/`、`frontend/src/core/pwa.ts` |
| 构建与兼容基线 | `frontend/vite.config.ts`、`frontend/package.json`、`frontend/.nvmrc` |
| CI 前端门禁 | `.github/workflows/docker-image.yml` 的 `web-verify` job、`scripts/check-test-floor.mjs` |
| 旧版回滚 | **已废弃**（无产物、无脚本；只能从 git 历史重建） |

## 硬约束（违反即返工）

- **金额**：禁浮点参与运算 / 存储。只走 `core/Money.ts`（`decimal.js`，只收 string、`ROUND_HALF_UP`）；后端写定点十进制字符串。
- **Beancount**：改导出器后必须重跑 `bean-check`；`BEAN_CHECK_STRICT=1` 找不到校验器就必须失败，不许改回静默跳过。
- **迁移**：schema 改动一律追加 `migrate.go` 迁移并记 `schema_migrations`，不手改线上库。
  幂等索引用 `ON CONFLICT(ledger_id, client_request_id) WHERE client_request_id IS NOT NULL`。
- **认证**：token 不落 `localStorage` / URL；Cookie 路径非 GET 必须带 `X-CSRF`；`SameSite=None` 禁用；
  服务端 Bearer 双读兜底保留（`LEDGER_AUTH_EXPOSE_TOKEN` 默认 `false`，仅供脚本化 Bearer 客户端显式设 `true`）。
- **多账本**：业务请求必须带 `X-Ledger-Id`；新 API 客户端缺失即抛错，**绝不静默回退默认账本 id=1**。
  `/api/db/*`、`/api/backup/*` 豁免；`/api/import/*` 不豁免。
- **posting 字段**：在线 `POST /api/transactions` 用 `account_id`（整数）；离线 `sync/push` 用 `account_uuid`（字符串）。混用必错。
- **不可变**：改经济事实 = 新增冲正交易，删除 = 软删；仅有的两个例外是 owner 永久删除与标签注解原地更新，
  二者各自可单独回滚，经济事实四字段始终冲正。
- **兼容性（iOS 14.8 / Safari 14.1.2）**：`build.target: 'es2015'` + plugin-legacy；禁 WASM / WebGL / CanvasKit / OffscreenCanvas；
  禁 `structuredClone` / `crypto.randomUUID` / `.at()` / `findLast` / `Object.hasOwn` / `showModal` / `BroadcastChannel` / `navigator.locks`；
  CSS 不用 `aspect-ratio` / `:has()` / `dvh` / `inset`。升级依赖必须过 `web-compat` + 真机冒烟。
- **依赖钉版**：`.nvmrc` / `engines` / Dockerfile ARG 三处同步。禁装 Vuetify / Framework7 / moment / monaco / leaflet / swiper。
  图表用 ECharts 5.6.0（SVG renderer，`echarts/core` 按需，唯一入口 `core/charts/echarts.ts`）。
- **bundle / i18n**：全站 JS gzip 上限以 `check-bundle-size.mjs` 为准；英文字典不进 JS，构建期生成 `public/i18n/en.json`；
  数据性文本（交易默认描述、确认词、CSV 表头、Beancount token）不 i18n。
- **备份**：只能用 `VACUUM INTO` + `integrity_check` + 行数比对，**禁止复制 db 文件**（WAL 会静默丢数据）。
  备份 / 下载 / 恢复校验 `users.is_admin`，不是账本 owner。
- **注释**：代码注释用中文。

## 不要做（未经明确指示）

- 不要试图恢复 Flutter 构建链 / 重建 `pubspec.*` / 再引入 `web-legacy` 目标——已清退；`/legacy/` 回滚通道也已废弃。
- 不要把 Vue 产物输出到 `frontend/web/`，正确落点是 `frontend/dist/`。
- 不要提前引入 SSR / Nuxt / Node 运行时；不要为「顺手」加预算、AI 识别、深色模式、附件、2FA（方案已明确不做）。
  注：外观三态、问一问、小票分享已实现，属既有能力，不是新增范围。
- 不要把 `LEDGER_AUTH_EXPOSE_TOKEN` 默认值改回 `true`（除非明确要给脚本化 Bearer 客户端用）。
- 不要跳过旧功能：CSV 导出、分类拖拽排序、导出不平告警、注册开关、默认账户管理一律 **Must**。
- 不要绕过两个 append-only 例外放量顺序：后端 + 迁移先上、前端不暴露入口 → curl 验证错误码与幂等 → 再上前端。

## 改完怎么验

按项目规则：**先本地测试通过，才允许提交；测试前不要 commit。**

1. 后端改动 → `bash scripts/local.sh check`。
2. 前端改动 → `web-test` + `web-typecheck` + `web-build` + `web-compat` 四项（必要时加 `check:bundle` / `check:theme`）；
   CI 的 `web-verify` job 会再跑一遍并校验用例数 / 文件数下限（`scripts/check-test-floor.mjs`，防静默少收集）。
3. 改了导出器或账芯 → 追加严格模式 `bean-check` 与导出 round-trip。
4. 涉及认证 / 幂等 / 同步 / 标签合并 → 跑相关 `internal/server/*_test.go`、`internal/db/migrate013_test.go` 与
   `frontend/src/core/sync/engine.test.ts`、`core/tagEvents/*.test.ts`，核对 Cookie / Bearer 双通道未被破坏。
5. 涉及前端构建 / 兼容基线 → iOS 14.8 Safari 真机全主流程冒烟。
6. 版本号三处一致：`git tag` / `CHANGELOG.md` / `frontend/package.json`（`bash scripts/verify-version.sh`）。

> 文档收口后工作区应干净；**改动前仍先看 `git status`**，不要把 docs 与代码改动混在同一次提交。
