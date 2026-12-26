// The buyer a member starts a quote for, read from the contact record by id.
import type { Db } from '@platform/db'
import { contactPrivacyAccess } from '@/server/contact-privacy'
import type { AdminSession } from '@/server/session'

export interface QuoteBuyer {
  readonly id: string
  readonly name: string | null
  readonly email: string | null
  readonly company: string | null
  readonly country: string | null
}

export function canCreateQuote(db: Db, session: AdminSession): Promise<boolean> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'quote.create', 'write') AS allowed`)
    return res.rows[0]?.allowed === true
  })
}

/** null unless this member may see the contact: unknown, another workspace's and hidden contacts look the same. */
export function readQuoteBuyer(db: Db, session: AdminSession, contactId: string): Promise<QuoteBuyer | null> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    if ((await contactPrivacyAccess(tx, session, contactId)) !== 'ok') return null
    const res = await tx.query<QuoteBuyer>(
      `SELECT c.id, c.name, c.email, co.name AS company, c.country FROM contact c
         LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
        WHERE c.tenant_id = app_tenant_id() AND c.id = $1::uuid`,
      [contactId],
    )
    return res.rows[0] ?? null
  })
}
