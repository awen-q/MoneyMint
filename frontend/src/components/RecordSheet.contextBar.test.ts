// @vitest-environment jsdom
/**
 * 「记一笔」P0 · 移动端日期/账户上下文条（F03-F08）。
 *
 * 铁路：dock-rail 原位换成单行两个 chip，不新增高度与 visualViewport 监听；
 * 日期快捷与账户 recent 都复用既有 popover；转账 / 高级 / 收起键盘不渲染；
 * 在 popover 里选完日期或账户后自绘键盘保持展开，浮层仍 Teleport 到宿主。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import RecordSheet from './RecordSheet.vue'
import { writeDefaultAccounts } from '@/core/storage'

const h = vi.hoisted(() => ({ list: vi.fn(), commodityList: vi.fn(), create: vi.fn(), update: vi.fn() }))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.list },
  commodityApi: { list: h.commodityList },
  transactionApi: { create: h.create, update: h.update },
  newIdempotencyKey: () => 'CTX-KEY',
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({
    ledgerId: 7,
    isViewer: false,
    defaultCommodity: 'CNY',
    ledgerName: '家庭账本',
    ledgers: [{ id: 7, name: '家庭账本', opening_date: '2026-01-01' }],
  }),
}))

vi.mock('@/stores/recordSheet', () => ({
  useRecordSheetStore: () => ({ editingTxn: null, notifySaved: vi.fn(), notifyChanged: vi.fn() }),
}))

vi.mock('@/stores/privacy', () => ({ usePrivacyStore: () => ({ enabled: false }) }))

const ACCOUNTS = [
  { id: 1, uuid: 'u-cash', name: 'Assets:Cash', display_name: '现金', type: 'Assets', open_date: '2026-01-01', sort_order: 0 },
  { id: 5, uuid: 'u-card', name: 'Assets:Card', display_name: '招行卡', type: 'Assets', open_date: '2026-01-01', sort_order: 1 },
  { id: 6, uuid: 'u-bank', name: 'Assets:Bank', display_name: '银行卡', type: 'Assets', open_date: '2026-01-01', sort_order: 2 },
  { id: 2, uuid: 'u-food', name: 'Expenses:Food', display_name: '食品饮料', type: 'Expenses', open_date: '2026-01-01', sort_order: 0 },
  { id: 3, uuid: 'u-salary', name: 'Income:Salary', display_name: '工资收入', type: 'Income', open_date: '2026-01-01', sort_order: 0 },
]

function setMobileViewport(): void {
  Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true })
  ;(window as unknown as { matchMedia: unknown }).matchMedia = vi.fn(() => ({
    matches: false,
    media: '(min-width:900px)',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    onchange: null,
    dispatchEvent: vi.fn(() => true),
  }))
}

async function mountSheet(): Promise<VueWrapper> {
  const wrapper = mount(RecordSheet)
  await flushPromises()
  return wrapper
}

async function clickTab(wrapper: VueWrapper, label: string): Promise<void> {
  const tab = wrapper.findAll('[data-act="tab"]').find((button) => button.text() === label)
  expect(tab, `类型 tab ${label} 不存在`).toBeDefined()
  await tab!.trigger('click')
  await flushPromises()
}

async function press(wrapper: VueWrapper, label: string): Promise<void> {
  const key = wrapper.findAll('.rs-key').find((button) => button.text() === label)
  expect(key, `键位 ${label} 不存在`).toBeDefined()
  await key!.trigger('click')
}

beforeEach(() => {
  localStorage.clear()
  h.list.mockReset().mockResolvedValue({ accounts: ACCOUNTS })
  h.commodityList.mockReset().mockResolvedValue({ commodities: [{ symbol: 'CNY' }] })
  h.create.mockReset().mockResolvedValue({ id: 1, uuid: 'ctx-1', date: '2026-01-01', postings: 2, idempotent: false })
  h.update.mockReset()
  document.body.classList.remove('kbd-open')
  setMobileViewport()
})

afterEach(() => {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = undefined
  document.body.innerHTML = ''
})

describe('F03/F04：上下文条出现条件与单行零增高', () => {
  it('简化态支出/收入出现；转账、高级态、键盘收起时节点数为 0', async () => {
    const wrapper = await mountSheet()
    expect(wrapper.findAll('.dock-rail')).toHaveLength(1)
    expect(wrapper.findAll('.js-ctx-date')).toHaveLength(1)
    expect(wrapper.findAll('.js-ctx-fund')).toHaveLength(1)

    await clickTab(wrapper, '转账')
    expect(wrapper.findAll('.js-ctx-date')).toHaveLength(0)
    expect(wrapper.findAll('.js-ctx-fund')).toHaveLength(0)

    await clickTab(wrapper, '收入')
    expect(wrapper.findAll('.js-ctx-date')).toHaveLength(1)
    expect(wrapper.findAll('.js-ctx-fund')).toHaveLength(1)

    const advanced = wrapper.find('[data-act="advanced"]')
    await advanced.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.js-ctx-date')).toHaveLength(0)
    expect(wrapper.findAll('.js-advrows')).toHaveLength(1)
    wrapper.unmount()

    const mobile = await mountSheet()
    await mobile.find('[data-act="hide-keypad"]').trigger('click')
    await flushPromises()
    expect(mobile.findAll('.js-ctx-date')).toHaveLength(0)
    expect(mobile.findAll('.js-ctx-fund')).toHaveLength(0)
    await mobile.find('[data-act="show-keypad"]').trigger('click')
    await flushPromises()
    expect(mobile.findAll('.js-ctx-date')).toHaveLength(1)
    mobile.unmount()
  })

  it('上下文条为两行结构：第一行 chip+收起、第二行金额+状态，全部在唯一 dock-rail 内', async () => {
    const wrapper = await mountSheet()
    const rail = wrapper.find('.dock-rail')
    expect(wrapper.findAll('.dock-rail')).toHaveLength(1)
    expect(rail.classes()).toContain('dock-rail--ctx')
    expect(rail.findAll('.rail-row')).toHaveLength(2)
    expect(rail.find('.rail-row1 .rail-left .js-ctx-date').exists()).toBe(true)
    expect(rail.find('.rail-row1 .rail-left .js-ctx-fund').exists()).toBe(true)
    expect(rail.find('.rail-row1 .dock-hide').exists()).toBe(true)
    expect(rail.find('.rail-row2 .js-rail-amt').exists()).toBe(true)
    expect(rail.find('.rail-row2 .rail-r .js-rail-txt').exists()).toBe(true)
    // row2 金额沿用改造前「金额 ¥0.00」结构：金额词前缀 + <b>¥…</b>（样式走 .dock-rail b）。
    const amountWrap = rail.find('.rail-row2 .rail-amt-wrap')
    expect(amountWrap.exists()).toBe(true)
    expect(amountWrap.text()).toContain('金额')
    expect(amountWrap.text()).toContain('¥')
    expect(amountWrap.find('b .js-rail-amt').exists()).toBe(true)
    wrapper.unmount()
  })

  it('源码护栏：row2 保留 amountWord 与 .dock-rail b 原样式，不再用 rail-amt 覆盖 margin-left', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/components/RecordSheet.vue'), 'utf8')
    expect(source).toMatch(/<span class="rail-amt-wrap">\{\{ t\('record\.amountWord'\) \}\} <b>¥<span class="js-rail-amt">/)
    expect(source).toMatch(/\.dock-rail b\s*\{[^}]*margin-left:\s*4px/)
    expect(source).not.toMatch(/\.rail-amt\s*\{[^}]*margin-left:\s*0/)
    expect(source).toMatch(/\.rail-amt-wrap\s*\{[^}]*white-space:\s*nowrap/)
  })

  it('非上下文场景（转账）保持原单行 rail：无 rail-row、无 dock-rail--ctx', async () => {
    const wrapper = await mountSheet()
    await clickTab(wrapper, '转账')
    expect(wrapper.findAll('.dock-rail')).toHaveLength(1)
    expect(wrapper.find('.dock-rail').classes()).not.toContain('dock-rail--ctx')
    expect(wrapper.findAll('.rail-row')).toHaveLength(0)
    expect(wrapper.find('.dock-rail .js-rail-amt').exists()).toBe(true)
    expect(wrapper.find('.dock-rail .js-rail-txt').exists()).toBe(true)
    wrapper.unmount()
  })

  it('chip 只写账户名、不带余额', async () => {
    const wrapper = await mountSheet()
    const text = wrapper.find('.js-ctx-fund').text()
    expect(text).toContain('现金')
    expect(text).not.toContain('¥')
    expect(text).not.toContain('CNY')
    wrapper.unmount()
  })
})

describe('F05：日期 chip 复用 js-pop-date 与快捷入口', () => {
  it('上下文日期 chip 打开的是同一个 .js-pop-date，三快捷与完整日历都在其中', async () => {
    const wrapper = await mountSheet()
    await wrapper.find('.js-date-chip').trigger('click')
    await flushPromises()
    const popover = wrapper.find('.js-pop-date').element

    await wrapper.find('.js-date-chip').trigger('click') // 收起
    await flushPromises()
    await wrapper.find('.js-ctx-date').trigger('click')
    await flushPromises()
    expect(wrapper.find('.js-pop-date').element).toBe(popover)
    expect((wrapper.find('.js-pop-date').element as HTMLElement).style.display).not.toBe('none')

    const quick = wrapper.findAll('.js-pop-date [data-act="date-yesterday"]')
    expect(quick).toHaveLength(1)
    expect(wrapper.findAll('.js-pop-date .cal-grid')).toHaveLength(1)
    await quick[0].trigger('click')
    await flushPromises()
    expect(wrapper.find('.js-ctx-date').text()).toContain('昨天')
    expect(wrapper.find('.js-date-chip').text()).toContain('昨天')
    expect((wrapper.find('.js-pop-date').element as HTMLElement).style.display).toBe('none')
    wrapper.unmount()
  })
})

describe('F06：账户 recent 口径与写回', () => {
  it('支出 recent 按 readDefaultAccounts 返回顺序取 kind 位再 fund 位，最多 2 条', async () => {
    writeDefaultAccounts(7, { expense: 'u-card', fund: 'u-cash' })
    const wrapper = await mountSheet()
    await wrapper.find('.js-ctx-fund').trigger('click')
    await flushPromises()
    const recent = wrapper.findAll('.js-ctx-recent')
    expect(recent.map((button) => button.attributes('data-recent-account'))).toEqual(['5', '1'])
    // 完整列表仍保留 data-account 兜底，recent 不占用该契约。
    expect(wrapper.findAll('.js-pop-fund .pop-row[data-account]').length).toBeGreaterThanOrEqual(3)
    expect(wrapper.findAll('.js-pop-fund [data-account="5"]').length).toBe(1)

    await recent[0].trigger('click')
    await flushPromises()
    expect(wrapper.find('.js-ctx-fund').text()).toContain('招行卡')
    expect((wrapper.find('select[data-field="fund"]').element as HTMLSelectElement).value).toBe('5')
    expect(wrapper.find('.js-keyboard').exists()).toBe(false)
    expect(wrapper.find('.rs-keyboard').exists()).toBe(true)
    wrapper.unmount()
  })

  it('收入 tab 切到 income 位：recent 顺序随收/支口径切换', async () => {
    writeDefaultAccounts(7, { expense: 'u-card', income: 'u-bank', fund: 'u-cash' })
    const wrapper = await mountSheet()
    await clickTab(wrapper, '收入')
    await wrapper.find('.js-ctx-fund').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.js-ctx-recent').map((button) => button.attributes('data-recent-account'))).toEqual(['6', '1'])
    wrapper.unmount()
  })
})

describe('F07/F08：键盘不收、Teleport 与守门不变', () => {
  it('浮层内选完日期 / 账户，自绘键盘仍展开，浮层在 portal 宿主内', async () => {
    const wrapper = await mountSheet()
    await wrapper.find('.js-ctx-date').trigger('click')
    await flushPromises()
    const host = wrapper.find('.rs-portal-host')
    expect(host.find('.rs-popover-mask').exists()).toBe(true)
    expect(wrapper.find('.rs-panel .rs-popover-mask').exists()).toBe(false)
    await wrapper.find('.js-pop-date [data-act="date-today"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.rs-keyboard').exists()).toBe(true)
    expect(wrapper.find('[data-act="hide-keypad"]').exists()).toBe(true)

    await wrapper.find('.js-ctx-fund').trigger('click')
    await flushPromises()
    expect(host.find('.js-pop-fund').exists()).toBe(true)
    const row = wrapper.find('.js-pop-fund .pop-row[data-account="5"]')
    await row.trigger('click')
    await flushPromises()
    expect(wrapper.find('.rs-keyboard').exists()).toBe(true)
    expect(wrapper.find('.js-ctx-fund').text()).toContain('招行卡')
    wrapper.unmount()
  })

  it('上下文条不绕过 canSubmit：空金额时保存键 disabled', async () => {
    const wrapper = await mountSheet()
    expect((wrapper.find('.rs-key--save').element as HTMLButtonElement).disabled).toBe(true)
    await press(wrapper, '1')
    await press(wrapper, '0')
    await press(wrapper, '0')
    await flushPromises()
    expect((wrapper.find('.rs-key--save').element as HTMLButtonElement).disabled).toBe(false)
    wrapper.unmount()
  })
})
