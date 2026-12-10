// @vitest-environment jsdom
/**
 * NlConfirmBar 回归（nlq T03）：confirm 形态句式与双按钮、fallback 形态
 * 推荐问法与「去搜索页手动筛选」提示（P0 仅文案，不跳转）。
 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SUGGESTED_QUERIES } from '@/core/nlq'
import NlConfirmBar from './NlConfirmBar.vue'

enableAutoUnmount(afterEach)

describe('NlConfirmBar（confirm 形态）', () => {
  it('句式为定稿「我理解你想问的是：…。对不对？」', () => {
    const wrapper = mount(NlConfirmBar, {
      props: { mode: 'confirm', explanation: '这个月（2025年6月）的总支出' },
    })
    expect(wrapper.find('[data-testid="nlq-confirm"]').text()).toBe(
      '我理解你想问的是：这个月（2025年6月）的总支出。对不对？确认执行修改',
    )
  })

  it('[确认执行] / [修改] 分别 emit confirm / edit', async () => {
    const wrapper = mount(NlConfirmBar, { props: { mode: 'confirm', explanation: 'x' } })
    await wrapper.find('[data-testid="nlq-confirm-ok"]').trigger('click')
    await wrapper.find('[data-testid="nlq-confirm-edit"]').trigger('click')
    expect(wrapper.emitted('confirm')).toHaveLength(1)
    expect(wrapper.emitted('edit')).toHaveLength(1)
  })
})

describe('NlConfirmBar（fallback 形态）', () => {
  it('展示推荐问法 chips（缺省用词典定稿）', () => {
    const wrapper = mount(NlConfirmBar, { props: { mode: 'fallback' } })
    const chips = wrapper.findAll('.nlq-fallback__chip')
    expect(chips).toHaveLength(SUGGESTED_QUERIES.length)
  })

  it('点击 chip emit pick（不发起路由跳转）', async () => {
    const push = vi.fn()
    vi.doMock('vue-router', () => ({ useRouter: () => ({ push }) }))
    const wrapper = mount(NlConfirmBar, { props: { mode: 'fallback' } })
    await wrapper.findAll('.nlq-fallback__chip')[0]!.trigger('click')
    expect(wrapper.emitted('pick')?.[0]).toEqual([SUGGESTED_QUERIES[0]])
    expect(wrapper.findComponent({ name: 'RouterLink' }).exists()).toBe(false)
  })

  it('提示文案包含「去搜索页手动筛选」', () => {
    const wrapper = mount(NlConfirmBar, { props: { mode: 'fallback' } })
    expect(wrapper.find('[data-testid="nlq-fallback"]').text()).toContain('去搜索页手动筛选')
  })
})
