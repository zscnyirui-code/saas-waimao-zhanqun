// A5-13 / A5-19：预算、自动充值与开票工作台聚合只读接口 GET /api/wallet/budget-invoice（直连 wallet/budget/invoice_profile 与钱包自动充值设置）。
import type { Db } from '@platform/db'
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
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

export async function readWalletBudgetInvoicePayload(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const role = await requireActiveWalletMemberRole(tx, session)
    const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
    const currency: SupportedWalletCurrency | null = snapshot.walletOpened ? snapshot.currency : null
    const divisor = microsPerMinorUnit(currency)

    const walletThresholdRes = snapshot.walletOpened
      ? await tx.query<{ low_balance_threshold_micros: string }>(
          `SELECT low_balance_threshold_micros::text AS low_balance_threshold_micros
             FROM wallet
            WHERE tenant_id = $1::uuid
            LIMIT 1`,
          [session.tenantId],
        )
      : null
    const lowBalanceThresholdMicros = walletThresholdRes?.rows[0]?.low_balance_threshold_micros ?? '0'

    const budgetRes = await tx.query<{
      id: string
      limit_micros: string
      warning_ratio_pct: number
      freeze_100_enabled: boolean
      zero_balance_toast_enabled: boolean
      zero_balance_inbox_enabled: boolean
      updated_at: Date | string
    }>(
      `SELECT id,
              limit_micros::text AS limit_micros,
              COALESCE(warning_ratio_pct, 80) AS warning_ratio_pct,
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

    // Only notices that really are in this member's inbox are called that on the page
    const noticeRes = await tx.query<{ id: string; event_type: string; kind: string | null; created_at: Date | string; unread: boolean }>(
      `SELECT id::text AS id, event_type, payload ->> 'kind' AS kind, created_at, read_at IS NULL AS unread
         FROM notification
        WHERE tenant_id = $1::uuid AND user_id = $2::uuid
          AND (event_type = 'budget.reached' OR (event_type IN ('wallet.empty', 'wallet.low_balance') AND read_at IS NULL))
          AND created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
        ORDER BY created_at DESC
        LIMIT 20`,
      [session.tenantId, session.userId],
    )
    const inbox = noticeRes.rows.map((row) => ({
      id: row.id,
      kind:
        row.event_type === 'wallet.empty'
          ? ('zero_balance' as const)
          : row.event_type === 'wallet.low_balance'
            ? ('low_balance' as const)
            : row.kind === 'budget_warning'
              ? ('budget_warning' as const)
              : ('budget_reached' as const),
      createdAt: toIsoString(row.created_at),
      unread: row.unread,
      inInbox: true,
    }))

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
      // the exact figures, when they are finer than the minor unit the two fields above are rounded to
      ...(snapshot.walletOpened && toBigIntSafe(snapshot.availableMicros) % divisor !== 0n
        ? { availableBalanceMicros: toBigIntSafe(snapshot.availableMicros).toString() }
        : {}),
      ...(snapshot.walletOpened && toBigIntSafe(snapshot.monthlySpendMicros) % divisor !== 0n
        ? { monthUsedMicros: toBigIntSafe(snapshot.monthlySpendMicros).toString() }
        : {}),
      budget: {
        ...(totalBudget ? { id: totalBudget.id, budgetId: totalBudget.id } : {}),
        monthlyCapMinor: totalBudget ? (toBigIntSafe(totalBudget.limit_micros) / divisor).toString() : '0',
        warningRatioPct: totalBudget ? totalBudget.warning_ratio_pct : 80,
        lowBalanceThresholdMinor: (snapshot.walletOpened ? toBigIntSafe(lowBalanceThresholdMicros) / divisor : 0n).toString(),
        hardStopOnCap: totalBudget ? totalBudget.freeze_100_enabled : true,
        zeroBalanceToastEnabled: totalBudget ? totalBudget.zero_balance_toast_enabled : true,
        zeroBalanceInboxEnabled: totalBudget ? totalBudget.zero_balance_inbox_enabled : true,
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
      inAppMessages: inbox.filter((item, index) => inbox.findIndex((other) => other.kind === item.kind) === index),
    }
  })
}

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const db = await getDb()
    const payload = await readWalletBudgetInvoicePayload(db, session)
    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
