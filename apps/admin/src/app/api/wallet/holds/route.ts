// A5 / 预算超支冻结列表只读接口 GET /api/wallet/holds（直连 hold 表，严格租户 RLS 与短编码脱敏）。
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireActiveWalletMemberRole, toBigIntSafe, toIsoString, toShortWalletCode } from '../_shared'

export const dynamic = 'force-dynamic'

const MICROS_PER_CENT = 10_000n

interface HoldRow {
  id: string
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
        const estimatedMicros = toBigIntSafe(row.amount_micros)
        const ceilingMicros = toBigIntSafe(row.ceiling_micros)
        const usedMicros = row.settled_micros !== null ? toBigIntSafe(row.settled_micros) : estimatedMicros
        const shortRef = toShortWalletCode(row.id, 'HLD')
        const status = row.status === 'SETTLED' ? 'approved' : row.status === 'RELEASED' ? 'stopped' : 'paused_overrun'
        return {
          id: shortRef,
          holdId: shortRef,
          taskName: row.task_key,
          taskRef: shortRef,
          categoryKey: mapBudgetScopeToCategoryKey(row.budget_scope),
          originalEstimateCents: Number(estimatedMicros / MICROS_PER_CENT),
          actualSpentCents: Number(usedMicros / MICROS_PER_CENT),
          requestedNewCapCents: Number(ceilingMicros / MICROS_PER_CENT),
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
