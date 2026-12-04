// 整站样式覆盖项入库（C3-PUCK-D 规格 B）：租户号只取会话；所有 SQL 参数化并带 tenant_id；保存用 FOR UPDATE 加 updated_at 比对做乐观并发。
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast, siteSettingsSchema, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import type { PageSession } from './pages.ts'

export type LoadSiteThemeResult = { status: 'no_site' } | { status: 'ok'; siteId: string; themeId: string | null; overrides: ThemeOverrides; updatedAt: string }

export type SaveThemeInput = { siteId: string; overrides: unknown; baseUpdatedAt: string; uiLocale?: EnabledAdminLocale }
export type SaveThemeResult = { ok: true; updatedAt: string } | { ok: false; conflict: true; currentUpdatedAt: string } | { ok: false; issues: string[] }

type SettingsRow = { id: string; settings: Record<string, unknown> | null; updated_iso: string }

/** updated_at 按微秒精度输出 ISO（JS 的 Date 只到毫秒，同一毫秒内的两次保存不能被当成同一基线） */
const UPDATED_ISO = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

const ctxOf = (s: PageSession) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const })
const editorMsgs = (l: EnabledAdminLocale | undefined) => MESSAGES[l ?? 'zh-CN'].editor

function themeOf(settings: Record<string, unknown> | null): { themeId: string | null; overrides: ThemeOverrides } {
  const theme = settings?.theme as { id?: unknown; overrides?: unknown } | undefined
  if (!theme || typeof theme.id !== 'string') return { themeId: null, overrides: {} }
  const parsed = themeOverridesSchema.safeParse(theme.overrides ?? {})
  return { themeId: theme.id, overrides: parsed.success ? parsed.data : {} }
}

export async function loadSiteTheme(db: Db, session: PageSession): Promise<LoadSiteThemeResult> {
  return db.asTenant(ctxOf(session), async (tx) => {
    const r = await tx.query<SettingsRow>(`SELECT id, settings, ${UPDATED_ISO} AS updated_iso FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1`, [
      session.tenantId,
    ])
    const row = r.rows[0]
    if (!row) return { status: 'no_site' as const }
    return { status: 'ok' as const, siteId: row.id, ...themeOf(row.settings), updatedAt: row.updated_iso }
  })
}

export async function saveThemeOverrides(db: Db, session: PageSession, input: SaveThemeInput): Promise<SaveThemeResult> {
  const parsed = themeOverridesSchema.safeParse(input.overrides)
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) }
  const overrides = parsed.data
  const msgs = editorMsgs(input.uiLocale)
  try {
    return await db.asTenant(ctxOf(session), async (tx): Promise<SaveThemeResult> => {
      const r = await tx.query<SettingsRow>(`SELECT id, settings, ${UPDATED_ISO} AS updated_iso FROM site WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [
        input.siteId,
        session.tenantId,
      ])
      const row = r.rows[0]
      if (!row) throw new AppError('not_found', 'site not found')
      if (!row.settings) return { ok: false, issues: [msgs.themeNeedsSiteSettings] }
      const { themeId } = themeOf(row.settings)
      const base = themeId ? BUILTIN_THEMES.find((t) => t.id === themeId) : undefined
      if (!base) return { ok: false, issues: [`theme ${String(themeId)} not found`] }
      const contrast = checkContrast(applyOverrides(structuredClone(base.tokens), structuredClone(overrides)))
      if (contrast.length > 0)
        return { ok: false, issues: contrast.map((p) => `${p.pair}: contrast ${Number.isFinite(p.ratio) ? p.ratio.toFixed(2) : 'n/a'} < ${p.required}`) }
      const current = row.updated_iso
      if (current !== input.baseUpdatedAt) return { ok: false, conflict: true, currentUpdatedAt: current }
      const theme = { ...(row.settings.theme as Record<string, unknown>) }
      if (Object.keys(overrides).length === 0) delete theme.overrides
      else theme.overrides = overrides
      const next = siteSettingsSchema.safeParse({ ...row.settings, theme })
      if (!next.success) return { ok: false, issues: next.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) }
      const w = await tx.query<{ updated_iso: string }>(
        `UPDATE site SET settings = $1::jsonb WHERE id = $2 AND tenant_id = $3 RETURNING ${UPDATED_ISO} AS updated_iso`,
        [JSON.stringify(next.data), input.siteId, session.tenantId],
      )
      const updated = w.rows[0]
      if (!updated) throw new AppError('not_found', 'site not found')
      return { ok: true, updatedAt: updated.updated_iso }
    })
  } catch (e) {
    if ((e as { code?: string } | null)?.code === '55P03') return { ok: false, issues: [msgs.pageLocked] }
    throw e
  }
}

/** 预览用的主题：编辑中未保存的覆盖项优先，否则用库里的；库里没有主题时用 fallbackThemeId。不改入参 */
export function effectivePreviewTheme(
  loaded: LoadSiteThemeResult,
  sessionOverrides: ThemeOverrides | undefined,
  fallbackThemeId: string,
): { themeId: string; overrides: ThemeOverrides } {
  const stored = loaded.status === 'ok' ? loaded : null
  const overrides = sessionOverrides !== undefined ? sessionOverrides : (stored?.overrides ?? {})
  return { themeId: stored?.themeId ?? fallbackThemeId, overrides: structuredClone(overrides) }
}
