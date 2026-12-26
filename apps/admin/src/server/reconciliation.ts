// /finance/reconciliation-exports 与 /quotes/reconciliation 的服务层：全部经 asTenant（行级安全），权限为 payment.reconcile。
// 金额一律整数最小单位字符串。平台不接外部清算账单：externalGatewayConnected 恒为 false，支付机构手续费未知时标 feeUnknown。
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import type { SettlementReportItemInput } from '@/app/finance/reconciliation-exports/recon-exports-model'
import type { ReconciliationSnapshotInput, RefundRecordInput } from '@/app/quotes/reconciliation/reconciliation-model'
import { hasExternalPspGatewayCredentials } from '@/server/payment-request-detail-api'
import type { AdminSession } from '@/server/session'

export async function assertReconcileRole(tx: Tx): Promise<{ role: string; canRefund: boolean }> {
  const res = await tx.query<{ role: string | null; allowed: boolean; can_refund: boolean }>(
    `SELECT app_member_role(app_tenant_id(), app_user_id()) AS role,
            app_member_can(app_tenant_id(), 'payment.reconcile', 'write') AS allowed,
            app_member_can(app_tenant_id(), 'refund.create', 'write') AS can_refund
       FROM tenant t
      WHERE t.id = app_tenant_id() AND t.status IN ('ONBOARDING', 'ACTIVE')`,
  )
  const row = res.rows[0]
  if (!row?.allowed || !row.role) throw new AppError('forbidden', 'payment.reconcile required')
  return { role: row.role.toUpperCase(), canRefund: row.can_refund }
}

interface DayRow {
  day: string
  currency: string
  gross_minor: string
  refund_minor: string
  fee_minor: string
  fee_unknown: boolean
  entries: number
}

// One movement per provider transaction (the SETTLED ledger row wins), offline receipts by paid_at, and provider charges or
// refunds that have no ledger row yet. Sandbox money (livemode = false) is never counted.
const DAILY_SQL = `
  WITH ledger AS (
    SELECT DISTINCT ON (le.provider, le.provider_txn_id)
           le.occurred_at AS at, le.currency, le.gross_minor AS amount, le.fee_minor AS fee
      FROM ledger_entry le
      LEFT JOIN payment_request pr ON pr.tenant_id = le.tenant_id AND pr.id = le.payment_request_id
     WHERE le.tenant_id = app_tenant_id() AND pr.livemode IS NOT FALSE
     ORDER BY le.provider, le.provider_txn_id, (le.settlement_status = 'SETTLED') DESC
  ), movement AS (
    SELECT at, currency, amount, fee FROM ledger
    UNION ALL
    SELECT pr.paid_at, pr.currency, pr.amount_minor, CASE WHEN pr.method = 'PSP' THEN NULL ELSE 0 END
      FROM payment_request pr
     WHERE pr.tenant_id = app_tenant_id() AND pr.status IN ('SUCCEEDED', 'REFUNDED', 'DISPUTED')
       AND pr.paid_at IS NOT NULL AND pr.livemode IS NOT FALSE
       AND NOT EXISTS (SELECT 1 FROM ledger_entry le
                        WHERE le.tenant_id = pr.tenant_id AND le.payment_request_id = pr.id AND le.entry_type = 'CHARGE')
    UNION ALL
    SELECT r.succeeded_at, r.currency, -r.amount_minor, NULL
      FROM refund r
      JOIN payment_request pr ON pr.tenant_id = r.tenant_id AND pr.id = r.payment_request_id
     WHERE r.tenant_id = app_tenant_id() AND r.status = 'SUCCEEDED' AND pr.livemode IS NOT FALSE
       AND NOT EXISTS (SELECT 1 FROM ledger_entry le WHERE le.tenant_id = r.tenant_id AND le.refund_id = r.id)
    UNION ALL
    -- Money the merchant recorded as sent back from its own bank.
    SELECT b.returned_on::timestamp AT TIME ZONE 'UTC', b.currency, -b.amount_minor, 0
      FROM bank_return b
     WHERE b.tenant_id = app_tenant_id()
    UNION ALL
    -- A lost dispute takes the money back even when no ledger row recorded it.
    SELECT d.closed_at, d.currency, -d.amount_minor, NULL
      FROM dispute d
      JOIN payment_request pr ON pr.tenant_id = d.tenant_id AND pr.id = d.payment_request_id
     WHERE d.tenant_id = app_tenant_id() AND d.status = 'LOST' AND pr.livemode IS NOT FALSE
       AND NOT EXISTS (SELECT 1 FROM ledger_entry le
                        WHERE le.tenant_id = d.tenant_id AND le.dispute_id = d.id AND le.entry_type = 'DISPUTE')
  )
  SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
         currency,
         coalesce(sum(amount) FILTER (WHERE amount > 0), 0)::text AS gross_minor,
         coalesce(-sum(amount) FILTER (WHERE amount < 0), 0)::text AS refund_minor,
         coalesce(sum(fee), 0)::text AS fee_minor,
         bool_or(fee IS NULL) AS fee_unknown,
         count(*)::int AS entries
    FROM movement
   GROUP BY 1, 2`

function settlementItem(periodType: 'daily' | 'monthly', billingPeriod: string, row: DayRow): SettlementReportItemInput {
  return {
    id: `${periodType}:${billingPeriod}:${row.currency}`,
    periodType,
    billingPeriod,
    currency: row.currency,
    grossMinor: row.gross_minor,
    refundMinor: row.refund_minor,
    feeMinor: row.fee_minor,
    netMinor: (BigInt(row.gross_minor) - BigInt(row.refund_minor) - BigInt(row.fee_minor)).toString(),
    feeUnknown: row.fee_unknown,
    transactionCount: row.entries,
  }
}

const sum = (a: string, b: string) => (BigInt(a) + BigInt(b)).toString()

/** Daily and monthly (UTC) statement rows, newest first. Call inside a transaction that passed assertReconcileRole. */
export async function querySettlementItems(tx: Tx): Promise<SettlementReportItemInput[]> {
  const days = (await tx.query<DayRow>(DAILY_SQL)).rows
  const months = new Map<string, DayRow>()
  for (const d of days) {
    const month = d.day.slice(0, 7)
    const key = `${month}:${d.currency}`
    const m = months.get(key)
    months.set(
      key,
      m
        ? {
            ...m,
            gross_minor: sum(m.gross_minor, d.gross_minor),
            refund_minor: sum(m.refund_minor, d.refund_minor),
            fee_minor: sum(m.fee_minor, d.fee_minor),
            fee_unknown: m.fee_unknown || d.fee_unknown,
            entries: m.entries + d.entries,
          }
        : { ...d, day: month },
    )
  }
  return [...days.map((d) => settlementItem('daily', d.day, d)), ...[...months.values()].map((m) => settlementItem('monthly', m.day, m))].sort(
    (a, b) => b.billingPeriod.localeCompare(a.billingPeriod) || a.currency.localeCompare(b.currency),
  )
}

/** The workspace's own country, for the tax notice. */
export async function readTenantCountry(db: Db, session: AdminSession): Promise<string | null> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ country: string | null }>(`SELECT country FROM tenant WHERE id = app_tenant_id()`)
    return res.rows[0]?.country ?? null
  })
}

/** The exports already generated, so their receipts and files are still there after a reload. */
export async function listSettlementExports(db: Db, session: AdminSession) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertReconcileRole(tx)
    const res = await tx.query<{ metadata: { exportCode: string; rowCount: number; checksumDigest: string; generatedAt: string; csv?: string } }>(
      `SELECT metadata FROM audit_log
        WHERE tenant_id = app_tenant_id() AND action = 'finance.settlement_exported'
        ORDER BY created_at DESC, id
        LIMIT 20`,
    )
    return res.rows.map(({ metadata: m }) => ({
      exportId: m.exportCode,
      rowCount: m.rowCount,
      checksumDigest: m.checksumDigest,
      generatedAt: m.generatedAt,
      // Exports made before the file was kept have a receipt only.
      csv: m.csv ?? null,
    }))
  })
}

const PROVIDER_NAMES: Readonly<Record<string, string>> = { AIRWALLEX: 'Airwallex', PAYPAL: 'PayPal' }
const REFUND_STATUS = { PENDING: 'SUBMITTED', SUCCEEDED: 'SUCCEEDED', FAILED: 'FAILED' } as const

interface TransactionRow {
  id: string
  quote_number: string | null
  method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  provider: string | null
  livemode: boolean | null
  currency: string
  amount_minor: string
  status: string
  occurred_at: Date
  buyer_name: string | null
  refunded_minor: string
  match_id: string | null
  serial: string | null
}

export async function readReconciliationLedger(db: Db, session: AdminSession, sandboxLabel: string): Promise<ReconciliationSnapshotInput> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { role, canRefund } = await assertReconcileRole(tx)
    const psp = await tx.query<{ provider: string }>(
      `SELECT c.provider FROM psp_connection c
        WHERE c.tenant_id = app_tenant_id() AND c.status = 'ACTIVE' AND c.mode = 'LIVE'
          AND EXISTS (SELECT 1 FROM psp_capability k WHERE k.tenant_id = c.tenant_id AND k.psp_connection_id = c.id
                         AND k.capability = 'PAYMENTS' AND k.status = 'ACTIVE')
        ORDER BY c.created_at`,
    )
    // Open offline payments come first so that the row cap can never hide one that still needs matching.
    const rows = await tx.query<TransactionRow>(
      `SELECT pr.id, q.number AS quote_number, pr.method, pr.provider, pr.livemode, pr.currency,
              pr.amount_minor::text AS amount_minor, pr.status, coalesce(pr.paid_at, pr.created_at) AS occurred_at,
              coalesce(inq.buyer_name, ct.name) AS buyer_name,
              ((SELECT coalesce(sum(r.amount_minor), 0) FROM refund r
                 WHERE r.tenant_id = pr.tenant_id AND r.payment_request_id = pr.id AND r.status <> 'FAILED')
               + (SELECT coalesce(sum(b.amount_minor), 0) FROM bank_return b
                   WHERE b.tenant_id = pr.tenant_id AND b.payment_request_id = pr.id))::text AS refunded_minor,
              a.id::text AS match_id,
              coalesce(a.metadata ->> 'bankReference',
                       (SELECT c.payer_reference FROM bank_transfer_claim c
                         WHERE c.tenant_id = pr.tenant_id AND c.payment_request_id = pr.id AND c.status = 'ACCEPTED'
                         ORDER BY c.reviewed_at DESC LIMIT 1)) AS serial
         FROM payment_request pr
         LEFT JOIN quote q ON q.tenant_id = pr.tenant_id AND q.id = pr.quote_id
         LEFT JOIN inquiry inq ON inq.tenant_id = pr.tenant_id AND inq.id = q.inquiry_id
         LEFT JOIN contact ct ON ct.tenant_id = pr.tenant_id AND ct.id = coalesce(q.contact_id, inq.contact_id)
         LEFT JOIN LATERAL (SELECT l.id, l.metadata FROM audit_log l
                             WHERE l.tenant_id = pr.tenant_id AND l.action = 'payment_request.mark_offline' AND l.target_id = pr.id
                             ORDER BY l.created_at DESC LIMIT 1) a ON pr.status <> 'PENDING'
        WHERE pr.tenant_id = app_tenant_id()
          AND (pr.status IN ('SUCCEEDED', 'REFUNDED', 'DISPUTED') OR (pr.status = 'PENDING' AND pr.method <> 'PSP'))
        ORDER BY (pr.status = 'PENDING') DESC, occurred_at DESC, pr.id
        LIMIT 500`,
    )
    const slips = await tx.query<{
      id: string
      payer_reference: string | null
      storage_key: string
      currency: string
      amount_minor: string
      buyer_name: string | null
    }>(
      `SELECT c.id, c.payer_reference, c.slip_storage_key AS storage_key, c.currency, c.amount_minor::text AS amount_minor,
              coalesce(inq.buyer_name, ct.name) AS buyer_name
         FROM bank_transfer_claim c
         JOIN payment_request pr ON pr.tenant_id = c.tenant_id AND pr.id = c.payment_request_id
         LEFT JOIN quote q ON q.tenant_id = pr.tenant_id AND q.id = pr.quote_id
         LEFT JOIN inquiry inq ON inq.tenant_id = pr.tenant_id AND inq.id = q.inquiry_id
         LEFT JOIN contact ct ON ct.tenant_id = pr.tenant_id AND ct.id = coalesce(q.contact_id, inq.contact_id)
        WHERE c.tenant_id = app_tenant_id() AND c.status = 'SUBMITTED' AND pr.status = 'PENDING'
        ORDER BY c.created_at, c.id`,
    )
    const refunds = await tx.query<{
      id: string
      payment_request_id: string
      currency: string
      amount_minor: string
      reason: string
      status: keyof typeof REFUND_STATUS
      provider_refund_id: string | null
      failure_reason: string | null
      created_at: Date
      completed_at: Date | null
    }>(
      `SELECT id, payment_request_id, currency, amount_minor::text AS amount_minor, reason, status, provider_refund_id,
              failure_reason, created_at, coalesce(succeeded_at, failed_at) AS completed_at
         FROM refund
        WHERE tenant_id = app_tenant_id()
        ORDER BY created_at DESC, id
        LIMIT 500`,
    )

    const bankReturns = await tx.query<{
      id: string
      payment_request_id: string
      currency: string
      amount_minor: string
      returned_on: string
      bank_reference: string
      reason: string
    }>(
      `SELECT id, payment_request_id, currency, amount_minor::text AS amount_minor, to_char(returned_on, 'YYYY-MM-DD') AS returned_on,
              bank_reference, reason
         FROM bank_return
        WHERE tenant_id = app_tenant_id()
        ORDER BY created_at DESC, id
        LIMIT 500`,
    )

    // Same rule as the refund service: without gateway credentials nothing can be sent to the provider.
    const provider = psp.rows.find((r) => hasExternalPspGatewayCredentials(r.provider))?.provider
    return {
      pspConnected: Boolean(provider),
      pspProviderName: provider ? (PROVIDER_NAMES[provider] ?? provider) : null,
      actorRole: role as ReconciliationSnapshotInput['actorRole'],
      canInitiateRefund: canRefund,
      transactions: rows.rows.map((r) => {
        const online = r.method === 'PSP'
        const name = r.provider ? (PROVIDER_NAMES[r.provider] ?? r.provider) : null
        return {
          id: r.id,
          paymentRequestId: r.id,
          quoteNumber: r.quote_number,
          occurredAtIso: r.occurred_at.toISOString(),
          currency: r.currency,
          amountMinor: r.amount_minor,
          refundedMinor: r.refunded_minor,
          // An open request is money asked for, not money received.
          ...(r.status === 'PENDING' ? { awaitingPayment: true } : {}),
          payerName: r.buyer_name ?? '-',
          channelSource: online ? 'PSP_ONLINE' : 'OFFLINE_WIRE',
          providerLabel: name && r.livemode === false ? `${name} (${sandboxLabel})` : name,
          matchStatus: online ? 'AUTO_LOCKED' : r.status === 'PENDING' ? 'UNMATCHED' : 'MATCHED',
          manualMatchAllowed: !online && r.status === 'PENDING',
          matchedReceiptId: online ? null : r.match_id,
          matchedVoucherSerial: online ? null : r.serial,
        }
      }),
      pendingSlips: slips.rows.map((s) => ({
        id: s.id,
        voucherSerial: s.payer_reference ?? '',
        // The stored object name, without the random prefix some upload paths add.
        voucherFileName: (s.storage_key.split('/').pop() ?? '').replace(/^(offline-)?[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}-?/i, '') || 'slip',
        payerName: s.buyer_name ?? '-',
        currency: s.currency,
        amountMinor: s.amount_minor,
      })),
      bankReturns: bankReturns.rows.map((r) => ({
        id: r.id,
        paymentRequestId: r.payment_request_id,
        currency: r.currency,
        amountMinor: r.amount_minor,
        returnedOn: r.returned_on,
        bankReference: r.bank_reference,
        reason: r.reason,
      })),
      refunds: refunds.rows.map(
        (r): RefundRecordInput => ({
          id: r.id,
          paymentRequestId: r.payment_request_id,
          currency: r.currency,
          amountMinor: r.amount_minor,
          reason: r.reason,
          status: REFUND_STATUS[r.status],
          providerRef: r.provider_refund_id,
          submittedAtIso: r.created_at.toISOString(),
          completedAtIso: r.completed_at?.toISOString() ?? null,
          failureReason: r.failure_reason,
        }),
      ),
    }
  })
}

/** What a manual match of this payment would record: the chosen slip's amount, or else everything still unpaid. */
export async function readMatchAmount(db: Db, session: AdminSession, paymentRequestId: string, slipId: string | null): Promise<string> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertReconcileRole(tx)
    const res = await tx.query<{ amount_minor: string }>(
      `SELECT coalesce(
                (SELECT c.amount_minor FROM bank_transfer_claim c
                  WHERE c.tenant_id = pr.tenant_id AND c.payment_request_id = pr.id AND c.id = $2::uuid),
                greatest(pr.amount_minor - (SELECT coalesce(sum(c.amount_minor), 0) FROM bank_transfer_claim c
                  WHERE c.tenant_id = pr.tenant_id AND c.payment_request_id = pr.id AND c.status = 'ACCEPTED'), 1)
              )::text AS amount_minor
         FROM payment_request pr
        WHERE pr.tenant_id = app_tenant_id() AND pr.id = $1::uuid`,
      [paymentRequestId, slipId],
    )
    const amount = res.rows[0]?.amount_minor
    if (!amount) throw new AppError('not_found', 'payment request not found')
    return amount
  })
}
