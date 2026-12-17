// @vitest-environment jsdom
/**
 * 「记一笔」P0 · PC 物理金额输入（F01/F02/F09/F10/F11/F15）。
 *
 * 断点判定只走 matchMedia('(min-width:900px)')，绝不读 window.innerWidth；
 * jsdom 默认没有 matchMedia，因此不安装 mock 时组件保持移动端口径。
 * 本文件逐个安装可控 matchMedia，验证四宽度下两套 DOM 互斥、字符白名单、
 * Enter 只求值不保存、打开聚焦 / 关闭归还，以及 1/3 与移动端结果一致。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import RecordSheet from './RecordSheet.vue'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  commodityList: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  writeDraft: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.list },
  commodityApi: { list: h.commodityList },
  transactionApi: { create: h.create, update: h.update },
  newIdempotencyKey: () => 'PC-KEY',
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
  writeDraft: h.writeDraft,
  clearDraft: () => undefined,
  readDefaultAccounts: () => ({}),
  setDefaultAccount: () => undefined,
}))

const ACCOUNTS = [
  { id: 1, uuid: 'u-cash', name: 'Assets:Cash', display_name: '现金', type: 'Assets', open_date: '2026-01-01', sort_order: 0 },
  { id: 2, uuid: 'u-food', name: 'Expenses:Food', display_name: '食品饮料', type: 'Expenses', open_date: '2026-01-01', sort_order: 0 },
]

/** 安装可控 matchMedia；innerWidth 只用于旧高级态口径，不参与 isPcInput。 */
function setViewport(width: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  ;(window as unknown as { matchMedia: unknown }).matchMedia = vi.fn((query: string) => ({
    matches: query === '(min-width:900px)' ? width >= 900 : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }))
}

async function mountSheet(props: Record<string, unknown> = {}, attach = false): Promise<VueWrapper> {
  const wrapper = mount(RecordSheet, attach ? { props, attachTo: document.body } : { props })
  await flushPromises()
  return wrapper
}

function lastExpression(): string {
  const last = h.writeDraft.mock.calls[h.writeDraft.mock.calls.length - 1]
  return last === undefined ? '' : String((last[1] as { amountExpression?: string }).amountExpression ?? '')
}

beforeEach(() => {
  h.list.mockReset().mockResolvedValue({ accounts: ACCOUNTS })
  h.commodityList.mockReset().mockResolvedValue({ commodities: [{ symbol: 'CNY' }] })
  h.create.mockReset().mockResolvedValue({ id: 1, uuid: 'pc-1', date: '2026-01-01', postings: 2, idempotent: false })
  h.update.mockReset()
  h.writeDraft.mockReset()
  document.body.classList.remove('kbd-open')
  setViewport(1024)
})

afterEach(() => {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = undefined
  document.body.innerHTML = ''
  document.body.classList.remove('kbd-open')
})

describe('F01/F02：断点基座与互斥 DOM', () => {
  it.each([
    [500, false],
    [899, false],
    [900, true],
    [1200, true],
  ])('%i 宽：键盘与 input.amt-expr 只存在其一（PC=%s）', async (width, pc) => {
    setViewport(width)
    const wrapper = await mountSheet()
    const keyboardCount = wrapper.findAll('.rs-keyboard').length
    const inputCount = wrapper.findAll('input.amt-expr').length
    if (pc) {
      expect(keyboardCount).toBe(0)
      expect(inputCount).toBe(1)
    } else {
      expect(keyboardCount).toBe(1)
      expect(inputCount).toBe(0)
    }
    expect(keyboardCount + inputCount).toBe(1)
    wrapper.unmount()
  })

  it('variant 显式覆盖 matchMedia：dialog 走 PC，sheet / fullscreen 走移动', async () => {
    for (const [variant, width, pc] of [
      ['dialog', 500, true],
      ['sheet', 1200, false],
      ['fullscreen', 1200, false],
    ] as Array<[string, number, boolean]>) {
      setViewport(width)
      const wrapper = await mountSheet({ variant })
      expect(wrapper.findAll('input.amt-expr')).toHaveLength(pc ? 1 : 0)
      expect(wrapper.findAll('.rs-keyboard')).toHaveLength(pc ? 0 : 1)
      wrapper.unmount()
    }
  })

  it('matchMedia 不可用时按移动端处理，旧测试口径不翻转', async () => {
    ;(window as unknown as { matchMedia: unknown }).matchMedia = undefined
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
    const wrapper = await mountSheet()
    expect(wrapper.findAll('.rs-keyboard')).toHaveLength(1)
    expect(wrapper.findAll('input.amt-expr')).toHaveLength(0)
    wrapper.unmount()
  })
})

describe('F09/F10/F11：PC 金额输入口', () => {
  it('字符白名单复用既有口径：1a2+b → 12+（只留白名单字符）', async () => {
    // 施工说明示例写「12+b」与白名单 [0-9.+\-*/] 冲突；铁律要求复用既有白名单，
    // 因此 b 被过滤，保留 + 作为半角运算符。
    setViewport(1200)
    const wrapper = await mountSheet()
    const input = wrapper.find('input.amt-expr')
    await input.setValue('1a2+b')
    await flushPromises()
    expect((input.element as HTMLInputElement).value).toBe('12+')
    expect(lastExpression()).toBe('12+')
    wrapper.unmount()
  })

  it('100+50 按 Enter 定点求值且不提交', async () => {
    setViewport(1200)
    const wrapper = await mountSheet()
    const input = wrapper.find('input.amt-expr')
    await input.setValue('100+50')
    await input.trigger('keydown.enter')
    await flushPromises()
    expect((input.element as HTMLInputElement).value).toBe('150.00')
    expect(lastExpression()).toBe('150.00')
    expect(h.create).not.toHaveBeenCalled()
    expect(h.update).not.toHaveBeenCalled()
    expect(wrapper.find('.js-eval-error').exists()).toBe(false)
    wrapper.unmount()
  })

  it('非法表达式按 Enter：错误可见且保存仍 disabled', async () => {
    setViewport(1200)
    const wrapper = await mountSheet()
    const input = wrapper.find('input.amt-expr')
    await input.setValue('100+')
    await input.trigger('keydown.enter')
    await flushPromises()
    expect(wrapper.find('.js-eval-error').exists()).toBe(true)
    expect(wrapper.find('.js-eval-error').text()).not.toBe('')
    expect((wrapper.find('.js-save').element as HTMLButtonElement).disabled).toBe(true)
    expect(h.create).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('F15：1/3 在 PC 与移动端都收敛到 0.33（同一 core 求值）', async () => {
    setViewport(1200)
    const pc = await mountSheet()
    const input = pc.find('input.amt-expr')
    await input.setValue('1/3')
    await input.trigger('keydown.enter')
    await flushPromises()
    expect((input.element as HTMLInputElement).value).toBe('0.33')
    pc.unmount()

    setViewport(500)
    const mobile = await mountSheet()
    for (const label of ['1', '÷', '3', '=']) {
      const key = mobile.findAll('.rs-key').find((button) => button.text() === label)
      expect(key, `键位 ${label} 不存在`).toBeDefined()
      await key!.trigger('click')
    }
    await flushPromises()
    expect(mobile.find('.js-amount').text()).toContain('0.33')
    expect(lastExpression()).toBe('0.33')
    mobile.unmount()
  })
})

describe('F02：打开聚焦与关闭归还', () => {
  it('PC 打开自动聚焦金额 input；卸载时焦点还给 opener', async () => {
    setViewport(1200)
    const opener = document.createElement('button')
    opener.textContent = '记一笔'
    document.body.appendChild(opener)
    opener.focus()
    expect(document.activeElement).toBe(opener)

    const wrapper = await mountSheet({}, true)
    await flushPromises()
    const input = wrapper.find('input.amt-expr')
    expect(document.activeElement).toBe(input.element)

    wrapper.unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it('opener 已卸载时回退 document.body', async () => {
    setViewport(1200)
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const wrapper = await mountSheet({}, true)
    await flushPromises()
    expect(document.activeElement).toBe(wrapper.find('input.amt-expr').element)

    opener.remove()
    wrapper.unmount()
    expect(document.activeElement).toBe(document.body)
  })
})

describe('Bug1 回归：PC 焦点不被金额区键盘事件抢走', () => {
  it('PC 按 Enter 求值后焦点仍在金额 input，继续敲键盘仍写入', async () => {
    setViewport(1200)
    const wrapper = await mountSheet({}, true)
    const input = wrapper.find('input.amt-expr')
    const el = input.element as HTMLInputElement
    el.focus()
    await input.setValue('100+50')
    await input.trigger('keydown.enter')
    await flushPromises()
    expect(el.value).toBe('150.00')
    expect(document.activeElement).toBe(el)
    expect(h.create).not.toHaveBeenCalled()

    // 再敲键盘（原生 input 事件）：afterEquals 解除，新表达式写入。
    el.value = '150+5'
    el.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    expect(el.value).toBe('150+5')
    expect(lastExpression()).toBe('150+5')
    wrapper.unmount()
  })

  it('PC 点金额区 / 金额显示区：焦点落到 input.amt-expr 而非 div / body', async () => {
    setViewport(1200)
    const wrapper = await mountSheet({}, true)
    const el = wrapper.find('input.amt-expr').element as HTMLInputElement

    ;(document.activeElement as HTMLElement | null)?.blur()
    await wrapper.find('.rs-amount').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(el)

    ;(document.activeElement as HTMLElement | null)?.blur()
    await wrapper.find('.amt-val').trigger('click')
    await flushPromises()
    expect(document.activeElement).toBe(el)
    wrapper.unmount()
  })

  it('PC 金额区不响应手写键盘事件：.rs-amount 上 Space 不 preventDefault', async () => {
    setViewport(1200)
    const wrapper = await mountSheet({}, true)
    const el = wrapper.find('input.amt-expr').element as HTMLInputElement
    el.focus()
    const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    wrapper.find('.rs-amount').element.dispatchEvent(event)
    await flushPromises()
    expect(event.defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(el)
    wrapper.unmount()
  })

  it('移动端回归：点金额区 / Enter / Space 仍展开自绘键盘', async () => {
    setViewport(500)
    const wrapper = await mountSheet()
    const amount = wrapper.find('.rs-amount')
    await wrapper.find('[data-act="hide-keypad"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('.rs-keyboard').exists()).toBe(false)

    await amount.trigger('click')
    await flushPromises()
    expect(wrapper.find('.rs-keyboard').exists()).toBe(true)

    await wrapper.find('[data-act="hide-keypad"]').trigger('click')
    await flushPromises()
    await amount.trigger('keydown.enter')
    await flushPromises()
    expect(wrapper.find('.rs-keyboard').exists()).toBe(true)

    await wrapper.find('[data-act="hide-keypad"]').trigger('click')
    await flushPromises()
    await amount.trigger('keydown', { key: ' ' })
    await flushPromises()
    expect(wrapper.find('.rs-keyboard').exists()).toBe(true)
    expect(wrapper.find('input.amt-expr').exists()).toBe(false)
    wrapper.unmount()
  })
})
