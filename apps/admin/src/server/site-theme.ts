// 整站样式覆盖项入库（C3-PUCK-D）：读写全部在会话租户事务内，核对 page.edit 写权限、4.5:1 对比度、updated_at 乐观并发并写审计日志。
import { isDeepStrictEqual } from 'node:util'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast, siteSettingsSchema, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import { z } from 'zod'
import { followPaper } from '../editor/theme-edit.ts'
import type { PageSession } from './pages.ts'

type SiteRow = { id: string; settings: unknown; revision: string; writable?: boolean }

export type ThemeSnapshot = {
  ok: true
  siteId: string
  themeId: string
  overrides: ThemeOverrides
  updatedAt: string
  canEdit: boolean
}
export type ThemeLoadResult = ThemeSnapshot | { ok: false; issues: string[] }
export type SaveThemeResult =
  | { ok: true; updatedAt: string; overrides?: ThemeOverrides }
  | { ok: false; conflict: true; currentUpdatedAt: string }
  | { ok: false; issues: string[] }

const REV_SQL = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
const ctxOf = (s: PageSession) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const })
const readOnlyCtxOf = (s: PageSession) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const, readOnly: true as const })
const isUuid = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s)

// Theme reads need only settings.theme, as publishing does: a site may have a theme before it has the other settings.
const themedSettings = z.object({ theme: siteSettingsSchema.shape.theme })

const loadedPageSiteSettings = new WeakMap<object, { readonly siteId: string; readonly settings: unknown }>()

/** 校验站点设置中的基础主题 ID，仅返回已注册的内置主题 ID；无配置、结构非法或未知主题一律返回 undefined */
export function resolveValidatedBaseThemeId(settings: unknown): string | undefined {
  const parsed = themedSettings.safeParse(settings)
  if (!parsed.success) return undefined
  const builtin = getBuiltinThemeById(parsed.data.theme.id)
  return builtin ? builtin.id : undefined
}

/** 记录授权页面读取事务内已按明确站点作用域关联到的站点设置，不改变页面读取返回对象结构 */
export function recordLoadedPageSiteSettings(loaded: object, siteId: unknown, settings: unknown): void {
  if (!isUuid(siteId)) return
  loadedPageSiteSettings.set(loaded, { siteId, settings })
}

/** 按可信会话与授权页面所属的明确 siteId 只读解析画布初始基础主题 ID；无法确认站点时绝不回退到首站 */
export async function resolveInitialCanvasBaseThemeId(db: Db, session: PageSession, loaded: { readonly siteId: string }): Promise<string | undefined> {
  if (!isUuid(loaded.siteId)) return undefined
  const recorded = loadedPageSiteSettings.get(loaded)
  if (recorded && recorded.siteId === loaded.siteId) {
    return resolveValidatedBaseThemeId(recorded.settings)
  }
  try {
    return await db.asTenant(readOnlyCtxOf(session), async (tx) => {
      const res = await tx.query<{ settings: unknown }>(`SELECT settings FROM site WHERE id = $1 AND tenant_id = $2`, [loaded.siteId, session.tenantId])
      return resolveValidatedBaseThemeId(res.rows[0]?.settings)
    })
  } catch {
    return undefined
  }
}

/** 规范化待存覆盖项：去掉 undefined 字段与空分组；保留显式设置的值 */
function normalizeOverrides(input: ThemeOverrides = {}): ThemeOverrides {
  const out: ThemeOverrides = {}
  for (const group of ['color', 'font'] as const) {
    const entries = Object.entries(input[group] ?? {}).filter(([, value]) => value !== undefined)
    if (entries.length > 0) out[group] = Object.fromEntries(entries) as ThemeOverrides[typeof group]
  }
  return out
}

/** 读取本租户站点主题与已入库样式覆盖项（siteId 缺省时取租户主站） */
export async function loadSiteTheme(db: Db, session: PageSession, siteId?: unknown, uiLocale: EnabledAdminLocale = 'zh-CN'): Promise<ThemeLoadResult> {
  const m = MESSAGES[uiLocale].editor
  if (siteId !== undefined && !isUuid(siteId)) return { ok: false, issues: [m.themeUnavailable] }
  return db.asTenant(ctxOf(session), async (tx): Promise<ThemeLoadResult> => {
    const result =
      siteId !== undefined
        ? await tx.query<SiteRow>(
            `SELECT id, settings, ${REV_SQL} AS revision, app_member_can(tenant_id, 'page.edit', 'write') AS writable
             FROM site WHERE id = $1 AND tenant_id = $2`,
            [siteId, session.tenantId],
          )
        : await tx.query<SiteRow>(
            `SELECT id, settings, ${REV_SQL} AS revision, app_member_can(tenant_id, 'page.edit', 'write') AS writable
             FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1`,
            [session.tenantId],
          )
    const row = result.rows[0]
    const parsed = themedSettings.safeParse(row?.settings)
    if (!row || !parsed.success || !getBuiltinThemeById(parsed.data.theme.id)) {
      return { ok: false, issues: [m.themeUnavailable] }
    }
    return {
      ok: true,
      siteId: row.id,
      themeId: parsed.data.theme.id,
      overrides: parsed.data.theme.overrides ?? {},
      updatedAt: row.revision,
      canEdit: row.writable === true,
    }
  })
}

export interface SaveThemeInput {
  siteId: unknown
  overrides: unknown
  baseUpdatedAt: unknown
  uiLocale?: EnabledAdminLocale
}

/** 持久化整站样式覆盖项到 site.settings.theme.overrides（保留兄弟字段、核对写权限/对比度/乐观锁并记审计） */
export async function saveThemeOverrides(db: Db, session: PageSession, input: SaveThemeInput): Promise<SaveThemeResult> {
  const m = MESSAGES[input.uiLocale ?? 'zh-CN'].editor
  const parsedOverrides = themeOverridesSchema.safeParse(input.overrides)
  if (!isUuid(input.siteId) || typeof input.baseUpdatedAt !== 'string' || !parsedOverrides.success) {
    return { ok: false, issues: [m.themeInvalidDraft] }
  }
  return db.asTenant(ctxOf(session), async (tx): Promise<SaveThemeResult> => {
    const allowed = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, 'page.edit', 'write') AS allowed`, [session.tenantId])
    if (allowed.rows[0]?.allowed !== true) return { ok: false, issues: [m.themeReadOnly] }

    const cur = await tx.query<SiteRow>(`SELECT id, settings, ${REV_SQL} AS revision FROM site WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [
      input.siteId,
      session.tenantId,
    ])
    const row = cur.rows[0]
    if (!row) return { ok: false, issues: [m.themeUnavailable] }
    if (row.revision !== input.baseUpdatedAt) return { ok: false, conflict: true, currentUpdatedAt: row.revision }

    const currentSettings = themedSettings.safeParse(row.settings)
    if (!currentSettings.success) return { ok: false, issues: [m.themeUnavailable] }
    const baseTheme = getBuiltinThemeById(currentSettings.data.theme.id)
    if (!baseTheme) return { ok: false, issues: [m.themeUnavailable] }

    const current = normalizeOverrides(currentSettings.data.theme.overrides)
    const sent = normalizeOverrides(parsedOverrides.data)
    const next = followPaper(baseTheme.tokens, current, sent)
    const contrastProblems = checkContrast(applyOverrides(structuredClone(baseTheme.tokens), structuredClone(next)))
    if (contrastProblems.length > 0) return { ok: false, issues: [m.themeContrastWarn] }

    // told back only when what is stored is not what was sent
    const stored = isDeepStrictEqual(next, sent) ? {} : { overrides: next }
    if (isDeepStrictEqual(next, current)) {
      return { ok: true, updatedAt: row.revision, ...stored }
    }

    const path = '{theme,overrides}'
    const clear = Object.keys(next).length === 0
    const updated = await tx.query<{ revision: string }>(
      `UPDATE site
       SET settings = CASE WHEN $3::boolean THEN settings #- $4::text[] ELSE jsonb_set(settings, $4::text[], $5::jsonb) END
       WHERE id = $1 AND tenant_id = $2
       RETURNING ${REV_SQL} AS revision`,
      [input.siteId, session.tenantId, clear, path, JSON.stringify(next)],
    )
    const revision = updated.rows[0]?.revision
    if (!revision) throw new AppError('not_found', m.themeUnavailable)

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'site.theme_overrides_updated', 'site_settings', $1)`,
      [session.tenantId, session.userId],
    )
    return { ok: true, updatedAt: revision, ...stored }
  })
}
