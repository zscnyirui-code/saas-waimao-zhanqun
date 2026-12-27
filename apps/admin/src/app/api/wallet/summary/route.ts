// A5 / ADM-WALLET-REFUND-INVOICE-API：只读钱包概览接口 GET /api/wallet/summary（未开户返回全 null 严禁伪造 0，已开户返回无损十进制字符串）。
import { airwallexFor, checkPendingTopups } from '@/server/airwallex'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxAllowed } from '@/server/payment-sandbox'
import { canWriteWalletFinance, microsPerMinorUnit, readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole } from '../_shared'

export const dynamic = 'force-dynamic'

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    await checkPendingTopups(db, session)
    const { readOnlyRole, snapshot, sandboxAllowed, gateway, receiving } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const memberRole = await requireActiveWalletMemberRole(tx, session)
      return {
        // Only said when the write routes would refuse: the top-up page then offers no submit buttons
        readOnlyRole: !canWriteWalletFinance(memberRole),
        snapshot: await readWalletFinancialSnapshotInTx(tx, session.tenantId),
        sandboxAllowed: await paymentSandboxAllowed(tx, session.tenantId),
        gateway: await airwallexFor(tx, session.tenantId),
        // The platform's own account, saved by its staff; absent until then
        receiving: await tx.query<Record<string, string>>(
          `SELECT account_name AS "beneficiaryName", bank_name AS "beneficiaryBank", account_number AS "beneficiaryAccount",
                  swift_bic AS "beneficiarySwift", currency AS "beneficiaryCurrency"
             FROM platform_receiving_account`,
        ),
      }
    })

    const account = receiving.rows[0]
    const sandbox = {
      ...(account ? { bankAccountConfigured: true, ...account } : {}),
      ...(sandboxAllowed ? { paymentSandbox: true } : gateway ? { pspConnected: true, ...(gateway.sandbox ? { providerSandbox: true } : {}) } : {}),
      ...(readOnlyRole ? { role: 'viewer' } : {}),
    }
    if (!snapshot.walletOpened) {
      return jsonOk({
        walletOpened: false,
        currency: null,
        balanceMicros: null,
        heldMicros: null,
        availableMicros: null,
        monthlySpendMicros: null,
        nonRefundableGrantMicros: null,
        refundableMicros: null,
        remittanceCode: null,
        autoTopupEnabled: false,
        invoiceCountThisMonth: snapshot.invoiceCountThisMonth,
        ...sandbox,
      })
    }

    const perMinor = microsPerMinorUnit(snapshot.currency ?? 'USD')
    return jsonOk({
      // 水单页按最小货币单位读这三项
      availableMinor: String((snapshot.availableMicros ?? 0n) / perMinor),
      frozenMinor: String((snapshot.heldMicros ?? 0n) / perMinor),
      monthlyUsedMinor: String((snapshot.monthlySpendMicros ?? 0n) / perMinor),
      walletOpened: true,
      ...((snapshot.sandboxMicros ?? 0n) > 0n ? { sandboxMicros: String(snapshot.sandboxMicros) } : {}),
      currency: snapshot.currency,
      balanceMicros: String(snapshot.balanceMicros ?? 0n),
      heldMicros: String(snapshot.heldMicros ?? 0n),
      availableMicros: String(snapshot.availableMicros ?? 0n),
      monthlyUsedMicros: String(snapshot.monthlySpendMicros ?? 0n),
      monthlySpendMicros: String(snapshot.monthlySpendMicros ?? 0n),
      nonRefundableGrantMicros: String(snapshot.nonRefundableGrantMicros ?? 0n),
      refundableMicros: String(snapshot.refundableMicros ?? 0n),
      remittanceCode: snapshot.remittanceCode,
      autoTopupEnabled: snapshot.autoTopupEnabled,
      invoiceCountThisMonth: snapshot.invoiceCountThisMonth,
      ...sandbox,
    })
  } catch (error) {
    return mapRouteError(error)
  }
}
