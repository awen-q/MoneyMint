// @vitest-environment node
/**
 * iOS 14.8 软键盘回归：visualViewport.offsetTop 补偿的源码契约。
 *
 * 真机现象：键盘弹出后 visualViewport.height 缩小且 offsetTop > 0（可视区相对
 * layout viewport 下移），但 fixed 的遮罩 / 面板仍锚在 layout viewport 顶部，
 * 只补偿高度会让面板上半截出界、保存按钮不可见。修复需同时：
 * 1) syncVv 读 offsetTop 写入 --vvh-offset；
 * 2) 监听 visualViewport 的 scroll（iOS 先 scroll 后 resize）并成对清理；
 * 3) 面板按位移量下移，且不改变 portal 浮层的包含块 / 层级；
 * 4) 系统键盘判定覆盖所有能唤起键盘或原生 picker 的控件。
 *
 * 位移计算强依赖 visualViewport 与布局，jsdom 无布局引擎，沿用源码文本断言。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

import { describe, expect, it } from 'vitest'

const source = readFileSync(
  fileURLToPath(new URL('./RecordSheet.vue', import.meta.url)),
  'utf8',
)

/** 取样式块正文，排除模板 / script 中的同名字符串干扰。 */
const scopedCss = source.slice(source.indexOf('<style scoped>'))
/** 取首次出现的规则体（主规则在前，媒体查询里的覆盖规则在后）。 */
function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(scopedCss)
  return match?.[1] ?? ''
}

describe('iOS 14.8 软键盘 offsetTop 补偿', () => {
  it('syncVv 读取 offsetTop 并写入 --vvh-offset（同时保留 --vvh）', () => {
    expect(source).toMatch(/viewport\.offsetTop/)
    expect(source).toMatch(/setProperty\('--vvh-offset'/)
    expect(source).toMatch(/setProperty\('--vvh'/)
    // 位移方向必须在 JS 侧也锁死：offsetTop 为正表示可视区下移，面板同量下移。
    // 只锁 CSS 的话，把这里改成 -offsetTop 会让面板反向出界而测试不红。
    expect(source).toContain('${Math.round(offsetTop)}px')
    expect(source).not.toMatch(/Math\.round\(-offsetTop\)/)
  })

  it('分享浮层 Teleport 到 body，避开面板 transform 的 fixed 包含块', () => {
    // .shr 根元素是 inset:0 的 fixed 全屏层；留在 panel 内会被 transform
    // 变成以 panel 为包含块（PC 仅 460px 宽 + overflow:hidden），分享页缩成小框。
    const teleport = /<Teleport[^>]*to="body"[^>]*>([\s\S]*?)<\/Teleport>/.exec(source)
    expect(teleport, '缺少 <Teleport ... to="body"> 包裹').not.toBeNull()
    // v-if 必须挂在 Teleport 上：原来 ReceiptShareSheet 的 v-if 与后面的
    // <template v-else-if="!showSuccess"> 是同一条链，移走会让 SFC 编译失败。
    expect(teleport?.[0]).toContain('v-if="shareOpen && shareData !== null"')
    expect(source.match(/<ReceiptShareSheet/g) ?? []).toHaveLength(1)
    expect(teleport?.[1], 'ReceiptShareSheet 必须留在 Teleport 内').toContain('<ReceiptShareSheet')
  })

  it('visualViewport 的 resize / scroll 监听成对注册与移除', () => {
    expect(source).toMatch(/visualViewport\.addEventListener\('resize', syncVv\)/)
    expect(source).toMatch(/visualViewport\.addEventListener\('scroll', syncVv\)/)
    expect(source).toMatch(/visualViewport\.removeEventListener\('resize', syncVv\)/)
    expect(source).toMatch(/visualViewport\.removeEventListener\('scroll', syncVv\)/)
  })

  it('F03/F16：上下文条不新增 visualViewport 监听，全局 addEventListener 调用数不变', () => {
    expect(source.match(/visualViewport\.addEventListener\(/g) ?? []).toHaveLength(2)
    expect(source.match(/window\.addEventListener\(/g) ?? []).toHaveLength(1)
    // 6 处：window resize、vv resize/scroll、document focusin/focusout/keydown。
    expect(source.match(/\.addEventListener\(/g) ?? []).toHaveLength(6)
    // 上下文条只换 dock-rail 内容，没有新监听挂点。
    expect(source).not.toMatch(/dock-chip[\s\S]{0,400}addEventListener/)
  })

  it('卸载清理 --vvh-offset；安卓 kbd-open 兜底未被破坏', () => {
    expect(source).toMatch(/removeProperty\('--vvh-offset'\)/)
    expect(source).toMatch(/body:not\(\.kbd-open\) \.rs-mask--auto \.rs-panel/)
    expect(source).toMatch(/body:not\(\.kbd-open\) \.rs-mask--fullscreen \.rs-panel/)
  })

  it('位移施加在 .rs-panel 而非 .rs-mask，portal fixed 浮层包含块不变', () => {
    expect(ruleBody('.rs-panel')).toMatch(
      /transform:\s*translateY\(var\(--vvh-offset,\s*0px\)\)/,
    )
    // mask 一旦 transform，portal 宿主中的 fixed 浮层改以 mask 为包含块，
    // PC 的 getBoundingClientRect 锚定坐标会整体错位。
    expect(ruleBody('.rs-mask')).not.toMatch(/transform:/)
    // 宿主层级必须仍高于面板内 z-index:1，浮层才能真正置顶。
    expect(ruleBody('.rs-portal-host')).toMatch(/z-index:\s*70/)
  })

  it('系统键盘判定覆盖日期 / select / 表达式框 / 高级浮层与契约控件', () => {
    // 原前缀保持不变：RecordSheet.redesign.test.ts 的旧守卫仍匹配同一常量。
    expect(source).toMatch(/input\.inp-text, textarea\.inp-text, input\[data-rf='amt'\]/)
    const extraTargets = [
      "input[type='date']",
      'select.inp-text',
      'select.rs-select',
      'input.amt-expr',
      "select[data-rf='acc']",
      "select[data-rf='cur']",
      'input.adv-search',
    ]
    for (const target of extraTargets) {
      expect(source, `系统键盘选择器漏了 ${target}`).toContain(target)
    }
  })
})
