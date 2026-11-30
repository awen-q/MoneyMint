// @vitest-environment jsdom
/**
 * 科目代码分层校验回归（AccountForm）
 *
 * 服务端 internal/service/account.go ValidateAccountName 的口径：
 * - i == 1（无父级时的第二段的新建段）：须 ASCII 大写字母/数字开头；
 * - i >= 2（有父级时的新建段）：允许中文，如 Expenses:Transport:公共交通。
 *
 * 本文件守住这次 BugFix 的核心回归：三级中文被误警告、二级中文不被警告、
 * 冒号/空格全局禁用、父级切换后提示随 targetIndex 响应式变化。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import type { AccountView } from '@/api/types'
import AccountForm from '@/components/AccountForm.vue'
import { zhCN } from '@/i18n/zh-CN'

const h = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  isOwner: true,
}))

vi.mock('@/api/client', () => ({
  accountApi: { create: h.create, close: vi.fn(), list: h.list },
  openingApi: { get: vi.fn(), set: vi.fn() },
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({
    ledgerId: 7,
    isViewer: false,
    isOwner: h.isOwner,
    defaultCommodity: 'CNY',
    ledgers: [{ id: 7, name: '测试账本', opening_date: '2026-01-01', role: 'owner' }],
  }),
}))

vi.mock('@/components/MoneyText.vue', () => ({
  default: {
    props: ['amount', 'commodity', 'size'],
    template: '<span class="money-stub">{{ amount }}</span>',
  },
}))

/** 两段父账户：选中后新建段落到 i == 2（第三段），中文应合法。 */
const PARENT_L2: AccountView = {
  id: 12,
  uuid: 'p-transport',
  name: 'Expenses:Transport',
  display_name: '交通',
  type: 'Expenses',
  open_date: '2026-01-01',
  sort_order: 0,
}

const MSG = {
  upper: zhCN['accounts.form.asciiStartUpper'],
  colon: zhCN['accounts.form.asciiColonSpace'],
  ruleL2: zhCN['accounts.form.asciiRuleL2'],
  ruleL3: zhCN['accounts.form.asciiRuleL3'],
}

async function mountForm(parent: AccountView | null = null): Promise<VueWrapper> {
  h.list.mockResolvedValue({ accounts: [PARENT_L2] })
  const wrapper = mount(AccountForm, { props: { mode: 'create', parent } })
  await flushPromises()
  return wrapper
}

async function typeAscii(wrapper: VueWrapper, value: string): Promise<void> {
  const input = wrapper.find('input.af-ascii')
  expect(input.exists()).toBe(true)
  await input.setValue(value)
  await flushPromises()
}

/** 前置警告文案；不存在时返回空串，用于「零警告」断言。 */
function warningText(wrapper: VueWrapper): string {
  const node = wrapper.find('.af-hint--warn')
  return node.exists() ? node.text() : ''
}

beforeEach(() => {
  h.isOwner = true
  h.create.mockReset()
  h.create.mockResolvedValue({
    id: 9,
    uuid: 'new-1',
    name: 'Expenses:Item1',
    type: 'Expenses',
    open_date: '2026-01-01',
  })
  h.list.mockReset()
  h.list.mockResolvedValue({ accounts: [PARENT_L2] })
})

describe('科目代码分层校验：二级 / 三级同值不同判', () => {
  it('二级填「公共交通」→ 出现 asciiStartUpper 警告 + asciiRuleL2 小字', async () => {
    // Arrange：无父级，新建段落到 i == 1。
    const wrapper = await mountForm()
    // Act
    await typeAscii(wrapper, '公共交通')
    // Assert
    expect(warningText(wrapper)).toBe(MSG.upper)
    expect(wrapper.text()).toContain(MSG.ruleL2)
    expect(wrapper.text()).not.toContain(MSG.ruleL3)
    wrapper.unmount()
  })

  it('三级填「公共交通」→ 零警告 + asciiRuleL3 小字（防回归核心用例）', async () => {
    // Arrange：父为两段全名 Expenses:Transport，新建段落到 i == 2。
    const wrapper = await mountForm(PARENT_L2)
    // Act
    await typeAscii(wrapper, '公共交通')
    // Assert
    expect(warningText(wrapper)).toBe('')
    expect(wrapper.text()).toContain(MSG.ruleL3)
    expect(wrapper.text()).not.toContain(MSG.ruleL2)
    wrapper.unmount()
  })

  it('二级填「Transport」（大写开头）→ 零警告', async () => {
    const wrapper = await mountForm()
    await typeAscii(wrapper, 'Transport')
    expect(warningText(wrapper)).toBe('')
    expect(wrapper.text()).toContain(MSG.ruleL2)
    wrapper.unmount()
  })

  it('三级填「早饭」（中文）→ 零警告', async () => {
    const wrapper = await mountForm(PARENT_L2)
    await typeAscii(wrapper, '早饭')
    expect(warningText(wrapper)).toBe('')
    expect(wrapper.text()).toContain(MSG.ruleL3)
    wrapper.unmount()
  })
})

describe('冒号 / 空格是全局规则，不受层级放宽', () => {
  it.each(['Expenses:Food', 'Foo Bar'])('二级填 %s → asciiColonSpace 警告', async (value) => {
    const wrapper = await mountForm()
    await typeAscii(wrapper, value)
    expect(warningText(wrapper)).toBe(MSG.colon)
    wrapper.unmount()
  })

  it.each(['Expenses:Food', 'Foo Bar'])('三级填 %s → asciiColonSpace 警告', async (value) => {
    const wrapper = await mountForm(PARENT_L2)
    await typeAscii(wrapper, value)
    expect(warningText(wrapper)).toBe(MSG.colon)
    wrapper.unmount()
  })
})

describe('父级切换的响应式行为', () => {
  it('同一输入「公共交通」：null → 二级账户警告消失，切回后警告复现', async () => {
    const wrapper = await mountForm()
    // 类型切到 Expenses，父下拉才有 Expenses:Transport 候选（switchType 会清空父级）。
    await wrapper.findAll('select')[0].setValue('Expenses')
    await typeAscii(wrapper, '公共交通')
    expect(warningText(wrapper)).toBe(MSG.upper)
    expect(wrapper.text()).toContain(MSG.ruleL2)

    // 选中二级账户：targetIndex 1 → 2，警告应按响应式重算立即消失。
    await wrapper.findAll('select')[1].setValue(String(PARENT_L2.id))
    await flushPromises()
    expect(warningText(wrapper)).toBe('')
    expect(wrapper.text()).toContain(MSG.ruleL3)
    expect(wrapper.text()).not.toContain(MSG.ruleL2)

    // 再切回「无」：targetIndex 2 → 1，同一输入重新警告。
    await wrapper.findAll('select')[1].setValue('')
    await flushPromises()
    expect(warningText(wrapper)).toBe(MSG.upper)
    expect(wrapper.text()).toContain(MSG.ruleL2)
    wrapper.unmount()
  })
})

describe('文案口径', () => {
  it('渲染 HTML（含 placeholder）不再出现「英文账号」旧文案', async () => {
    const wrapper = await mountForm()
    await typeAscii(wrapper, '公共交通')
    expect(wrapper.html()).not.toContain('英文账号')
    wrapper.unmount()
  })
})
