import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { MerchantFactsSnapshotView } from '@/components/desktop/catalog-facts'
import type { AdminSession } from './session'

/** Where each ledger row came from, so two competing values can be told apart. */
export async function withFactSources(db: Db, session: AdminSession, snapshot: MerchantFactsSnapshotView) {
  if (!snapshot.items?.length) return snapshot
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string; origin: string; name: string | null; page: number | null; quote: string | null }>(
      `SELECT f.id, f.origin, s.file_name AS name, f.source_page AS page, f.source_quote AS quote
         FROM fact f LEFT JOIN source_file s ON s.tenant_id = f.tenant_id AND s.id = f.source_file_id
        WHERE f.tenant_id = app_tenant_id()`,
    )
    const sources = new Map(res.rows.map((r) => [r.id, { origin: r.origin, sourceFileName: r.name, sourcePage: r.page, sourceExcerpt: r.quote }]))
    return { ...snapshot, items: snapshot.items.map((item) => ({ ...item, ...sources.get(item.id) })) }
  })
}

/** The confirmed value wins: every competing draft for the same subject and attribute is rejected. */
export function chooseFactValue(db: Db, session: AdminSession, factId: string): Promise<void> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to adjudicate facts')
    const chosen = await tx.query(`SELECT 1 FROM fact WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'CONFIRMED'`, [factId])
    if (!chosen.rows.length) throw new AppError('not_found', 'confirmed fact not found')
    await tx.query(
      `WITH rejected AS (
         UPDATE fact f SET status = 'REJECTED' FROM fact w
          WHERE w.tenant_id = app_tenant_id() AND w.id = $1::uuid AND f.tenant_id = w.tenant_id AND f.status = 'DRAFT'
            AND f.subject_type = w.subject_type AND f.subject_id IS NOT DISTINCT FROM w.subject_id AND f.attribute_key = w.attribute_key
         RETURNING f.id)
       INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       SELECT app_tenant_id(), 'USER', app_user_id(), 'fact.rejected', 'fact', id, jsonb_build_object('chosenFactId', $1::text) FROM rejected`,
      [factId],
    )
  })
}
