// POST /api/wallet/sandbox-charges: spends a little SANDBOX credit of the signed-in workspace through the normal charge path
// (usage_charge, whose trigger writes the ledger). It never touches paid balance. Repeating a requestId charges once.
import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxAllowed, paymentUnavailable, SANDBOX_TASK_KEY } from '@/server/payment-sandbox'
import { readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole } from '../_shared'

export const dynamic = 'force-dynamic'

const bodySchema = z.strictObject({ requestId: z.uuid(), feature: z.literal('weekly_analytics_report').optional() })
const REPORT_ACTION = 'wallet.sandbox_weekly_report'
const observedMetric = z.object({ observedDays: z.number().int().min(0).max(7), total: z.string().regex(/^\d+$/).nullable() })
const reportSchema = z.object({
  kind: z.literal('weekly_analytics_report'),
  from: z.string(),
  through: z.string(),
  pageviews: observedMetric,
  validInquiries: observedMetric,
})
type WeeklyReport = z.infer<typeof reportSchema>

// The existing weekly analytics archive is the report's source. Missing days are unknown,
// not padded with zero. Only an eligible owner can read the same tenant's active archive.
async function weeklyReport(tx: Tx, tenantId: string): Promise<WeeklyReport> {
  const result = await tx.query<{
    from_day: string
    through_day: string
    pageview_days: number
    pageviews: string | null
    inquiry_days: number
    inquiries: string | null
  }>(
    `WITH bounds AS (SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AS today)
      SELECT to_char(b.today-7,'YYYY-MM-DD') AS from_day, to_char(b.today-1,'YYYY-MM-DD') AS through_day,
             count(d.id) FILTER (WHERE d.metric='PAGEVIEWS')::int AS pageview_days,
             sum(d.value) FILTER (WHERE d.metric='PAGEVIEWS')::text AS pageviews,
             count(d.id) FILTER (WHERE d.metric='VALID_INQUIRIES')::int AS inquiry_days,
             sum(d.value) FILTER (WHERE d.metric='VALID_INQUIRIES')::text AS inquiries
        FROM tenant t CROSS JOIN bounds b
        LEFT JOIN analytics_daily d ON d.tenant_id=t.id AND d.dimension='TOTAL'
          AND d.dimension_value='' AND d.metric IN ('PAGEVIEWS','VALID_INQUIRIES')
          AND d.day>=b.today-7 AND d.day<b.today
       WHERE t.id=$1::uuid AND t.status='ACTIVE'
       GROUP BY b.today`,
    [tenantId],
  )
  const row = result.rows[0]
  if (!row) throw new AppError('forbidden', 'Active workspace required for weekly analytics')
  if (!row.pageview_days && !row.inquiry_days) throw new AppError('validation_failed', 'No archived weekly analytics; no charge')
  return reportSchema.parse({
    kind: 'weekly_analytics_report',
    from: row.from_day,
    through: row.through_day,
    pageviews: { observedDays: row.pageview_days, total: row.pageviews },
    validInquiries: { observedDays: row.inquiry_days, total: row.inquiries },
  })
}

export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = bodySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const db = await getDb()
    const receipt = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      const role = await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      if (!(await paymentSandboxAllowed(tx, session.tenantId))) return 'unavailable'
      if (parsed.data.feature && role !== 'OWNER') throw new AppError('forbidden', 'Owner required for weekly analytics')
      await tx.query('SELECT tenant_id FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])

      const key = `sandbox:${parsed.data.requestId}`
      const find = async () =>
        (
          await tx.query<{ id: string; amount: string; task_key: string }>(
            'SELECT id::text AS id, amount_micros::text AS amount, task_key FROM usage_charge WHERE tenant_id = $1::uuid AND idempotency_key = $2',
            [session.tenantId, key],
          )
        ).rows[0]

      let charge = await find()
      const alreadyCharged = charge !== undefined
      let report: WeeklyReport | undefined
      if (charge) {
        if (charge.task_key !== SANDBOX_TASK_KEY) throw new AppError('conflict', 'Request already belongs to another charge')
        const receipt = (
          await tx.query<{ metadata: unknown }>(
            `SELECT metadata FROM audit_log WHERE tenant_id=$1::uuid AND target_type='usage_charge'
            AND target_id=$2::uuid AND action=$3`,
            [session.tenantId, charge.id, REPORT_ACTION],
          )
        ).rows[0]
        if (Boolean(receipt) !== Boolean(parsed.data.feature)) throw new AppError('conflict', 'Request already used for a different action')
        if (receipt) report = reportSchema.parse(receipt.metadata)
      }
      if (!charge) {
        const before = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
        if (!before.sandboxMicros) throw new AppError('validation_failed', 'No sandbox credit yet')
        if (parsed.data.feature) report = await weeklyReport(tx, session.tenantId)
        // USD 1.30 at the private sandbox price (migration 1178), which no other charge can use
        await tx.query(
          `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, user_id, price_list_id, price_item_id,
                                     quantity, cost_micros, markup_bps, price_micros, fx_rate_id, fx_rate, amount_micros)
           SELECT w.tenant_id, w.currency, $2, 'THIRD_PARTY', $3, $4::uuid, '5a4d0000-0000-4000-8000-000000000001', '5a4d0000-0000-4000-8000-000000000002',
                  1, 1000000, 3000, 1300000, f.id, f.rate, CASE WHEN w.currency = 'USD' THEN 1300000 ELSE ceil(1300000 * f.rate) END
             FROM wallet w
             LEFT JOIN LATERAL (
               SELECT r.id, r.rate FROM fx_rate r WHERE r.quote_currency = w.currency AND r.effective_date <= current_date
                ORDER BY r.effective_date DESC LIMIT 1
             ) f ON true
            WHERE w.tenant_id = $1::uuid AND (w.currency = 'USD' OR f.id IS NOT NULL)`,
          [session.tenantId, key, SANDBOX_TASK_KEY, session.userId],
        )
        charge = await find()
        if (!charge) throw new AppError('precondition_failed', 'No exchange rate for the wallet currency')
        const amount = BigInt(charge.amount)
        if (before.sandboxMicros < amount) {
          throw new AppError('validation_failed', 'Not enough sandbox credit for a test charge')
        }
        // Append-only feature receipt and charge share the same tenant transaction and wallet lock.
        // A failed receipt or insufficient balance rolls back the feature and debit together.
        if (report) {
          await tx.query(
            `INSERT INTO audit_log (tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
              VALUES ($1::uuid,'USER',$2::uuid,$3,'usage_charge',$4::uuid,$5::jsonb)`,
            [session.tenantId, session.userId, REPORT_ACTION, charge.id, JSON.stringify(report)],
          )
        }
      }

      const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      return {
        sandbox: true,
        alreadyCharged,
        currency: wallet.currency,
        chargedMicros: charge.amount,
        availableMicros: String(wallet.availableMicros ?? 0n),
        ...(report ? { feature: report } : {}),
      }
    })
    if (receipt === 'unavailable') return paymentUnavailable()
    return jsonOk(receipt, receipt.alreadyCharged ? 200 : 201)
  } catch (error) {
    // The database refuses to go below zero or to touch paid balance
    if ((error as { code?: unknown } | null)?.code === '23514') return jsonFailure('validation_failed')
    return mapRouteError(error)
  }
}
