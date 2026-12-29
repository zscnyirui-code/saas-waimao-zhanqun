// A7-02: persist a merchant's general or site support ticket with its opening message (and optional verified staged screenshots) in one transaction.

import { createHash, randomUUID } from 'node:crypto'
import { publicUrl } from '@platform/access-gate'
import { AppError, ERROR_CODES } from '@platform/core'
import {
  consumeStagedTicketScreenshotsInTx,
  MAX_TICKET_SCREENSHOTS_PER_MESSAGE,
  validateAndResolveStagedTicketScreenshotsInTx,
} from '@platform/db-repositories'
import { z } from 'zod'
import { getDb } from '@/server/db'
import { currentSession } from '@/server/session'

export const dynamic = 'force-dynamic'

const headers = { 'Cache-Control': 'private, no-store' }
// 8000 characters of body and 200 of subject, up to three bytes each
const maxBytes = 65_536
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const schema = z.strictObject({
  category: z.enum(['GENERAL', 'SITE']),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).default('NORMAL'),
  subject: z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length > 0 && value.length <= 200),
  body: z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length > 0 && value.length <= 8000),
  idempotencyKey: z
    .string()
    .transform((value) => value.trim())
    .refine((value) => value.length > 0 && value.length <= 128),
  screenshotIds: z
    .array(
      z
        .string()
        .transform((value) => value.trim().toLowerCase())
        .refine((value) => UUID_RE.test(value)),
    )
    .max(MAX_TICKET_SCREENSHOTS_PER_MESSAGE)
    .refine((items) => new Set(items).size === items.length)
    .optional(),
})

function failure(
  code: 'unauthenticated' | 'forbidden' | 'invalid_input' | 'idempotency_conflict' | 'external_unavailable',
  status: number = ERROR_CODES[code],
) {
  return Response.json({ code }, { status, headers })
}

function deriveTicketId(tenantId: string, userId: string, idempotencyKey: string): string {
  const digest = createHash('sha256').update(`a7-ticket-create-v1:${tenantId}:${userId}:${idempotencyKey}`).digest()
  const bytes = Uint8Array.from(digest.subarray(0, 16))
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = Buffer.from(bytes).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

async function readPayload(request: Request) {
  if (!request.body) return failure('invalid_input')
  const bytes = new Uint8Array(maxBytes)
  const reader = request.body.getReader()
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.byteLength > bytes.length - length) {
        void reader.cancel().catch(() => {})
        return failure('invalid_input', 413)
      }
      bytes.set(value, length)
      length += value.byteLength
    }
    const result = schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length))))
    return result.success ? result.data : failure('invalid_input')
  } catch {
    return failure('invalid_input')
  } finally {
    reader.releaseLock()
  }
}

function toNullableIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

function extractAttachmentStagingIds(attachments: unknown): readonly string[] {
  if (!Array.isArray(attachments)) return []
  const ids: string[] = []
  for (const item of attachments) {
    if (item && typeof item === 'object' && typeof (item as { stagingId?: unknown }).stagingId === 'string') {
      ids.push((item as { stagingId: string }).stagingId.toLowerCase())
    } else {
      ids.push('')
    }
  }
  return ids
}

function sameOrderedIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  return left.every((id, idx) => id === right[idx])
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    if (new URL(request.url).search) return failure('invalid_input')

    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { tenantId, userId } = session
      const activeCheck = await tx.query<{ ok: boolean }>(
        `SELECT EXISTS (
           SELECT 1
             FROM membership m
             JOIN tenant t ON t.id = m.tenant_id
            WHERE m.tenant_id = $1::uuid
              AND m.user_id = $2::uuid
              AND m.status = 'ACTIVE'
              AND t.status IN ('ONBOARDING', 'ACTIVE')
         ) AS ok`,
        [tenantId, userId],
      )
      if (!activeCheck.rows[0]?.ok) return failure('forbidden')

      const res = await tx.query<{
        id: string
        status: string
        firstResponseDueAt: Date | string | null
        firstRespondedAt: Date | string | null
      }>(
        `SELECT
           id,
           status,
           first_response_due_at AS "firstResponseDueAt",
           first_responded_at AS "firstRespondedAt"
           FROM ticket
          WHERE tenant_id = $1::uuid
            AND opened_by = $2::uuid
            AND source = 'ADMIN'
            AND category IN ('GENERAL', 'SITE')
          ORDER BY created_at DESC, id DESC
          LIMIT 50`,
        [tenantId, userId],
      )

      const items = res.rows.map((row) => ({
        id: row.id.toLowerCase(),
        status: row.status,
        firstResponseDueAt: toNullableIso(row.firstResponseDueAt),
        firstRespondedAt: toNullableIso(row.firstRespondedAt),
      }))

      return Response.json({ items }, { status: 200, headers })
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const session = await currentSession()
    if (!session) return failure('unauthenticated')
    const url = publicUrl(request)
    if (request.headers.get('origin') !== url.origin) return failure('forbidden')
    if (url.search) return failure('invalid_input')
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return failure('invalid_input', 415)
    }

    const payload = await readPayload(request)
    if (payload instanceof Response) return payload

    const requestedScreenshotIds = payload.screenshotIds ?? []
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const { tenantId, userId } = session
      const actor = await tx.query<{ role: string }>(
        `SELECT m.role FROM membership m JOIN tenant t ON t.id = m.tenant_id
         WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'
           AND t.status IN ('ONBOARDING', 'ACTIVE') FOR SHARE OF t, m`,
        [tenantId, userId],
      )
      const role = actor.rows[0]?.role
      if (!role || role === 'VIEWER') {
        throw new AppError('forbidden', 'Active writable membership required')
      }

      const ticketId = deriveTicketId(tenantId, userId, payload.idempotencyKey)
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [tenantId, `a7_route_ticket:${ticketId}`])

      const existing = await tx.query<{
        id: string
        status: string
        category: string
        priority: string
        subject: string
        source: string
        opened_by: string | null
        body: string | null
        attachments: unknown
      }>(
        `SELECT t.id, t.status, t.category, t.priority, t.subject, t.source, t.opened_by, m.body, m.attachments
         FROM ticket t
         LEFT JOIN ticket_message m ON m.tenant_id = t.tenant_id AND m.ticket_id = t.id
         WHERE t.tenant_id = $1 AND t.id = $2
         ORDER BY m.created_at ASC, m.id ASC
         LIMIT 1`,
        [tenantId, ticketId],
      )
      const row = existing.rows[0]
      if (row) {
        const existingScreenshotIds = extractAttachmentStagingIds(row.attachments)
        if (
          row.category !== payload.category ||
          row.priority !== payload.priority ||
          row.subject !== payload.subject ||
          row.body !== payload.body ||
          row.opened_by !== userId ||
          row.source !== 'ADMIN' ||
          !sameOrderedIds(existingScreenshotIds, requestedScreenshotIds)
        ) {
          throw new AppError('idempotency_conflict', 'Conflicting ticket payload on idempotency key')
        }
        return Response.json({ id: row.id, status: row.status }, { status: 200, headers })
      }

      const attachments = await validateAndResolveStagedTicketScreenshotsInTx(tx, tenantId, userId, requestedScreenshotIds)

      const inserted = await tx.query<{ id: string; status: string }>(
        `INSERT INTO ticket (id, tenant_id, category, priority, subject, source, opened_by, context)
         VALUES ($1, $2, $3, $4, $5, 'ADMIN', $6, '{}'::jsonb)
         RETURNING id, status`,
        [ticketId, tenantId, payload.category, payload.priority, payload.subject, userId],
      )
      const created = inserted.rows[0]
      if (!created) {
        throw new AppError('external_unavailable', 'Failed to persist support ticket')
      }

      const messageId = randomUUID()
      await tx.query(
        `INSERT INTO ticket_message (id, tenant_id, ticket_id, author_type, author_id, body, attachments)
         VALUES ($1::uuid, $2, $3, 'USER', $4, $5, $6::jsonb)`,
        [messageId, tenantId, created.id, userId, payload.body, JSON.stringify(attachments)],
      )

      await consumeStagedTicketScreenshotsInTx(tx, tenantId, userId, created.id, messageId, requestedScreenshotIds)

      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1, 'USER', $2, 'support.ticket.create', 'ticket', $3, $4::jsonb)`,
        [tenantId, userId, created.id, JSON.stringify({ category: payload.category, priority: payload.priority, source: 'ADMIN' })],
      )
      return Response.json({ id: created.id, status: created.status }, { status: 201, headers })
    })
  } catch (error) {
    if (error instanceof AppError) {
      if (error.code === 'invalid_input') return failure('invalid_input')
      if (error.code === 'forbidden') return failure('forbidden')
      if (error.code === 'conflict' || error.code === 'idempotency_conflict') return failure('idempotency_conflict')
    }
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return failure('forbidden')
    return failure('external_unavailable')
  }
}
