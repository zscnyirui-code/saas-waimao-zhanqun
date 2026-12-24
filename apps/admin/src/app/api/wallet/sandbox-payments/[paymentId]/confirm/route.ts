// POST /api/wallet/sandbox-payments/[paymentId]/confirm: completes a SANDBOX test payment of the signed-in workspace.
// Safe to repeat: the wallet is credited once per payment (migration 1166).
import { jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxEnabled } from '@/server/payment-sandbox'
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
    if (!paymentSandboxEnabled()) {
      return Response.json({ code: 'service_unavailable', pspConnected: false }, { status: 503, headers: NO_STORE_HEADERS })
    }
    const { paymentId } = await context.params
    if (!/^sbx_[0-9a-f]{32}$/.test(paymentId)) return jsonFailure('not_found')

    const { session } = gated
    const db = await getDb()
    const result = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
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
    return result ? jsonOk(result) : jsonFailure('not_found')
  } catch (error) {
    return mapRouteError(error)
  }
}
