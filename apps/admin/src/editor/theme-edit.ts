// 整站样式（C3-11，C3-PUCK-C 规格 A）：覆盖项的合并、恢复默认与对比度预览。纯函数，不改入参。
import { applyOverrides, type ContrastProblem, checkContrast, type ThemeOverrides, type ThemeTokens, themeOverridesSchema } from '@platform/sitespec'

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
