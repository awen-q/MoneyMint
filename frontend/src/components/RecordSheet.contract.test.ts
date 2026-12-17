// @vitest-environment jsdom
/**
 * 「记一笔」P0 · 对外 data-* 契约与 PC 弹窗高度守卫（F16）。
 *
 * 改造只换渲染形态，不改选择器契约：.rs-meta 四 chip 的 data-field / data-role /
 * data-popover、date-* 三快捷、data-account、浮层内 data-field="date"/"fund" 全部保留；
 * PC 弹窗仍内容自适应 + 视口上限，不被固定高度裁掉动作条。
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import RecordSheet from './RecordSheet.vue'

const h = vi.hoisted(() => ({ list: vi.fn(), commodityList: vi.fn() }))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.list },
  commodityApi: { list: h.commodityList },
  transactionApi: { create: vi.fn(), update: vi.fn() },
  newIdempotencyKey: () => 'CONTRACT-KEY',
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
  { id: 1, uuid: 'u-cash', name: 'Assets:Cash', display_name: '现金', type: 'Assets' },
  { id: 2, uuid: 'u-food', name: 'Expenses:Food', display_name: '食品饮料', type: 'Expenses' },
]

const source = readFileSync(resolve(process.cwd(), 'src/components/RecordSheet.vue'), 'utf8')

beforeEach(() => {
  h.list.mockReset().mockResolvedValue({ accounts: ACCOUNTS })
  h.commodityList.mockReset().mockResolvedValue({ commodities: [{ symbol: 'CNY' }] })
  ;(window as unknown as { matchMedia: unknown }).matchMedia = undefined
  Object.defineProperty(window, 'innerWidth', { value: 500, configurable: true })
})

afterEach(() => {
  ;(window as unknown as { matchMedia: unknown }).matchMedia = undefined
})

describe('F16：data-* 契约不漂移', () => {
  it('.rs-meta 四 chip 仍带完整 data-field / data-role / data-popover', async () => {
    const wrapper = mount(RecordSheet)
    await flushPromises()
    const meta = wrapper.find('.rs-meta')
    const chips = meta.findAll('button')
    expect(chips.map((chip) => chip.attributes('data-field'))).toEqual(['date', 'fund', 'tags', 'flag'])
    for (const chip of chips) {
      expect(chip.attributes('data-role')).toBe('chip')
      expect(chip.attributes('data-popover')).toBeTruthy()
    }
    wrapper.unmount()
  })

  it('date-* 三快捷 / data-account / 浮层内 date、fund 契约控件仍在源码中', () => {
    for (const act of ['date-today', 'date-yesterday', 'date-day-before']) {
      expect(source, `缺 ${act}`).toContain(`data-act="${act}"`)
    }
    expect(source).toContain(':data-account="acc.id"')
    expect(source).toContain('data-field="date"')
    expect(source).toContain('data-role="input"')
    expect(source).toContain('data-field="fund"')
    // 上下文 chip 也带 date / fund 字段身份，但用独立类，不覆盖 meta chip。
    expect(source).toContain('class="dock-chip js-ctx-date"')
    expect(source).toContain('class="dock-chip js-ctx-fund"')
  })

  it('浮层仍 Teleport 到 .rs-portal-host', () => {
    expect(source).toContain('<Teleport v-if="portalHostEl" :to="portalHostEl">')
    expect(source).toContain('class="rs-portal-host"')
  })
})

describe('F16：PC 弹窗高度断言', () => {
  it('高度内容自适应 + 视口上限，body 保留内部滚动', () => {
    expect(source).not.toMatch(/height:\s*min\(520px,\s*88vh\)/)
    expect(source).toMatch(/height:\s*auto;/)
    expect(source).toMatch(/max-height:\s*min\(720px,\s*calc\(var\(--vvh,\s*100vh\)\s*-\s*16px\)\)/)
    expect(source).toMatch(/\.rs-mask--auto \.rs-body[\s\S]*?min-height:\s*0/)
    expect(source).toMatch(/\.rs-body[\s\S]*?overflow-y:\s*auto/)
  })
})
