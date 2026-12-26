// 运营台 /commissions：代理商分润台账（授权与比例是商户存的，金额按客户钱包实际扣费现算）与员工核对记录。
// 平台不收款、不打款（决策 94）：这里的“核对”只在审计日志里记一条，不改任何钱。

import { createHash } from 'node:crypto'
import type { OpsVerifiedStaff } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'
import type { getOpsDb } from './db'
import { OPS_WRITE_ROLES, OpsWriteError, textField, uuidField } from './ops-finance-write'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

const ACTION = 'agency_commission.review'

export interface AgencyShareRow {
  readonly linkId: string
  readonly tenantName: string
  readonly agencyName: string
  readonly agencyEmail: string
  readonly accessScope: string
  readonly shareBps: number
  readonly status: string
  /** 当月客户钱包扣费与按比例算出的分润（每个币种一行）；授权未生效时为空 */
  readonly amounts: readonly { readonly currency: string; readonly basisMicros: string; readonly shareMicros: string }[]
  readonly review: { readonly atIso: string; readonly by: string; readonly note: string } | null
}

export function parseMonth(value: unknown, now = new Date()): string {
  return typeof value === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(value) ? value : now.toISOString().slice(0, 7)
}

function monthRange(month: string): [string, string] {
  const [y, m] = month.split('-').map(Number) as [number, number]
  return [new Date(Date.UTC(y, m - 1, 1)).toISOString(), new Date(Date.UTC(y, m, 1)).toISOString()]
}

/** 同一授权同一月份只有一个审计编号，重复提交落在同一条上。 */
function reviewId(linkId: string, month: string): string {
  const h = createHash('sha256').update(`${ACTION}:${linkId}:${month}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

interface Tx {
  query<R>(sql: string, params?: readonly unknown[]): Promise<{ rows: R[] }>
}

async function readRows(tx: Tx, month: string, tenantIds: readonly string[] | null, linkId: string | null): Promise<AgencyShareRow[]> {
  const [from, to] = monthRange(month)
  const links = await tx.query<{
    id: string
    tenant_name: string
    agency_name: string
    agency_contact_email: string
    access_scope: string
    revenue_share_bps: number
    status: string
    reviewed_at: Date | string | null
    reviewed_by: string | null
    review_note: string | null
  }>(
    `SELECT l.id, coalesce(nullif(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name, l.agency_name, l.agency_contact_email,
            l.access_scope, l.revenue_share_bps, l.status,
            r.created_at AS reviewed_at, u.display_name AS reviewed_by, r.metadata ->> 'note' AS review_note
       FROM partner_agency_link l
       JOIN tenant t ON t.id = l.tenant_id
       LEFT JOIN audit_log r ON r.tenant_id = l.tenant_id AND r.action = $1 AND r.target_id = l.id AND r.metadata ->> 'month' = $2
       LEFT JOIN user_account u ON u.id = r.staff_id
      WHERE ($3::uuid[] IS NULL OR l.tenant_id = ANY($3::uuid[])) AND ($4::uuid IS NULL OR l.id = $4::uuid)
      ORDER BY (l.status = 'ACTIVE') DESC, tenant_name, l.created_at
      LIMIT 500`,
    [ACTION, month, tenantIds, linkId],
  )
  // 与代理商自己看到的账单（a2_agency_statement）同一口径
  const sums = await tx.query<{ id: string; currency: string; basis: string; share: string }>(
    `SELECT l.id, c.currency, sum(c.amount_micros)::text AS basis, (sum(c.amount_micros) * l.revenue_share_bps / 10000)::bigint::text AS share
       FROM partner_agency_link l
       JOIN membership m ON m.id = l.membership_id AND m.status = 'ACTIVE'
       JOIN usage_charge c ON c.tenant_id = l.tenant_id AND c.occurred_at >= greatest($1::timestamptz, l.accepted_at) AND c.occurred_at < $2::timestamptz
        AND c.task_key <> 'sandbox.test_charge'
      WHERE l.status = 'ACTIVE' AND l.id = ANY($3::uuid[])
      GROUP BY l.id, c.currency
      ORDER BY c.currency`,
    [from, to, links.rows.map((r) => r.id)],
  )
  return links.rows.map((r) => ({
    linkId: r.id,
    tenantName: r.tenant_name,
    agencyName: r.agency_name,
    agencyEmail: r.agency_contact_email,
    accessScope: r.access_scope,
    shareBps: Number(r.revenue_share_bps),
    status: r.status,
    amounts: sums.rows.filter((s) => s.id === r.id).map((s) => ({ currency: s.currency, basisMicros: s.basis, shareMicros: s.share })),
    review: r.reviewed_at ? { atIso: new Date(r.reviewed_at).toISOString(), by: r.reviewed_by ?? '', note: r.review_note ?? '' } : null,
  }))
}

export async function listAgencyShares(db: OpsDb, staffId: string, month: string, tenantIds?: readonly string[]): Promise<AgencyShareRow[]> {
  return db.asPlatform({ staffId, reason: '运营台查看代理商分润台账' }, (tx) => readRows(tx, month, tenantIds ?? null, null))
}

export async function recordAgencyShareReview(
  db: OpsDb,
  staff: OpsVerifiedStaff,
  input: { readonly linkId: unknown; readonly month: unknown; readonly note: unknown },
): Promise<'saved' | 'already'> {
  if (!OPS_WRITE_ROLES.has(staff.staffRole)) throw new OpsWriteError('forbidden')
  const linkId = uuidField(input.linkId)
  const month = parseMonth(input.month)
  if (month !== input.month) throw new OpsWriteError('invalid_input')
  const note = textField(input.note)
  return db.asPlatform({ staffId: staff.staffId, reason: note }, async (tx) => {
    const row = (await readRows(tx, month, null, linkId))[0]
    if (!row) throw new OpsWriteError('not_found')
    if (row.status !== 'ACTIVE') throw new OpsWriteError('conflict')
    const inserted = await tx.query(
      `INSERT INTO audit_log (id, tenant_id, actor_type, actor_id, action, target_type, target_id, access_reason, metadata)
       SELECT $1::uuid, l.tenant_id, 'STAFF', $2::uuid, $3, 'partner_agency_link', l.id, $4, $5::jsonb
         FROM partner_agency_link l WHERE l.id = $6::uuid
       ON CONFLICT (id) DO NOTHING
       RETURNING id`,
      [
        reviewId(linkId, month),
        staff.staffId,
        ACTION,
        note,
        JSON.stringify({ month, note, shareBps: row.shareBps, amounts: row.amounts, platformPaid: false }),
        linkId,
      ],
    )
    return inserted.rows.length ? 'saved' : 'already'
  })
}
