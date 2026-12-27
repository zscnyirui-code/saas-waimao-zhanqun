// D4-03 / Track 2 #017: real PostgreSQL customer contact detail with associated inquiries, quotes, and deals timeline.
import { money, toMajorString } from '@platform/core'
import { z } from 'zod'
import { hasConfiguredDatabaseUrl, isValidUuid, jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { CONTACT_LEVELS, saveContactGroups, splitContactTags } from '@/server/contact-groups'
import { getDb } from '@/server/db'

export const dynamic = 'force-dynamic'

const groupText = z
  .string()
  .trim()
  .max(40)
  .regex(/^[^,]*$/)
const groupsSchema = z.strictObject({
  category: groupText,
  level: z.enum(['', ...CONTACT_LEVELS]),
  tags: z.array(groupText.min(1).refine((tag) => !/^(category|level):/.test(tag))).max(20),
})

export async function PATCH(request: Request, context: { readonly params: Promise<{ readonly contactId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!hasConfiguredDatabaseUrl()) return jsonFailure('external_unavailable', 503)

    const { contactId } = await context.params
    if (!isValidUuid(contactId)) return jsonFailure('not_found')
    const parsed = groupsSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const outcome = await saveContactGroups(await getDb(), gated.session, contactId, parsed.data)
    if (outcome === 'forbidden') return jsonFailure('forbidden')
    if (outcome === 'not_found') return jsonFailure('not_found')
    return jsonOk(outcome)
  } catch (error) {
    return mapRouteError(error)
  }
}

function formatMinorAmount(currency: string | null, minor: string | null): string {
  if (!currency || minor === null) return ''
  return `${currency} ${toMajorString(money(minor, currency))}`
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
        await tx.query<{ allowed: boolean; sees_quotes: boolean; role: string; own_only: boolean }>(
          `SELECT app_member_can($1::uuid, 'inquiry.view', 'read') AS allowed,
                  app_member_can($1::uuid, 'quote.create', 'read') AS sees_quotes,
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
        tags: string[]
      }>(
        `SELECT c.id::text AS id,
                c.tags,
                coalesce(nullif(btrim(co.name), ''), inq_co.buyer_company, '—') AS company,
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
             SELECT nullif(btrim(iq.buyer_company), '') AS buyer_company
               FROM inquiry iq
              WHERE iq.tenant_id = c.tenant_id
                AND nullif(btrim(iq.buyer_company), '') IS NOT NULL
                AND (
                  iq.contact_id = c.id
                  OR (c.email IS NOT NULL AND lower(iq.buyer_email) = c.email)
                )
              ORDER BY (iq.contact_id = c.id) DESC, iq.received_at DESC, iq.id DESC
              LIMIT 1
           ) inq_co ON true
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
              AND (q.contact_id = $2::uuid
                   OR (q.contact_id IS NULL AND q.inquiry_id IN (
                        SELECT i.id FROM inquiry i WHERE i.tenant_id = q.tenant_id AND i.contact_id = $2::uuid)))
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
              AND (NOT $3::boolean
                   OR d.owner_membership_id IN (SELECT id FROM membership WHERE tenant_id = $1::uuid AND user_id = $4::uuid))
            ORDER BY d.updated_at DESC
            LIMIT 20`,
          [session.tenantId, contactId, me.own_only, session.userId],
        ),
      ])

      const replies = await tx.query<{
        id: string
        subject: string | null
        summary: string
        sent_via: string
        sent_at: Date | string
        delivery: string | null
      }>(
        `SELECT d.id::text AS id, d.subject, left(d.body, 160) AS summary, d.sent_via, d.sent_at, o.status AS delivery
           FROM reply_draft d
           JOIN inquiry i ON i.tenant_id = d.tenant_id AND i.id = d.inquiry_id
           LEFT JOIN outbound_message o ON o.tenant_id = d.tenant_id AND o.reply_draft_id = d.id
          WHERE d.tenant_id = $1::uuid
            AND i.contact_id = $2::uuid
            AND i.is_test = false
            AND d.status = 'SENT'
            AND (NOT $3::boolean OR i.assignee_id = $4::uuid)
          ORDER BY d.sent_at DESC
          LIMIT 20`,
        [session.tenantId, contactId, me.own_only, session.userId],
      )
      const payments = me.sees_quotes
        ? await tx.query<{
            id: string
            label: string
            status: string
            currency: string
            amount_minor: string
            occurred_at: Date | string
          }>(
            `SELECT p.id::text AS id, p.label, p.status, p.currency, p.amount_minor::text AS amount_minor,
                    coalesce(p.paid_at, p.created_at) AS occurred_at
               FROM payment_request p
               JOIN quote q ON q.tenant_id = p.tenant_id AND q.id = p.quote_id
              WHERE p.tenant_id = $1::uuid
                AND (q.contact_id = $2::uuid
                     OR (q.contact_id IS NULL AND q.inquiry_id IN (
                          SELECT i.id FROM inquiry i WHERE i.tenant_id = q.tenant_id AND i.contact_id = $2::uuid)))
              ORDER BY occurred_at DESC
              LIMIT 20`,
            [session.tenantId, contactId],
          )
        : { rows: [] }
      const notes = await tx.query<{ id: string; summary: string; author: string | null; occurred_at: Date | string }>(
        `SELECT a.id::text AS id, a.note AS summary, u.display_name AS author, a.occurred_at
           FROM activity a
           LEFT JOIN user_account u ON u.id = a.actor_id
          WHERE a.tenant_id = $1::uuid
            AND a.contact_id = $2::uuid
            AND a.kind = 'NOTE'
            -- a restricted member: their own notes, and all of them once the customer was handed to them
            AND (NOT $3::boolean OR a.actor_id = $4::uuid
                 OR (SELECT al.metadata->>'toMemberId' FROM audit_log al
                      WHERE al.tenant_id = a.tenant_id AND al.action = 'contact.handoff' AND al.target_id = a.contact_id
                      ORDER BY al.created_at DESC, al.id DESC LIMIT 1) = $4::text)
          ORDER BY a.occurred_at DESC, a.id DESC
          LIMIT 50`,
        [session.tenantId, contactId, me.own_only, session.userId],
      )

      return {
        replies: replies.rows.map((r) => ({
          id: r.id,
          subject: r.subject ?? '',
          summary: r.summary,
          sentVia: r.sent_via,
          status: r.delivery ?? r.sent_via,
          occurredAtIso: new Date(r.sent_at).toISOString(),
        })),
        payments: payments.rows.map((p) => ({
          id: p.id,
          label: p.label,
          amountDisplay: formatMinorAmount(p.currency, p.amount_minor),
          status: p.status,
          occurredAtIso: new Date(p.occurred_at).toISOString(),
        })),
        notes: notes.rows.map((n) => ({
          id: n.id,
          // a merge note holds the removed record's email below its first line, which read-only members may not see
          summary: me.role === 'VIEWER' && n.summary.startsWith('Merged customer record ') ? (n.summary.split('\n')[0] ?? '') : n.summary,
          author: n.author ?? '',
          occurredAtIso: new Date(n.occurred_at).toISOString(),
        })),
        contact: {
          ...splitContactTags(cRow.tags),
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
