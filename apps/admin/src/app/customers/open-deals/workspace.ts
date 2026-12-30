import { currencyExponent } from '@platform/core'
import type { Db } from '@platform/db'
import { loadOwnDealWorkspaceInDb, type OwnDealWorkspace } from '@platform/db-repositories/own-deal-create'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'

export type OpenDealStage = 'NEW' | 'IN_PROGRESS' | 'QUOTED' | 'NEGOTIATING'

export interface DealDisplayDetail {
  readonly id: string
  readonly shortRef: string
  readonly title: string
  readonly stage: OpenDealStage
  readonly buyerName: string | null
  readonly companyName: string | null
  readonly inquirySubject: string | null
  readonly quoteNumber: string | null
  readonly formattedValue: string | null
  readonly nextFollowUpOn: string | null
  readonly expected: { readonly amountMinor: string; readonly currency: string } | null
}

export interface EnrichedDealWorkspace extends OwnDealWorkspace {
  readonly details: Readonly<Record<string, DealDisplayDetail>>
}

function formatExactMinorAmount(amountMinor: string, currency: string): string {
  const places = currencyExponent(currency)
  const digits = amountMinor.padStart(places + 1, '0')
  const whole = digits.slice(0, digits.length - places).replace(/\B(?=(\d{3})+$)/g, ',')
  return `${currency} ${places > 0 ? `${whole}.${digits.slice(-places)}` : whole}`
}

function normalizeOpenStage(raw: string): OpenDealStage {
  if (raw === 'IN_PROGRESS' || raw === 'QUOTED' || raw === 'NEGOTIATING') return raw
  return 'NEW'
}

export function formatDealShortRef(id: string): string {
  return `#${id.replace(/-/g, '').slice(0, 8).toUpperCase()}`
}

export async function queryOwnOpenDealDetails(
  db: Db,
  session: { readonly tenantId: string; readonly userId: string },
  limit = 500,
): Promise<readonly DealDisplayDetail[] | 'forbidden'> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const memberRes = await tx.query<{ id: string }>(
      `SELECT m.id
         FROM membership m
         JOIN tenant t ON t.id = m.tenant_id
        WHERE m.tenant_id = app_tenant_id()
          AND m.user_id = $1::uuid
          AND m.status = 'ACTIVE'
          AND t.status IN ('ACTIVE', 'ONBOARDING')
          AND app_member_can(t.id, 'inquiry.reply', 'write')`,
      [session.userId],
    )
    const member = memberRes.rows[0]
    if (!member) return 'forbidden'

    const safeLimit = Math.min(Math.max(Math.trunc(limit) || 50, 1), 500)
    const { rows } = await tx.query<{
      id: string
      title: string
      stage: string
      amount_minor: string | null
      currency: string | null
      next_follow_up_on: string | null
      buyer_name: string | null
      company_name: string | null
      inquiry_subject: string | null
      quote_number: string | null
    }>(
      `SELECT d.id::text AS id,
              d.title,
              d.stage,
              d.amount_minor::text AS amount_minor,
              d.currency,
              to_char(d.next_follow_up_on::timestamp, 'YYYY-MM-DD') AS next_follow_up_on,
              coalesce(
                nullif(btrim(c.name), ''),
                nullif(btrim(i.buyer_name), ''),
                nullif(btrim(q_c.name), ''),
                c.email::text,
                nullif(btrim(i.buyer_email), ''),
                q_c.email::text
              ) AS buyer_name,
              coalesce(
                nullif(btrim(co.name), ''),
                nullif(btrim(c_co.name), ''),
                nullif(btrim(i.buyer_company), ''),
                nullif(btrim(q_co.name), '')
              ) AS company_name,
              nullif(btrim(i.subject), '') AS inquiry_subject,
              q_latest.number AS quote_number
         FROM deal d
         LEFT JOIN contact c ON c.tenant_id = d.tenant_id AND c.id = d.contact_id
         LEFT JOIN company co ON co.tenant_id = d.tenant_id AND co.id = d.company_id
         LEFT JOIN company c_co ON c_co.tenant_id = c.tenant_id AND c_co.id = c.company_id
         LEFT JOIN LATERAL (
           SELECT iq.buyer_name, iq.buyer_email, iq.buyer_company, iq.subject
             FROM inquiry iq
            WHERE iq.tenant_id = d.tenant_id
              AND (
                (d.inquiry_id IS NOT NULL AND iq.id = d.inquiry_id)
                OR (d.inquiry_id IS NULL AND d.contact_id IS NOT NULL AND iq.contact_id = d.contact_id)
              )
            ORDER BY (iq.id = d.inquiry_id) DESC, iq.received_at DESC, iq.id DESC
            LIMIT 1
         ) i ON true
         LEFT JOIN LATERAL (
           SELECT q.number, q.contact_id
             FROM quote q
            WHERE q.tenant_id = d.tenant_id
              AND (
                (d.inquiry_id IS NOT NULL AND q.inquiry_id = d.inquiry_id)
                OR (d.contact_id IS NOT NULL AND q.contact_id = d.contact_id)
              )
            ORDER BY (q.number IS NOT NULL) DESC, q.updated_at DESC, q.id DESC
            LIMIT 1
         ) q_latest ON true
         LEFT JOIN contact q_c ON q_c.tenant_id = d.tenant_id AND q_c.id = q_latest.contact_id
         LEFT JOIN company q_co ON q_co.tenant_id = q_c.tenant_id AND q_co.id = q_c.company_id
        WHERE d.tenant_id = app_tenant_id()
          AND d.owner_membership_id = $1::uuid
          AND d.stage NOT IN ('WON', 'LOST')
        ORDER BY d.updated_at DESC, d.id ASC
        LIMIT $2::integer`,
      [member.id, safeLimit],
    )

    return rows.map((row) => ({
      id: row.id,
      shortRef: formatDealShortRef(row.id),
      title: row.title,
      stage: normalizeOpenStage(row.stage),
      buyerName: row.buyer_name,
      companyName: row.company_name,
      inquirySubject: row.inquiry_subject,
      quoteNumber: row.quote_number,
      formattedValue: row.amount_minor !== null && row.currency !== null ? formatExactMinorAmount(row.amount_minor, row.currency) : null,
      nextFollowUpOn: row.next_follow_up_on,
      expected: row.amount_minor !== null && row.currency !== null ? { amountMinor: row.amount_minor, currency: row.currency } : null,
    }))
  })
}

/** Deal names, buyer/company/inquiry/quote summaries, and pickable contacts. null without a database or deal access. */
export async function loadDealWorkspace(session: { tenantId: string; userId: string }, include?: string): Promise<EnrichedDealWorkspace | null> {
  if (!hasConfiguredDatabaseUrl()) return null
  try {
    const db = await getDb()
    const [base, enriched] = await Promise.all([loadOwnDealWorkspaceInDb(db, session.tenantId, session.userId, include), queryOwnOpenDealDetails(db, session)])
    if (!base || enriched === 'forbidden') return null
    const details = Object.fromEntries(enriched.map((item) => [item.id, item]))
    return { ...base, details }
  } catch (error) {
    console.error('customers: deal names unavailable', error)
    return null
  }
}
