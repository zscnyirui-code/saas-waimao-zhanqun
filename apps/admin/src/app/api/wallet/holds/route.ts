// A5 / 预算超支冻结列表只读接口 GET /api/wallet/holds（直连 hold 表，按钱包币种精确换算 VND 0 位 / 其余 2 位小数）。
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { microsPerMinorUnit, requireActiveWalletMemberRole, toBigIntSafe, toIsoString, toShortWalletCode } from '../_shared'

export const dynamic = 'force-dynamic'

interface HoldRow {
  id: string
  currency: string
  status: 'ACTIVE' | 'SETTLED' | 'RELEASED'
  amount_micros: string
  ceiling_micros: string
  settled_micros: string | null
  task_key: string
  budget_scope: string | null
  created_at: Date | string
  closed_at: Date | string | null
}

function mapBudgetScopeToCategoryKey(scope: string | null): string {
  switch (scope) {
    case 'SOCIAL':
      return 'socialMarketing'
    case 'INQUIRY':
      return 'inquiryHandling'
    case 'SITE_CHAT':
      return 'siteSupport'
    case 'WEEKLY_REPORT':
      return 'weeklyReport'
    default:
      return 'socialMarketing'
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const items = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const res = await tx.query<HoldRow>(
        `SELECT
           id,
           currency,
           status,
           amount_micros::text AS amount_micros,
           ceiling_micros::text AS ceiling_micros,
           settled_micros::text AS settled_micros,
           task_key,
           budget_scope,
           created_at,
           closed_at
           FROM hold
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 50`,
        [session.tenantId],
      )

      return res.rows.map((row) => {
        const factor = microsPerMinorUnit(row.currency)
        const estimatedMicros = toBigIntSafe(row.amount_micros)
        const ceilingMicros = toBigIntSafe(row.ceiling_micros)
        const settledMinor = row.settled_micros !== null ? Number(toBigIntSafe(row.settled_micros) / factor) : null
        const reservedMinor = Number(estimatedMicros / factor)
        const shortRef = toShortWalletCode(row.id, 'HLD')
        const status = row.status === 'SETTLED' ? 'settled' : row.status === 'RELEASED' ? 'stopped' : 'active'
        return {
          id: shortRef,
          holdId: shortRef,
          currency: row.currency,
          taskName: row.task_key,
          taskRef: shortRef,
          categoryKey: mapBudgetScopeToCategoryKey(row.budget_scope),
          originalEstimateCents: reservedMinor,
          reservedMinor,
          settledMinor,
          actualSpentCents: settledMinor,
          requestedNewCapCents: Number(ceilingMicros / factor),
          rawStatus: row.status,
          status,
          createdAt: toIsoString(row.created_at),
          closedAt: row.closed_at ? toIsoString(row.closed_at) : null,
        }
      })
    })

    return jsonOk({ items, holds: items })
  } catch (error) {
    return mapRouteError(error)
  }
}
