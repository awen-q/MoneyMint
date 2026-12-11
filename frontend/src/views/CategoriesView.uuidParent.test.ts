// @vitest-environment jsdom
/**
 * P1 离线读兜底 T03：CategoriesView 账户兜底 + 父级下拉改 uuid。
 *
 * 验收判定表：
 * 1. 网络成功 → 真实列表 + 真实余额，无缓存标记；
 * 2. 断网 + IDB 有账户 → 身份/树/uuid 父级可用，余额「—」，拖拽顺序保持本地草稿；
 * 3. 断网 + 无本地数据 → categories.errLoad + 重试，不是「暂无分类」；
 * 4. 父级下拉的 option value 是 uuid，create 收到 parent_uuid 而不是数字 id；
 * 5. 在线刷新失败 + 内存旧列表 → 保留旧列表 + common.staleNotice。
 *
 * 注：合成负数 id（syntheticId(uuid)）只作内部行标识，绝不能进父级下拉与写请求。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import type { AccountView } from '@/api/types'
import { syntheticId } from '@/core/sync/accountAdapter'
import type { LocalAccount } from '@/core/sync/models'
import { CATEGORY_ORDER_KEY_PREFIX } from '@/core/storage'
import { zhCN } from '@/i18n/zh-CN'
import CategoriesView from '@/views/CategoriesView.vue'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  close: vi.fn(),
  updateSortOrders: vi.fn(),
  getCachedAccounts: vi.fn(),
  offline: false as boolean,
  isViewer: false as boolean,
  isOwner: true as boolean,
}))

vi.mock('@/api/client', () => ({
  accountApi: {
    list: h.list,
    create: h.create,
    close: h.close,
    updateSortOrders: h.updateSortOrders,
  },
  transactionApi: { create: vi.fn() },
  newIdempotencyKey: () => 'UUID-PARENT-KEY',
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({
    ledgerId: 7,
    ledgerName: '测试账本',
    defaultCommodity: 'CNY',
    isViewer: h.isViewer,
    isOwner: h.isOwner,
    get isOffline() {
      return h.offline
    },
    ledgers: [{ id: 7, name: '测试账本', opening_date: '2026-01-01', role: 'owner' }],
  }),
}))

vi.mock('@/stores/sync', () => ({
  useSyncStore: () => ({ getCachedAccounts: h.getCachedAccounts }),
}))

vi.mock('@/stores/recordSheet', () => ({
  useRecordSheetStore: () => ({ notifySaved: vi.fn(), savedEpoch: 0, open: vi.fn() }),
}))

vi.mock('@/stores/privacy', () => ({ usePrivacyStore: () => ({ enabled: false }) }))

vi.mock('@/components/MoneyText.vue', () => ({
  default: {
    props: ['amount', 'commodity', 'size'],
    template: '<span class="money-stub">{{ amount }}</span>',
  },
}))

/** 编辑抽屉替身：点一下就 emit saved，驱动页面的 onEditSaved → load()（不清空内存）。 */
vi.mock('@/components/AccountEditSheet.vue', () => ({
  default: {
    name: 'AccountEditSheetStub',
    props: ['account'],
    emits: ['close', 'saved'],
    template: '<button type="button" class="js-edit-saved" @click="$emit(\'saved\')">保存</button>',
  },
}))

/** 服务端二级分类（父）。 */
const SERVER_PARENT: AccountView = {
  id: 1,
  uuid: 'u-food',
  name: 'Expenses:Food',
  display_name: '餐饮',
  type: 'Expenses',
  open_date: '2026-01-01',
  sort_order: 0,
  balances: { CNY: '12.34' },
}

/** 服务端二级分类（子，验证树/uuid 父级可辨识）。 */
const SERVER_CHILD: AccountView = {
  id: 2,
  uuid: 'u-food-drink',
  name: 'Expenses:Food:Drink',
  display_name: '饮品',
  type: 'Expenses',
  open_date: '2026-01-01',
  sort_order: 0,
  parent_uuid: 'u-food',
  balances: { CNY: '56.78' },
}

/** IDB 本地镜像：身份字段齐全，但没有余额快照。 */
const CACHED_FOOD: LocalAccount = {
  uuid: 'loc-food',
  name: 'Expenses:Food',
  display_name: '餐饮（本地）',
  type: 'Expenses',
  open_date: '2026-01-01',
  sort_order: 0,
}
const CACHED_TRANSPORT: LocalAccount = {
  uuid: 'loc-transport',
  name: 'Expenses:Transport',
  display_name: '交通（本地）',
  type: 'Expenses',
  open_date: '2026-01-01',
  sort_order: 1,
}

const MSG = {
  errLoad: zhCN['categories.errLoad'],
  localOnly: zhCN['offline.localOnly'],
  stale: zhCN['common.staleNotice'],
  reload: zhCN['common.reload'],
}

async function mountView(): Promise<VueWrapper> {
  const wrapper = mount(CategoriesView)
  await flushPromises()
  return wrapper
}

/** 上级下拉是第 2 个 select（第 1 个是账户类型）。 */
function parentSelect(wrapper: VueWrapper) {
  return wrapper.findAll('select')[1]
}

async function submitNew(wrapper: VueWrapper, label: string): Promise<void> {
  await wrapper.find('input.cats__name').setValue(label)
  const button = wrapper.findAll('button').find((item) => item.text() === zhCN['categories.create'])
  expect(button, '创建按钮不存在').toBeDefined()
  await button!.trigger('click')
  await flushPromises()
}

beforeEach(() => {
  h.offline = false
  h.isViewer = false
  h.isOwner = true
  h.list.mockReset()
  h.list.mockResolvedValue({ accounts: [SERVER_PARENT, SERVER_CHILD] })
  h.create.mockReset()
  h.create.mockResolvedValue({
    id: 3,
    uuid: 'u-new',
    name: 'Expenses:Food:Item1',
    type: 'Expenses',
    open_date: '2026-01-01',
  })
  h.close.mockReset()
  h.updateSortOrders.mockReset()
  h.updateSortOrders.mockResolvedValue({ updated: 0 })
  h.getCachedAccounts.mockReset()
  h.getCachedAccounts.mockResolvedValue([])
  localStorage.clear()
})

describe('T03-1 网络成功：真实列表 + 真实余额，无缓存标记', () => {
  it('展示服务端账户与真实余额，不出现离线/陈旧提示与失败态', async () => {
    const wrapper = await mountView()

    expect(wrapper.text()).toContain('餐饮')
    expect(wrapper.text()).toContain('饮品')
    expect(wrapper.text()).toContain('12.34')
    expect(wrapper.text()).not.toContain('—')
    expect(wrapper.text()).not.toContain(MSG.localOnly)
    expect(wrapper.text()).not.toContain(MSG.stale)
    expect(wrapper.text()).not.toContain(MSG.errLoad)
    expect(h.getCachedAccounts).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('T03-2 断网 + IDB 有账户：身份/树/uuid 可用，余额「—」，草稿顺序保持', () => {
  it('本地镜像渲染分类树，父级 option 是本地 uuid，余额不可信', async () => {
    h.offline = true
    h.list.mockRejectedValue(new Error('offline'))
    h.getCachedAccounts.mockResolvedValue([CACHED_FOOD])

    const wrapper = await mountView()

    expect(wrapper.text()).toContain('餐饮（本地）')
    expect(wrapper.text()).toContain('—')
    expect(wrapper.text()).not.toContain('0.00')
    expect(wrapper.text()).toContain(MSG.localOnly)
    expect(wrapper.text()).not.toContain(MSG.errLoad)
    expect(wrapper.find('.cats__state--error').exists()).toBe(false)

    const values = parentSelect(wrapper)
      .findAll('option')
      .map((option) => option.attributes('value'))
    expect(values).toContain('loc-food')
    expect(values).not.toContain(String(syntheticId('loc-food')))
    wrapper.unmount()
  })

  it('离线时仍按 localStorage 的 uuid 草稿顺序渲染（拖拽顺序不丢）', async () => {
    h.offline = true
    h.list.mockRejectedValue(new Error('offline'))
    h.getCachedAccounts.mockResolvedValue([CACHED_FOOD, CACHED_TRANSPORT])
    localStorage.setItem(
      `${CATEGORY_ORDER_KEY_PREFIX}7`,
      JSON.stringify({ Expenses: ['loc-transport', 'loc-food'] }),
    )

    const wrapper = await mountView()
    const names = wrapper.findAll('.cats__name').map((node) => node.text())
    const transport = names.findIndex((text) => text.includes('交通（本地）'))
    const food = names.findIndex((text) => text.includes('餐饮（本地）'))
    expect(transport).toBeGreaterThanOrEqual(0)
    expect(food).toBeGreaterThanOrEqual(0)
    expect(transport).toBeLessThan(food)
    wrapper.unmount()
  })
})

describe('T03-3 断网 + 无本地数据：可重试失败态，不是「暂无分类」', () => {
  it('写 categories.errLoad + 重新加载按钮，不渲染空组文案', async () => {
    h.offline = true
    h.list.mockRejectedValue(new Error('offline'))
    h.getCachedAccounts.mockResolvedValue([])

    const wrapper = await mountView()

    expect(wrapper.text()).toContain(MSG.errLoad)
    expect(wrapper.text()).toContain(MSG.reload)
    expect(wrapper.text()).not.toContain('暂无')
    expect(wrapper.find('.cats__state--error').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('T03-4 父级下拉用 uuid，create 传 parent_uuid（不是数字 id）', () => {
  it('option value 为 uuid；选中父项后创建请求携带父 uuid', async () => {
    h.getCachedAccounts.mockResolvedValue([])
    const wrapper = await mountView()

    const values = parentSelect(wrapper)
      .findAll('option')
      .map((option) => option.attributes('value'))
    expect(values).toContain('u-food')
    expect(values).toContain('u-food-drink')
    expect(values).not.toContain('1')
    expect(values).not.toContain('2')

    await parentSelect(wrapper).setValue('u-food')
    await submitNew(wrapper, '零食')

    expect(h.create).toHaveBeenCalledTimes(1)
    const body = h.create.mock.calls[0][0] as {
      parent_uuid: string
      name: string
      type: string
    }
    expect(body.parent_uuid).toBe('u-food')
    expect(body.parent_uuid).not.toBe('1')
    expect(body.name).toMatch(/^Expenses:Food:Item\d+$/)
    expect(body.type).toBe('Expenses')
    wrapper.unmount()
  })

  it('离线镜像的合成负数 id 不会写进 parent_uuid', async () => {
    h.offline = true
    h.list.mockRejectedValue(new Error('offline'))
    h.getCachedAccounts.mockResolvedValue([CACHED_FOOD])

    const wrapper = await mountView()
    // 离线禁用创建按钮，但事件绕过 disabled 时页面函数层也不应把负数 id 写出去。
    await parentSelect(wrapper).setValue('loc-food')
    await wrapper.find('input.cats__name').setValue('零食')
    const submit = wrapper
      .findAll('button')
      .find((item) => item.text() === zhCN['categories.create'])
    await submit!.trigger('click')
    await flushPromises()

    if (h.create.mock.calls.length > 0) {
      const body = h.create.mock.calls[0][0] as { parent_uuid: string }
      expect(body.parent_uuid).toBe('loc-food')
      expect(body.parent_uuid).not.toBe(String(syntheticId('loc-food')))
    }
    wrapper.unmount()
  })
})

describe('T03-5 SWR：在线刷新失败但内存有旧列表', () => {
  it('保留旧列表 + common.staleNotice，不清空、不报 loadError', async () => {
    const wrapper = await mountView()
    expect(wrapper.text()).toContain('12.34')

    // 第二次 load 走失败路径：网络拒绝、IDB 无缓存，只能靠内存旧快照兜底。
    h.list.mockRejectedValue(new Error('refresh failed'))
    h.getCachedAccounts.mockResolvedValue([])
    const edit = wrapper.findAll('button').find((item) => item.text() === zhCN['common.edit'])
    expect(edit, '编辑按钮不存在').toBeDefined()
    await edit!.trigger('click')
    await flushPromises()
    await wrapper.find('.js-edit-saved').trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('餐饮')
    expect(wrapper.text()).toContain('饮品')
    expect(wrapper.text()).toContain(MSG.stale)
    expect(wrapper.text()).not.toContain(MSG.errLoad)
    expect(wrapper.find('.cats__state--error').exists()).toBe(false)
    // stale 的来源同样不可信：余额不应伪装成 0.00。
    expect(wrapper.text()).toContain('—')
    wrapper.unmount()
  })
})
