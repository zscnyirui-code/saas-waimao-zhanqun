// D4-01 / D4-03: tenant and member IDs come from the authenticated session.
import { AppError, type inquiryMachine, isoDateSchema } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface ContactInquirySummary {
  readonly id: string
  readonly status: Exclude<(typeof inquiryMachine.states)[number], 'SPAM'>
  readonly channel: string
  readonly receivedAtIso: string
}

const pageSize = 20
type HistoryRow = { id: null } | { id: string; status: ContactInquirySummary['status']; channel: string; received: string; created: string }

function isPositionTime(value: string | undefined): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{6}Z$/.test(value) &&
    !value.startsWith('0000') &&
    isoDateSchema.safeParse(value.slice(0, 10)).success
  )
}

// The anchor prevents accidental reuse across histories, not unauthorized access.
// A position remains usable after reassignment of the boundary row.
function decodeCursor(after: string | null, anchor: string) {
  if (after === null) return null
  if (typeof after !== 'string' || after.length > 192) throw new AppError('invalid_input', 'invalid history cursor')
  const bytes = Buffer.from(after, 'base64url')
  const [version, source, received, created, id, extra] = bytes.toString('utf8').split('|')
  if (
    bytes.toString('base64url') !== after ||
    version !== 'h1' ||
    source !== anchor ||
    extra !== undefined ||
    !isPositionTime(received) ||
    !isPositionTime(created)
  ) {
    throw new AppError('invalid_input', 'invalid history cursor')
  }
  return { received, created, id: assertUuidInput(id, 'after') }
}

export async function listContactInquiryHistoryInDb(db: Db, tenantId: string, userId: string, inquiryId: string): Promise<readonly ContactInquirySummary[]> {
  return (await listContactInquiryHistoryPageInDb(db, tenantId, userId, inquiryId)).items
}

export async function listContactInquiryHistoryPageInDb(
  db: Db,
  tenantId: string,
  userId: string,
  inquiryId: string,
  options: { after?: string | null } = {},
): Promise<{ readonly items: readonly ContactInquirySummary[]; readonly nextCursor: string | null }> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const anchor = assertUuidInput(inquiryId, 'inquiryId')
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new AppError('invalid_input', 'page options required')
  const cursor = decodeCursor(options.after ?? null, anchor)

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // Apply the same visibility rules to both sides without materializing the entire inbox.
      // Only an authorized reader gets a NULL row when the anchor or its history is absent.
      const { rows } = await tx.query<HistoryRow>(
        `WITH reader AS (
           SELECT t.id AS tenant_id, m.user_id, (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only
             FROM tenant t
             JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
            WHERE t.id = $1 AND app_member_can(t.id, 'inquiry.view', 'read')
         ), visible AS NOT MATERIALIZED (
           SELECT i.tenant_id, i.contact_id, i.id, i.status, i.channel, i.received_at, i.created_at
             FROM reader r
             JOIN inquiry i ON i.tenant_id = r.tenant_id
            WHERE i.contact_id IS NOT NULL AND NOT i.is_test AND i.status <> 'SPAM'
              AND (NOT r.own_only OR i.assignee_id = r.user_id)
         )
         SELECT h.id, h.status, h.channel,
                to_char(h.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS received,
                to_char(h.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created
           FROM reader r
           LEFT JOIN visible a ON a.tenant_id = r.tenant_id AND a.id = $3
           LEFT JOIN visible h ON h.tenant_id = a.tenant_id AND h.contact_id = a.contact_id AND h.id <> a.id
             AND ($4::timestamptz IS NULL OR (h.received_at, h.created_at) < ($4, $5::timestamptz)
                  OR (h.received_at = $4 AND h.created_at = $5 AND h.id > $6::uuid))
          ORDER BY h.received_at DESC, h.created_at DESC, h.id ASC
          LIMIT $7`,
        [tenant, user, anchor, cursor?.received ?? null, cursor?.created ?? null, cursor?.id ?? null, pageSize + 1],
      )
      if (!rows.length) throw new AppError('forbidden', 'inquiry read access required')
      const items: ContactInquirySummary[] = []
      let nextCursor: string | null = null
      for (const row of rows.slice(0, pageSize)) {
        if (row.id === null) continue
        items.push({ id: row.id, status: row.status, channel: row.channel, receivedAtIso: new Date(row.received).toISOString() })
        if (items.length === pageSize && rows.length > pageSize) {
          // Keep both PG microseconds, not the millisecond precision of the public summary.
          nextCursor = Buffer.from(`h1|${anchor}|${row.received}|${row.created}|${row.id}`).toString('base64url')
        }
      }
      return { items, nextCursor }
    })
  } catch (error) {
    // asTenant checks membership before entering the callback.
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'inquiry read access required')
    }
    throw error
  }
}
