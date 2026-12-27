// /dsar-workflow 专页：商户成员在后台提交的个人数据请求（DATA_SUBJECT_REQUEST 工单）与买家端提交的计时台账 data_subject_request。
// 员工接手、转交商户（BUYER_SITE）、核验身份、记录处理步骤、导出成员本人数据、办结；每一步都写 audit_log，且支持 CSR 短码解析。本页不更正业务数据；只有商户就其买家提交的删除请求会删除数据。

import { createHash, randomUUID } from 'node:crypto'
import { AppError, type StaffRole } from '@platform/core'
import { scrubDsarRawUuids, toDsarShortRef } from '@/app/dsar-workflow/dsar-workflow-model'
import type { getOpsDb } from '@/server/db'
import { type BuyerRef, buildBuyerExport, buyerRefForAddress, eraseBuyer, erasureReceipt } from '@/server/dsar-buyer-data'
import { EXPORT_MAX_CHARS, EXPORT_TOO_LARGE, readWorkspaceData, toCsvBundle, workspaceTooLarge } from '@/server/dsar-workspace-data'
import { notifyTicketAnswer } from '@/server/ops-notify'
import { loadLegalHoldsByTenant } from '@/server/ops-tenant-offboard'
import { isValidOpsUuid, verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>
type OpsTx = Parameters<Parameters<OpsDb['asPlatform']>[1]>[0]
type Row = Record<string, unknown>

export const DSAR_WRITE_ROLES: readonly StaffRole[] = ['PLATFORM_ADMIN', 'OPERATIONS']

export type OpsDsarKind = 'ACCESS' | 'RECTIFICATION' | 'ERASURE' | 'PORTABILITY'

const SHORT_CSR_RE = /^(?:CSR-[2-9A-Z]{6}|DSR-[0-9A-F]{8})$/i

export interface OpsDsarCase {
  /** 工单编号；买家端提交、没有工单的请求用请求自己的编号 */
  readonly id: string
  /** 脱敏安全短码（CSR-XXXXXX），用于 SSR/DOM 渲染与前端路由提交，零 36 位 UUID 暴露 */
  readonly shortRef: string
  readonly kind: OpsDsarKind
  /** MEMBER 成员本人；BUYER_FILED 商户替某位买家向平台提交（只能记录步骤、回复结束）；BUYER_SITE 买家在商户网站上提交，平台可转交商户跟进或结案 */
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
  /** When a buyer's public request was announced in the merchant's dashboard */
  readonly merchantNotifiedAt: string | null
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
type TicketContext = { kind?: string; note?: string; exportFormat?: string | null; privacyContactId?: string; privacyRequestId?: string; action?: string }
/** Filed by the merchant for a buyer: named by the contact, or by the public request when there is no contact */
const forBuyer = (context: TicketContext) => Boolean(context.privacyContactId || context.privacyRequestId)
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
  await db.asPlatform({ staffId: staff.staffId, reason }, (tx) => tx.query('SELECT app_purge_dsar_export_files()'))
  const view = await db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const { rows } = await tx.query<Row>(
      `WITH filed AS (
         SELECT k.id AS ticket_id, d.id AS request_id, k.tenant_id, k.opened_by, k.context, k.status AS ticket_status,
                k.created_at AS filed_at, k.resolution_due_at, k.assignee_id
           FROM ticket k LEFT JOIN data_subject_request d ON d.tenant_id = k.tenant_id AND d.ticket_id = k.id
          WHERE k.category = 'DATA_SUBJECT_REQUEST' AND k.context ?| array['kind', 'privacyContactId', 'privacyRequestId']
         UNION ALL
         SELECT NULL, d.id, d.tenant_id, d.subject_user_id, NULL, NULL, d.received_at, d.due_at, NULL
           FROM data_subject_request d
          WHERE NOT EXISTS (SELECT 1 FROM ticket k WHERE k.id = d.ticket_id AND k.context ?| array['kind', 'privacyContactId', 'privacyRequestId'])
       )
       SELECT f.*, d.request_type, d.status, d.identity_verified_at, d.due_at, d.outcome_note, d.details, d.requester_email,
              d.requester_name, (SELECT min(n.created_at) FROM notification n WHERE n.tenant_id = f.tenant_id
                 AND n.event_type = 'privacy.request_received' AND n.dedupe_key = 'privacy.request_received:' || f.request_id) AS merchant_notified_at, u.email, u.display_name, h.display_name AS handler_name, ${TENANT_NAME} AS tenant_name, c.name AS buyer_name, c.email AS buyer_email
         FROM filed f
         JOIN tenant t ON t.id = f.tenant_id
         LEFT JOIN data_subject_request d ON d.id = f.request_id
         LEFT JOIN user_account u ON u.id = f.opened_by
         LEFT JOIN user_account h ON h.id = coalesce(d.handled_by, f.assignee_id)
         LEFT JOIN contact c ON c.tenant_id = f.tenant_id AND c.id::text = f.context->>'privacyContactId'
        ORDER BY (d.status IN ('COMPLETED', 'REJECTED') OR (d.id IS NULL AND f.ticket_status IN ('RESOLVED', 'CLOSED'))) IS TRUE, coalesce(d.due_at, f.resolution_due_at, f.filed_at + interval '30 days')
        LIMIT 200`,
    )
    const ticketIds = rows.map((r) => r.ticket_id).filter(Boolean)
    const buyerSiteIds = rows.filter((r) => !r.ticket_id && r.request_id).map((r) => r.request_id)
    const steps = await tx.query<Row>(
      `SELECT a.target_type, a.target_id, a.action, a.access_reason, a.created_at, a.metadata->>'outcome' AS outcome, u.display_name
         FROM audit_log a LEFT JOIN user_account u ON u.id = a.staff_id
        WHERE a.action LIKE 'privacy.request.%' AND a.actor_type = 'STAFF'
          AND ((a.target_type = 'ticket' AND a.target_id = ANY($1::uuid[]))
               OR (a.target_type = 'data_subject_request' AND a.target_id = ANY($2::uuid[])))
        ORDER BY a.created_at`,
      [ticketIds, buyerSiteIds],
    )
    const cases = rows.map((r): OpsDsarCase => {
      const context = (r.context ?? {}) as TicketContext
      const source = !r.ticket_id ? 'BUYER_SITE' : forBuyer(context) ? 'BUYER_FILED' : 'MEMBER'
      const caseId = String(r.ticket_id ?? r.request_id).toLowerCase()
      const targetType = r.ticket_id ? 'ticket' : 'data_subject_request'
      const mine = steps.rows.filter((s) => s.target_type === targetType && String(s.target_id).toLowerCase() === caseId)
      const done = mine.some((s) => s.action === 'privacy.request.close' && s.outcome === 'COMPLETED') ? 'COMPLETED' : 'REJECTED'
      const ticketState = r.ticket_status === 'RESOLVED' || r.ticket_status === 'CLOSED' ? done : r.assignee_id ? 'IN_PROGRESS' : 'NEW'
      const email = String(r.requester_email ?? r.email ?? '')
      const name = String(r.requester_name ?? r.display_name ?? '')
      const rawNote = canSeeContact ? String(context.note ?? r.details ?? '') : ''
      const rawOutcome = r.outcome_note ? scrubDsarRawUuids(String(r.outcome_note), 'CSR') : null
      return {
        id: caseId,
        shortRef: toDsarShortRef(caseId, 'CSR'),
        kind: (r.request_type as OpsDsarKind) ?? KIND_BY_CONTEXT[context.kind ?? context.action ?? ''] ?? 'ACCESS',
        source,
        buyer:
          source === 'BUYER_FILED' && canSeeContact
            ? [r.buyer_name, r.buyer_email].filter(Boolean).join(' · ') || (context.privacyRequestId ? email : null)
            : null,
        tenantName: String(r.tenant_name),
        requester: canSeeContact ? (name ? `${name} <${email}>` : email) : `***@${email.split('@')[1] ?? ''}`,
        note: scrubDsarRawUuids(rawNote, 'CSR'),
        exportFormat: context.exportFormat ?? null,
        status: source === 'BUYER_FILED' ? ticketState : ((r.status as OpsDsarCase['status']) ?? 'NEW'),
        ticketStatus: (r.ticket_status as string | null) ?? null,
        receivedAt: iso(r.filed_at) as string,
        dueAt: iso(r.due_at ?? r.resolution_due_at) ?? new Date(Date.parse(iso(r.filed_at) as string) + 30 * DAY_MS).toISOString(),
        identityVerifiedAt: iso(r.identity_verified_at ?? mine.find((s) => s.action === 'privacy.request.verify')?.created_at),
        merchantNotifiedAt: iso(r.merchant_notified_at),
        handlerName: (r.handler_name as string | null) ?? null,
        outcomeNote: rawOutcome,
        exportedAt: iso(mine.findLast((s) => s.action === 'privacy.request.export')?.created_at),
        steps: mine.map((s) => ({
          action: String(s.action).slice('privacy.request.'.length),
          staffName: String(s.display_name ?? ''),
          reason: canSeeContact ? scrubDsarRawUuids(String(s.access_reason), 'CSR') : '',
          at: iso(s.created_at) as string,
        })),
      }
    })
    return { cases, retention: await statutoryRetention(tx) }
  })
  return { staffRole: staff.staffRole, view }
}

interface OpenTicketCase {
  readonly kind: 'TICKET'
  readonly id: string
  readonly tenantId: string
  readonly openedBy: string
  readonly ticketStatus: string
  readonly context: TicketContext
  readonly createdAt: string
  readonly dueAt: string | null
  readonly request: Row | null
}

interface OpenBuyerSiteCase {
  readonly kind: 'BUYER_SITE'
  readonly id: string
  readonly tenantId: string
  readonly request: Row
}

type OpenCase = OpenTicketCase | OpenBuyerSiteCase

type ResolvedTarget = {
  readonly kind: 'TICKET' | 'BUYER_SITE'
  readonly id: string
  readonly tenantId: string
}

async function resolveDsarTarget(db: OpsDb, staffId: string, rawRef: string, reason: string): Promise<ResolvedTarget> {
  const trimmed: string = rawRef.trim()
  const isUuid = isValidOpsUuid(trimmed as unknown)
  if (!isUuid && !SHORT_CSR_RE.test(trimmed)) {
    throw new AppError('invalid_input', 'bad id')
  }

  return db.asPlatform({ staffId, reason }, async (tx) => {
    if (isUuid) {
      const normalized = trimmed.toLowerCase()
      const ticketRow = (
        await tx.query<{ id: string; tenant_id: string }>(
          `SELECT id::text AS id, tenant_id::text AS tenant_id
             FROM ticket
            WHERE id = $1::uuid AND category = 'DATA_SUBJECT_REQUEST' AND context ?| array['kind', 'privacyContactId', 'privacyRequestId']`,
          [normalized],
        )
      ).rows[0]
      if (ticketRow) {
        return { kind: 'TICKET', id: ticketRow.id.toLowerCase(), tenantId: ticketRow.tenant_id.toLowerCase() }
      }
      const dsrRow = (
        await tx.query<{ id: string; tenant_id: string }>(
          `SELECT d.id::text AS id, d.tenant_id::text AS tenant_id
             FROM data_subject_request d
            WHERE d.id = $1::uuid
              AND NOT EXISTS (SELECT 1 FROM ticket k WHERE k.id = d.ticket_id AND k.context ?| array['kind', 'privacyContactId', 'privacyRequestId'])`,
          [normalized],
        )
      ).rows[0]
      if (dsrRow) {
        return { kind: 'BUYER_SITE', id: dsrRow.id.toLowerCase(), tenantId: dsrRow.tenant_id.toLowerCase() }
      }
      throw new AppError('not_found', 'request not found')
    }

    const targetShortRef = trimmed.toUpperCase()
    const candidates = (
      await tx.query<{ kind: 'TICKET' | 'BUYER_SITE'; id: string; tenant_id: string }>(
        `SELECT 'TICKET'::text AS kind, k.id::text AS id, k.tenant_id::text AS tenant_id
           FROM ticket k
          WHERE k.category = 'DATA_SUBJECT_REQUEST' AND k.context ?| array['kind', 'privacyContactId', 'privacyRequestId']
         UNION ALL
         SELECT 'BUYER_SITE'::text AS kind, d.id::text AS id, d.tenant_id::text AS tenant_id
           FROM data_subject_request d
          WHERE NOT EXISTS (SELECT 1 FROM ticket k WHERE k.id = d.ticket_id AND k.context ?| array['kind', 'privacyContactId', 'privacyRequestId'])`,
      )
    ).rows.filter((row) => toDsarShortRef(row.id.toLowerCase(), 'CSR') === targetShortRef)

    if (candidates.length === 0) {
      throw new AppError('not_found', 'request not found')
    }
    if (candidates.length > 1) {
      throw new AppError('conflict', 'ambiguous request short reference')
    }
    const found = candidates[0] as { kind: 'TICKET' | 'BUYER_SITE'; id: string; tenant_id: string }
    return { kind: found.kind, id: found.id.toLowerCase(), tenantId: found.tenant_id.toLowerCase() }
  })
}

/** 在写事务里锁住工单或买家端请求行；办结过的请求不能再动 */
async function lockCase(tx: OpsTx, target: ResolvedTarget): Promise<OpenCase> {
  if (target.kind === 'BUYER_SITE') {
    const request = (await tx.query<Row>(`SELECT * FROM data_subject_request WHERE id = $1::uuid AND subject_kind = 'BUYER' FOR UPDATE`, [target.id])).rows[0]
    if (!request) throw new AppError('not_found', 'request not found')
    if (request.status === 'COMPLETED' || request.status === 'REJECTED') {
      throw new AppError('conflict', 'request already closed')
    }
    return {
      kind: 'BUYER_SITE',
      id: target.id,
      tenantId: String(request.tenant_id).toLowerCase(),
      request,
    }
  }

  const ticket = (
    await tx.query<Row>(
      `SELECT tenant_id, opened_by, status, context, created_at, resolution_due_at
         FROM ticket WHERE id = $1::uuid AND category = 'DATA_SUBJECT_REQUEST' AND context ?| array['kind', 'privacyContactId', 'privacyRequestId'] FOR UPDATE`,
      [target.id],
    )
  ).rows[0]
  if (!ticket?.opened_by) throw new AppError('not_found', 'request not found')
  const request = (await tx.query<Row>(`SELECT * FROM data_subject_request WHERE ticket_id = $1::uuid ORDER BY created_at LIMIT 1 FOR UPDATE`, [target.id]))
    .rows[0]
  if (request && (request.status === 'COMPLETED' || request.status === 'REJECTED')) throw new AppError('conflict', 'request already closed')
  return {
    kind: 'TICKET',
    id: target.id,
    tenantId: String(ticket.tenant_id).toLowerCase(),
    openedBy: String(ticket.opened_by).toLowerCase(),
    ticketStatus: String(ticket.status),
    context: ticket.context as OpenTicketCase['context'],
    createdAt: iso(ticket.created_at) as string,
    dueAt: iso(ticket.resolution_due_at),
    request: request ?? null,
  }
}

async function audit(
  tx: OpsTx,
  tenantId: string,
  staffId: string,
  action: string,
  targetType: 'ticket' | 'data_subject_request',
  targetId: string,
  reason: string,
  metadata: Row = {},
) {
  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
     VALUES ($1::uuid, 'STAFF', $2::uuid, $3, $4, $5::uuid, $6, $7::jsonb)`,
    [tenantId, staffId, `privacy.request.${action}`, targetType, targetId, reason, JSON.stringify(metadata)],
  )
}

/** 审计 metadata 限 8000 字符，对象键分成多条记。动作名不带 privacy.request. 前缀，不出现在工单步骤里。 */
async function recordObjectKeys(tx: OpsTx, tenantId: string, staffId: string, ticketId: string, reason: string, keys: readonly string[]) {
  const parts: string[][] = []
  let size = 0
  for (const key of keys) {
    const length = JSON.stringify(key).length + 2
    if (!parts.length || size + length > 7000) {
      parts.push([])
      size = 0
    }
    parts.at(-1)?.push(key)
    size += length
  }
  for (const [index, objectKeys] of parts.entries()) {
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
       VALUES ($1::uuid, 'STAFF', $2::uuid, 'privacy.erasure.files', 'ticket', $3::uuid, $4, $5::jsonb)`,
      [tenantId, staffId, ticketId, reason, JSON.stringify({ part: index + 1, parts: parts.length, objectKeys })],
    )
  }
}

function text(value: unknown, min: number, max: number): string {
  const out = typeof value === 'string' ? value.trim() : ''
  if (out.length < min || out.length > max) throw new AppError('invalid_input', 'text length out of range')
  return out
}

/** A staff answer on a data request ticket, announced to the member who filed it */
async function answer(tx: OpsTx, tenantId: string, ticketId: string, staffId: string, reply: string) {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1::uuid, $2::uuid, 'STAFF', $3::uuid, $4) RETURNING id`,
    [tenantId, ticketId, staffId, reply],
  )
  await notifyTicketAnswer(tx, { tenantId, ticketId, event: 'ticket.replied', key: String(rows[0]?.id) })
}

async function withCase<T>(
  db: OpsDb,
  staffId: string,
  email: string | null,
  rawRef: string,
  reason: string,
  fn: (tx: OpsTx, found: OpenCase, staff: string) => Promise<T>,
): Promise<T> {
  const trimmed: string = rawRef.trim()
  if (!isValidOpsUuid(trimmed as unknown) && !SHORT_CSR_RE.test(trimmed)) {
    throw new AppError('invalid_input', 'bad id')
  }
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId, email, reason: '运营台处理个人数据请求', allowedRoles: DSAR_WRITE_ROLES })
  const resolved = await resolveDsarTarget(db, staff.staffId, trimmed, reason)
  return db.asPlatform({ staffId: staff.staffId, reason, tenantId: resolved.tenantId }, async (tx) => fn(tx, await lockCase(tx, resolved), staff.staffId))
}

/** 删除请求结束时附在回复末尾：没有删任何数据，以及法定最低保留期 */
async function tooLargeNote(tx: OpsTx, readerId: string): Promise<string> {
  const reader = (await tx.query<{ preferred_locale: string }>(`SELECT preferred_locale FROM user_account WHERE id = $1::uuid`, [readerId])).rows[0]
  return reader?.preferred_locale.startsWith('zh')
    ? '\n\n本工作区的记录过大，放不进一个下载文件，因此没有生成文件。请回复本请求，另行安排交付方式。'
    : '\n\nThe records of this workspace are too large for one download file, so no file was made. Reply to this request to arrange another way.'
}

async function nothingDeletedNote(tx: OpsTx, readerId: string | null): Promise<string> {
  const locale = readerId
    ? (await tx.query<{ preferred_locale: string }>(`SELECT preferred_locale FROM user_account WHERE id = $1::uuid`, [readerId])).rows[0]
    : null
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

/** 买家在商户网站提交的请求（subject_kind='BUYER'，商户为控制者）：平台可转交商户跟进（FORWARDED）、记录步骤（note）或带说明按未执行结束（REJECTED） */
async function handleBuyerSite(tx: OpsTx, found: OpenBuyerSiteCase, staffId: string, reason: string, body: Readonly<Record<string, unknown>>) {
  const { id: requestId, tenantId, request } = found
  if (body.action === 'forward') {
    if (request.status === 'FORWARDED') throw new AppError('conflict', 'request already forwarded')
    await tx.query(
      `UPDATE data_subject_request
          SET status = 'FORWARDED',
              handled_by = $2::uuid,
              due_at = coalesce(due_at, received_at + interval '30 days')
        WHERE id = $1::uuid`,
      [requestId, staffId],
    )
    return audit(tx, tenantId, staffId, 'forward', 'data_subject_request', requestId, reason)
  }
  if (body.action === 'note') {
    return audit(tx, tenantId, staffId, 'note', 'data_subject_request', requestId, reason)
  }
  if (body.action !== 'close') throw new AppError('invalid_input', 'unknown action')
  if (body.outcome !== 'REJECTED') {
    throw new AppError('precondition_failed', 'buyer site request is controlled by the merchant and cannot be completed here')
  }
  if (request.status !== 'FORWARDED') {
    throw new AppError('precondition_failed', 'forward the buyer request to the merchant first')
  }
  let reply = text(body.reply, 8, 3000)
  if (request.request_type === 'ERASURE') {
    reply += await nothingDeletedNote(tx, null)
  }
  await tx.query(
    `UPDATE data_subject_request
        SET status = 'REJECTED',
            outcome_note = $2,
            handled_by = $3::uuid,
            due_at = coalesce(due_at, received_at + interval '30 days')
      WHERE id = $1::uuid`,
    [requestId, reply, staffId],
  )
  await notifyTicketAnswer(tx, { tenantId, ticketId: null, event: 'ticket.closed', key: requestId })
  return audit(tx, tenantId, staffId, 'close', 'data_subject_request', requestId, reason, { outcome: 'REJECTED' })
}

/**
 * 商户替买家提交的请求：接手、核实身份、记录步骤。删除类由 erase 真正删除并出回执；导出类办结“已完成”时生成文件，
 * 提交请求的成员凭动态码限时下载。两者都要先记下身份已核实。也可以带说明按未执行结束。
 */
async function handleBuyerFiled(tx: OpsTx, found: OpenTicketCase, staffId: string, ticketId: string, reason: string, body: Readonly<Record<string, unknown>>) {
  const { tenantId, openedBy } = found
  const { action: wanted, privacyContactId: contactId = '' } = found.context
  // without a contact the buyer is the address of the linked public request (only i5_link_buyer_request links one)
  const buyer = async (): Promise<BuyerRef> => {
    if (contactId) return { contactId }
    const email = found.request?.requester_email
    if (!email) throw new AppError('precondition_failed', 'the buyer request is not linked to this ticket')
    return buyerRefForAddress(tx, tenantId, String(email))
  }
  if (found.ticketStatus === 'RESOLVED' || found.ticketStatus === 'CLOSED') throw new AppError('conflict', 'request already closed')
  // 商户重新打开办结过的工单，也不能再导出或删除一次
  const completed = await tx.query(
    `SELECT 1 FROM audit_log WHERE target_id = $1::uuid AND action = 'privacy.request.close' AND metadata->>'outcome' = 'COMPLETED' LIMIT 1`,
    [ticketId],
  )
  if (completed.rows[0]) throw new AppError('conflict', 'request already completed; the buyer request has to be filed again')
  if (body.action === 'take') {
    await tx.query(`UPDATE ticket SET assignee_id = $2::uuid WHERE id = $1::uuid`, [ticketId, staffId])
    return audit(tx, tenantId, staffId, 'take', 'ticket', ticketId, reason)
  }
  if (body.action === 'note') return audit(tx, tenantId, staffId, 'note', 'ticket', ticketId, reason)
  const verified = (await tx.query(`SELECT 1 FROM audit_log WHERE target_id = $1::uuid AND action = 'privacy.request.verify' LIMIT 1`, [ticketId])).rows[0]
  const requireVerified = async () => {
    const taken = (await tx.query(`SELECT 1 FROM ticket WHERE id = $1::uuid AND assignee_id IS NOT NULL`, [ticketId])).rows[0]
    if (!taken || !verified) throw new AppError('precondition_failed', 'take the request and verify identity first')
  }
  if (body.action === 'verify') {
    if (verified) throw new AppError('conflict', 'identity already verified')
    // the buyer's own request, when this ticket answers one
    await tx.query(`UPDATE data_subject_request SET identity_verified_at = now() WHERE ticket_id = $1::uuid AND identity_verified_at IS NULL`, [ticketId])
    return audit(tx, tenantId, staffId, 'verify', 'ticket', ticketId, reason)
  }
  const finish = async (reply: string, outcome: 'COMPLETED' | 'REJECTED') => {
    await answer(tx, tenantId, ticketId, staffId, reply)
    await tx.query(
      `UPDATE data_subject_request SET status = $2, outcome_note = left($3, 4000), handled_by = $4::uuid
        WHERE ticket_id = $1::uuid AND status NOT IN ('COMPLETED', 'REJECTED')`,
      [ticketId, outcome, reply, staffId],
    )
    await tx.query(`UPDATE ticket SET status = 'RESOLVED', assignee_id = $2::uuid WHERE id = $1::uuid`, [ticketId, staffId])
    return audit(tx, tenantId, staffId, 'close', 'ticket', ticketId, reason, { outcome })
  }

  if (body.action === 'erase') {
    if (wanted !== 'erase') throw new AppError('precondition_failed', 'this is not an erasure request')
    await requireVerified()
    const reply = text(body.reply, 8, 1000)
    const hold = (await loadLegalHoldsByTenant(tx, [tenantId])).get(tenantId)
    if (hold?.active) throw new AppError('conflict', `erasure is blocked by a legal hold: ${hold.caseRef}`)
    const result = await eraseBuyer(tx, tenantId, await buyer())
    const locale = (await tx.query<{ preferred_locale: string }>(`SELECT preferred_locale FROM user_account WHERE id = $1::uuid`, [openedBy])).rows[0]
    const en = !locale?.preferred_locale.startsWith('zh')
    const retention = (await statutoryRetention(tx)).map((r) => {
      const label = RETENTION_LABEL[r.category]?.[en ? 0 : 1] ?? r.category
      return en ? `${label} at least ${r.years} years` : `${label}至少 ${r.years} 年`
    })
    const partial = result.filesLeft > 0
    await tx.query(
      `INSERT INTO deletion_record (run_key, basis, data_category, tenant_id, rows_deleted, outcome, error, started_at, finished_at)
       VALUES ($1, 'MERCHANT_REQUEST', 'INQUIRY_AND_CONTACT', $2::uuid, $3, $4, $5, now(), now())`,
      [
        `dsar:${ticketId}`,
        tenantId,
        result.rowsAffected,
        partial ? 'PARTIAL' : 'SUCCEEDED',
        partial ? `${result.filesLeft} attachment files are still in file storage` : null,
      ],
    )
    const { objectKeys, ...summary } = result
    await audit(tx, tenantId, staffId, 'erase', 'ticket', ticketId, reason, { ...summary })
    await recordObjectKeys(tx, tenantId, staffId, ticketId, reason, objectKeys)
    return finish(`${reply}\n\n${erasureReceipt(result, retention, en)}`, 'COMPLETED')
  }

  if (body.action !== 'close') throw new AppError('invalid_input', 'unknown action')
  let reply = text(body.reply, 8, 3000)
  if (body.outcome === 'COMPLETED' && wanted === 'export') {
    await requireVerified()
    const { file, records } = await buildBuyerExport(tx, { tenantId, buyer: await buyer(), requestRef: toDsarShortRef(ticketId, 'CSR') })
    await storeExportFile(tx, tenantId, ticketId, openedBy, file)
    await audit(tx, tenantId, staffId, 'export', 'ticket', ticketId, reason, { sha256: createHash('sha256').update(file).digest('hex'), records })
    return finish(reply, 'COMPLETED')
  }
  if (body.outcome !== 'REJECTED') throw new AppError('precondition_failed', 'this request can only be answered and closed')
  if (wanted === 'erase') reply += await nothingDeletedNote(tx, openedBy)
  return finish(reply, 'REJECTED')
}

async function storeExportFile(tx: OpsTx, tenantId: string, ticketId: string, userId: string, file: string, holdsWorkspace = false) {
  await tx.query(
    `INSERT INTO dsar_export_file (tenant_id, ticket_id, user_id, content, expires_at, holds_workspace)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, now() + make_interval(days => $5::int), $6)`,
    [tenantId, ticketId, userId, file, DSAR_FILE_DAYS, holdsWorkspace],
  )
}

export async function mutateOpsDsarInDb(
  db: OpsDb,
  input: { readonly staffId: string; readonly email: string | null; readonly ticketId: string; readonly body: Readonly<Record<string, unknown>> },
): Promise<void> {
  const { body } = input
  const reason = text(body.reason, 8, 500)
  await withCase(db, input.staffId, input.email, input.ticketId, reason, async (tx, found, staffId) => {
    if (found.kind === 'BUYER_SITE') {
      return handleBuyerSite(tx, found, staffId, reason, body)
    }

    const ticketId = found.id
    const { request, tenantId } = found
    if (forBuyer(found.context)) return handleBuyerFiled(tx, found, staffId, ticketId, reason, body)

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
      await audit(tx, tenantId, staffId, 'take', 'ticket', ticketId, reason)
      return
    }

    // 以下各步都要求已经接手
    if (!request) throw new AppError('precondition_failed', 'take the request first')

    if (body.action === 'verify') {
      if (request.identity_verified_at) throw new AppError('conflict', 'identity already verified')
      await tx.query(`UPDATE data_subject_request SET identity_verified_at = now() WHERE id = $1::uuid`, [request.id])
      await audit(tx, tenantId, staffId, 'verify', 'ticket', ticketId, reason)
      return
    }

    if (body.action === 'note') {
      await audit(tx, tenantId, staffId, 'note', 'ticket', ticketId, reason)
      return
    }

    if (body.action !== 'close') throw new AppError('invalid_input', 'unknown action')
    const outcome = body.outcome
    if (outcome !== 'COMPLETED' && outcome !== 'REJECTED') throw new AppError('invalid_input', 'bad outcome')
    let reply = text(body.reply, 8, 3000)

    if (outcome === 'COMPLETED') {
      if (!request.identity_verified_at) throw new AppError('precondition_failed', 'identity not verified')
      if (request.request_type === 'ERASURE') throw new AppError('precondition_failed', 'erasure is not performed here')
      if (request.request_type === 'ACCESS' || request.request_type === 'PORTABILITY') {
        const exported = await tx.query(`SELECT 1 FROM audit_log WHERE target_id = $1::uuid AND action = 'privacy.request.export' LIMIT 1`, [ticketId])
        if (!exported.rows[0]) throw new AppError('precondition_failed', 'generate the data file first')
      }
    }

    if (request.request_type === 'ERASURE') reply += await nothingDeletedNote(tx, found.openedBy)
    // the member is told why there is no file
    if (outcome === 'REJECTED' && (await ownsRequestedWorkspace(tx, tenantId, found.openedBy, request.request_type)) && (await workspaceTooLarge(tx, tenantId)))
      reply += await tooLargeNote(tx, found.openedBy)

    await answer(tx, tenantId, ticketId, staffId, reply)
    await tx.query(`UPDATE data_subject_request SET status = $2, outcome_note = $3, handled_by = $4::uuid WHERE id = $1::uuid`, [
      request.id,
      outcome,
      reply,
      staffId,
    ])
    let stored: { holdsWorkspace: boolean; records: Record<string, number> } | undefined
    if (outcome === 'COMPLETED' && (request.request_type === 'ACCESS' || request.request_type === 'PORTABILITY')) {
      const format = found.context.exportFormat
      const built = await buildMemberExport(tx, { tenantId, userId: found.openedBy, ticketId, requestType: request.request_type, format })
      await storeExportFile(tx, tenantId, ticketId, found.openedBy, built.file, built.holdsWorkspace)
      stored = { holdsWorkspace: built.holdsWorkspace, records: built.records }
    }
    if (found.ticketStatus === 'OPEN' || found.ticketStatus === 'WAITING_CUSTOMER') {
      await tx.query(`UPDATE ticket SET status = 'RESOLVED', assignee_id = $2::uuid WHERE id = $1::uuid`, [ticketId, staffId])
    }
    await audit(tx, tenantId, staffId, 'close', 'ticket', ticketId, reason, { outcome, ...stored })
  })
}

/** 成员数据文件保留天数：办结后本人可以在后台下载这么久，之后删除 */
export const DSAR_FILE_DAYS = 7

async function buildMemberExport(
  tx: OpsTx,
  input: { tenantId: string; userId: string; ticketId: string; requestType: unknown; format?: unknown; staffCopy?: boolean },
) {
  const { tenantId, userId: openedBy, ticketId } = input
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
  // The workspace's own records are its owner's to take; anyone else gets what is about themselves. Staff handling the
  // request do not need them: their copy is built without, after the size was checked for the member's file
  const owner = await ownsRequestedWorkspace(tx, tenantId, openedBy, input.requestType)
  if (owner && (await workspaceTooLarge(tx, tenantId))) throw new AppError('precondition_failed', EXPORT_TOO_LARGE)
  const holdsWorkspace = owner && !input.staffCopy
  const all: Record<string, Row[]> = holdsWorkspace ? { ...data, ...(await readWorkspaceData(tx, tenantId)) } : data
  const about = {
    requestId: toDsarShortRef(ticketId, 'CSR'),
    requestType: input.requestType,
    generatedAt: new Date().toISOString(),
    scope: `Personal account, sessions and sign-in events of this member, plus the records tied to this member in the workspace the request was filed from.${
      holdsWorkspace
        ? ' Requested by the owner: also the company, product, fact, site, customer, inquiry, mail, quote and payment records of that workspace. Uploaded files are listed, not included.'
        : ''
    }${
      owner && input.staffCopy ? ' The workspace records the owner asked for are not in this copy; they go only into the file the owner downloads.' : ''
    } Credentials and session tokens are never included.`,
  }
  const file = input.format === 'csv' ? toCsvBundle(about, all) : JSON.stringify({ ...about, data: all }, null, 2)
  if (file.length > EXPORT_MAX_CHARS) throw new AppError('precondition_failed', EXPORT_TOO_LARGE)
  return { file, holdsWorkspace, records: Object.fromEntries(Object.entries(all).map(([key, value]) => [key, value.length])) }
}

async function ownsRequestedWorkspace(tx: OpsTx, tenantId: string, userId: string, requestType: unknown): Promise<boolean> {
  if (requestType !== 'PORTABILITY') return false
  const found = await tx.query(`SELECT 1 FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND role = 'OWNER' AND status = 'ACTIVE'`, [
    tenantId,
    userId,
  ])
  return found.rows.length > 0
}

/**
 * 成员本人数据的 JSON 文件。账号、会话与登录记录跟着人走；工单、通知、协议确认与操作记录只取提出请求的这个工作区，
 * 不带出其他工作区的内容。密钥类字段（会话令牌、登录因子）从不导出。支持 UUID 与 CSR 短码。
 */
export async function exportOpsDsarDataFromDb(
  db: OpsDb,
  input: { readonly staffId: string; readonly email: string | null; readonly ticketId: string; readonly reason: unknown },
): Promise<string> {
  const reason = text(input.reason, 8, 500)
  return withCase(db, input.staffId, input.email, input.ticketId, reason, async (tx, found, staffId) => {
    if (found.kind !== 'TICKET' || forBuyer(found.context)) {
      throw new AppError('precondition_failed', 'no data file for this request type')
    }
    const { id: ticketId, request, tenantId, openedBy } = found
    if (!request?.identity_verified_at) throw new AppError('precondition_failed', 'identity not verified')
    if (request.request_type !== 'ACCESS' && request.request_type !== 'PORTABILITY') {
      throw new AppError('precondition_failed', 'no data file for this request type')
    }

    const format = found.context.exportFormat
    const { file, records } = await buildMemberExport(tx, { staffCopy: true, tenantId, userId: openedBy, ticketId, requestType: request.request_type, format })
    await audit(tx, tenantId, staffId, 'export', 'ticket', ticketId, reason, {
      sha256: createHash('sha256').update(file).digest('hex'),
      records,
    })
    return file
  })
}
