// D4-03 / Track 2 #017: real PostgreSQL customer contact detail with associated inquiries, quotes, and deals timeline.
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

function formatMinorAmount(currency: string | null, minor: string | null): string {
  if (!currency || minor === null) return ''
  const num = Number(minor)
  if (!Number.isFinite(num)) return ''
  return `${currency} ${(num / 100).toFixed(2)}`
}

export async function GET(request: Request, context: { readonly params: Promise<{ readonly contactId: string }> }): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { contactId } = await context.params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')

    const db = await getDb()
    const detail = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const me = (
        await tx.query<{ allowed: boolean; role: string; own_only: boolean }>(
          `SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AS allowed,
                  m.role,
                  (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only
             FROM membership m
             JOIN tenant t ON t.id = m.tenant_id
            WHERE t.id = $1::uuid
              AND m.user_id = $2::uuid
              AND m.status = 'ACTIVE'`,
          [session.tenantId, session.userId],
        )
      ).rows[0]
      if (!me?.allowed) return 'forbidden' as const

      const contactRes = await tx.query<{
        id: string
        company: string
        contact_name: string | null
        email: string | null
        country: string | null
        source: string
        owner_id: string | null
        owner_name: string | null
        handoff_from: string | null
        handoff_from_name: string | null
        updated_at: Date | string
      }>(
        `SELECT c.id::text AS id,
                coalesce(co.name, '—') AS company,
                c.name AS contact_name,
                CASE WHEN $4::boolean THEN NULL ELSE c.email END AS email,
                c.country,
                coalesce(c.data_source, c.source) AS source,
                coalesce(h.to_user_id, c.created_by)::text AS owner_id,
                u_owner.display_name AS owner_name,
                h.from_user_id::text AS handoff_from,
                h.from_user_name AS handoff_from_name,
                c.updated_at
           FROM contact c
           LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
           LEFT JOIN LATERAL (
             SELECT NULLIF(al.metadata->>'fromMemberId', '')::uuid AS from_user_id,
                    NULLIF(al.metadata->>'toMemberId', '')::uuid AS to_user_id,
                    uf.display_name AS from_user_name
               FROM audit_log al
               LEFT JOIN user_account uf ON uf.id = NULLIF(al.metadata->>'fromMemberId', '')::uuid
              WHERE al.tenant_id = c.tenant_id
                AND al.action = 'contact.handoff'
                AND al.target_type = 'contact'
                AND al.target_id = c.id
              ORDER BY al.created_at DESC, al.id DESC
              LIMIT 1
           ) h ON true
           LEFT JOIN user_account u_owner ON u_owner.id = coalesce(h.to_user_id, c.created_by)
          WHERE c.tenant_id = $1::uuid
            AND c.id = $2::uuid
            AND (NOT $3::boolean
                 OR c.created_by = $5::uuid
                 OR h.to_user_id = $5::uuid
                 OR EXISTS (
                      SELECT 1
                        FROM inquiry i
                       WHERE i.tenant_id = c.tenant_id
                         AND i.contact_id = c.id
                         AND i.assignee_id = $5::uuid
                    ))`,
        [session.tenantId, contactId, me.own_only, me.role === 'VIEWER', session.userId],
      )

      const cRow = contactRes.rows[0]
      if (!cRow) return 'not_found' as const

      const [inquiriesRes, quotesRes, dealsRes] = await Promise.all([
        tx.query<{
          id: string
          subject: string | null
          status: string
          received_at: Date | string
          summary: string
        }>(
          `SELECT i.id::text AS id,
                  i.subject,
                  i.status,
                  i.received_at,
                  left(i.message, 160) AS summary
             FROM inquiry i
            WHERE i.tenant_id = $1::uuid
              AND i.contact_id = $2::uuid
              AND i.is_test = false
              AND (NOT $3::boolean OR i.assignee_id = $4::uuid)
            ORDER BY i.received_at DESC
            LIMIT 20`,
          [session.tenantId, contactId, me.own_only, session.userId],
        ),
        tx.query<{
          id: string
          number: string | null
          status: string
          currency: string
          total_minor: string
          created_at: Date | string
        }>(
          `SELECT q.id::text AS id,
                  q.number,
                  q.status,
                  q.currency,
                  q.total_minor::text AS total_minor,
                  q.created_at
             FROM quote q
            WHERE q.tenant_id = $1::uuid
              AND q.contact_id = $2::uuid
            ORDER BY q.created_at DESC
            LIMIT 20`,
          [session.tenantId, contactId],
        ),
        tx.query<{
          id: string
          title: string
          stage: string
          currency: string | null
          amount_minor: string | null
          updated_at: Date | string
        }>(
          `SELECT d.id::text AS id,
                  d.title,
                  d.stage,
                  d.currency,
                  d.amount_minor::text AS amount_minor,
                  d.updated_at
             FROM deal d
            WHERE d.tenant_id = $1::uuid
              AND d.contact_id = $2::uuid
            ORDER BY d.updated_at DESC
            LIMIT 20`,
          [session.tenantId, contactId],
        ),
      ])

      return {
        contact: {
          id: cRow.id,
          company: cRow.company,
          contactName: cRow.contact_name ?? '-',
          email: cRow.email ?? '-',
          country: cRow.country ?? '-',
          source: cRow.source,
          ownerId: cRow.owner_id,
          ownerName: cRow.owner_name ?? '',
          handoffFrom: cRow.handoff_from,
          handoffFromName: cRow.handoff_from_name,
          updatedAtIso: new Date(cRow.updated_at).toISOString(),
        },
        inquiries: inquiriesRes.rows.map((inq) => ({
          id: inq.id,
          subject: inq.subject ?? '',
          status: inq.status,
          occurredAtIso: new Date(inq.received_at).toISOString(),
          summary: inq.summary,
        })),
        quotes: quotesRes.rows.map((quo) => ({
          id: quo.id,
          quoteNumber: quo.number ?? '',
          amountDisplay: formatMinorAmount(quo.currency, quo.total_minor),
          status: quo.status,
          occurredAtIso: new Date(quo.created_at).toISOString(),
          summary: '',
        })),
        deals: dealsRes.rows.map((dl) => ({
          id: dl.id,
          title: dl.title,
          amountDisplay: formatMinorAmount(dl.currency, dl.amount_minor),
          stage: dl.stage,
          occurredAtIso: new Date(dl.updated_at).toISOString(),
          summary: '',
        })),
      }
    })

    if (detail === 'forbidden') return jsonFailure('forbidden')
    if (detail === 'not_found') return jsonFailure('not_found')
    return jsonOk(detail)
  } catch (error) {
    return mapRouteError(error)
  }
}
