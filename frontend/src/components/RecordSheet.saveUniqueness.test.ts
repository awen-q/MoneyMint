// @vitest-environment jsdom
/**
 * 「记一笔」P0 · 保存唯一与 PC 动作条（F12/F13）。
 *
 * 铁律：500 / 899 / 900 / 1200 四宽度下 `.js-save` 与 `[data-act="save"]`
 * 各恒等于 1；PC 动作条三键沿用键盘第五行文案与顺序，且保存直接走 submit。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import RecordSheet from './RecordSheet.vue'

const h = vi.hoisted(() => ({ list: vi.fn(), commodityList: vi.fn(), create: vi.fn(), update: vi.fn() }))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.list },
  commodityApi: { list: h.commodityList },
  transactionApi: { create: h.create, update: h.update },
  newIdempotencyKey: () => 'SAVE-KEY',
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

vi.mock('@/core/storage', () => ({
  readDraft: () => null,
  writeDraft: () => undefined,
  clearDraft: () => undefined,
  readDefaultAccounts: () => ({}),
  setDefaultAccount: () => undefined,
}))

const ACCOUNTS = [
  { id: 1, uuid: 'u-cash', name: 'Assets:Cash', display_name: '现金', type: 'Assets', open_date: '2026-01-01', sort_order: 0 },
  { id: 2, uuid: 'u-food', name: 'Expenses:Food', display_name: '食品饮料', type: 'Expenses', open_date: '2026-01-01', sort_order: 0 },
]

function setViewport(width: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  ;(window as unknown as { matchMedia: unknown }).matchMedia = vi.fn((query: string) => ({
    matches: query === '(min-width:900px)' ? width >= 900 : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    onchange: null,
    dispatchEvent: vi.fn(() => true),
  }))
}

function assertUniqueSave(wrapper: VueWrapper): void {
  expect(wrapper.findAll('.js-save')).toHaveLength(1)
  expect(wrapper.findAll('[data-act="save"]')).toHaveLength(1)
  expect(wrapper.findAll('button').filter((button) => button.text() === '保存')).toHaveLength(1)
}

beforeEach(() => {
  h.list.mockReset().mockResolvedValue({ accounts: ACCOUNTS })
  h.commodityList.mockReset().mockResolvedValue({ commodities: [{ symbol: 'CNY' }] })
  h.create.mockReset().mockResolvedValue({ id: 1, uuid: 'save-1', date: '2026-01-01', postings: 2, idempotent: false })
  h.update.mockReset()
  document.body.classList.remove('kbd-open')
})

afterEach(() => {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = undefined
  document.body.innerHTML = ''
})

describe('F13：四宽度保存唯一', () => {
  it.each([500, 899, 900, 1200])('%i 宽简化态：保存节点恒为 1', async (width) => {
    setViewport(width)
    const wrapper = mount(RecordSheet)
    await flushPromises()
    assertUniqueSave(wrapper)
    expect(width >= 900 ? wrapper.findAll('.rs-keyboard') : wrapper.findAll('.rs-foot')).toHaveLength(0)
    wrapper.unmount()
  })

  it.each([500, 899, 900, 1200])('%i 宽高级态：保存节点仍恒等于 1', async (width) => {
    setViewport(width)
    const wrapper = mount(RecordSheet)
    await flushPromises()
    const advanced = wrapper.find('[data-act="advanced"]')
    await advanced.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.js-save')).toHaveLength(1)
    expect(wrapper.findAll('[data-act="save"]')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('F12：PC 动作条三键', () => {
  it('900 宽：动作条文案与顺序沿用键盘第五行，再记 / 高级 / 保存', async () => {
    setViewport(900)
    const wrapper = mount(RecordSheet)
    await flushPromises()
    const foot = wrapper.find('.rs-foot')
    expect(foot.exists()).toBe(true)
    expect(foot.findAll('button').map((button) => button.text())).toEqual(['再记', '高级双录', '保存'])
    expect(foot.findAll('button').map((button) => button.attributes('data-act'))).toEqual(['again', 'advanced', 'save'])
    expect((foot.find('[data-act="save"]').element as HTMLButtonElement).disabled).toBe(true)
    wrapper.unmount()
  })

  it('1200 宽：直接保存可用且只提交一次，不经过 pressKey', async () => {
    setViewport(1200)
    const wrapper = mount(RecordSheet)
    await flushPromises()
    const input = wrapper.find('input.amt-expr')
    await input.setValue('88')
    await input.trigger('keydown.enter')
    await flushPromises()
    const save = wrapper.find('.rs-foot .js-save')
    expect((save.element as HTMLButtonElement).disabled).toBe(false)
    await save.trigger('click')
    await flushPromises()
    expect(h.create).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('再记键复用 canSubmit 守门，高级键与键盘共用同一 toggleAdvanced', async () => {
    setViewport(1200)
    const wrapper = mount(RecordSheet)
    await flushPromises()
    const again = wrapper.find('.rs-foot [data-act="again"]')
    expect((again.element as HTMLButtonElement).disabled).toBe(true)
    await wrapper.find('input.amt-expr').setValue('12')
    await flushPromises()
    expect((again.element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.find('.rs-foot [data-act="advanced"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.js-advrows').exists()).toBe(true)
    assertUniqueSave(wrapper)
    wrapper.unmount()
  })
})
