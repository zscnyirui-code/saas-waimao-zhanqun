import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export type SearchKind = 'inquiry' | 'contact' | 'product' | 'quote'
export interface SearchHit {
  readonly kind: SearchKind
  readonly id: string
  readonly title: string | null
  readonly subtitle: string
}

const PER_KIND = 8

/** Finds the workspace's own records. Each kind follows the same access rule as its list page. */
export async function searchMerchantRecords(db: Db, session: AdminSession, query: string): Promise<readonly SearchHit[]> {
  const like = `%${query.replace(/[\\%_]/g, '\\$&')}%`
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const access = (
      await tx.query<{ inquiries: boolean; products: boolean; quotes: boolean; own_only: boolean; viewer: boolean }>(
        `SELECT app_member_can(t.id, 'inquiry.view', 'read') AS inquiries,
                app_member_can(t.id, 'product.manage', 'read') AS products,
                app_member_can(t.id, 'quote.create', 'read') AS quotes,
                (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only,
                (m.role = 'VIEWER') AS viewer
           FROM membership m JOIN tenant t ON t.id = m.tenant_id
          WHERE t.id = $1::uuid AND m.user_id = $2::uuid AND m.status = 'ACTIVE' AND t.status IN ('ONBOARDING', 'ACTIVE')`,
        [session.tenantId, session.userId],
      )
    ).rows[0]
    if (!access) return []

    const find = async (allowed: boolean, sql: string, params: readonly unknown[]) =>
      allowed ? (await tx.query<SearchHit>(`${sql} LIMIT ${PER_KIND}`, [session.tenantId, like, ...params])).rows : []

    const inquiries = await find(
      access.inquiries,
      `SELECT 'inquiry' AS kind, i.id, coalesce(nullif(btrim(i.subject), ''), left(i.message, 80)) AS title,
              concat_ws(' · ', i.buyer_company, i.buyer_name, btrim(i.buyer_country)) AS subtitle
         FROM inquiry i
        WHERE i.tenant_id = $1 AND NOT i.is_test AND (NOT $3::boolean OR i.assignee_id = $4::uuid)
          AND (i.subject ILIKE $2 OR i.message ILIKE $2 OR i.buyer_name ILIKE $2 OR i.buyer_company ILIKE $2 OR i.receipt_ref ILIKE $2
               OR (NOT $5::boolean AND i.buyer_email ILIKE $2))
        ORDER BY i.received_at DESC, i.id`,
      [access.own_only, session.userId, access.viewer],
    )
    const contacts = await find(
      access.inquiries,
      `SELECT 'contact' AS kind, c.id, coalesce(c.name, co.name) AS title, concat_ws(' · ', co.name, c.job_title, c.country) AS subtitle
         FROM contact c LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
        WHERE c.tenant_id = $1 AND coalesce(c.name, co.name) IS NOT NULL
          AND (NOT $3::boolean OR c.created_by = $4::uuid
               OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id = $4::uuid))
          AND (c.name ILIKE $2 OR co.name ILIKE $2 OR (NOT $5::boolean AND c.email ILIKE $2))
        ORDER BY c.updated_at DESC, c.id`,
      [access.own_only, session.userId, access.viewer],
    )
    const products = await find(
      access.products,
      `SELECT 'product' AS kind, p.id, p.name_zh AS title, concat_ws(' · ', p.sku, p.model_no) AS subtitle
         FROM product p
        WHERE p.tenant_id = $1 AND (p.name_zh ILIKE $2 OR p.sku ILIKE $2 OR p.model_no ILIKE $2 OR p.slug ILIKE $2)
        ORDER BY p.updated_at DESC, p.id`,
      [],
    )
    const quotes = await find(
      access.quotes,
      `SELECT 'quote' AS kind, q.id, q.number AS title,
              concat_ws(' · ', co.name, coalesce(c.name, i.buyer_name), i.buyer_company, q.currency) AS subtitle
         FROM quote q
         LEFT JOIN contact c ON c.tenant_id = q.tenant_id AND c.id = q.contact_id
         LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
         LEFT JOIN inquiry i ON i.tenant_id = q.tenant_id AND i.id = q.inquiry_id
        WHERE q.tenant_id = $1
          AND (q.number ILIKE $2 OR c.name ILIKE $2 OR co.name ILIKE $2 OR i.buyer_name ILIKE $2 OR i.buyer_company ILIKE $2
               OR EXISTS (SELECT 1 FROM quote_line l WHERE l.tenant_id = q.tenant_id AND l.quote_id = q.id AND l.description ILIKE $2))
        ORDER BY q.updated_at DESC, q.id`,
      [],
    )
    return [...inquiries, ...contacts, ...products, ...quotes]
  })
}

export async function readMemberRole(db: Db, session: AdminSession): Promise<string | null> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ role: string }>("SELECT role FROM membership WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND status = 'ACTIVE'", [
      session.tenantId,
      session.userId,
    ])
    return res.rows[0]?.role ?? null
  })
}

/** The name the customer directory is filtered by when a customer result is opened */
export async function readContactFilterName(db: Db, session: AdminSession, contactId: string): Promise<string | null> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ name: string | null }>(
      `SELECT coalesce(c.name, co.name) AS name
         FROM contact c LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
         JOIN membership m ON m.tenant_id = c.tenant_id AND m.user_id = $3::uuid AND m.status = 'ACTIVE'
         JOIN tenant t ON t.id = c.tenant_id
        WHERE c.tenant_id = $1::uuid AND c.id = $2::uuid AND app_member_can(t.id, 'inquiry.view', 'read')
          AND (m.role <> 'SALES' OR NOT t.sales_sees_own_inquiries_only OR c.created_by = m.user_id
               OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id = m.user_id))`,
      [session.tenantId, contactId, session.userId],
    )
    return res.rows[0]?.name ?? null
  })
}
