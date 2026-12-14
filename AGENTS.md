# AGENTS.md — FamBean 开发上下文（类 Beancount 家庭云记账）

> 会话开始前先读。本文只记**架构现状、不变约束、真实待办**。
> 交付过程、批次号、日期、commit、实测数字一律不写进本文——历史看 `git log` 与 [`CHANGELOG.md`](CHANGELOG.md)。
> 状态性事实写「以 X 为准」，不硬编码会过期的数字。

**文档分工**：架构 / 约定 / Schema / 端点 = 本文（`AGENTS.md`）；用户与部署 = [`README.md`](README.md)；
Claude 系工具工作约定 = [`CLAUDE.md`](CLAUDE.md)。

---

## 1. 项目概述

跑在 NAS 个人云上的**复式记账应用**，对标 Beancount 数据模型。

- 后端：Go 标准库 + `modernc.org/sqlite`（纯 Go 免 CGO，可交叉编译到 arm64）。
- 数据库：SQLite（开发期）；DB 访问层已抽象，后期平滑切 Postgres。
- 家庭成员共享同一账本；支持离线多端记账 + 增量同步。
- 前端：**Vue 3 + Vite 纯 SPA**（唯一前端；Flutter Web 已从 git 历史清退，无 `/legacy/` 回滚通道）。
- 版本号以 `git tag` / `CHANGELOG.md` / `frontend/package.json` 三处一致为准（`scripts/verify-version.sh` 校验）。

**核心不变约束**：导出的 `.beancount` 必须能被 `bean-check` 直接校验通过（退出码 0、无报错）。
改账芯（复式借贷平衡、append-only 不可变交易、定点金额、离线同步协议）前先确认影响面。

---

## 2. 技术栈与环境基线

| 工具 | 版本 / 路径 | 说明 |
|---|---|---|
| Go | `go.mod` 1.25（CI `1.25` / 镜像 `golang:1.25-alpine`） | 纯 Go 免 CGO，可交叉编译 NAS arm64 |
| Node.js | 22.x（`engines: ">=22.22 <23"` + `engine-strict=true`；`.nvmrc` 钉版） | **仅构建阶段**需要，运行时镜像无 Node。`.nvmrc` / `engines` / Dockerfile ARG 三处升级须同步 |
| Python | 项目内 `.venv` | 仅用于 `bean-check`（`beancount` 包），不污染系统 |
| Go 依赖代理 | 国内可用 `https://goproxy.cn,direct` | 仅影响构建机，不写入仓库 |
| 前端依赖 | 见 `frontend/package.json` | 钉版按方案 §14.7；禁装 Vuetify / Framework7 / moment / monaco / leaflet / swiper |

Vue 关键钉版：`vue ^3.5`、`vue-router ^4.5`、`pinia ^2.3`、`decimal.js ^10.4`、`vite ^5.4`、
`@vitejs/plugin-vue ^5.1`、`@vitejs/plugin-legacy ^5.4`、`typescript ~5.6`、`vitest ^2.1`、`vue-tsc ^2.1`、`es-check ^7`。
**不要照抄 ezbookkeeping 的 Vite 8 / TS 6 / vue-router 5 / Pinia 4 / `safari16.4` target**——会在 iOS 14.8 白屏。

**ECharts**：已解禁，仅限 `5.6.0` 精确版 + `echarts/core` 按需 + SVG renderer，唯一入口 `frontend/src/core/charts/echarts.ts`；
禁 `import 'echarts'` 全量、禁 echarts-gl、禁 CanvasRenderer。

项目内 `.venv` 供 `bean-check`，按需创建：

```bash
python3 -m venv .venv
# 激活 .venv 后：
python -m pip install beancount
```

---

## 3. 目录结构

```
.
├── schema.sql            # 初始核心表 DDL（含 Beancount 映射注释）
├── cmd/server/main.go    # 后端入口（含 CLI 密码重置）
├── internal/
│   ├── config/ domain/   # 集中配置（启动校验）/ 领域模型 + 哨兵错误
│   ├── db/               # 开库 + 增量迁移（序列见 migrate.go 的 migrations 数组）
│   ├── repository/       # 全部 SQL 集中于此（account/transaction/reversal/purge/commodity/
│   │                     #   balance/ledger/member/sync/session/user/setting/opening/import/asset）
│   ├── service/          # 业务：校验/事务编排/余额/自然键合并/同步/权限/恢复/导入
│   ├── handler/          # 薄 HTTP 适配层
│   ├── server/           # 组合根：路由 + CORS/CSRF/auth 中间件 + 静态托管
│   ├── auth/ backup/ restore/ beancount/ export/
├── frontend/
│   ├── index.html / package.json / vite.config.ts / tsconfig*.json / .nvmrc / .npmrc
│   ├── public/           # sw.js + manifest.json + icons/ + favicon.png（PWA 资源）
│   ├── src/              # api/ core/ i18n/ router/ stores/ views/ components/ composables/
│   └── dist/             # 构建产物（gitignore）；无 dist/legacy/
├── scripts/              # local.sh / check-bean / verify-version / smoke / rehearsal /
│                         #   check-test-floor.mjs / compat.mjs / generate-en-dict.mjs
└── data/                 # 运行时 SQLite（git 忽略）；backups/ 也在其下
```

### 前端架构（`frontend/src/`）

- **`core/Money.ts`**：`decimal.js` 定点金额唯一入口（只收 string 构造、`ROUND_HALF_UP`、`toString()` = `toFixed()`）。
  其余领域逻辑 `core/{accounts,assetSeries,assets,balance,bill,calendar,csv,filters,opening,ordering,record,reports,search,stats,txnRow,storage,m2}.ts` 均带 `.test.ts`。
- **`core/charts/`**：`echarts.ts`（唯一注册入口）、`option.ts`（折线/环图/柱状 option）、`liveCount.ts`（实例计数，统计页上限 4）、`register.ts`。
- **`core/sync/`**：离线同步内核——`models.ts`（本地实体 / 死信分类，`DEAD_CODES` 与后端稳定码同源）、`localStore.ts`（Memory）、
  `idbStore.ts`（IndexedDB 队列，单事务原子写）、`engine.ts`（pull → push 重映射 → pull、库世代隔离、指数退避、CAS 多标签页租约）、
  `errorMessages.ts`（错误码薄映射）、`fixtures/`（真实契约样本）。
- **`core/offlineFallback/`**：离线读兜底（账户 / 分类 / 交易的来源判定与缓存读取，余额标不可信）。
- **`core/tagEvents/`**：离线标签编辑的并集 + 墓碑合并（`merge.ts` / `reconciler.ts` / `device.ts`），与经济事实队列物理隔离。
- **`core/nlq/`**：问一问自然语言意图（trigger / parser / compile / time / pref / cooldown）。
- **`core/{receiptCanvas,receiptImage,shareReceiptData}.ts`**：小票分享图生成（默认最小披露）。
- **`api/{types,routes,errors,client}.ts`**：手写 TS 类型、路由常量、`ApiError`、类型化 fetch 客户端
  （401 single-flight / 428 / `X-Ledger-Id` 断言 / FormData 上传 / DELETE 带 body；**不生成 OpenAPI**）。
  端点路径常量数由 `api/client.contract.test.ts` 硬断言，与 `router.go` 一一对应。
- **`stores/`**：`session / privacy / recordSheet / sync / ledgerData / period / dataFreshness / nlq`。
  `ledgerData` = 内存快照 + stale-while-revalidate；`dataFreshness` 管跨标签页缓存新鲜度。
- **`views/` + `components/`**：五个主视图 `BillsView /` `SearchView /search` `StatsView /stats` `AssetsView /assets` `AssetStatsView /assets/stats`；
  `components/{bill,search,stats,assets,charts,shell}/`；另有 AppLayout / RecordSheet / TxnRow / TagInlineEditor / IconPicker / MoneyText / SyncBadge 等。
  管理与设置页（成员 / 账本 / 会话 / 数据安全 / 同步 / 导入 / 恢复 / 设置）路由懒加载。页面与组件数以仓库实际为准。
- **`i18n/`**：自研框架（`index.ts` 的 `locale` ref + `t(key, params)`）+ `zh-CN.ts` / `en.ts` 字典 + `GLOSSARY.md` 术语表。
  `MessageKey` 由中文源字典派生，缺 key 回退中文。数据性文本（交易默认描述、占位、确认词、CSV 表头、Beancount token）不 i18n。
  英文字典构建期生成 `public/i18n/en.json`、运行时 fetch 填充，不进 JS 产物。
- **`composables/useTheme.ts`**：外观三态（跟随系统 / 亮 / 暗），`prefers-color-scheme` 监听，三级降级。
- **`router/index.ts`**：hash 路由 + 登录守卫（会话恢复 → 428 强制改密 → 待邀请 → 首页）。
- **`vite.config.ts`**：`base: './'`、`build.target: 'es2015'`、`@vitejs/plugin-legacy`（`targets: Safari >= 14`）、
  `outDir: 'dist'`、`server.proxy['/api'] → 127.0.0.1:8080`、alias `@`、`define.__APP_VERSION__` 读 package.json。
- **PWA**：`public/sw.js` 只缓存应用壳与静态资源（`/api/*` 绝不拦截），activate 清理非 fambean 前缀旧缓存；
  `core/pwa.ts` 更新提示不自动打断录入；应用内手动刷新入口由用户确认后才激活新版本。
- **兼容基线**：语法门禁 es2020 + `compat.mjs` API/CSS 特性扫描；禁 Safari 14.1 缺失 API（`.at()` / `structuredClone` 等）。

---

## 4. 数据库 Schema

金额一律 `NUMERIC`；应用层以**定点十进制字符串**或最小货币单位整数写入，**禁止浮点**。
同一 transaction 下按 commodity 分组的 `postings.amount` 之和必须为 0（有符号数，可负）。

核心表（`schema.sql`，幂等 `IF NOT EXISTS`）：
- `users`(id, username UNIQUE, password_hash, display_name, status, is_admin)
- `ledgers`(id, name, owner_id, default_commodity, deleted_at)
- `ledger_members`(ledger_id, user_id, role[owner|editor|viewer]) — 权限在此层
- `accounts`(id, ledger_id, uuid, name, type[5类], open_date, close_date, commodity_restriction, icon, color, parent_uuid, sub_type, sort_order, deleted_at)
- `commodities`(id, ledger_id, uuid, symbol, name, precision, deleted_at)
- `prices`(id, ledger_id, uuid, commodity, currency, date, rate, source)
- `transactions`(id, ledger_id, uuid UNIQUE, date, flag[*|!], description, version, created_by, deleted_at,
  `client_request_id`, `tags`, `tags_updated_at`, `balance_date`, `balance_key`, `import_batch_id`)
- `postings`(id, transaction_id, account_id, commodity, amount 有符号, position)

### 迁移（`internal/db/migrate.go`，追加式、幂等、记 `schema_migrations`）

序列以 `migrations` 数组为准（当前至 `018_txn_tag_edit_log`，下一个 019）。几处关键迁移：

- **001~012**：同步基线（uuid / `sync_log` / `sessions`）、删除语义、账户视觉与层级、交易 `tags`、关户语义、
  账户排序、`users.is_admin`、`app_settings`、强制改密、会话设备信息、期初余额。
- **013_txn_idempotency**：`transactions.client_request_id` + 部分唯一索引 `UNIQUE(ledger_id, client_request_id) WHERE client_request_id IS NOT NULL`。
- **014_db_instance_id**：`db_instance` 单例表存库世代 UUID；`GetInstanceID` / `RotateInstanceID`；
  恢复成功后轮换，客户端据此清本地并全量重拉。
- **015_ledger_ops**：ledgers / commodities 的 `deleted_at`；`balance_date` / `balance_key` / `import_batch_id` + 索引。
- **016_import_batch_manifest**：`import_batch_entities` 清单表，导入撤销按清单精确删（取代「撤销后零引用」全账本扫描）。
- **017_txn_purge_log**：永久删除审计表，只写不删、不参与同步协议、不随 instance_id 轮换；`pair_uuid` 对称写。
- **018_txn_tag_edit_log**：标签原地更新审计表 + `transactions.tags_updated_at`；只写不删、不进同步协议 / loadEntity；
  `client_op_id` 为离线去重键（部分唯一索引）。

> **修改 schema 必须走迁移脚本**，不要直接改 `schema.sql` 后手动 ALTER 线上库。
> **幂等实现边界**：`INSERT ... ON CONFLICT(ledger_id, client_request_id) WHERE client_request_id IS NOT NULL DO NOTHING`
> （conflict target 必须重复部分索引谓词，否则 SQLite 报 no matching unique index）；业务行与 `sync_log` 必须同事务。
> 当前并发安全隐式依赖 `MaxOpenConns=1`，放开连接数或切 Postgres 前必须补齐。

---

## 5. 认证与权限模型

家庭账本是**共享账本**：未登录 401 不可见 / 账本成员可见共享数据 / 非成员 403。

- 密码 bcrypt 加盐；登录签发 32 字节 token（存 `sessions`，30 天），退出即删；`POST /api/auth/refresh` 换新 token（旧立即失效）。
- 注册：首个用户建默认账本成 owner（并置系统管理员）；后续仅建账号，等待 owner 按用户名加为成员。
- 成员管理仅 owner 可操作（列表 / 添加 / 改角色 / 移除 / 重置密码——重置使该用户全部会话失效）。角色：`owner | editor | viewer`。
- **会话凭据**：默认优先读 `fambean_session` httpOnly Cookie（`Path=/`、`SameSite=Lax`、30 天；内网 HTTP 不设 Secure），
  `Authorization: Bearer` 兜底；空串视为未登录。**Bearer 分支在观察期结束前不得删除。**
- **CSRF 只约束 Cookie 路径**：非 GET/HEAD/OPTIONS 的 Cookie 会话必须带 `X-CSRF`，缺失 403 `csrf_required`；显式 Bearer 豁免。
  `LEDGER_AUTH_COOKIE=false` 时完全退回 Bearer 旧行为。`SameSite=None` 禁用。
- **多账本上下文**：业务端点需带 `X-Ledger-Id`；服务端缺失时回退「该用户所属、未删、最小 id 账本」（不再硬编码 id=1），
  **前端 API 客户端必须强制注入并断言该头，缺失直接抛错，绝不静默回退**（否则记进错误账本）。
  `/api/db/*`、`/api/backup/*` 为账本上下文豁免；`/api/import/*` 不豁免（`target=current` 写当前账本）。
- **备份端点是全库级产物**：不解析 `X-Ledger-Id`、不校验账本成员，只要求登录 + `users.is_admin`。账本 owner ≠ 系统管理员。
- 登录失败限流：账号维度 + IP 维度（后者阈值放宽，避免多设备共用出口 IP 误伤）；超限 429 + `Retry-After` + `code: too_many_attempts`。
- 强制改密态：业务端点返回 **428** `password_change_required`，前端跳改密页而非显示通用错误。

---

## 6. 离线同步协议

**append-only + 不可变 + 水位增量**（天然几乎无冲突）。

- 不可变交易 + uuid 身份键：改账 = 新增冲正交易，绝不覆盖；删除 = 软删 + `op=delete`。
- `sync_log` 全局水位：每次接受 create/delete/update 追加一行，`id` 单调即服务端水位。
- pull：`GET /api/sync/pull?since=<水位>&client_id=<设备>` 取回 `id>since` 的变更（delete 仅 `{uuid}`）。
  **空增量返回 `checkpoint:0`，客户端不得拿 0 回写水位。**
- push：`POST /api/sync/push` 逐条提交，单条失败不阻塞其余；响应 `{checkpoint, accepted, results:[...]}` 按请求顺序。
  先 create（commodity → account → transaction）再 delete（transaction → account）。稳定错误码：
  `account_not_found`（重映射重试）、`account_closed`（死信）等。
- 自然键合并：推送账户时若同账本存在未删同名账户，保留先到者，`server_uuid` 回传真实 uuid，前端据此重映射本地 `loc-` uuid。

| 关键陷阱 | posting 账户字段 | 取值 |
|---|---|---|
| 在线 `POST /api/transactions` | `account_id` | 服务端自增整数 id |
| 离线 `POST /api/sync/push` | `account_uuid` | 字符串 uuid；所有 posting 必须带，不能用账户名 |

**实现硬约束（勿回退）**：

- **库世代**：restore 覆盖 DB 后 `sync_log` 自增回退，客户端 `last_seq` 超前会「永远拉不到且不报错」。
  `db_instance` 存 UUID，restore 成功后轮换；pull/push/health 返回 `instance_id`；客户端按 `{ledger_id:{instance_id,last_seq}}` 比对，
  不匹配则清该账本实体 + 全量 pull，pending 转隔离区不静默删。
- **IndexedDB 原子写**：只允许 `recordEntry` / `applyPushResults` / `applyPullChanges` 三个跨 store 的单事务原子操作；
  `last_seq` 仅在变更成功后单调推进。多条推送结果的处置需单事务合并、results 数量与 index 严格校验，异常整批退避不删除；
  `account_not_found` 按条目判定不全局连坐。
- **多标签页租约**：Safari 14.1 无 `BroadcastChannel` / `navigator.locks`，用 `storage` 事件选举 + IndexedDB 单记录 CAS 租约；401 刷新只由 leader 执行。
- **失败分类 / 死信**：pending 增 `attempts / last_error_code / next_retry_at / state`、补 `ledger_id` 做账本守卫；
  4xx 按码转 dead 并在同步页可见，网络与 5xx 指数退避封顶；`SyncState.lastSyncError` 带 code/message/at/phase 且成功时清空。
- **离线标签编辑**：标签事件存独立 `tag_events` store，与经济事实 pending 物理隔离；重连后走 PUT 端点由服务端裁决，
  409 重试有上限并复用同一 `client_op_id` 幂等去重；pull 覆盖后重放本地事件，离线草稿不被冲掉。

---

## 7. API 端点清单

> **口径**：`internal/server/router.go` 的 `mux.HandleFunc` 为唯一真相源；`frontend/src/api/routes.ts` 的路径常量与之**一一对应**
> （同一路径多方法共用一个常量）。下表按方法组展开，末尾 `/*` 为静态兜底，不计入 `/api/` 路径。
> 端点数量、方法、鉴权以源码为准；新增端点须三处（router.go / routes.ts / 本文）同步，既有行不重排，新增顺延文末。

| 端点 | 方法 | 鉴权 | 说明 |
|---|---|---|---|
| `/api/health` | GET | 公开 | `{"status":"ok","instance_id":"..."}`；读取失败降级为不带该字段，公开端点永不失败 |
| `/api/auth/register` | POST | 公开 | 首个用户建默认账本成 owner + 系统管理员；下发 httpOnly Cookie，响应体默认不含 token |
| `/api/auth/login` | POST | 公开 | 登录，下发 Cookie |
| `/api/auth/logout` | POST | 登录 | 注销当前会话并清 Cookie |
| `/api/auth/me` | GET | 登录 | 当前用户（role 恒空串） |
| `/api/auth/refresh` | POST | 登录 | 换发新 token（旧立即失效）并重设 Cookie |
| `/api/auth/change-password` | POST | 登录 | 改密后全部会话失效并重设 Cookie |
| `/api/auth/sessions` | GET | 登录 | 会话列表 |
| `/api/auth/sessions/revoke-others` | POST | 登录 | 吊销其他设备 |
| `/api/auth/sessions/{sid}` | DELETE | 登录 | 吊销指定会话 |
| `/api/ledgers` | GET/POST | 登录 | 列出所属账本（含 `member_count`/`account_count`/`transaction_count`）/ 建新账本 |
| `/api/ledgers/{id}` | PATCH | 登录 + **owner** | 账本改名 / 默认币种 |
| `/api/ledgers/{id}` | DELETE | 登录 + **owner**（该账本） | 软删账本；成员门禁 → 禁删最后一个 → pre-delete 快照 → 单事务软删；错误 `ledger_has_members` / `last_ledger` / `ledger_deleted`；不写 sync_log、不轮换 instance_id |
| `/api/accounts` | GET/POST | 登录 + 成员 | 账户列表（含余额；`?include_closed` 按取值解析）/ 新建；POST **必须显式带 `parent_uuid`**（空串 = 根账户），不传 400 |
| `/api/accounts/sort-order` | PATCH | 登录 + 成员（非 viewer） | 分类拖拽排序：整组提交 `{orders:[{uuid,sort_order}]}`，单事务逐条 UPDATE + `sync_log op=update`，全成全败；uuid 跨端互引、0-based 连续 |
| `/api/accounts/{uuid}/opening` | GET/POST | 登录 + 成员 | 读取 / 设置期初余额（含冲正，走 `opening_key`） |
| `/api/accounts/{uuid}/balance` | GET | 登录 + 成员（viewer 可读） | `?as_of_date=D` → 日初累计（`date < D`）+ 校准历史 |
| `/api/accounts/{uuid}/balance` | POST | 登录 + 成员（非 viewer） | targets 生成普通 `*` 校准交易（描述「余额校准: 截至D日初」），独立列 `balance_date`/`balance_key`，不写 opening / tags、不输出 balance/pad 指令 |
| `/api/accounts/{uuid}` | PATCH | 登录 + 成员（非 viewer） | 修改展示字段白名单 `{display_name?,icon?,color?}`；指针语义区分「缺失=不改」与「空串=清除」；icon ≤8 rune、color `^#[0-9A-Fa-f]{6}$`；不进导出、不动同步协议 |
| `/api/accounts/{uuid}` | DELETE | 登录 + 成员 | Beancount close（置 `close_date`，保留交易与历史）；幂等 404 |
| `/api/commodities` | GET | 登录 + 成员（viewer 可读） | `{commodities:[{uuid,symbol,name,precision,used,is_default}]}` |
| `/api/commodities` | POST | 登录 + 成员（非 viewer） | `{symbol,name?,precision?}`；命中软删行恢复原行不 INSERT；`409 commodity_exists` |
| `/api/commodities/{uuid}` | DELETE | 登录 + 成员（非 viewer） | 软删 + `sync_log op=delete`；被引用 `409 commodity_in_use`；幂等 404 |
| `/api/identity/check` | GET | 登录 + 成员 | 分录借贷恒等式实时核对（**不是 bean-check，也不是余额校准**）；账单页只显示状态图标，详情在数据安全页 |
| `/api/assets/series` | GET | 登录 + 成员（viewer 可读） | `?year=YYYY&commodity=CNY` → `{commodity,points:[{month,assets,liabilities,net}]}`，恒 12 点；月末末值 = **次月 1 日日初**；liabilities 保留负号；金额定点两位字符串 |
| `/api/transactions` | GET | 登录 + 成员 | 流水：`from`/`to`/`limit`/`cursor` keyset 分页（`limit` 缺省 = 全量，禁止默认截断）；响应透出 `tags`、`can_edit`/`can_restore`（additive） |
| `/api/transactions` | POST | 登录 + 成员 | 记一笔；postings 用 `account_id`，按币种平衡校验；支持 `client_request_id` 幂等 |
| `/api/transactions/trash` | GET | 登录 + 成员 | 回收站列表；additive 增 `purge_summary{deletable,system_kept,paired}` 与 `purge_log[]`（计数服务端算） |
| `/api/transactions/trash/purge` | POST | 登录 + 成员，**仅 owner** | 清空回收站，Body `{confirm:"删除"}`；按**连通分量**保留含系统交易的分量，其余物理删除；审计逐笔写 `txn_purge_log` |
| `/api/transactions/{uuid}/purge` | DELETE | 登录 + 成员，**仅 owner** | 永久删除单笔，Body `{confirm:"删除"}`；仅已软删普通交易；系统交易 `409 txn_purge_not_allowed`；未软删 `409 txn_purge_not_deleted`；冲正连带删；行不存在但 sync_log 有 delete → `200 already_purged` |
| `/api/transactions/{uuid}/restore` | POST | 登录 + 成员 | 恢复软删交易（viewer / 非成员 403） |
| `/api/transactions/{uuid}/tags` | PUT | 登录 + 成员（复用 `computeCanEdit`：owner 全账本 / editor 仅本人 / viewer 禁止） | 标签原地更新窄通道：只改 `tags` 一列，uuid 不变、不冲正；Body `{tags,base_tags,device_id?,client_op_id?}`，`base_tags` 必填作 CAS；`409 txn_tags_conflict` 带 `current_tags`；同事务 UPDATE + 写 `tag_edit_log` + `sync_log op=update` |
| `/api/transactions/{uuid}/tag-edits` | GET | 登录 + 成员（viewer 可读） | 二级编辑记录 `{edits:[...]}`，`id DESC` 限 50；不写 sync_log、不进 loadEntity / 主流水 |
| `/api/transactions/{uuid}` | PATCH | 登录 + 成员（按 `computeCanEdit`） | 修改交易 = **冲正 + 新建**（无版本链）；判定：已冲正 `409 txn_already_reversed`（优先于角色）→ 系统交易 `409 txn_not_editable` → editor 仅改本人 `403 txn_edit_forbidden`；响应 `{original_uuid,reversal_uuid,new_uuid}` |
| `/api/transactions/{uuid}` | DELETE | 登录 + 成员 | 软删；幂等 404 |
| `/api/ledger/members` | GET/POST | 登录 + **owner** | 成员列表 / 按用户名添加已注册用户 |
| `/api/ledger/members/{userID}` | POST/DELETE | 登录 + **owner** | 改角色 / 移除 |
| `/api/ledger/members/{userID}/reset-password` | POST | 登录 + **owner** | 重置密码并使该用户全部会话失效 |
| `/api/export` | GET | 登录 + 成员 | 导出单文件 `.beancount` |
| `/api/export/archive` | GET | 登录 + 成员 | 导出多文件目录 zip（`main.bean` + `accounts/` + `date/`） |
| `/api/sync/pull` | GET | 登录 + 成员 | 增量拉取；响应含 `instance_id` |
| `/api/sync/push` | POST | 登录 + 成员 | 逐条幂等提交；响应含 `instance_id` |
| `/api/db/instance` | GET | 登录 | 读取库世代 `instance_id` |
| `/api/backup/list` | GET | 登录 + **系统管理员** | 备份清单 |
| `/api/backup/download` | GET | 登录 + **系统管理员** | `?name=<文件名>`；文件名白名单 + 四层穿越防护 |
| `/api/backup/run` | POST | 登录 + **系统管理员** | 手动备份（进行中 409） |
| `/api/backup/restore/preview` | POST | 登录 + **系统管理员** | 只读预检：multipart `file`；覆盖量对比 + schema 版本 + 拒绝原因（`future_version` / `not_sqlite`），绝不改数据 |
| `/api/backup/restore` | POST | 登录 + **系统管理员** | 执行还原：multipart `file` + `confirm=RESTORE`；pre-restore 快照、单事务逐表替换、迁移重跑、成功后轮换 `instance_id` |
| `/api/import/beancount/preview` | POST | 登录 + 成员（viewer 可读） | 只读预检：JSON `{"text"}` 或 multipart `file` + `?target=current\|new`；全量错误行号 / 冲突清单 / pad-balance 累计 / 疑似重复，不落库 |
| `/api/import/beancount` | POST | 登录 + 成员（非 viewer） | 单一大事务写入（`target=current` 同名复用 + 幂等去重；`target=new` 同名加序号，pad 展开 / balance 自检）；返回 `import_batch_id` |
| `/api/import/beancount/undo` | POST | 登录 + 成员（非 viewer） | `?batch_id=` 按清单精确撤销本批交易 / 分录 / 孤儿实体；不轮换 instance_id；`404 import_batch_not_found` |
| `/api/settings/registration` | GET/POST | GET 公开 / POST 登录 + **系统管理员** | 读取 / 修改注册开关 |
| `/*`（非 `/api/`） | GET/HEAD | 公开 | 前端静态资源 + SPA 回退（`LEDGER_WEB_ROOT`） |

> **在线记账幂等冲突矩阵**：新建 `201 {uuid,idempotent:false}`；同 key 命中未删 `200 {uuid,idempotent:true}`；
> 命中已软删 `409 idempotency_key_deleted`；同 key 不同 payload `409 idempotency_payload_mismatch`。
> 冲正沿 `opening_key`，**禁止复用** `client_request_id`。
> **错误结构**统一 `{error,code?,...details}`（`handler.writeError`）；未知错误记日志。前端边界：4xx 不重试、5xx 最多 3 次、
> fetch 失败显示离线提示并保留输入；错误码到文案的映射集中在 `api/errors.ts`。
> **CORS**：`LEDGER_CORS_ORIGINS` 未设 = 仅同源（不输出 CORS 头）；逗号白名单 = 回显 Origin + `Allow-Credentials: true` + `Vary: Origin`；
> `*` = 通配但不带凭证。Headers 含 `Content-Type, Authorization, X-Ledger-Id, X-CSRF`，Methods 含 `GET,POST,PUT,PATCH,DELETE,OPTIONS`，OPTIONS 204 不鉴权。
> **审计范围**：鉴权按 `/api/` 前缀划分，非 `/api/` 一律放行交静态托管；仅异常请求（status ≥ 400，排除 `/api/health`）记
> `http.request.failed` WARN，认证事件记稳定原因码；每请求生成 `X-Request-Id` 并写入响应头与 context。不记密码 / token / cookie，不做全量 access log。

---

## 8. 约定与惯例（硬约束）

- **金额**：定点十进制字符串或整数最小单位；**禁止浮点参与运算 / 存储**。后端按 commodity precision 格式化；
  前端只走 `core/Money.ts`（`decimal.js`，只收 string、`ROUND_HALF_UP`），禁 JS 裸 `+/-`。导出必须过 `bean-check`。
- **Beancount 兼容**：改 `internal/export/{beancount,files}.go` 后必须重跑 bean-check；
  `BEAN_CHECK_STRICT=1` 时找不到校验器即失败，不要改回静默跳过（会形成「测试全绿但账芯从未被验证」的假绿灯）。
- **备份必须用 `VACUUM INTO`，禁止复制 db 文件**：WAL 模式下未 checkpoint 的数据在 `-wal` 里，直接复制会静默丢数据。
  快照后必须过 `PRAGMA integrity_check` 与行数比对。
- **全库级操作要系统管理员**：备份 / 下载 / 恢复校验 `users.is_admin`，不能用账本 owner 代替。
- **迁移优先**：schema 改动走 `migrate.go`，幂等、记 `schema_migrations`，编号顺延（以源码为准）。
- **借贷平衡**：后端 `handleCreateTransaction` 按币种平衡校验；前端记一笔实时指示。
- **UUID 引用**：同步实体用 `uuid` 互引，勿用自增 id 跨端传递；在线 `account_id`、离线 `account_uuid`（§6）。
- **不可变**：交易一旦创建不原地改；改账 = 新增冲正交易，删除 = 软删。
  **两个显式、有边界的例外**（各自可单独回滚）：
  ① 永久删除（owner 物理删，破 append-only）；② 标签注解原地更新（严格可写字段 = `{tags,tags_updated_at}`，入口仅 PUT 标签端点一处）。
  经济事实四字段（date/flag/description/postings）**始终**严格冲正。
- **会话安全**：token 不落 `localStorage` / URL；Cookie 路径非 GET 必须带 `X-CSRF`；`SameSite=None` 禁用；Bearer 兜底保留。
- **兼容基线（iOS 14.8 / Safari 14.1.2）**：`build.target: 'es2015'` + plugin-legacy；禁 WASM / WebGL / CanvasKit / OffscreenCanvas；
  禁 `structuredClone` / `crypto.randomUUID` / `.at()` / `findLast` / `Object.hasOwn` / `showModal` / `BroadcastChannel` / `navigator.locks`；
  CSS 不用 `aspect-ratio` / `:has()` / `dvh` / `inset`。`es-check` 只查语法，须另补 API/CSS 扫描（`compat.mjs`）。
  升级任何前端依赖都要过 `web-compat` + 真机冒烟。动态 `import()` 已由 es2020 门禁放行，真机支持但需冒烟确认。
- **记账弹窗键盘补偿**：`RecordSheet.vue` 将 `visualViewport.offsetTop`（正值）写入 `--vvh-offset` 并下移 `.rs-panel`，使面板贴合可视区、保存键不被软键盘遮挡。因 panel 带 `transform`（会成为 `position:fixed` 后代的包含块），panel 内**禁止直接渲染 fixed 浮层**，必须 `<Teleport to="body">`（分享小票 `.shr` 即因此 Teleport）；`RecordSheet.iosKeyboard.test.ts` 固化位移方向与 Teleport 结构。
- **bundle 门禁**：全站 JS gzip 上限以 `check-bundle-size.mjs` 为准；英文字典不进 JS 产物，构建期生成 `public/i18n/en.json`；
  门禁含 dist 新鲜度校验（比对 `build-meta.json` 源码指纹与 en.json sha256，防陈旧 dist 假绿）。
- **文档治理**：长期文档只写特性、不变约束、真实待办；交付过程 / 批次 / 日期 / commit / 实测数字 / 临时开关状态**不写入**。
  引用「当前 / 尚未 / 下限 / 版本 / 迁移号」前先跑源头命令核实，跑不了标注「未验证」。
- **版本一致性**：以 `frontend/package.json` / `CHANGELOG.md` / `git tag` 三处一致为准，发布前 `bash scripts/verify-version.sh`。
- **注释语言**：代码注释用中文；保留 `schema.sql` 中 Beancount 映射注释。

---

## 9. 真实待办与仍有效的约束

本节只列真实待办与仍需遵守的约束；已交付内容看 `CHANGELOG.md`。

### 9.1 仍有效的账务语义（两个例外的边界）

**永久删除（owner-only）**：

- 审计表 `txn_purge_log` 只写不删、不参与同步、不随 instance_id 轮换；`pair_uuid` 对称写，`origin_deleted_at` 记删除前软删时间。
- editor `403 txn_purge_forbidden`；审计全成员可见（`GET /api/transactions/trash` additive 字段，不开新 GET）；
  `TrashItemView` 的 `can_purge` / `is_system` / `pair_uuid` 仅在线，禁进 sync loadEntity。
- 冲正连带删：配对在回收站 / 仍有效 / 悬空三态，闭包 `visited` + 深度上限 8 + 严格限 `ledger_id`。
- 系统交易（opening / balance / import 任一非空）单笔 `409`、清空时按**连通分量**保留整分量（不能只留半条链）。
- **不轮换 instance_id**：软删时已广播 delete，轮换只会把他人离线草稿推进死信。
- **导出字节不变只对无冲正配对的普通交易成立**；配对连带删除会改变导出与账本净额，是有意的账务变更，确认弹层须写明「同时删除冲正配对」。
- 测试接缝 `repository.purgeHookBeforeDeleteTransactions` 仅 `_test.go` 赋值（生产恒 nil），禁止生产代码赋值。

**标签原地更新（注解层）**：

- 可写字段严格 = `{tags,tags_updated_at}`；入口严格 = PUT 标签端点一处；
  经济事实四文件（`reversal.go` / `UpdateTransaction` service+repo / `HandleUpdateTransaction` 及 PATCH 路由）与
  `sync.go` 的 `applyUpdateEntity` transaction 分支**禁改**。
- 只 UPDATE 同一行、uuid 不变、不 INSERT、不写 `reversed_by`、`can_edit` 不被打 false。
- 审计 `tag_edit_log` 只写不删、服务端权威、不进同步协议 / loadEntity（对所有成员可见，靠按需 GET）；
  写入与 `sync_log op=update` 同一事务；出站允许、入站 push 拒绝（离线端不能伪造原地改）。
- 导出读当前 `tags`，写单行 `tags: "..."` 元数据行（中文标签用 `#tag` 会触发 `unexpected HASH`）；导出层零改动；
  旧「冲正: XXX」行不回溯、不重写。
- 规范化三处一致：trim → 丢空 → 精确去重（大小写敏感）→ 排序 → 校验（≤32 个 / ≤64 字符 / 无控制字符 / opening 黑名单）；服务端权威。
- 回滚三级：摘前端入口 → 摘 PUT 路由 → 回滚代码；迁移 018 纯加法，回滚不必删表。

> 两个例外放量顺序：后端 + 迁移先上、前端不暴露入口 → curl 验证错误码与幂等 → 再上前端；出问题先摘前端止血。
> 已物理删除的数据只能靠备份还原（还原会让已删数据复活，数据安全页已写明）。

### 9.2 待办

1. **回收站页未接入隐私遮罩**：`TrashView.vue` 无 `usePrivacyStore`，`sumPostings` 与审计 `amount_note` 明文——开「隐藏金额」仍可见。待另立 issue。
2. **标签离线合并退路**：若删除语义失控，退路是标签外置为 append-only 注解事件流（新表 + 新同步实体）；当前数据模型已够用。
3. **下期（M4+）**：OFX / CSV 自动导入、Beancount 子集外通用语法（cost 注解 / 价格指令）、价格 CRUD、规则引擎、Postgres 横向扩展。
4. **docs/ 治理**：设计稿与交付文档按老板口径不入库（本机留存，git 历史可找回）；入库的只有 `docs/screenshots/`。
5. **旧功能一律 Must，不得降级**：CSV 导出、分类拖拽排序、导出不平告警、注册开关、默认账户管理。

---

## 10. 快速运行与测试

> **测试 / 构建进程超时铁律**：任何测试或构建命令等待超过 5 分钟仍未结束视为卡死——立即终止该进程及子进程，
> 不要把命令反复重跑。终止后把命令原样交给用户在本机执行并反馈。连续两次跑同一测试命令仍未出结果也必须停下移交。
> 理由：卡住的进程长期占资源、掩盖真实失败，反复重跑堆积僵尸进程。

```bash
# 后端（托管 frontend/dist）
(cd frontend && npm run build)
LEDGER_DB=data/ledger.db LEDGER_WEB_ROOT=frontend/dist go run ./cmd/server   # 默认 :8080

# Vue 前端开发（Vite dev server，/api → 127.0.0.1:8080）
cd frontend && npm ci && npm run dev        # 另开终端跑后端

# 注册 / 登录（默认响应体不返回 token，走 Cookie + X-CSRF）
curl -c /tmp/fb.cookie -X POST http://127.0.0.1:8080/api/auth/register -H 'Content-Type: application/json' \
  -d '{"username":"alice","password":"secret123","display_name":"Alice"}'

# 建账户 / 记一笔（postings 用 account_id）/ 导出校验
curl -s -b /tmp/fb.cookie -X POST http://127.0.0.1:8080/api/accounts -H 'X-CSRF: 1' -H 'Content-Type: application/json' \
  -d '{"name":"Assets:Cash:CNY","type":"Assets","open_date":"2026-08-01","commodity":"CNY","parent_uuid":""}'
curl -s -b /tmp/fb.cookie -X POST http://127.0.0.1:8080/api/transactions -H 'X-CSRF: 1' -H 'Content-Type: application/json' \
  -d '{"date":"2026-08-02","description":"早餐","flag":"*","client_request_id":"demo-001","postings":[{"account_id":1,"commodity":"CNY","amount":"-10.00"},{"account_id":2,"commodity":"CNY","amount":"10.00"}]}'
curl -s -b /tmp/fb.cookie http://127.0.0.1:8080/api/export -o data/family.beancount
python -m beancount.scripts.check data/family.beancount   # 激活 .venv 后；退出码 0 通过

# NAS 交叉编译（纯 Go 免 CGO）
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o familyledger ./cmd/server
```

> `bean-check` 一律用项目 `.venv` 的 Python 以模块方式调用（`-m beancount.scripts.check`），不依赖系统可执行文件。

### 10.1 统一命令入口

仓库根用 `bash scripts/local.sh <cmd>`；Linux/CI 用等价 `Makefile`（一一对应）。

```bash
# 后端
bash scripts/local.sh test          # go vet + 全量测试（严格 bean-check）
bash scripts/local.sh check         # test + 版本校验 + bean-check 自检（CI 同款）
bash scripts/local.sh smoke         # 端到端：注册→记账→导出→bean-check→备份→下载→穿越防护
bash scripts/local.sh dev           # 起后端并托管 frontend/dist
bash scripts/local.sh rehearse      # 迁移副本库预演

# Vue 前端（唯一前端）
bash scripts/local.sh web-build     # Vite 构建 → frontend/dist（会清空目标目录）
bash scripts/local.sh web-dev       # Vite dev server（/api → 127.0.0.1:8080）
bash scripts/local.sh web-test      # Vitest
bash scripts/local.sh web-typecheck # vue-tsc --noEmit
bash scripts/local.sh web-compat    # es2020 语法门禁 + API/CSS 特性扫描（构建到 .compat-tmp 不碰 dist）
```

额外脚本：`npm run check:bundle`（bundle gzip + dist 新鲜度门禁）、`npm run check:theme`（主题 golden 文件一致性）、`npm run gen:i18n`（生成英文字典）。
CI 门禁（`verify` → `web-verify` → `build` → `release`）：严格 bean-check + 版本一致 + 前端四项 + 用例数 / 文件数下限
（`scripts/check-test-floor.mjs`，防静默少收集）；下限值以 `.github/workflows/docker-image.yml` 为准，只增不减。

### 10.2 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LEDGER_DB` | `data/ledger.db` | SQLite 路径 |
| `LISTEN` | `:8080` | 监听地址 |
| `LEDGER_SCHEMA` | `schema.sql` | 初始 DDL（仅首次建库用） |
| `LEDGER_WEB_ROOT` | `./web` | 前端产物目录；不存在则不托管前端，服务仍启动 |
| `LEDGER_OWNER_USER` / `LEDGER_OWNER_PASSWORD` | 空 | 预设 owner 账号（空库时生效） |
| `LEDGER_REGISTRATION_ENABLED` | `true` | 注册开关初始值（界面值优先） |
| `LEDGER_BACKUP_ENABLED` | `true` | 自动备份开关 |
| `LEDGER_BACKUP_DIR` | `{DBPath 目录}/backups` | 备份目录（可指向外部挂载盘） |
| `LEDGER_BACKUP_HOUR` | `3` | 每日触发小时（0-23，按进程时区） |
| `LEDGER_BACKUP_KEEP_DAILY` / `LEDGER_BACKUP_KEEP_MONTHLY` | `14` / `12` | 每日 / 月度备份保留份数 |
| `LEDGER_LOGIN_MAX_ATTEMPTS` / `WINDOW_MINUTES` / `LOCKOUT_MINUTES` | `5` / `15` / `10` | 登录失败限流（0 关闭） |
| `LEDGER_AUTH_COOKIE` | `true` | 会话用 httpOnly Cookie；`false` 完全退回 Bearer |
| `LEDGER_COOKIE_SECURE` | `false` | `Set-Cookie` 的 Secure；HTTPS 部署置 true |
| `LEDGER_CORS_ORIGINS` | 空 | 跨域来源白名单；空=仅同源，`*`=通配不带凭证 |
| `LEDGER_AUTH_EXPOSE_TOKEN` | `false` | 响应体是否返回 token；仅供脚本化 Bearer 客户端开启 |
| `BEAN_CHECK_STRICT` | 空 | `1` 时找不到 bean-check 直接失败（CI 必设） |

> `config.Validate()` 启动时校验备份小时、保留份数、登录限流与 CORS 来源格式，非法即快速失败。

### 10.3 容器化

```bash
docker build -t money-mint:dev .                              # 三阶段：Node 构建 Vue → Go → alpine
docker run -d -p 8080:8080 -v $(pwd)/data:/app/data money-mint:dev
docker compose up -d                                          # 家用部署（见 docker-compose.yml）
```

> Dockerfile Stage 1 `node:22-alpine`（版本与 `.nvmrc` / `engines` 一致），产物从 `frontend/dist` 拷到 `/app/web`；
> 运行时镜像只有 Go 二进制 + 静态文件。`package-lock.json` 含全平台 optional 二进制，`npm ci` 可直接命中。

> **数据目录权限**：`docker-entrypoint.sh` 以 root 启动，先把数据目录属主修正为 10001，随即 `su-exec` 降权执行，
> PID 1 始终是非 root 服务进程，部署方无需手工 `chown`。要「全程非 root」可在 compose 指定 `user: "10001:10001"`。
> 原因：SQLite WAL 模式需同目录创建 `-wal` / `-shm`，目录不可写会报 `unable to open database file (14)`；预置空 db 文件不能绕过。

镜像只在打 tag 时由 GitHub Actions 构建推 Docker Hub（`linux/amd64` + `linux/arm64`）；校验通过才推。
正式 tag（`vX.Y.Z`）才打 `:latest` 并创建 Release，预发布 / 手动触发只打版本号 tag，不覆盖稳定版。
建议反代加 HTTPS；Vue 产物用相对 `/api` 与 `base: './'`，反代到子路径无需注入后端地址。
