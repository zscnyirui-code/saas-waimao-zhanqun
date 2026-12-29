// D4-02: a member records their own deal, and reads the names that identify it. Tenant and user come from the authenticated session.
import { AppError, isoDateSchema } from '@platform/core'
import { currencyExponent, fromMajor } from '@platform/core/money'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export interface NewOwnDeal {
  readonly title: string
  readonly contactId: string | null
  readonly followUpOn: string | null
  /** Forecast in major units as typed, for example "1250.50"; stored in the currency's minor units */
  readonly forecast: { readonly amount: string; readonly currency: string } | null
}

export interface OwnDealWorkspace {
  /** Deal id to "title · contact · USD 12,500.50", for the member's own open deals */
  readonly labels: Readonly<Record<string, string>>
  readonly contacts: readonly { readonly id: string; readonly label: string }[]
}

// Digit strings only: a stored bigint amount can be wider than a JavaScript number holds exactly.
function readableAmount(minor: string, currency: string): string {
  const places = currencyExponent(currency)
  const digits = minor.padStart(places + 1, '0')
  const whole = digits.slice(0, digits.length - places).replace(/\B(?=(\d{3})+$)/g, ',')
  return `${currency} ${places ? `${whole}.${digits.slice(-places)}` : whole}`
}

const calendarDay = isoDateSchema.refine((day) => !day.startsWith('0000'))

// The same access as the deal lists: an active member who may answer inquiries. A sales member limited to their own
// inquiries only picks contacts they created or are assigned to, as in search.
async function memberAccess(tx: Tx, userId: string) {
  const { rows } = await tx.query<{ id: string; own_only: boolean }>(
    `SELECT m.id, (m.role = 'SALES' AND t.sales_sees_own_inquiries_only) AS own_only
       FROM membership m JOIN tenant t ON t.id = m.tenant_id
      WHERE m.tenant_id = app_tenant_id() AND m.user_id = $1 AND m.status = 'ACTIVE'
        AND t.status IN ('ACTIVE', 'ONBOARDING') AND app_member_can(t.id, 'inquiry.reply', 'write')`,
    [userId],
  )
  return rows[0] ?? null
}

const VISIBLE_CONTACT = `(NOT $1::boolean OR c.created_by = $2::uuid
  OR EXISTS (SELECT 1 FROM inquiry i WHERE i.tenant_id = c.tenant_id AND i.contact_id = c.id AND i.assignee_id = $2::uuid))`

export async function createOwnDealInDb(db: Db, tenantId: string, userId: string, input: NewOwnDeal): Promise<{ readonly id: string }> {
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  const title = input.title.trim()
  if (!title || title.length > 200) throw new AppError('invalid_input', 'title must have 1 to 200 characters')
  const contactId = input.contactId === null ? null : assertUuidInput(input.contactId, 'contactId')
  if (input.followUpOn !== null && !calendarDay.safeParse(input.followUpOn).success) {
    throw new AppError('invalid_input', 'followUpOn must be a real YYYY-MM-DD calendar date')
  }
  const money = input.forecast ? fromMajor(input.forecast.amount, input.forecast.currency) : null
  if (money && money.amount < 0) throw new AppError('invalid_input', 'forecast cannot be negative')

  return db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER' }, async (tx) => {
    const member = await memberAccess(tx, user)
    if (!member) throw new AppError('forbidden', 'deal edit access required')
    let companyId: string | null = null
    if (contactId) {
      const { rows } = await tx.query<{ company_id: string | null }>(
        `SELECT c.company_id FROM contact c WHERE c.tenant_id = app_tenant_id() AND c.id = $3 AND ${VISIBLE_CONTACT}`,
        [member.own_only, user, contactId],
      )
      if (!rows[0]) throw new AppError('not_found', 'contact not found')
      companyId = rows[0].company_id
    }
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO deal (tenant_id, title, contact_id, company_id, next_follow_up_on, amount_minor, currency, owner_membership_id, created_by)
       VALUES (app_tenant_id(), $1, $2, $3, $4::date, $5::bigint, $6, $7, $8) RETURNING id`,
      [title, contactId, companyId, input.followUpOn, money?.amount ?? null, money?.currency ?? null, member.id, user],
    )
    const id = (rows[0] as { id: string }).id
    await tx.query(
      `INSERT INTO audit_log(tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES (app_tenant_id(), 'USER', $1, 'crm.deal_created', 'deal', $2)`,
      [user, id],
    )
    return { id }
  })
}

/** null when the member may not edit deals */
/** `include` is a contact the form is opened for: listed whatever its age, under the same visibility rule. */
export async function loadOwnDealWorkspaceInDb(db: Db, tenantId: string, userId: string, include?: string): Promise<OwnDealWorkspace | null> {
  const wanted = include === undefined ? null : assertUuidInput(include, 'contactId')
  const tenant = assertUuidInput(tenantId, 'tenantId')
  const user = assertUuidInput(userId, 'userId')
  return db.asTenant({ tenantId: tenant, userId: user, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await memberAccess(tx, user)
    if (!member) return null
    const deals = await tx.query<{ id: string; name: string; amount: string | null; currency: string | null }>(
      `SELECT d.id, concat_ws(' · ', d.title, coalesce(c.name, c.email::text)) AS name, d.amount_minor::text AS amount, d.currency
         FROM deal d LEFT JOIN contact c ON c.tenant_id = d.tenant_id AND c.id = d.contact_id
        WHERE d.tenant_id = app_tenant_id() AND d.owner_membership_id = $1 AND d.stage NOT IN ('WON', 'LOST')
        ORDER BY d.updated_at DESC LIMIT 500`,
      [member.id],
    )
    const contacts = await tx.query<{ id: string; label: string }>(
      `SELECT c.id, concat_ws(' · ', coalesce(c.name, c.email::text), co.name) AS label
         FROM contact c LEFT JOIN company co ON co.tenant_id = c.tenant_id AND co.id = c.company_id
        WHERE c.tenant_id = app_tenant_id() AND ${VISIBLE_CONTACT}
        ORDER BY (c.id = $3::uuid) IS TRUE DESC, c.updated_at DESC, c.id LIMIT 200`,
      [member.own_only, user, wanted],
    )
    const labels = deals.rows.map((d) => [d.id, d.amount && d.currency ? `${d.name} · ${readableAmount(d.amount, d.currency)}` : d.name])
    return { labels: Object.fromEntries(labels), contacts: contacts.rows }
  })
}
