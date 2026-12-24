// ADMIN #64: a person corrects the value of a candidate (DRAFT) fact before confirming it.
import { AppError, factValueSchema } from '@platform/core'
import type { Db } from '@platform/db'
import { displayFactValue } from '@/server/pages'
import type { AdminSession } from '@/server/session'

const toNumber = (text: string): number => (/^[+-]?\d[\d,]*(\.\d+)?$/.test(text.trim()) ? Number(text.trim().replaceAll(',', '')) : Number.NaN)

/** The typed text read as the same kind of value the draft already holds. */
function retype(current: Record<string, unknown>, text: string): unknown {
  if (current.t === 'number') return { ...current, n: toNumber(text) }
  if (current.t === 'range') {
    const [min = '', max = ''] = text.split(/\s*[–~-]\s*/)
    return { ...current, min: toNumber(min), max: toNumber(max) }
  }
  if (current.t === 'list') return { ...current, items: text.split(/\s*[,，、]\s*/).filter(Boolean) }
  if (current.t === 'date') return { ...current, date: text }
  return { ...current, t: 'text', text }
}

export async function editMerchantDraftFact(db: Db, session: AdminSession, factId: string, text: string): Promise<{ valueDisplay: string }> {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'fact.manage', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to edit fact')

    const found = await tx.query<{ value: Record<string, unknown>; checked: boolean }>(
      `SELECT f.value, EXISTS (SELECT 1 FROM fact_evidence e WHERE e.tenant_id = f.tenant_id AND e.fact_id = f.id AND e.check_status = 'PASSED') AS checked
         FROM fact f WHERE f.tenant_id = app_tenant_id() AND f.id = $1::uuid AND f.status = 'DRAFT' FOR UPDATE OF f`,
      [factId],
    )
    const draft = found.rows[0]
    if (!draft) throw new AppError('not_found', 'draft fact not found')
    // the passed check was made against the old value
    if (draft.checked) throw new AppError('conflict', 'this draft has checked evidence; add a new fact instead')

    const parsed = factValueSchema.safeParse(retype(draft.value, text.trim()))
    if (!parsed.success) throw new AppError('invalid_input', 'the value does not match the field type')

    const unit = 'unit' in parsed.data ? (parsed.data.unit ?? null) : null
    await tx.query(`UPDATE fact SET value = $2::jsonb, unit = coalesce($3, unit) WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [
      factId,
      JSON.stringify(parsed.data),
      unit,
    ])
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (app_tenant_id(), 'USER', app_user_id(), 'fact.edit', 'fact', $1::uuid, $2::jsonb)`,
      [factId, JSON.stringify({ from: draft.value, to: parsed.data })],
    )
    return { valueDisplay: displayFactValue(parsed.data) }
  })
}
