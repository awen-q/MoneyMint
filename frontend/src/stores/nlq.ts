/**
 * 「问一问」状态层（Pinia，nlq P0）
 *
 * 职责边界：
 * - 触发判定 / 冷却阶梯 / 解析 / 编译全部走 `core/nlq` 纯函数，本 store 只做
 *   状态编排与取数（取数也只复用既有数据源：ledgerData 快照优先，
 *   缺口时 `GET /api/transactions?from=&to=`——不传 limit = 全量）；
 * - 域内禁止金额浮点运算：求和 / 比较只走 `core/Money`；
 * - 时间锚点：所有 action 都接受可选 `now`（默认 `new Date()`），测试显式注入；
 * - 一次前台会话最多 1 张卡：Pinia 内存 flag + sessionStorage 镜像
 *   （key 带 member_id；刷新页面镜像仍在，新开标签页是新会话）。
 *
 * 数据流：
 * - `App.vue onMounted → initSession(now)`：装载偏好、记录 lastOpenAt、
 *   评估回访型（回访不依赖账本数据，可立即判）；
 * - `NlQueryCard 挂载（账单页）→ evaluateAmbient(now)`：账本数据就绪后补评
 *   节律型（需要「当月 ≥1 笔支出」事实）；
 * - `ledgerData 保存成功路径（local-write）→ onTxSaved()`：行为型取数与判定；
 * - `runQuery / confirmQuery → 返回导航契约`，组件层负责 router.push('/stats')
 *   （store 不 import 路由，保持可测）。
 */
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'

import { transactionApi } from '@/api/client'
import type { TransactionView } from '@/api/types'
import { Money } from '@/core/Money'
import {
  compile,
  cooldownStatus,
  dayDiff,
  evaluateTrigger,
  loadPref,
  monthKeyOf,
  monthsWithin,
  parse,
  percentile90,
  recordDismiss,
  recordValidQuery,
  rhythmWindow,
  savePref,
  setTier,
  shiftMonths,
  toDayKey,
} from '@/core/nlq'
import type {
  NlCompileResult,
  NlPrefState,
  NlQuery,
  NlTier,
  PanelState,
  ParseResult,
  TriggerDecision,
} from '@/core/nlq'
import { useLedgerDataStore } from '@/stores/ledgerData'
import { usePeriodStore } from '@/stores/period'
import { useRecordSheetStore } from '@/stores/recordSheet'
import { useSessionStore } from '@/stores/session'

/** 保存交易解析失败时的轮询参数（reload 在途最多等 ~3s，超时静默放弃）。 */
const RESOLVE_POLL_INTERVAL_MS = 150
const RESOLVE_POLL_MAX = 20

/**
 * 查询完成契约（组件层据此**在当前页弹结果浮层**，不改变路由）。
 *
 * - `sheet`：高/中置信查询完成 → 打开 NlResultSheet（`compiled` 供浮层
 *   「在统计页看全部」次路径透传 query；主路径零 router.push）；
 * - `confirm`：中置信，等待确认条；
 * - `fallback`：低置信 / 未识别（零网络请求，只给推荐问法）。
 */
export type NlRunOutcome =
  | { action: 'sheet'; query: NlQuery; compiled: Extract<NlCompileResult, { ok: true }> }
  | { action: 'confirm' }
  | { action: 'fallback' }

/** 行为型取数的样本缓存条目（按交易 uuid 去重，便于同月追加合并）。 */
interface P90Sample {
  uuid: string
  amount: string
}

/** p90Cache：`{categoryL2}|{yyyy-MM}` → 币种 → uuid → 单笔金额（定点串）。 */
const p90Cache = new Map<string, Record<string, Record<string, string>>>()

/** 仅供单测复位会话级样本缓存（模块级单例跨测试用例共享；生产代码不得调用）。 */
export function resetNlqP90CacheForTest(): void {
  p90Cache.clear()
}

/** `Expenses:食品饮料:食品` → 二级前缀 `Expenses:食品饮料`。 */
function l2PrefixOf(account: string): string | null {
  if (!account.startsWith('Expenses:')) {
    return null
  }
  const parts = account.split(':')
  return parts.length >= 2 ? `${parts[0]}:${parts[1]}` : null
}

/** `YYYY-MM-DD` + 1 天（半开区间右端点）。 */
function nextDay(dayKey: string): string | null {
  const date = new Date(
    Number(dayKey.slice(0, 4)),
    Number(dayKey.slice(5, 7)) - 1,
    Number(dayKey.slice(8, 10)) + 1,
  )
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return toDayKey(date)
}

export const useNlqStore = defineStore('nlq', () => {
  const session = useSessionStore()

  // ---------- 状态 ----------
  /** 偏好状态（localStorage 按 member_id 持久化）。 */
  const pref = ref<NlPrefState>(loadPref('guest'))
  /** 偏好已装载的成员 id（切换成员时自动重载）。 */
  let loadedFor: string | null = null
  /** 会话卡（null = 无卡）。 */
  const sessionCard = ref<TriggerDecision | null>(null)
  /** 一次会话最多一张的内存 flag。 */
  const sessionCardShown = ref(false)
  /** 输入面板状态机。 */
  const panelState = ref<PanelState>('hidden')
  /** 最近一次解析结果（确认条 / 降级卡片数据源）。 */
  const parseResult = ref<ParseResult | null>(null)
  /** 最近一次提交的原文（观测用）。 */
  const lastQueryText = ref('')
  /** 最近一次注入的 now（冷却提示等展示态的锚点）。 */
  const lastNow = ref<Date | null>(null)
  /** 本次会话的回访间隔依据（上次打开 → 本次打开的天数）。 */
  const daysSinceOpen = ref<number | null>(null)
  /** 行为型去重：最近一次已处理的新建结果引用（notifyChanged 不换引用）。 */
  let lastSeenSaved: unknown = null

  const memberId = computed<string>(() => {
    const id = session.user?.id
    return typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : 'guest'
  })

  /** 当前档位（组件层只读别名）。 */
  const tier = computed<NlTier>(() => pref.value.tier)

  /** 冷却状态（以最近注入的 now 为锚；尚未注入时为 null）。 */
  const cooldownInfo = computed<ReturnType<typeof cooldownStatus> | null>(() => {
    const now = lastNow.value
    return now === null ? null : cooldownStatus(pref.value, toDayKey(now), pref.value.tier)
  })

  /** 「可去设置关闭」提示（累计 5 次静默期）。 */
  const cooldownHint = computed<boolean>(() => cooldownInfo.value?.showOffHint === true)

  // ---------- 偏好装载 ----------

  function readSessionMirror(id: string): string | null {
    try {
      if (typeof sessionStorage === 'undefined') {
        return null
      }
      return sessionStorage.getItem(`fambean.nlquery.session.${id}`)
    } catch {
      return null
    }
  }

  function writeSessionMirror(): void {
    try {
      if (typeof sessionStorage === 'undefined') {
        return
      }
      sessionStorage.setItem(`fambean.nlquery.session.${memberId.value}`, '1')
    } catch {
      // 隐私模式：镜像失败只影响「刷新后不再出卡」，内存 flag 仍兜底本会话。
    }
  }

  /** 装载当前成员偏好（切换成员 / 首次访问时重载并复位会话卡状态）。 */
  function ensurePrefLoaded(): void {
    const id = memberId.value
    if (loadedFor === id) {
      return
    }
    loadedFor = id
    pref.value = loadPref(id)
    sessionCard.value = null
    sessionCardShown.value = readSessionMirror(id) === '1'
    panelState.value = 'hidden'
    parseResult.value = null
  }

  function persistPref(): void {
    savePref(memberId.value, pref.value)
  }

  // ---------- 触发编排 ----------

  /** 当月账本是否有 ≥1 笔支出（Expenses 分录存在即真，不做金额运算）。 */
  function hasMonthExpense(monthPrefix: string): boolean {
    const ledger = useLedgerDataStore()
    for (const txn of ledger.txns) {
      if (!txn.date.startsWith(monthPrefix)) {
        continue
      }
      for (const posting of txn.postings) {
        if (posting.account.startsWith('Expenses:')) {
          return true
        }
      }
    }
    return false
  }

  /** 出卡：置状态 + 写会话镜像 + 按类型记录展示日（每日 / 窗口上限依据）。 */
  function showCard(decision: TriggerDecision, now: Date): void {
    sessionCard.value = decision
    sessionCardShown.value = true
    writeSessionMirror()
    panelState.value = 'card'
    const today = toDayKey(now)
    if (decision.type === 'rhythm') {
      pref.value = {
        ...pref.value,
        lastRhythmShownAt: today,
        lastRhythmWindowKey: rhythmWindow(now).windowKey,
      }
      persistPref()
    } else if (decision.type === 'return') {
      pref.value = { ...pref.value, lastReturnShownAt: today }
      persistPref()
    }
  }

  /** 组装触发上下文（事实注入点，节律 / 回访 / 行为按需给）。 */
  function buildContext(
    now: Date,
    facts: {
      behavior?: Parameters<typeof evaluateTrigger>[0]['behavior']
      withRhythm?: boolean
      withReturn?: boolean
    },
  ): Parameters<typeof evaluateTrigger>[0] {
    const today = toDayKey(now)
    const windowKey = rhythmWindow(now).windowKey
    return {
      now,
      tier: pref.value.tier,
      sessionCardShown: sessionCardShown.value,
      currentCardType: sessionCard.value?.type ?? null,
      currentPanel: panelState.value,
      behavior: facts.behavior ?? null,
      rhythm:
        facts.withRhythm === true
          ? {
              inWindow: rhythmWindow(now).inWindow,
              hasMonthExpense: hasMonthExpense(today.slice(0, 7)),
            }
          : null,
      returnFacts:
        facts.withReturn === true ? { daysSinceOpen: daysSinceOpen.value } : null,
      shownToday: {
        rhythm: pref.value.lastRhythmShownAt === today,
        return: pref.value.lastReturnShownAt === today,
      },
      shownThisWindow: pref.value.lastRhythmWindowKey === windowKey,
      cooldown: cooldownStatus(pref.value, today, pref.value.tier),
    }
  }

  /**
   * 会话初始化（App.vue onMounted）：装载偏好、记录打开日、评估回访型。
   *
   * 回访型只依赖「距上次打开天数」，不依赖账本数据，可在挂载时立即判定；
   * 节律型需要当月支出事实，由 `evaluateAmbient`（账单页数据就绪后）补评。
   */
  function initSession(now: Date): void {
    ensurePrefLoaded()
    lastNow.value = now
    const today = toDayKey(now)
    const previous = pref.value.lastOpenAt
    daysSinceOpen.value = previous === null ? null : dayDiff(previous, today)
    // lastOpenAt 无论如何都推进到本次打开（回访间隔按「上次打开」计）。
    pref.value = { ...pref.value, lastOpenAt: today }
    persistPref()
    const decision = evaluateTrigger(buildContext(now, { withReturn: true }))
    if (decision !== null) {
      showCard(decision, now)
    }
  }

  /**
   * 环境触发补评（账单页数据就绪后）：节律型 + 回访型。
   *
   * 幂等：会话已出卡时 evaluateTrigger 恒 null，不会重复出卡。
   */
  function evaluateAmbient(now: Date): void {
    ensurePrefLoaded()
    lastNow.value = now
    if (pref.value.tier === 'off') {
      return
    }
    const decision = evaluateTrigger(
      buildContext(now, { withRhythm: true, withReturn: true }),
    )
    if (decision !== null) {
      showCard(decision, now)
    }
  }

  // ---------- 行为型取数 ----------

  /** 等待快照包含本次保存的交易（reload 在途轮询；超时静默放弃）。 */
  async function resolveSavedTxn(uuid: string): Promise<TransactionView | null> {
    const ledger = useLedgerDataStore()
    for (let i = 0; i < RESOLVE_POLL_MAX; i += 1) {
      for (const txn of ledger.txns) {
        if (txn.uuid === uuid) {
          return txn
        }
      }
      if (i < RESOLVE_POLL_MAX - 1) {
        await new Promise((resolve) => setTimeout(resolve, RESOLVE_POLL_INTERVAL_MS))
      }
    }
    return null
  }

  /** 窗口月份是否全部在本地快照（fullReady 视为全覆盖）。 */
  function windowCovered(from: string, to: string): boolean {
    const ledger = useLedgerDataStore()
    if (ledger.fullReady) {
      return true
    }
    // 只走 store 公开接口（hasMonthWindow），不触碰其内部状态。
    const needed = monthsWithin(from, to)
    for (const month of needed) {
      if (!ledger.hasMonthWindow(month)) {
        return false
      }
    }
    return true
  }

  /** 逐交易聚合某 (二级前缀, 币种) 的单笔金额：`[from, to)` 内，含分录级求和。 */
  function sumByTxn(
    txns: readonly TransactionView[],
    prefix: string,
    commodity: string,
    from: string,
    to: string,
  ): P90Sample[] {
    const totals = new Map<string, Money>()
    for (const txn of txns) {
      if (!(txn.date >= from && txn.date < to)) {
        continue
      }
      for (const posting of txn.postings) {
        if (!posting.account.startsWith(prefix) || posting.commodity !== commodity) {
          continue
        }
        let value: Money
        try {
          value = Money.from(posting.amount)
        } catch {
          continue
        }
        const previous = totals.get(txn.uuid)
        totals.set(txn.uuid, previous === undefined ? value : previous.plus(value))
      }
    }
    const out: P90Sample[] = []
    for (const [uuid, total] of totals) {
      out.push({ uuid, amount: total.toString() })
    }
    return out
  }

  /**
   * 取近 3 个月单笔样本（ledgerData 快照优先，缺口走全量接口），
   * 并入/覆盖会话级 p90Cache（同月再次保存时增量合并不重拉）。
   */
  async function collectSamples(
    prefix: string,
    commodity: string,
    anchorDate: string,
  ): Promise<string[]> {
    const fromKey = shiftMonths(anchorDate, -3)
    const toKey = nextDay(anchorDate)
    if (fromKey === null || toKey === null) {
      return []
    }
    const cacheKey = `${prefix}|${monthKeyOf(anchorDate)}`
    const fresh = windowCovered(fromKey, toKey)
      ? sumByTxn(useLedgerDataStore().txns, prefix, commodity, fromKey, toKey)
      : sumByTxn(
          (await transactionApi.listPage({ from: fromKey, to: toKey })).transactions ?? [],
          prefix,
          commodity,
          fromKey,
          toKey,
        )

    let bucket = p90Cache.get(cacheKey)
    if (bucket === undefined) {
      bucket = {}
      p90Cache.set(cacheKey, bucket)
    }
    const byUuid = bucket[commodity] ?? {}
    for (const sample of fresh) {
      byUuid[sample.uuid] = sample.amount
    }
    bucket[commodity] = byUuid
    return Object.keys(byUuid).map((uuid) => byUuid[uuid])
  }

  /** 分类展示名：账户表 display_name 优先，退二级名，退前缀尾段。 */
  function categoryLabelOf(prefix: string): string {
    const ledger = useLedgerDataStore()
    for (const account of ledger.accounts) {
      if (account.name === prefix) {
        return account.display_name !== undefined && account.display_name !== ''
          ? account.display_name
          : prefix.split(':').pop() ?? prefix
      }
    }
    return prefix.split(':').pop() ?? prefix
  }

  /** 从已保存交易提炼行为型事实（选金额最大的 Expenses 二级桶为本笔分类）。 */
  async function buildBehaviorFacts(
    txn: TransactionView,
  ): Promise<Parameters<typeof evaluateTrigger>[0]['behavior']> {
    // 分录按 (二级前缀, 币种) 桶汇总，取金额最大桶。
    const buckets = new Map<string, { prefix: string; commodity: string; total: Money }>()
    for (const posting of txn.postings) {
      const prefix = l2PrefixOf(posting.account)
      if (prefix === null) {
        continue
      }
      let value: Money
      try {
        value = Money.from(posting.amount)
      } catch {
        continue
      }
      const key = `${prefix}|${posting.commodity}`
      const previous = buckets.get(key)
      if (previous === undefined) {
        buckets.set(key, { prefix, commodity: posting.commodity, total: value })
      } else {
        buckets.set(key, { ...previous, total: previous.total.plus(value) })
      }
    }
    let picked: { prefix: string; commodity: string; total: Money } | null = null
    for (const bucket of buckets.values()) {
      if (
        picked === null ||
        bucket.total.minus(picked.total).isNegative() === false
      ) {
        picked = bucket
      }
    }
    if (picked === null || picked.total.isZero() || picked.total.isNegative()) {
      return null
    }

    const samples = await collectSamples(picked.prefix, picked.commodity, txn.date)
    const p90 = percentile90(samples)
    // 仅记账人本人触发：created_by_name 与当前用户名 / 显示名比对；
    // 本地新建（pending）名字为空串，按本人处理。
    const user = session.user
    const isSelf =
      txn.created_by_name === '' ||
      (user !== null &&
        (txn.created_by_name === user.username ||
          txn.created_by_name === (user.display_name ?? '')))

    return {
      savedAmount: picked.total.toString(),
      categoryPrefix: picked.prefix,
      categoryLabel: categoryLabelOf(picked.prefix),
      p90,
      sampleCount: samples.length,
      isSelfRecorded: isSelf,
    }
  }

  /**
   * 记账保存成功钩子（ledgerData local-write 路径调用）。
   *
   * - 同一 `lastSaved` 引用（编辑保存 notifyChanged）不重复处理；
   * - 解析 / 取数失败一律静默（触发失败不能影响记账主流程）；
   * - 行为型可抢占默认卡态的节律 / 回访卡（evaluateTrigger 内判定）；
   * - `now` 可注入（测试用；生产路径取当前时间）。
   */
  async function onTxSaved(now: Date = new Date()): Promise<void> {
    ensurePrefLoaded()
    if (pref.value.tier === 'off') {
      return
    }
    const sheet = useRecordSheetStore()
    const saved = sheet.lastSaved
    if (saved === null || saved === lastSeenSaved) {
      return
    }
    lastSeenSaved = saved
    const txn = await resolveSavedTxn(saved.uuid)
    if (txn === null) {
      return
    }
    const facts = await buildBehaviorFacts(txn)
    if (facts === null) {
      return
    }
    lastNow.value = now
    const decision = evaluateTrigger(buildContext(now, { behavior: facts }))
    if (decision !== null) {
      showCard(decision, now)
    }
  }

  // ---------- 卡片交互 ----------

  /** 点开卡片 → 输入面板。 */
  function openCard(): void {
    panelState.value = 'input'
  }

  /** 划掉：本会话不再出第二张；off 档不累积划掉计数。 */
  function dismiss(now: Date = new Date()): void {
    ensurePrefLoaded()
    lastNow.value = now
    sessionCard.value = null
    panelState.value = 'hidden'
    if (pref.value.tier !== 'off') {
      // 合并写入：recordDismiss 只返回冷却三字段，直接赋值会丢 tier 等状态。
      pref.value = { ...pref.value, ...recordDismiss(pref.value, toDayKey(now)) }
      persistPref()
    }
  }

  /** 收起输入面板回默认卡态（无卡则隐藏）。 */
  function cancelExpand(): void {
    parseResult.value = null
    panelState.value = sessionCard.value !== null ? 'card' : 'hidden'
  }

  /**
   * 结果浮层关闭后恢复提问入口（同一账户页可继续问第二个问题）。
   *
   * 背景：查询完成会把面板置 hidden（卡片不再渲染），若不恢复，用户问完一次
   * 就再也没有「问问账」入口，只能刷新页面。恢复规则：有会话卡回默认卡态
   * （同一张卡，不是第二张）；无卡回输入面板（常驻主动入口）。
   * off 档不恢复 —— 「不用提醒」只留统计页细条那类主动入口。
   */
  function reopenEntry(): void {
    if (pref.value.tier === 'off') {
      return
    }
    panelState.value = sessionCard.value !== null ? 'card' : 'input'
  }

  /** 确认条 [修改] → 回输入面板改写。 */
  function editQuery(): void {
    parseResult.value = null
    panelState.value = 'input'
  }

  // ---------- 查询链路 ----------

  /**
   * 提交查询：三档置信度门禁。
   *
   * - high：编译成功即返回 `sheet` 契约（组件在当前页弹结果浮层，不改路由），
   *   并记一次有效查询（划掉计数清零——「点开卡片并完成一次有效查询」）；
   * - mid：进确认条，等 `confirmQuery`；
   * - low / none：进降级态（推荐问法，零网络请求）。
   */
  function runQuery(text: string, now: Date = new Date()): NlRunOutcome {
    ensurePrefLoaded()
    lastNow.value = now
    lastQueryText.value = text
    const result = parse(text, now)
    parseResult.value = result
    if (result.tier === 'high' && result.query !== null) {
      return finishQuery(result.query, now)
    }
    if (result.tier === 'mid') {
      panelState.value = 'confirm'
      return { action: 'confirm' }
    }
    panelState.value = 'fallback'
    return { action: 'fallback' }
  }

  /** 确认条 [确认执行]：mid 档确认后同样弹结果浮层（不改路由）。 */
  function confirmQuery(now: Date = new Date()): NlRunOutcome {
    ensurePrefLoaded()
    lastNow.value = now
    const result = parseResult.value
    if (result === null || result.tier !== 'mid' || result.query === null) {
      panelState.value = 'fallback'
      return { action: 'fallback' }
    }
    return finishQuery(result.query, now)
  }

  /** 编译 + 记有效查询 + 收面板；编译失败按降级处理（不发请求）。 */
  function finishQuery(query: NlQuery, now: Date): NlRunOutcome {
    const period = usePeriodStore()
    const compiled = compile(query, period.commodity)
    if (!compiled.ok) {
      panelState.value = 'fallback'
      return { action: 'fallback' }
    }
    // 有效查询：划掉计数清零（点开卡片并完成一次有效查询 → 回默认档行为）。
    pref.value = { ...pref.value, ...recordValidQuery(pref.value, toDayKey(now)) }
    persistPref()
    panelState.value = 'hidden'
    parseResult.value = null
    return { action: 'sheet', query, compiled }
  }

  /** 换档（设置页单选）：off 即全关（隐藏卡片，只留主动入口）。 */
  function setNlTier(next: NlTier): void {
    ensurePrefLoaded()
    pref.value = setTier(pref.value, next)
    persistPref()
    if (next === 'off') {
      sessionCard.value = null
      panelState.value = 'hidden'
    }
  }

  /** 刷新时间锚点（设置页等无卡场景读取静默期状态用）。 */
  function refreshNow(now: Date): void {
    ensurePrefLoaded()
    lastNow.value = now
  }

  // 成员切换（登录 / 换账号）自动重载偏好并复位会话态。
  watch(memberId, () => {
    ensurePrefLoaded()
  })

  return {
    pref,
    memberId,
    tier,
    sessionCard,
    sessionCardShown,
    panelState,
    parseResult,
    lastQueryText,
    cooldownInfo,
    cooldownHint,
    initSession,
    evaluateAmbient,
    onTxSaved,
    openCard,
    dismiss,
    cancelExpand,
    reopenEntry,
    editQuery,
    runQuery,
    confirmQuery,
    setNlTier,
    refreshNow,
  }
})
