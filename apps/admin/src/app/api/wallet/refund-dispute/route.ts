// A5-17 / A5-18：退款与账单争议工作台聚合只读接口 GET /api/wallet/refund-dispute（直连 wallet/usage_charge/hold，如实返回 pspConnected=false）。
import { MODEL_TASK_CODES } from '@/server/ai-credits'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import {
  canDisputeCharge,
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
  USAGE_CHARGE_REPLY_SQL,
  USAGE_CHARGE_STATE_SQL,
} from '../_shared'

export const dynamic = 'force-dynamic'

export async function GET(_request?: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const mayDispute = canDisputeCharge(await requireActiveWalletMemberRole(tx, session))
      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const currency: SupportedWalletCurrency = snapshot.currency ?? 'USD'
      const divisor = microsPerMinorUnit(currency)

      const pendingRes = await tx.query<{ pending_minor: string | null }>(
        `SELECT COALESCE(SUM(amount_minor), 0)::text AS pending_minor
           FROM topup
          WHERE tenant_id = $1::uuid
            AND status IN ('PENDING', 'REVIEWING')`,
        [session.tenantId],
      )
      const pendingMinor = toBigIntSafe(pendingRes.rows[0]?.pending_minor)

      const chargesRes = await tx.query<{
        id: string
        task_key: string
        budget_scope: string
        currency: SupportedWalletCurrency
        amount_micros: string
        created_at: Date | string
        state: 'SETTLED' | 'DISPUTED' | 'DECLINED' | 'REFUNDED'
        reply: string | null
      }>(
        `SELECT u.id, u.task_key, u.budget_scope, u.currency, u.amount_micros::text AS amount_micros, u.created_at,
                ${USAGE_CHARGE_STATE_SQL} AS state, ${USAGE_CHARGE_REPLY_SQL} AS reply
           FROM usage_charge u
          WHERE u.tenant_id = $1::uuid
          ORDER BY u.created_at DESC
          LIMIT 50`,
        [session.tenantId],
      )

      const holdsRes = await tx.query<{
        id: string
        task_key: string
        budget_scope: string | null
        amount_micros: string
        ceiling_micros: string
        settled_micros: string | null
        status: string
        currency: SupportedWalletCurrency
        authorized: boolean
      }>(
        `SELECT id, task_key, budget_scope, amount_micros::text AS amount_micros, ceiling_micros::text AS ceiling_micros,
                settled_micros::text AS settled_micros, status, currency,
                EXISTS (SELECT 1 FROM audit_log a
                         WHERE a.tenant_id = hold.tenant_id AND a.target_type = 'hold' AND a.target_id = hold.id
                           AND a.action = 'wallet.hold_overage_authorized') AS authorized
           FROM hold
          WHERE tenant_id = $1::uuid
            -- a model call settles or releases its own hold: only an abandoned or already decided one is the merchant's to judge
            AND (task_key <> ALL($2::text[]) OR (status = 'ACTIVE' AND created_at <= now() - interval '15 minutes')
                 OR EXISTS (SELECT 1 FROM audit_log d WHERE d.tenant_id = hold.tenant_id AND d.target_type = 'hold' AND d.target_id = hold.id
                             AND d.action IN ('wallet.hold_released', 'wallet.hold_overage_authorized')))
          ORDER BY created_at DESC
          LIMIT 25`,
        [session.tenantId, MODEL_TASK_CODES],
      )

      return {
        pspConnected: false,
        ledgerConnected: snapshot.walletOpened,
        balance: snapshot.walletOpened
          ? {
              settledBalanceMinor: (toBigIntSafe(snapshot.balanceMicros) / divisor).toString(),
              pendingArrivalMinor: pendingMinor.toString(),
              frozenHoldMinor: (toBigIntSafe(snapshot.heldMicros) / divisor).toString(),
              nonRefundableGrantMinor: (toBigIntSafe(snapshot.nonRefundableGrantMicros) / divisor).toString(),
              availableMinor: (toBigIntSafe(snapshot.availableMicros) / divisor).toString(),
              refundableMinor: (toBigIntSafe(snapshot.refundableMicros) / divisor).toString(),
              sandboxMinor: (toBigIntSafe(snapshot.sandboxMicros) / divisor).toString(),
              currency,
            }
          : null,
        sourceRoutes: [],
        usageCharges: chargesRes.rows.map((c) => {
          const cDiv = microsPerMinorUnit(c.currency)
          return {
            id: toShortWalletCode(c.id, 'USG'),
            title: c.task_key,
            moduleLabel: c.budget_scope,
            settledAt: toIsoString(c.created_at),
            amountMinor: (toBigIntSafe(c.amount_micros) / cDiv).toString(),
            currency: c.currency,
            status: c.state,
            staffReply: c.reply,
            ...(mayDispute ? {} : { canDispute: false }),
          }
        }),
        overageHolds: holdsRes.rows.map((h) => {
          const hDiv = microsPerMinorUnit(h.currency)
          const settledMinor = h.settled_micros === null ? null : (toBigIntSafe(h.settled_micros) / hDiv).toString()
          const amountMinor = (toBigIntSafe(h.amount_micros) / hDiv).toString()
          const ceilingMinor = (toBigIntSafe(h.ceiling_micros) / hDiv).toString()
          const status = h.status === 'RELEASED' ? 'REJECTED_ABORTED' : h.status === 'SETTLED' || h.authorized ? 'AUTHORIZED' : 'PENDING_AUTH'
          return {
            id: toShortWalletCode(h.id, 'HLD'),
            taskTitle: h.task_key,
            scopeLabel: h.budget_scope ?? h.task_key,
            approvedBudgetMinor: amountMinor,
            reservedMinor: amountMinor,
            requestedTotalMinor: ceilingMinor,
            frozenHoldMinor: h.status === 'ACTIVE' ? amountMinor : '0',
            authorizedCeilingMinor: status === 'AUTHORIZED' ? ceilingMinor : null,
            status,
            settledMinor,
            rawStatus: h.status,
            currency: h.currency,
          }
        }),
      }
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
