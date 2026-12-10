// @vitest-environment jsdom
/**
 * NlQueryInput 回归（nlq T03）：placeholder 定稿、chips 点击即提交、
 * Enter 提交、空串禁用提交、收起 emit。
 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import NlQueryInput from './NlQueryInput.vue'

enableAutoUnmount(afterEach)

describe('NlQueryInput', () => {
  it('placeholder 为定稿文案', () => {
    const wrapper = mount(NlQueryInput)
    expect(wrapper.find('[data-testid="nlq-input-field"]').attributes('placeholder')).toBe(
      '问问账：这个月钱花哪儿了？',
    )
  })

  it('渲染 4 条推荐问法 chips，点击 chip 即提交', async () => {
    const wrapper = mount(NlQueryInput)
    const chips = wrapper.findAll('.nlq-input__chip')
    expect(chips).toHaveLength(4)
    await chips[0]!.trigger('click')
    expect(wrapper.emitted('submit')?.[0]).toEqual(['这个月钱花哪儿了？'])
  })

  it('输入后点「问问」提交；空串时按钮禁用', async () => {
    const wrapper = mount(NlQueryInput)
    const go = wrapper.find('[data-testid="nlq-input-submit"]')
    expect((go.element as HTMLButtonElement).disabled).toBe(true)
    await wrapper.find('[data-testid="nlq-input-field"]').setValue('上个月花了多少')
    expect((go.element as HTMLButtonElement).disabled).toBe(false)
    await go.trigger('click')
    expect(wrapper.emitted('submit')?.[0]).toEqual(['上个月花了多少'])
  })

  it('Enter 提交并清空草稿；纯空白不提交', async () => {
    const wrapper = mount(NlQueryInput)
    const field = wrapper.find('[data-testid="nlq-input-field"]')
    await field.setValue('   ')
    await field.trigger('keydown.enter')
    expect(wrapper.emitted('submit')).toBeUndefined()
    await field.setValue('今年花了多少')
    await field.trigger('keydown.enter')
    expect(wrapper.emitted('submit')?.[0]).toEqual(['今年花了多少'])
    expect((field.element as HTMLInputElement).value).toBe('')
  })

  it('✕ 按钮发出 cancel', async () => {
    const wrapper = mount(NlQueryInput)
    await wrapper.find('[data-testid="nlq-input-cancel"]').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })
})
