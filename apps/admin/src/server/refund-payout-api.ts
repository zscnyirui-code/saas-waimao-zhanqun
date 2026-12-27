// Server side of /payments/refund-payout (ledger #73): stored collections, bank slips and collection accounts, plus the two
// writes the page really offers. The platform never holds money, so there is no payout request and no account edit here.
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { z } from 'zod'
import type { PaymentRefundPayoutSnapshotInput, PaymentRefundReasonCode } from '@/app/payments/refund-payout/refund-payout-model'
import { isValidUuid } from '@/server/api-http'
import { hasTwoFactor } from '@/server/members-audit-pg'
import { markMerchantPaymentRequestOffline } from '@/server/payment-request-detail-api'
import type { AdminSession } from '@/server/session'

const PAGE_ROLES = new Set(['OWNER', 'FINANCE'])
const REASONS = [
  'BUYER_ORDER_CANCELLED',
  'PARTIAL_SHIPMENT_SHORTAGE',
  'QUALITY_CONCESSION',
  'DUPLICATE_REMITTANCE',
] as const satisfies readonly PaymentRefundReasonCode[]
const POSITIVE_MINOR = z.string().regex(/^[1-9][0-9]{0,18}$/)
const CURRENCY = z.string().regex(/^[A-Z]{3}$/)

export const refundRequestSchema = z.strictObject({
  paymentId: z.string().refine(isValidUuid),
  refundMinor: POSITIVE_MINOR,
  currency: CURRENCY,
  reasonCode: z.enum(REASONS),
  note: z.string().trim().max(400).optional(),
  idempotencyKey: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{16,128}$/)
    .optional(),
})

export const reconcileSlipSchema = z.strictObject({
  bankSerialNumber: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_/-]{3,63}$/),
  receivedCurrency: CURRENCY,
  receivedMinor: POSITIVE_MINOR,
  voucherVerified: z.literal(true),
  confirmDuplicate: z.boolean().optional(),
})

async function assertPageRole(tx: Tx): Promise<void> {
  const res = await tx.query<{ role: string | null }>('SELECT app_member_role(app_tenant_id(), app_user_id()) AS role')
  if (!PAGE_ROLES.has(res.rows[0]?.role ?? '')) throw new AppError('forbidden', 'only the owner or finance may manage refunds and settlement')
}

export async function requireRefundPayoutRole(db: Db, session: AdminSession): Promise<void> {
  await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, assertPageRole)
}

const iso = (value: Date | string) => new Date(value).toISOString()

export async function loadRefundPayoutOverview(db: Db, session: AdminSession) {
  const stored = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertPageRole(tx)

    const connection = (
      await tx.query<{ provider: string; mode: 'TEST' | 'LIVE' }>(
        `SELECT provider, mode FROM psp_connection
          WHERE tenant_id = app_tenant_id() AND status = 'ACTIVE'
          ORDER BY (mode = 'LIVE') DESC, created_at LIMIT 1`,
      )
    ).rows[0]

    const payments = await tx.query<{
      id: string
      quote_id: string
      quote_number: string | null
      buyer_name: string | null
      method: string
      provider: string | null
      currency: string
      amount_minor: string
      refunded_minor: string
      pending_minor: string
      settled_at: Date | string
    }>(
      `SELECT pr.id, pr.quote_id, q.number AS quote_number, coalesce(inq.buyer_name, ct.name) AS buyer_name, pr.method, pr.provider,
              pr.currency, pr.amount_minor::text AS amount_minor,
              (coalesce(r.refunded, 0) + (SELECT coalesce(sum(b.amount_minor), 0) FROM bank_return b
                 WHERE b.tenant_id = pr.tenant_id AND b.payment_request_id = pr.id))::text AS refunded_minor, coalesce(r.pending, 0)::text AS pending_minor,
              coalesce(pr.paid_at, pr.status_changed_at) AS settled_at
         FROM payment_request pr
         JOIN quote q ON q.tenant_id = pr.tenant_id AND q.id = pr.quote_id
         LEFT JOIN inquiry inq ON inq.tenant_id = q.tenant_id AND inq.id = q.inquiry_id
         LEFT JOIN contact ct ON ct.tenant_id = q.tenant_id AND ct.id = q.contact_id
         LEFT JOIN LATERAL (
           SELECT sum(f.amount_minor) FILTER (WHERE f.status <> 'FAILED') AS refunded,
                  sum(f.amount_minor) FILTER (WHERE f.status = 'PENDING') AS pending
             FROM refund f
            WHERE f.tenant_id = pr.tenant_id AND f.payment_request_id = pr.id
         ) r ON true
        WHERE pr.tenant_id = app_tenant_id() AND pr.status IN ('SUCCEEDED', 'REFUNDED')
          AND (NOT $1::boolean OR pr.livemode IS NOT FALSE)
        ORDER BY settled_at DESC
        LIMIT 100`,
      [connection?.mode === 'LIVE'],
    )

    const slips = await tx.query<{
      id: string
      payment_request_id: string
      quote_number: string | null
      buyer_name: string | null
      currency: string
      amount_minor: string
      due_minor: string
      payer_reference: string | null
      slip_storage_key: string
      status: 'SUBMITTED' | 'ACCEPTED'
      created_at: Date | string
    }>(
      `SELECT c.id, c.payment_request_id, q.number AS quote_number, coalesce(inq.buyer_name, ct.name) AS buyer_name, c.currency,
              c.amount_minor::text AS amount_minor, c.payer_reference, c.slip_storage_key, c.status, c.created_at,
              CASE WHEN pr.status = 'PENDING' THEN greatest(pr.amount_minor - coalesce(
                (SELECT sum(a.amount_minor) FROM bank_transfer_claim a
                  WHERE a.tenant_id = pr.tenant_id AND a.payment_request_id = pr.id AND a.status = 'ACCEPTED'), 0), 0)
              ELSE 0 END::text AS due_minor
         FROM bank_transfer_claim c
         JOIN payment_request pr ON pr.tenant_id = c.tenant_id AND pr.id = c.payment_request_id
         JOIN quote q ON q.tenant_id = pr.tenant_id AND q.id = pr.quote_id
         LEFT JOIN inquiry inq ON inq.tenant_id = q.tenant_id AND inq.id = q.inquiry_id
         LEFT JOIN contact ct ON ct.tenant_id = q.tenant_id AND ct.id = q.contact_id
        WHERE c.tenant_id = app_tenant_id()
          AND (c.status = 'ACCEPTED' OR (c.status = 'SUBMITTED' AND pr.status = 'PENDING'))
        ORDER BY (c.status = 'SUBMITTED') DESC, c.created_at DESC
        LIMIT 100`,
    )

    // An account past its cooling-off that was never activated is not usable, so it is not listed as if it were.
    const accounts = await tx.query<{
      id: string
      label: string | null
      bank_name: string
      holder_name: string
      currency: string
      account_last4: string
      created_at: Date | string
      cooling_off_until: Date | string
    }>(
      `SELECT id, label, bank_name, holder_name, currency, account_last4, created_at, cooling_off_until
         FROM payout_account
        WHERE tenant_id = app_tenant_id() AND (status = 'ACTIVE' OR (status = 'PENDING' AND cooling_off_until > now()))
        ORDER BY created_at`,
    )
    return { connection, payments: payments.rows, slips: slips.rows, accounts: accounts.rows }
  })

  const { connection } = stored
  const snapshot = {
    pspMode: !connection ? 'UNCONNECTED' : connection.mode === 'LIVE' ? 'PSP_LIVE' : 'PSP_SANDBOX',
    livemode: connection ? connection.mode === 'LIVE' : null,
    pspProviderName: connection?.provider ?? null,
    stepUpEnrolled: await hasTwoFactor(db, session),
    payments: stored.payments.map((p) => {
      const paid = BigInt(p.amount_minor)
      const refunded = BigInt(p.refunded_minor)
      return {
        id: p.id,
        quoteId: p.quote_id,
        quoteNumber: p.quote_number ?? '-',
        buyerName: p.buyer_name ?? '-',
        settlementMethod: p.method === 'PSP' ? ('PSP' as const) : ('BANK_TRANSFER' as const),
        providerLabel: p.provider ?? undefined,
        currency: p.currency,
        paidMinor: p.amount_minor,
        refundedMinor: p.refunded_minor,
        pendingRefundMinor: p.pending_minor,
        status: refunded >= paid ? ('REFUNDED' as const) : refunded > 0n ? ('PARTIALLY_REFUNDED' as const) : ('SUCCEEDED' as const),
        settledAtIso: iso(p.settled_at),
      }
    }),
    bankSlips: stored.slips.map((s) => ({
      id: s.id,
      paymentRequestId: s.payment_request_id,
      quoteNumber: s.quote_number ?? '-',
      payerName: s.buyer_name ?? '-',
      payerBankName: '-',
      expectedCurrency: s.currency,
      expectedAmountMinor: s.amount_minor,
      amountDueMinor: s.due_minor,
      uploadedSlipSerial: s.payer_reference ?? undefined,
      voucherFileName: s.slip_storage_key.split('/').at(-1) ?? '-',
      submittedAtIso: iso(s.created_at),
      status: s.status === 'ACCEPTED' ? ('RECONCILED' as const) : ('PENDING_REVIEW' as const),
    })),
    payoutAccounts: stored.accounts.map((a) => ({
      id: a.id,
      label: a.label ?? a.bank_name,
      bankName: a.bank_name,
      accountHolder: a.holder_name,
      currency: a.currency,
      accountLast4: a.account_last4,
      boundAtIso: iso(a.created_at),
      cooldownUntilIso: iso(a.cooling_off_until),
    })),
    notOffered: ['PAYOUT_ACCOUNT_CHANGE', 'PAYOUT_REQUEST'],
  } satisfies PaymentRefundPayoutSnapshotInput
  return snapshot
}

/**
 * A typed serial that is already on record would count one transfer twice. A selected slip that carries that reference itself
 * is exempt: deposit and balance often quote one invoice number. The workspace lock makes two simultaneous confirmations of one
 * serial see each other (same lock and rule as the reconciliation desk).
 */
async function refuseRecordedSerial(tx: Tx, bankReference: string, slipId: string | undefined): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('bank_serial:' || app_tenant_id()::text, 0))`)
  const recorded = await tx.query(
    `SELECT 1
      WHERE NOT EXISTS (SELECT 1 FROM bank_transfer_claim s
                         WHERE s.tenant_id = app_tenant_id() AND s.id = $2::uuid AND upper(btrim(s.payer_reference)) = $1)
        AND (EXISTS (SELECT 1 FROM bank_transfer_claim
                      WHERE tenant_id = app_tenant_id() AND status IN ('SUBMITTED', 'ACCEPTED') AND upper(btrim(payer_reference)) = $1
                        AND id IS DISTINCT FROM $2::uuid)
          OR EXISTS (SELECT 1 FROM audit_log
                      WHERE tenant_id = app_tenant_id() AND action = 'payment_request.mark_offline' AND metadata ->> 'bankReference' = $1))`,
    [bankReference.trim().toUpperCase(), slipId ?? null],
  )
  if (recorded.rows.length > 0) throw new AppError('conflict', 'serial_recorded')
}

/** Confirms that the money on a buyer's slip arrived: the slip id is turned into its payment request and the figures must match. */
export async function reconcileBankSlip(db: Db, session: AdminSession, slipId: string, input: z.infer<typeof reconcileSlipSchema>) {
  const slip = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertPageRole(tx)
    if (!isValidUuid(slipId)) return undefined
    const res = await tx.query<{ payment_request_id: string; status: string; currency: string; amount_minor: string }>(
      `SELECT payment_request_id, status, currency, amount_minor::text AS amount_minor
         FROM bank_transfer_claim
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
      [slipId],
    )
    return res.rows[0]
  })
  if (!slip) throw new AppError('not_found', 'bank slip not found')
  if (slip.status !== 'SUBMITTED') throw new AppError('conflict', 'bank slip has already been reviewed')
  if (input.receivedCurrency !== slip.currency || input.receivedMinor !== slip.amount_minor) {
    throw new AppError('invalid_input', 'received currency and amount must match the slip')
  }
  const result = await markMerchantPaymentRequestOffline(db, session, slip.payment_request_id, {
    bankReference: input.bankSerialNumber,
    receivedAmountMinor: input.receivedMinor,
    currency: input.receivedCurrency,
    note: 'Bank slip checked against the bank statement',
    slipId,
    serialCheck: refuseRecordedSerial,
    ...(input.confirmDuplicate ? { confirmDuplicate: true } : {}),
  })
  return { reconciliation: { id: result.receiptId }, paymentRequest: result.paymentRequest }
}
