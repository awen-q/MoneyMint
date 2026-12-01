// @vitest-environment jsdom
/**
 * 批 1b（P0-2）账户缓存账本隔离——QA 独立补测（AC20）
 *
 * 断言 `useSyncStore().getCachedAccounts()` 每次都按**当前** ledgerId 取数：
 * 切换账本后只返回新账本的账户，互不泄漏；未选账本 / IDB 打开失败返回空数组。
 * 用真实 `MemorySyncStore` 灌入两个账本的账户，只 mock 掉 IDB 打开与 getLedgerId。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

import { MemorySyncStore } from '@/core/sync/localStore'

const h = vi.hoisted(() => ({
  ledgerId: 7 as number | null,
  store: null as unknown,
  openError: null as Error | null,
}))

vi.mock('@/api/client', () => ({
  getLedgerId: () => h.ledgerId,
  syncApi: { pull: vi.fn(), push: vi.fn() },
  transactionApi: {},
}))

vi.mock('@/core/sync/idbStore', () => ({
  IdbSyncStore: {
    open: async () => {
      if (h.openError !== null) {
        throw h.openError
      }
      return h.store
    },
  },
}))

type SyncModule = typeof import('@/stores/sync')

/** 每个用例用全新模块实例，避免 sync.ts 内模块级 storeInstance 串味。 */
async function freshStore(): Promise<SyncModule['useSyncStore']> {
  vi.resetModules()
  const mod = (await import('@/stores/sync')) as SyncModule
  return mod.useSyncStore
}

function accountEntity(uuid: string, name: string) {
  return {
    seq: 1,
    entity_type: 'account',
    op: 'create',
    entity: { uuid, name, type: 'Assets', open_date: '2020-01-01', sort_order: 0 },
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.stubGlobal('indexedDB', {})
  h.ledgerId = 7
  h.openError = null
})

describe('AC20 账本切换后的账户缓存隔离', () => {
  it('只返回当前账本账户，切账本 / 未选账本不泄漏', async () => {
    const store = new MemorySyncStore()
    await store.applyPullChanges(7, [accountEntity('a-7', 'Assets:Seven')], 1)
    await store.applyPullChanges(8, [accountEntity('a-8', 'Assets:Eight')], 1)
    h.store = store

    const useSyncStore = await freshStore()
    const sync = useSyncStore()

    h.ledgerId = 7
    expect((await sync.getCachedAccounts()).map((row) => row.uuid)).toEqual(['a-7'])

    h.ledgerId = 8
    expect((await sync.getCachedAccounts()).map((row) => row.uuid)).toEqual(['a-8'])

    h.ledgerId = null
    expect(await sync.getCachedAccounts()).toEqual([])
  })

  it('IDB 打开失败 → 返回空数组，不抛错（离线兜底不能打挂记账页）', async () => {
    h.openError = new Error('QuotaExceededError / 隐私模式')
    const useSyncStore = await freshStore()
    const sync = useSyncStore()

    await expect(sync.getCachedAccounts()).resolves.toEqual([])
  })
})
