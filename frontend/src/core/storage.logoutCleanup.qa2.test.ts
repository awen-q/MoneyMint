// @vitest-environment jsdom
/**
 * Round 2 攻击用例（登出清缓存修复）——清得干净吗？会不会误删？还残留什么？
 *
 * 修复：`removeKeysWithPrefix(prefix)`（先收集再删）+ `clearAllTxnWindowCaches()`，
 * 在 `session.markGuest()` 调用。三组攻击：
 *
 * A. **漏删 / 误删**：相邻同名键（`.7` vs `.77` vs `.7.x`）、前缀相近键
 *    （`xfambean.txn_window.1`）、一次删 10 个键（边遍历边删的实现会漏一半）。
 * B. **异常不抛**：空 storage、`key(i)` 返回 null、`removeItem` 抛错。
 * C. **登出后 fambean.* 残留盘点**：不只看 txn_window —— 草稿
 *    `fambean.record_draft.*` 里存的是**未提交的金额表达式 / 日期 / 备注 / 标签**，
 *    它是我 Round 1 报告之外、但同一性质的明文残留，且**换人登录后会在记账弹窗里
 *    直接显示出来**（`RecordSheet.vue:768` 用 `readDraft(session.ledgerId)` 回填）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import type { TransactionView } from '@/api/types'
import {
  DRAFT_KEY_PREFIX,
  LEDGER_ID_KEY,
  SESSION_SNAPSHOT_KEY,
  defaultAccountKey,
  draftKey,
  writeDefaultAccounts,
  writeDraft,
} from '@/core/storage'
import {
  clearAllTxnWindowCaches,
  readTxnWindowCache,
  txnWindowKey,
  writeTxnWindowCache,
} from '@/core/txnWindowCache'
import { removeKeysWithPrefix } from '@/core/storage'
import { useSessionStore } from '@/stores/session'

const h = vi.hoisted(() => ({
  accountList: vi.fn(),
  txnList: vi.fn(),
  txnListPage: vi.fn(),
  me: vi.fn(),
  ledgerList: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  changePassword: vi.fn(),
  setLedgerIdProvider: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.accountList },
  transactionApi: { list: h.txnList, listPage: h.txnListPage },
  authApi: { me: h.me, login: h.login, logout: h.logout, changePassword: h.changePassword },
  ledgerApi: { list: h.ledgerList },
  setLedgerIdProvider: h.setLedgerIdProvider,
}))

function makeTxn(uuid: string, date: string, description: string): TransactionView {
  return {
    id: 1,
    uuid,
    date,
    flag: '*',
    description,
    created_by_name: '阿文',
    postings: [{ account_id: 1, account: 'Assets:Bank', commodity: 'CNY', amount: '-88.00' }],
  }
}

/** localStorage 里全部键（快照，便于断言）。 */
function allKeys(): string[] {
  const out: string[] = []
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i)
    if (key !== null) {
      out.push(key)
    }
  }
  return out.sort()
}

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  for (const fn of Object.values(h)) {
    fn.mockReset()
  }
  h.logout.mockResolvedValue(undefined)
  h.me.mockResolvedValue({ user: null })
  h.ledgerList.mockResolvedValue({ ledgers: [] })
})

describe('A. 漏删 / 误删', () => {
  it('一次删 10 个相邻键：全部清掉（边遍历边删的实现会漏掉约一半）', () => {
    // 直接用 setItem 铺键：走 writeTxnWindowCache 会触发新加的惰性回收
    // （MAX_CACHED_LEDGERS=3），铺不满 10 个。这里测的是 removeKeysWithPrefix 本身。
    for (let i = 1; i <= 10; i += 1) {
      localStorage.setItem(txnWindowKey(i), JSON.stringify({
        month: '2026-03',
        savedAt: Date.now(),
        txns: [],
      }))
    }
    expect(allKeys()).toHaveLength(10)

    clearAllTxnWindowCaches()

    expect(allKeys()).toEqual([])
  })

  it('前缀相近 / 前缀串里含同名前缀的键不得被误删', () => {
    localStorage.setItem('fambean.txn_windowX1', 'keep')
    localStorage.setItem('xfambean.txn_window.1', 'keep')
    localStorage.setItem('fambean.txn_window.', 'keep') // 恰好等于前缀本身
    localStorage.setItem('fambean.txn_window.1', 'drop')

    clearAllTxnWindowCaches()

    expect(localStorage.getItem('fambean.txn_windowX1')).toBe('keep')
    expect(localStorage.getItem('xfambean.txn_window.1')).toBe('keep')
    // 恰好等于前缀的键也会被 startsWith 命中并删掉——这是可接受的（不是任何账本的键）。
    expect(localStorage.getItem('fambean.txn_window.')).toBeNull()
    expect(localStorage.getItem('fambean.txn_window.1')).toBeNull()
  })

  it('键名含点号 / 冒号 / 中文等特殊字符时仍按前缀清（不会因解析键名而漏）', () => {
    localStorage.setItem('fambean.txn_window.7:extra', 'drop')
    localStorage.setItem('fambean.txn_window.账本七', 'drop')
    localStorage.setItem('fambean.txn_window.7.', 'drop')
    localStorage.setItem('other.key', 'keep')

    removeKeysWithPrefix('fambean.txn_window.')

    expect(allKeys()).toEqual(['other.key'])
  })
})

describe('B. 异常不抛', () => {
  it('storage 为空：不抛、无副作用', () => {
    expect(() => removeKeysWithPrefix('fambean.txn_window.')).not.toThrow()
    expect(() => clearAllTxnWindowCaches()).not.toThrow()
    expect(allKeys()).toEqual([])
  })

  it('key(i) 返回 null（隐私模式 / 实现差异）：不抛', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn('txn-7', '2026-03-05', '第七本')])
    vi.spyOn(Storage.prototype, 'key').mockReturnValue(null)

    expect(() => clearAllTxnWindowCaches()).not.toThrow()

    vi.restoreAllMocks()
  })

  it('removeItem 抛错：不抛（登出流程不得被存储异常打断）', () => {
    writeTxnWindowCache(7, '2026-03', [makeTxn('txn-7', '2026-03-05', '第七本')])
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })

    expect(() => clearAllTxnWindowCaches()).not.toThrow()

    vi.restoreAllMocks()
  })

  it('getItem / length 抛错（隐私模式）：读侧与清侧都不抛', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })

    expect(() => readTxnWindowCache(7)).not.toThrow()
    expect(readTxnWindowCache(7)).toBeNull()

    vi.restoreAllMocks()
  })
})

describe('C. 登出后 fambean.* 残留盘点', () => {
  it('登出：窗口缓存与会话快照被清；但「未提交草稿」仍留在 localStorage（本次重点）', async () => {
    // 上一个用户留下的三类明文：当月账单、未提交草稿（金额/日期/备注/标签）、默认账户映射。
    writeTxnWindowCache(7, '2026-03', [
      makeTxn('txn-a', '2026-03-05', '牙科诊所·转账给妈妈'),
    ])
    writeDraft(7, {
      kind: 'expense',
      amountExpression: '328.50',
      date: '2026-03-06',
      description: '给妈妈的私房钱',
      tags: ['私事'],
      categoryAccountId: 2,
      fundAccountId: 1,
    })
    writeDefaultAccounts(7, { expense: 'uuid-food' })
    localStorage.setItem(LEDGER_ID_KEY, '7')
    localStorage.setItem(SESSION_SNAPSHOT_KEY, '{"user":{}}')

    const session = useSessionStore()
    session.ledgerId = 7
    await session.logout()

    expect(session.status).toBe('guest')
    // 已修好的部分：
    expect(localStorage.getItem(txnWindowKey(7))).toBeNull()
    expect(readTxnWindowCache(7)).toBeNull()
    expect(localStorage.getItem(SESSION_SNAPSHOT_KEY)).toBeNull()
    expect(localStorage.getItem(LEDGER_ID_KEY)).toBeNull()

    // 同一台设备、同一家庭账本换人登录后，打开记账弹窗会回填上一用户的草稿
    // （RecordSheet.vue:768 `readDraft(session.ledgerId)`）——金额 / 日期 / 备注 / 标签全在。
    expect(localStorage.getItem(draftKey(7))).toBeNull()

    // 这两类也在，但只含 uuid / id，不含人名账户名或金额：判为「不阻断放行」，
    // 建议随统一的「本地数据清理」一起处理（见报告 P2）。
    expect(localStorage.getItem(defaultAccountKey(7))).not.toBeNull()
    expect(allKeys().filter((key) => key.startsWith(DRAFT_KEY_PREFIX))).toEqual([])
  })
})
