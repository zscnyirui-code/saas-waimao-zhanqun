// 整站样式（C3-11，C3-PUCK-C 规格 A）：覆盖项的合并、恢复默认与对比度预览。纯函数，不改入参。
import {
  applyOverrides,
  type ContrastProblem,
  checkContrast,
  contrastRatio,
  type ThemeOverrides,
  type ThemeTokens,
  themeOverridesSchema,
} from '@platform/sitespec'

export type ThemeEditResult = { ok: true; overrides: ThemeOverrides } | { ok: false; issues: string[] }

const GROUPS = ['color', 'font'] as const
type Group = (typeof GROUPS)[number]
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype'])

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * edit 形如 { color?: {...}, font?: { heading?, body? } }，与 current 深合并；某一项传 null 表示恢复主题默认（从结果里删掉）。
 * 合并结果必须整体过 themeOverridesSchema，任何一处非法都整体拒绝。
 */
export function applyThemeEdit(current: ThemeOverrides, edit: unknown): ThemeEditResult {
  if (!isPlainObject(edit)) return { ok: false, issues: ['edit must be an object'] }
  const issues: string[] = []
  for (const k of Object.keys(edit)) {
    if (FORBIDDEN.has(k) || !(GROUPS as readonly string[]).includes(k)) issues.push(`${k}: only color and font can be edited`)
  }
  if (issues.length > 0) return { ok: false, issues }

  const merged: Record<Group, Record<string, unknown>> = { color: { ...(current.color ?? {}) }, font: { ...(current.font ?? {}) } }
  for (const group of GROUPS) {
    if (!Object.hasOwn(edit, group)) continue
    const part = edit[group]
    if (!isPlainObject(part)) {
      issues.push(`${group}: must be an object`)
      continue
    }
    for (const [key, value] of Object.entries(part)) {
      if (FORBIDDEN.has(key)) {
        issues.push(`${group}.${key}: forbidden key`)
        continue
      }
      if (value === null) delete merged[group][key]
      else merged[group][key] = value
    }
  }
  if (issues.length > 0) return { ok: false, issues }

  const candidate: Record<string, unknown> = {}
  for (const group of GROUPS) if (Object.keys(merged[group]).length > 0) candidate[group] = merged[group]
  const parsed = themeOverridesSchema.safeParse(candidate)
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) }
  return { ok: true, overrides: structuredClone(parsed.data) }
}

/** 套用覆盖项后的主题与对比度问题（不达标的颜色组合），用于面板里的实时提示与预览 */
export function themePreview(base: ThemeTokens, overrides: ThemeOverrides): { tokens: ThemeTokens; contrast: ContrastProblem[] } {
  const tokens = structuredClone(applyOverrides(structuredClone(base), structuredClone(overrides)))
  return { tokens, contrast: checkContrast(tokens) }
}

// Surface, secondary text and border have no control of their own on any page: they follow the background and the text.

type Colours = NonNullable<ThemeOverrides['color']>

/** `from` moved `share` of the way towards `to`. */
function mix(from: string, to: string, share: number): string {
  const channel = (hex: string, i: number) => Number.parseInt(hex.slice(i, i + 2), 16)
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(channel(from, i) + (channel(to, i) - channel(from, i)) * share)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`
}

/** As far from the background and the text as stays readable: readable text on its background always yields a readable set. */
function derivedColours(background: string, text: string) {
  const readable = (fg: string, bg: string) => contrastRatio(fg, bg) >= 4.5
  const steps = (from: number) => Array.from({ length: from + 1 }, (_, i) => (from - i) / 100)
  const surface = mix(background, text, steps(6).find((share) => readable(text, mix(background, text, share))) ?? 0)
  const textMuted = mix(
    text,
    background,
    steps(35).find((share) => readable(mix(text, background, share), background) && readable(mix(text, background, share), surface)) ?? 0,
  )
  return { surface, textMuted, border: mix(background, text, 0.16) }
}

/** The three for this background and text. The theme's own pair keeps the theme's own three: nothing is stored. */
export function paperColours(base: ThemeTokens['color'], color: Colours): Colours {
  const { surface: _surface, textMuted: _textMuted, border: _border, ...rest } = color
  const background = rest.background ?? base.background
  const text = rest.text ?? base.text
  const own = background.toLowerCase() === base.background.toLowerCase() && text.toLowerCase() === base.text.toLowerCase()
  return own ? rest : { ...rest, ...derivedColours(background, text) }
}

/** Values left from an earlier background and text are put right. A site without any of the three is left as it is. */
export function repairColours(base: ThemeTokens['color'], color: Colours): Colours {
  return color.surface || color.textMuted || color.border ? paperColours(base, color) : color
}

/** What an edit from `before` to `after` leaves stored: a new background or text brings its own three. */
export function followPaper(base: ThemeTokens, before: ThemeOverrides, after: ThemeOverrides): ThemeOverrides {
  const changed = before.color?.background !== after.color?.background || before.color?.text !== after.color?.text
  const color = (changed ? paperColours : repairColours)(base.color, after.color ?? {})
  const { color: _color, ...rest } = after
  // the schema's key order, so that the same colours compare equal to what was saved
  return themeOverridesSchema.parse(Object.keys(color).length ? { ...rest, color } : rest)
}
