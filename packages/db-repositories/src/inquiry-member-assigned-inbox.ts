// D2-01 / A2-06. Both IDs come from the authenticated member session.
import { AppError, inquiryMachine, isCountryCode, isoDateSchema } from '@platform/core'
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'
import type { MemberInquirySummary } from './inquiry-member-inbox.ts'

const pageSize = 20
const inboxStatuses = new Set(inquiryMachine.states.filter((state) => state !== 'SPAM'))
type AssignedRow = { id: null } | { id: string; status: MemberInquirySummary['status']; channel: string; received: string; created: string }

function validInstant(value: string | undefined): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{6}Z$/.test(value) &&
    !value.startsWith('0000') &&
    isoDateSchema.safeParse(value.slice(0, 10)).success
  )
}

// A cursor is only a position, never an authority. Keep both exact UTC timestamps
// independent of JS Date precision and of whether the previous row is still assigned.
function decodeCursor(after: string | null, scope: string) {
  if (after === null) return null
  if (typeof after !== 'string' || after.length > 160) throw new AppError('invalid_input', 'invalid inbox cursor')
  const bytes = Buffer.from(after, 'base64url')
  const [version, received, created, id, extra] = bytes.toString('utf8').split('|')
  if (bytes.toString('base64url') !== after || version !== scope || extra !== undefined || !validInstant(received) || !validInstant(created)) {
    throw new AppError('invalid_input', 'invalid inbox cursor')
  }
  return { received, created, id: assertUuidInput(id, 'after') }
}

export async function listAssignedMemberInquiryInboxInDb(
  db: Db,
  tenantId: string,
  userId: string,
  options: { after?: string | null; status?: MemberInquirySummary['status']; buyerCountry?: string } = {},
): Promise<{ readonly items: readonly MemberInquirySummary[]; readonly nextCursor: string | null }> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new AppError('invalid_input', 'page options required')
  const { status, buyerCountry } = options
  if (status !== undefined && !inboxStatuses.has(status)) throw new AppError('invalid_input', 'invalid inbox status')
  if (buyerCountry !== undefined && !isCountryCode(buyerCountry)) throw new AppError('invalid_input', 'invalid buyer country')
  // Keep v1 and v2 byte-for-byte. Only the requested filters, never extra row data, bind the new position.
  const priorScope = status === undefined ? 'v1' : `v2:${status}`
  const scope = buyerCountry === undefined ? priorScope : `v3:${buyerCountry}:${status ?? ''}`
  const cursor = decodeCursor(options.after ?? null, scope)

  try {
    return await db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
      // An authorized empty page has one NULL row. Even roles with shop-wide
      // visibility only see their own assignments on this dedicated entry.
      const { rows } = await tx.query<AssignedRow>(
        `SELECT i.id, i.status, i.channel,
                to_char(i.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS received,
                to_char(i.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN inquiry i ON i.tenant_id = t.id AND i.assignee_id = m.user_id
             AND NOT i.is_test AND i.status <> 'SPAM'
             AND ($6::text IS NULL OR i.status = $6)
             AND ($7::char(2) IS NULL OR i.buyer_country = $7)
             AND ($3::timestamptz IS NULL OR (i.received_at, i.created_at) < ($3, $4::timestamptz)
                  OR (i.received_at = $3 AND i.created_at = $4 AND i.id > $5::uuid))
          WHERE t.id = $1 AND app_member_can(t.id, 'inquiry.view', 'read')
          ORDER BY i.received_at DESC, i.created_at DESC, i.id ASC
          LIMIT $8`,
        [tenant, user, cursor?.received ?? null, cursor?.created ?? null, cursor?.id ?? null, status ?? null, buyerCountry ?? null, pageSize + 1],
      )
      if (!rows.length) throw new AppError('forbidden', 'inquiry read access required')
      const items: MemberInquirySummary[] = []
      let nextCursor: string | null = null
      for (const row of rows.slice(0, pageSize)) {
        if (row.id === null) continue
        items.push({ id: row.id, status: row.status, channel: row.channel, receivedAtIso: new Date(row.received).toISOString() })
        if (items.length === pageSize && rows.length > pageSize) {
          nextCursor = Buffer.from(`${scope}|${row.received}|${row.created}|${row.id}`).toString('base64url')
        }
      }
      return { items, nextCursor }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'inquiry read access required')
    }
    throw error
  }
}
