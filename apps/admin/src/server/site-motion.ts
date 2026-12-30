// The animation of the whole site: one theme, on or off, one speed. It is kept in site.settings.motion and, like the menus,
// has no draft of its own: a save shows in the next preview and reaches buyers with the next publish.
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { DEFAULT_SITE_MOTION, type SiteMotion } from '@platform/sitespec'
import { storedMotion } from './merchant-site-compile.ts'
import type { PageSession } from './pages.ts'
import type { SiteRevision } from './site-saved-combinations.ts'
import { storedTheme } from './site-template-switch.ts'

export interface SiteMotionState {
  /** What the site moves by: its own choice, or what a site without one gets */
  readonly motion: SiteMotion
  readonly canEdit: boolean
}
export type SaveMotionResult = { readonly ok: true; readonly revision?: SiteRevision } | { readonly ok: false; readonly reason: 'read_only' | 'no_site' }

// the stamp the style panel compares, in the form it compares it in
const REVISION = `to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS revision`
const READ = `SELECT s.settings, ${REVISION}, t.industry_pack AS pack, app_member_can(s.tenant_id, 'page.edit', 'write') AS writable
                FROM site s JOIN tenant t ON t.id = s.tenant_id WHERE s.id = $1 AND s.tenant_id = $2`
type Row = { settings: Record<string, unknown> | null; revision: string; pack: string; writable: boolean }

/** Null for a site that is not the member's own. */
export async function loadSiteMotion(db: Db, session: PageSession, siteId: string): Promise<SiteMotionState | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const row = (await tx.query<Row>(READ, [siteId, session.tenantId])).rows[0]
    return row ? { motion: storedMotion(row.settings) ?? DEFAULT_SITE_MOTION, canEdit: row.writable === true } : null
  })
}

export async function saveSiteMotion(db: Db, session: PageSession, siteId: string, motion: SiteMotion): Promise<SaveMotionResult> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' }, async (tx): Promise<SaveMotionResult> => {
    const row = (await tx.query<Row>(`${READ} FOR UPDATE OF s`, [siteId, session.tenantId])).rows[0]
    if (!row) return { ok: false, reason: 'no_site' }
    if (row.writable !== true) return { ok: false, reason: 'read_only' }
    const now = storedMotion(row.settings)
    if (now?.theme === motion.theme && now.enabled === motion.enabled && now.speed === motion.speed) return { ok: true }
    const updated = await tx.query<{ revision: string }>(
      // a site with no settings yet gets the ones the database asks for, with the theme it is already shown in
      `UPDATE site s SET settings = coalesce(settings, jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales),
           'theme', jsonb_build_object('id', $4::text)))
         || jsonb_build_object('motion', $3::jsonb)
       WHERE id = $1 AND tenant_id = $2 RETURNING ${REVISION}`,
      [siteId, session.tenantId, JSON.stringify(motion), storedTheme(row.settings, row.pack).themeId],
    )
    const saved = updated.rows[0]
    if (!saved) throw new AppError('not_found', 'site not found')
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'site.motion_updated', 'site_settings', $1)`,
      [session.tenantId, session.userId],
    )
    return { ok: true, revision: { from: row.revision, to: saved.revision } }
  })
}
