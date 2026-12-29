// Real wallet figures for the wallet home page: balance, spend this month, category breakdown, budget cap, and latest ledger entries.

import type { Tx } from '@platform/db'
import {
  canWriteWalletFinance,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
  USAGE_CHARGE_STATE_SQL,
} from '@/app/api/wallet/_shared'
import type { WalletOverview, WalletUsageCategoryId } from '@/components/desktop/ops-wallet-workbench'
import { releaseAbandonedModelCalls } from '@/server/ai-credits'
import { AIRWALLEX_SANDBOX_PROVIDER } from '@/server/airwallex-settle'
import { hasConfiguredDatabaseUrl } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxAllowed, SANDBOX_PROVIDER, SANDBOX_TASK_KEY } from '@/server/payment-sandbox'
import type { AdminSession } from '@/server/session'
import { readTaskPrices } from '@/server/task-price'
import { USAGE_DETAIL_COLUMNS, USAGE_DETAIL_JOINS, type UsageDetailRow, unitPriceLabel } from '@/server/usage-detail'

export function classifyUsageCategory(taskKey: string | null, chargeKind: string | null, budgetScope: string | null): WalletUsageCategoryId {
  const task = (taskKey ?? '').trim().toLowerCase()
  const kind = (chargeKind ?? '').trim().toUpperCase()
  const scope = (budgetScope ?? '').trim().toUpperCase()

  if (kind === 'THIRD_PARTY') {
    if (scope === 'SOCIAL' || task.includes('publish') || task.includes('post') || task.includes('aggregator')) {
      return 'publish'
    }
    return 'messaging'
  }
  if (task.includes('translate') || task.includes('translation')) {
    return 'translation'
  }
  if (task.includes('image') || task.includes('video') || task.includes('media')) {
    return 'media'
  }
  return 'copy'
}

/** Every price of the list in force, as published. Company verification is free, whatever an older list says */
export async function loadPublishedPrices(tx: Tx): Promise<NonNullable<WalletOverview['publishedPrices']>> {
  const res = await tx.query<NonNullable<WalletOverview['publishedPrices']>[number] & Record<string, unknown>>(
    `SELECT code, unit, fee_type AS "feeType", provider, model, data_region AS "dataRegion",
            input_price_per_mtok_micros::text AS "inputMicros", output_price_per_mtok_micros::text AS "outputMicros",
            cached_price_per_mtok_micros::text AS "cachedMicros", unit_price_micros::text AS "unitMicros"
       FROM price_item WHERE price_list_id = a5_price_list_in_effect(now()) AND fee_type IS DISTINCT FROM 'KYB_CHECK' ORDER BY kind, code`,
  )
  return res.rows
}

export async function loadPaymentSandbox(session: AdminSession): Promise<boolean> {
  if (!hasConfiguredDatabaseUrl()) return false
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) => paymentSandboxAllowed(tx, session.tenantId))
}

const LEDGER_ROWS = 50

const toEntry = (r: {
  id: string
  created_at: Date | string
  kind: string
  amount: string
  balance: string
  task_key: string | null
  provider: string | null
}) => ({
  id: r.id,
  at: toIsoString(r.created_at),
  kind: r.kind,
  amountMicros: r.amount,
  balanceMicros: r.balance,
  taskKey: r.task_key,
  sandbox: r.provider === SANDBOX_PROVIDER || r.provider === AIRWALLEX_SANDBOX_PROVIDER || r.task_key === SANDBOX_TASK_KEY,
})

export async function loadWalletOverview(session: AdminSession): Promise<WalletOverview | null> {
  if (!hasConfiguredDatabaseUrl()) return null
  const db = await getDb()
  // Credits still reserved by a crashed model call are given back before the balance is shown
  await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) => releaseAbandonedModelCalls(tx, session.tenantId))
  const taskPrices = await readTaskPrices(db, session)
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const role = await requireActiveWalletMemberRole(tx, session)
    const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
    // Before the first top-up there is no wallet row yet: zeros in USD, the same currency /wallet/topup offers

    // Filtered here, not in the page: an old top-up must not disappear behind newer charges. One extra row says "there is more".
    const ledger = (kind: 'TOPUP' | 'USAGE' | null) =>
      tx.query<{
        id: string
        created_at: Date | string
        kind: string
        amount: string
        balance: string
        task_key: string | null
        provider: string | null
      }>(
        `SELECT l.id::text AS id, l.created_at, l.amount_micros::text AS amount,
                -- money back after a failed refund transfer is named as that, not as an adjustment
                CASE WHEN EXISTS (SELECT 1 FROM wallet_ledger o WHERE o.tenant_id = l.tenant_id AND o.id = l.reverses_entry_id AND o.kind = 'REFUND')
                     THEN 'REFUND_RETURNED' ELSE l.kind END AS kind, l.balance_after_micros::text AS balance, u.task_key, t.provider
           FROM wallet_ledger l
           LEFT JOIN LATERAL (SELECT * FROM usage_charge x WHERE x.tenant_id = l.tenant_id AND (x.id = l.usage_charge_id OR x.hold_id = l.hold_id) LIMIT 1) u ON true
           LEFT JOIN topup t ON t.tenant_id = l.tenant_id AND t.id = l.topup_id
          WHERE l.tenant_id = $1::uuid AND ($2::text IS NULL OR l.kind = $2) ORDER BY l.seq DESC LIMIT ${LEDGER_ROWS + 1}`,
        [session.tenantId, kind],
      )
    // One row per charge for the export, newest first: the columns of the usage ledger
    const exportRows = await tx.query<
      UsageDetailRow & {
        id: string
        at: Date | string
        task_key: string
        currency: string
        amount: string
        balance: string
        model: string | null
        status: string
      }
    >(
      `SELECT u.id::text AS id, u.occurred_at AS at, u.task_key, u.currency, u.amount_micros::text AS amount,
              l.balance_after_micros::text AS balance, p.model, p.input_price_per_mtok_micros::text AS input_price,
              p.output_price_per_mtok_micros::text AS output_price, p.cached_price_per_mtok_micros::text AS cached_price,
              ${USAGE_DETAIL_COLUMNS}, ${USAGE_CHARGE_STATE_SQL} AS status
         FROM usage_charge u
         JOIN wallet_ledger l ON l.tenant_id = u.tenant_id AND l.kind = 'USAGE' AND (l.usage_charge_id = u.id OR l.hold_id = u.hold_id)
         LEFT JOIN price_item p ON p.id = u.price_item_id
         ${USAGE_DETAIL_JOINS}
        WHERE u.tenant_id = $1::uuid AND l.created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
        ORDER BY l.seq DESC, u.occurred_at DESC, u.id`,
      [session.tenantId],
    )
    const [rows, topupRows, chargeRows, monthUsageRows, budgetRes] = await Promise.all([
      ledger(null),
      ledger('TOPUP'),
      ledger('USAGE'),
      tx.query<{
        created_at: Date | string
        task_key: string | null
        charge_kind: string | null
        budget_scope: string | null
        amount_micros: string
      }>(
        `SELECT l.created_at, u.task_key, u.charge_kind, u.budget_scope, (-l.amount_micros)::text AS amount_micros
           FROM wallet_ledger l
           JOIN LATERAL (SELECT * FROM usage_charge x WHERE x.tenant_id = l.tenant_id AND (x.id = l.usage_charge_id OR x.hold_id = l.hold_id) LIMIT 1) u ON true
          WHERE l.tenant_id = $1::uuid
            AND l.kind = 'USAGE'
            AND l.created_at >= (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
            AND NOT EXISTS (
              SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id
            )`,
        [session.tenantId],
      ),
      tx.query<{ limit_micros: string }>(
        `SELECT limit_micros::text AS limit_micros
           FROM budget
          WHERE tenant_id = $1::uuid
            AND scope = 'TOTAL'
            AND period = 'MONTHLY'
          LIMIT 1`,
        [session.tenantId],
      ),
    ])

    const bucketTotals: Record<WalletUsageCategoryId, bigint> = {
      copy: 0n,
      translation: 0n,
      media: 0n,
      publish: 0n,
      messaging: 0n,
    }

    for (const uRow of monthUsageRows.rows) {
      const cat = classifyUsageCategory(uRow.task_key, uRow.charge_kind, uRow.budget_scope)
      bucketTotals[cat] += toBigIntSafe(uRow.amount_micros)
    }

    const capMicros = toBigIntSafe(budgetRes.rows[0]?.limit_micros)

    const line = await tx.query<{ micros: string }>('SELECT low_balance_threshold_micros::text AS micros FROM wallet WHERE tenant_id = $1::uuid', [
      session.tenantId,
    ])

    return {
      // null: no wallet or no line set, so the reminder comes at zero balance only
      lowBalanceLineMicros: toBigIntSafe(line.rows[0]?.micros) > 0n ? String(line.rows[0]?.micros) : null,
      canManageWallet: canWriteWalletFinance(role),
      currency: wallet.currency ?? 'USD',
      // no wallet row yet: the zeros are shown without a currency sign
      unopened: wallet.currency === null || wallet.currency === undefined,
      availableMicros: String(wallet.availableMicros ?? 0n),
      spentMicros: String(wallet.monthlySpendMicros ?? 0n),
      monthlyCapMicros: capMicros > 0n ? String(capMicros) : null,
      autoTopupEnabled: wallet.autoTopupEnabled,
      invoiceCountThisMonth: wallet.invoiceCountThisMonth,
      sandboxMicros: String(wallet.sandboxMicros ?? 0n),
      monthSandboxTopupMicros: (
        await tx.query<{ micros: string }>(
          `SELECT coalesce(sum(l.amount_micros), 0)::text AS micros
             FROM wallet_ledger l JOIN topup t ON t.tenant_id = l.tenant_id AND t.id = l.topup_id
            WHERE l.tenant_id = $1::uuid AND l.kind = 'TOPUP' AND t.provider IN ('sandbox', 'airwallex_sandbox')
              AND l.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`,
          [session.tenantId],
        )
      ).rows[0]?.micros,
      monthUsage: exportRows.rows.map((r) => ({
        reference: toShortWalletCode(r.id, 'USG'),
        at: toIsoString(r.at),
        taskKey: r.task_key,
        model: r.model ?? '',
        inputTokens: r.input_tokens,
        cachedTokens: r.cached_tokens,
        outputTokens: r.output_tokens,
        unitPrice: unitPriceLabel(r),
        fxRate: r.fx_rate ?? '',
        member: r.member_name ?? '',
        status: r.status,
        outcome: r.is_blocked ? 'BLOCKED' : r.is_failed ? 'FAILED' : '',
        amountMicros: r.amount,
        balanceMicros: r.balance,
        sandbox: r.task_key === SANDBOX_TASK_KEY,
      })),
      canExecuteUsage: role !== 'VIEWER',
      taskPrices: taskPrices.map(({ task, price, blocked }) => ({ key: task.key, href: task.href, en: task.en, zh: task.zh, price, blocked })),
      publishedPrices: await loadPublishedPrices(tx),
      categoryMicros: {
        copy: String(bucketTotals.copy),
        translation: String(bucketTotals.translation),
        media: String(bucketTotals.media),
        publish: String(bucketTotals.publish),
        messaging: String(bucketTotals.messaging),
      },
      entries: rows.rows.slice(0, LEDGER_ROWS).map(toEntry),
      topupEntries: topupRows.rows.slice(0, LEDGER_ROWS).map(toEntry),
      chargeEntries: chargeRows.rows.slice(0, LEDGER_ROWS).map(toEntry),
      ledgerCut: { all: rows.rows.length > LEDGER_ROWS, topup: topupRows.rows.length > LEDGER_ROWS, charge: chargeRows.rows.length > LEDGER_ROWS },
    }
  })
}
