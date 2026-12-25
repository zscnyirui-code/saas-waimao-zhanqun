// D3-10: read-only suppression list snapshot with SHA-256 fingerprint and masked recipient hint (zero plaintext email leakage).
import { createHash } from 'node:crypto'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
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

function mapDbReasonToUiReason(reason: string): 'HARD_BOUNCE' | 'SPAM_COMPLAINT' | 'BUYER_UNSUBSCRIBE' | 'GDPR_ERASURE_TOMBSTONE' | 'MANUAL' {
  switch (reason.toUpperCase()) {
    case 'COMPLAINT':
    case 'SPAM_COMPLAINT':
      return 'SPAM_COMPLAINT'
    case 'MANUAL':
      return 'MANUAL'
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
        // row level security lets a member delete manual entries only
        removable: row.reason === 'MANUAL',
        createdAtIso: new Date(row.created_at).toISOString(),
      }))
    })

    if (items === 'forbidden') return jsonFailure('forbidden')
    return jsonOk({ items })
  } catch (error) {
    return mapRouteError(error)
  }
}

/** Remove an address the merchant added by hand; bounces, complaints and unsubscribes stay. */
export async function DELETE(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const id = (gated.body as { id?: unknown }).id
    if (typeof id !== 'string' || !isValidUuid(id)) return jsonFailure('invalid_input')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)
    const { session } = gated

    const db = await getDb()
    const outcome = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const allowed = await tx.query<{ ok: boolean }>(`SELECT app_member_can(app_tenant_id(), 'inquiry.reply', 'write') AS ok`)
      if (!allowed.rows[0]?.ok) return 'forbidden' as const
      // row level security lets a member delete only manual entries of this workspace
      const removed = await tx.query('DELETE FROM suppression_list WHERE tenant_id = app_tenant_id() AND id = $1::uuid RETURNING id', [id])
      if (!removed.rows.length) return 'conflict' as const
      await tx.query(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES (app_tenant_id(), 'USER', app_user_id(), 'inquiry.suppression_removed', 'SUPPRESSION', $1::uuid, '{}'::jsonb)`,
        [id],
      )
      return 'removed' as const
    })

    if (outcome !== 'removed') return jsonFailure(outcome)
    return jsonOk({ removed: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
