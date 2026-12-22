// C1-THEME-HEADING-FONT-SCALE · 买家站标题字号比例独立验收测试（PR #312 补登收口）
// 覆盖：主题字号比例令牌对齐、H1/H2/H3 严格单调递减与等比关系、非法/缺失比例安全回退、无硬编码违例
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  buildBuyerThemeCss,
  computeHeadingFontSizes,
  DEFAULT_BASE_FONT_SIZE_PX,
  DEFAULT_HEADING_FONT_SCALE,
  listBuyerThemePresets,
  MAX_HEADING_FONT_SCALE,
  MIN_HEADING_FONT_SCALE,
  resolveHeadingFontScale,
} from '../src/buyer-site-themes.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BUILTIN_THEMES_SRC = fs.readFileSync(path.resolve(HERE, '../src/builtin-themes.ts'), 'utf8')

interface ParsedThemeFontScale {
  readonly id: string
  readonly baseSize: number
  readonly scale: number
}

function parseBuiltinThemeScales(source: string): readonly ParsedThemeFontScale[] {
  const results: ParsedThemeFontScale[] = []
  const blockRe = /id:\s*'([a-z0-9-]+)'[\s\S]*?font:\s*\{[^}]*baseSize:\s*([0-9]+),\s*scale:\s*([0-9]+(?:\.[0-9]+)?)/g
  for (const m of source.matchAll(blockRe)) {
    results.push({
      id: m[1] ?? '',
      baseSize: Number(m[2]),
      scale: Number(m[3]),
    })
  }
  return results
}

const EXPECTED_PRESET_BASE_THEME_SCALES: Readonly<Record<string, number>> = {
  'lighting-architectural': 1.3,
  'lighting-industrial': 1.2,
  'lighting-studio': 1.25,
}

function extractVarNumber(css: string, varName: string): number {
  const re = new RegExp(`${varName}:\\s*([0-9]+(?:\\.[0-9]+)?)(?:px)?;`)
  const match = css.match(re)
  expect(match, `CSS 必须包含自定义属性 ${varName}`).not.toBeNull()
  return Number(match?.[1])
}

describe('C1-THEME-HEADING-FONT-SCALE · 买家站标题使用主题字号比例', () => {
  it('所有内置主题均定义合法区间 [1.1, 1.5] 内的 font.scale', () => {
    const parsed = parseBuiltinThemeScales(BUILTIN_THEMES_SRC)
    expect(parsed.length).toBeGreaterThanOrEqual(6)
    for (const theme of parsed) {
      expect(Number.isFinite(theme.scale), `${theme.id} scale 必须是有限数`).toBe(true)
      expect(theme.scale, `${theme.id} scale 不得低于最小值`).toBeGreaterThanOrEqual(MIN_HEADING_FONT_SCALE)
      expect(theme.scale, `${theme.id} scale 不得高于最大值`).toBeLessThanOrEqual(MAX_HEADING_FONT_SCALE)
      const sizes = computeHeadingFontSizes(theme.baseSize, theme.scale)
      expect(sizes.h1Px).toBeGreaterThan(sizes.h2Px)
      expect(sizes.h2Px).toBeGreaterThan(sizes.h3Px)
      expect(sizes.h3Px).toBeGreaterThan(sizes.h4Px)
    }
  })

  it('三套买家主题预设的 font.scale 与其 baseThemeId 对应的内置主题严格一致', () => {
    const parsedMap = new Map(parseBuiltinThemeScales(BUILTIN_THEMES_SRC).map((t) => [t.id, t.scale]))
    const presets = listBuyerThemePresets()
    expect(presets).toHaveLength(3)
    for (const preset of presets) {
      const expected = parsedMap.get(preset.baseThemeId) ?? EXPECTED_PRESET_BASE_THEME_SCALES[preset.baseThemeId]
      expect(expected, `未找到预设 ${preset.id} 对应的内置主题 ${preset.baseThemeId}`).toBeDefined()
      expect(preset.font.scale).toBe(expected)
    }
  })

  it('buildBuyerThemeCss 导出比例令牌并让 H1/H2/H3 严格单调递减且等比缩放', () => {
    for (const preset of listBuyerThemePresets()) {
      const css = buildBuyerThemeCss(preset.id, { includeStickyMobileBar: true })
      const base = extractVarNumber(css, '--bt-font-size')
      const scale = extractVarNumber(css, '--bt-font-scale')
      const h1 = extractVarNumber(css, '--font-size-h1')
      const h2 = extractVarNumber(css, '--font-size-h2')
      const h3 = extractVarNumber(css, '--font-size-h3')

      expect(base).toBe(preset.font.baseSizePx)
      expect(scale).toBe(preset.font.scale)
      expect(h1).toBeGreaterThan(h2)
      expect(h2).toBeGreaterThan(h3)
      expect(h3).toBeGreaterThan(base)

      expect(h1 / h2).toBeCloseTo(scale, 3)
      expect(h2 / h3).toBeCloseTo(scale, 3)
      expect(h3 / base).toBeCloseTo(scale, 3)
    }
  })

  it('H1/H2/H3 规则精确消费自定义属性令牌，禁止硬编码字号违例', () => {
    for (const preset of listBuyerThemePresets()) {
      const css = buildBuyerThemeCss(preset.id, { includeStickyMobileBar: true })
      expect(css).toMatch(/h1\s*\{\s*font-size:\s*var\(--font-size-h1\);\s*\}/)
      expect(css).toMatch(/h2\s*\{\s*font-size:\s*var\(--font-size-h2\);\s*\}/)
      expect(css).toMatch(/h3\s*\{\s*font-size:\s*var\(--font-size-h3\);\s*\}/)
      expect(css).not.toMatch(/h[1-3]\s*\{[^}]*font-size:\s*(?:clamp\(|[0-9.]+(?:px|rem|em))/)
    }
  })

  it('不同合法字号比例覆盖会产生严格不同的标题字号阶梯', () => {
    const scales = [1.1, 1.2, 1.25, 1.33, 1.5]
    const h1Values = scales.map((scale) => {
      const css = buildBuyerThemeCss('industrial-catalog', { fontScale: scale })
      const emittedScale = extractVarNumber(css, '--bt-font-scale')
      const base = extractVarNumber(css, '--bt-font-size')
      const h1 = extractVarNumber(css, '--font-size-h1')
      const h2 = extractVarNumber(css, '--font-size-h2')
      const h3 = extractVarNumber(css, '--font-size-h3')
      expect(emittedScale).toBe(scale)
      expect(h1).toBeGreaterThan(h2)
      expect(h2).toBeGreaterThan(h3)
      expect(h3).toBeGreaterThan(base)
      expect(h1 / h2).toBeCloseTo(scale, 3)
      return h1
    })
    for (let i = 1; i < h1Values.length; i++) {
      expect(h1Values[i]).toBeGreaterThan(h1Values[i - 1] ?? 0)
    }
  })

  it('非法、缺失或越界字号比例与基准字号均安全回退到默认值', () => {
    const invalidScales: unknown[] = [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1.2, 0.5, 1.09, 1.51, 3.0, '1.3']
    for (const invalid of invalidScales) {
      expect(resolveHeadingFontScale(invalid)).toBe(DEFAULT_HEADING_FONT_SCALE)
      const css = buildBuyerThemeCss('warm-architectural', {
        fontScale: invalid as number,
      })
      expect(extractVarNumber(css, '--bt-font-scale')).toBe(DEFAULT_HEADING_FONT_SCALE)
      const h1 = extractVarNumber(css, '--font-size-h1')
      const h2 = extractVarNumber(css, '--font-size-h2')
      const h3 = extractVarNumber(css, '--font-size-h3')
      expect(h1).toBeGreaterThan(h2)
      expect(h2).toBeGreaterThan(h3)
      expect(h1 / h2).toBeCloseTo(DEFAULT_HEADING_FONT_SCALE, 3)
    }

    for (const invalidBase of [0, -16, Number.NaN, Number.POSITIVE_INFINITY]) {
      const sizes = computeHeadingFontSizes(invalidBase, 1.25)
      expect(sizes.baseSizePx).toBe(DEFAULT_BASE_FONT_SIZE_PX)
      expect(sizes.h1Px).toBeGreaterThan(sizes.h2Px)
    }
  })
})
