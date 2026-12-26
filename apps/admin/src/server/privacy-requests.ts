// I5-04：成员本人的数据主体请求。走 DATA_SUBJECT_REQUEST 类工单（0140），只能看到自己提的。
// data_subject_request 台账只允许平台角色写入，商户后台这个入口没有该角色，台账由平台同事建。

import { AppError } from '@platform/core'
import type { Db, Queryable } from '@platform/db'
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { totpEnv } from './auth'
import type { AdminSession } from './session'

const SLA_DAYS = 30

export interface PrivacyRequestInput {
  kind: 'lookup' | 'portability' | 'rectification' | 'erasure'
  note: string
  exportFormat: 'json' | 'csv' | 'zip' | null
}

type Row = {
  id: string
  status: string
  context: { kind?: string; note?: string; exportFormat?: string | null }
  created_at: Date
  updated_at: Date
  resolution_due_at: Date | null
  replies?: string[]
  file_until?: Date | null
}

function toRecord(row: Row) {
  return {
    id: row.id,
    kind: row.context.kind,
    status: row.status === 'RESOLVED' || row.status === 'CLOSED' ? 'ready' : 'pending',
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    dueAt: (row.resolution_due_at ?? new Date(row.created_at.getTime() + SLA_DAYS * 86_400_000)).toISOString(),
    note: row.context.note ?? '',
    exportFormat: row.context.exportFormat ?? null,
    supportReplies: row.replies ?? [],
    exportFileUntil: row.file_until?.toISOString() ?? null,
  }
}

async function memberRole(tx: Queryable, session: AdminSession): Promise<string> {
  const { rows } = await tx.query<{ role: string }>(`SELECT role FROM membership WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'`, [
    session.tenantId,
    session.userId,
  ])
  if (!rows[0]) throw new AppError('forbidden', 'Active membership required')
  return rows[0].role
}

const SELECT = `SELECT id, status, context, created_at, updated_at, resolution_due_at,
    ARRAY(SELECT m.body FROM ticket_message m WHERE m.tenant_id = ticket.tenant_id AND m.ticket_id = ticket.id AND m.author_type = 'STAFF'
          ORDER BY m.created_at, m.id) AS replies,
    (SELECT f.expires_at FROM dsar_export_file f WHERE f.tenant_id = ticket.tenant_id AND f.ticket_id = ticket.id) AS file_until
  FROM ticket
  WHERE tenant_id = $1::uuid AND opened_by = $2::uuid AND category = 'DATA_SUBJECT_REQUEST' AND context ? 'kind'`

/** 导出、删除前用本人的验证器动态码核实身份 */
export async function verifyRequesterCode(db: Db, { userId, tenantId }: AdminSession, code: string) {
  const res = await verifyMerchantTotpFactorInDb(db, { userId, tenantId, code, env: totpEnv() })
  return res.verified ? 'ok' : res.reason
}

/** 过期的数据文件在读请求列表前删掉 */
export const purgeExpiredFiles = (db: Db, session: AdminSession) =>
  db.asTenant({ ...session, actor: 'MEMBER' }, (tx) => tx.query('SELECT app_purge_dsar_export_files()'))

export async function listPrivacyRequests(db: Db, session: AdminSession) {
  await purgeExpiredFiles(db, session)
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const role = await memberRole(tx, session)
    const { rows } = await tx.query<Row>(`${SELECT} ORDER BY created_at DESC, id DESC LIMIT 50`, [session.tenantId, session.userId])
    return { actorRole: role.toLowerCase(), requests: rows.map(toRecord) }
  })
}

export function getPrivacyRequest(db: Db, session: AdminSession, requestId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await memberRole(tx, session)
    const { rows } = await tx.query<Row>(`${SELECT} AND id = $3::uuid`, [session.tenantId, session.userId, requestId])
    if (!rows[0]) throw new AppError('not_found', 'Request not found')
    return toRecord(rows[0])
  })
}

/** 本人限时下载自己的数据文件；调用前要先核实动态码。行级安全保证只读得到本人、未过期的文件。 */
export function downloadPrivacyExport(db: Db, session: AdminSession, requestId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await memberRole(tx, session)
    const { rows } = await tx.query<{ content: string }>(`SELECT content FROM dsar_export_file WHERE tenant_id = $1::uuid AND ticket_id = $2::uuid`, [
      session.tenantId,
      requestId,
    ])
    if (!rows[0]) throw new AppError('not_found', 'File not available')
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'privacy.request.download', 'ticket', $3)`,
      [session.tenantId, session.userId, requestId],
    )
    return rows[0].content
  })
}

export function createPrivacyRequest(db: Db, session: AdminSession, input: PrivacyRequestInput) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const role = await memberRole(tx, session)
    if (input.kind === 'erasure' && role !== 'OWNER') throw new AppError('forbidden', 'Only the owner can request erasure')
    const context = { kind: input.kind, note: input.note, exportFormat: input.exportFormat }
    const { rows } = await tx.query<Row>(
      `INSERT INTO ticket (tenant_id, category, subject, source, opened_by, context)
       VALUES ($1, 'DATA_SUBJECT_REQUEST', $2, 'ADMIN', $3, $4::jsonb)
       RETURNING id, status, context, created_at, updated_at, resolution_due_at`,
      [session.tenantId, `Data subject request: ${input.kind}`, session.userId, JSON.stringify(context)],
    )
    const row = rows[0]
    if (!row) throw new AppError('external_unavailable', 'Request was not saved')
    await tx.query(
      `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body)
       VALUES ($1, $2, 'USER', $3, $4)`,
      [session.tenantId, row.id, session.userId, input.note || `Data subject request: ${input.kind}`],
    )
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES ($1, 'USER', $2, 'privacy.request.create', 'ticket', $3, $4::jsonb)`,
      [session.tenantId, session.userId, row.id, JSON.stringify({ kind: input.kind })],
    )
    return toRecord(row)
  })
}
