# FamBean 家庭协作记账

![GitHub stars](https://img.shields.io/github/stars/quewen08/MoneyMint?style=social)
[![License](https://img.shields.io/github/license/quewen08/MoneyMint)](./LICENSE)
[![GitHub contributors](https://img.shields.io/github/contributors/quewen08/MoneyMint)](https://github.com/quewen08/MoneyMint/graphs/contributors)
[![Man hours](https://manhours.aiursoft.com/r/github.com/quewen08/MoneyMint.svg)](https://manhours.aiursoft.com/r/github.com/quewen08/MoneyMint.html)
![docker pulls](https://img.shields.io/docker/pulls/quewen08/money-mint)
![GitHub last commit](https://img.shields.io/github/last-commit/quewen08/MoneyMint)
![GitHub commit activity](https://img.shields.io/github/commit-activity/m/quewen08/MoneyMint)
![GitHub repo size](https://img.shields.io/github/repo-size/quewen08/MoneyMint)
![GitHub repo language](https://img.shields.io/github/languages/top/quewen08/MoneyMint)

跑在 NAS 个人云上的**家庭协作复式记账**应用，数据模型对标 [Beancount](https://beancount.github.io/)。
后端 Go + SQLite（可平滑切换 Postgres），前端与 API 由同一个进程在单端口托管。

- **数据自持**：账本全部保存在自己的 NAS 上，不上传第三方。
- **离线优先**：断网可记账、可读缓存，联网后自动增量同步。
- **标准兼容**：导出标准 `.beancount`，可直接过 `bean-check` 校验。
- **自动备份**：每日一致性快照（WAL 安全），保留策略自动清理，浏览器可下载。

> 想直接跑起来用，看「快速开始」；架构、端点、约定看 [`AGENTS.md`](AGENTS.md)。
> 版本号以 `git tag` / [`CHANGELOG.md`](CHANGELOG.md) / `frontend/package.json` 三处为准。

## 截图预览

账单页（日历 + 当月统计 + 收支折线 + 交易列表）：

![账单总览](docs/screenshots/bills.png)

| 记一笔 | 统计账单 |
|---|---|
| ![记一笔](docs/screenshots/record.png) | ![统计账单](docs/screenshots/stats.png) |
| **搜索账单** | **资产总览** |
| ![搜索账单](docs/screenshots/search.png) | ![资产总览](docs/screenshots/assets.png) |
| **资产统计** | **登录页（PC）** |
| ![资产统计](docs/screenshots/asset-stats.png) | ![登录页PC](docs/screenshots/login.png) |
| **登录页（移动端）** | |
| ![登录页移动端](docs/screenshots/login-mobile.png) | |

## 能力一览

下面按主题描述**当前能力**。实现细节与约束见 [`AGENTS.md`](AGENTS.md)。

### 记账与账本

| 能力 | 说明 |
|---|---|
| 复式记账 | Beancount 五类账户（资产 / 负债 / 权益 / 收入 / 支出），按币种借贷平衡校验；金额定点十进制，无浮点误差 |
| 简化记一笔 | 支出 / 收入 / 转账三 Tab 快捷录入，自动生成标准复式 posting；保留「高级」双录分录入口 |
| 记账辅助 | 分类级联、键盘常驻、快捷日期条、默认资金账户记忆、金额表达式四则运算 |
| 交易修改 | 经济事实（日期 / 标志 / 说明 / 分录）走「冲正 + 新建」；标签作为注解可原地更新并留审计 |
| 回收站 | 软删可恢复；仅账本 owner 可永久删除（含冲正配对连带），逐笔审计留痕 |
| 家庭共享 | 一家一个账本，`owner` / `editor` / `viewer` 三级角色，成员管理内置 |
| 多账本 | 一个账号可属于多个账本，数据隔离、随时切换；owner 可删除账本 |
| 币种与账户 | 币种 CRUD、账户下级（`parent_uuid`）、分类拖拽排序、期初余额与余额校准 |

### 资产与报表

- **五个主视图**：账单 `/`（日历 + 四指标 + 逐日折线 + 当日交易抽屉）、搜索 `/search`（多维筛选 + 分币种汇总 + CSV）、统计 `/stats`（收支 / 标签双子页、排行、下钻）、资产 `/assets`、资产统计 `/assets/stats`（月度资产 / 负债 / 净资产三线）。
- **问一问（NLQ）**：在账单页用自然语言发起记账 / 查询意图，结果以卡片与弹层呈现；偏好可在设置中调节。
- **小票**：交易详情的可分享小票图（默认最小披露）。

### 数据与可靠性

- **自动备份**：每日 `VACUUM INTO` 一致性快照（含未 checkpoint 的 WAL），完整性校验 + 行数比对后才入清单；附每账本 `.beancount`；保留最近 N 份每日 + M 个月月度，手动备份永不清理。
- **恢复与导入**：只读预检 → 确认 → 执行；Beancount 导入到当前账本或新账本，支持按批次撤销。
- **标准导出**：单文件或多文件目录（`main.bean` + `accounts/` + `date/`），解压后可直接 `bean-check`。
- **在线幂等**：提交带 `client_request_id`，弱网重复提交只落一笔。

### 离线与安全

- **离线同步**：append-only + 不可变交易 + 全局水位，增量 pull / 逐条幂等 push；断网提交入本地队列，联网自动收敛。
- **离线读兜底**：断网时账户 / 分类 / 账单页可读缓存，余额标记为不可信，避免误当实时数据。
- **PWA**：可安装、离线壳、IndexedDB 提交队列；应用内有手动刷新入口，新版本需确认后才激活，不打断录入。
- **账号安全**：系统管理员 + 账本 owner 双层角色；注册开关可配置；CLI 密码重置兜底；httpOnly Cookie 会话 + CSRF 自定义头 + CORS 来源白名单；登录失败限流与强制改密。
- **外观与语言**：亮 / 暗 / 跟随系统三态，简体中文 / English 双语；数据（交易描述、Beancount 语法等）不随语言漂移。

## 技术栈

| 层 | 技术 |
|---|---|
| 后端 | Go 1.25 + 标准库 + [`modernc.org/sqlite`](https://gitlab.com/cznic/sqlite)（纯 Go，免 CGO） |
| 前端 | **Vue 3 + Vite 纯 SPA** + Pinia + Vue Router + `decimal.js` + ECharts 5.6.0（SVG）；`es2015` + plugin-legacy，目标 iOS 14.8 / Safari 14.1 |
| 导出校验 | 项目内 Python venv + `beancount` |
| 部署 | Docker 多阶段构建（amd64 / arm64），单容器单端口 |

> 不引入 SSR / Nuxt / Node 运行时——Node 只在构建阶段出现，运行时镜像只有 Go 二进制 + 静态文件。
> 工具链版本以 `frontend/.nvmrc` / `engines` / `Dockerfile` 三处一致为准。

## 快速开始（Docker，推荐）

```bash
# 1. 构建（或使用 CI 发布的镜像）
docker build -t quewen08/money-mint:latest -f Dockerfile .

# 2. 准备数据目录
mkdir -p ./data

# 3. 启动（数据 / 备份 / 前端 / API 都在同一容器）
docker run -d --name famben -p 8080:8080 \
  -e TZ=Asia/Shanghai \
  -e LEDGER_OWNER_USER=awen \
  -e LEDGER_OWNER_PASSWORD=你的密码 \
  -v $(pwd)/data:/app/data \
  quewen08/money-mint:latest

# 4. 浏览器打开 http://<主机IP>:8080 ，用预设账号登录
```

> 本地直接 `docker build` 时，构建上下文不含 `.git`，设置页「构建号」会显示 `unknown`。
> 用 `make image`（或 `bash scripts/local.sh image`）构建会自动注入；CI 发布的镜像已自动传入。

仓库内附带 [`docker-compose.yml`](docker-compose.yml)（健康检查 / 备份保留 / 可选第二块盘异地备份），
配合 `.env.example` 使用更方便。

> 空库且未设置 `LEDGER_OWNER_USER` 时，**首个注册账号自动成为系统管理员**；
> 设置了则跳过注册，直接用预设账号登录（见下文「账号与权限」）。

## 从源码运行

环境：Go 1.25+、Node.js 22.x（仅构建期）、Python 3.x（仅导出校验，装进项目 `.venv`）。

```bash
# 后端（托管 frontend/dist）
(cd frontend && npm ci && npm run build)
LEDGER_DB=data/ledger.db LEDGER_WEB_ROOT=frontend/dist go run ./cmd/server

# 前端开发模式（另开终端，先跑后端）
(cd frontend && npm run dev)     # Vite 已把 /api 代理到 127.0.0.1:8080
```

健康检查：`curl http://127.0.0.1:8080/api/health` → `{"status":"ok",...}`

常用命令统一走 `bash scripts/local.sh <command>`（Linux/CI 用等价的 `Makefile`），
完整清单见 [`AGENTS.md`](AGENTS.md)「快速运行与测试」。

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LEDGER_DB` | `data/ledger.db` | SQLite 数据库路径 |
| `LISTEN` | `:8080` | HTTP 监听地址 |
| `LEDGER_SCHEMA` | `schema.sql` | 初始 DDL（仅首次建库用） |
| `LEDGER_WEB_ROOT` | `./web` | 前端产物目录；不存在则只提供 API |
| `LEDGER_OWNER_USER` / `LEDGER_OWNER_PASSWORD` | 空 | 预设 owner 账号（空库时生效） |
| `LEDGER_REGISTRATION_ENABLED` | `true` | 注册开关初始值（之后可在界面修改并持久化） |
| `LEDGER_BACKUP_ENABLED` | `true` | 自动备份开关 |
| `LEDGER_BACKUP_DIR` | `{DB 目录}/backups` | 备份目录（可指向第二块盘） |
| `LEDGER_BACKUP_HOUR` | `3` | 每日备份触发小时 |
| `LEDGER_BACKUP_KEEP_DAILY` / `LEDGER_BACKUP_KEEP_MONTHLY` | `14` / `12` | 备份保留策略 |
| `LEDGER_LOGIN_MAX_ATTEMPTS` / `LEDGER_LOGIN_WINDOW_MINUTES` / `LEDGER_LOGIN_LOCKOUT_MINUTES` | `5` / `15` / `10` | 登录失败限流 |
| `LEDGER_AUTH_COOKIE` | `true` | 会话用 httpOnly Cookie；`false` 完全退回 Bearer（不校验 CSRF） |
| `LEDGER_COOKIE_SECURE` | `false` | `Set-Cookie` 的 `Secure`；HTTPS 部署置 `true` |
| `LEDGER_CORS_ORIGINS` | 空 | 跨域来源白名单（逗号分隔）；空=仅同源，`*`=通配但不带凭证 |
| `LEDGER_AUTH_EXPOSE_TOKEN` | `false` | 响应体是否返回 `token`；Vue 版只靠 Cookie，仅供脚本化 Bearer 客户端开启 |
| `BEAN_CHECK_STRICT` | 空 | 测试用；`1` 时找不到校验器直接失败（CI 必设） |
| `TZ` | `Asia/Shanghai` | 时区（交易日与备份时间依赖它） |

> 全部配置在启动时由 `config.Validate()` 集中校验，非法值立即失败而非静默回退。

## 账号与权限

### 两层角色

| 角色 | 管什么 | 典型操作 |
|---|---|---|
| **系统管理员**（`users.is_admin`，全局） | 全库级 | 数据备份 / 下载 / 还原、注册开关 |
| **账本 owner**（`ledger_members.role`，账本级） | 单个账本 | 成员邀请 / 改角色 / 移除 / 重置成员密码、账本设置 |

首个账号 / 预设的 `LEDGER_OWNER_USER` 自动成为系统管理员兼账本 owner。账本 owner ≠ 系统管理员。

### 会话与 CSRF

登录 / 刷新 / 改密下发 `fambean_session` httpOnly Cookie（`SameSite=Lax`、`Path=/`、30 天）。
Cookie 会话的非 GET 请求必须带 `X-CSRF` 头，缺失返回 403 `csrf_required`；显式 `Authorization: Bearer` 豁免。
`LEDGER_AUTH_EXPOSE_TOKEN` 默认 `false`，响应体不向 JS 暴露 token；仅脚本 / 第三方客户端需要 Bearer 时显式开启。

### 注册开关与忘记密码

- 注册可由部署配置或界面（系统管理员）关闭；关闭后新用户注册返回 403，已注册成员不受影响。
- 普通成员忘记密码请账本 owner 重置；单人家庭的兜底是在服务器执行 CLI：

```bash
./server -reset-password awen -new-password 新密码
# Docker：docker exec famben /app/server -reset-password awen -new-password 新密码
```

重置后该用户全部会话立即失效。

## 自动备份与还原

- 每日 `LEDGER_BACKUP_HOUR` 点触发（启动时若超过 24h 未备份会补跑）。
- 快照用 `VACUUM INTO`，经完整性校验 + 行数比对后才写清单；同目录附每账本 `.beancount`。
- 清点策略：最近 N 份每日 ∪ 最近 M 个月每月一份 ∪ 全部手动备份。
- 还原走「只读预检 → `RESTORE` 确认词 → pre-restore 快照 → 单事务逐表替换 → 迁移重跑」；成功后轮换库世代，客户端清本地并全量重拉。
- ⚠️ 不要直接复制 `ledger.db` 当备份——WAL 模式下会丢数据且不报错。

## 使用文档

### 离线同步

- 交易 / 账户由客户端离线生成 `uuid`；改账 = 新增冲正交易，绝不覆盖；删除 = 软删 + `op=delete` 事件。
- 服务端 `sync_log` 全局水位；pull 增量拉取，push 逐条幂等提交（单条失败不阻塞其余）。
- 在线 `POST /api/transactions` 的 posting 用 `account_id`（整数）；离线 `POST /api/sync/push` 用 `account_uuid`（字符串），两者勿混。
- 多账本业务请求须带 `X-Ledger-Id`；缺失时服务端回退「该用户所属最小有效账本」，前端仍强制注入并断言。

### API 端点

完整端点清单（认证 / 账户 / 交易 / 成员 / 账本 / 同步 / 导出 / 备份 / 还原 / 导入 / 设置）
见 [`AGENTS.md`](AGENTS.md)「API 端点清单」。端点数量与口径**以 `internal/server/router.go` 与 `frontend/src/api/routes.ts` 为准**。

## 目录结构

```
.
├── schema.sql            # 初始核心表 DDL（含 Beancount 映射注释）
├── cmd/server/           # Go 后端入口（含 CLI：密码重置）
├── internal/             # 后端分层：config → domain → db → repository → service → handler → server
│   ├── db/               # 开库 + 增量迁移（迁移序列见 migrate.go）
│   ├── repository/       # 数据访问层（SQL 集中于此）
│   ├── service/          # 业务：校验 / 事务 / 同步 / 权限 / 备份 / 恢复 / 导入
│   ├── handler/          # HTTP 适配层
│   ├── server/           # 路由 + CORS/CSRF/鉴权中间件 + 静态托管
│   ├── auth/ backup/ restore/ beancount/ export/
├── frontend/             # Vue 3 SPA（唯一前端；Flutter 版已从 git 历史清退）
│   ├── index.html / package.json / vite.config.ts / tsconfig*.json / .nvmrc / .npmrc
│   ├── public/           # sw.js + manifest.json + icons/（PWA 静态资源）
│   ├── src/              # api/ core/ i18n/ router/ stores/ views/ components/ composables/
│   └── dist/             # 构建产物（gitignore）
├── scripts/              # local.sh / check-bean / verify-version / smoke / check-test-floor 等
├── Dockerfile            # 三阶段（Node 构建 Vue → Go → alpine 运行时）
├── docker-compose.yml    # 家用部署示例
└── data/                 # 运行时 SQLite 与 backups/（git 忽略）
```

## 部署注意

```bash
# NAS 交叉编译（纯 Go 免 CGO）
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -o familyledger ./cmd/server
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -o familyledger ./cmd/server
```

前端与 API 同端口部署，Vue 产物用相对 `/api` 与 `base: './'`，反代到子路径也无需改代码。
不要在代码里硬编码 `http://localhost:8080` 这类绝对后端地址。
建议用 Nginx / Caddy 反代加 HTTPS——账本数据不要明文跑公网；启用 HTTPS 后置 `LEDGER_COOKIE_SECURE=true`。

## 相关文档

- [`AGENTS.md`](AGENTS.md) — 开发上下文：架构 / 约定 / Schema / 端点清单（面向开发者与 AI 助手）
- [`CLAUDE.md`](CLAUDE.md) — Claude 系工具的工作约定：命令 / 禁区 / 关键文件索引
- [`CHANGELOG.md`](CHANGELOG.md) — 版本变更记录

## 许可证

本项目采用 [GNU GPL v3.0](LICENSE) 开源许可证。
