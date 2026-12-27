// A5-13 / A5-19：预算、自动充值与开票工作台聚合只读接口 GET /api/wallet/budget-invoice（直连 wallet/budget/invoice_profile 与钱包自动充值设置）。
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { readPublishedRateVersions } from '@/server/wallet-rates'
import { readAutoTopupState } from '../_auto-topup-state'
import {
  canWriteWalletFinance,
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
} from '../_shared'

export const dynamic = 'force-dynamic'

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const role = await requireActiveWalletMemberRole(tx, session)
      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const currency: SupportedWalletCurrency | null = snapshot.walletOpened ? snapshot.currency : null
      const divisor = microsPerMinorUnit(currency)

      const budgetRes = await tx.query<{ limit_micros: string; updated_at: Date | string }>(
        `SELECT limit_micros::text AS limit_micros, updated_at
           FROM budget
          WHERE tenant_id = $1::uuid
            AND scope = 'TOTAL'
            AND period = 'MONTHLY'
          LIMIT 1`,
        [session.tenantId],
      )
      const totalBudget = budgetRes.rows[0] ?? null

      const invoiceRes = await tx.query<{
        id: string
        legal_name: string
        tax_id: string
        registered_address: string
        billing_email: string
        version: number
        updated_at: Date | string
      }>(
        `SELECT id, legal_name, tax_id, registered_address, billing_email, version, updated_at
           FROM invoice_profile
          WHERE tenant_id = $1::uuid
          LIMIT 1`,
        [session.tenantId],
      )
      const invoiceRow = invoiceRes.rows[0] ?? null

      return {
        apiConnected: true,
        walletOpened: snapshot.walletOpened,
        pspConnected: false,
        providerUnavailable: false,
        // The page offers its write buttons by role: admin reads only
        role: canWriteWalletFinance(role) ? role.toLowerCase() : 'viewer',
        currency,
        availableBalanceMinor: (snapshot.walletOpened ? toBigIntSafe(snapshot.availableMicros) / divisor : 0n).toString(),
        monthUsedMinor: (snapshot.walletOpened ? toBigIntSafe(snapshot.monthlySpendMicros) / divisor : 0n).toString(),
        budget: {
          monthlyCapMinor: totalBudget ? (toBigIntSafe(totalBudget.limit_micros) / divisor).toString() : '0',
          ...(totalBudget ? { updatedAt: toIsoString(totalBudget.updated_at) } : {}),
        },
        autoTopup: await readAutoTopupState(tx, session.tenantId),
        invoiceProfile: invoiceRow
          ? {
              id: invoiceRow.id,
              invoiceProfileId: invoiceRow.id,
              version: `v${invoiceRow.version}`,
              legalName: invoiceRow.legal_name,
              taxId: invoiceRow.tax_id,
              registeredAddress: invoiceRow.registered_address,
              billingEmail: invoiceRow.billing_email,
              updatedAt: toIsoString(invoiceRow.updated_at),
            }
          : undefined,
        rateVersions: await readPublishedRateVersions(tx),
        inAppMessages: [],
      }
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
