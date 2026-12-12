import { AppError } from '@platform/core'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

const limit = 20
type ChecklistItem = { item: 'PROFORMA_INVOICE' | 'COMMUNICATION' | 'DELIVERY_PROOF' | 'OTHER'; status: 'MISSING' | 'READY' }
type Row = { has_more: boolean } & ({ id: null } | { id: string; status: 'OPEN'; evidence_due_at: Date | null; checklist: ChecklistItem[] })

// 第 21 项只用于 hasMore；对前 20 项在库内逐项投影，原数组的重复项和顺序均保留。
// 不按当前时间过滤或归类；仅看争议上已存的状态和截止时间。
const query = `
  WITH member_access AS MATERIALIZED (
    SELECT m.tenant_id FROM membership m JOIN tenant t ON t.id = m.tenant_id
    WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING','ACTIVE')
      AND app_member_can(m.tenant_id, 'refund.create', 'read')
  ), keys AS MATERIALIZED (
    SELECT d.id, d.evidence_due_at FROM member_access a JOIN dispute d ON d.tenant_id = a.tenant_id
    WHERE d.status = 'OPEN' ORDER BY d.evidence_due_at ASC NULLS LAST, d.id ASC LIMIT $3
  ), visible AS (
    SELECT id FROM keys ORDER BY evidence_due_at ASC NULLS LAST, id ASC LIMIT $4
  )
  SELECT EXISTS(SELECT 1 FROM keys OFFSET $4) AS has_more, d.id, d.status, d.evidence_due_at,
         CASE WHEN d.id IS NOT NULL THEN coalesce((
           SELECT jsonb_agg(jsonb_build_object('item', e.entry ->> 'item', 'status', e.entry ->> 'status') ORDER BY e.seq)
           FROM jsonb_array_elements(d.evidence_checklist) WITH ORDINALITY AS e(entry, seq)
         ), '[]'::jsonb) END AS checklist
  FROM member_access a LEFT JOIN visible v ON true
  LEFT JOIN dispute d ON d.tenant_id = a.tenant_id AND d.id = v.id AND d.status = 'OPEN'
  ORDER BY d.evidence_due_at ASC NULLS LAST, d.id ASC`

export function readDisputeEvidenceQueue(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<Row>(query, [session.tenantId, session.userId, limit + 1, limit])
    const first = rows[0]
    if (!first) throw new AppError('forbidden', '不能查看争议证据队列')
    return {
      items: rows.flatMap((d) =>
        d.id === null ? [] : [{ id: d.id, status: d.status, evidenceDueAt: d.evidence_due_at?.toISOString() ?? null, checklist: d.checklist }],
      ),
      hasMore: first.has_more,
    }
  })
}
