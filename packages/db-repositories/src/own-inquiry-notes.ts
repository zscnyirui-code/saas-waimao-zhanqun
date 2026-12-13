// D2-06/08: a note belongs to the inquiry, but retries belong to its original author.
import { createHash } from 'node:crypto'
import { AppError, toAppError } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput, insertAuditLog } from './helpers.ts'

interface NoteInput {
  readonly inquiryId: string
  readonly body: string
  readonly idempotencyKey: string
}

type Note = { readonly id: string; readonly body: string; readonly createdAtIso: string }
type Receipt = { id: string; created_at: Date | string }
const denied = () => new AppError('forbidden', 'inquiry note access required')

function noteError(error: unknown) {
  if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') return denied()
  return toAppError(error)
}

function validBody(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 40000 &&
    !!value.trim() &&
    !value.includes('\0') &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    [...value].length <= 20000
  )
}

// A scope-bound, custom UUIDv8 makes the existing event PK arbitrate races.
// Keep the full digest private, and compare it as well as the body on replay.
function noteId(digest: string): string {
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`
}

function asNote(row: Receipt, body: string): Note {
  return { id: row.id, body, createdAtIso: new Date(row.created_at).toISOString() }
}

/** Tenant and user must come from the authenticated member session. Mentions are literal text only. */
export async function addOwnInquiryNoteInDb(db: Db, tenantId: string, userId: string, input: NoteInput): Promise<Note> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(input?.inquiryId, 'inquiryId')
  const { body, idempotencyKey } = input
  if (!validBody(body) || typeof idempotencyKey !== 'string' || !/^[A-Za-z0-9_.:-]{16,128}$/.test(idempotencyKey)) {
    throw new AppError('invalid_input', 'invalid inquiry note')
  }

  const kind = 'inquiry.internal_note'
  const keyDigest = createHash('sha256')
    .update(JSON.stringify([kind, tenant, inquiry, user, idempotencyKey]))
    .digest('hex')
  const payload = JSON.stringify({ kind, schema: 1, keyDigest, body })
  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
      // Keep assignment and authority stable through the insert or replay. Recheck permissions after any lock wait.
      const assigned = await tx.query(
        `SELECT 1 FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING') AND NOT i.is_test AND i.status <> 'SPAM'
          FOR SHARE OF t, m, i`,
        [tenant, user, inquiry],
      )
      if (!assigned.rows.length) throw denied()
      const permission = await tx.query<{ allowed: boolean }>(
        `SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AND app_member_can($1::uuid, 'inquiry.reply', 'write') AS allowed`,
        [tenant],
      )
      if (!permission.rows[0]?.allowed) throw denied()

      const values = [noteId(keyDigest), tenant, inquiry, user, payload]
      const inserted = await tx.query<Receipt>(
        `INSERT INTO inquiry_event (id, tenant_id, inquiry_id, type, actor_type, actor_id, payload)
         VALUES ($1, $2, $3, 'NOTE', 'USER', $4, $5::jsonb)
         ON CONFLICT (id) DO NOTHING
         RETURNING id, created_at`,
        values,
      )
      const row = inserted.rows[0]
      if (!row) {
        // A new READ COMMITTED snapshot can see a concurrent winner. Never return someone else's payload.
        const replay = await tx.query<Receipt>(
          `SELECT id, created_at FROM inquiry_event
            WHERE id = $1 AND tenant_id = $2 AND inquiry_id = $3 AND actor_id = $4
              AND type = 'NOTE' AND actor_type = 'USER' AND payload = $5::jsonb`,
          values,
        )
        if (!replay.rows[0]) throw new AppError('conflict', 'note key already used')
        return asNote(replay.rows[0], body)
      }
      await insertAuditLog(tx, {
        tenantId: tenant,
        actor: { type: 'USER', id: user },
        action: 'inquiry.internal_note_added',
        targetType: 'INQUIRY',
        targetId: inquiry,
        metadata: {},
      })
      return asNote(row, body)
    })
  } catch (error) {
    throw noteError(error)
  }
}

/** Reopen a known internal note as the current assignee, including after a handoff. */
export async function getOwnInquiryNoteInDb(db: Db, tenantId: string, userId: string, inquiryId: string, eventId: string): Promise<Note | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const inquiry = assertUuidInput(inquiryId, 'inquiryId')
  const event = assertUuidInput(eventId, 'noteId')

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Return only known fields from the exact versioned shape, never an arbitrary NOTE payload.
      const { rows } = await tx.query<(Receipt & { body: string; digest: string }) | { id: null }>(
        `SELECT e.id, e.created_at, e.payload->>'body' AS body, e.payload->>'keyDigest' AS digest
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN inquiry i ON i.tenant_id = t.id AND i.id = $3 AND i.assignee_id = m.user_id
             AND NOT i.is_test AND i.status <> 'SPAM'
           LEFT JOIN inquiry_event e ON e.tenant_id = i.tenant_id AND e.inquiry_id = i.id AND e.id = $4
             AND e.type = 'NOTE' AND e.actor_type = 'USER' AND e.actor_id IS NOT NULL
             AND e.payload = jsonb_build_object('kind', 'inquiry.internal_note', 'schema', 1,
                 'body', e.payload->>'body', 'keyDigest', e.payload->>'keyDigest')
          WHERE t.id = $1 AND t.status IN ('ACTIVE', 'ONBOARDING')
            AND app_member_can(t.id, 'inquiry.view', 'read') AND app_member_can(t.id, 'inquiry.reply', 'write')`,
        [tenant, user, inquiry, event],
      )
      const row = rows[0]
      if (!row) throw denied()
      if (row.id === null || !validBody(row.body) || !/^[0-9a-f]{64}$/.test(row.digest) || noteId(row.digest) !== row.id) return null
      return asNote(row, row.body)
    })
  } catch (error) {
    throw noteError(error)
  }
}
