// 主题（C1-04）：设计变量（颜色、字体、圆角、间距）、区块变体、版式。
// 每个行业 3 套，彼此差别不只是换颜色——所以版式和区块变体也是主题的一部分。

import { z } from 'zod'

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be #rrggbb')

/** 字体只能从自托管的这几套里选：买家站点不加载第三方脚本和字体（C1-05） */
export const FONT_FAMILIES = ['system', 'inter', 'noto-sans', 'noto-serif', 'source-sans', 'ibm-plex-sans', 'manrope'] as const

export const themeTokensSchema = z.strictObject({
  color: z.strictObject({
    primary: hex,
    /** 压在主色上的文字 */
    onPrimary: hex,
    accent: hex,
    onAccent: hex,
    background: hex,
    surface: hex,
    text: hex,
    textMuted: hex,
    border: hex,
  }),
  font: z.strictObject({
    heading: z.enum(FONT_FAMILIES),
    body: z.enum(FONT_FAMILIES),
    /** 正文字号，像素 */
    baseSize: z.number().int().min(15).max(20),
    /** 标题逐级放大的比例 */
    scale: z.number().min(1.1).max(1.5),
    headingWeight: z.union([z.literal(500), z.literal(600), z.literal(700), z.literal(800)]),
  }),
  radius: z.strictObject({ sm: z.number().int().min(0).max(16), md: z.number().int().min(0).max(24), lg: z.number().int().min(0).max(40) }),
  spacing: z.strictObject({
    /** 间距的基本单位，像素 */
    unit: z.union([z.literal(4), z.literal(6), z.literal(8)]),
    /** 区段上下留白 */
    section: z.enum(['compact', 'normal', 'spacious']),
    /** 内容区最大宽度，像素 */
    container: z.number().int().min(960).max(1440),
  }),
  shadow: z.enum(['none', 'soft', 'strong']),
})
export type ThemeTokens = z.infer<typeof themeTokensSchema>

/** R1 内置的两个行业。行业是数据（行业包的键），不是写死的枚举：B6 要求“不改代码、只加数据就能跑通第三个行业”（裁定 R-024） */
export const INDUSTRIES = ['lighting', 'small_appliance'] as const
export type Industry = string
/** 行业键的写法：小写字母开头，小写字母、数字、下划线，2 到 40 位。是否真有这个行业包，由行业包注册表核对 */
export const industryKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, 'industry must be a lower-case key such as lighting')

export const themeSchema = z.strictObject({
  /** 例如 lighting-studio */
  id: z.string().regex(/^[a-z][a-z0-9-]{2,39}$/),
  version: z.number().int().positive(),
  name: z.strictObject({ 'zh-CN': z.string().min(1).max(40), en: z.string().min(1).max(40) }),
  industry: industryKeySchema,
  tokens: themeTokensSchema,
  /** 版式：这些决定页面骨架，三套主题在这里必须各不相同 */
  layout: z.strictObject({
    header: z.enum(['classic', 'centered', 'split']),
    hero: z.enum(['full-bleed', 'split', 'boxed']),
    productCard: z.enum(['image-top', 'side-by-side', 'overlay']),
    footer: z.enum(['columns', 'compact', 'centered']),
  }),
  /** 各区块默认用哪个变体：区块类型 → 变体名 */
  blockVariants: z.record(z.string(), z.string()),
})
export type Theme = z.infer<typeof themeSchema>

/** 商户在主题之上能改的只有品牌色和字体，别的跟主题走 */
export const themeOverridesSchema = z.strictObject({
  color: themeTokensSchema.shape.color.partial().optional(),
  font: themeTokensSchema.shape.font.pick({ heading: true, body: true }).partial().optional(),
})
export type ThemeOverrides = z.infer<typeof themeOverridesSchema>

/** 只留下真正给了值的覆盖项：编辑器里把某个颜色“恢复默认”时，表单状态里这一项是 undefined，不能把主题的值抹掉 */
const definedOnly = <T extends object>(o: T | undefined): Partial<T> => (o ? (Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>) : {})

export function applyOverrides(tokens: ThemeTokens, overrides: ThemeOverrides | undefined): ThemeTokens {
  if (!overrides) return tokens
  return { ...tokens, color: { ...tokens.color, ...definedOnly(overrides.color) }, font: { ...tokens.font, ...definedOnly(overrides.font) } }
}

// ---------------------------------------------------------------- 对比度

const HEX6 = /^#[0-9a-fA-F]{6}$/

function luminance(color: string): number {
  // parseInt 会解析前缀（#00000g 读成黑色），所以先整串校验；不是 #rrggbb 就算不出来（NaN），调用方按不达标处理
  if (typeof color !== 'string' || !HEX6.test(color)) return Number.NaN
  const channel = (i: number): number => {
    const c = Number.parseInt(color.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
}

/** WCAG 对比度，1 到 21 */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

export interface ContrastProblem {
  pair: string
  ratio: number
  required: number
}

/** 正文文字要达到 4.5:1（WCAG 2.2 AA）；主色、强调色上的按钮文字同样按 4.5 算 */
export function checkContrast(tokens: ThemeTokens): ContrastProblem[] {
  const c = tokens.color
  const pairs: [string, string, string][] = [
    ['text/background', c.text, c.background],
    ['text/surface', c.text, c.surface],
    ['textMuted/background', c.textMuted, c.background],
    ['textMuted/surface', c.textMuted, c.surface],
    ['onPrimary/primary', c.onPrimary, c.primary],
    ['onAccent/accent', c.onAccent, c.accent],
  ]
  const out: ContrastProblem[] = []
  for (const [pair, fg, bg] of pairs) {
    const ratio = contrastRatio(fg, bg)
    // 不是 #rrggbb 的颜色会算出 NaN：按不达标处理（“NaN < 4.5”为假，不能因此放过）
    if (!(ratio >= 4.5)) {
      // WCAG 对 1.4.3 的说明：算出的对比度不得四舍五入。报出的值向下截到两位小数，保证不达标时一定小于要求值（4.4999 报 4.49，不报 4.5）
      out.push({ pair, ratio: Number.isNaN(ratio) ? 0 : Math.floor(ratio * 100) / 100, required: 4.5 })
    }
  }
  return out
}

/** 一组主题是否“不只是换颜色”：任意两套之间至少有两处版式不同 */
export function layoutDistance(a: Theme, b: Theme): number {
  return (Object.keys(a.layout) as (keyof Theme['layout'])[]).filter((k) => a.layout[k] !== b.layout[k]).length
}
