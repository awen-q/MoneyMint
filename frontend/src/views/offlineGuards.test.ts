// @vitest-environment jsdom
/**
 * D1：离线（AC9）禁用清单闭合回归。
 *
 * 批 1a 只覆盖了「账户 / 分类 / 币种 / 成员 / 数据安全导出」这些写入口，
 * QA 独立验证发现三处漏网：
 *  - 数据安全页的「导入 Beancount / 还原备份」入口按钮；
 *  - 导入向导 / 恢复向导两个整页（全文件无任何离线判断）；
 *  - 账户详情页的四个写按钮（期初 / 校准 / 编辑展示 / 关户）。
 *
 * 本文件只测「离线时这些入口不可点 + 有可读提示」，以及在线时不被误禁用
 * （防止守卫写宽，把在线用户也一起挡了）。路由拦截另见 router/index.offline.test.ts。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'

import AccountDetailView from '@/views/AccountDetailView.vue'
import ChangePasswordView from '@/views/ChangePasswordView.vue'
import DataSafetyView from '@/views/DataSafetyView.vue'
import ImportView from '@/views/ImportView.vue'
import RestoreView from '@/views/RestoreView.vue'

const h = vi.hoisted(() => ({
  offline: true as boolean,
  isAdmin: true as boolean,
  mustChangePassword: false as boolean,
  accountList: vi.fn(),
  accountClose: vi.fn(),
  txnList: vi.fn(),
  backupList: vi.fn(),
  backupRun: vi.fn(),
  backupDownload: vi.fn(),
  exportBeancount: vi.fn(),
  exportArchive: vi.fn(),
  identityCheck: vi.fn(),
  importPreview: vi.fn(),
  importExecute: vi.fn(),
  importUndo: vi.fn(),
  restorePreview: vi.fn(),
  restoreExecute: vi.fn(),
  markGuest: vi.fn(),
}))

/** 四个视图 + 其子组件用到的全部 api 入口（超集，避免逐个文件裁）。 */
vi.mock('@/api/client', () => ({
  accountApi: { list: h.accountList, close: h.accountClose, create: vi.fn(), update: vi.fn() },
  balanceApi: { preview: vi.fn(), set: vi.fn() },
  openingApi: { get: vi.fn(), set: vi.fn() },
  transactionApi: { list: h.txnList },
  backupApi: { list: h.backupList, run: h.backupRun, download: h.backupDownload },
  exportApi: { beancount: h.exportBeancount, archive: h.exportArchive },
  identityApi: { check: h.identityCheck },
  importApi: { preview: h.importPreview, execute: h.importExecute, undo: h.importUndo },
  restoreApi: { preview: h.restorePreview, execute: h.restoreExecute },
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '1' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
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
      return h.mustChangePassword
    },
    get user() {
      return {
        id: 1,
        username: 'boss',
        display_name: '老板',
        role: 'owner',
        is_admin: h.isAdmin,
        must_change_password: false,
      }
    },
    markGuest: h.markGuest,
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

/** 按文案找按钮（只看包含关系，不吃 i18n 括号细节）。 */
function buttonByText(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('button').find((button) => button.text().includes(text))
}

function isDisabled(element: unknown): boolean {
  return (element as HTMLButtonElement).disabled === true
}

beforeEach(() => {
  h.offline = true
  h.isAdmin = true
  h.mustChangePassword = false
  h.accountList.mockReset()
  h.accountList.mockResolvedValue({ accounts: [ACCOUNT] })
  h.accountClose.mockReset()
  h.txnList.mockReset()
  h.txnList.mockResolvedValue({ transactions: [] })
  h.backupList.mockReset()
  h.backupList.mockResolvedValue({ items: [] })
  h.backupRun.mockReset()
  h.backupDownload.mockReset()
  h.exportBeancount.mockReset()
  h.exportArchive.mockReset()
  h.identityCheck.mockReset()
  h.importPreview.mockReset()
  h.importExecute.mockReset()
  h.importUndo.mockReset()
  h.restorePreview.mockReset()
  h.restoreExecute.mockReset()
  h.markGuest.mockReset()
})

describe('D1：账户详情页四个写入口', () => {
  it('离线时 期初 / 余额校准 / 编辑展示 / 关户 全部 disabled，并给出「需联网」提示', async () => {
    const wrapper = mount(AccountDetailView, { attachTo: document.body })
    await flushPromises()

    for (const label of ['期初余额设置', '余额校准', '编辑展示', '关闭账户']) {
      const button = buttonByText(wrapper, label)
      expect(button, `按钮「${label}」不存在`).toBeDefined()
      expect(isDisabled(button!.element), `离线时「${label}」应禁用`).toBe(true)
    }
    // 只读入口不受影响（跳全局流水不算写操作）。
    expect(isDisabled(buttonByText(wrapper, '在全局流水中查看本账户')?.element)).toBe(false)
    expect(wrapper.find('.js-offline-need-network').exists()).toBe(true)
    expect(wrapper.text()).toContain('需联网后才能操作')
    wrapper.unmount()
  })

  it('回归保护：在线时四个写入口不被误禁用（守卫不得写宽）', async () => {
    h.offline = false
    const wrapper = mount(AccountDetailView, { attachTo: document.body })
    await flushPromises()

    for (const label of ['期初余额设置', '余额校准', '编辑展示']) {
      expect(isDisabled(buttonByText(wrapper, label)!.element), `在线时「${label}」不应禁用`).toBe(false)
    }
    expect(wrapper.find('.js-offline-need-network').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('D1：数据安全页导入 / 还原入口', () => {
  it('离线时「导入 Beancount」「还原备份」禁用且带提示，在线时可用', async () => {
    const offlineWrapper = mount(DataSafetyView)
    await flushPromises()
    expect(isDisabled(buttonByText(offlineWrapper, '导入 Beancount')!.element)).toBe(true)
    expect(isDisabled(buttonByText(offlineWrapper, '还原备份')!.element)).toBe(true)
    expect(offlineWrapper.text()).toContain('需联网后才能操作')
    offlineWrapper.unmount()

    h.offline = false
    const onlineWrapper = mount(DataSafetyView)
    await flushPromises()
    expect(isDisabled(buttonByText(onlineWrapper, '导入 Beancount')!.element)).toBe(false)
    expect(isDisabled(buttonByText(onlineWrapper, '还原备份')!.element)).toBe(false)
    onlineWrapper.unmount()
  })
})

describe('D1：导入向导整页离线拦截', () => {
  it('离线时页首提示「需联网」，预检按钮禁用且点击也不发请求', async () => {
    const wrapper = mount(ImportView)
    await flushPromises()

    expect(wrapper.find('.js-offline-need-network').exists()).toBe(true)

    const setTextarea = wrapper.find('textarea')
    await setTextarea.setValue('2026-01-01 * "午餐"\n  Expenses:Food  -10.00 CNY\n  Assets:Cash   10.00 CNY')
    await flushPromises()

    const preview = buttonByText(wrapper, '解析预览')
    expect(preview, '预检按钮不存在').toBeDefined()
    expect(isDisabled(preview!.element)).toBe(true)

    // 即便事件绕过了 disabled，函数层的离线守卫也必须拦住。
    await preview!.trigger('click')
    await flushPromises()
    expect(h.importPreview).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('需联网后才能操作')
    wrapper.unmount()
  })
})

describe('D1：恢复向导整页离线拦截', () => {
  it('离线时页首提示「需联网」，选文件后预检仍禁用且点击不发请求', async () => {
    const wrapper = mount(RestoreView)
    await flushPromises()

    expect(wrapper.find('.js-offline-need-network').exists()).toBe(true)

    const input = wrapper.find('input[type="file"]').element as HTMLInputElement
    Object.defineProperty(input, 'files', {
      value: [new File(['sqlite'], 'ledger.db')],
      configurable: true,
    })
    input.dispatchEvent(new Event('change'))
    await flushPromises()

    const preview = buttonByText(wrapper, '开始预检')
    expect(preview, '预检按钮不存在').toBeDefined()
    expect(isDisabled(preview!.element)).toBe(true)

    await preview!.trigger('click')
    await flushPromises()
    expect(h.restorePreview).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('需联网后才能操作')
    wrapper.unmount()
  })
})

describe('D3：改密页的离线边界（428 在线 vs 真断网）', () => {
  it('428 强改密（网络正常 → isOffline=false）：保存键可用，不被离线 guard 误禁', async () => {
    h.offline = false
    h.mustChangePassword = true
    const wrapper = mount(ChangePasswordView)
    await flushPromises()

    const submit = wrapper.find('.js-pwd-submit')
    expect(submit.exists()).toBe(true)
    expect(isDisabled(submit.element)).toBe(false)
    // 在线态不该出现「需联网」提示
    expect(wrapper.find('.js-offline-need-network').exists()).toBe(false)
    wrapper.unmount()
  })

  it('真断网 + 强制改密：保存键禁用，并明确说明「修改密码需要联网」', async () => {
    h.offline = true
    h.mustChangePassword = true
    const wrapper = mount(ChangePasswordView)
    await flushPromises()

    expect(isDisabled(wrapper.find('.js-pwd-submit').element)).toBe(true)
    const hint = wrapper.find('.js-offline-need-network')
    expect(hint.exists()).toBe(true)
    expect(hint.text()).toContain('修改密码需要联网')
    wrapper.unmount()
  })
})
