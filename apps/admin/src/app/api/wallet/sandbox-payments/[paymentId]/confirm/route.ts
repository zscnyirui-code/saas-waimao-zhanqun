// POST /api/wallet/sandbox-payments/[paymentId]/confirm: completes a SANDBOX test payment of the signed-in workspace.
// Safe to repeat: the wallet is credited once per payment (migration 1178). PAYMENT_SANDBOX_ENABLED stays OFF by default.
import { jsonFailure, jsonOk, mapRouteError, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxAllowed, paymentUnavailable } from '@/server/payment-sandbox'
import { fireAndForgetTenantWebhookEvent } from '@/server/tenant-webhooks'
import {
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
} from '../../../_shared'

export const dynamic = 'force-dynamic'

export async function POST(request: Request, context: { params: Promise<{ paymentId: string }> }): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const { paymentId } = await context.params
    if (!/^sbx_[0-9a-f]{32}$/.test(paymentId)) return jsonFailure('not_found')

    const { session } = gated
    const db = await getDb()
    const result = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      if (!(await paymentSandboxAllowed(tx, session.tenantId))) return 'unavailable'
      const res = await tx.query<{ topup_id: string; status: string; credited_at: Date | string | null; newly_credited: boolean }>(
        'SELECT topup_id::text AS topup_id, status, credited_at, newly_credited FROM a5_confirm_sandbox_topup($1)',
        [paymentId],
      )
      const row = res.rows[0]
      if (!row) return null
      const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      return {
        sandbox: true,
        topupId: toShortWalletCode(row.topup_id, 'TOP'),
        status: row.status === 'CREDITED' ? 'succeeded' : 'failed',
        alreadyConfirmed: !row.newly_credited,
        settledAt: row.credited_at ? toIsoString(row.credited_at) : null,
        availableBalanceMinor: String(toBigIntSafe(wallet.availableMicros) / microsPerMinorUnit(wallet.currency)),
      }
    })
    if (result === 'unavailable') return paymentUnavailable()
    if (!result) return jsonFailure('not_found')
    if (!result.alreadyConfirmed && result.status === 'succeeded') {
      fireAndForgetTenantWebhookEvent({
        db,
        session,
        eventType: 'payment.received',
        payload: {
          source: 'WALLET_SANDBOX_TOPUP',
          paymentId,
          topupId: result.topupId,
          status: result.status,
          settledAt: result.settledAt,
        },
      })
    }
    return jsonOk(result)
  } catch (error) {
    return mapRouteError(error)
  }
}
