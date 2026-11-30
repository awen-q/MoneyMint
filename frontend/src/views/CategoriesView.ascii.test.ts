// @vitest-environment jsdom
/**
 * 科目代码分层校验回归（CategoriesView）
 *
 * 与 AccountForm.ascii.test.ts 同构：把同一个分层口径钉在分类页新建表单上，
 * 防止「账户页修好了、分类页仍把三级中文当非法」的单边回归。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import type { AccountView } from '@/api/types'
import { zhCN } from '@/i18n/zh-CN'
import CategoriesView from '@/views/CategoriesView.vue'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  close: vi.fn(),
  isOwner: true,
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.list, create: h.create, close: h.close },
  transactionApi: { create: vi.fn() },
  newIdempotencyKey: () => 'ASCII-KEY',
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({
    ledgerId: 7,
    isViewer: false,
    isOwner: h.isOwner,
    defaultCommodity: 'CNY',
    ledgers: [{ id: 7, name: '测试账本', opening_date: '2026-01-01', role: 'owner' }],
    needsInvite: false,
  }),
}))

vi.mock('@/stores/recordSheet', () => ({
  useRecordSheetStore: () => ({ notifySaved: vi.fn(), savedEpoch: 0, open: vi.fn() }),
}))

vi.mock('@/stores/privacy', () => ({
  usePrivacyStore: () => ({ enabled: false }),
}))

vi.mock('@/components/MoneyText.vue', () => ({
  default: {
    props: ['amount', 'commodity', 'size'],
    template: '<span class="money-stub">{{ amount }}</span>',
  },
}))

/** 两段父账户：选中后新建段落到 i == 2（第三段）。 */
const PARENT_L2: AccountView = {
  id: 12,
  uuid: 'u-transport',
  name: 'Expenses:Transport',
  display_name: '交通',
  type: 'Expenses',
  open_date: '2026-01-01',
  sort_order: 0,
  balances: {},
}

const MSG = {
  upper: zhCN['accounts.form.asciiStartUpper'],
  colon: zhCN['accounts.form.asciiColonSpace'],
  ruleL2: zhCN['accounts.form.asciiRuleL2'],
  ruleL3: zhCN['accounts.form.asciiRuleL3'],
}

async function mountView(): Promise<VueWrapper> {
  const wrapper = mount(CategoriesView)
  await flushPromises()
  return wrapper
}

async function typeAscii(wrapper: VueWrapper, value: string): Promise<void> {
  const input = wrapper.find('input.cats__ascii')
  expect(input.exists()).toBe(true)
  await input.setValue(value)
  await flushPromises()
}

function warningText(wrapper: VueWrapper): string {
  const node = wrapper.find('.cats__hint--warn')
  return node.exists() ? node.text() : ''
}

beforeEach(() => {
  h.isOwner = true
  h.list.mockReset()
  h.list.mockResolvedValue({ accounts: [PARENT_L2] })
  h.create.mockReset()
  h.create.mockResolvedValue({
    id: 13,
    uuid: 'u-new',
    name: 'Expenses:Transport:Item1',
    type: 'Expenses',
    open_date: '2026-01-01',
  })
  h.close.mockReset()
  localStorage.clear()
})

describe('分类页科目代码分层校验：二级 / 三级同值不同判', () => {
  it('二级填「公共交通」→ 出现 asciiStartUpper 警告 + asciiRuleL2 小字', async () => {
    const wrapper = await mountView()
    await typeAscii(wrapper, '公共交通')
    expect(warningText(wrapper)).toBe(MSG.upper)
    expect(wrapper.text()).toContain(MSG.ruleL2)
    expect(wrapper.text()).not.toContain(MSG.ruleL3)
    wrapper.unmount()
  })

  it('三级填「公共交通」→ 零警告 + asciiRuleL3 小字（防回归核心用例）', async () => {
    const wrapper = await mountView()
    // 上级下拉是第 2 个 select（第 1 个是类型）。
    await wrapper.findAll('select')[1].setValue(String(PARENT_L2.id))
    await flushPromises()
    await typeAscii(wrapper, '公共交通')
    expect(warningText(wrapper)).toBe('')
    expect(wrapper.text()).toContain(MSG.ruleL3)
    expect(wrapper.text()).not.toContain(MSG.ruleL2)
    wrapper.unmount()
  })

  it('二级填「Transport」（大写开头）→ 零警告', async () => {
    const wrapper = await mountView()
    await typeAscii(wrapper, 'Transport')
    expect(warningText(wrapper)).toBe('')
    expect(wrapper.text()).toContain(MSG.ruleL2)
    wrapper.unmount()
  })

  it('三级填「早饭」（中文）→ 零警告', async () => {
    const wrapper = await mountView()
    await wrapper.findAll('select')[1].setValue(String(PARENT_L2.id))
    await typeAscii(wrapper, '早饭')
    expect(warningText(wrapper)).toBe('')
    expect(wrapper.text()).toContain(MSG.ruleL3)
    wrapper.unmount()
  })
})

describe('分类页冒号 / 空格规则', () => {
  it.each(['Expenses:Food', 'Foo Bar'])('二级填 %s → asciiColonSpace 警告', async (value) => {
    const wrapper = await mountView()
    await typeAscii(wrapper, value)
    expect(warningText(wrapper)).toBe(MSG.colon)
    wrapper.unmount()
  })

  it.each(['Expenses:Food', 'Foo Bar'])('三级填 %s → asciiColonSpace 警告', async (value) => {
    const wrapper = await mountView()
    await wrapper.findAll('select')[1].setValue(String(PARENT_L2.id))
    await typeAscii(wrapper, value)
    expect(warningText(wrapper)).toBe(MSG.colon)
    wrapper.unmount()
  })
})

describe('分类页父级切换的响应式行为', () => {
  it('同一输入「公共交通」：无上级 → 选中二级账户警告消失，切回后警告复现', async () => {
    const wrapper = await mountView()
    await typeAscii(wrapper, '公共交通')
    expect(warningText(wrapper)).toBe(MSG.upper)
    expect(wrapper.text()).toContain(MSG.ruleL2)

    await wrapper.findAll('select')[1].setValue(String(PARENT_L2.id))
    await flushPromises()
    expect(warningText(wrapper)).toBe('')
    expect(wrapper.text()).toContain(MSG.ruleL3)

    await wrapper.findAll('select')[1].setValue('')
    await flushPromises()
    expect(warningText(wrapper)).toBe(MSG.upper)
    expect(wrapper.text()).toContain(MSG.ruleL2)
    wrapper.unmount()
  })
})

describe('文案口径', () => {
  it('渲染 HTML（含 placeholder 与页面说明）不再出现「英文账号」旧文案', async () => {
    const wrapper = await mountView()
    await typeAscii(wrapper, '公共交通')
    expect(wrapper.html()).not.toContain('英文账号')
    wrapper.unmount()
  })
})
