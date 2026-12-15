// A7-02：普通商户工单（GENERAL / SITE）与本人首条消息同事务原子创建，支持跨会话幂等键重试、冲突拒绝与脱敏审计。

import { createHash, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog, toJsonbParam } from './helpers.ts'

export const STANDARD_MERCHANT_TICKET_CATEGORIES = ['GENERAL', 'SITE'] as const
export type StandardMerchantTicketCategory = (typeof STANDARD_MERCHANT_TICKET_CATEGORIES)[number]

export const MERCHANT_TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const
export type MerchantTicketPriority = (typeof MERCHANT_TICKET_PRIORITIES)[number]

export type MerchantTicketStatus = 'OPEN' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED'

export interface CreateMerchantTicketInput {
  readonly category: StandardMerchantTicketCategory
  readonly priority?: MerchantTicketPriority
  readonly subject: string
  readonly body: string
  readonly idempotencyKey: string
}

export interface CreateMerchantTicketResult {
  readonly ticketId: string
  readonly messageId: string
  readonly status: MerchantTicketStatus
  readonly created: boolean
}

interface ExistingTicketRow {
  readonly id: string
  readonly status: MerchantTicketStatus
  readonly context: Record<string, unknown> | null
}

const VALID_CATEGORIES = new Set<string>(STANDARD_MERCHANT_TICKET_CATEGORIES)
const VALID_PRIORITIES = new Set<string>(MERCHANT_TICKET_PRIORITIES)

function assertMemberTx(tx: Tx): { tenantId: string; userId: string } {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) {
    throw new AppError('forbidden', 'Creating a merchant support ticket requires an authenticated member transaction')
  }
  return {
    tenantId: assertUuidInput(tx.tenantId, 'tx.tenantId'),
    userId: assertUuidInput(tx.userId, 'tx.userId'),
  }
}

function normalizeCategory(value: unknown): StandardMerchantTicketCategory {
  if (typeof value !== 'string' || !VALID_CATEGORIES.has(value)) {
    throw new AppError('invalid_input', 'Only GENERAL and SITE ticket categories are supported by standard merchant ticket creation')
  }
  return value as StandardMerchantTicketCategory
}

function normalizePriority(value: unknown): MerchantTicketPriority {
  if (value === undefined) return 'NORMAL'
  if (typeof value !== 'string' || !VALID_PRIORITIES.has(value)) {
    throw new AppError('invalid_input', 'priority must be one of LOW, NORMAL, HIGH, URGENT')
  }
  return value as MerchantTicketPriority
}

function normalizeBoundedText(value: unknown, fieldName: string, maxLen: number): string {
  const trimmed = assertNonEmptyText(value, fieldName).trim()
  if (trimmed.length > maxLen) {
    throw new AppError('invalid_input', `${fieldName} exceeds maximum length of ${maxLen}`)
  }
  return trimmed
}

function computeRequestHash(category: StandardMerchantTicketCategory, priority: MerchantTicketPriority, subject: string, body: string): string {
  return createHash('sha256').update(JSON.stringify({ category, priority, subject, body })).digest('hex')
}

export async function createMerchantTicketInTx(tx: Tx, input: CreateMerchantTicketInput): Promise<CreateMerchantTicketResult> {
  const { tenantId, userId } = assertMemberTx(tx)

  const memberCheck = await tx.query<{ role: string | null }>('SELECT app_member_role($1::uuid, $2::uuid) AS role', [tenantId, userId])
  if (!memberCheck.rows[0]?.role) {
    throw new AppError('forbidden', 'Active tenant membership is required to create a merchant support ticket')
  }

  const category = normalizeCategory(input.category)
  const priority = normalizePriority(input.priority)
  const subject = normalizeBoundedText(input.subject, 'subject', 200)
  const body = normalizeBoundedText(input.body, 'body', 10_000)
  const idempotencyKey = normalizeBoundedText(input.idempotencyKey, 'idempotencyKey', 128)
  const requestHash = computeRequestHash(category, priority, subject, body)

  // 同租户 + 幂等键事务级互斥，防止并发重复建单
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [tenantId, `a7_ticket:${idempotencyKey}`])

  const existingRes = await tx.query<ExistingTicketRow>(
    `SELECT t.id, t.status, t.context
     FROM ticket t
     WHERE t.tenant_id = $1::uuid
       AND t.opened_by = $2::uuid
       AND t.source = 'ADMIN'
       AND t.context ->> 'idempotencyKey' = $3
     LIMIT 1`,
    [tenantId, userId, idempotencyKey],
  )
  const existing = existingRes.rows[0]
  if (existing) {
    const storedHash = typeof existing.context?.requestHash === 'string' ? existing.context.requestHash : null
    if (storedHash !== requestHash) {
      throw new AppError('conflict', 'Idempotency key already used for a different merchant ticket payload')
    }
    const msgRes = await tx.query<{ id: string }>(
      `SELECT m.id
       FROM ticket_message m
       WHERE m.tenant_id = $1::uuid AND m.ticket_id = $2::uuid
       ORDER BY m.created_at ASC, m.id ASC
       LIMIT 1`,
      [tenantId, existing.id],
    )
    const messageId = msgRes.rows[0]?.id
    if (!messageId) {
      throw new AppError('internal', 'Existing idempotent ticket is missing its initial message')
    }
    return Object.freeze({
      ticketId: existing.id,
      messageId,
      status: existing.status,
      created: false,
    })
  }

  const ticketId = randomUUID()
  const messageId = randomUUID()
  const contextPayload = toJsonbParam({
    idempotencyKey,
    requestHash,
  })

  const ticketRes = await tx.query<{ id: string; status: MerchantTicketStatus }>(
    `INSERT INTO ticket (id, tenant_id, category, priority, subject, source, opened_by, context)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'ADMIN', $6::uuid, $7::jsonb)
     RETURNING id, status`,
    [ticketId, tenantId, category, priority, subject, userId, contextPayload],
  )
  const createdTicket = ticketRes.rows[0]
  if (!createdTicket) {
    throw new AppError('internal', 'Failed to persist merchant support ticket')
  }

  const msgRes = await tx.query<{ id: string }>(
    `INSERT INTO ticket_message (id, tenant_id, ticket_id, author_type, author_id, body)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', $4::uuid, $5)
     RETURNING id`,
    [messageId, tenantId, createdTicket.id, userId, body],
  )
  const createdMessage = msgRes.rows[0]
  if (!createdMessage) {
    throw new AppError('internal', 'Failed to persist initial merchant ticket message')
  }

  // 审计元数据严格不记录工单标题与正文
  await insertAuditLog(tx, {
    tenantId,
    actor: { type: 'USER', id: userId },
    action: 'ticket.create',
    targetType: 'TICKET',
    targetId: createdTicket.id,
    metadata: {
      category,
      priority,
      source: 'ADMIN',
      messageId: createdMessage.id,
    },
  })

  return Object.freeze({
    ticketId: createdTicket.id,
    messageId: createdMessage.id,
    status: createdTicket.status,
    created: true,
  })
}
