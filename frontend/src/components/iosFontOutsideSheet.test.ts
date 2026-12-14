// @vitest-environment node
/**
 * iOS 聚焦缩放回归：记一笔弹窗之外所有真实表单控件字号必须 >= 16px。
 *
 * iOS Safari 在聚焦 computed font-size < 16px 的 input/select/textarea 时，
 * 会自动放大整个页面。RecordSheet.iosFont.test.ts 已守住弹窗内部；本文件守住
 * 弹窗外此前漏网的三处控件（问一问输入框 / 导入页 textarea+目标 select /
 * 恢复页确认词输入框），并确认 SelectSheet 的 15px/14px 只是展示文本。
 *
 * vitest 默认不把 SFC 的 <style scoped> 注入 DOM，getComputedStyle 读不到这些
 * 规则，因此沿用源码文本断言：成本低，不依赖 DOM/CSS 引擎。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath, URL } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * 读取 SFC 的 scoped 样式并去掉注释，避免注释文字混进选择器列表。
 *
 * @param relativePath 相对本测试文件的 SFC 路径
 * @returns 样式块正文
 */
function scopedCssOf(relativePath: string): string {
  const source = readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8')
  const styleStart = source.indexOf('<style scoped>')
  expect(styleStart, `${relativePath} 缺少 <style scoped>`).toBeGreaterThanOrEqual(0)
  const styleEnd = source.indexOf('</style>', styleStart)
  return source.slice(styleStart, styleEnd).replace(/\/\*[\s\S]*?\*\//g, '')
}

/**
 * 按选择器取规则体，兼容逗号分隔的分组选择器。
 *
 * @param css 样式块正文
 * @param selector 精确匹配的选择器字符串（如 '.im__target'）
 * @returns 规则体内文；找不到时返回空串
 */
function ruleBodyFor(css: string, selector: string): string {
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g
  let match: RegExpExecArray | null = rulePattern.exec(css)
  while (match !== null) {
    const selectors = (match[1] ?? '')
      .split(',')
      .map((item) => item.trim())
    if (selectors.indexOf(selector) >= 0) {
      return match[2] ?? ''
    }
    match = rulePattern.exec(css)
  }
  return ''
}

/** 漏网控件清单：文件 + 选择器，字号下限统一为 16px。 */
const FOCUSABLE_CONTROLS: ReadonlyArray<{ file: string; selector: string }> = [
  { file: './nlq/NlQueryInput.vue', selector: '.nlq-input__field' },
  { file: '../views/ImportView.vue', selector: '.im__textarea' },
  { file: '../views/ImportView.vue', selector: '.im__target' },
  { file: '../views/RestoreView.vue', selector: '.rs__input' },
]

describe('iOS 聚焦缩放回归：弹窗外表单控件字号 >= 16px', () => {
  it.each(FOCUSABLE_CONTROLS)('$file 的 $selector 显式声明 >= 16px', ({ file, selector }) => {
    const body = ruleBodyFor(scopedCssOf(file), selector)
    expect(body, `缺少 ${selector} 规则`).not.toBe('')
    const sizeMatch = /font-size:\s*(\d+(?:\.\d+)?)px/.exec(body)
    expect(sizeMatch, `${selector} 应显式声明 font-size`).not.toBeNull()
    expect(Number(sizeMatch?.[1]), `${selector} 字号不得小于 16px`).toBeGreaterThanOrEqual(16)
  })

  it('SelectSheet 自身模板没有 input/select/textarea（15px/14px 为展示文本）', () => {
    const source = readFileSync(
      fileURLToPath(new URL('./shell/SelectSheet.vue', import.meta.url)),
      'utf8',
    )
    const start = source.indexOf('<template>')
    const end = source.indexOf('</template>', start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    // 只看模板：FOCUSABLE_SELECTOR 常量里的 input/select/textarea 是运行时查询串，不算控件。
    expect(source.slice(start, end)).not.toMatch(/<(input|select|textarea)\b/i)
  })
})
