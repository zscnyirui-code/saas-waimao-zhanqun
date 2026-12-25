// 侵权通知与官方来函的收件登记（abuse_report、official_request）。后续处置走 ops-notice-writes。

import { verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import { getOpsDb, hasConfiguredOpsDatabase } from './db'
import { appendOpsAudit, OPS_WRITE_ROLES, type OpsWriteContext, OpsWriteError, textField, uuidField } from './ops-finance-write'
import { NOTICE_CATEGORIES } from './ops-notice-writes'
import type { OpsStaffSession } from './staff-session'

const LETTER_TYPES = ['DATA_DISCLOSURE', 'CONTENT_REMOVAL', 'DATA_PRESERVATION', 'OTHER']
const LETTER_CHANNELS = ['EMAIL', 'POST', 'PORTAL', 'IN_PERSON', 'OTHER']
const ALLOWED_REQUESTED_SCOPES = ['ACCOUNT_BASIC', 'ORDER_METADATA', 'PAYMENT_SUMMARY', 'CREDENTIAL_MATERIAL', 'CROSS_TENANT_BULK']
const INTAKE_NOTE = '运营台登记侵权通知与官方来函'

/** 可登记的员工拿到商户下拉清单；其他情况返回 null，页面不显示登记表单。 */
export async function loadNoticeIntake(session: OpsStaffSession): Promise<{ readonly tenants: readonly { id: string; name: string }[] } | null> {
  if (!hasConfiguredOpsDatabase() || session.qaTenantIds) return null
  try {
    const db = await getOpsDb()
    const staff = await verifyOpsPlatformStaffInDb(db, { staffId: session.staffId, email: session.email, reason: INTAKE_NOTE })
    if (!OPS_WRITE_ROLES.has(staff.staffRole)) return null
    const tenants = await db.asPlatform({ staffId: staff.staffId, reason: INTAKE_NOTE }, async (tx) => {
      const found = await tx.query<{ id: string; name: string }>(
        `SELECT id::text, COALESCE(NULLIF(btrim(display_name_zh), ''), legal_name) AS name FROM tenant WHERE status <> 'CLOSED' ORDER BY name LIMIT 200`,
      )
      return found.rows
    })
    return { tenants }
  } catch {
    return null
  }
}

function oneOf(value: unknown, allowed: readonly string[]): string {
  if (typeof value !== 'string' || !allowed.includes(value)) throw new OpsWriteError('invalid_input')
  return value
}

const optional = (value: unknown, min: number, max: number) => (value ? textField(value, min, max) : null)

function parseRequestedDataScopes(raw: unknown): readonly string[] {
  if (raw === undefined || raw === null || raw === '') return []
  const items = Array.isArray(raw) ? raw : [raw]
  if (items.length > ALLOWED_REQUESTED_SCOPES.length) throw new OpsWriteError('invalid_input')
  const out: string[] = []
  for (const item of items) {
    if (typeof item !== 'string' || !ALLOWED_REQUESTED_SCOPES.includes(item)) {
      throw new OpsWriteError('invalid_input')
    }
    if (!out.includes(item)) out.push(item)
  }
  return out
}

export async function registerNoticeIntake({ db, staff, body }: OpsWriteContext) {
  const kind = oneOf(body.kind, ['notice', 'letter'])
  const id = uuidField(body.id)
  const reason = textField(body.reason)
  const tenantId = body.tenantId ? uuidField(body.tenantId) : null
  const requestedDataScopes = kind === 'letter' ? parseRequestedDataScopes(body.requestedDataScopes) : []

  await db.asPlatform({ staffId: staff.staffId, reason: INTAKE_NOTE }, async (tx) => {
    let inserted: { readonly rows: readonly { id: string }[] }
    if (kind === 'notice') {
      const targetUrl = textField(body.targetUrl, 8, 2048)
      const reporterEmail = optional(body.reporterEmail, 3, 320)
      if (!/^https?:\/\/\S+$/.test(targetUrl) || (reporterEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(reporterEmail))) {
        throw new OpsWriteError('invalid_input')
      }
      inserted = await tx.query<{ id: string }>(
        `INSERT INTO abuse_report (tenant_id, source, category, target_url, description, reporter_name, reporter_email, dedupe_key)
         VALUES ($1::uuid, 'STAFF', $2, $3, $4, $5, $6, $7)
         ON CONFLICT (source, dedupe_key) DO NOTHING RETURNING id::text`,
        [
          tenantId,
          oneOf(body.category, NOTICE_CATEGORIES),
          targetUrl,
          textField(body.description, 1, 10000),
          optional(body.reporterName, 1, 200),
          reporterEmail,
          `notice:${id}`,
        ],
      )
    } else {
      const jurisdiction = textField(body.jurisdiction, 2, 2).toUpperCase()
      if (!/^[A-Z]{2}$/.test(jurisdiction)) throw new OpsWriteError('invalid_input')
      // 到期日按马来西亚时间当天结束
      const dueAt = body.dueDate ? new Date(`${textField(body.dueDate, 10, 10)}T23:59:59+08:00`) : null
      if (dueAt && !(dueAt.getTime() > Date.now())) throw new OpsWriteError('invalid_input')
      inserted = await tx.query<{ id: string }>(
        `INSERT INTO official_request (id, tenant_id, authority, jurisdiction, request_type, reference_no, received_via, due_at, summary, notification_prohibited)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (id) DO NOTHING RETURNING id::text`,
        [
          id,
          tenantId,
          textField(body.authority, 2, 300),
          jurisdiction,
          oneOf(body.requestType, LETTER_TYPES),
          optional(body.referenceNo, 1, 200),
          oneOf(body.receivedVia, LETTER_CHANNELS),
          dueAt?.toISOString() ?? null,
          textField(body.summary, 1, 4000),
          body.notificationProhibited === 'on' || body.notificationProhibited === true,
        ],
      )
    }
    const targetId = inserted.rows[0]?.id
    // 同一编号重复提交：第一次已经落库
    if (!targetId) return
    // 员工文字只记在不挂租户的审计行上（商户看不到举报人与保密来函）
    await appendOpsAudit(tx, {
      tenantId: null,
      staffId: staff.staffId,
      action: kind === 'notice' ? 'abuse_report.register' : 'official_request.register',
      targetType: kind === 'notice' ? 'abuse_report' : 'official_request',
      targetId,
      reason,
      metadata: kind === 'letter' && requestedDataScopes.length > 0 ? { tenantId, requestedDataScopes } : { tenantId },
    })
  })
  return { body: { status: 'RECORDED' } }
}
