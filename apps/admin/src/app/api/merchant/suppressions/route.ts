// D3-10: read-only suppression list snapshot with SHA-256 fingerprint and masked recipient hint (zero plaintext email leakage).
import { createHash } from 'node:crypto'
import { hasConfiguredDatabaseUrl, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

function maskEmail(email: string): string {
  const trimmed = email.trim().toLowerCase()
  const atIdx = trimmed.indexOf('@')
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return '***'
  const local = trimmed.slice(0, atIdx)
  const domain = trimmed.slice(atIdx + 1)
  const keep = local.length <= 2 ? 1 : 2
  return `${local.slice(0, keep)}***@${domain}`
}

function mapDbReasonToUiReason(reason: string): 'HARD_BOUNCE' | 'SPAM_COMPLAINT' | 'BUYER_UNSUBSCRIBE' | 'GDPR_ERASURE_TOMBSTONE' {
  switch (reason.toUpperCase()) {
    case 'COMPLAINT':
    case 'SPAM_COMPLAINT':
    case 'MANUAL':
      return 'SPAM_COMPLAINT'
    case 'UNSUBSCRIBE':
    case 'BUYER_UNSUBSCRIBE':
      return 'BUYER_UNSUBSCRIBE'
    case 'ERASURE':
    case 'GDPR_ERASURE_TOMBSTONE':
      return 'GDPR_ERASURE_TOMBSTONE'
    default:
      return 'HARD_BOUNCE'
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const db = await getDb()
    const items = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const me = (
        await tx.query<{ allowed: boolean }>(
          `SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AS allowed
             FROM membership m
             JOIN tenant t ON t.id = m.tenant_id
            WHERE t.id = $1::uuid
              AND m.user_id = $2::uuid
              AND m.status = 'ACTIVE'`,
          [session.tenantId, session.userId],
        )
      ).rows[0]
      if (!me?.allowed) return 'forbidden' as const

      const res = await tx.query<{ id: string; email: string; reason: string; created_at: Date | string }>(
        `SELECT id::text AS id,
                email,
                reason,
                created_at
           FROM suppression_list
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC, id DESC
          LIMIT 200`,
        [session.tenantId],
      )

      return res.rows.map((row) => ({
        id: row.id,
        recipientEmailSha256: createHash('sha256').update(row.email.trim().toLowerCase(), 'utf8').digest('hex'),
        maskedHint: maskEmail(row.email),
        reason: mapDbReasonToUiReason(row.reason),
        createdAtIso: new Date(row.created_at).toISOString(),
      }))
    })

    if (items === 'forbidden') return jsonFailure('forbidden')
    return jsonOk({ items })
  } catch (error) {
    return mapRouteError(error)
  }
}
