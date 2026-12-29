// D4-01: the customer table on /customers. Tenant and user come from the authenticated session.
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface CustomerListEntry {
  readonly id: string
  readonly company: string
  /** The stored company; empty when none is known. `company` falls back to the person for titles. */
  readonly companyName: string
  readonly contact: string
  readonly email: string | null
  readonly country: string | null
  readonly source: string | null
  readonly owner: string | null
  readonly inquiries: number
  readonly stage: 'won' | 'lost' | 'dormant' | 'active' | 'newLead'
  readonly lastActivityOn: string
  /** This contact's deals, to pick its own figures out of the member's deal lists. */
  readonly dealIds: readonly string[]
}

/** Most recently active first. null when the member may not read customers. */
export async function listCustomersInDb(
  db: Db,
  tenantId: string,
  userId: string,
  limit: number,
): Promise<{ readonly items: readonly CustomerListEntry[]; readonly total: number } | null> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  return db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
    // As in the contact directory: a sales member limited to their own inquiries sees contacts they created or are assigned to
    const member = (
      await tx.query<{ own_only: boolean }>(
        `SELECT (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only
           FROM membership m JOIN tenant t ON t.id = m.tenant_id
          WHERE m.tenant_id = app_tenant_id() AND m.user_id = $1 AND m.status = 'ACTIVE' AND app_member_can(t.id, 'inquiry.view', 'read')`,
        [user],
      )
    ).rows[0]
    if (!member) return null
    const { rows } = await tx.query<CustomerListEntry & { total: number }>(
      `WITH held AS MATERIALIZED (
         -- contacts with a quote accepted, paid or still open to them: they are not lost
         SELECT DISTINCT coalesce(q.contact_id, i.contact_id) AS contact_id
           FROM quote q LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
          WHERE q.tenant_id = app_tenant_id() AND i.is_test IS NOT TRUE
            AND (q.status = 'ACCEPTED'
                 OR (q.status IN ('SENT', 'VIEWED') AND q.public_token_hash IS NOT NULL AND q.valid_until > now())
                 OR EXISTS (SELECT 1 FROM payment_request pr WHERE pr.tenant_id = q.tenant_id AND pr.quote_id = q.id
                              AND pr.status = 'SUCCEEDED' AND pr.livemode IS DISTINCT FROM false))
       )
       SELECT c.id,
              coalesce(co.name, c.name, c.email::text, c.phone) AS company,
              coalesce(co.name, '') AS "companyName",
              coalesce(c.name, c.email::text, c.phone) AS contact,
              c.email, c.country, coalesce(c.data_source, c.source) AS source,
              u.display_name AS owner,
              i.n AS inquiries,
              CASE WHEN d.won OR i.won THEN 'won'
                   -- lost once nothing of theirs is still open
                   WHEN (d.lost OR i.lost) AND NOT coalesce(d.open, false) AND NOT coalesce(i.open, false) AND h.contact_id IS NULL THEN 'lost'
                   WHEN greatest(c.updated_at, i.latest, d.latest) < now() - interval '90 days' THEN 'dormant'
                   WHEN i.n > 0 OR d.open THEN 'active'
                   ELSE 'newLead' END AS stage,
              to_char(greatest(c.updated_at, i.latest, d.latest), 'YYYY-MM-DD') AS "lastActivityOn",
              d.ids AS "dealIds",
              count(*) OVER ()::int AS total
         FROM contact c
         LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
         LEFT JOIN user_account u ON u.id = c.created_by
         LEFT JOIN held h ON h.contact_id = c.id
        CROSS JOIN LATERAL (SELECT count(*)::int AS n, max(received_at) AS latest, bool_or(status = 'WON') AS won,
                                   bool_or(status = 'LOST') AS lost, bool_or(status NOT IN ('WON', 'LOST', 'SPAM')) AS open FROM inquiry
                             WHERE tenant_id = c.tenant_id AND contact_id = c.id AND NOT is_test) i
        CROSS JOIN LATERAL (SELECT bool_or(stage = 'WON') AS won, bool_or(stage = 'LOST') AS lost, bool_or(stage NOT IN ('WON', 'LOST')) AS open, max(updated_at) AS latest,
                                   coalesce(json_agg(id), '[]') AS ids
                              FROM deal WHERE tenant_id = c.tenant_id AND contact_id = c.id) d
        WHERE c.tenant_id = app_tenant_id()
          AND (NOT $1::boolean OR c.created_by = $2::uuid
               OR EXISTS (SELECT 1 FROM inquiry a WHERE a.tenant_id = c.tenant_id AND a.contact_id = c.id AND a.assignee_id = $2::uuid))
        ORDER BY greatest(c.updated_at, i.latest, d.latest) DESC, c.id
        LIMIT $3`,
      [member.own_only, user, limit],
    )
    return { items: rows.map(({ total: _, ...row }) => row), total: rows[0]?.total ?? 0 }
  })
}
