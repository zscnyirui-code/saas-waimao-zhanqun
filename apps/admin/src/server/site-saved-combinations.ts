// Blocks a merchant saved together to use again on any page of the site. They are kept in site.settings.savedCombinations,
// beside the form designer's own key: publishing reads neither. A combination is a copy, so changing it on a page changes
// nothing else.
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { componentSchema } from '@platform/sitespec'
import { z } from 'zod'
import { fromPuckData } from '../editor/puck-data.ts'
import type { PageSession } from './pages.ts'
import { storedTheme } from './site-template-switch.ts'

const MAX_COMBINATIONS = 30
// The site record is read whenever a page is opened or published, so what is kept in it stays small.
const MAX_STORED_CHARACTERS = 300_000

const combination = z.strictObject({ id: z.uuid(), name: z.string().trim().min(1).max(60), blocks: z.array(componentSchema).min(1) })
const stored = z.array(combination).catch([])
export const saveCombinationSchema = combination.omit({ id: true })
export type SavedCombination = z.infer<typeof combination>
/** The site's stamp just before and after a change made here, so whoever read the site before it can tell that nothing else changed. */
export type SiteRevision = { from: string; to: string }
export type CombinationList = { combinations: SavedCombination[]; revision?: SiteRevision }

const asMember = (session: PageSession) => ({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER' as const })
// the stamp the theme panel compares, in the form it compares it in
const REVISION = `to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS revision`
const READ = `SELECT s.settings, ${REVISION}, t.industry_pack AS pack, app_member_can(s.tenant_id, 'page.edit', 'read') AS readable,
                       app_member_can(s.tenant_id, 'page.edit', 'write') AS writable
                FROM site s JOIN tenant t ON t.id = s.tenant_id WHERE s.id = $1 AND s.tenant_id = $2`
type Row = { settings: Record<string, unknown> | null; revision: string; pack: string; readable: boolean; writable: boolean }

export async function listSavedCombinations(db: Db, session: PageSession, siteId: string): Promise<CombinationList> {
  return db.asTenant({ ...asMember(session), readOnly: true }, async (tx) => {
    const row = (await tx.query<Row>(READ, [siteId, session.tenantId])).rows[0]
    if (!row) throw new AppError('not_found', 'site not found')
    if (row.readable !== true) throw new AppError('forbidden', 'page access required')
    return { combinations: stored.parse(row.settings?.savedCombinations ?? []) }
  })
}

async function change(
  db: Db,
  session: PageSession,
  siteId: string,
  action: 'saved' | 'deleted',
  next: (saved: SavedCombination[]) => SavedCombination[],
): Promise<CombinationList> {
  return db.asTenant(asMember(session), async (tx) => {
    const row = (await tx.query<Row>(`${READ} FOR UPDATE OF s`, [siteId, session.tenantId])).rows[0]
    if (!row) throw new AppError('not_found', 'site not found')
    if (row.writable !== true) throw new AppError('forbidden', 'page edit access required')
    const combinations = next(stored.parse(row.settings?.savedCombinations ?? []))
    const updated = await tx.query<{ revision: string }>(
      // a site with no settings yet gets the ones the database asks for, with the theme it is already shown in
      `UPDATE site s SET settings = coalesce(settings, jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales),
           'theme', jsonb_build_object('id', $4::text)))
         || jsonb_build_object('savedCombinations', $3::jsonb)
       WHERE id = $1 AND tenant_id = $2 RETURNING ${REVISION}`,
      [siteId, session.tenantId, JSON.stringify(combinations), storedTheme(row.settings, row.pack).themeId],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, $3, 'site_settings', $1)`,
      [session.tenantId, session.userId, `site.combination_${action}`],
    )
    return { combinations, revision: { from: row.revision, to: updated.rows[0]?.revision ?? row.revision } }
  })
}

export async function saveCombination(db: Db, session: PageSession, siteId: string, input: z.infer<typeof saveCombinationSchema>): Promise<CombinationList> {
  // the rules a page is saved by, so a saved combination always fits on a page
  const checked = fromPuckData({ root: { props: { title: input.name } }, content: input.blocks }, FULL_BLOCK_REGISTRY)
  if (!checked.ok) throw new AppError('validation_failed', checked.issues[0] ?? 'blocks are not valid')
  return change(db, session, siteId, 'saved', (saved) => {
    const next = [...saved, { id: randomUUID(), name: input.name, blocks: checked.page.content }]
    if (next.length > MAX_COMBINATIONS || JSON.stringify(next).length > MAX_STORED_CHARACTERS) {
      throw new AppError('precondition_failed', 'no room for another combination')
    }
    return next
  })
}

export async function deleteCombination(db: Db, session: PageSession, siteId: string, id: string): Promise<CombinationList> {
  return change(db, session, siteId, 'deleted', (saved) => saved.filter((item) => item.id !== id))
}
