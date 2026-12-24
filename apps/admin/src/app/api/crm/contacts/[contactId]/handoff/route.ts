// D4 / Track 2 #017: real PostgreSQL contact follow-up handoff between active members in the same workspace.
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const handoffBodySchema = z.strictObject({
  toMemberId: z.string().refine(isValidUuid),
  note: z.string().trim().min(1).max(2000),
})

export async function POST(request: Request, context: { readonly params: Promise<{ readonly contactId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { contactId } = await context.params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')

    const parsed = handoffBodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const { toMemberId, note } = parsed.data
    const db = await getDb()

    const outcome = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const me = (
        await tx.query<{ can_write: boolean; display_name: string }>(
          `SELECT app_member_can($1::uuid, 'inquiry.reply', 'write') AS can_write,
                  u.display_name
             FROM membership m
             JOIN tenant t ON t.id = m.tenant_id
             JOIN user_account u ON u.id = m.user_id
            WHERE t.id = $1::uuid
              AND m.user_id = $2::uuid
              AND m.status = 'ACTIVE'
              AND t.status IN ('ONBOARDING', 'ACTIVE')`,
          [session.tenantId, session.userId],
        )
      ).rows[0]
      if (!me?.can_write) return 'forbidden' as const

      const targetMember = (
        await tx.query<{ membership_id: string; user_id: string; display_name: string; role: string }>(
          `SELECT m.id::text AS membership_id,
                  u.id::text AS user_id,
                  u.display_name,
                  m.role
             FROM membership m
             JOIN user_account u ON u.id = m.user_id
            WHERE m.tenant_id = $1::uuid
              AND (u.id = $2::uuid OR m.id = $2::uuid)
              AND m.status = 'ACTIVE'
            LIMIT 1`,
          [session.tenantId, toMemberId],
        )
      ).rows[0]
      if (!targetMember || targetMember.role === 'VIEWER') return 'invalid_target' as const

      const contactRow = (
        await tx.query<{ id: string; company_id: string | null; created_by: string | null }>(
          'SELECT id::text AS id, company_id::text AS company_id, created_by::text AS created_by FROM contact WHERE tenant_id = $1::uuid AND id = $2::uuid FOR UPDATE',
          [session.tenantId, contactId],
        )
      ).rows[0]
      if (!contactRow) return 'not_found' as const

      await tx.query(
        `UPDATE inquiry
            SET assignee_id = $3::uuid
          WHERE tenant_id = $1::uuid
            AND contact_id = $2::uuid
            AND status NOT IN ('WON', 'LOST', 'SPAM')`,
        [session.tenantId, contactId, targetMember.user_id],
      )

      await tx.query(
        `UPDATE deal
            SET owner_membership_id = $3::uuid
          WHERE tenant_id = $1::uuid
            AND contact_id = $2::uuid
            AND stage NOT IN ('WON', 'LOST')`,
        [session.tenantId, contactId, targetMember.membership_id],
      )

      await tx.query(
        `INSERT INTO activity (tenant_id, kind, contact_id, company_id, note, actor_type, actor_id)
         VALUES ($1::uuid, 'NOTE', $2::uuid, $3::uuid, $4, 'USER', $5::uuid)`,
        [session.tenantId, contactId, contactRow.company_id, note, session.userId],
      )

      const handedOffAtIso = new Date().toISOString()
      const auditRes = await tx.query<{ id: string }>(
        `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
         VALUES ($1::uuid, 'USER', $2::uuid, 'contact.handoff', 'contact', $3::uuid, $4::jsonb)
         RETURNING id::text AS id`,
        [
          session.tenantId,
          session.userId,
          contactId,
          JSON.stringify({
            fromMemberId: session.userId,
            toMemberId: targetMember.user_id,
            toMembershipId: targetMember.membership_id,
            note,
          }),
        ],
      )

      return {
        handoffId: auditRes.rows[0]?.id ?? contactId,
        fromMemberId: session.userId,
        fromMemberName: me.display_name,
        toMemberId: targetMember.user_id,
        toMemberName: targetMember.display_name,
        note,
        handedOffAtIso,
      }
    })

    if (outcome === 'forbidden') return jsonFailure('forbidden')
    if (outcome === 'not_found') return jsonFailure('not_found')
    if (outcome === 'invalid_target') return jsonFailure('invalid_input')
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}
