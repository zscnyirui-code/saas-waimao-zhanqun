// A5-13 / A5-22：商户预算读写接口 GET/PUT /api/wallet/budgets（直连 budget 表，按钱包币种精确换算 VND 0 位 / 其余 2 位小数）。
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { microsPerMinorUnit, requireActiveWalletMemberRole, toBigIntSafe, toIsoString } from '../_shared'

export const dynamic = 'force-dynamic'

const BudgetUpdateSchema = z.strictObject({
  monthlyTotalCents: z.number().int().min(0).max(1_000_000_000),
  categories: z.strictObject({
    socialMarketingCents: z.number().int().min(0).max(1_000_000_000).default(0),
    inquiryHandlingCents: z.number().int().min(0).max(1_000_000_000).default(0),
    siteSupportCents: z.number().int().min(0).max(1_000_000_000).default(0),
    weeklyReportCents: z.number().int().min(0).max(1_000_000_000).default(0),
  }),
})

type BudgetScope = 'TOTAL' | 'SOCIAL' | 'INQUIRY' | 'SITE_CHAT' | 'WEEKLY_REPORT'

interface BudgetRow {
  scope: BudgetScope
  limit_micros: string
  updated_at: Date | string
}

function serializeBudgetRows(rows: readonly BudgetRow[], walletOpened: boolean, currency: string | null) {
  const factor = microsPerMinorUnit(currency)
  const byScope = new Map<BudgetScope, bigint>()
  let latestUpdatedAt: string | null = null
  for (const row of rows) {
    byScope.set(row.scope, toBigIntSafe(row.limit_micros))
    const iso = toIsoString(row.updated_at)
    if (!latestUpdatedAt || iso > latestUpdatedAt) {
      latestUpdatedAt = iso
    }
  }
  const toMinorNumber = (scope: BudgetScope): number => Number((byScope.get(scope) ?? 0n) / factor)

  return {
    walletOpened,
    currency,
    monthlyTotalCents: toMinorNumber('TOTAL'),
    categories: {
      socialMarketingCents: toMinorNumber('SOCIAL'),
      inquiryHandlingCents: toMinorNumber('INQUIRY'),
      siteSupportCents: toMinorNumber('SITE_CHAT'),
      weeklyReportCents: toMinorNumber('WEEKLY_REPORT'),
    },
    updatedAt: latestUpdatedAt,
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const walletRes = await tx.query<{ currency: string }>(`SELECT currency FROM wallet WHERE tenant_id = $1::uuid LIMIT 1`, [session.tenantId])
      const currency = walletRes.rows[0]?.currency
      if (!currency) {
        return serializeBudgetRows([], false, null)
      }
      const res = await tx.query<BudgetRow>(
        `SELECT scope, limit_micros::text AS limit_micros, updated_at
           FROM budget
          WHERE tenant_id = $1::uuid
            AND period = 'MONTHLY'`,
        [session.tenantId],
      )
      return serializeBudgetRows(res.rows, true, currency)
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}

export async function PUT(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated

    const parsed = BudgetUpdateSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const body = parsed.data
    const db = await getDb()
    const result = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      const walletRes = await tx.query<{ currency: string }>(`SELECT currency FROM wallet WHERE tenant_id = $1::uuid LIMIT 1`, [session.tenantId])
      const currency = walletRes.rows[0]?.currency
      if (!currency) {
        return null
      }

      const factor = microsPerMinorUnit(currency)
      const entries: ReadonlyArray<[BudgetScope, number]> = [
        ['TOTAL', body.monthlyTotalCents],
        ['SOCIAL', body.categories.socialMarketingCents],
        ['INQUIRY', body.categories.inquiryHandlingCents],
        ['SITE_CHAT', body.categories.siteSupportCents],
        ['WEEKLY_REPORT', body.categories.weeklyReportCents],
      ]

      for (const [scope, minor] of entries) {
        const micros = String(BigInt(minor) * factor)
        await tx.query(
          `INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, updated_by)
           VALUES ($1::uuid, $2, $3, 'MONTHLY', $4::bigint, $5::uuid)
           ON CONFLICT (tenant_id, scope, period)
           DO UPDATE SET limit_micros = EXCLUDED.limit_micros,
                         updated_by = EXCLUDED.updated_by,
                         updated_at = now()`,
          [session.tenantId, currency, scope, micros, session.userId],
        )
      }

      const res = await tx.query<BudgetRow>(
        `SELECT scope, limit_micros::text AS limit_micros, updated_at
           FROM budget
          WHERE tenant_id = $1::uuid
            AND period = 'MONTHLY'`,
        [session.tenantId],
      )
      return serializeBudgetRows(res.rows, true, currency)
    })

    if (!result) {
      return jsonFailure('not_found')
    }
    const categoriesTotalCents =
      body.categories.socialMarketingCents + body.categories.inquiryHandlingCents + body.categories.siteSupportCents + body.categories.weeklyReportCents
    const warnings =
      categoriesTotalCents > body.monthlyTotalCents
        ? [{ code: 'categories_exceed_total', monthlyTotalCents: body.monthlyTotalCents, categoriesTotalCents }]
        : []
    return jsonOk({ ...result, warnings })
  } catch (error) {
    return mapRouteError(error)
  }
}
