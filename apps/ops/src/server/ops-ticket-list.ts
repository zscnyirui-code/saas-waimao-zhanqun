// 运营台支持工单列表：全部状态，按状态筛选、按标题/商户/短号搜索、分页。只读。

import { parseTicketReference } from '@platform/core/ticket-reference'
import { asTenantRefQuery } from '@/app/merchant-ref'
import type { getOpsDb } from '@/server/db'
import { resolveOpsTenantMatchesInDb } from '@/server/ops-tenant-short-ref'
import type { OpsTicketView } from '@/server/ops-ticket'
import { verifyOpsPlatformStaffInDb } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

export const OPS_TICKET_STATUSES: readonly OpsTicketView['status'][] = ['OPEN', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED']
const PAGE_SIZE = 25
const MAX_PAGE = 10_000

export interface OpsTicketListItem {
  readonly id: string
  readonly tenantId: string
  readonly tenantName: string
  readonly subject: string
  readonly status: OpsTicketView['status']
  readonly createdAt: string
}

export interface OpsTicketListQuery {
  readonly status?: OpsTicketView['status']
  readonly q: string
  readonly page: number
}

export function parseOpsTicketListQuery(raw: { status?: string | string[]; q?: string | string[]; page?: string | string[] }): OpsTicketListQuery {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)
  const page = Number(first(raw.page) ?? 1)
  return {
    status: OPS_TICKET_STATUSES.find((s) => s === first(raw.status)),
    q: (first(raw.q) ?? '').trim().slice(0, 100),
    page: Number.isInteger(page) && page > 0 ? Math.min(page, MAX_PAGE) : 1,
  }
}

export async function listOpsTicketsFromDb(
  db: OpsDb,
  input: OpsTicketListQuery & { readonly staffId: string; readonly email?: string; readonly tenantIds?: readonly string[] },
): Promise<{ readonly items: readonly OpsTicketListItem[]; readonly hasMore: boolean }> {
  const reason = '运营台查看支持工单列表'
  const staff = await verifyOpsPlatformStaffInDb(db, { staffId: input.staffId, email: input.email, reason })
  const like = input.q ? `%${input.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null
  // TKT- 加工单 id 后 6 位；以前发出去的几种写法和完整单号也认
  const reference = parseTicketReference(input.q)
  // the codes a merchant reads out: the workspace code (TNT-, WSP- or ORG-) or the bank transfer code
  const code = asTenantRefQuery(input.q)
  const byWorkspaceCode = /^TNT-[A-Z0-9]{6}$/i.test(code)
    ? await resolveOpsTenantMatchesInDb(db, { staffId: staff.staffId, rawIdentifier: code, reason, qaTenantIds: input.tenantIds })
    : []
  return db.asPlatform({ staffId: staff.staffId, reason }, async (tx) => {
    const found = await tx.query<Record<string, unknown>>(
      `SELECT t.id, t.tenant_id, coalesce(nullif(tn.display_name_zh, ''), tn.legal_name, tn.slug) AS tenant_name, t.subject, t.status, t.created_at
         FROM ticket t
         JOIN tenant tn ON tn.id = t.tenant_id
        WHERE ($1::uuid[] IS NULL OR t.tenant_id = ANY($1::uuid[]))
          AND ($2::text IS NULL OR t.status = $2::text)
          AND ($3::text IS NULL
               OR t.subject ILIKE $3 ESCAPE '\\'
               OR tn.legal_name ILIKE $3 ESCAPE '\\'
               OR tn.display_name_zh ILIKE $3 ESCAPE '\\'
               OR tn.slug ILIKE $3 ESCAPE '\\'
               OR right(replace(t.id::text, '-', ''), length($4::text)) = $4::text
               OR left(t.id::text, 8) = $7::text
               OR t.id::text = lower($8::text)
               OR t.tenant_id = ANY($9::uuid[])
               OR EXISTS (SELECT 1 FROM wallet w WHERE w.tenant_id = t.tenant_id AND lower(w.remittance_code) = lower($8::text)))
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT $5 OFFSET $6`,
      [
        input.tenantIds ?? null,
        input.status ?? null,
        like,
        reference?.hex ?? null,
        PAGE_SIZE + 1,
        (input.page - 1) * PAGE_SIZE,
        reference?.firstEight ?? null,
        input.q || null,
        byWorkspaceCode,
      ],
    )
    return {
      hasMore: found.rows.length > PAGE_SIZE,
      items: found.rows.slice(0, PAGE_SIZE).map((row) => ({
        id: String(row.id),
        tenantId: String(row.tenant_id),
        tenantName: String(row.tenant_name),
        subject: String(row.subject),
        status: row.status as OpsTicketView['status'],
        createdAt: new Date(row.created_at as string | Date).toISOString(),
      })),
    }
  })
}
