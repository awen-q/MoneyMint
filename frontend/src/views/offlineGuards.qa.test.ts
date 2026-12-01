// @vitest-environment jsdom
/**
 * D1 复验：离线禁用清单（导入 / 还原 / 账户详情写入口）独立测试。
 *
 * 与工程师的 offlineGuards.test.ts 独立重写，补强两点：
 * - 账户详情页在线回归包含「关户」（工程师只测了 3 个）；
 * - 导入 / 恢复不仅断言按钮 disabled，还断言**在线时确实会发请求**（证明守卫没写宽）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'

import AccountDetailView from '@/views/AccountDetailView.vue'
import ChangePasswordView from '@/views/ChangePasswordView.vue'
import DataSafetyView from '@/views/DataSafetyView.vue'
import ImportView from '@/views/ImportView.vue'
import RestoreView from '@/views/RestoreView.vue'

const h = vi.hoisted(() => ({
  offline: true as boolean,
  mustChange: false as boolean,
  accountList: vi.fn(),
  accountClose: vi.fn(),
  txnList: vi.fn(),
  backupList: vi.fn(),
  importPreview: vi.fn(),
  importExecute: vi.fn(),
  importUndo: vi.fn(),
  restorePreview: vi.fn(),
  restoreExecute: vi.fn(),
  push: vi.fn(),
}))

vi.mock('@/api/client', () => ({
  accountApi: { list: h.accountList, close: h.accountClose, create: vi.fn(), update: vi.fn() },
  balanceApi: { preview: vi.fn(), set: vi.fn() },
  openingApi: { get: vi.fn(), set: vi.fn() },
  transactionApi: { list: h.txnList },
  backupApi: { list: h.backupList, run: vi.fn(), download: vi.fn() },
  exportApi: { beancount: vi.fn(), archive: vi.fn() },
  identityApi: { check: vi.fn() },
  importApi: { preview: h.importPreview, execute: h.importExecute, undo: h.importUndo },
  restoreApi: { preview: h.restorePreview, execute: h.restoreExecute },
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '1' }, query: {} }),
  useRouter: () => ({ push: h.push, replace: vi.fn(), back: vi.fn() }),
}))

vi.mock('@/stores/session', () => ({
  useSessionStore: () => ({
    ledgerId: 7,
    ledgerName: '家用账本',
    defaultCommodity: 'CNY',
    isViewer: false,
    get isOffline() {
      return h.offline
    },
    get mustChangePassword() {
      return h.mustChange
    },
    get user() {
      return {
        id: 1,
        username: 'boss',
        display_name: '老板',
        role: 'owner',
        is_admin: true,
        must_change_password: false,
      }
    },
    markGuest: vi.fn(),
    ledgers: [{ id: 7, name: '家用账本', opening_date: '2026-01-01', role: 'owner' }],
  }),
}))

vi.mock('@/stores/privacy', () => ({ usePrivacyStore: () => ({ enabled: false }) }))

const ACCOUNT = {
  id: 1,
  uuid: 'a-1',
  name: 'Assets:Cash',
  display_name: '招商储蓄',
  type: 'Assets',
  open_date: '2026-01-01',
  balances: { CNY: '0.00' },
}

function byText(wrapper: VueWrapper, text: string) {
  return wrapper.findAll('button').find((button) => button.text().includes(text))
}

function disabled(element: unknown): boolean {
  return (element as HTMLButtonElement).disabled === true
}

beforeEach(() => {
  h.offline = true
  h.mustChange = false
  h.accountList.mockReset()
  h.accountList.mockResolvedValue({ accounts: [ACCOUNT] })
  h.accountClose.mockReset()
  h.txnList.mockReset()
  h.txnList.mockResolvedValue({ transactions: [] })
  h.backupList.mockReset()
  h.backupList.mockResolvedValue({ items: [] })
  h.importPreview.mockReset()
  h.importPreview.mockResolvedValue({
    valid: true,
    title: '午餐',
    target: 'current',
    ledger_name: '家用账本',
    new_accounts: 0,
    reuse_accounts: 2,
    new_transactions: 1,
    skip_transactions: 0,
    new_commodities: 0,
    pad_balance: [],
    conflicts: [],
    duplicate: false,
    warnings: [],
  })
  h.importExecute.mockReset()
  h.importUndo.mockReset()
  h.restorePreview.mockReset()
  h.restorePreview.mockResolvedValue({
    source: 'ledger.db',
    valid: true,
    backup: { users: 1, ledgers: 1, accounts: 2, transactions: 0 },
    current: { users: 1, ledgers: 1, accounts: 2, transactions: 0 },
    schema_version: 18,
    current_version: 18,
    warnings: [],
  })
  h.restoreExecute.mockReset()
  h.push.mockReset()
})

describe('D1-a 数据安全页：导入 / 还原入口', () => {
  it('离线：两个入口 disabled + 提示；在线：可点且真的跳转', async () => {
    const offlineWrapper = mount(DataSafetyView)
    await flushPromises()
    expect(disabled(byText(offlineWrapper, '导入 Beancount')!.element)).toBe(true)
    expect(disabled(byText(offlineWrapper, '还原备份')!.element)).toBe(true)
    expect(offlineWrapper.text()).toContain('需联网后才能操作')
    // 禁用时点击不应触发导航。
    await byText(offlineWrapper, '导入 Beancount')!.trigger('click')
    expect(h.push).not.toHaveBeenCalled()
    offlineWrapper.unmount()

    h.offline = false
    const onlineWrapper = mount(DataSafetyView)
    await flushPromises()
    expect(disabled(byText(onlineWrapper, '导入 Beancount')!.element)).toBe(false)
    await byText(onlineWrapper, '导入 Beancount')!.trigger('click')
    expect(h.push).toHaveBeenCalledWith({ name: 'import' })
    onlineWrapper.unmount()
  })
})

describe('D1-b 账户详情页：四个写入口', () => {
  it('离线：期初 / 校准 / 编辑展示 / 关户 全部 disabled + 提示', async () => {
    const wrapper = mount(AccountDetailView)
    await flushPromises()
    for (const label of ['期初余额设置', '余额校准', '编辑展示', '关闭账户']) {
      const button = byText(wrapper, label)
      expect(button, `按钮「${label}」不存在`).toBeDefined()
      expect(disabled(button!.element), `离线时「${label}」应禁用`).toBe(true)
    }
    // 只读入口不受影响。
    expect(disabled(byText(wrapper, '在全局流水中查看本账户')!.element)).toBe(false)
    expect(wrapper.find('.js-offline-need-network').exists()).toBe(true)
    wrapper.unmount()
  })

  it('在线回归：四个写入口均不被误禁用（含关户）', async () => {
    h.offline = false
    const wrapper = mount(AccountDetailView)
    await flushPromises()
    for (const label of ['期初余额设置', '余额校准', '编辑展示', '关闭账户']) {
      expect(disabled(byText(wrapper, label)!.element), `在线时「${label}」不应禁用`).toBe(false)
    }
    expect(wrapper.find('.js-offline-need-network').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('D1-c 导入向导：整页离线拦截', () => {
  it('离线：提示 + 预检 disabled + 点击不发请求', async () => {
    const wrapper = mount(ImportView)
    await flushPromises()
    expect(wrapper.find('.js-offline-need-network').exists()).toBe(true)

    await wrapper.find('textarea').setValue('2026-01-01 * "午餐"\n  Expenses:Food  -10.00 CNY\n  Assets:Cash   10.00 CNY')
    await flushPromises()

    const preview = byText(wrapper, '解析预览')!
    expect(disabled(preview.element)).toBe(true)
    await preview.trigger('click')
    await flushPromises()
    expect(h.importPreview).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('需联网后才能操作')
    wrapper.unmount()
  })

  it('在线回归：同样的输入可以正常发预检请求（守卫未写宽）', async () => {
    h.offline = false
    const wrapper = mount(ImportView)
    await flushPromises()

    await wrapper.find('textarea').setValue('2026-01-01 * "午餐"\n  Expenses:Food  -10.00 CNY\n  Assets:Cash   10.00 CNY')
    await flushPromises()

    const preview = byText(wrapper, '解析预览')!
    expect(disabled(preview.element)).toBe(false)
    await preview.trigger('click')
    await flushPromises()
    expect(h.importPreview).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('执行 / 撤销：在线可用，离线后按钮禁用且函数早退不发请求', async () => {
    h.offline = false
    h.importExecute.mockResolvedValue({
      mode: 'current',
      ledger_id: 7,
      ledger_name: '家用账本',
      import_batch_id: 'batch-qa-1',
      created_transactions: 1,
      skipped_transactions: 0,
      reused_accounts: 2,
      new_accounts: 0,
      new_commodities: 0,
    })
    const wrapper = mount(ImportView)
    await flushPromises()

    await wrapper.find('textarea').setValue('2026-01-01 * "午餐"\n  Expenses:Food  -10.00 CNY\n  Assets:Cash   10.00 CNY')
    await flushPromises()
    await byText(wrapper, '解析预览')!.trigger('click')
    await flushPromises()

    const execute = byText(wrapper, '执行导入')!
    expect(disabled(execute.element)).toBe(false)
    await execute.trigger('click')
    await flushPromises()
    expect(h.importExecute).toHaveBeenCalledTimes(1)

    // 导入结果页出现「撤销」；此时切离线并强制重渲染，按钮必须禁用、点击不发请求。
    const undo = byText(wrapper, '撤销本次导入')!
    expect(disabled(undo.element)).toBe(false)
    h.offline = true
    ;(wrapper.vm as unknown as { $forceUpdate: () => void }).$forceUpdate()
    await flushPromises()
    expect(disabled(byText(wrapper, '撤销本次导入')!.element)).toBe(true)
    await byText(wrapper, '撤销本次导入')!.trigger('click')
    await flushPromises()
    expect(h.importUndo).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('需联网后才能操作')
    wrapper.unmount()
  })
})

describe('D1-d 恢复向导：整页离线拦截', () => {
  async function chooseFile(wrapper: VueWrapper): Promise<void> {
    const input = wrapper.find('input[type="file"]').element as HTMLInputElement
    Object.defineProperty(input, 'files', {
      value: [new File(['sqlite'], 'ledger.db')],
      configurable: true,
    })
    input.dispatchEvent(new Event('change'))
    await flushPromises()
  }

  it('离线：提示 + 预检 disabled + 点击不发请求', async () => {
    const wrapper = mount(RestoreView)
    await flushPromises()
    expect(wrapper.find('.js-offline-need-network').exists()).toBe(true)
    await chooseFile(wrapper)

    const preview = byText(wrapper, '开始预检')!
    expect(disabled(preview.element)).toBe(true)
    await preview.trigger('click')
    await flushPromises()
    expect(h.restorePreview).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('需联网后才能操作')
    wrapper.unmount()
  })

  it('在线回归：选文件后可正常发预检请求（守卫未写宽）', async () => {
    h.offline = false
    const wrapper = mount(RestoreView)
    await flushPromises()
    await chooseFile(wrapper)

    const preview = byText(wrapper, '开始预检')!
    expect(disabled(preview.element)).toBe(false)
    await preview.trigger('click')
    await flushPromises()
    expect(h.restorePreview).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('执行还原：在线可用；离线后按钮禁用且函数早退不发请求', async () => {
    h.offline = false
    const wrapper = mount(RestoreView)
    await flushPromises()
    await chooseFile(wrapper)
    await byText(wrapper, '开始预检')!.trigger('click')
    await flushPromises()

    // 进入确认步骤：输入固定确认词后解锁「执行还原」。
    const confirmInput = wrapper.find('input[type="text"]')
    await confirmInput.setValue('RESTORE')
    await flushPromises()

    const execute = byText(wrapper, '执行还原')!
    expect(disabled(execute.element)).toBe(false)

    h.offline = true
    ;(wrapper.vm as unknown as { $forceUpdate: () => void }).$forceUpdate()
    await flushPromises()
    const offlineExecute = byText(wrapper, '执行还原')!
    expect(disabled(offlineExecute.element)).toBe(true)
    await offlineExecute.trigger('click')
    await flushPromises()
    expect(h.restoreExecute).not.toHaveBeenCalled()
    wrapper.unmount()
  })
})

describe('D3 改密页：428 在线 vs 真断网', () => {
  it('428 场景（mustChangePassword=true + 在线）：保存可用、无离线提示', async () => {
    h.offline = false
    h.mustChange = true
    const wrapper = mount(ChangePasswordView)
    await flushPromises()

    const submit = wrapper.find('.js-pwd-submit')
    expect((submit.element as HTMLButtonElement).disabled).toBe(false)
    expect(wrapper.find('.js-offline-need-network').exists()).toBe(false)
    wrapper.unmount()
  })

  it('真断网 + 强制改密：保存禁用，并给出专门的「修改密码需要联网」提示', async () => {
    h.offline = true
    h.mustChange = true
    const wrapper = mount(ChangePasswordView)
    await flushPromises()

    const submit = wrapper.find('.js-pwd-submit')
    expect((submit.element as HTMLButtonElement).disabled).toBe(true)
    const hint = wrapper.find('.js-offline-need-network')
    expect(hint.exists()).toBe(true)
    expect(hint.text()).toContain('修改密码需要联网')
    wrapper.unmount()
  })

  it('真断网 + 非强制改密：用通用「需联网后才能操作」文案', async () => {
    h.offline = true
    h.mustChange = false
    const wrapper = mount(ChangePasswordView)
    await flushPromises()

    expect(wrapper.find('.js-offline-need-network').text()).toContain('需联网后才能操作')
    wrapper.unmount()
  })
})
