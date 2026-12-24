// I8-01 / I8-04: agency access. Cross-tenant reads and writes go only through the a2_agency_* functions (migration 1162),
// which are keyed on the signed-in user (app_auth) or on the current tenant's member.manage permission (app_user).
import { createHash } from 'node:crypto'
import type { Db } from '@platform/db'
import type { AdminSession } from './session'

export interface AgencyClient {
  readonly link_id: string
  readonly tenant_id: string
  readonly company: string
  readonly slug: string
  readonly agency_name: string
  readonly access_scope: string
  readonly revenue_share_bps: number
  readonly status: 'PENDING' | 'ACTIVE'
  readonly site_status: string | null
}
export interface StatementRow {
  readonly company: string
  readonly currency: string
  readonly basis_micros: number
  readonly revenue_share_bps: number
  readonly share_micros: number
}
export interface SentInvite {
  readonly company: string
  readonly client_email: string
  readonly status: 'SENT' | 'FAILED' | 'APPROVED' | 'DECLINED'
  readonly signed_up: boolean
}
export interface ReceivedInvite {
  readonly id: string
  readonly agency_name: string
  readonly agency_email: string
  readonly access_scope: string
  readonly revenue_share_bps: number
}

/** UTC calendar month, `YYYY-MM`; anything else means the current month */
export function statementMonth(raw: string | undefined | null): { month: string; from: string; to: string } {
  const month = raw && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw) ? raw : new Date().toISOString().slice(0, 7)
  const from = new Date(`${month}-01T00:00:00Z`)
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1))
  return { month, from: from.toISOString(), to: to.toISOString() }
}

export const microsToAmount = (micros: number | string): string => (Number(micros) / 1_000_000).toFixed(6).replace(/(\.\d\d\d*?)0+$/, '$1')

export async function loadStatement(db: Db, userId: string, range: { from: string; to: string }): Promise<StatementRow[]> {
  return db.asAuth(
    { userId },
    async (tx) => (await tx.query<StatementRow & Record<string, unknown>>('SELECT * FROM a2_agency_statement($1, $2)', [range.from, range.to])).rows,
  )
}

export async function loadAgencyWorkspace(db: Db, userId: string, range: { from: string; to: string }) {
  const [base, statement] = await Promise.all([
    db.asAuth({ userId }, async (tx) => ({
      clients: (await tx.query<AgencyClient & Record<string, unknown>>('SELECT * FROM a2_agency_clients()')).rows,
      workspaces: (await tx.query<{ tenant_id: string; company: string; role: string }>('SELECT * FROM a2_my_workspaces()')).rows,
      invites: (await tx.query<SentInvite & Record<string, unknown>>('SELECT * FROM a2_agency_invites_sent()')).rows,
    })),
    loadStatement(db, userId, range),
  ])
  return { ...base, statement }
}

/** Merchant side of /partners: invitations addressed to me, and accepted grants whose member was since removed on /team */
export async function loadMerchantAgency(db: Db, session: AdminSession) {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => ({
    invites: (await tx.query<ReceivedInvite & Record<string, unknown>>('SELECT * FROM a2_agency_invites_for_me()')).rows,
    withoutAccess: (
      await tx.query<{ id: string }>(
        `SELECT l.id FROM partner_agency_link l
           LEFT JOIN membership m ON m.tenant_id = l.tenant_id AND m.id = l.membership_id AND m.status = 'ACTIVE'
          WHERE l.tenant_id = $1::uuid AND l.status = 'ACTIVE' AND m.id IS NULL`,
        [session.tenantId],
      )
    ).rows.map((r) => r.id),
  }))
}

/** Points this sign-in at another workspace; only one the user is an active member of */
export async function openWorkspace(db: Db, userId: string, token: string, tenantId: string): Promise<boolean> {
  return db.asAuth({ userId }, async (tx) => {
    const res = await tx.query(
      `UPDATE session SET active_tenant_id = $3::uuid
        WHERE token_hash = $2 AND user_id = $1::uuid AND app = 'ADMIN' AND revoked_at IS NULL
          AND EXISTS (SELECT 1 FROM membership m WHERE m.user_id = $1::uuid AND m.tenant_id = $3::uuid AND m.status = 'ACTIVE')
        RETURNING id`,
      [userId, createHash('sha256').update(token).digest(), tenantId],
    )
    return res.rows.length > 0
  })
}
