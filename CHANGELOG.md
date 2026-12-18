# Changelog

本项目变更记录遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 风格，
版本号语义化（[SemVer](https://semver.org/lang/zh-CN/)）。

> 版本号单一事实源：git tag（`vX.Y.Z`）。发布前 `scripts/verify-version.sh` 会校验
> tag / 本文件顶部版本 / `frontend/package.json` 三处一致，不一致则构建失败。

## [0.6.4] - 2026-12-18

六条主线：**离线读兜底**（断网续用登录态、账单页离线可见并合并待同步、账单/分类/账户/设置四页按来源态降级展示）；**问一问 NLQ P0**（场景触发卡片 + 意图解析 + 结果弹层 + 设置四档）；**同步失败可观测性与多条推送落库一致性修复**；**PWA 冷启白屏根治与应用内手动刷新**；**记账体验升级**（小票吐纸动画、资产行下钻抽屉、PC 物理金额输入与移动端上下文条、iOS 聚焦缩放与软键盘修复）；**登录页双端视觉改版与改密页 i18n 补齐**。另有一批构建与 CI 收紧（英文字典移出 JS、bundle 门禁校正、Docker 多阶段去 QEMU）。后端仅追加诊断日志（纯副作用）；账芯（复式借贷平衡 / append-only / 定点金额）、Beancount 导出、同步 wire 协议（pull/push 载荷与稳定错误码）、端点表与迁移（仍 **018**）均未改动。

### Added

- **问一问（NLQ P0，纯前端、零新端点）**：账单 / 统计页场景触发提问卡片（`behavior` > `rhythm` > `return` 三类触发 + 冷却控制，账单页与空账本兜底互斥挂载）；自然语言解析四类意图——支出构成 / 支出合计 / 期间对比 / 支出趋势，时间区间一律半开 `[from, to)`。置信度三档门禁：high 直跳结果、mid 走确认条核对语义、low/none 不猜只给推荐问法（含未识别片段一律降级，不静默兜底）；结果弹层复用既有聚合逻辑，金额只走 `core/Money`。设置页**四档提醒**：quiet（默认）/ normal / always / off，本机偏好、损坏即回退默认档。
- **离线读兜底（P0）**：断网续用登录态——会话快照（用户 + 账本清单，**不含任何凭据**）本地持久化带 TTL，命中即同步恢复登录态不阻塞路由、后台静默重校验；仅服务端 401 才强制登出，网络错误 / 5xx / 403 / 428 一律不登出；`isOffline` 改为正交标志并接上 `offline`/`visibilitychange` 监听（此前恒 false，离线写入口 guard 全部失效）。记账页账户加载三段兜底：网络优先 → 并入 `loc-` 待同步账户 → 失败读 IndexedDB 镜像；本地账户以 uuid 派生确定性合成负数 id，postings 含负数 id 时强制走离线队列、绝不发在线创建。账单页**离线可见**：当月窗口缓存按账本隔离持久化（TTL + 行数上限 + 惰性回收），pending 条目转交易按 uuid 去重且服务端优先——离线记的账立即可见并标待同步；登出与库世代重置一并作废全部本地缓存。备份 / 还原 / 导入 / 导出 / 成员 / 改密 / 账户结构等写入口离线统一置灰并提示需联网。
- **离线读兜底（P1）**：`core/offlineFallback/` 来源判定基础设施——`network / cache_local / stale / unavailable` 四态，严格区分「服务端 200 空数组 = 真空态」「网络腿失败 = 可读本地镜像」「仅内存旧快照 = 可能已过期」「无等价数据 = 可重试失败态」；交易详情按 uuid 定位，合成 id 不外泄进路由与写请求。分类页来源态提示、父级下拉改 uuid 引用；账户页 uuid 跳转、余额不可信时余额位一律显示「—」（`MoneyText` unknown 态）；设置页默认账户四态兜底——镜像有数据显示名称并标注「离线未确认」，加载链路自身报错才进失败态。
- **记账成功吐纸动画与资产行下钻**：保存成功后小票从机头出纸口整体送出（三段渐变机壳 + 内凹出纸口 + 落影，`prefers-reduced-motion` 降级）；资产页分组行整行可点，打开 `AccountTxnsSheet` 底部抽屉看该账户流水——游标分页（代际丢弃 + 到底判定）、四态、读屏播报、ESC 关闭与焦点归还。
- **记一笔输入形态重构**：PC 端金额区常显真实输入框（物理键盘输入，Enter 只求值不提交），与移动端自绘键盘按断点分离、互不干扰；移动端键盘展开时新增底部上下文条（日期 / 账户快捷 chip + 金额状态两行，复用既有 popover 不新增监听）；四宽度档保存唯一性防重复提交。
- **同步失败可观测性**：`SyncState.lastSyncError` 带真实 code/message/at/phase 且成功时清空；`PendingEntry` 补 `display_label` 等 7 个可观测字段；`errorMessages.ts` 薄映射错误码（未知码原文透传）；`/sync` 页四段信息架构（错误横幅 / 重试中 / 死信 / 摘要条）、批量限组内、徽标按可处置状态、移动端展开复制、导出补 `last_error` 全文。
- **批量处置**：`retryNow(ledgerId, ids)` 双实现（保留 attempts）+ `requestRetry` 仅持租约 tab 执行；失败子集单一 `isRetryingPending` 来源贯穿引擎 / store / UI / 徽标。
- **服务端同步拒绝诊断日志**：push 逐条拒绝记 `sync.push.reject` WARN（ledger/user/client/index/entity/op/uuid/code/err，code 与前端对齐）；`writeError` 未映射未知错误记 `http.error` ERROR，已知 4xx / CodedError 不记。走标准库 `slog` 输出到 stderr（`docker logs` 可见），不引依赖、不落盘、纯副作用，不改变任何响应与同步行为。
- **服务端 request_id 与异常请求、认证事件日志**：每请求生成（或沿用合法值）`X-Request-Id` 并写入响应头与 context；仅异常请求（status ≥ 400，排除 `/api/health`）记 `http.request.failed` WARN，字段含 request_id / method / path（不含 query）/ status / duration_ms / user_id；认证事件（注册、登录成功与失败、登出、改密成功与失败）记稳定原因码，不记密码、token、cookie。不做全量 access log，避免 HEALTHCHECK 噪声。
- **PWA 手动刷新入口**：standalone 模式无浏览器刷新键，在「更多」弹层新增「刷新页面」（移动底栏「更多」与 PC 顶栏「⋯」共用）。主动 `registration.update()` 检查新版本：有更新只出横幅、用户确认后才激活（AC-35 不打断录入），无更新 / 离线则重载缓存壳。

### Fixed

- **PWA 冷启白屏根治**：SW 导航请求改 stale-while-revalidate——命中壳缓存立即返回消灭白屏，后台带超时再验证、仅网络 `ok` 才回写（错误页不污染壳）；install 按构建期 `precache-manifest.json` 预缓存首屏资源；清单条目全非法时降级为只缓存壳。导航决策抽成 `core/swStrategy.ts` 纯函数，并以 `node:vm` 真跑 `sw.js` 做运行时测试与源码契约断言，防止两份同构实现漂移。
- **iOS 输入框聚焦缩放与软键盘顶起弹窗**：sheet 外输入框（导入 / 还原 / 问一问输入等）统一 ≥16px 字号，规避 Safari 聚焦自动放大页面；记账弹窗按 `visualViewport.offsetTop` 写入 `--vvh-offset` 下移贴合可视区、保存键不被软键盘遮挡，面板内浮层一律 `<Teleport to="body">`（位移方向与 Teleport 结构由回归测试固化）。
- **问一问修饰词误判**：修复修饰词被当作未识别片段、导致核心问句整体降级为 low 不出结果；修复「最近三个月」时间标签出现 0 月。
- **科目代码提示语与分层校验**：误导性的「英文账号」提示改名「科目代码」；校验改按真实规则分层——根后第一段须 ASCII 大写 / 数字开头、第三段起允许中文（`bean-check` 实测通过），记账页与分类页表单口径同步修正。
- **多条推送结果落库一致性**：`applyPushOutcome` 单事务合并四类处置；results 数量与 index 严格校验，异常整批退避不删除；`decideDisposition` 纯函数化，`account_not_found` 按条目判定不再全局连坐；多条死信独立记录 code/error。
- **账本隔离**：pending 行补 `ledger_id`，读写全链路加账本守卫；修复 IDB `change`/`v` 读写不一致与无 keyPath store 的 DataError。
- **推送成功与恢复联网的联动缺陷**（随离线读兜底一并修复）：push 成功后未发 `dataChange` 导致账单行「蒸发」、恢复联网未打脏导致统计页永久骨架屏、在途切月污染缓存键、畸形全量响应误清缓存。
- **CI Release tag 门禁**：仅严格 `vX.Y.Z` 正式 tag 创建 GitHub Release，非正式 tag（如 `-pre` / `-rc`）只跑校验，避免 Release 钉住 tag 无法强推。
- **CI `:latest` 收紧**：版本号 tag 恒打；`:latest` 仅正式 SemVer tag 才打，预发布 / rc / 手动 dispatch 只出版本号 tag，不再覆盖稳定版 `:latest`。
- **Windows CRLF 测试欠账**：`CategoriesView.s2.test.ts` 的窄屏布局断言改为行尾无关（源文件读入后归一化 `\r\n` → `\n`），不再随 Windows `core.autocrlf` 的签出状态时红时绿。
- **改密页密码框两态混淆**：移除掩码式占位符（`••••••••`），避免「空待填」与「已填写」两态视觉混淆；仅保留有区分意义的确认框占位提示。

### Changed

- **英文字典移出 JS 产物**：en 字典（边际 21.7 KB gzip）改为构建期由 `scripts/generate-en-dict.mjs` 从 `en.ts` 生成 `public/i18n/en.json`、运行时 fetch 填充，不再进入 `assets/*.js`；生产首屏未就绪时逐 key 回退中文，加载完成后响应式刷新，`t()` 仍为同步 API。全站 JS gzip 门禁随之重校：旧 420 KB 早已被突破且长期被陈旧 dist 掩盖，先校正为 460 KB 记录真实基线、字典外移后收紧至 425 KB，再为「问一问」与离线兜底增量上调至 **450 KB**（以 `check-bundle-size.mjs` 为准）。polyfills 未动——`modernPolyfills` 收窄有 iOS 14.8 运行时风险，需真机验证后单独评估。
- **bundle 门禁新增 dist 新鲜度校验**：比对 `dist/i18n/build-meta.json` 的源码指纹与 en.json sha256，源码改动后未重新构建即失败，堵住「陈旧 dist 假绿」；`build-meta.json` 含时间戳，由 prebuild 生成、不入库。
- **登录页双端视觉改版**：移动端为墨绿账本封面 + 暖纸录入面板，PC 端分栏三层封面，≥1680px 超宽屏另行响应；表单字段带错误态高亮与提交 busy 转圈。独立页（登录 / 改密等）版本行改为右下角 `fixed` 悬浮角标，展示版本号 + 构建 hash + 构建日期（构建元数据由 vite define 构建期注入：环境变量优先、本地 git 兜底，不参与版本号三处校验）。
- **修改密码页 i18n 化**：标题、副标题、字段标签、校验与错误文案全部接入 `pwd.*` 键组，英文字典同步补齐；改密页不再是中文硬编码。
- **Docker 多阶段构建优化**：前端构建阶段固定在构建机原生平台执行，避免 arm64 目标下 QEMU 重复构建；`go-builder` 改原生交叉编译产出 arm64 二进制，去掉 QEMU Go 编译；调整构建层缓存顺序并补 `.dockerignore` 排除无关上下文，显著缩短镜像构建时间。
- **测试文件合并**：同主体测试文件归并（文件数减少、用例总数不变），CI 文件数 / 用例数下限同步调整。

### 版本号治理

- 本版由 `0.6.4-pre` 定版为正式 **0.6.4**（本文件顶部、`frontend/package.json`、git tag 三处一致；历史 tag `v0.6.4-pre` 保留）。

## [0.6.3] - 2026-11-27

「标签编辑」专项：标签从「冲正 + 新建」改为**原地更新窄通道**（P0），并补齐**离线标签编辑**（P1，并集 + 墓碑合并）。经济事实（date/flag/description/postings）的冲正机制**原样保留**；迁移 **017→018**；端点表 **44→46 条路径**、`path×method` **56→58**（新增 `PUT /api/transactions/{uuid}/tags`、`GET /api/transactions/{uuid}/tag-edits`）。导出仍为 `tags: "..."` 元数据行，`bean-check` 校验通过。

### Added

- **标签原地更新（`PUT /api/transactions/{uuid}/tags`）**：只改 `transactions.tags` 一列，uuid 不变、不冲正、不新建——主流水「一笔消费 = 一行」。Body `{tags, base_tags, device_id?, client_op_id?}`，`base_tags` 必填（指针语义区分缺失与显式 `[]`）作 CAS；`409 txn_tags_conflict` 带 `current_tags`/`current_tags_updated_at` 供一键以最新值重试；结果幂等（重放同请求审计只 1 条）。规范化三处一致（trim→丢空→精确去重→排序；≤32 个/≤64 字符/无控制字符/opening 黑名单），服务端权威。前端 `TagInlineEditor` 就地编辑器（详情页 + 列表 chip 双入口，列表无上下文时现拉详情取完整 tags 防伪 409），不经过整包 RecordSheet。
- **二级「编辑记录」面板（`GET /api/transactions/{uuid}/tag-edits`）**：审计 `tag_edit_log`（迁移 018，只写不删、不进同步协议、不进主流水），`id DESC` 限 50 条，viewer 可读；写入与 `sync_log op=update` **同一事务**。详情页折叠面板展示「谁在何时把标签改成了什么」。
- **离线标签编辑（P1）**：IndexedDB 新增 `tag_events` 独立 store（DB 1→2，纯加法升级），与经济事实同步队列 `pending` 物理隔离——离线 chip 增删产生 `add`/`remove` 墓碑事件（带单调 ts + device_id），重连后自动收敛提交：不同标签并集合并、同标签按「ts 大者为准（平局 device_id 字典序）」确定性收敛、**仍走 PUT 端点由服务端裁决**（409 重试最多 3 次、复用同一 `client_op_id` 幂等去重）；pull 覆盖后重放本地事件，离线草稿不被冲掉。墓碑保留 100 条/交易或 30 天。
- **`client_op_id` 幂等去重全链路**：`device_id:本地批次号`，批次创建时固定、跨重试/刷新不变；部分唯一索引 `uniq_tag_edit_op(ledger_id, client_op_id)`；service 层去重短路（权限三关之后、载荷校验/快速 CAS 之前）+ repo 层事务内兜底去重（前移到 CAS 之前）——「首次提交成功但响应丢失」的重放直接返回既有结果，409 只代表真实并发冲突；GET 审计回显 `client_op_id`（additive，旧端按可选字段忽略）。
- 冲突提示与非阻断 UX：编辑记录面板内浅色合并提示行 + 一次性 toast（`role=status`/`aria-live=polite`，4s 自动消失），与错误提示（`role=alert`）明确区分，不弹模态、不打断记账。
- 方案 C 退路开关：`TAG_MERGE_STRATEGY: 'client' | 'server'`（本期恒 `'client'`；服务端事件流端点契约备查未实现）。

### Changed

- **append-only 第二个显式例外（继 B7 回收站后）**：交易注解字段 `tags` 可原地更新（可写字段严格 = `{tags, tags_updated_at}`，入口严格 = PUT 标签端点一处）；经济事实四字段仍严格冲正；离线端 `sync/push` 夹带 tags 仍被 `applyUpdateEntity` 拒绝——「离线端只能提交注解意图，最终落库由服务端裁决」。详见 AGENTS.md §9.3。
- `loadEntity` 交易实体 additive 下发 `tags_updated_at`（旧端忽略）；`?tag=` 筛选基于当前 tags，删标签后交易立即从筛选消失。
- 旧数据里已生成的「冲正: XXX」行不回溯、不重写，只面向未来停止为改标签生成冲正。

### Fixed

- 去重分支原排在 CAS 之后：响应丢失的重放永远先撞 409、走不到去重——已前移（repo）并补 service 层短路，权限判定保持在去重之前。
- 服务端 tags 折叠为「基线 add 事件」参与 LWW：修复伪代码缺陷「陈旧本地 remove 会静默压过服务端较新的 add」。

### Security

- 无安全相关变更；`client_op_id` 去重不绕过权限（viewer 带他人 op id 仍 403，有用例锁定）。

## [0.6.2] - 2026-11-26

「使用体验与可访问性」专项：首屏性能、账户外观、外观主题、多语言（中/英），外加记账交互改版与一批真机问题修复。账芯（复式平衡 / append-only / `bean-check`）与离线同步协议不变；迁移仍 **017**；端点表 **44 条路径不变**，因新增 `PATCH /api/accounts/{uuid}` 方法，`path×method` 55→**56**。

### Added

- **账户展示字段编辑（`PATCH /api/accounts/{uuid}`）**：body 白名单 `{display_name?, icon?, color?}`，指针语义区分「键缺失=不改」与「显式空串=清除」；icon 按 rune ≤8、color 须 `^#[0-9A-Fa-f]{6}$`（违反 `400 account_visual_invalid`）；单事务 UPDATE + `sync_log op=update`，`RowsAffected==0` 回滚并 `404 account_not_found`；已关户可改，viewer 由 middleware 403。前端新增 `IconPicker`（20 预设 emoji + 自由输入）与 `AccountEditSheet`（账户详情页 / 分类页双入口，离线置灰「修改需联网」），分类页行首 / 资产页分组行 / 账户详情页头三处展示图标；三字段**不进 `.beancount` 导出**。同步协议零变更（pull 载荷本就含三字段，前端展开合并自动生效）。
- **外观三态**：跟随系统 / 亮色 / 暗色。新增持久化键 `fambean.theme.mode`，旧键 `fambean.theme` 一次性迁移（night→dark、paper→light、无键→system）；`system` 偏好监听 `prefers-color-scheme` 变化（`addEventListener` → `addListener` → 静默 三级降级，系统切换不写 localStorage）；设置页「外观」改三段选择。`index.html` 内联 ES5 脚本在 bundle 前预设 `data-theme` 与 `meta theme-color`，**消除暗色用户冷启动白屏闪烁**。
- **加载骨架屏**：`SkeletonBlock`（line/card/calendar/chart 四档 + shimmer 动画，`prefers-reduced-motion` 停动效）用于账单页当月聚合、统计页全量聚合；`StateCard` 新增 `loadingSkeleton` 可选档（默认关，向后兼容）。色值全部走主题 token，夜纸自动适配。
- **多语言（简体中文 / English）**：自研 i18n 框架——模块单例 `locale` ref + `t(key, params)`（`{name}` 插值，无正则 lookbehind 以兼容 Safari 16.4 以下）+ 缺 key 回退中文源语言 + `MessageKey` 由 zh-CN 字典派生（en 缺/多 key 直接 typecheck 红）。全站文案字典化（**1285 key / 语言**，含错误码 `apiErrors.*`、图表标签、aria-label）；设置页「语言 / Language」切换；图表切语言 `notMerge` 重绘。新增 `frontend/src/i18n/GLOSSARY.md` 术语表（账务术语、Commodity/Currency 边界、角色、页面名、禁译清单）。**数据不随语言漂移**：交易默认描述、`<待选账户>` 占位、`PURGE_CONFIRM_WORD`（后端契约「删除」）、CSV 表头、Beancount 语法 token 一律不 i18n。
- **记账页改版**：键盘常驻、分类级联、高级态行内输入、PC 锚定浮层；默认资金账户记忆（失效回退首个可用）；快捷日期条（今天/昨天/前天）。
- **小票导出分享图**（默认最小披露）。
- **可选 ASCII 英文账号（owner）**：新建账户/分类可填英文账号（如 `Food`）拼进 name，留空仍自动生成 ItemN；合法性仍由服务端 `ValidateAccountName` 守门（`400 account_name_invalid`）；name 创建时一次定死、不提供 rename。
- **分类排序真正落库 + 跨端同步**：`PATCH /api/accounts/sort-order`（按 type 整组提交 uuid + 0-based sort_order，单事务全成全败、写 `sync_log op=update`，协议零改动）；记账九宫格按 sort_order 置顶。
- **交易详情增强**：小票下方「原生语法片段」折叠区，复用 `buildBeanSnippet()` 与导出逐字对齐（标签是 `tags: "..."` 元数据行，不是 `#tag`）；冲正交易记录发起人，详情页标注修改记录。
- **资产页创建账户**；父账户下拉可辨识（显示名（全名）+ 全角缩进 + 「无」选项动态明示）。
- **账单页**：账本健康状态条（点击进数据安全页）、当日交易抽屉、去掉纯说明副标题。
- 声明 **GPL-3.0** 并在页面展示版本号。

### Changed

- **账单页首屏两段加载**：先拉「当月交易窗口」立即渲染（日历 + 四指标 + 逐日折线 + 列表），首屏可见后再在后台 idle/setTimeout 静默补全量；`fullReady` 标志让统计页 / 搜索筛选项在补齐前显示聚合骨架。切月时已缓存月份**零请求**；补齐失败静默降级，下一次置脏自愈。**契约冻结不动**：`limit` 缺省=全量、`transactionApi.list()` 零参签名、keyset 分页语义全部保持。
- 交易列表响应透出 `tags`（前端原生片段与搜索标签下钻依赖）。
- Beancount 导入：按名字层级建立 `parent_uuid`；复用账户支持「只补空」自愈。
- CI：升级 GitHub Actions 至 Node 24 兼容版本（checkout / setup-* / docker 系列）。

### Fixed

- 高级双录三组真实 Bug：借贷方向、金额落值、成功态残留。
- 安卓 `vvh` 缝隙漏出页面内容；安卓真机记账弹窗漏出底部 TabBar。
- 币种管理余额表超宽；交易详情删除按钮不等宽。
- 记账页暗色可辨识度；二级分类层级兜底。
- 镜像构建号显示 `unknown`；账户/分类视图列表默认样式与边距。

### 版本号治理

- `verify-version.sh` 与 CI Resolve version 的正则支持 SemVer 预发布号；本版由 `0.6.2-pre` 转正式 **0.6.2**（本文件顶部、`frontend/package.json`、git tag 三处一致）。旧 tag `v0.6.2-pre` 由发布者删除（本地 `git tag -d`、远程 `git push --delete`）。

## [0.6.1] - 2026-11-19

报表重设计 v4.1（B1~B6，前端五视图重构）+ B7 回收站永久删除 + **四页视觉对齐 v4.1 设计稿**。账芯（复式平衡 / append-only / `bean-check`）、后端、端点表（43 条路径）、迁移（017）全部不变；本版是**纯前端样式与模板层**改动。

### ⚠️ Breaking（B7：append-only 的第一次破例，单独上线）

- **永久删除不可恢复**：`DELETE /api/transactions/{uuid}/purge` 与 `POST /api/transactions/trash/purge` 会**物理删除** `transactions` / `postings` 行，应用内无版本链、无撤销。唯一退路是历史备份，而**恢复旧备份会让已删数据复活**（数据安全页已写明）。
- **仅 owner 可调用**；editor `403 txn_purge_forbidden`。**系统生成交易禁止永久删除**（期初 / 校准 / 导入批次，`409 txn_purge_not_allowed`）——它们各自有生命周期入口（重设期初 / 重新校准 / 撤销批次）。
- **冲正连带删除**：删 A 会连带删其冲正配对 R（反之亦然，悬空则只删自己）。配对成员若仍有效，**导出与账本净额会变化**——这是有意的账务变更（只删一侧会破坏按币种平衡），确认弹层必须写明。
- **不轮换 `instance_id`**：软删时已广播 `sync_log op=delete`，永久删除对客户端零可见变化；轮换只会把其他成员离线未提交的记账推进死信。
- 清空回收站按**连通分量**保留含系统交易的分量，其余物理删除。

### Added

- **B7 审计表（迁移 017）**：`txn_purge_log` 记录「谁在什么时候永久删了哪笔（描述 + 金额摘要 + 是否来自回收站 + 配对 uuid）」，**全成员可见**、只写不删、不参与同步协议。`GET /api/transactions/trash` additive 增 `purge_summary` / `purge_log`（不开新 GET）。
- **回收站 UI**：行尾「⋯」→「永久删除」（红色二次确认）、页脚「清空回收站」（手输「清空」解锁，显示可删 / 保留笔数）、页脚「永久删除记录」审计区块（最近 50 条）；非 owner 不渲染入口与计数。
- **报表重设计 v4.1（B1~B6）**：五视图（账单 `/`、搜索 `/search`、统计 `/stats`、资产 `/assets`、资产统计 `/assets/stats`）+ 壳层重构（侧栏 5 直达 + 管理 10、底栏 4 Tab + FAB、断点 900）+ ECharts 5.6.0（SVG renderer，唯一入口 `core/charts/echarts.ts`，`check:bundle` 有单点入口断言）。
- `GET /api/transactions` 增加 `from` / `to` / `limit` / `cursor`（**keyset 游标分页**；`limit` 缺省 = 全量，不传即旧行为）。
- 只读端点 `GET /api/assets/series`（资产统计三线，恒 12 个点，月末末值 = 次月 1 日日初）。

### Changed

- 前端旧三页（`HomeView` / `TransactionsView` / `ReportsView` / `ReportCharts.vue`）下线；`/transactions` 保留**同名路由 + 函数式重定向**透传 query。CSV 导出、行点击、四态、AC-16 query 化随迁至新页，**不降级**。
- `.github/workflows/docker-image.yml`：Vitest 双下限抬到 **966 用例 / 99 文件**（只增不减）。
- 迁移至 **017**（B1~B6 零迁移，B7 仅加审计表）；端点 **41 → 43 条路径**。
- **四页视觉对齐设计稿 v4.1**（43 条审计：P0×3 / P1×26 / P2×14 + EXT×2）：账单页工具区补卡片容器并拆两行、42 格日历去框改左对齐；资产页净资产改**深墨绿渐变 hero + 米白字**；统计页子页 chips / 币种 seg 选中态由白底改**实心墨绿**；8 处卡片统一补 `1px solid var(--fb-line)` 描边；四页横向留白收敛到 `AppLayout` **单一来源**（移动 16 / ≥900 26·28），消除切页标题错位（改前账单 16 vs 其余三页 32）。
- 壳层尺寸对齐稿值：移动底栏 **68 → 58px**（内容底部留白算式同步 104 → 94）、PC 侧栏 **240 → 232px**、品牌字重 800 → 700、内容区最大宽 **1080px**。
- **图表第 7~10 色改为设计稿色序**：浅纸橄榄 / 雾紫 / 灰蓝 / 陶土（`#6e7f5a` / `#7b5a86` / `#4a7b95` / `#a05d4a`），夜纸同色相提亮（`#9fae82` / `#b39ac6` / `#8fb4cc` / `#c98a76`，夜纸卡面实算 6.63 / 6.26 / 7.17 / 5.53）；`tokens.css`、`themeTokens.ts`、`theme-tokens.golden.json`、`theme-night.golden.json` 同步（`theme-paper.golden.json` 历史上不锚任何 `--fb-chart-*`，未改）。
- 图表取色统一走 `getChartPalette(readThemeTokens())`，不再向 ECharts 传 `var(--fb-*)` 字符串（SVG 表现属性在 iOS 14 上对 `var()` 不可靠）；资产趋势三线改为净资产暖金 / 总资产品牌绿 / 总负债危险红。

### Fixed

- 审计金额统一补两位小数（`-10` → `-10.00`），与回收站页其他金额口径一致。
- 非 owner 不再看到「可永久删除 N 笔」这类无入口的计数（死路提示）。
- **移动端夜纸主题顶栏文字不可读**：`.hd` 未纳入 `--fb-white` 深底补偿列表，`#24231f` 压在夜纸 hero 渐变上实算 **1.27:1**；补入后 **9.6~14.2:1**（存量问题，非本版引入）。
- 账单页趋势图「支出」线被画成墨绿（旧报表口径遗留 `expense: tokens.blue`），改回危险红，与全站「收入绿 / 支出红」一致。
- 资产页隐私遮罩符与负净资产说明在深绿 hero 上不可读（遮罩覆盖只加在 `.asset-hero` 作用域，不影响小票等共用组件）。
- 成员贡献 / 试算平衡两卡与上方卡片贴合（缺纵向节奏）、缺描边与 `:focus-visible` 焦点环；试算平衡展开后**补齐 `tfoot` 合计行**（复用既有 `sumText`，无第二份算术）。两卡设计稿从未出图，按设计语言同构补规范，折叠交互 / 默认收起 / 全员可见三条不变。
- 资产统计月度变化表在 361–390px 金额溢出压列（375px 实算第 2 列仅 69px），补双层截断守卫；≤360px 由「环比 / 占比各占一行」改正为 2 列 × 2 行。
- 双环图在 769–899px 断点仍两列（设计该档单列），补媒体查询；图表卡标题 14 → 15px 对齐 `.card-title`。
- `theme-night.golden.json` 缩进错乱（4 行 2 空格）修正，键值零漂移。

## [0.6.0] - 2026-11-15

多账本运营版（任务代号 0.5.2）：账本删除、币种 CRUD、账户下级、余额校准、Beancount 导入到当前账本与批次撤销、修改交易（冲正 + 新建）。账芯与离线同步协议不变，迁移 015（无 `edit_key` / `supersedes`，改账不走版本链）。

### ⚠️ Breaking（两条破坏性变更，升级前必读）

- **导入端点语义反转**（0.6.0 S5）：
  - `POST /api/import/beancount` 默认 `target` 由「新建账本」反转为 **`target=current`（导入当前账本）**；导入到新账本须显式传 `target=new`。
  - `/api/import/*` **移出账本上下文豁免**：与业务端点同口径——必须带 `X-Ledger-Id`、校验成员身份、viewer 只读；不再回退硬编码账本。旧客户端不带头的导入请求会落到「该用户所属、未删、最小 id 账本」（R3）或被 403 拒绝。
- **交易权限收紧**（0.6.0 S6）：
  - 交易三签名（list / detail / trash）服务端按请求用户 + 角色计算，新增 `can_edit` / `can_restore` 字段（additive，omitempty）；回收站恢复对 viewer / 非成员拒绝（403），前端按钮随 `can_restore` 显隐。
  - 修改交易（`PATCH /api/transactions/{uuid}`）按 D-15 判定顺序：已冲正 409 `txn_already_reversed`（优先于角色）→ 期初 / 校准 / 冲正交易不可改 409 `txn_not_editable` → editor 仅可改**本人**创建的交易，其他一律 403 `txn_edit_forbidden`（`created_by` 为 NULL 的历史交易按 owner 兜底处理）。

### Added

- **账本删除**（S1）：`DELETE /api/ledgers/{id}`——成员门禁 → 禁删最后一个账本（`409 last_ledger`）→ `pre-ledger-delete` 一致性快照 → 单事务软删（迁移 015 的 `ledgers.deleted_at`）；有成员时 `409 ledger_has_members {member_count, members}`。
- **币种 CRUD**（S2）：`GET/POST /api/commodities` 与 `DELETE /api/commodities/{uuid}`；新建命中软删行恢复原行（表级 `UNIQUE(ledger_id,symbol)`，绝不 INSERT）；被引用删除 `409 commodity_in_use {accounts, postings, prices, is_default}`；本版不提供精度修改（D-06，precision 默认 2）。
- **账户增加下级**（S2，D-04）：`POST /api/accounts` 必须显式携带 `parent_uuid`（空串 = 根账户），**不传返回 400**；前端账户 / 分类表单同步。
- **余额校准**（S4）：`GET/POST /api/accounts/{uuid}/balance`——`?as_of_date=D` 查询日初累计（`date < D` 口径）与校准历史；`POST` 以 targets 生成普通 `*` 校准交易（描述「余额校准： 截至D日初」，独立列 `balance_date` / `balance_key`，不写 `opening_account_uuid` / tags，导出不输出 `balance` / `pad` 指令）；不平自动冲正旧校准再建新校准。
- **Beancount 导入 + 批次撤销**（S5）：`POST /api/import/beancount/preview`（只读预检：全量错误行号 / 冲突清单 / pad-balance 结构化累计 / 疑似重复提示）→ `POST /api/import/beancount`（单一大事务写入；`target=current` 同名账户复用 + 确定性幂等去重；`target=new` 同名自动加序号）→ `POST /api/import/beancount/undo?batch_id=`（按 `import_batch_id` 精确范围硬删本批交易 / 分录，撤销后孤儿账户 / 币种 / 价格一并清理，默认币种与仍被引用的实体保留）。
- **修改交易**（S6）：`PATCH /api/transactions/{uuid}` = **冲正 + 新建**（沿用 0.4 起的不可变语义，不原地改、无版本链）：单一大事务内冲正原交易（描述「冲正： 」前缀）→ 原交易 `op=update` → 新建修正交易（三笔 `sync_log`，不新增 op）；幂等兜底——编辑不落幂等键，重试命中已冲正判定返回 409。前端复用记一笔弹窗（RecordSheet 编辑态预填），详情页/列表页展示「已冲正 / 冲正」徽章，离线时明确提示「修改需联网」。
- **GET /api/ledgers 行级附加** `member_count` / `account_count` / `transaction_count`（P1-03，additive）。
- **账本上下文回退修正**（R3）：请求未带 `X-Ledger-Id` 时回退「该用户所属、未删、最小 id 账本」，不再硬编码 id=1。

### Changed

- 迁移至 **015_ledger_ops**：`ledgers` / `commodities` 增 `deleted_at`；`transactions` 增 `balance_date` / `balance_key` / `import_batch_id` + 两个部分索引（`idx_txn_balance_key` / `idx_txn_import_batch`）。
- 迁移至 **016_import_batch_manifest**：新增 `import_batch_entities(ledger_id, batch_id, entity_type, entity_uuid)` 清单表 + `(ledger_id,batch_id)` 索引与 `(batch_id,entity_type,entity_uuid)` 唯一索引。导入事务内为「本批新建（非复用）」的账户 / 币种 / 价格逐条登记，批次撤销改为按清单精确删，取代「撤销后零引用」的全账本扫描（0.6.0 未发布前 QA 回归发现的高危越界删除，见 Fixed）。016 之前的历史批次无清单行，撤销安全降级为只删交易与分录。导入结果 additive 新增 `new_prices`（本批实际新建价格行数）。
- 导入价格幂等：同一 `(ledger_id, commodity, currency, date, rate)` 已存在即跳过不重插（重复导入同一文件 prices 行数不变），计数如实。
- 账本列表响应对已删账本不可见；账本删除不写 `sync_log`、不轮换库世代 `instance_id`（删除的是账本，不是库）。

### Fixed（0.6.0 发布前 QA 第一轮回归修复，并入本条目）

- **【高危】批次撤销越界硬删既有实体**：原实现用「撤销后零引用」全账本扫描判定孤儿，且 postings 子查询未按 ledger 定界——种子账户无分录的账本上撤销会误删全部既有种子账户（QA 复现 `removed_accounts=35`），无期初账本上连默认币种也会被删，并以 `sync_log op=delete` 扩散到其他端。根治为迁移 016 manifest 方案：撤销只按清单精确删；仍被本批之外分录引用的实体（如后续批次按 name 复用的账户）保留不删、不写 delete 事件；引用检查 join transactions 按 ledger 定界、软删引用计入（与 `CommodityUsage` 保守口径一致）；默认币种额外兜底保护。
- **价格重复插行 + 撤销永不清理**：价格 INSERT 增加存在性幂等检查（重复导入同一文件 prices 行数不变）；本批新建价格进 manifest，撤销按清单删（`removed_prices` 等于本批实建数，不再依赖过保守的引用分析）。
- **软删币种并发恢复竞态误报 404**：`POST /api/commodities` 命中软删行后、恢复事务前被并发请求抢先恢复时，原实现返回 404；现回落为 409 `commodity_exists`（该币种实际已存在），404 只保留给「真不存在」。并发下无数据损坏（表级 UNIQUE 恒 1 行），仅修正错误码语义。
- **【QA 二轮发现】空批次撤销 404、价格与 manifest 行残留**：「幂等去重后零交易」的空批次（如文件 B 交易与 A 完全一致、仅价格行不同）撤销返回 404 `import_batch_not_found`，该批新建的价格行与其 manifest 清单行永久残留。批次定位改为「manifest 有行 OR 交易有行」：仅 manifest 有行即正常走撤销（manifest 实体按既有护栏精确删、`removed_transactions` / `removed_postings` 如实为 0、清 manifest 行）；两者皆空才是真不存在批次，维持 404。A 批次撤销不受影响。
- **【QA 二轮发现】注册默认账本 `default_commodity` 为 NULL**：首个注册用户 / 预设 owner 路径（同走 `svc.Register` → `CreateLedgerForOwner`）建出的默认账本不落默认币种，undo 的「默认币种兜底护栏」无兜底对象。现 `CreateLedgerForOwner` 写入 `'CNY'`（与前端建账固定值、`service/opening.go` 默认口径一致），`CreateLedger` 对空 `default_commodity` 同样归一化为 `'CNY'`（防 API 直调产生 NULL 账本）；显式传入的值不被覆盖。不新增迁移。

### Verified

- Go `build` / `vet` / `test ./...` 全绿（12 包）；`BEAN_CHECK_STRICT=1` 严格 bean-check 通过；迁移 015 幂等重演（rehearsal，源库指纹零改动）通过。
- Vitest **356/356 通过**（47 文件）；`vue-tsc` 零错误；es2015 产物 + es-check / compat 扫描通过。

## [0.5.1] - 2026-11-13

M7 前端全量重构收官后的首个补丁版本：Vue 3 SPA 取代 Flutter Web，旧功能不降级，账芯与后端协议不变。

### Added（M7 批 3~6 与 UI 补丁，2026-11-12~13）

- **管理与设置全量页面**（批 3，`ffd55fa`）：报表 / 成员 / 账本 / 设置 / 数据安全 / 会话 / 同步状态 / 导入 / 恢复共 9 页；注册开关、账本改名、成员角色、会话吊销全部接入。
- **M2 并入与库世代**（批 4，`bf17cdd` / `8ddb8bb`）：导入与恢复向导（只读预检 → 确认 → 执行）；迁移 014 `db_instance_id`，恢复成功后轮换世代，客户端据此清本地并全量重拉。
- **离线同步内核与 PWA**（批 5，`2516cfe` / `d7a2970`）：IndexedDB 原子写、死信分类、多标签页租约、指数退避；`public/sw.js` 只缓存应用壳，`/api/*` 与 `/legacy/*` 不拦截。
- **cutover 收口**（批 6，`d297318` / `c04588b` / `6b09b94`）：清退 Flutter 源码与构建链，Dockerfile 改 Node 构建，CI 增 `web-verify`，`LEDGER_AUTH_EXPOSE_TOKEN` 默认 `false`。
- **品牌图标与密码可见**（`30dd122`）：全站 PWA 图标 / favicon / 登录页换成豆子图标，`theme_color` 对齐 `#3459A5`；新增 `PasswordInput` 组件，登录、改密、成员重置共 5 处密码框支持眼睛切换。

### Added（M7 前端全量重构，批 0~2.5）

- **Vue 3 + Vite 纯 SPA 工程底座**（批 0，`c4ce399`）：`frontend/index.html` + `src/` + `public/` + `dist/`；`build.target: 'es2015'` + `@vitejs/plugin-legacy`（Safari >= 14）+ `es-check` 兼容门禁；`/api` dev proxy；31 端点手写 TS 类型与路由常量。
- **D-7 会话安全改造**：httpOnly Cookie 优先 / Bearer 兜底、`X-CSRF` 头、CORS 由 `*` 收敛为白名单回显 + `Allow-Credentials`；保留 `LEDGER_AUTH_COOKIE` / `LEDGER_AUTH_EXPOSE_TOKEN` 回退开关。
- **在线记账幂等 G-04**（批 1，`814627a` / `4feccaf`）：迁移 013 增 `transactions.client_request_id` + 部分唯一索引，冲突矩阵覆盖 201 / 200 / 两类 409；前端类型化 fetch 客户端含 401 single-flight、428 跳改密、`X-Ledger-Id` 强制断言。
- **账本主体与口径修正**（批 2 `e018cc0` / 批 2.5 `20fd5d8`）：流水 / 详情 / 回收站 / 账户 / 账户详情 / 分类 / 币种 / 改密 / 待邀请共 11 页；`core/Money` 定点金额、日历与筛选 query 化、CSV 导出、期初与关户守门；批 2.5 按 fava / beancount 双审计裁决对齐口径。
- **`dist/legacy/` 回滚产物**：Flutter 旧版以 `--base-href /legacy/` 重建后复制，配套 `build-legacy.sh` / `check-legacy.sh` 与 `web-*` 命令族。
  - （注：`/legacy/` 回滚通道已于批 6 后废弃，见 AGENTS.md §1；本条为历史发布记录，保留原文。）

### Changed（文档口径收口，2026-11-11）

> **时点快照**：本节记录 11-11 的决策与实测，已被 11-12 批 6（`c04588b`）覆盖。CI `web-verify` / `.nvmrc` 钉版 / `verify-version.sh` 改读 `frontend/package.json` 均已落地，Vitest 已增至 37 文件 301 用例，迁移至 014。**勿把下方「暂缓」当当前结论。**

- **按老板决策暂缓且本次未改动（11-11 时点）**：CI `web-verify` 门禁、`.nvmrc` / `.npmrc` 钉版、`package-lock.json` 在 Linux/WSL 重生成、`verify-version.sh` 改读 `frontend/package.json`。以上在当时均保持未完成状态，勿当当前现状。

> 实测（2026-11-11）：Vitest 22 文件 / 202 用例全过，`vue-tsc --noEmit` 零错误，`go vet` + `BEAN_CHECK_STRICT=1 go test ./...` 全绿；`frontend/src` 57 文件 / 14,067 行；迁移至 013。

---

## 历史归档（Flutter 时代，2026-11-04~06）

> **附录性质，非版本号段落**：以下条目属 **Flutter Web / M3 期**（源码 `*.dart`，提交 `010f9b5` 一带），**不属于 [0.5.1] 的 Vue 3 SPA 重构**，故从该版本中隔离出来、原文保留以免丢失历史。
> 按时间倒序恰好落在 `[0.5.1]`（11-13）与 `[0.5.0]`（11-03）之间；`scripts/verify-version.sh` 只匹配 `## [x.y.z]` 形态，本段不参与版本号解析。
> 注意此处的「批 4 / F-10」指 Flutter 改版第 4 批，与 M7 批 4（`bf17cdd` / `8ddb8bb`）是两条不同编号轴。

批 4 / F-10：前端改版收口（PC 增量 + 回归）。改版四批中的最后一批，全部为前端改动，后端与账芯零改动。

### Added

- **账本切换全局接入**：`widgets/ledger_switcher.dart` 提供底部面板（当前账本 ✓、角色、管理账本入口），`LedgerPill` 首次真正接进页面——此前组件已写好但无任何调用点，四个页面的「当前账本 ▾」形同虚设。
  - 账单 / 资产在渐变头内用白字 pill；报表 / 更多 / 流水在 AppBar 用 `light: true` 浅色 pill。
  - 切换链路复用既有机制（`AuthController.selectLedger` → `LedgerController.switchToLedger`），不新造协议。
- **PC 仪表盘改版（F-10）**：删除 0.4-B 的独立宽屏仪表盘，两端统一走「账单首页」，避免同一份数据维护两套视觉。
  - ≥1200 三栏：日历 / 净资产 + 资产概览 + 近 12 月趋势 / 快捷记账 + 最近交易；1024–1199 两栏；更窄纵向堆叠。
  - 原 PC 页的净资产卡、四宫格指标、趋势图并入右栏，功能不丢；资产/负债/权益分组收敛到「资产」页（侧边栏直达）。
- **流水页 PC 表格视图**：五列（日期 / 说明 / 账户·分类 / 标签 / 金额），日期与金额列点表头排序（同值稳定），行内保留冲正 / 已冲正徽章与记账人。
  - 用 `ListView.separated` 而非 `DataTable`：家庭账本动辄数千笔，`DataTable` 一次性构建全部行、无虚拟化。
- **流水页独立路由自带 Scaffold + AppBar**：新增 `embedded` 参数区分「shell 内容」与「Navigator.push 的独立页」。此前从账单 📋 / 账户详情进来是无 AppBar 的裸 Column（没有返回键，也无法切账本）。

### Added（M3 交易回收站）

- **回收站（M3）**：删除的交易不再「人间蒸发」，可逐条找回。底层不新增表——复用 002 引入的 `deleted_at`，此前软删数据一直在库里，只是没有任何入口能看见。
  - 新增 `GET /api/transactions/trash`（列表，按删除时间倒序）与 `POST /api/transactions/{uuid}/restore`（恢复）。
  - 恢复 = 清空 `deleted_at` + 写 `sync_log op=create`。**故意复用 create 而不是新增 `op=restore`**：客户端只认 create/delete/update/close 四种 op，复用 create 让旧客户端也能把交易拉回来，不引入协议版本分裂。
  - 恢复前校验引用账户：交易若引用了已关闭账户（0.4-A 起禁止记账引用关闭账户），直接拒绝并说明是哪个账户（用展示名「现金」而非 `Assets:Cash`），避免恢复出账本内不可再创建的脏数据。
  - 只读成员（viewer）可查看回收站（GET 放行），恢复被中间件以 403 拦截，无需额外判断。
  - 前端 `screens/transactions/trash_screen.dart`：流水页筛选栏新增回收站入口；列表展示说明/标签/日期/分录摘要/删除时间/记账人/金额，逐条「恢复」；恢复后立即同步一次，流水与余额同步刷新。
  - 回收站数据只来自服务端（删除时本地库已移除该条），因此离线时明确提示「需要联网」，而不是显示成空回收站。
  - `domain.Posting` 新增 `AccountDisplay`（展示名），与 `AccountName`（Beancount 全名）分开：导出/校验依赖全名，界面展示用展示名。

### Added（M3 强制改密）

- **强制改默认密码（M3）**：密码是「别人替我设的」时必须先改，否则业务接口一律 428。
  - 迁移 `010_force_password_change`：`users` 加 `must_change_password INTEGER NOT NULL DEFAULT 0`（默认 0——老库升级不会把早改过密码的人锁在改密页）。
  - 三条「系统代设密码」的路径置位：预设 owner（`LEDGER_OWNER_PASSWORD`）、owner/管理员重置成员密码、CLI `-reset-password`。用户自己改密后清除。
  - `authMiddleware` 新增闸门：置位期间只放行 `/api/auth/{me,logout,change-password,refresh}`，其余 `/api/` 返回 **428 Precondition Required**，body 带 `code: "password_change_required"` 供前端判别（不是笼统 403，避免与权限错误混淆）。
  - `Service.Authenticate` 由「返回 uid」改为返回 `SessionUser`（含强制改密标记）——该标记必须每个请求从库里读，管理员重置密码要立刻生效。
  - 登录 / `me` / 注册响应新增 `must_change_password`。
  - 前端：`AuthGate` 在强制状态下只渲染改密页（无返回键、右上「退出登录」），改密成功后自动进入主框架；设置页的改密入口行为不变（`forced=false`）。
  - 修一个由此暴露的问题：强制期间 `GET /api/ledgers` 被 428 挡掉，`isMember` 为 false，改密后若不补拉账本列表会被误判成「未加入任何账本」而跳到等待邀请页——改密成功后显式 `_loadLedgers()`。

### Added（M3 会话管理 + 登录限流）

- **登录设备与吊销（M3）**：新增 `GET /api/auth/sessions`、`DELETE /api/auth/sessions/{sid}`、`POST /api/auth/sessions/revoke-others`。
  - 迁移 `011_session_meta`：`sessions` 加 `user_agent` / `ip` / `last_seen_at`（都带常量默认值，SQLite 的 ADD COLUMN 不接受非常量默认）。
  - **对外只下发 SID（token 的 sha256 前 16 位）**，绝不下发 token 本身——这个页面即使泄露也拿不到可冒充登录的凭据。
  - 设备名由 UA 压成「Chrome · Windows」这类标签（不引第三方库）；回环 IP 显示为「本机」。
  - 「最近活跃」在中间件里打点，同 token 10 分钟内只写一次库（SQLite 单写者，每请求 UPDATE 会让请求互相排队）。
  - 前端设置页新增「登录设备」入口：列表 + 逐台吊销 + 「退出其他设备」，吊销当前设备等于退出登录。
  - 修正时区口径：`created_at` / `expires_at` 原本用服务器本地时间格式化，而 `last_seen_at` 用 SQLite 的 `datetime('now')`（UTC），同一行两列时区不一致，界面会显示「登录时间晚于最近活跃」。现在统一 UTC 存储，前端用 `formatServerTime` 转本地。
- **登录失败限流（M3）**：新增 `internal/ratelimit` 固定窗口计数器，`LoginFrom` 在凭证校验前先过限流。
  - 双维度计数：**账号维度** 5 次/15 分钟，**IP 维度阈值放宽 4 倍**——家里多台设备通常共用一个出口 IP，同阈值会让一个人的手误把全家锁在门外；脚本撞库仍会被 IP 维度拦住。
  - 超限返回 **429 + `Retry-After` 头 + `code: too_many_attempts` + `retry_after_seconds`**，文案直接写「请约 N 分钟后再试」。
  - 成功登录清零；只统计凭证失败，数据库错误不占用户额度。
  - 进程内实现（重启清零）：家庭内网场景够用，也避免为登录前置路径加表 + 每次失败写盘。
  - 参数化：`LEDGER_LOGIN_MAX_ATTEMPTS` / `LEDGER_LOGIN_WINDOW_MINUTES` / `LEDGER_LOGIN_LOCKOUT_MINUTES`，启动时校验。

### Fixed

- **日历每日金额恒为 0.00**：原实现把当日所有 postings 金额直接相加，而复式记账下借贷必然平衡、相加恒为零。改为按科目类型计算「收入 − 支出」，资产/负债/权益之间的转移不计入。`CalendarView` 新增 `accountTypes` 参数；不传时保持旧行为。
- **月度列表「当日合计」符号相反**：收入分录是贷方（负数）、支出是借方（正数），直接相加会让支出日显示为正（绿）。改为收入取正、支出取负。
- **窄屏（320~360）头部三栏金额换行**：`SummaryRow` 金额改用 `FittedBox(scaleDown)`，保证单行完整显示而不是断成两行撑高头部。
- **日历格金额被省略成「33…」**：同样改用等比缩小，窄格也能读出完整数字。
- **隐私开关未覆盖日历格**：金额隐私此前只作用于 AmountText / 头部 / 列表，日历格仍显示真实金额。新增 `CalendarView.hidden`。
- `flutter analyze` 两处存量告警清除：`analysis_options.yaml` 里 `deprecated_member_use` 不是 lint 规则（analyzer.errors 已忽略），删掉这条无效项；`test/widget_test.dart` 未使用的 material import。

### Changed

- PC 侧边栏与顶栏的 dashboard 文案「仪表盘」→「账单」，与移动端 Tab 统一。
- 空态文案去掉「点右下角」这类只在特定布局成立的指引，改为「点「记一笔」」「点「+」」。

## [0.5.0] - 2026-11-03

「敢上线」版本：补齐工程护栏、容器化与数据备份，让产品从「自己玩」变成「可以给家人开账号、数据丢了能救」。
本版不新增记账功能，只补可靠性底座。

### Added

- **导出兼容性强制校验（M0-a）**：新增 `BEAN_CHECK_STRICT` 环境变量，严格模式下找不到 `bean-check` 直接让测试失败。此前校验器缺失时测试会静默 skip，CI 里形成「假绿灯」——测试全绿但账芯兼容性从未被验证。
  - 抽出 `runBeanCheck` 统一校验入口，候选顺序：项目 `.venv`（Windows/POSIX）→ `python3` → `python` → `bean-check`。
  - 严格区分「校验器不可用」与「账本有错」：前者继续尝试下一候选，后者立即失败。
  - 新增 `TestExportArchiveBeanCheck`：**多文件目录导出首次纳入 bean-check 校验**（此前只有单文件路径被覆盖）。
  - 新增 `scripts/check-bean.sh`：确认校验器可用并用最小账本自检，CI 与本地共用。
- **前端静态托管（M0-b）**：Go 服务可直接托管 Flutter Web 产物，实现「一个进程 + 一个端口」开箱可用。
  - 新增 `LEDGER_WEB_ROOT`（默认 `./web`）；目录不存在时不阻断服务启动，仅提示未托管前端。
  - SPA 回退：无扩展名的未命中路径回退 `index.html`；带扩展名的静态资源缺失返回 404（避免浏览器把 HTML 当 JS 解析）。
  - 分级缓存：`index.html` / `flutter_bootstrap.js` / `manifest.json` 用 `no-cache`，`/assets/`、`/canvaskit/` 用 immutable 长缓存。
  - 安全：关闭目录列表、路径穿越防护（归一化 + 根目录归属双重校验）、`X-Content-Type-Options: nosniff`。
- **容器化（M0-c）**：新增三阶段 `Dockerfile`（Flutter builder → Go builder → alpine runtime），单镜像内含前端产物与 Go 静态二进制，非 root 用户运行，带 `HEALTHCHECK`。
  - 构建信息经 `-ldflags -X` 注入 `buildDate` / `buildHash` / `gitVersion`，启动日志首行打印，便于排障定位版本。
- **配置集中校验（M0-b/M1）**：`config.Validate()` 在启动时校验备份小时与保留份数范围，非法即快速失败。
- **版本号治理（M0-d）**：新增 `scripts/verify-version.sh`，校验 git tag / CHANGELOG / pubspec 三处一致；`frontend/pubspec.yaml` 版本由 `1.0.0+1` 修正为 `0.5.0+1`（此前与 CHANGELOG 长期漂移）。
- **构建与发布链路（M0-e）**：新增 `.github/workflows/docker-image.yml`（tag 触发，先校验后构建，双架构 `linux/amd64` + `linux/arm64` 推送 Docker Hub）、`docker-compose.yml`、`Makefile`。

### Added（M1 数据备份底座）

- **系统管理员角色（M1-a）**：迁移 `008_user_admin` 为 `users` 增加 `is_admin`；首个注册用户在事务内自动置为管理员；旧库升级时若不存在管理员，自动补选 id 最小的可用用户（`status<>'disabled'`）。备份属全库级操作（含全部账本与成员），必须与账本级 owner 区分，否则会出现「A 家庭 owner 下载到 B 家庭账本」的越权。
  - `/api/auth/me`、注册、登录响应新增 `is_admin`。
- **一致性快照引擎（M1-b）**：新增 `internal/backup` 包。
  - 使用 `VACUUM INTO`（参数化）生成快照，**禁止复制数据库文件**——WAL 模式下未 checkpoint 的数据驻留在 `-wal` 中，实测主库 188 KB / WAL 4.1 MB 时直接复制只得到 236/300 条交易，且不报错（形成"看起来有备份、实际数据不全"的假备份）。
  - 快照后强制 `PRAGMA integrity_check` 与五张核心表行数比对（快照不得多于主库）。
  - 生成 `manifest.json`（原子写：临时文件 + rename），记录体积、SHA256、行数、耗时、触发方式。
  - 额外为每个账本导出一份 `.beancount`（从快照库导出，保证严格一致；失败仅告警不影响备份成立）。
  - 互斥锁 + 30 秒超时：数据库连接池为 1，快照期间独占连接，异常时必须能被中断，避免全站阻塞。
- **定时调度与保留（M1-c）**：`Scheduler` 提供启动补跑（NAS 常关机，错过定时点是常态）与每日定时；`ApplyRetention` 按「最近 N 份每日 ∪ 最近 M 个月每月一份 ∪ 全部手动备份」清理，删除前逐个过文件名白名单，绝不使用通配符。
- **备份 API（M1-d）**：`GET /api/backup/list`、`GET /api/backup/download?name=`、`POST /api/backup/run`，全部要求系统管理员。
  - 下载做四层路径穿越防护（非空 / `filepath.Base` 全等 / 拒绝 `..` 与分隔符 / 白名单正则）+ `Join` 后目录归属二次确认，测试覆盖 10 种攻击写法。
  - 下载与手动备份写审计日志（操作人、文件名、IP）。
- **前端备份卡片（M1-e）**：设置页新增「数据备份」卡片，**仅管理员渲染**（非管理员不渲染而非置灰）；展示最近备份时间/份数/占用，支持立即备份、下载最新、展开全量列表、下载任意一份；错误映射为可读中文（401/403/409/503 分别对应不同文案）。
- **优雅停机**：`main.go` 改用 `http.Server` + `Shutdown`，收到 SIGINT/SIGTERM 后先停止接收新请求，再等待备份任务收尾（上限 15 秒）。

### Changed

- **鉴权范围收窄**：`authMiddleware` 由「白名单外的所有路径都要 token」改为「只对 `/api/` 前缀校验」。原实现会导致访问 `/`（前端入口）直接 401，静态托管无法工作；改后新增前端路由无需回来改白名单。
- 备份端点不解析 `X-Ledger-Id`、不校验账本成员身份（备份与具体账本无关），仅需登录态，管理员校验在 handler 内完成。
- `/api/` 下未注册路径在**已登录**时返回 404 JSON（未登录仍先返回 401，不泄露接口是否存在）。
- `newRouter` 签名新增 `webRoot` 参数；`handler.New` 新增 `engine` 参数；`server.New` 增加配置校验前置与备份引擎装配。
- 备份初始化失败不阻断启动：降级为「无备份模式」并在日志告警，备份端点返回 503。记账是核心功能，不能因备份目录不可用而全家无法记账。
- Dockerfile 运行阶段不再声明 `USER app`，改由入口脚本降权——只有入口阶段是 root，服务进程始终是 10001。

### Fixed

- **Docker 构建卡在 `flutter pub get --enforce-lockfile`（exit 65）**：`pubspec.lock` 由开发机 Flutter 3.38.9 生成，而镜像内为 3.35.1；`meta` / `vm_service` / `test_api` / `crypto` 属于随 SDK 捆绑的包，版本由 SDK 决定而非 pub 解析，两个 SDK 版本不同时 pub 必然要求调整这些包，`--enforce-lockfile` 遂直接判失败（日志表现为 "Would change 40 dependencies"）。
  改为「正常解析 + lockfile 漂移告警」：不因 SDK 微差阻断整个镜像构建，但一旦 lockfile 真被重新解析，构建日志会明确打印原因、影响与对齐方式，不静默放过。
- **bind mount 数据目录权限导致容器启动即失败**（`set WAL: unable to open database file (14)`）：镜像以非 root 用户（uid 10001）运行，而宿主机挂载目录通常由 docker/root 创建、属主不是 10001。SQLite 在 WAL 模式下除主库文件外还要在同目录创建 `-wal` / `-shm`，目录不可写即失败。
  - 新增 `docker-entrypoint.sh`：启动瞬间把数据目录属主修正为 10001，随即用 `su-exec` 降权执行，最终服务进程（PID 1）仍是非 root。**部署方不再需要手工 `chown`**。
  - 需要「全程非 root」时，在 compose 指定 `user: "10001:10001"`，入口脚本检测到非 root 会跳过修正直接执行。
  - 属主已正确则跳过递归 chown，避免每次启动都全量遍历数据目录；修正失败（只读挂载 / ACL）只告警不阻断。
  - 注：预置一个空 db 文件并不能绕过该问题——文件存在只解决一半，目录可写才是根因。
- **数据库不可写时的报错无法指导操作**：原样只有一句 `set WAL: unable to open database file (14)`，使用者无从下手。现在会附带排查建议：目录可写性要求、WAL 需要同目录可写、只读挂载、NAS 的 ACL 权限，并直接给出 `chown 10001:10001 <目录>` 命令。
- **反向代理下 API 请求全部指向 localhost:8080**：`kDefaultApiBase` 硬编码 `http://localhost:8080` 并在构建时编译进 JS。通过反向代理 / 域名 / 其他设备访问时，页面 JS 发的 API 请求指向的是「访问者自己电脑的 8080」——表现为 NAS 本机一切正常，换设备或走域名后 API 全部失败（HTTPS 下还会被浏览器按混合内容直接拦截）。改为默认**同域相对路径**（`String.fromEnvironment('API_BASE')`，默认空串）：前端与 API 同端口部署（Go 托管前端）时反代、直连、换端口、HTTPS 均零配置；本地开发与前后端分离部署通过 `--dart-define=API_BASE=...` 注入。

### 已知限制

- `POST /api/transactions`（REST 在线记账）的请求结构**不支持 `tags`**，且 handler 使用 `DisallowUnknownFields`，携带 `tags` 会直接 400。标签目前仅支持离线 `POST /api/sync/push` 路径。两条写入路径能力不对等，待后续版本统一。

## [0.4.0] - 2026-08-20

### Added

- **删除语义升级为 Beancount close（0.4-A）**：账户「删除」从软删（`deleted_at` + 连带软删引用交易）改为置 `close_date` 关闭，**保留全部交易引用与历史余额**，与 Beancount `close` 指令对齐。
  - 迁移 `006_account_close_semantics`：旧库 `deleted_at IS NOT NULL` 的账户转写为 `close_date`（取前 10 字符日期）并清空 `deleted_at`；重建账户名唯一索引为账本内全局唯一（`UNIQUE(ledger_id, name)`，含已关闭账户）——关闭后账户名仍占用，不可重建同名（Beancount 实测不允许 close 后再 open 同名，报 duplicate open）。
  - `sync_log` 新增 `op=close`：`CloseAccount`（`internal/repository/transaction.go`）置 `close_date=date('now')`（满足 Beancount 日期格式）+ 写 `op=close`；幂等（已关闭/不存在返回 false）。
  - 同步协议：`SyncPull` 的 `op=close` 走 `loadEntity` 返回账户全量（含 `close_date`）；`SyncPush` 分拣顺序新增 `{OpClose, EntityAccount}`；`applyCloseEntity` 处理 `op=close`；旧客户端 `op=delete account` 向前兼容按 close 处理。
  - 账户列表 `GET /api/accounts` 新增 `?include_closed=1` 参数，默认仅返回未关闭账户（`close_date IS NULL`）；`AccountView` 增 `close_date` 字段。
  - 记账引用校验：`AccountIDByUUID` 加 `close_date IS NULL`，已关闭账户不可再被记账引用（在线 `account_id` 与离线 `account_uuid` 均禁止）。
  - 自然键合并：离线推送同名账户时，仅合并到**未关闭**的同名账户；若同名账户已关闭，不合并（走新建触发同名唯一约束冲突，符合「关闭后不可重建同名」语义）。
  - 导出器（`internal/export/beancount.go`）：`open`/`close` 指令改为按账户合并输出（open 紧跟其 close），更清晰；已关闭账户仍计入净资产与历史（Beancount close 不抹除历史）；导出通过 `bean-check`（退出码 0）。

### Changed

- **前端账户关闭交互**（`screens/accounts/accounts_screen.dart`）：账户行菜单「删除账户」改为「关闭账户」；确认弹窗文案改为「历史交易全部保留，余额历史照常计入；默认列表隐藏已关闭账户，可在『显示已关闭』中查看」。
- **前端「显示已关闭」开关**：账户页顶栏新增 Switch（仅当存在已关闭账户时显示），默认隐藏已关闭账户；已关闭账户行视觉降权（灰字 + 「已关闭 · 日期」副标题）。
- **前端记账选账户排除已关闭**：`record_dialog.dart` / `record_screen.dart` 选账户时过滤 `isClosed`，已关闭账户不可选入记账。
- **前端本地模型与同步**：`LocalAccount` 增 `closeDate` 字段 + `isClosed` getter；`LocalStore.applyChange` 新增 `op=close` 分支（更新账户 `close_date`，不删除账户与交易）；`SyncService.deleteAccount` → `closeAccount`（本地置 `close_date` + 入队 `op=close`，不再删引用交易）；`LedgerController.deleteAccount` → `closeAccount` + `toggleShowClosedAccounts`；`accountsOfType` 加 `includeClosed` 参数（默认 false）；`LedgerApi.deleteAccount` → `closeAccount`（DELETE URL 不变，语义改为 close）。
- `AccountRow`/`LocalAccountRow`（`widgets/common.dart`）新增 `dimmed` 参数用于已关闭账户视觉降权。

### Fixed

- **导出器 open/close 分离导致 close 后重建同名 duplicate open**：原导出器把所有 `open` 与所有 `close` 分别堆叠输出，close 后重建同名账户会触发 Beancount `duplicate open directive`。改为按账户合并输出（open 紧跟其 close）。同时确认 Beancount 不允许 close 后再 open 同名，账户名唯一索引改为全局唯一（关闭后不可重建同名），从根本上避免该场景。

### Added（0.4-C 账户增强）

- **分类拖拽排序（迁移 007）**：`accounts` 新增 `sort_order INTEGER DEFAULT 0`（幂等，记录 `schema_migrations`）；`GET /api/accounts` 的 `AccountView` 返回 `sort_order`；后端 `UpdateAccountSortOrder`（`internal/repository/account.go`）更新序位并写 `sync_log op=update`；同步协议新增 `op=update`（仅账户排序字段更新，无自然键合并，多端一致）。
- **前端排序链路**：`LocalAccount` 增 `sortOrder` 字段；`LocalStore.applyChange` 新增 `op=update` 分支（按 uuid 全量 upsert）；`SyncService.reorderAccounts` 本地按拖拽顺序写 `sort_order` + 逐条入队 `op=update` 并同步；`LedgerController.reorderAccounts` 透传；`reload()` 全局按「类型 → sort_order（子分类跟随父）→ name」稳定排序。
- **分类页拖拽（`screens/categories/categories_screen.dart`）**：`ReorderableListView` 长按拖拽重排 `Expenses`/`Income` 根分类（仅 `parent_uuid IS NULL`），拖完持久化，刷新后顺序保持。
- **默认账户（纯前端记忆，零后端改动）**：`LocalStore` 按账本隔离存默认账户映射（kind ∈ `expense`/`income`/`transferOut`/`transferIn` → uuid）；`LedgerController` 暴露 `defaultAccounts`/`setDefaultAccount`/`clearDefaultAccounts`；记一笔弹窗按交易类型预选默认账户、提交回写「上次选择」；账户行菜单「设为默认支出/收入账户」；设置页新增「默认账户」查看与「清除全部默认」。
- **账户详情页（`screens/accounts/account_detail_screen.dart`，新增）**：账户余额卡 + 该账户月度收支趋势（`TrendLineChart`）+ 最近交易预览 + 「查看全部流水 / 设为默认 / 关闭账户」入口；账户行点击改为进详情页（替代原直跳流水列表）。

### Changed（0.4-C 账户增强）

- 账户列表全局排序纳入 `sort_order`（同类型内升序，未设置回退按 name；子分类跟随其父根排序），`AccountsScreen`/`CategoriesScreen` 均按此展示。
- 账户行点击 → 账户详情页（原「查看流水」改为详情页内「查看全部流水」入口）；行菜单新增「账户详情」「设为默认支出/收入账户」。

## [0.3.0] - 2026-08-18

全端体验优化（分类 / 标签 / 图标 / 简化记账）第一阶段：账芯与数据层完成，核心交互弹窗落地。

### Added

- **分类体系（复用账户模型）**：`Expenses` / `Income` 类型账户通过 `parent_uuid` 表达二级/三级分类，不引入独立分类实体；新建账本 seed 默认二级分类（餐饮/食品/交通/购物…与薪资/奖金…）并带 icon/color。
- **账户视觉字段（迁移 004）**：`accounts` 新增 `icon` / `color` / `parent_uuid` / `sub_type`（TEXT，幂等、记录 `schema_migrations`）；贯穿 domain / repository / service / handler / sync 实体与导出引用；seed 账户补全 emoji 图标 + hex 颜色。
- **交易标签（迁移 005）**：`transactions` 新增 `tags`（JSON 数组字符串，如 `["餐饮","出差"]`）；贯穿 repository / service / handler / sync / 前端模型与同步层。
- **简化记一笔（核心交互）**：新增 `screens/record/record_dialog.dart`（PC 弹窗），支出/收入/转账分段切换 + 金额 + 分类(account)/账户 + 日期 + 标签 + 描述，自动生成标准复式 posting 并提交；保留「高级」双录入口。`AppShell` 在宽屏用 `RecordDialog`、窄屏用 `RecordScreen`。
- **账户/分类编辑弹窗**：新增 `screens/accounts/account_dialog.dart`，支持 emoji 图标选择、颜色面板、类型、父分类、名称、开户余额（自动生成 `Equity:Opening-Balances` 冲抵交易）。
- **分类页**：新增 `screens/categories/categories_screen.dart`，展示 Expenses/Income 二级/三级分类层级，支持新增三级分类。
- **账户页双 Tab**：`screens/accounts/accounts_screen.dart` 改为 `TabController`，Tab1「账户」、Tab2「分类」（接入 `CategoriesScreen`）。
- **图标组件**：新增 `widgets/account_icon.dart`，emoji 渲染于彩色圆角方块，无 icon 时按类型/名称派生默认图标与颜色。
- **前端模型/同步适配**：`LocalAccount` 增 `icon/color/parentUuid/subType`，`LocalTxn` 增 `tags`；`SyncService` / `LedgerController` 的建账户、建交易透传新字段。

### Changed

- **Beancount 标签导出改为元数据形式**：原计划的交易头行 `#tag1 #tag2` 语法仅允许 ASCII，中文标签会导致 `bean-check` 报语法错误。改为在交易头行之下写 `tags: "tag1 tag2"` 元数据行——保留中文且通过 `bean-check`（已用 `TestExportTags` 验证 `bean-check` 退出码 0）。代价是该标签不被 Beancount 识别为 `#tag` 查询键，但作为记账留档与兼容导出满足需求。见 PRD §3.4 设计权衡。
- `widgets/common.dart` 的 `todayStr()` 支持可选日期参数。

### Fixed

- **标签导出 `bean-check` 失败**：中文 `#餐饮` 触发 `unexpected HASH` 语法错误。根因为 Beancount `#tag` 词法不支持非 ASCII，已通过改用元数据形式修复（见 Changed）。

### Pending（后续迭代，见 PRD §8）

- 移动端底部三 Tab 导航 + 资产页 + 账单首页（日历/列表）。
- PC 总览卡片化（净资产/总资产/总负债/本月收支）+ 近 12 月趋势图。
- PC 交易流水筛选 + 日历视图。
- 标签页（按标签筛选交易列表与统计）。
- 报表图表化（分类占比/收支趋势/资产趋势）。

## [0.2.1] - 2026-08-14

### Fixed

- **成员管理页面 build 抛「BoxConstraints forces an infinite width」级联崩溃**：根因是 `ListView` 收到无限宽度约束（`relevant error-causing widget` 指向 `members_screen.dart` 的 `ListView`）。两处叠加：① `BoxConstraints(maxWidth: wide ? 900 : double.infinity)` 在移动端/窄窗口下传 `double.infinity`；② `AppCard` 的 `Container(width: double.infinity)` 转成 `BoxConstraints(minWidth: inf)`。修复：`wide==true` 才包 `Center > ConstrainedBox(maxWidth: 900)`，否则直接 `ListView`；抽出 `_buildList()`；`AppCard` 去掉 `width: double.infinity`；并删除 `_isOwner` getter（次要嫌疑，一并清除）。
- **CORS 中间件顺序错误导致前端「无响应 / 账号已注册」**（根因）：`newRouter` 原返回 `authMiddleware(svc, cors(mux))`，auth 在**外层**、cors 在**内层**。浏览器对带 `Authorization` / `X-Ledger-Id` 自定义头的请求（`me`/`listLedgers` 等非简单请求）会先发 `OPTIONS` 预检，预检请求无 token，被 authMiddleware 拦截返回 `401 未登录`，到不了 cors 的 OPTIONS 处理，浏览器因此拒绝发真实请求，前端表现为「无响应」。修复：改为 `cors(authMiddleware(svc, mux))`（cors 最外层，先吞掉 OPTIONS 预检返回 204），并在 `Access-Control-Allow-Headers` 补充 `X-Ledger-Id`。删除 `data/ledger.db*` 后重启服务、注册新用户即可正常进入应用。
- **前端 401 残留 token 导致 AwaitInviteScreen 死循环**（防御性兜底）：删除后端 `data/ledger.db*` 重启服务后，浏览器 localStorage 里的旧 token 触发 `me()` 抛 401，原 `init()` 仅 catch 异常未清 token → `loggedIn=true && _ledgers=[]` → 跳到「账号已注册」页面且无法回到登录页。修复 `auth_controller.init()`/`_run()` 在 `ApiException(401)` 时统一调 `_resetLocalAuth()` 清本地登录态；同时优化 `AwaitInviteScreen` 文案，对 username 为空场景提示「如果是刚清空了后端数据库，请返回登录后重新注册」。

## [0.2.0] - 2026-08-14

### Added

- **多账本隔离（P1-C1）**：`ledgers` 真正隔离，业务端点按 `X-Ledger-Id` 头解析账本上下文（缺失时回退默认账本 id=1，兼容旧客户端）。
  - 新增 `GET/POST /api/ledgers`（列本人账本 / 创建新账本，创建者成 owner）、`PATCH /api/ledgers/{id}`（账本改名 / 默认币种）。
  - 后端 service 层全部方法按 ledgerID 参数化，`domain.DefaultLedgerID` 不再被业务层硬编码。
  - 前端：登录后拉取账本列表并选定当前账本（localStorage 记住上次选择）；新增 `screens/settings/ledgers_screen.dart` 账本管理页（列表 / 切换 / 创建 / 改名）。
- **角色鉴权落地（P1-C2）**：业务端点区分 `viewer` 只读（非 GET 一律 403）、`editor` 可写、`owner` 可管理（成员 / 账本设置）。
- **多文件目录导出（新需求）**：新增 `GET /api/export/archive`，导出 zip 目录：
  - `main.bean`（title + commodity/price 声明 + include）
  - `accounts/{assets,liabilities,income,expenses,equity}.bean`（账户 open/close）
  - `date/{year}/{year}-{MM}.bean`（按月交易）+ `date/{year}/{year}.bean`（年度入口）
  - 解压后对 `main.bean` 跑 `bean-check` 校验通过。

### Changed

- 登录 / `me` 不再返回「默认账本角色」（role 恒空串），账本角色改由 `GET /api/ledgers` 按账本返回。
- `CreateLedgerForOwner` 去掉硬编码账本 id，改为 AUTOINCREMENT 分配并返回新 id。
- CORS 增加 `PATCH` 方法与 `X-Ledger-Id` 头。

### Fixed

- 「前端启动后总显示离线」：根因为后端进程未运行（非代码缺陷），启动后端即恢复。

## [0.1.0] - 2026-08-13

### Added

- **P0 垂直切片**：
  - 数据库 Schema（`schema.sql`）：users / ledgers / ledger_members / accounts / commodities / prices / transactions / postings，金额一律定点十进制。
  - Beancount 导出器（`internal/export`）：commodity / open / close / price / transaction 指令序列化，通过 `bean-check`。
  - Go REST 后端 + SQLite：账户、交易、余额、删除、导出。
- **P1-A 前端打磨与离线联调**：
  - 前端 MVVM 分层重构 + 响应式双布局（≥1024 PC 侧边栏 / <1024 移动底栏）。
  - PWA 外壳（manifest.json + Service Worker 注册）。
  - 离线记账端到端联调（IndexedDB 本地真相源 + 联网自动 pull/push）。
  - 冲正 UI（`LocalTxn.reversedOf`，新增反向交易不原地改）。
  - 余额 / 报表页（Decimal 精确计算，净资产按资产−负债）。
- **P1-B 后端增强**：
  - 删除语义（P1-B1）：账户/交易软删（`deleted_at`）+ `sync_log` 写 `op=delete`；删账户连带删引用交易；迁移 002（部分唯一索引 `(ledger_id,name) WHERE deleted_at IS NULL`）。
  - push 逐条提交（P1-B2）：单条失败不阻塞其余，响应 `{checkpoint, accepted, results[]}`。
  - 认证增强 + 成员管理（P1-B3）：`change-password` / `refresh` / owner 添加、改角色、移除、重置成员密码；注册语义改为「首个用户 owner，后续用户待邀请」。
  - 账户自然键合并：push 同名账户保留先到者并回传 `server_uuid`，前端两轮推送重映射本地 `loc-` uuid。
- 迁移框架（`internal/db/migrate.go`）：`schema_migrations` 记录已应用项，幂等可重入。

### Changed

- 后端项目化分层（`internal/{config,domain,db,repository,service,handler,server,auth,export}`），API 路径与 JSON 结构保持兼容。

### Fixed

- 修复成员管理返回结构兼容（`AddMember` 补回 `user_id` / `role`）。
- 修复旧库 seed owner 密码 `unset` 无法登录（迁移 002 置为初始密码）。

---
