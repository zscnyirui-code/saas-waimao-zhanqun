// A7-02：普通商户工单（GENERAL / SITE）与本人首条消息（含可选已验证私有暂存截图）同事务原子创建，支持跨会话幂等键重试、冲突拒绝与脱敏审计。

import { createHash, randomUUID } from 'node:crypto'
import { AppError, inspectUploadContent, normalizeMime } from '@platform/core'
import type { Tx } from '@platform/db'
import { assertNonEmptyText, assertUuidInput, insertAuditLog, toJsonbParam } from './helpers.ts'

export const STANDARD_MERCHANT_TICKET_CATEGORIES = ['GENERAL', 'SITE'] as const
export type StandardMerchantTicketCategory = (typeof STANDARD_MERCHANT_TICKET_CATEGORIES)[number]

export const MERCHANT_TICKET_PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const
export type MerchantTicketPriority = (typeof MERCHANT_TICKET_PRIORITIES)[number]

export type MerchantTicketStatus = 'OPEN' | 'WAITING_CUSTOMER' | 'RESOLVED' | 'CLOSED'

export const VERIFIED_TICKET_SCREENSHOT_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export type VerifiedTicketScreenshotMime = (typeof VERIFIED_TICKET_SCREENSHOT_MIMES)[number]

export const MAX_TICKET_SCREENSHOT_BYTES = 5 * 1024 * 1024
export const MAX_TICKET_SCREENSHOTS_PER_MESSAGE = 5

export interface StageVerifiedTicketScreenshotInput {
  readonly tenantId: string
  readonly uploadedBy: string
  readonly fileName: string
  readonly declaredMime: string
  readonly bytes: Uint8Array
  readonly ttlSec?: number
}

export interface StagedVerifiedTicketScreenshot {
  readonly stagingId: string
  readonly tenantId: string
  readonly uploadedBy: string
  readonly storageKey: string
  readonly mimeType: VerifiedTicketScreenshotMime
  readonly sizeBytes: number
  readonly sha256: string
  readonly expiresAt: string
}

export interface TicketMessageScreenshotAttachment {
  readonly stagingId: string
  readonly storageKey: string
  readonly mimeType: VerifiedTicketScreenshotMime
  readonly sizeBytes: number
  readonly sha256: string
}

export interface CreateMerchantTicketInput {
  readonly category: StandardMerchantTicketCategory
  readonly priority?: MerchantTicketPriority
  readonly subject: string
  readonly body: string
  readonly idempotencyKey: string
  readonly screenshotIds?: readonly string[]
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

interface StagedScreenshotRow {
  readonly id: string
  readonly uploaded_by: string
  readonly storage_key: string
  readonly mime_type: string
  readonly size_bytes: string | number
  readonly sha256: string
  readonly verification_status: string
  readonly is_expired: boolean
  readonly consumed_ticket_id: string | null
}

const VALID_CATEGORIES = new Set<string>(STANDARD_MERCHANT_TICKET_CATEGORIES)
const VALID_PRIORITIES = new Set<string>(MERCHANT_TICKET_PRIORITIES)
const VALID_SCREENSHOT_MIMES = new Set<string>(VERIFIED_TICKET_SCREENSHOT_MIMES)
const ALLOWED_CREATE_INPUT_KEYS = new Set(['category', 'priority', 'subject', 'body', 'idempotencyKey', 'screenshotIds'])

const EXT_BY_MIME: Readonly<Record<VerifiedTicketScreenshotMime, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

function assertMemberTx(tx: Tx): { tenantId: string; userId: string } {
  if (tx.role !== 'app_user' || !tx.tenantId || !tx.userId) {
    throw new AppError('forbidden', 'Creating a merchant support ticket requires an authenticated member transaction')
  }
  return {
    tenantId: assertUuidInput(tx.tenantId, 'tx.tenantId'),
    userId: assertUuidInput(tx.userId, 'tx.userId'),
  }
}

function assertAllowedInputKeys(input: unknown): void {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('invalid_input', 'Ticket payload must be a plain object')
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_CREATE_INPUT_KEYS.has(key)) {
      throw new AppError('invalid_input', `Unsupported field in standard merchant ticket payload: ${key}`)
    }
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

function normalizeScreenshotIds(value: unknown): readonly string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new AppError('invalid_input', 'screenshotIds must be an array of verified staging UUIDs')
  }
  if (value.length > MAX_TICKET_SCREENSHOTS_PER_MESSAGE) {
    throw new AppError('invalid_input', `screenshotIds cannot exceed ${MAX_TICKET_SCREENSHOTS_PER_MESSAGE} items`)
  }
  const normalized: string[] = []
  const seen = new Set<string>()
  for (const [idx, item] of value.entries()) {
    const id = assertUuidInput(item, `screenshotIds[${idx}]`).toLowerCase()
    if (seen.has(id)) {
      throw new AppError('invalid_input', 'Duplicate screenshot staging ID in screenshotIds is not allowed')
    }
    seen.add(id)
    normalized.push(id)
  }
  return normalized
}

function computeRequestHash(
  category: StandardMerchantTicketCategory,
  priority: MerchantTicketPriority,
  subject: string,
  body: string,
  screenshotIds: readonly string[],
): string {
  const payload = screenshotIds.length > 0 ? { category, priority, subject, body, screenshotIds } : { category, priority, subject, body }
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export async function stageVerifiedTicketScreenshotInTx(tx: Tx, input: StageVerifiedTicketScreenshotInput): Promise<StagedVerifiedTicketScreenshot> {
  if (tx.role !== 'app_platform') {
    throw new AppError('forbidden', 'Staging verified ticket screenshots requires platform verification context')
  }
  const tenantId = assertUuidInput(input.tenantId, 'tenantId')
  const uploadedBy = assertUuidInput(input.uploadedBy, 'uploadedBy')
  const fileName = normalizeBoundedText(input.fileName, 'fileName', 180)
  const rawMime = normalizeMime(input.declaredMime)
  const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime
  if (!VALID_SCREENSHOT_MIMES.has(normalizedMime)) {
    throw new AppError('invalid_input', `Unsupported ticket screenshot MIME type: ${rawMime || '(empty)'}`)
  }
  if (!(input.bytes instanceof Uint8Array) || input.bytes.byteLength < 1 || input.bytes.byteLength > MAX_TICKET_SCREENSHOT_BYTES) {
    throw new AppError('invalid_input', `Ticket screenshot size must be between 1 and ${MAX_TICKET_SCREENSHOT_BYTES} bytes`)
  }
  const ttlSec = input.ttlSec ?? 24 * 3600
  if (!Number.isSafeInteger(ttlSec) || ttlSec <= 0 || ttlSec > 7 * 24 * 3600) {
    throw new AppError('invalid_input', 'ttlSec must be a positive integer up to 7 days')
  }

  const verdict = inspectUploadContent({
    fileName,
    declaredMime: normalizedMime,
    bytes: input.bytes,
  })
  if (!verdict.safe) {
    throw new AppError('invalid_input', `Ticket screenshot failed server content verification: ${verdict.reason ?? 'invalid image'}`)
  }

  const memberRes = await tx.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = $1::uuid
          AND m.user_id = $2::uuid
          AND m.status = 'ACTIVE'
          AND t.status IN ('ONBOARDING', 'ACTIVE')
     ) AS ok`,
    [tenantId, uploadedBy],
  )
  if (!memberRes.rows[0]?.ok) {
    throw new AppError('forbidden', 'Screenshot uploader must be an active member of the target tenant')
  }

  const stagingId = randomUUID()
  const mimeType = normalizedMime as VerifiedTicketScreenshotMime
  const ext = EXT_BY_MIME[mimeType]
  const storageKey = `tenants/${tenantId}/intake/ticket-shot-${stagingId}.${ext}`
  const sha256 = createHash('sha256').update(input.bytes).digest('hex')

  const inserted = await tx.query<{ id: string; expires_at: Date | string }>(
    `INSERT INTO ticket_screenshot_staging (
       id, tenant_id, uploaded_by, storage_key, mime_type, size_bytes, sha256, verification_status, expires_at
     )
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, 'VERIFIED', now() + make_interval(secs => $8))
     RETURNING id, expires_at`,
    [stagingId, tenantId, uploadedBy, storageKey, mimeType, input.bytes.byteLength, sha256, ttlSec],
  )
  const row = inserted.rows[0]
  if (!row) {
    throw new AppError('internal', 'Failed to persist verified ticket screenshot staging record')
  }
  const expiresAt = row.expires_at instanceof Date ? row.expires_at.toISOString() : new Date(row.expires_at).toISOString()

  return Object.freeze({
    stagingId: row.id,
    tenantId,
    uploadedBy,
    storageKey,
    mimeType,
    sizeBytes: input.bytes.byteLength,
    sha256,
    expiresAt,
  })
}

export async function validateAndResolveStagedTicketScreenshotsInTx(
  tx: Tx,
  tenantId: string,
  userId: string,
  screenshotIds: readonly string[],
): Promise<readonly TicketMessageScreenshotAttachment[]> {
  if (screenshotIds.length === 0) return []

  const stagedRes = await tx.query<StagedScreenshotRow>(
    `SELECT
       s.id,
       s.uploaded_by,
       s.storage_key,
       s.mime_type,
       s.size_bytes,
       s.sha256,
       s.verification_status,
       (s.expires_at <= now()) AS is_expired,
       s.consumed_ticket_id
     FROM ticket_screenshot_staging s
     WHERE s.tenant_id = $1::uuid
       AND s.id = ANY($2::uuid[])`,
    [tenantId, screenshotIds],
  )

  const byId = new Map<string, StagedScreenshotRow>()
  for (const row of stagedRes.rows) {
    byId.set(row.id.toLowerCase(), row)
  }

  const attachments: TicketMessageScreenshotAttachment[] = []
  for (const reqId of screenshotIds) {
    const row = byId.get(reqId.toLowerCase())
    if (!row) {
      throw new AppError('invalid_input', 'Referenced staged screenshot does not exist in current tenant')
    }
    if (row.uploaded_by.toLowerCase() !== userId.toLowerCase()) {
      throw new AppError('forbidden', 'Referenced staged screenshot does not belong to the submitting member')
    }
    if (row.consumed_ticket_id !== null) {
      throw new AppError('conflict', 'Referenced staged screenshot has already been consumed by another ticket')
    }
    if (row.verification_status !== 'VERIFIED' || row.is_expired) {
      throw new AppError('invalid_input', 'Referenced staged screenshot is unverified or expired')
    }
    if (!VALID_SCREENSHOT_MIMES.has(row.mime_type)) {
      throw new AppError('invalid_input', 'Referenced staged screenshot has unsupported MIME type')
    }
    const sizeBytes = Number(row.size_bytes)
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_TICKET_SCREENSHOT_BYTES) {
      throw new AppError('invalid_input', 'Referenced staged screenshot size is out of bounds')
    }
    if (!row.storage_key.startsWith(`tenants/${tenantId}/`) || row.storage_key.includes('..') || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(row.storage_key)) {
      throw new AppError('invalid_input', 'Referenced staged screenshot storage key is invalid')
    }
    attachments.push({
      stagingId: row.id,
      storageKey: row.storage_key,
      mimeType: row.mime_type as VerifiedTicketScreenshotMime,
      sizeBytes,
      sha256: row.sha256,
    })
  }

  return attachments
}

export async function consumeStagedTicketScreenshotsInTx(
  tx: Tx,
  tenantId: string,
  userId: string,
  ticketId: string,
  messageId: string,
  screenshotIds: readonly string[],
): Promise<void> {
  if (screenshotIds.length === 0) return
  const updated = await tx.query<{ id: string }>(
    `UPDATE ticket_screenshot_staging
        SET consumed_ticket_id = $3::uuid,
            consumed_message_id = $4::uuid,
            consumed_at = now()
      WHERE tenant_id = $1::uuid
        AND uploaded_by = $2::uuid
        AND id = ANY($5::uuid[])
        AND verification_status = 'VERIFIED'
        AND consumed_ticket_id IS NULL
        AND expires_at > now()
      RETURNING id`,
    [tenantId, userId, ticketId, messageId, screenshotIds],
  )
  if (updated.rows.length !== screenshotIds.length) {
    throw new AppError('conflict', 'Staged screenshot could not be atomically claimed')
  }
}

export async function createMerchantTicketInTx(tx: Tx, input: CreateMerchantTicketInput): Promise<CreateMerchantTicketResult> {
  const { tenantId, userId } = assertMemberTx(tx)
  assertAllowedInputKeys(input)

  const memberCheck = await tx.query<{ role: string | null }>('SELECT app_member_role($1::uuid, $2::uuid) AS role', [tenantId, userId])
  const memberRole = memberCheck.rows[0]?.role
  if (!memberRole || memberRole === 'VIEWER') {
    throw new AppError('forbidden', 'Active writable tenant membership is required to create a merchant support ticket')
  }

  const category = normalizeCategory(input.category)
  const priority = normalizePriority(input.priority)
  const subject = normalizeBoundedText(input.subject, 'subject', 200)
  const body = normalizeBoundedText(input.body, 'body', 10_000)
  const idempotencyKey = normalizeBoundedText(input.idempotencyKey, 'idempotencyKey', 128)
  const screenshotIds = normalizeScreenshotIds(input.screenshotIds)
  const requestHash = computeRequestHash(category, priority, subject, body, screenshotIds)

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

  const attachments = await validateAndResolveStagedTicketScreenshotsInTx(tx, tenantId, userId, screenshotIds)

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
    `INSERT INTO ticket_message (id, tenant_id, ticket_id, author_type, author_id, body, attachments)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'USER', $4::uuid, $5, $6::jsonb)
     RETURNING id`,
    [messageId, tenantId, createdTicket.id, userId, body, toJsonbParam(attachments)],
  )
  const createdMessage = msgRes.rows[0]
  if (!createdMessage) {
    throw new AppError('internal', 'Failed to persist initial merchant ticket message')
  }

  await consumeStagedTicketScreenshotsInTx(tx, tenantId, userId, createdTicket.id, createdMessage.id, screenshotIds)

  // 审计元数据严格保持最小化：不含标题、正文或截图对象信息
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
