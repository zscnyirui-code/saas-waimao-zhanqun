// A5-13 / A5-14：单数预算配置接口 GET/PUT /api/wallet/budget（供 wallet/budget-invoice 与 wallet/transfer 工作台调用，持久化月度上限、预警阈值比例、低余额提醒线及止损/提醒开关）。
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { microsPerMinorUnit, requireActiveWalletMemberRole, type SupportedWalletCurrency, toBigIntSafe, toIsoString, WALLET_CURRENCIES } from '../_shared'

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
  monthlyCapMajor: z.string().max(64).optional(),
  warningRatioPct: z.number().int().min(1).max(100).optional(),
  // left out = not chosen here: the stored line stays (the transfer page saves only the cap)
  lowBalanceThresholdMinor: NonNegIntOrString.optional(),
  lowBalanceThresholdMajor: z.string().max(64).optional(),
  hardStopOnCap: z.boolean().optional(),
  zeroBalanceToastEnabled: z.boolean().optional(),
  zeroBalanceInboxEnabled: z.boolean().optional(),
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
          warningRatioPct: 80,
          lowBalanceThresholdMinor: '0',
          hardStopOnCap: true,
          zeroBalanceToastEnabled: true,
          zeroBalanceInboxEnabled: true,
          warning80Enabled: true,
          freeze100Enabled: true,
        }
      }
      const factor = microsPerMinorUnit(wRow.currency)
      const budgetRes = await tx.query<{
        id: string
        limit_micros: string
        warning_ratio_pct: number
        warning_80_enabled: boolean
        freeze_100_enabled: boolean
        zero_balance_toast_enabled: boolean
        zero_balance_inbox_enabled: boolean
        updated_at: Date | string
      }>(
        `SELECT id,
                limit_micros::text AS limit_micros,
                COALESCE(warning_ratio_pct, 80) AS warning_ratio_pct,
                COALESCE(warning_80_enabled, true) AS warning_80_enabled,
                COALESCE(freeze_100_enabled, true) AS freeze_100_enabled,
                COALESCE(zero_balance_toast_enabled, true) AS zero_balance_toast_enabled,
                COALESCE(zero_balance_inbox_enabled, true) AS zero_balance_inbox_enabled,
                updated_at
           FROM budget
          WHERE tenant_id = $1::uuid
            AND scope = 'TOTAL'
            AND period = 'MONTHLY'
          LIMIT 1`,
        [session.tenantId],
      )
      const bRow = budgetRes.rows[0]
      const capMinor = toBigIntSafe(bRow?.limit_micros) / factor
      const thresholdMinor = toBigIntSafe(wRow.low_balance_threshold_micros) / factor
      const freeze100 = bRow?.freeze_100_enabled ?? true
      return {
        ...(bRow ? { budgetId: bRow.id, updatedAt: toIsoString(bRow.updated_at) } : {}),
        walletOpened: true,
        currency: wRow.currency,
        monthlyCapMinor: String(capMinor),
        warningRatioPct: bRow?.warning_ratio_pct ?? 80,
        lowBalanceThresholdMinor: String(thresholdMinor),
        hardStopOnCap: freeze100,
        zeroBalanceToastEnabled: bRow?.zero_balance_toast_enabled ?? true,
        zeroBalanceInboxEnabled: bRow?.zero_balance_inbox_enabled ?? true,
        warning80Enabled: bRow?.warning_80_enabled ?? true,
        freeze100Enabled: freeze100,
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
      const thresholdMicros = body.lowBalanceThresholdMinor === undefined ? null : String(BigInt(body.lowBalanceThresholdMinor) * factor)
      const explicitFreeze = body.hardStopOnCap ?? body.freeze100Enabled
      const insertWarn = body.warning80Enabled ?? true
      const insertFreeze = explicitFreeze ?? true
      const insertRatio = body.warningRatioPct ?? 80
      const insertToast = body.zeroBalanceToastEnabled ?? true
      const insertInbox = body.zeroBalanceInboxEnabled ?? true

      const upserted = await tx.query<{
        id: string
        updated_at: Date | string
        warning_ratio_pct: number
        warning_80_enabled: boolean
        freeze_100_enabled: boolean
        zero_balance_toast_enabled: boolean
        zero_balance_inbox_enabled: boolean
      }>(
        `INSERT INTO budget (
           tenant_id, currency, scope, period, limit_micros,
           warning_80_enabled, freeze_100_enabled, warning_ratio_pct,
           zero_balance_toast_enabled, zero_balance_inbox_enabled, updated_by
         )
         VALUES ($1::uuid, $2, 'TOTAL', 'MONTHLY', $3::bigint, $5::boolean, $6::boolean, $9::integer, $11::boolean, $13::boolean, $4::uuid)
         ON CONFLICT (tenant_id, scope, period)
         DO UPDATE SET limit_micros = EXCLUDED.limit_micros,
                       warning_80_enabled = COALESCE($7::boolean, budget.warning_80_enabled),
                       freeze_100_enabled = COALESCE($8::boolean, budget.freeze_100_enabled),
                       warning_ratio_pct = COALESCE($10::integer, budget.warning_ratio_pct),
                       zero_balance_toast_enabled = COALESCE($12::boolean, budget.zero_balance_toast_enabled),
                       zero_balance_inbox_enabled = COALESCE($14::boolean, budget.zero_balance_inbox_enabled),
                       updated_by = EXCLUDED.updated_by,
                       updated_at = now()
         RETURNING id, updated_at, warning_ratio_pct, warning_80_enabled, freeze_100_enabled, zero_balance_toast_enabled, zero_balance_inbox_enabled`,
        [
          session.tenantId,
          currency,
          monthlyCapMicros,
          session.userId,
          insertWarn,
          insertFreeze,
          body.warning80Enabled ?? null,
          explicitFreeze ?? null,
          insertRatio,
          body.warningRatioPct ?? null,
          insertToast,
          body.zeroBalanceToastEnabled ?? null,
          insertInbox,
          body.zeroBalanceInboxEnabled ?? null,
        ],
      )

      if (thresholdMicros !== null) {
        const before = await tx.query<{ id: string; t: string }>(
          'SELECT id, low_balance_threshold_micros::text AS t FROM wallet WHERE tenant_id = $1::uuid FOR UPDATE',
          [session.tenantId],
        )
        await tx.query(
          `UPDATE wallet
              SET low_balance_threshold_micros = $2::bigint,
                  updated_at = now()
            WHERE tenant_id = $1::uuid`,
          [session.tenantId, thresholdMicros],
        )
        // The record that the merchant chose this line (0 = off): the default is never set over it
        await tx.query(
          `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
           VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.low_balance_set', 'wallet', $3::uuid, $4::jsonb)`,
          [session.tenantId, session.userId, before.rows[0]?.id, JSON.stringify({ currency, oldMicros: before.rows[0]?.t, newMicros: thresholdMicros })],
        )
      }
      const stored = await tx.query<{ t: string }>('SELECT low_balance_threshold_micros::text AS t FROM wallet WHERE tenant_id = $1::uuid', [session.tenantId])

      const row = upserted.rows[0]
      const freeze100 = row?.freeze_100_enabled ?? insertFreeze
      return {
        ...(row ? { budgetId: row.id, updatedAt: toIsoString(row.updated_at) } : {}),
        walletOpened: true,
        currency,
        monthlyCapMinor: String(body.monthlyCapMinor),
        warningRatioPct: row?.warning_ratio_pct ?? insertRatio,
        lowBalanceThresholdMinor: String(BigInt(stored.rows[0]?.t ?? '0') / factor),
        hardStopOnCap: freeze100,
        zeroBalanceToastEnabled: row?.zero_balance_toast_enabled ?? insertToast,
        zeroBalanceInboxEnabled: row?.zero_balance_inbox_enabled ?? insertInbox,
        warning80Enabled: row?.warning_80_enabled ?? insertWarn,
        freeze100Enabled: freeze100,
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
