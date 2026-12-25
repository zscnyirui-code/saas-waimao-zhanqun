// A5-17 / A5-18：退款与账单争议工作台聚合只读接口 GET /api/wallet/refund-dispute（直连 wallet/usage_charge/hold，如实返回 pspConnected=false）。
import { currencyExponent } from '@platform/core'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import {
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
} from '../_shared'

export const dynamic = 'force-dynamic'

function microsFactorForCurrency(rawCurrency: string | null | undefined): bigint {
  const upper = String(rawCurrency ?? '')
    .trim()
    .toUpperCase()
  if (/^[A-Z]{3}$/.test(upper)) {
    const exp = currencyExponent(upper)
    if (exp === 0) return 1_000_000n
    if (exp === 3) return 1_000n
    return 10_000n
  }
  return microsPerMinorUnit(upper)
}

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const currency: SupportedWalletCurrency = snapshot.currency ?? 'USD'
      const divisor = microsFactorForCurrency(currency)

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
        disputed: boolean
      }>(
        `SELECT u.id, u.task_key, u.budget_scope, u.currency, u.amount_micros::text AS amount_micros, u.created_at,
                EXISTS (SELECT 1 FROM ticket k
                         WHERE k.tenant_id = u.tenant_id AND k.category = 'BILLING_DISPUTE'
                           AND k.context->>'usageChargeId' = u.id::text) AS disputed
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
        created_at: Date | string
        closed_at: Date | string | null
        latest_audit_action: string | null
        latest_audit_metadata: Record<string, unknown> | null
        latest_audit_at: Date | string | null
      }>(
        `SELECT h.id,
                h.task_key,
                h.budget_scope,
                h.amount_micros::text AS amount_micros,
                h.ceiling_micros::text AS ceiling_micros,
                h.settled_micros::text AS settled_micros,
                h.status,
                h.currency,
                h.created_at,
                h.closed_at,
                al.action AS latest_audit_action,
                al.metadata AS latest_audit_metadata,
                al.created_at AS latest_audit_at
           FROM hold h
           LEFT JOIN LATERAL (
             SELECT a.action, a.metadata, a.created_at
               FROM audit_log a
              WHERE a.tenant_id = h.tenant_id
                AND a.target_type = 'hold'
                AND a.target_id = h.id
                AND a.action IN (
                  'wallet.hold_overage_authorized',
                  'wallet.hold_cap_approved',
                  'wallet.hold_overage_rejected',
                  'wallet.hold_released',
                  'wallet.hold_aborted_released'
                )
              ORDER BY a.created_at DESC
              LIMIT 1
           ) al ON true
          WHERE h.tenant_id = $1::uuid
          ORDER BY h.created_at DESC
          LIMIT 25`,
        [session.tenantId],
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
              currency,
            }
          : null,
        sourceRoutes: [],
        usageCharges: chargesRes.rows.map((c) => {
          const cDiv = microsFactorForCurrency(c.currency)
          return {
            id: toShortWalletCode(c.id, 'USG'),
            title: c.task_key,
            moduleLabel: c.budget_scope,
            settledAt: toIsoString(c.created_at),
            amountMinor: (toBigIntSafe(c.amount_micros) / cDiv).toString(),
            currency: c.currency,
            status: c.disputed ? ('DISPUTED' as const) : ('SETTLED' as const),
          }
        }),
        overageHolds: holdsRes.rows.map((h) => {
          const hDiv = microsFactorForCurrency(h.currency)
          const approvedMinor = toBigIntSafe(h.amount_micros) / hDiv
          const ceilingMinor = toBigIntSafe(h.ceiling_micros) / hDiv
          const settledMinor = h.settled_micros === null ? null : (toBigIntSafe(h.settled_micros) / hDiv).toString()

          const prevCeilingRaw = h.latest_audit_metadata?.previousCeilingMicros
          const prevRequestedMinor = typeof prevCeilingRaw === 'string' && /^\d+$/.test(prevCeilingRaw) ? toBigIntSafe(prevCeilingRaw) / hDiv : null

          const isAuthorizedAudit = h.latest_audit_action === 'wallet.hold_overage_authorized' || h.latest_audit_action === 'wallet.hold_cap_approved'

          let overageStatus: 'PENDING_AUTH' | 'AUTHORIZED' | 'REJECTED_ABORTED' = 'PENDING_AUTH'
          let frozenMinor = approvedMinor
          let authorizedCeilingMinor: string | null = null
          let requestedMinor = ceilingMinor

          if (h.status === 'RELEASED') {
            overageStatus = 'REJECTED_ABORTED'
            frozenMinor = 0n
            if (prevRequestedMinor !== null && prevRequestedMinor > 0n) {
              requestedMinor = prevRequestedMinor
            }
          } else if (h.status === 'SETTLED') {
            overageStatus = 'AUTHORIZED'
            frozenMinor = 0n
            authorizedCeilingMinor = ceilingMinor.toString()
          } else if (isAuthorizedAudit) {
            overageStatus = 'AUTHORIZED'
            authorizedCeilingMinor = ceilingMinor.toString()
            if (prevRequestedMinor !== null && prevRequestedMinor > 0n) {
              requestedMinor = prevRequestedMinor
            }
          }

          return {
            id: toShortWalletCode(h.id, 'HLD'),
            taskTitle: h.task_key || h.budget_scope || 'Metered Task',
            scopeLabel: h.budget_scope ?? h.task_key,
            approvedBudgetMinor: approvedMinor.toString(),
            reservedMinor: approvedMinor.toString(),
            requestedTotalMinor: requestedMinor.toString(),
            frozenHoldMinor: frozenMinor.toString(),
            authorizedCeilingMinor,
            settledMinor,
            status: overageStatus,
            rawStatus: h.status,
            updatedAt: toIsoString(h.closed_at ?? h.latest_audit_at ?? h.created_at),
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
