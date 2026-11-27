// 验收测试：主题——设计变量、版式、对比度、品牌色覆盖。
// 规格出处：C1-04（主题由设计变量（颜色、字体、圆角、间距）、区块变体、版式组成；每个行业 3 套，彼此差别不只是换颜色）、
//           C1-05（对比度达标；不加载第三方脚本）、C1-07（不允许自定义代码）、C6-04（每一项给出位置、原因）、
//           共用规范 §5.3（无障碍：买家站点达到 WCAG 2.2 AA，即正文文字的对比度至少 4.5:1）。
// 裁定：docs/spec/rulings.md R-024（行业是数据，结构校验只管键的格式）、R-030（对比度报出的值不四舍五入）。
// 对比度的期望值来自 WCAG 的定义和公认的例子（黑白 21:1、#777777 对白色 4.48、#767676 对白色 4.54……），不来自实现。

import { describe, expect, it } from 'vitest'
import {
  applyOverrides,
  type ContrastProblem,
  checkContrast,
  contrastRatio,
  coreRegistry,
  FONT_FAMILIES,
  INDUSTRIES,
  industryKeySchema,
  layoutDistance,
  type SitePageInput,
  type Theme,
  type ThemeOverrides,
  type ThemeTokens,
  themeOverridesSchema,
  themeSchema,
  themeTokensSchema,
  validateSite,
} from '../src/index.ts'
import { byZh, deepFreeze, makeSite } from './helpers.ts'

type ColorKey = keyof ThemeTokens['color']

/**
 * 一份各处对比度都很充裕的设计变量；下面每条用例只改其中一两处。
 * 按 WCAG 的公式：白字压主色 8.40:1、压强调色 7.75:1；正文对背景 17.40:1、对表面 15.82:1；次要文字对背景 7.46:1、对表面 6.78:1。
 */
const baseTokens = (): ThemeTokens => ({
  color: {
    primary: '#0b4f8a',
    onPrimary: '#ffffff',
    accent: '#8a3b0b',
    onAccent: '#ffffff',
    background: '#ffffff',
    surface: '#f4f4f4',
    text: '#1a1a1a',
    textMuted: '#555555',
    border: '#767676',
  },
  font: { heading: FONT_FAMILIES[1], body: FONT_FAMILIES[0], baseSize: 16, scale: 1.25, headingWeight: 700 },
  radius: { sm: 2, md: 6, lg: 12 },
  spacing: { unit: 8, section: 'normal', container: 1200 },
  shadow: 'soft',
})

const withColors = (colors: Partial<Record<ColorKey, string>>): ThemeTokens => {
  const tokens = baseTokens()
  Object.assign(tokens.color, colors)
  return tokens
}

// 三种版式，每一项都互不相同
const LAYOUT_A = { header: 'classic', hero: 'full-bleed', productCard: 'image-top', footer: 'columns' } as const
const LAYOUT_B = { header: 'centered', hero: 'split', productCard: 'side-by-side', footer: 'compact' } as const
const LAYOUT_C = { header: 'split', hero: 'boxed', productCard: 'overlay', footer: 'centered' } as const
const LAYOUT_KEYS = ['header', 'hero', 'productCard', 'footer'] as const

const baseTheme = (overrides: Partial<Theme> = {}): Theme => ({
  id: 'lighting-studio',
  version: 1,
  name: { 'zh-CN': '工作室', en: 'Studio' },
  industry: INDUSTRIES[0],
  tokens: baseTokens(),
  layout: { ...LAYOUT_A },
  blockVariants: {},
  ...overrides,
})

/** 复制一份并沿路径改掉（value 传 undefined 表示删掉）其中一个值，用来造“只坏一处”的输入 */
function tampered(root: object, path: readonly string[], value?: unknown): Record<string, unknown> {
  const copy = structuredClone(root) as Record<string, unknown>
  let node = copy
  for (const key of path.slice(0, -1)) node = node[key] as Record<string, unknown>
  const last = path[path.length - 1] as string
  if (value === undefined) delete node[last]
  else node[last] = value
  return copy
}

/**
 * 按 WCAG 2.x 的定义独立算一遍对比度：
 *   相对亮度 L = 0.2126 R + 0.7152 G + 0.0722 B，其中 R、G、B 是 sRGB 通道值（0 到 1）线性化之后的值——
 *   通道值不超过 0.03928 时除以 12.92，否则取 ((c + 0.055) / 1.055) 的 2.4 次方；
 *   对比度 = (较亮一方的 L + 0.05) / (较暗一方的 L + 0.05)。
 */
function wcagRatio(a: string, b: string): number {
  const luminance = (hex: string): number => {
    const parts = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
    if (!parts) throw new Error(`不是 #rrggbb 形式的颜色：${hex}`)
    const [r, g, bl] = parts.slice(1).map((h) => {
      const c = Number.parseInt(h, 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }) as [number, number, number]
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]
  return (light + 0.05) / (dark + 0.05)
}

// ---------------------------------------------------------------- 设计变量

describe('设计变量的结构（C1-04：颜色、字体、圆角、间距）', () => {
  it('完整的设计变量通过', () => {
    const parsed = themeTokensSchema.safeParse(baseTokens())
    expect(parsed.success ? [] : parsed.error.issues).toEqual([])
  })

  it.each([['color'], ['font'], ['radius'], ['spacing']])('缺“%s”这一组被拒绝', (group) => {
    expect(themeTokensSchema.safeParse(tampered(baseTokens(), [group])).success).toBe(false)
  })

  it('每一个颜色变量都必填：去掉任何一个都被拒绝', () => {
    const optional = Object.keys(baseTokens().color).filter((key) => themeTokensSchema.safeParse(tampered(baseTokens(), ['color', key])).success)
    expect(optional).toEqual([])
  })

  it('字体、圆角、间距里的每一项也都必填', () => {
    const base = baseTokens()
    const optional: string[] = []
    for (const group of ['font', 'radius', 'spacing'] as const) {
      for (const key of Object.keys(base[group])) if (themeTokensSchema.safeParse(tampered(base, [group, key])).success) optional.push(`${group}.${key}`)
    }
    expect(optional).toEqual([])
  })

  it('颜色写成 #rrggbb，大小写都可以', () => {
    expect(themeTokensSchema.safeParse(withColors({ primary: '#0B4F8A', onPrimary: '#FFFFFF' })).success).toBe(true)
    expect(themeTokensSchema.safeParse(withColors({ primary: '#0b4f8a' })).success).toBe(true)
  })

  it.each([
    ['颜色后面拖着别的样式', '#ffffff; background: url(https://evil.example/t.gif)'],
    ['拿网址当颜色', 'url(https://evil.example/t.gif)'],
    ['拿脚本地址当颜色', 'url(javascript:alert(1))'],
    ['旧式的样式表达式', 'expression(alert(1))'],
    ['提前结束样式块再塞脚本', '</style><script>alert(1)</script>'],
    ['提前结束声明再塞别的规则', '#000000 } body { display: none'],
    ['不是十六进制数字', '#gggggg'],
    ['少了井号', '0b4f8a'],
    ['空字符串', ''],
    ['数字', 0x0b4f8a],
    ['空值', null],
    ['对象', { hex: '#0b4f8a' }],
  ])('颜色只能是颜色（C1-07）：%s被拒绝', (_name, value) => {
    for (const key of ['primary', 'background', 'text', 'border'] as const) {
      expect({ key, accepted: themeTokensSchema.safeParse(tampered(baseTokens(), ['color', key], value)).success }).toEqual({ key, accepted: false })
    }
  })

  it('字体只能从自带的几套里选，每一套都能用在标题和正文上（C1-05：不加载第三方脚本和字体）', () => {
    expect(FONT_FAMILIES.length).toBeGreaterThan(0)
    for (const family of FONT_FAMILIES) {
      const tokens = baseTokens()
      const parsed = themeTokensSchema.safeParse({ ...tokens, font: { ...tokens.font, heading: family, body: family } })
      expect({ family, ok: parsed.success }).toEqual({ family, ok: true })
      // 清单里是字体的名字，不是地址，也不是样式代码
      expect(family.trim()).not.toBe('')
      expect(family).not.toMatch(/[/:;{}()<>@]/)
    }
  })

  it.each([
    ['外部字体的地址', 'https://fonts.googleapis.com/css2?family=Roboto'],
    ['省略协议的外部地址', '//fonts.gstatic.com/s/roboto.woff2'],
    ['样式表导入语句', "@import url('https://evil.example/font.css')"],
    ['字体名后面拖着别的样式', 'Arial; } body { display: none'],
    ['带标签', '<link rel="stylesheet" href="https://evil.example/font.css">'],
    ['空字符串', ''],
    ['数字', 12],
    ['空值', null],
  ])('字体不接受：%s', (_name, value) => {
    expect(themeTokensSchema.safeParse(tampered(baseTokens(), ['font', 'heading'], value)).success).toBe(false)
    expect(themeTokensSchema.safeParse(tampered(baseTokens(), ['font', 'body'], value)).success).toBe(false)
  })

  it.each([
    ['带单位的字符串', '6px'],
    ['夹带样式的字符串', '6px; position: fixed'],
    ['负数', -4],
    ['不是数', Number.NaN],
    ['空值', null],
  ])('圆角是不小于零的数：%s被拒绝', (_name, value) => {
    for (const key of ['sm', 'md', 'lg']) expect(themeTokensSchema.safeParse(tampered(baseTokens(), ['radius', key], value)).success).toBe(false)
  })

  it('圆角可以是 0（直角）', () => {
    expect(themeTokensSchema.safeParse({ ...baseTokens(), radius: { sm: 0, md: 0, lg: 0 } }).success).toBe(true)
  })

  it.each([
    ['字号是零', ['font', 'baseSize'], 0],
    ['字号是负数', ['font', 'baseSize'], -16],
    ['字号是带单位的字符串', ['font', 'baseSize'], '16px'],
    ['间距单位是零', ['spacing', 'unit'], 0],
    ['间距单位是负数', ['spacing', 'unit'], -8],
    ['间距单位是带单位的字符串', ['spacing', 'unit'], '8px'],
    ['内容区宽度是零', ['spacing', 'container'], 0],
    ['内容区宽度是百分比字符串', ['spacing', 'container'], '100%'],
  ])('%s被拒绝', (_name, path, value) => {
    expect(themeTokensSchema.safeParse(tampered(baseTokens(), path, value)).success).toBe(false)
  })

  it.each([
    ['设计变量这一层', []],
    ['颜色里', ['color']],
    ['字体里', ['font']],
    ['圆角里', ['radius']],
    ['间距里', ['spacing']],
  ])('%s多了结构之外的键被拒绝（C1-07：没有塞自定义样式的口子）', (_name, path) => {
    expect(themeTokensSchema.safeParse(tampered(baseTokens(), [...path, 'customCss'], 'body { display: none }')).success).toBe(false)
  })

  it.each([
    ['空值', null],
    ['字符串', ':root { --primary: #000000 }'],
    ['数组', []],
    ['空对象', {}],
  ])('整份设计变量是%s被拒绝', (_name, value) => {
    expect(themeTokensSchema.safeParse(value).success).toBe(false)
  })
})

// ---------------------------------------------------------------- 主题

describe('主题的结构（C1-04：设计变量、区块变体、版式）', () => {
  it('完整的主题通过', () => {
    const parsed = themeSchema.safeParse(baseTheme({ blockVariants: { [byZh('主视觉').type]: 'split' } }))
    expect(parsed.success ? [] : parsed.error.issues).toEqual([])
  })

  it.each([['tokens'], ['blockVariants'], ['layout']])('主题的三个组成部分缺一不可：缺 %s 被拒绝', (part) => {
    expect(themeSchema.safeParse(tampered(baseTheme(), [part])).success).toBe(false)
  })

  it('主题里的设计变量按同一套结构检查', () => {
    expect(themeSchema.safeParse(tampered(baseTheme(), ['tokens', 'color', 'primary'], 'url(javascript:alert(1))')).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['tokens', 'radius'])).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['tokens', 'font', 'heading'], 'https://fonts.googleapis.com/css2?family=Roboto')).success).toBe(false)
  })

  it('每个行业 3 套：主题要写明属于哪个行业', () => {
    expect(INDUSTRIES.length).toBeGreaterThan(0)
    for (const industry of INDUSTRIES) expect({ industry, ok: themeSchema.safeParse(baseTheme({ industry })).success }).toEqual({ industry, ok: true })
    expect(themeSchema.safeParse(tampered(baseTheme(), ['industry'])).success).toBe(false)
  })

  // 裁定 R-024：以 B6“不改代码、只加数据就能跑通第三个行业”为准——行业是行业包的键，结构校验只要求键的格式合法，
  // 有没有这个行业包由行业包注册表核对
  it.each([['furniture'], ['home_textiles'], ['lighting'], ['small_appliance']])('行业键 %s 格式合法：主题结构接受（第三个行业只加数据就行，R-024）', (industry) => {
    expect(industryKeySchema.safeParse(industry).success).toBe(true)
    const parsed = themeSchema.safeParse(baseTheme({ industry }))
    expect(parsed.success ? [] : parsed.error.issues).toEqual([])
  })

  it.each([
    ['首字母大写', 'Lighting'],
    ['带连字符', 'lighting-x'],
    ['数字开头', '1abc'],
    ['空字符串', ''],
    ['前面带空格', ' lighting'],
    ['后面带空格', 'lighting '],
    ['向上跳目录', '../lighting'],
    ['带标签', '<script>'],
    ['数字', 42],
    ['空值', null],
  ])('行业键%s（%s）格式不合法：被拒绝', (_name, industry) => {
    expect(industryKeySchema.safeParse(industry).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['industry'], industry)).success).toBe(false)
  })

  it('名称中英文齐全', () => {
    expect(themeSchema.safeParse(tampered(baseTheme(), ['name', 'en'])).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['name', 'zh-CN'])).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['name', 'en'], '')).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['name', 'zh-CN'], '')).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['name'], 'Studio')).success).toBe(false)
  })

  it.each([
    ['向上跳目录', '../../etc/passwd'],
    ['带标签', '<script>'],
    ['带斜杠', 'lighting/studio'],
    ['空字符串', ''],
    ['数字', 7],
  ])('主题编号是代号，不是别的东西：%s被拒绝', (_name, id) => {
    expect(themeSchema.safeParse(tampered(baseTheme(), ['id'], id)).success).toBe(false)
  })

  it('版式的每一项都必填，取值只能是平台定义的那几种', () => {
    for (const key of LAYOUT_KEYS) {
      expect({ key, ok: themeSchema.safeParse(tampered(baseTheme(), ['layout', key])).success }).toEqual({ key, ok: false })
      expect({ key, ok: themeSchema.safeParse(tampered(baseTheme(), ['layout', key], '<script>alert(1)</script>')).success }).toEqual({ key, ok: false })
      expect({ key, ok: themeSchema.safeParse(tampered(baseTheme(), ['layout', key], 'position: fixed')).success }).toEqual({ key, ok: false })
    }
    for (const layout of [LAYOUT_A, LAYOUT_B, LAYOUT_C]) expect(themeSchema.safeParse(baseTheme({ layout: { ...layout } })).success).toBe(true)
  })

  it('区块变体是“区块类型 → 变体名”的对应表', () => {
    expect(themeSchema.safeParse(baseTheme({ blockVariants: { [byZh('主视觉').type]: 'boxed', [byZh('产品网格').type]: 'overlay' } })).success).toBe(true)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['blockVariants'], { [byZh('主视觉').type]: 42 })).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['blockVariants'], { [byZh('主视觉').type]: { html: '<b>x</b>' } })).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['blockVariants'], ['split'])).success).toBe(false)
    expect(themeSchema.safeParse(tampered(baseTheme(), ['blockVariants'], 'split')).success).toBe(false)
  })

  it.each([
    ['主题这一层', []],
    ['版式里', ['layout']],
    ['名称里', ['name']],
  ])('%s多了结构之外的键被拒绝（C1-07）', (_name, path) => {
    expect(themeSchema.safeParse(tampered(baseTheme(), [...path, 'customCss'], 'body { display: none }')).success).toBe(false)
  })
})

// ---------------------------------------------------------------- 对比度

describe('对比度计算（WCAG 的定义）', () => {
  // 公认的例子：前景、背景、对比度（保留三位小数）
  const KNOWN: readonly (readonly [string, string, string, number])[] = [
    ['黑对白 21:1', '#000000', '#ffffff', 21],
    ['#777777 对白约 4.48:1', '#777777', '#ffffff', 4.478],
    ['#767676 对白约 4.54:1', '#767676', '#ffffff', 4.542],
    ['#595959 对白约 7.0:1', '#595959', '#ffffff', 7.005],
    ['#949494 对白约 3.03:1', '#949494', '#ffffff', 3.033],
    ['纯红对白约 4.0:1', '#ff0000', '#ffffff', 3.998],
    ['纯绿对白约 1.37:1', '#00ff00', '#ffffff', 1.372],
    ['纯蓝对白约 8.59:1', '#0000ff', '#ffffff', 8.592],
    ['黑对纯黄约 19.56:1', '#000000', '#ffff00', 19.556],
    ['中灰 #808080 对黑约 5.32:1', '#808080', '#000000', 5.317],
  ]

  it.each(KNOWN)('%s', (_name, fg, bg, expected) => {
    expect(Math.abs(contrastRatio(fg, bg) - expected)).toBeLessThan(0.001)
    // 上面独立写的算法也得和公认的数值对得上，下面才拿它当参照
    expect(Math.abs(wcagRatio(fg, bg) - expected)).toBeLessThan(0.001)
  })

  it('黑白恰好是 21，这是最大值', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 10)
  })

  it('同一个颜色是 1:1，这是最小值', () => {
    for (const color of ['#000000', '#ffffff', '#336699', '#777777']) expect(contrastRatio(color, color)).toBeCloseTo(1, 10)
  })

  it('#777777 对白色不到 4.5（不达标），#767676 对白色超过 4.5（达标）', () => {
    expect(contrastRatio('#777777', '#ffffff')).toBeLessThan(4.5)
    expect(contrastRatio('#767676', '#ffffff')).toBeGreaterThanOrEqual(4.5)
  })

  it('与前景、背景谁先谁后无关', () => {
    for (const [, fg, bg] of KNOWN) expect(contrastRatio(bg, fg)).toBeCloseTo(contrastRatio(fg, bg), 10)
  })

  it('十六进制颜色不分大小写', () => {
    expect(contrastRatio('#FFFFFF', '#000000')).toBeCloseTo(21, 10)
    expect(contrastRatio('#ABCDEF', '#123456')).toBeCloseTo(contrastRatio('#abcdef', '#123456'), 10)
  })

  it('三个通道的权重不同：对白色，纯绿最浅、纯红其次、纯蓝最深', () => {
    const green = contrastRatio('#00ff00', '#ffffff')
    const red = contrastRatio('#ff0000', '#ffffff')
    const blue = contrastRatio('#0000ff', '#ffffff')
    expect(green).toBeLessThan(red)
    expect(red).toBeLessThan(blue)
  })

  it('和按 WCAG 定义独立算出来的结果处处一致（包括很暗的颜色，那一段是线性的）', () => {
    const samples = ['#000000', '#010101', '#0a0a0a', '#0b0b0b', '#0a0b0c', '#123456', '#336699', '#777777', '#abcdef', '#c0ffee', '#ff8800', '#fedcba', '#fefefe', '#ffffff']
    const wrong: string[] = []
    for (const a of samples) {
      for (const b of samples) {
        const got = contrastRatio(a, b)
        const want = wcagRatio(a, b)
        if (!(Math.abs(got - want) < 1e-9)) wrong.push(`${a} 对 ${b}：算出 ${got}，应为 ${want}`)
        if (!(got >= 1 && got <= 21 + 1e-9)) wrong.push(`${a} 对 ${b}：${got} 超出了 1 到 21 的范围`)
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('主题的对比度检查（C1-05 对比度达标；WCAG 2.2 AA 正文文字至少 4.5:1）', () => {
  /** 这一条问题说的是不是“fg 压在 bg 上”这一对：看它的名称里有没有这两个变量名 */
  const isAbout = (p: ContrastProblem, fg: ColorKey, bg: ColorKey): boolean => {
    const words = p.pair.split(/[^A-Za-z0-9]+/).map((w) => w.toLowerCase())
    return words.includes(fg.toLowerCase()) && words.includes(bg.toLowerCase())
  }

  // 文字压在什么上面：前景变量、背景变量；rest 是为了让“别的组合都达标”而一并调整的颜色
  // （#767676 对白 4.54、对黑 4.62，两边都达标；#777777 对白 4.48 不达标、对黑 4.69 达标）
  const PAIRS: readonly { name: string; fg: ColorKey; bg: ColorKey; rest: Partial<Record<ColorKey, string>> }[] = [
    { name: '正文压在页面背景上', fg: 'text', bg: 'background', rest: { surface: '#000000', textMuted: '#767676' } },
    { name: '正文压在表面色上', fg: 'text', bg: 'surface', rest: { background: '#000000', textMuted: '#767676' } },
    { name: '次要文字压在页面背景上', fg: 'textMuted', bg: 'background', rest: { surface: '#000000', text: '#767676' } },
    { name: '次要文字压在表面色上', fg: 'textMuted', bg: 'surface', rest: { background: '#000000', text: '#767676' } },
    { name: '主色上的文字', fg: 'onPrimary', bg: 'primary', rest: {} },
    { name: '强调色上的文字', fg: 'onAccent', bg: 'accent', rest: {} },
  ]
  const scenario = (pair: (typeof PAIRS)[number], fgColor: string): ThemeTokens => withColors({ ...pair.rest, [pair.bg]: '#ffffff', [pair.fg]: fgColor })

  it('各处对比度都充裕的主题没有任何问题', () => {
    expect(checkContrast(baseTokens())).toEqual([])
  })

  it.each(PAIRS)('$name：#777777 压白色（4.48:1）不达标，报出是哪一对、实际多少、要求多少', (pair) => {
    const tokens = scenario(pair, '#777777')
    expect(themeTokensSchema.safeParse(tokens).success).toBe(true)
    const problems = checkContrast(tokens)
    const mine = problems.filter((p) => isAbout(p, pair.fg, pair.bg))
    expect(mine).toHaveLength(1)
    expect(Math.abs((mine[0]?.ratio ?? 0) - 4.478)).toBeLessThan(0.01)
    expect(mine[0]?.required).toBe(4.5)
    // 别的五对在这份设计变量里都是达标的，不能被牵连
    for (const other of PAIRS) if (other !== pair) expect({ pair: other.name, problems: problems.filter((p) => isAbout(p, other.fg, other.bg)) }).toEqual({ pair: other.name, problems: [] })
  })

  it.each(PAIRS)('$name：#767676 压白色（4.54:1）达标，不报', (pair) => {
    const problems = checkContrast(scenario(pair, '#767676'))
    for (const p of PAIRS) expect({ pair: p.name, problems: problems.filter((x) => isAbout(x, p.fg, p.bg)) }).toEqual({ pair: p.name, problems: [] })
  })

  it('全是白色的主题：六处文字都看不见，六处都报，对比度都是 1', () => {
    const white = '#ffffff'
    const problems = checkContrast(withColors({ primary: white, onPrimary: white, accent: white, onAccent: white, background: white, surface: white, text: white, textMuted: white, border: white }))
    for (const pair of PAIRS) {
      const mine = problems.filter((p) => isAbout(p, pair.fg, pair.bg))
      expect({ pair: pair.name, count: mine.length }).toEqual({ pair: pair.name, count: 1 })
      expect(mine[0]?.ratio).toBeCloseTo(1, 2)
    }
  })

  it('每条问题都写明是哪一对、实际对比度、要求的对比度（C6-04）', () => {
    const problems = checkContrast(withColors({ text: '#bbbbbb', onPrimary: '#0b4f8a' }))
    expect(problems.length).toBeGreaterThanOrEqual(3) // 正文对背景、正文对表面、主色上的文字
    for (const p of problems) {
      expect(p.pair.trim()).not.toBe('')
      expect(p.required).toBeGreaterThanOrEqual(4.5)
      expect(p.ratio).toBeGreaterThanOrEqual(1)
      expect(p.ratio).toBeLessThan(p.required)
    }
  })

  // WCAG 对 1.4.3 的说明：拿算出来的对比度和要求比较时不许四舍五入，4.499:1 不满足 4.5:1
  it('差一点点也是不达标：4.4999:1（#77767c 压白色）要报，4.5003:1（#757778 压白色）不报', () => {
    expect(wcagRatio('#77767c', '#ffffff')).toBeGreaterThan(4.4995)
    expect(wcagRatio('#77767c', '#ffffff')).toBeLessThan(4.5)
    expect(wcagRatio('#757778', '#ffffff')).toBeGreaterThan(4.5)
    expect(wcagRatio('#757778', '#ffffff')).toBeLessThan(4.5005)
    for (const pair of PAIRS) {
      const below = checkContrast(scenario(pair, '#77767c')).filter((p) => isAbout(p, pair.fg, pair.bg))
      expect({ pair: pair.name, reported: below.length }).toEqual({ pair: pair.name, reported: 1 })
      const above = checkContrast(scenario(pair, '#757778')).filter((p) => isAbout(p, pair.fg, pair.bg))
      expect({ pair: pair.name, reported: above.length }).toEqual({ pair: pair.name, reported: 0 })
    }
  })

  it('报出来的对比度必须小于要求值：不能把 4.4999 四舍五入成“4.5 不满足 4.5”', () => {
    const problems = checkContrast(withColors({ surface: '#000000', textMuted: '#767676', background: '#ffffff', text: '#77767c' }))
    const mine = problems.filter((p) => isAbout(p, 'text', 'background'))
    expect(mine).toHaveLength(1)
    expect(mine[0]?.ratio).toBeLessThan(mine[0]?.required ?? 0)
  })

  it('不改传入的设计变量', () => {
    const tokens = withColors({ text: '#bbbbbb' })
    const snapshot = structuredClone(tokens)
    deepFreeze(tokens)
    expect(checkContrast(tokens).length).toBeGreaterThan(0)
    expect(tokens).toEqual(snapshot)
  })

  // 颜色写坏了（不是 #rrggbb）就算不出对比度。宽松的解析会把 #00000g、#000000ff 读成黑色、把 #fff 读成白色，
  // 于是黑字压白底“21:1 达标”——对比度检查不能这样放过，凡是用到这个颜色的组合都要报出来
  const BROKEN = ['#00000g', '#000000ff', '#fff', '#zzzzzz', '#0000000', '000000', '', 'black', ' #000000']
  const TEXT_KEYS = ['text', 'textMuted', 'background', 'surface', 'primary', 'onPrimary', 'accent', 'onAccent'] as const satisfies readonly ColorKey[]

  it.each(BROKEN.map((c) => [JSON.stringify(c), c] as const))('颜色写成 %s：结构上本来就不合法', (_name, broken) => {
    for (const key of TEXT_KEYS) {
      const colors: Partial<Record<ColorKey, string>> = {}
      colors[key] = broken
      expect({ key, accepted: themeTokensSchema.safeParse(withColors(colors)).success }).toEqual({ key, accepted: false })
    }
  })

  it.each(BROKEN.map((c) => [JSON.stringify(c), c] as const))('颜色写成 %s：用到它的每一对文字组合都报出来，不当作达标；别的组合不受牵连', (_name, broken) => {
    for (const key of TEXT_KEYS) {
      const colors: Partial<Record<ColorKey, string>> = {}
      colors[key] = broken
      const problems = checkContrast(withColors(colors))
      for (const pair of PAIRS) {
        const mine = problems.filter((p) => isAbout(p, pair.fg, pair.bg))
        if (pair.fg === key || pair.bg === key) {
          expect({ key, pair: pair.name, reported: mine.length }).toEqual({ key, pair: pair.name, reported: 1 })
          // 报出来的不能是“达标”的数：NaN 或小于要求值都行，不能大于等于要求值
          expect({ key, pair: pair.name, passes: (mine[0]?.ratio ?? 0) >= (mine[0]?.required ?? 0) }).toEqual({ key, pair: pair.name, passes: false })
        } else {
          expect({ key, pair: pair.name, reported: mine.length }).toEqual({ key, pair: pair.name, reported: 0 })
        }
      }
    }
  })

  it('最容易漏的几种：#00000g、#000000ff 当正文压白底，#fff 当主色上的文字——宽松解析下都“达标”，必须照样报', () => {
    expect(checkContrast(withColors({ text: '#00000g' })).some((p) => isAbout(p, 'text', 'background'))).toBe(true)
    expect(checkContrast(withColors({ text: '#000000ff' })).some((p) => isAbout(p, 'text', 'background'))).toBe(true)
    expect(checkContrast(withColors({ onPrimary: '#fff' })).some((p) => isAbout(p, 'onPrimary', 'primary'))).toBe(true)
    expect(checkContrast(withColors({ background: '#fff' })).some((p) => isAbout(p, 'text', 'background'))).toBe(true)
  })
})

// ---------------------------------------------------------------- 版式差异

describe('主题之间的版式差异数（C1-04：每个行业 3 套，彼此差别不只是换颜色）', () => {
  it('同一套主题和自己比是 0', () => {
    const a = baseTheme()
    expect(layoutDistance(a, a)).toBe(0)
    expect(layoutDistance(a, baseTheme())).toBe(0)
  })

  it('只换颜色、不换版式的两套主题，版式差异数是 0', () => {
    const a = baseTheme()
    const b = baseTheme({ id: 'lighting-noir', name: { 'zh-CN': '暗夜', en: 'Noir' }, tokens: withColors({ primary: '#111111', accent: '#7a1f1f', background: '#fafafa', surface: '#eeeeee', text: '#000000' }) })
    expect(themeSchema.safeParse(b).success).toBe(true)
    expect(layoutDistance(a, b)).toBe(0)
  })

  it.each(LAYOUT_KEYS.map((key) => [key] as const))('只有 %s 这一项版式不同，差异数是 1', (key) => {
    const a = baseTheme()
    const b = baseTheme({ layout: { ...LAYOUT_A, [key]: LAYOUT_B[key] } })
    expect(themeSchema.safeParse(b).success).toBe(true)
    expect(layoutDistance(a, b)).toBe(1)
  })

  it.each([[0], [1], [2], [3], [4]])('恰有 %d 项版式不同时，差异数就是这个数', (count) => {
    const layout: Record<string, string> = { ...LAYOUT_A }
    for (const key of LAYOUT_KEYS.slice(0, count)) layout[key] = LAYOUT_B[key]
    const b = baseTheme({ layout: layout as Theme['layout'] })
    expect(themeSchema.safeParse(b).success).toBe(true)
    expect(layoutDistance(baseTheme(), b)).toBe(count)
  })

  it('谁和谁比都一样（对称）', () => {
    const a = baseTheme()
    const b = baseTheme({ layout: { ...LAYOUT_A, hero: LAYOUT_B.hero, footer: LAYOUT_B.footer } })
    expect(layoutDistance(a, b)).toBe(2)
    expect(layoutDistance(b, a)).toBe(2)
  })

  it('颜色换了多少都不计入版式差异', () => {
    const a = baseTheme()
    const b = baseTheme({ layout: { ...LAYOUT_A, header: LAYOUT_C.header }, tokens: withColors({ primary: '#111111', onPrimary: '#eeeeee', accent: '#222222', text: '#000000' }) })
    expect(layoutDistance(a, b)).toBe(1)
  })

  it('三套版式各不相同的主题，两两之间都有差异；三套只换颜色的主题，两两之间差异都是 0', () => {
    const different = [baseTheme({ layout: { ...LAYOUT_A } }), baseTheme({ id: 'lighting-b', layout: { ...LAYOUT_B } }), baseTheme({ id: 'lighting-c', layout: { ...LAYOUT_C } })] as const
    const recolored = [baseTheme(), baseTheme({ id: 'lighting-b', tokens: withColors({ primary: '#1f5f1f' }) }), baseTheme({ id: 'lighting-c', tokens: withColors({ primary: '#5f1f5f' }) })] as const
    const pairs = [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const
    for (const [i, j] of pairs) {
      expect(layoutDistance(different[i], different[j])).toBe(4)
      expect(layoutDistance(recolored[i], recolored[j])).toBe(0)
    }
  })

  it('不改传入的主题', () => {
    const a = deepFreeze(baseTheme())
    const b = deepFreeze(baseTheme({ layout: { ...LAYOUT_B } }))
    expect(layoutDistance(a, b)).toBe(4)
  })
})

// ---------------------------------------------------------------- 覆盖品牌色

describe('覆盖品牌色（商户在主题之上改颜色和字体）', () => {
  it('只换主色：结果里是新的主色，别的设计变量跟主题走', () => {
    const tokens = baseTokens()
    const result = applyOverrides(tokens, { color: { primary: '#7a1f1f' } })
    expect(result.color.primary).toBe('#7a1f1f')
    expect(result).toEqual({ ...baseTokens(), color: { ...baseTokens().color, primary: '#7a1f1f' } })
  })

  it('换一组品牌色', () => {
    const result = applyOverrides(baseTokens(), { color: { primary: '#14532d', onPrimary: '#f0fdf4', accent: '#9a3412', onAccent: '#fff7ed' } })
    expect(result.color).toEqual({ ...baseTokens().color, primary: '#14532d', onPrimary: '#f0fdf4', accent: '#9a3412', onAccent: '#fff7ed' })
    expect(result.font).toEqual(baseTokens().font)
    expect(result.radius).toEqual(baseTokens().radius)
    expect(result.spacing).toEqual(baseTokens().spacing)
    expect(result.shadow).toBe(baseTokens().shadow)
  })

  it('换字体：只换标题或正文的字体，字号、比例、字重跟主题走', () => {
    const base = baseTokens()
    const heading = FONT_FAMILIES.find((f) => f !== base.font.heading && f !== base.font.body)
    if (!heading) throw new Error('自带字体不足三套，没法测换字体')
    const result = applyOverrides(base, { font: { heading } })
    expect(result.font).toEqual({ ...baseTokens().font, heading })
    expect(result.color).toEqual(baseTokens().color)

    const both = applyOverrides(base, { font: { heading, body: heading }, color: { accent: '#9a3412' } })
    expect(both.font).toEqual({ ...baseTokens().font, heading, body: heading })
    expect(both.color).toEqual({ ...baseTokens().color, accent: '#9a3412' })
  })

  it('没有覆盖、覆盖是空的：结果和主题的设计变量一样', () => {
    expect(applyOverrides(baseTokens(), undefined)).toEqual(baseTokens())
    expect(applyOverrides(baseTokens(), {})).toEqual(baseTokens())
    expect(applyOverrides(baseTokens(), { color: {} })).toEqual(baseTokens())
    expect(applyOverrides(baseTokens(), { color: {}, font: {} })).toEqual(baseTokens())
  })

  it('不改主题自己的设计变量，也不改覆盖项', () => {
    const tokens = baseTokens()
    const overrides: ThemeOverrides = { color: { primary: '#7a1f1f' }, font: { body: FONT_FAMILIES[1] } }
    const tokensSnapshot = structuredClone(tokens)
    const overridesSnapshot = structuredClone(overrides)
    deepFreeze(tokens)
    deepFreeze(overrides)
    const result = applyOverrides(tokens, overrides)
    expect(result.color.primary).toBe('#7a1f1f')
    expect(tokens).toEqual(tokensSnapshot)
    expect(overrides).toEqual(overridesSnapshot)
    // 一套主题给很多商户用：改返回值不能波及主题
    const mutable = applyOverrides(baseTokens(), { color: { primary: '#7a1f1f' } })
    mutable.color.accent = '#000000'
    expect(tokens.color.accent).toBe(tokensSnapshot.color.accent)
  })

  it('覆盖之后仍是一份完整合法的设计变量', () => {
    const result = applyOverrides(baseTokens(), { color: { primary: '#7a1f1f', onPrimary: '#ffffff' }, font: { heading: FONT_FAMILIES[0] } })
    const parsed = themeTokensSchema.safeParse(result)
    expect(parsed.success ? [] : parsed.error.issues).toEqual([])
  })

  it('覆盖项里值为 undefined 的那一项等于没覆盖，不会把主题的值抹掉', () => {
    // 编辑器里把某个颜色“恢复默认”，表单状态就是 { primary: undefined }；覆盖项的结构也接受这样的输入
    const overrides: ThemeOverrides = { color: { primary: undefined, accent: '#9a3412' }, font: { heading: undefined } }
    expect(themeOverridesSchema.safeParse(overrides).success).toBe(true)
    const result = applyOverrides(baseTokens(), overrides)
    expect(result.color.primary).toBe(baseTokens().color.primary)
    expect(result.color.accent).toBe('#9a3412')
    expect(result.font.heading).toBe(baseTokens().font.heading)
    expect(themeTokensSchema.safeParse(result).success).toBe(true)
  })

  it('商户把品牌色改得太浅，对比度检查查得出来；改回深色就没问题', () => {
    const theme = baseTokens()
    expect(checkContrast(theme)).toEqual([])
    // 白字压在浅黄色上
    const pale = checkContrast(applyOverrides(theme, { color: { primary: '#ffe680' } }))
    expect(pale).toHaveLength(1)
    expect(Math.abs((pale[0]?.ratio ?? 0) - wcagRatio('#ffffff', '#ffe680'))).toBeLessThan(0.01)
    expect(pale[0]?.ratio).toBeLessThan(4.5)
    // 把压在上面的文字也换成深色就达标了
    expect(checkContrast(applyOverrides(theme, { color: { primary: '#ffe680', onPrimary: '#1a1a1a' } }))).toEqual([])
    expect(checkContrast(applyOverrides(theme, { color: { primary: '#14532d' } }))).toEqual([])
  })

  describe('覆盖项的结构', () => {
    it.each([
      ['什么都不覆盖', {}],
      ['只换主色', { color: { primary: '#7a1f1f' } }],
      ['换一组品牌色', { color: { primary: '#14532d', onPrimary: '#f0fdf4', accent: '#9a3412', onAccent: '#fff7ed' } }],
      ['换标题字体', { font: { heading: FONT_FAMILIES[0] } }],
      ['颜色和字体一起换', { color: { accent: '#9A3412' }, font: { heading: FONT_FAMILIES[1], body: FONT_FAMILIES[0] } }],
    ])('接受：%s', (_name, overrides) => {
      const parsed = themeOverridesSchema.safeParse(overrides)
      expect(parsed.success ? [] : parsed.error.issues).toEqual([])
    })

    it.each([
      ['颜色后面拖着别的样式', { color: { primary: '#7a1f1f; background: url(https://evil.example/t.gif)' } }],
      ['拿脚本地址当颜色', { color: { primary: 'url(javascript:alert(1))' } }],
      ['提前结束样式块再塞脚本', { color: { accent: '</style><script>alert(1)</script>' } }],
      ['不是十六进制数字', { color: { primary: '#zzzzzz' } }],
      ['颜色是空字符串', { color: { primary: '' } }],
      ['颜色是空值', { color: { primary: null } }],
      ['不存在的颜色变量', { color: { brand: '#7a1f1f' } }],
      ['外部字体的地址', { font: { heading: 'https://fonts.googleapis.com/css2?family=Roboto' } }],
      ['字体名后面拖着别的样式', { font: { body: 'Arial; } body { display: none' } }],
      ['夹带自定义样式', { customCss: 'body { display: none }' }],
      ['夹带自定义脚本', { color: { primary: '#7a1f1f' }, script: 'alert(1)' }],
      ['颜色不是对象', { color: '#7a1f1f' }],
      ['整个覆盖项是字符串', ':root { --primary: #7a1f1f }'],
      ['整个覆盖项是空值', null],
    ])('拒绝：%s', (_name, overrides) => {
      expect(themeOverridesSchema.safeParse(overrides).success).toBe(false)
    })
  })

  it('站点设置里的品牌色覆盖按同一套结构检查（C1-01：站点设置里有主题）', () => {
    const run = (overrides: unknown) => {
      const site = makeSite()
      site.settings.theme.overrides = overrides
      return validateSite({ settings: site.settings, pages: site.pages as unknown as SitePageInput[] }, coreRegistry)
    }
    expect(run({ color: { primary: '#14532d', onPrimary: '#f0fdf4' }, font: { heading: FONT_FAMILIES[0] } }).issues).toEqual([])
    expect(run({}).issues).toEqual([])
    for (const bad of [{ color: { primary: 'url(javascript:alert(1))' } }, { customCss: 'body { display: none }' }, { color: { primary: '#7a1f1f; background: url(https://evil.example/t.gif)' } }, { font: { heading: 'https://fonts.googleapis.com/css2?family=Roboto' } }]) {
      const r = run(bad)
      expect(r.ok).toBe(false)
      const errors = r.issues.filter((i) => i.level === 'error')
      // 问题的位置要指到主题这一块（C6-04）
      expect({ bad, located: errors.some((i) => i.pointer.startsWith('/settings/theme')) }).toEqual({ bad, located: true })
    }
  })
})
