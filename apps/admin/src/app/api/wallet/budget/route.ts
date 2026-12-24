// A5-13 / A5-14：单数预算配置接口 GET/PUT /api/wallet/budget（供 wallet/budget-invoice 与 wallet/transfer 工作台调用，持久化月度上限及 80%/100% 开关）。
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { microsPerMinorUnit, requireActiveWalletMemberRole, type SupportedWalletCurrency, toBigIntSafe, WALLET_CURRENCIES } from '../_shared'

export const dynamic = 'force-dynamic'

const NonNegIntOrString = z.union([
  z.number().int().min(0).max(1_000_000_000_000),
  z
    .string()
    .regex(/^\d{1,13}$/)
    .transform((v) => Number(v)),
])

const SingularBudgetSchema = z.object({
  currency: z.string().min(3).max(3).optional(),
  monthlyCapMinor: NonNegIntOrString,
  lowBalanceThresholdMinor: NonNegIntOrString.default(0),
  warning80Enabled: z.boolean().optional(),
  freeze100Enabled: z.boolean().optional(),
})

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const walletRes = await tx.query<{ currency: string; low_balance_threshold_micros: string }>(
        `SELECT currency, low_balance_threshold_micros::text AS low_balance_threshold_micros
           FROM wallet
          WHERE tenant_id = $1::uuid
          LIMIT 1`,
        [session.tenantId],
      )
      const wRow = walletRes.rows[0]
      if (!wRow) {
        return {
          walletOpened: false,
          currency: null,
          monthlyCapMinor: '0',
          lowBalanceThresholdMinor: '0',
          warning80Enabled: true,
          freeze100Enabled: true,
        }
      }
      const factor = microsPerMinorUnit(wRow.currency)
      const budgetRes = await tx.query<{
        limit_micros: string
        warning_80_enabled: boolean
        freeze_100_enabled: boolean
      }>(
        `SELECT limit_micros::text AS limit_micros,
                COALESCE(warning_80_enabled, true) AS warning_80_enabled,
                COALESCE(freeze_100_enabled, true) AS freeze_100_enabled
           FROM budget
          WHERE tenant_id = $1::uuid
            AND scope = 'TOTAL'
            AND period = 'MONTHLY'
          LIMIT 1`,
        [session.tenantId],
      )
      const capMinor = toBigIntSafe(budgetRes.rows[0]?.limit_micros) / factor
      const thresholdMinor = toBigIntSafe(wRow.low_balance_threshold_micros) / factor
      return {
        walletOpened: true,
        currency: wRow.currency,
        monthlyCapMinor: String(capMinor),
        lowBalanceThresholdMinor: String(thresholdMinor),
        warning80Enabled: budgetRes.rows[0]?.warning_80_enabled ?? true,
        freeze100Enabled: budgetRes.rows[0]?.freeze_100_enabled ?? true,
      }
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

    const parsed = SingularBudgetSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const body = parsed.data
    const { session } = gated
    const db = await getDb()
    const result = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      let walletRes = await tx.query<{ currency: string }>(`SELECT currency FROM wallet WHERE tenant_id = $1::uuid LIMIT 1`, [session.tenantId])
      let currency = walletRes.rows[0]?.currency
      if (!currency) {
        const candidate = (body.currency ?? 'USD').trim().toUpperCase()
        const targetCurrency: SupportedWalletCurrency = (WALLET_CURRENCIES as readonly string[]).includes(candidate)
          ? (candidate as SupportedWalletCurrency)
          : 'USD'
        walletRes = await tx.query<{ currency: string }>(
          `INSERT INTO wallet (tenant_id, currency, created_by)
           VALUES ($1::uuid, $2, $3::uuid)
           ON CONFLICT (tenant_id) DO NOTHING
           RETURNING currency`,
          [session.tenantId, targetCurrency, session.userId],
        )
        if (!walletRes.rows[0]) {
          walletRes = await tx.query<{ currency: string }>(`SELECT currency FROM wallet WHERE tenant_id = $1::uuid LIMIT 1`, [session.tenantId])
        }
        currency = walletRes.rows[0]?.currency
      }
      if (!currency) return null

      const factor = microsPerMinorUnit(currency)
      const monthlyCapMicros = String(BigInt(body.monthlyCapMinor) * factor)
      const thresholdMicros = String(BigInt(body.lowBalanceThresholdMinor) * factor)
      const insertWarn = body.warning80Enabled ?? true
      const insertFreeze = body.freeze100Enabled ?? true

      const upserted = await tx.query<{ warning_80_enabled: boolean; freeze_100_enabled: boolean }>(
        `INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, warning_80_enabled, freeze_100_enabled, updated_by)
         VALUES ($1::uuid, $2, 'TOTAL', 'MONTHLY', $3::bigint, $5::boolean, $6::boolean, $4::uuid)
         ON CONFLICT (tenant_id, scope, period)
         DO UPDATE SET limit_micros = EXCLUDED.limit_micros,
                       warning_80_enabled = COALESCE($7::boolean, budget.warning_80_enabled),
                       freeze_100_enabled = COALESCE($8::boolean, budget.freeze_100_enabled),
                       updated_by = EXCLUDED.updated_by,
                       updated_at = now()
         RETURNING warning_80_enabled, freeze_100_enabled`,
        [session.tenantId, currency, monthlyCapMicros, session.userId, insertWarn, insertFreeze, body.warning80Enabled ?? null, body.freeze100Enabled ?? null],
      )

      await tx.query(
        `UPDATE wallet
            SET low_balance_threshold_micros = $2::bigint,
                updated_at = now()
          WHERE tenant_id = $1::uuid`,
        [session.tenantId, thresholdMicros],
      )

      return {
        walletOpened: true,
        currency,
        monthlyCapMinor: String(body.monthlyCapMinor),
        lowBalanceThresholdMinor: String(body.lowBalanceThresholdMinor),
        warning80Enabled: upserted.rows[0]?.warning_80_enabled ?? insertWarn,
        freeze100Enabled: upserted.rows[0]?.freeze_100_enabled ?? insertFreeze,
      }
    })

    if (!result) {
      return jsonFailure('not_found')
    }
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
