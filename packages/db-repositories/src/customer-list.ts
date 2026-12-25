// D4-01: the customer table on /customers. Tenant and user come from the authenticated session.
import type { Db } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface CustomerListEntry {
  readonly id: string
  readonly company: string
  readonly contact: string
  readonly email: string | null
  readonly country: string | null
  readonly source: string | null
  readonly owner: string | null
  readonly inquiries: number
  readonly stage: 'won' | 'dormant' | 'active' | 'newLead'
  readonly lastActivityOn: string
}

/** Most recently active first. null when the member may not read customers. */
export type CustomerStageTotals = Readonly<Record<'active' | 'newLead' | 'won' | 'dormant', number>>

export async function listCustomersInDb(
  db: Db,
  tenantId: string,
  userId: string,
  limit: number,
): Promise<{ readonly items: readonly CustomerListEntry[]; readonly total: number; readonly stageTotals: CustomerStageTotals } | null> {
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
    const { rows } = await tx.query<CustomerListEntry & { total: number; n_active: number; n_new: number; n_won: number; n_dormant: number }>(
      `SELECT listed.*, count(*) OVER ()::int AS total,
              (count(*) FILTER (WHERE stage = 'active') OVER ())::int AS n_active,
              (count(*) FILTER (WHERE stage = 'newLead') OVER ())::int AS n_new,
              (count(*) FILTER (WHERE stage = 'won') OVER ())::int AS n_won,
              (count(*) FILTER (WHERE stage = 'dormant') OVER ())::int AS n_dormant
         FROM (
       SELECT c.id, greatest(c.updated_at, i.latest, d.latest) AS sort_at,
              coalesce(co.name, c.name, c.email::text, c.phone) AS company,
              coalesce(c.name, c.email::text, c.phone) AS contact,
              c.email, c.country, coalesce(c.data_source, c.source) AS source,
              u.display_name AS owner,
              i.n AS inquiries,
              CASE WHEN d.won OR i.won THEN 'won'
                   WHEN greatest(c.updated_at, i.latest, d.latest) < now() - interval '90 days' THEN 'dormant'
                   WHEN i.n > 0 OR d.open THEN 'active'
                   ELSE 'newLead' END AS stage,
              to_char(greatest(c.updated_at, i.latest, d.latest), 'YYYY-MM-DD') AS "lastActivityOn"
         FROM contact c
         LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
         LEFT JOIN user_account u ON u.id = c.created_by
        CROSS JOIN LATERAL (SELECT count(*)::int AS n, max(received_at) AS latest, bool_or(status = 'WON') AS won FROM inquiry
                             WHERE tenant_id = c.tenant_id AND contact_id = c.id AND NOT is_test) i
        CROSS JOIN LATERAL (SELECT bool_or(stage = 'WON') AS won, bool_or(stage NOT IN ('WON', 'LOST')) AS open, max(updated_at) AS latest
                              FROM deal WHERE tenant_id = c.tenant_id AND contact_id = c.id) d
        WHERE c.tenant_id = app_tenant_id()
          AND (NOT $1::boolean OR c.created_by = $2::uuid
               OR EXISTS (SELECT 1 FROM inquiry a WHERE a.tenant_id = c.tenant_id AND a.contact_id = c.id AND a.assignee_id = $2::uuid))
        ) listed
        ORDER BY sort_at DESC, id
        LIMIT $3`,
      [member.own_only, user, limit],
    )
    const first = rows[0]
    return {
      items: rows.map(({ total: _t, n_active: _a, n_new: _n, n_won: _w, n_dormant: _d, ...row }) => row),
      total: first?.total ?? 0,
      stageTotals: { active: first?.n_active ?? 0, newLead: first?.n_new ?? 0, won: first?.n_won ?? 0, dormant: first?.n_dormant ?? 0 },
    }
  })
}
