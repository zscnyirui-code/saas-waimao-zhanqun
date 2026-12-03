// C3-PUCK-C 验收（规格 docs/engineering/c3-puck-c-spec.md 第 A.1、A.2 节）：整站样式覆盖项的合并、恢复默认、校验与对比度预览。
// 由非实现方编写并锁定，实现者不得修改。
//
// 假设：
// - 基础 tokens 取渲染器内置主题 lighting-studio（BUILTIN_THEMES[0]），它本身满足 4.5:1，对比度问题为空。
// - “恢复默认”只按单项传 null 测（如 color.primary: null）；整组传 null（color: null）规格没写，不测。
// - 某组里的项全部恢复默认后，结果里这一组是空对象还是不出现，规格没写，只断言该项不在结果里、套到主题上等于主题值。
// - edit 不是对象（字符串、数字）时按非法输入拒绝；edit 为 null 的语义规格没写，不测。

import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import {
  applyOverrides,
  checkContrast,
  FONT_FAMILIES,
  type ThemeOverrides,
  type ThemeTokens,
  themeOverridesSchema,
  themeTokensSchema,
} from '@platform/sitespec'
import { describe, expect, it } from 'vitest'
import { applyThemeEdit, themePreview } from '../src/editor/theme-edit.ts'

type EditResult = { ok: true; overrides: ThemeOverrides } | { ok: false; issues: string[] }

const baseTokens = (): ThemeTokens => structuredClone(BUILTIN_THEMES[0]!.tokens) as ThemeTokens

function edit(current: ThemeOverrides, e: unknown): EditResult {
  let r: EditResult | undefined
  expect(() => {
    r = applyThemeEdit(current, e) as EditResult
  }).not.toThrow()
  return r as EditResult
}

function expectOk(current: ThemeOverrides, e: unknown): ThemeOverrides {
  const r = edit(current, e)
  expect(r.ok, r.ok ? '' : JSON.stringify((r as { issues: string[] }).issues)).toBe(true)
  const o = (r as { ok: true; overrides: ThemeOverrides }).overrides
  // 结果必须能过 schema
  expect(themeOverridesSchema.safeParse(o).success).toBe(true)
  return o
}

function expectRejected(current: ThemeOverrides, e: unknown): string[] {
  const r = edit(current, e)
  expect(r.ok).toBe(false)
  const issues = (r as { ok: false; issues: string[] }).issues
  expect(Array.isArray(issues)).toBe(true)
  expect(issues.length).toBeGreaterThan(0)
  for (const i of issues) expect(typeof i).toBe('string')
  expect(Object.hasOwn(r as object, 'overrides')).toBe(false)
  return issues
}

// ================================================================ A.1

describe('A.1 applyThemeEdit 合并', () => {
  it('空覆盖项上改品牌色', () => {
    expect(expectOk({}, { color: { primary: '#112233' } })).toEqual({ color: { primary: '#112233' } })
  })

  it('与当前覆盖项深合并：同组别的项保留，另一组新增', () => {
    const current: ThemeOverrides = { color: { primary: '#112233', accent: '#445566' }, font: { heading: 'inter' } }
    const o = expectOk(current, { color: { accent: '#778899' }, font: { body: 'manrope' } })
    expect(o).toEqual({ color: { primary: '#112233', accent: '#778899' }, font: { heading: 'inter', body: 'manrope' } })
  })

  it('只改字体时颜色组原样保留', () => {
    const current: ThemeOverrides = { color: { text: '#000000', background: '#ffffff' } }
    const o = expectOk(current, { font: { heading: 'noto-serif' } })
    expect(o).toEqual({ color: { text: '#000000', background: '#ffffff' }, font: { heading: 'noto-serif' } })
  })

  it('空 edit 不改变覆盖项', () => {
    const current: ThemeOverrides = { color: { primary: '#112233' }, font: { body: 'inter' } }
    expect(expectOk(current, {})).toEqual(current)
  })

  it('FONT_FAMILIES 里每一种字体都可以用于标题与正文', () => {
    for (const f of FONT_FAMILIES) {
      expect(expectOk({}, { font: { heading: f, body: f } })).toEqual({ font: { heading: f, body: f } })
    }
  })

  it('大写十六进制颜色合法（按 schema）', () => {
    expect(expectOk({}, { color: { accent: '#ABCDEF' } })).toEqual({ color: { accent: '#ABCDEF' } })
  })
})

describe('A.1 applyThemeEdit 传 null 恢复默认', () => {
  it('颜色项传 null：从结果里删掉，同组别的项保留', () => {
    const current: ThemeOverrides = { color: { primary: '#112233', accent: '#445566' }, font: { heading: 'inter' } }
    const o = expectOk(current, { color: { primary: null } })
    expect(Object.hasOwn(o.color ?? {}, 'primary')).toBe(false)
    expect(o.color?.accent).toBe('#445566')
    expect(o.font).toEqual({ heading: 'inter' })
    // 套到主题上等于主题自己的值
    const base = baseTokens()
    expect(applyOverrides(base, o).color.primary).toBe(base.color.primary)
    expect(applyOverrides(base, o).color.accent).toBe('#445566')
  })

  it('字体项传 null：从结果里删掉', () => {
    const current: ThemeOverrides = { font: { heading: 'manrope', body: 'inter' } }
    const o = expectOk(current, { font: { heading: null } })
    expect(Object.hasOwn(o.font ?? {}, 'heading')).toBe(false)
    expect(o.font?.body).toBe('inter')
    const base = baseTokens()
    expect(applyOverrides(base, o).font.heading).toBe(base.font.heading)
  })

  it('组里唯一一项恢复默认后，套到主题上整组都是主题值', () => {
    const o = expectOk({ color: { primary: '#112233' } }, { color: { primary: null } })
    expect(Object.hasOwn(o.color ?? {}, 'primary')).toBe(false)
    const base = baseTokens()
    expect(applyOverrides(base, o)).toEqual(base)
  })

  it('对本来就没覆盖的项传 null 不出错，结果不变', () => {
    const current: ThemeOverrides = { color: { accent: '#445566' } }
    const o = expectOk(current, { color: { primary: null } })
    expect(o.color).toEqual({ accent: '#445566' })
  })

  it('同一次里一项恢复默认、一项设新值', () => {
    const o = expectOk({ color: { primary: '#112233' } }, { color: { primary: null, accent: '#000000' } })
    expect(o).toEqual({ color: { accent: '#000000' } })
  })

  it('同一个恢复默认重复做多次，结果一致', () => {
    const current: ThemeOverrides = { color: { primary: '#112233', accent: '#445566' } }
    const once = expectOk(current, { color: { primary: null } })
    const twice = expectOk(once, { color: { primary: null } })
    expect(twice).toEqual(once)
  })
})

describe('A.1 applyThemeEdit 拒绝非法输入', () => {
  it('颜色不是 #rrggbb 时拒绝', () => {
    for (const bad of ['#abc', 'red', '#12345g', '112233', '#1122334', 'rgb(0,0,0)', '', 123, true, {}]) {
      expectRejected({}, { color: { primary: bad } })
    }
  })

  it('字体不在 FONT_FAMILIES 里时拒绝', () => {
    for (const bad of ['comic-sans', 'Inter', 'arial', '', 1]) {
      expectRejected({}, { font: { heading: bad } })
      expectRejected({}, { font: { body: bad } })
    }
  })

  it('顶层多余键拒绝（只能改颜色和字体）', () => {
    expectRejected({}, { color: { primary: '#112233' }, spacing: { unit: 4 } })
    expectRejected({}, { radius: { sm: 2 } })
    expectRejected({}, { shadow: 'none' })
  })

  it('颜色组里未知的颜色名拒绝', () => {
    expectRejected({}, { color: { brand: '#112233' } })
  })

  it('字体组里除 heading、body 以外的键拒绝（字号、比例、字重跟主题走）', () => {
    expectRejected({}, { font: { baseSize: 18 } })
    expectRejected({}, { font: { scale: 1.2 } })
    expectRejected({}, { font: { headingWeight: 800 } })
  })

  it('原型污染键拒绝或被忽略，都不能污染 Object.prototype', () => {
    const e = JSON.parse('{"color":{"__proto__":{"polluted":"#000000"}},"__proto__":{"polluted2":1}}')
    edit({}, e)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined()
  })

  it('edit 不是对象时拒绝', () => {
    expectRejected({}, 'primary=#112233')
    expectRejected({}, 42)
  })

  it('一处非法整体拒绝：合法的部分也不生效', () => {
    const issues = expectRejected({ color: { primary: '#112233' } }, { color: { accent: '#000000', text: 'black' } })
    expect(issues.length).toBeGreaterThan(0)
  })
})

describe('A.1 applyThemeEdit 不改入参', () => {
  it('成功时不改 current 与 edit，返回值与入参不共享可变结构', () => {
    const current: ThemeOverrides = { color: { primary: '#112233', accent: '#445566' }, font: { heading: 'inter' } }
    const e = { color: { primary: null, text: '#000000' }, font: { body: 'manrope' } }
    const sc = structuredClone(current)
    const se = structuredClone(e)
    const o = expectOk(current, e)
    expect(current).toEqual(sc)
    expect(e).toEqual(se)
    ;(o.color as Record<string, string>).accent = '#ffffff'
    ;(o.font as Record<string, string>).heading = 'manrope'
    expect(current).toEqual(sc)
  })

  it('入参被冻结时照常工作（证明没有原地修改）', () => {
    const current = Object.freeze({ color: Object.freeze({ primary: '#112233' }), font: Object.freeze({ heading: 'inter' as const }) }) as ThemeOverrides
    const e = Object.freeze({ color: Object.freeze({ primary: null, accent: '#000000' }) })
    const o = expectOk(current, e)
    expect(o).toEqual({ color: { accent: '#000000' }, font: { heading: 'inter' } })
  })

  it('失败时也不改 current', () => {
    const current: ThemeOverrides = { color: { primary: '#112233' } }
    const sc = structuredClone(current)
    expectRejected(current, { color: { primary: 'nope' } })
    expect(current).toEqual(sc)
  })
})

// ================================================================ A.2

describe('A.2 themePreview', () => {
  it('没有覆盖项时 tokens 等于主题本身，内置主题没有对比度问题', () => {
    const base = baseTokens()
    const r = themePreview(base, {})
    expect(r.tokens).toEqual(base)
    expect(r.contrast).toEqual([])
  })

  it('tokens 反映覆盖的颜色与字体，其余跟主题走，且过 themeTokensSchema', () => {
    const base = baseTokens()
    const r = themePreview(base, { color: { accent: '#5b21b6' }, font: { heading: 'noto-serif', body: 'manrope' } })
    expect(r.tokens.color.accent).toBe('#5b21b6')
    expect(r.tokens.font.heading).toBe('noto-serif')
    expect(r.tokens.font.body).toBe('manrope')
    expect(r.tokens.color.primary).toBe(base.color.primary)
    expect(r.tokens.font.baseSize).toBe(base.font.baseSize)
    expect(r.tokens.radius).toEqual(base.radius)
    expect(r.tokens.spacing).toEqual(base.spacing)
    expect(themeTokensSchema.safeParse(r.tokens).success).toBe(true)
  })

  it('与 applyOverrides + checkContrast 的结果一致', () => {
    const base = baseTokens()
    const overrides: ThemeOverrides = { color: { primary: '#ffff00', textMuted: '#bbbbbb' }, font: { body: 'inter' } }
    const r = themePreview(base, overrides)
    const expectedTokens = applyOverrides(base, overrides)
    expect(r.tokens).toEqual(expectedTokens)
    expect(r.contrast).toEqual(checkContrast(expectedTokens))
  })

  it('品牌色改成白色（主色上是白字）时出现 onPrimary/primary 对比度问题', () => {
    const base = baseTokens()
    expect(base.color.onPrimary.toLowerCase()).toBe('#ffffff')
    const r = themePreview(base, { color: { primary: '#ffffff' } })
    const p = r.contrast.find((c) => c.pair === 'onPrimary/primary')
    expect(p).toBeDefined()
    expect(p!.required).toBe(4.5)
    expect(p!.ratio).toBeLessThan(4.5)
    // 只有这一对出问题
    expect(r.contrast.map((c) => c.pair)).toEqual(['onPrimary/primary'])
  })

  it('浅灰正文文字出现 text/background 与 text/surface 问题', () => {
    const r = themePreview(baseTokens(), { color: { text: '#dddddd' } })
    const pairs = r.contrast.map((c) => c.pair)
    expect(pairs).toContain('text/background')
    expect(pairs).toContain('text/surface')
  })

  it('改成不达标的颜色、再用 null 恢复默认后对比度问题消失（A.1 与 A.2 串起来）', () => {
    const base = baseTokens()
    const bad = expectOk({}, { color: { primary: '#fafafa' } })
    expect(themePreview(base, bad).contrast.length).toBeGreaterThan(0)
    const restored = expectOk(bad, { color: { primary: null } })
    const r = themePreview(base, restored)
    expect(r.contrast).toEqual([])
    expect(r.tokens).toEqual(base)
  })

  it('改成达标的深色主色，问题消失', () => {
    const base = baseTokens()
    const bad = expectOk({}, { color: { primary: '#fafafa' } })
    const good = expectOk(bad, { color: { primary: '#1e3a8a' } })
    expect(themePreview(base, good).contrast).toEqual([])
  })

  it('不改入参', () => {
    const base = baseTokens()
    const overrides: ThemeOverrides = { color: { primary: '#ffffff' }, font: { heading: 'manrope' } }
    const sb = structuredClone(base)
    const so = structuredClone(overrides)
    const r = themePreview(base, overrides)
    expect(base).toEqual(sb)
    expect(overrides).toEqual(so)
    r.tokens.color.text = '#123456'
    expect(base).toEqual(sb)
  })
})
