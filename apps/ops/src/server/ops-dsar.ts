// /dsar-workflow 专页：商户成员在后台提交的个人数据请求（DATA_SUBJECT_REQUEST 工单）与计时台账 data_subject_request。
// 员工接手、核验身份、记录处理步骤、导出成员本人数据、办结；每一步都写 audit_log。本页不删除、不更正任何业务数据。

import { createHash, randomUUID } from 'node:crypto'
import { AppError, type StaffRole } from '@platform/core'
import type { getOpsDb } from '@/server/db'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]
type Row = Record<string, unknown>

export const DSAR_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS']

export type OpsDsarKind = 'ACCESS' | 'RECTIFICATION' | 'ERASURE' | 'PORTABILITY'

export interface OpsDsarCase {
  /** 工单编号；买家端提交、没有工单的请求用请求自己的编号 */
  readonly id: string
  readonly kind: OpsDsarKind
  /** MEMBER 成员本人；BUYER_FILED 商户替某位买家向平台提交（只能记录步骤、回复结束）；BUYER_SITE 买家在商户网站上提交，由商户处理 */
  readonly source: 'MEMBER' | 'BUYER_FILED' | 'BUYER_SITE'
  readonly buyer: string | null
  readonly tenantName: string
  readonly requester: string
  readonly note: string
  readonly exportFormat: string | null
  readonly status: 'NEW' | 'RECEIVED' | 'IN_PROGRESS' | 'FORWARDED' | 'COMPLETED' | 'REJECTED'
  readonly ticketStatus: string | null
  readonly receivedAt: string
  readonly dueAt: string
  readonly identityVerifiedAt: string | null
  readonly handlerName: string | null
  readonly outcomeNote: string | null
  readonly exportedAt: string | null
  readonly steps: readonly { readonly action: string; readonly staffName: string; readonly reason: string; readonly at: string }[]
}

export interface OpsDsarView {
  readonly cases: readonly OpsDsarCase[]
  /** 法定最低保留期（删除请求办结时会原样告诉申请人） */
  readonly retention: readonly { readonly category: string; readonly years: number }[]
}

const TENANT_NAME = `coalesce(nullif(t.display_name_zh, ''), t.legal_name)`
const DAY_MS = 86_400_000
const KIND_BY_CONTEXT: Record<string, OpsDsarKind> = {
  lookup: 'ACCESS',
  portability: 'PORTABILITY',
  rectification: 'RECTIFICATION',
  erasure: 'ERASURE',
  export: 'PORTABILITY',
  erase: 'ERASURE',
}
type TicketContext = { kind?: string; note?: string; exportFormat?: string | null; privacyContactId?: string; action?: string }
const RETENTION_LABEL: Record<string, readonly [string, string]> = {
  PAYMENT_RECORD: ['payment records', '收款记录'],
  WALLET_RECORD: ['wallet records', '钱包账目'],
  AUDIT_LOG: ['audit logs', '审计日志'],
  OFFICIAL_REQUEST: ['official requests', '官方调证记录'],
  SOCIAL_PUBLISH_EVIDENCE: ['social publishing evidence', '社媒发布留痕'],
}

const iso = (value: unknown) => (value ? new Date(value as string | Date).toISOString() : null)

async function statutoryRetention(tx: OpsTx) {
  const { rows } = await tx.query<{ data_category: string; years: number }>(
    `SELECT data_category, (extract(epoch FROM retention) / 31557600)::int AS years
       FROM retention_policy WHERE is_minimum AND retention IS NOT NULL AND country IS NULL ORDER BY data_category`,
  )
  return rows.map((r) => ({ category: r.data_category, years: Number(r.years) }))
}

export async function readOpsDsarFromDb(
  db: OpsDb,
  input: { readonly staffId: string; readonly email: string },
): Promise<{ readonly staffRole: StaffRole; readonly view: OpsDsarView }> {
  const reason = '运营台读取个人数据请求队列'
  const staff = await verifyOpsPlatformStaffInDb(db, { ...input, reason })
  const canSeeContact = DSAR_WRITE_ROLES.includes(staff.staffRole)
  const view = await db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const { rows } = await tx.query<Row>(
      `WITH filed AS (
         SELECT k.id AS ticket_id, d.id AS request_id, k.tenant_id, k.opened_by, k.context, k.status AS ticket_status,
                k.created_at AS filed_at, k.resolution_due_at, k.assignee_id
           FROM ticket k LEFT JOIN data_subject_request d ON d.tenant_id = k.tenant_id AND d.ticket_id = k.id
          WHERE k.category = 'DATA_SUBJECT_REQUEST' AND k.context ?| array['kind', 'privacyContactId']
         UNION ALL
         SELECT NULL, d.id, d.tenant_id, d.subject_user_id, NULL, NULL, d.received_at, d.due_at, NULL
           FROM data_subject_request d
          WHERE NOT EXISTS (SELECT 1 FROM ticket k WHERE k.id = d.ticket_id AND k.context ?| array['kind', 'privacyContactId'])
       )
       SELECT f.*, d.request_type, d.status, d.identity_verified_at, d.due_at, d.outcome_note, d.details, d.requester_email,
              d.requester_name, u.email, u.display_name, h.display_name AS handler_name, ${TENANT_NAME} AS tenant_name, c.name AS buyer_name, c.email AS buyer_email
         FROM filed f
         JOIN tenant t ON t.id = f.tenant_id
         LEFT JOIN data_subject_request d ON d.id = f.request_id
         LEFT JOIN user_account u ON u.id = f.opened_by
         LEFT JOIN user_account h ON h.id = coalesce(d.handled_by, f.assignee_id)
         LEFT JOIN contact c ON c.tenant_id = f.tenant_id AND c.id::text = f.context->>'privacyContactId'
        ORDER BY (d.status IN ('COMPLETED', 'REJECTED') OR (d.id IS NULL AND f.ticket_status IN ('RESOLVED', 'CLOSED'))) IS TRUE, coalesce(d.due_at, f.resolution_due_at, f.filed_at + interval '30 days')
        LIMIT 200`,
    )
    const ids = rows.map((r) => r.ticket_id).filter(Boolean)
    const steps = await tx.query<Row>(
      `SELECT a.target_id, a.action, a.access_reason, a.created_at, u.display_name
         FROM audit_log a LEFT JOIN user_account u ON u.id = a.staff_id
        WHERE a.target_type = 'ticket' AND a.action LIKE 'privacy.request.%' AND a.actor_type = 'STAFF' AND a.target_id = ANY($1::uuid[])
        ORDER BY a.created_at`,
      [ids],
    )
    const cases = rows.map((r): OpsDsarCase => {
      const context = (r.context ?? {}) as TicketContext
      const source = !r.ticket_id ? 'BUYER_SITE' : context.privacyContactId ? 'BUYER_FILED' : 'MEMBER'
      // 商户替买家提交的请求没有台账行，状态看工单；本页对它不做任何数据操作，结束即“未执行”
      const ticketState = r.ticket_status === 'RESOLVED' || r.ticket_status === 'CLOSED' ? 'REJECTED' : r.assignee_id ? 'IN_PROGRESS' : 'NEW'
      const mine = steps.rows.filter((s) => s.target_id === r.ticket_id)
      const email = String(r.requester_email ?? r.email ?? '')
      const name = String(r.requester_name ?? r.display_name ?? '')
      return {
        id: String(r.ticket_id ?? r.request_id),
        kind: (r.request_type as OpsDsarKind) ?? KIND_BY_CONTEXT[context.kind ?? context.action ?? ''] ?? 'ACCESS',
        source,
        buyer: source === 'BUYER_FILED' && canSeeContact ? [r.buyer_name, r.buyer_email].filter(Boolean).join(' · ') || null : null,
        tenantName: String(r.tenant_name),
        requester: canSeeContact ? `${name} <${email}>` : `***@${email.split('@')[1] ?? ''}`,
        note: canSeeContact ? String(context.note ?? r.details ?? '') : '',
        exportFormat: context.exportFormat ?? null,
        status: source === 'BUYER_FILED' ? ticketState : ((r.status as OpsDsarCase['status']) ?? 'NEW'),
        ticketStatus: (r.ticket_status as string | null) ?? null,
        receivedAt: iso(r.filed_at) as string,
        dueAt: iso(r.due_at ?? r.resolution_due_at) ?? new Date(Date.parse(iso(r.filed_at) as string) + 30 * DAY_MS).toISOString(),
        identityVerifiedAt: iso(r.identity_verified_at),
        handlerName: (r.handler_name as string | null) ?? null,
        outcomeNote: (r.outcome_note as string | null) ?? null,
        exportedAt: iso(mine.findLast((s) => s.action === 'privacy.request.export')?.created_at),
        steps: mine.map((s) => ({
          action: String(s.action).slice('privacy.request.'.length),
          staffName: String(s.display_name ?? ''),
          reason: canSeeContact ? String(s.access_reason) : '',
          at: iso(s.created_at) as string,
        })),
      }
    })
    return { cases, retention: await statutoryRetention(tx) }
  })
  return { staffRole: staff.staffRole, view }
}

interface OpenCase {
  readonly tenantId: string
  readonly openedBy: string
  readonly ticketStatus: string
  readonly context: TicketContext
  readonly createdAt: string
  readonly dueAt: string | null
  readonly request: Row | null
}

/** 在写事务里锁住工单与请求行；办结过的请求不能再动 */
async function lockCase(tx: OpsTx, ticketId: string): Promise<OpenCase> {
  const ticket = (
    await tx.query<Row>(
      `SELECT tenant_id, opened_by, status, context, created_at, resolution_due_at
         FROM ticket WHERE id = $1::uuid AND category = 'DATA_SUBJECT_REQUEST' AND context ?| array['kind', 'privacyContactId'] FOR UPDATE`,
      [ticketId],
    )
  ).rows[0]
  if (!ticket?.opened_by) throw new AppError('not_found', 'request not found')
  const request = (await tx.query<Row>(`SELECT * FROM data_subject_request WHERE ticket_id = $1::uuid ORDER BY created_at LIMIT 1 FOR UPDATE`, [ticketId]))
    .rows[0]
  if (request && (request.status === 'COMPLETED' || request.status === 'REJECTED')) throw new AppError('conflict', 'request already closed')
  return {
    tenantId: String(ticket.tenant_id),
    openedBy: String(ticket.opened_by),
    ticketStatus: String(ticket.status),
    context: ticket.context as OpenCase['context'],
    createdAt: iso(ticket.created_at) as string,
    dueAt: iso(ticket.resolution_due_at),
    request: request ?? null,
  }
}

async function audit(tx: OpsTx, tenantId: string, staffId: string, action: string, ticketId: string, reason: string, metadata: Row = {}) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
     VALUES ($1::uuid, 'STAFF', $2::uuid, $3, 'ticket', $4::uuid, $5, $6::jsonb)`,
    [tenantId, staffId, `privacy.request.${action}`, ticketId, reason, JSON.stringify(metadata)],
  )
}

function text(value: unknown, min: number, max: number): string {
  const out = typeof value === 'string' ? value.trim() : ''
  if (out.length < min || out.length > max) throw new AppError('invalid_input', 'text length out of range')
  return out
}

async function withCase<T>(
  db: OpsDb,
  staffId: string,
  email: string | null,
  ticketId: string,
  reason: string,
  fn: (tx: OpsTx, found: OpenCase, staff: string) => Promise<T>,
): Promise<T> {
  if (!isValidOpsUuid(ticketId)) throw new AppError('invalid_input', 'bad id')
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, email, reason: '运营台处理个人数据请求', allowedRoles: DSAR_WRITE_ROLES })
  const tenant = await db.asPlatform({ staffId: staff.staffId, reason }, (tx) =>
    tx.query<{ tenant_id: string }>(`SELECT tenant_id FROM ticket WHERE id = $1::uuid AND category = 'DATA_SUBJECT_REQUEST'`, [ticketId]),
  )
  const tenantId = tenant.rows[0]?.tenant_id
  if (!tenantId) throw new AppError('not_found', 'request not found')
  return db.asPlatform({ staffId: staff.staffId, reason, tenantId }, async (tx) => fn(tx, await lockCase(tx, ticketId), staff.staffId))
}

/** 删除请求结束时附在回复末尾：没有删任何数据，以及法定最低保留期 */
async function nothingDeletedNote(tx: OpsTx, readerId: string): Promise<string> {
  const locale = (await tx.query<{ preferred_locale: string }>(`SELECT preferred_locale FROM user_account WHERE id = $1::uuid`, [readerId])).rows[0]
  const en = !locale?.preferred_locale.startsWith('zh')
  const kept = (await statutoryRetention(tx))
    .map((r) => {
      const label = RETENTION_LABEL[r.category]?.[en ? 0 : 1] ?? r.category
      return en ? `${label} at least ${r.years} years` : `${label}至少 ${r.years} 年`
    })
    .join(en ? '; ' : '；')
  return en
    ? `\n\nNo data has been deleted by closing this request. Records the law requires us to keep: ${kept}.`
    : `\n\n本次办结没有删除任何数据。依法必须保留的记录：${kept}。`
}

/** 商户替买家提交的请求：接手、记录步骤、回复结束。本页不导出也不删除买家数据，所以没有“已完成”。 */
async function handleBuyerFiled(tx: OpsTx, found: OpenCase, staffId: string, ticketId: string, reason: string, body: Readonly<Record<string, unknown>>) {
  const { tenantId } = found
  if (found.ticketStatus === 'RESOLVED' || found.ticketStatus === 'CLOSED') throw new AppError('conflict', 'request already closed')
  if (body.action === 'take') {
    await tx.query(`UPDATE ticket SET assignee_id = $2::uuid WHERE id = $1::uuid`, [ticketId, staffId])
    return audit(tx, tenantId, staffId, 'take', ticketId, reason)
  }
  if (body.action === 'note') return audit(tx, tenantId, staffId, 'note', ticketId, reason)
  if (body.action !== 'close' || body.outcome !== 'REJECTED') throw new AppError('precondition_failed', 'this request can only be answered and closed')
  let reply = text(body.reply, 8, 3000)
  if (found.context.action === 'erase') reply += await nothingDeletedNote(tx, found.openedBy)
  await tx.query(`INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1::uuid, $2::uuid, 'STAFF', $3::uuid, $4)`, [
    tenantId,
    ticketId,
    staffId,
    reply,
  ])
  await tx.query(`UPDATE ticket SET status = 'RESOLVED', assignee_id = $2::uuid WHERE id = $1::uuid`, [ticketId, staffId])
  return audit(tx, tenantId, staffId, 'close', ticketId, reason, { outcome: 'REJECTED' })
}

export async function mutateOpsDsarInDb(
  db: OpsDb,
  input: { readonly staffId: string; readonly email: string | null; readonly ticketId: string; readonly body: Readonly<Record<string, unknown>> },
): Promise<void> {
  const { body, ticketId } = input
  const reason = text(body.reason, 8, 500)
  await withCase(db, input.staffId, input.email, ticketId, reason, async (tx, found, staffId) => {
    const { request, tenantId } = found
    if (found.context.privacyContactId) return handleBuyerFiled(tx, found, staffId, ticketId, reason, body)

    if (body.action === 'take') {
      let requestId = request?.id
      if (!requestId) {
        const user = (
          await tx.query<{ email: string | null; display_name: string }>(`SELECT email, display_name FROM user_account WHERE id = $1::uuid`, [found.openedBy])
        ).rows[0]
        if (!user?.email) throw new AppError('precondition_failed', 'member has no email address')
        requestId = randomUUID()
        await tx.query(
          `INSERT INTO data_subject_request (id, tenant_id, ticket_id, request_type, subject_kind, requester_name, requester_email,
             subject_user_id, details, idempotency_key, received_at)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'MERCHANT_USER', $5, $6, $7::uuid, $8, $9, $10::timestamptz)`,
          [
            requestId,
            tenantId,
            ticketId,
            KIND_BY_CONTEXT[found.context.kind ?? ''] ?? 'ACCESS',
            user.display_name.trim() || null,
            user.email,
            found.openedBy,
            found.context.note || null,
            `ticket:${ticketId}`,
            found.createdAt,
          ],
        )
      }
      await tx.query(
        `UPDATE data_subject_request SET status = 'IN_PROGRESS', handled_by = $2::uuid,
           due_at = coalesce(due_at, $3::timestamptz, received_at + interval '30 days') WHERE id = $1::uuid`,
        [requestId, staffId, found.dueAt],
      )
      await tx.query(`UPDATE ticket SET assignee_id = $2::uuid WHERE id = $1::uuid`, [ticketId, staffId])
      await audit(tx, tenantId, staffId, 'take', ticketId, reason)
      return
    }

    // 以下各步都要求已经接手
    if (!request) throw new AppError('precondition_failed', 'take the request first')

    if (body.action === 'verify') {
      if (request.identity_verified_at) throw new AppError('conflict', 'identity already verified')
      await tx.query(`UPDATE data_subject_request SET identity_verified_at = now() WHERE id = $1::uuid`, [request.id])
      await audit(tx, tenantId, staffId, 'verify', ticketId, reason)
      return
    }

    if (body.action === 'note') {
      await audit(tx, tenantId, staffId, 'note', ticketId, reason)
      return
    }

    if (body.action !== 'close') throw new AppError('invalid_input', 'unknown action')
    const outcome = body.outcome
    if (outcome !== 'COMPLETED' && outcome !== 'REJECTED') throw new AppError('invalid_input', 'bad outcome')
    let reply = text(body.reply, 8, 3000)

    if (outcome === 'COMPLETED') {
      if (!request.identity_verified_at) throw new AppError('precondition_failed', 'identity not verified')
      // 本页不删任何数据，删除请求因此永远不能记为已完成
      if (request.request_type === 'ERASURE') throw new AppError('precondition_failed', 'erasure is not performed here')
      if (request.request_type === 'ACCESS' || request.request_type === 'PORTABILITY') {
        const exported = await tx.query(`SELECT 1 FROM audit_log WHERE target_id = $1::uuid AND action = 'privacy.request.export' LIMIT 1`, [ticketId])
        if (!exported.rows[0]) throw new AppError('precondition_failed', 'generate the data file first')
      }
    }

    if (request.request_type === 'ERASURE') reply += await nothingDeletedNote(tx, found.openedBy)

    await tx.query(`INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1::uuid, $2::uuid, 'STAFF', $3::uuid, $4)`, [
      tenantId,
      ticketId,
      staffId,
      reply,
    ])
    await tx.query(`UPDATE data_subject_request SET status = $2, outcome_note = $3, handled_by = $4::uuid WHERE id = $1::uuid`, [
      request.id,
      outcome,
      reply,
      staffId,
    ])
    if (found.ticketStatus === 'OPEN' || found.ticketStatus === 'WAITING_CUSTOMER') {
      await tx.query(`UPDATE ticket SET status = 'RESOLVED', assignee_id = $2::uuid WHERE id = $1::uuid`, [ticketId, staffId])
    }
    await audit(tx, tenantId, staffId, 'close', ticketId, reason, { outcome })
  })
}

/**
 * 成员本人数据的 JSON 文件。账号、会话与登录记录跟着人走；工单、通知、协议确认与操作记录只取提出请求的这个工作区，
 * 不带出其他工作区的内容。密钥类字段（会话令牌、登录因子）从不导出。
 */
export async function exportOpsDsarDataFromDb(
  db: OpsDb,
  input: { readonly staffId: string; readonly email: string | null; readonly ticketId: string; readonly reason: unknown },
): Promise<string> {
  const reason = text(input.reason, 8, 500)
  return withCase(db, input.staffId, input.email, input.ticketId, reason, async (tx, found, staffId) => {
    const { request, tenantId, openedBy } = found
    if (found.context.privacyContactId) throw new AppError('precondition_failed', 'no data file for this request type')
    if (!request?.identity_verified_at) throw new AppError('precondition_failed', 'identity not verified')
    if (request.request_type !== 'ACCESS' && request.request_type !== 'PORTABILITY')
      throw new AppError('precondition_failed', 'no data file for this request type')

    const q = async (sql: string, params: readonly unknown[]) => (await tx.query<Row>(sql, [...params])).rows
    const both = [tenantId, openedBy]
    const data = {
      account: await q(
        `SELECT id, email, phone, display_name, preferred_locale, time_zone, created_at, email_verified_at, phone_verified_at
           FROM user_account WHERE id = $1::uuid`,
        [openedBy],
      ),
      workspaceMembership: await q(
        `SELECT ${TENANT_NAME} AS workspace, m.role, m.status, m.created_at FROM membership m JOIN tenant t ON t.id = m.tenant_id
          WHERE m.tenant_id = $1::uuid AND m.user_id = $2::uuid`,
        both,
      ),
      sessions: await q(
        `SELECT app, login_method, ip, country, user_agent, device_label, created_at, last_seen_at, expires_at, revoked_at
           FROM session WHERE user_id = $1::uuid ORDER BY created_at`,
        [openedBy],
      ),
      signInEvents: await q(`SELECT event, method, app, ip, country, user_agent, created_at FROM login_event WHERE user_id = $1::uuid ORDER BY created_at`, [
        openedBy,
      ]),
      supportTickets: await q(
        `SELECT id, category, subject, status, context, created_at, resolved_at FROM ticket WHERE tenant_id = $1::uuid AND opened_by = $2::uuid ORDER BY created_at`,
        both,
      ),
      supportMessages: await q(
        `SELECT m.ticket_id, m.author_type, m.body, m.created_at FROM ticket_message m
           JOIN ticket k ON k.tenant_id = m.tenant_id AND k.id = m.ticket_id
          WHERE k.tenant_id = $1::uuid AND k.opened_by = $2::uuid ORDER BY m.created_at`,
        both,
      ),
      agreementsAccepted: await q(
        `SELECT doc_type, doc_version, accepted_at, ip FROM legal_acceptance WHERE tenant_id = $1::uuid AND accepted_by = $2::uuid ORDER BY accepted_at`,
        both,
      ),
      notifications: await q(
        `SELECT channel, template_key, status, created_at, read_at FROM notification WHERE tenant_id = $1::uuid AND user_id = $2::uuid ORDER BY created_at`,
        both,
      ),
      activityLog: await q(
        `SELECT action, target_type, ip, created_at FROM audit_log WHERE tenant_id = $1::uuid AND actor_type = 'USER' AND actor_id = $2::uuid ORDER BY created_at`,
        both,
      ),
    }
    const file = JSON.stringify(
      {
        requestId: input.ticketId,
        requestType: request.request_type,
        generatedAt: new Date().toISOString(),
        scope:
          'Personal account, sessions and sign-in events of this member, plus the records tied to this member in the workspace the request was filed from. Credentials and session tokens are never included.',
        data,
      },
      null,
      2,
    )
    await audit(tx, tenantId, staffId, 'export', input.ticketId, reason, {
      sha256: createHash('sha256').update(file).digest('hex'),
      records: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value.length])),
    })
    return file
  })
}
