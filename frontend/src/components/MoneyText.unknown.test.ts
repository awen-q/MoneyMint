// @vitest-environment jsdom
/**
 * MoneyText `unknown` 档（P1 / T01）
 *
 * 余额不可信时必须直出「—」，绝不能把「—」塞给 formatMoney 再被 parseOrZero()
 * 解析成 `0.00`——那会把「拿不到余额」误显示成「余额为零」。隐私遮挡仍然优先。
 */
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import { PRIVACY_MASK } from '@/core/privacy'

import MoneyText from './MoneyText.vue'

interface MoneyTextProps {
  amount: string
  commodity?: string
  signed?: boolean
  privacy?: boolean
  size?: 'sm' | 'md' | 'lg'
  format?: 'full' | 'compact'
  unknown?: boolean
}

function mountMoney(props: MoneyTextProps) {
  return mount(MoneyText, {
    props,
    global: { plugins: [createPinia()] },
  })
}

beforeEach(() => {
  localStorage.clear()
})

describe('MoneyText：unknown 档', () => {
  it('直出「—」，不出现 0.00，也不带负数色', () => {
    const wrapper = mountMoney({ amount: '-1234.5', unknown: true })
    expect(wrapper.text()).toBe('—')
    expect(wrapper.text()).not.toContain('0.00')
    expect(wrapper.text()).not.toContain('-')
    expect(wrapper.classes()).not.toContain('money-text--negative')
  })

  it('签名 / compact / 币种都不改变「—」', () => {
    expect(mountMoney({ amount: '88', signed: true, unknown: true }).text()).toBe('—')
    expect(
      mountMoney({ amount: '88', format: 'compact', commodity: 'USD', unknown: true }).text(),
    ).toBe('—')
  })

  it('读屏文案同为「—」', () => {
    const wrapper = mountMoney({ amount: '-1', unknown: true })
    expect(wrapper.attributes('aria-label')).toBe('—')
  })

  it('隐私遮挡优先于 unknown：仍输出遮挡符', () => {
    const wrapper = mountMoney({ amount: '-1234.5', unknown: true, privacy: true })
    expect(wrapper.text()).toBe(PRIVACY_MASK)
    expect(wrapper.attributes('aria-label')).toBe('金额已隐藏')
    expect(wrapper.classes()).toContain('money-text--masked')
    expect(wrapper.classes()).not.toContain('money-text--negative')
  })

  it('默认 false 时原格式化行为零变化', () => {
    expect(mountMoney({ amount: '-1234.5' }).text()).toBe('-¥ 1,234.50')
    expect(mountMoney({ amount: '-1234.5' }).classes()).toContain('money-text--negative')
    expect(mountMoney({ amount: '1234.5', signed: true }).text()).toBe('+¥ 1,234.50')
    expect(mountMoney({ amount: '-1234', format: 'compact' }).text()).toBe('-1.2k')
  })
})
