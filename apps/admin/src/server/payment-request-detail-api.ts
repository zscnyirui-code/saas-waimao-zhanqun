// ADM-PAYMENT-REQUEST-DETAIL-API：收款单详情、水单核销、退款与争议四态（OPEN / SUBMITTED / WON / LOST）真实 PostgreSQL 服务层。
// 严格遵循：
//   1. 全程通过 getDb() + db.asTenant({ ...session, actor: 'MEMBER' }) 执行行级安全（RLS）与租户隔离，跨租户访问一律返回 404；
//   2. 金额全程采用无损整数字符串 + BigInt 最小货币单位运算，数据库侧统一 ::text 读取，严禁 IEEE-754 浮点运算；
//   3. 对未接入外部真实 PSP 网关（B-007）或外发邮件凭据（B-008）的字段与回执诚实返回 null 与 UNCONNECTED_* 标识，绝不伪造外部网关回执或争议胜败裁决。

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { verifyMerchantTotpFactorInDb } from '@platform/db-repositories/merchant-auth-pg'
import { z } from 'zod'
import { formatLocalizedMinorAmount } from '@/app/quotes/payments/[requestId]/payment-request-detail-model'
import { shownPaymentLabel } from '@/lib/payment-label'
import { isValidUuid } from '@/server/api-http'
import { totpEnv } from '@/server/auth'
import { paymentCancelledMail, paymentReminderMail } from '@/server/payment-request-mail'
import { isLocalProfile } from '@/server/profile'
import type { AdminSession } from '@/server/session'
import { resendConfig, sendMail, sendMailWithReceipt } from '@/server/verification-mail'
import { screenUpload } from '@/server/virus-scan'
import { sellerNameInTx } from './buyer-seller-name'
import { KEPT, SENT_BACK } from './order-tracking'
import { MAYBE_ACCEPTED, replySenderInTx } from './reply-dispatch'

const POSITIVE_MINOR_RE = /^[1-9][0-9]{0,18}$/
const CURRENCY_CODE_RE = /^[A-Z]{3}$/
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_.:-]{16,128}$/
const STEP_UP_TOTP_RE = /^\d{6}$/
const BANK_REF_RE = /^[A-Za-z0-9][A-Za-z0-9_/-]{3,63}$/
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/

export type ExternalConnectionState = 'CONNECTED' | 'UNCONNECTED_B007' | 'UNCONNECTED_B008'

export interface PaymentRequestUnconnectedFields {
  readonly pspHostedCheckoutUrl: ExternalConnectionState
  readonly pspProviderPaymentId: ExternalConnectionState
  readonly pspRefundGatewayDispatch: ExternalConnectionState
  readonly pspDisputeGatewaySync: ExternalConnectionState
  readonly outboundReminderEmail: ExternalConnectionState
  readonly bankStatementAutoFeed: ExternalConnectionState
}

export interface BankSlipView {
  readonly id: string
  readonly paymentRequestId: string
  readonly source: 'BUYER' | 'MERCHANT'
  readonly status: 'SUBMITTED' | 'ACCEPTED' | 'REJECTED'
  readonly currency: string
  readonly amountMinor: string
  readonly payerReference: string | null
  readonly paidOn: string | null
  readonly slipStorageKey: string
  readonly slipSha256: string
  readonly slipMimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'
  readonly slipSizeBytes: string
  readonly submittedBy: string | null
  readonly reviewedBy: string | null
  readonly reviewedAtIso: string | null
  readonly reviewNote: string | null
  readonly createdAtIso: string
}

export interface RefundRecordView {
  readonly id: string
  readonly paymentRequestId: string
  readonly provider: 'PAYPAL' | 'AIRWALLEX'
  readonly currency: string
  readonly amountMinor: string
  readonly reason: string
  readonly status: 'SUBMITTED' | 'PSP_PROCESSING' | 'SUCCEEDED' | 'FAILED'
  readonly dbStatus: 'PENDING' | 'SUCCEEDED' | 'FAILED'
  readonly providerRef: string | null
  readonly failureReason: string | null
  readonly submittedAtIso: string
  readonly processingAtIso: string | null
  readonly completedAtIso: string | null
  readonly pspDispatchStatus: 'CONNECTED' | 'UNCONNECTED_B007'
}

export interface RefundSummaryView {
  readonly totalAmountMinor: string
  readonly refundedMinor: string
  readonly pendingRefundMinor: string
  readonly refundableMinor: string
}

export interface DisputeChecklistItemView {
  readonly item: 'PROFORMA_INVOICE' | 'COMMUNICATION' | 'DELIVERY_PROOF' | 'OTHER'
  readonly status: 'MISSING' | 'READY'
  readonly ref?: string
  readonly note?: string
}

export type DisputeFourState = 'OPEN' | 'SUBMITTED' | 'WON' | 'LOST'

export interface DisputeRecordView {
  readonly id: string
  readonly paymentRequestId: string
  readonly provider: 'PAYPAL' | 'AIRWALLEX'
  readonly providerDisputeId: string
  readonly currency: string
  readonly amountMinor: string
  readonly reasonCode: string | null
  readonly status: DisputeFourState
  readonly evidenceChecklist: readonly DisputeChecklistItemView[]
  readonly evidenceDueAtIso: string | null
  readonly evidenceSubmittedAtIso: string | null
  readonly submittedBy: string | null
  readonly openedAtIso: string
  readonly closedAtIso: string | null
  readonly pspEvidenceSyncStatus: 'CONNECTED' | 'UNCONNECTED_B007'
}

export interface DisputeSummaryView {
  readonly totalCount: number
  readonly latestStatus: DisputeFourState | null
  readonly countsByStatus: Readonly<Record<DisputeFourState, number>>
  readonly activeDisputedMinor: string
}

export interface LedgerEntryView {
  readonly id: string
  readonly provider: 'PAYPAL' | 'AIRWALLEX'
  readonly entryType: 'CHARGE' | 'REFUND' | 'DISPUTE' | 'DISPUTE_REVERSAL' | 'ADJUSTMENT'
  readonly settlementStatus: 'PENDING' | 'SETTLED'
  readonly providerTxnId: string
  readonly currency: string
  readonly grossMinor: string
  readonly feeMinor: string | null
  readonly netMinor: string | null
  readonly settlementBatchId: string | null
  readonly settledOn: string | null
  readonly source: 'WEBHOOK' | 'RECONCILE' | 'SETTLEMENT_REPORT'
  readonly occurredAtIso: string
}

export interface PaymentRequestEventView {
  readonly id: string
  readonly source: 'PAYMENT_EVENT' | 'AUDIT_LOG'
  readonly type: string
  readonly actorLabel: string | null
  readonly summary: string | null
  readonly occurredAtIso: string
}

export interface PaymentRequestReconciliationView {
  readonly settlementEnvironment: 'PSP_LIVE' | 'PSP_SANDBOX' | 'OFFLINE_MANUAL'
  readonly reconciledBy: string | null
  readonly reconcileNote: string | null
  readonly bankTxnRef: string | null
  readonly paidAtIso: string | null
  readonly acceptedSlipAmountMinor: string
  readonly submittedSlipCount: number
  readonly acceptedSlipCount: number
  readonly rejectedSlipCount: number
  /** Present once money went back: what is still held of this request */
  readonly keptMinor?: string
}

export const createBankSlipSchema = z.strictObject({
  amountMinor: z.string().regex(POSITIVE_MINOR_RE),
  currency: z
    .string()
    .transform((v) => v.trim().toUpperCase())
    .refine((v) => CURRENCY_CODE_RE.test(v))
    .optional(),
  payerReference: z.string().trim().min(1).max(140).nullable().optional(),
  paidOn: z.string().regex(ISO_DATE_RE).nullable().optional(),
  slipStorageKey: z.string().trim().min(1).max(1024).optional(),
  voucherFileName: z.string().trim().min(1).max(255).optional(),
  slipSha256: z.string().regex(SHA256_HEX_RE).optional(),
  slipMimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']).optional(),
  slipSizeBytes: z.union([z.string().regex(/^[1-9][0-9]{0,9}$/), z.number().int().min(1).max(10_485_760)]).optional(),
  reconcile: z.boolean().optional(),
  reconcileNote: z.string().trim().min(1).max(1000).optional(),
  /** With reconcile: the member has seen that the amount is above what is still due */
  confirmOverpayment: z.boolean().optional(),
  /** With reconcile: the member has seen that a matching transfer already counted */
  confirmDuplicate: z.boolean().optional(),
})

export const reviewBankSlipSchema = z.strictObject({
  slipId: z.string().refine(isValidUuid).optional(),
  status: z.enum(['ACCEPTED', 'REJECTED']),
  reviewNote: z.string().trim().min(1).max(1000).nullable().optional(),
  reconcilePayment: z.boolean().optional(),
  /** The member has seen that this request is already paid and the slip is additional money */
  confirmOverpayment: z.boolean().optional(),
  /** The member has seen that a matching transfer already counted and this is a second one */
  confirmDuplicate: z.boolean().optional(),
})

export const markOfflinePaymentSchema = z.strictObject({
  bankReference: z
    .string()
    .trim()
    .refine((v) => BANK_REF_RE.test(v)),
  receivedAmountMinor: z.string().regex(POSITIVE_MINOR_RE),
  currency: z
    .string()
    .transform((v) => v.trim().toUpperCase())
    .refine((v) => CURRENCY_CODE_RE.test(v))
    .optional(),
  note: z.string().trim().min(1).max(1000),
  slipId: z.string().refine(isValidUuid).optional(),
  /** The member has seen that the typed amount is above what is still due */
  confirmOverpayment: z.boolean().optional(),
  /** The member has seen that this amount may already be booked and says it is a second transfer */
  confirmDuplicate: z.boolean().optional(),
  /** Set by server code only (a JSON body cannot carry a function): runs in the transaction before anything is written. */
  serialCheck: z.custom<(tx: Tx, bankReference: string, slipId: string | undefined) => Promise<void>>((v) => typeof v === 'function').optional(),
})

export const createRefundSchema = z.strictObject({
  transactionId: z.string().trim().min(1).max(128).optional(),
  amountMinor: z.string().regex(POSITIVE_MINOR_RE),
  currency: z
    .string()
    .transform((v) => v.trim().toUpperCase())
    .refine((v) => CURRENCY_CODE_RE.test(v))
    .optional(),
  reason: z.string().trim().min(1).max(500),
  note: z.string().trim().max(500).optional(),
  idempotencyKey: z.string().regex(IDEMPOTENCY_KEY_RE).optional(),
})

export const disputeChecklistItemSchema = z.strictObject({
  item: z.enum(['PROFORMA_INVOICE', 'COMMUNICATION', 'DELIVERY_PROOF', 'OTHER']),
  status: z.enum(['MISSING', 'READY']),
  ref: z.string().trim().min(1).max(200).optional(),
  note: z.string().trim().min(1).max(500).optional(),
})

export const updateDisputeSchema = z.strictObject({
  disputeId: z.string().refine(isValidUuid).optional(),
  checklist: z.array(disputeChecklistItemSchema).min(1).max(20).optional(),
  submit: z.boolean().optional(),
  status: z.enum(['OPEN', 'SUBMITTED', 'WON', 'LOST']).optional(),
})

export const patchPaymentRequestSchema = z.strictObject({
  amountMinor: z.string().regex(POSITIVE_MINOR_RE).optional(),
  expiresAt: z.string().datetime(),
  label: z.string().trim().min(1).max(100).optional(),
  note: z.string().max(500).nullable().optional(),
})

export const cancelPaymentRequestSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500),
})

export const sharePaymentRequestSchema = z.strictObject({
  channel: z.enum(['portal', 'invoice_pack']).optional(),
})

export const remindPaymentRequestSchema = z.strictObject({
  note: z.string().trim().max(500).optional(),
})

export function hasExternalPspGatewayCredentials(provider?: string | null): boolean {
  const airwallexConfigured = Boolean(process.env.AIRWALLEX_CLIENT_ID?.trim() && process.env.AIRWALLEX_API_KEY?.trim())
  const hyperswitchConfigured = Boolean(process.env.HYPERSWITCH_API_KEY?.trim() && process.env.HYPERSWITCH_BASE_URL?.trim())
  const norm = (provider ?? '').trim().toUpperCase()
  if (norm === 'AIRWALLEX') return airwallexConfigured
  if (norm === 'PAYPAL') return hyperswitchConfigured
  return airwallexConfigured || hyperswitchConfigured
}

function hasExternalOutboundEmailCredentials(): boolean {
  // Resend is the only sender implemented.
  return resendConfig() !== null
}

function classifySettlementEnvironment(
  method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK',
  livemode: boolean | null,
): 'PSP_LIVE' | 'PSP_SANDBOX' | 'OFFLINE_MANUAL' {
  if (method === 'PSP') {
    return livemode === true ? 'PSP_LIVE' : 'PSP_SANDBOX'
  }
  return 'OFFLINE_MANUAL'
}

function toIso(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString()
}

function toDateOnly(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' && ISO_DATE_RE.test(value.trim())) return value.trim()
  const parsed = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(parsed.getTime())) return String(value)
  return parsed.toISOString().slice(0, 10)
}

function extractUrlHost(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null
  try {
    return new URL(rawUrl).hostname || null
  } catch {
    return null
  }
}

function computeRfc6238Totp(secretBytes: Buffer, counter: bigint): string {
  const buf = Buffer.alloc(8)
  buf.writeBigUInt64BE(counter, 0)
  const digest = createHmac('sha1', secretBytes).update(buf).digest()
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff)
  return String(binary % 1_000_000).padStart(6, '0')
}

export async function verifyStepUpCodeOrThrow(db: Db, session: AdminSession, rawCode: string | null | undefined): Promise<string> {
  const trimmed = (rawCode ?? '').trim()
  if (!STEP_UP_TOTP_RE.test(trimmed)) {
    throw new AppError('forbidden', 'valid 6-digit step-up verification code is required')
  }
  const factor = db.roles.includes('app_auth')
    ? await db.asAuth({ userId: session.userId }, async (tx) => {
        const res = await tx.query<{ id: string; secret_enc: Buffer | Uint8Array | null }>(
          `SELECT id, secret_enc
             FROM auth_factor
            WHERE user_id = app_user_id()
              AND kind = 'TOTP'
              AND verified_at IS NOT NULL
            LIMIT 1`,
        )
        return res.rows[0]
      })
    : undefined
  if (!factor?.secret_enc?.byteLength) {
    // "Local" is an unset, empty or `local` APP_PROFILE, which the deployed test server uses too: there an account with no
    // factor has nothing to check against and passes. Every other profile refuses it.
    if (isLocalProfile()) return trimmed
    throw new AppError('forbidden', 'step-up MFA factor is not enrolled for this account')
  }

  // Enrollment stores the key encrypted (MTF1 envelope): the sign-in verifier decrypts it, locks out guessing and refuses a reused code.
  const stored = Buffer.from(factor.secret_enc)
  if (stored.subarray(0, 4).toString('latin1') === 'MTF1') {
    const check = await verifyMerchantTotpFactorInDb(db, { userId: session.userId, tenantId: session.tenantId, code: trimmed, env: totpEnv() })
    if (!check.verified) throw new AppError('forbidden', 'step-up TOTP verification failed')
    return trimmed
  }

  // Unencrypted seeds are never written by enrollment; only local fixtures hold them.
  const nowStep = BigInt(Math.floor(Date.now() / 30_000))
  if (!isLocalProfile() || ![nowStep - 1n, nowStep, nowStep + 1n].some((step) => computeRfc6238Totp(stored, step) === trimmed)) {
    throw new AppError('forbidden', 'step-up TOTP verification failed')
  }
  await db.asAuth({ userId: session.userId }, (tx) => tx.query(`UPDATE auth_factor SET last_used_at = now() WHERE id = $1::uuid`, [factor.id]))
  return trimmed
}

interface MemberGuardRow {
  tenant_status: string
  viewer_role: string | null
  allowed: boolean
}

export async function assertTenantPermission(tx: Tx, permission: string, mode: 'read' | 'write'): Promise<{ viewerRole: string }> {
  const res = await tx.query<MemberGuardRow>(
    `SELECT t.status AS tenant_status,
            app_member_role(app_tenant_id(), app_user_id()) AS viewer_role,
            app_member_can(app_tenant_id(), $1, $2) AS allowed
       FROM tenant t
      WHERE t.id = app_tenant_id()`,
    [permission, mode],
  )
  const row = res.rows[0]
  if (!row || !['ONBOARDING', 'ACTIVE'].includes(row.tenant_status) || !row.allowed || !row.viewer_role) {
    throw new AppError('forbidden', `insufficient permission: ${permission} (${mode})`)
  }
  return { viewerRole: row.viewer_role }
}

interface CorePaymentRequestSqlRow {
  kept_minor: string | null
  id: string
  plan_id: string
  quote_id: string
  quote_number: string | null
  quote_sent_at: Date | null
  quote_first_viewed_at: Date | null
  buyer_name: string | null
  buyer_email: string | null
  milestone_seq: number
  milestone_kind: 'SAMPLE_FEE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM'
  label: string
  method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  psp_connection_id: string | null
  provider: 'PAYPAL' | 'AIRWALLEX' | null
  payout_account_id: string | null
  payment_link_id: string | null
  payment_link_url: string | null
  currency: string
  amount_minor: string
  status: 'PENDING' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'REFUNDED' | 'DISPUTED'
  livemode: boolean | null
  expires_at: Date
  allowed_payment_methods: string[]
  note: string | null
  idempotency_key: string
  provider_payment_id: string | null
  checkout_url: string | null
  transfer_reference: string | null
  review_status: 'NOT_REQUIRED' | 'PENDING' | 'APPROVED' | 'REJECTED'
  review_reasons: unknown
  reconciled_by: string | null
  reconcile_note: string | null
  bank_txn_ref: string | null
  paid_at: Date | null
  status_changed_at: Date
  created_at: Date
  psp_conn_status: string | null
  psp_conn_suspended_reason: string | null
  psp_payments_cap_active: boolean
  tenant_has_active_psp: boolean
  sending_paused_at: Date | null
}

const CORE_PAYMENT_REQUEST_QUERY = `
  SELECT pr.id,
         pr.plan_id,
         pr.quote_id,
         q.number AS quote_number,
         q.sent_at AS quote_sent_at,
         q.first_viewed_at AS quote_first_viewed_at,
         coalesce(inq.buyer_name, ct.name) AS buyer_name,
         coalesce(inq.buyer_email, ct.email) AS buyer_email,
         pr.milestone_seq,
         pr.milestone_kind,
         pr.label,
         pr.method,
         pr.psp_connection_id,
         pr.provider,
         pr.payout_account_id,
         pr.payment_link_id,
         pl.url AS payment_link_url,
         pr.currency,
         CASE WHEN pr.status IN ('SUCCEEDED', 'REFUNDED', 'DISPUTED') AND ${SENT_BACK} > 0 THEN ${KEPT} END::text AS kept_minor,
         pr.amount_minor::text AS amount_minor,
         pr.status,
         pr.livemode,
         pr.expires_at,
         pr.allowed_payment_methods,
         pr.note,
         pr.idempotency_key,
         pr.provider_payment_id,
         pr.checkout_url,
         pr.transfer_reference,
         pr.review_status,
         pr.review_reasons,
         pr.reconciled_by,
         pr.reconcile_note,
         pr.bank_txn_ref,
         pr.paid_at,
         pr.status_changed_at,
         pr.created_at,
         pc.status AS psp_conn_status,
         pc.suspended_reason AS psp_conn_suspended_reason,
         coalesce(EXISTS (
           SELECT 1 FROM psp_capability k
            WHERE k.tenant_id = pr.tenant_id
              AND k.psp_connection_id = pr.psp_connection_id
              AND k.capability = 'PAYMENTS'
              AND k.status = 'ACTIVE'
         ), false) AS psp_payments_cap_active,
         EXISTS (
           SELECT 1 FROM psp_connection c
            WHERE c.tenant_id = pr.tenant_id
              AND c.status = 'ACTIVE'
              AND EXISTS (
                SELECT 1 FROM psp_capability ck
                 WHERE ck.tenant_id = c.tenant_id
                   AND ck.psp_connection_id = c.id
                   AND ck.capability = 'PAYMENTS'
                   AND ck.status = 'ACTIVE'
              )
         ) AS tenant_has_active_psp,
         iset.sending_paused_at
    FROM payment_request pr
    LEFT JOIN quote q ON q.tenant_id = pr.tenant_id AND q.id = pr.quote_id
    LEFT JOIN inquiry inq ON inq.tenant_id = pr.tenant_id AND inq.id = q.inquiry_id
    LEFT JOIN contact ct ON ct.tenant_id = pr.tenant_id AND ct.id = coalesce(q.contact_id, inq.contact_id)
    LEFT JOIN payment_link pl ON pl.tenant_id = pr.tenant_id AND pl.id = pr.payment_link_id
    LEFT JOIN psp_connection pc ON pc.tenant_id = pr.tenant_id AND pc.id = pr.psp_connection_id
    LEFT JOIN inquiry_setting iset ON iset.tenant_id = pr.tenant_id
   WHERE pr.tenant_id = app_tenant_id()
     AND pr.id = $1::uuid
`

async function loadCorePaymentRequestOrThrow(tx: Tx, requestId: string): Promise<CorePaymentRequestSqlRow> {
  const res = await tx.query<CorePaymentRequestSqlRow>(CORE_PAYMENT_REQUEST_QUERY, [requestId])
  const row = res.rows[0]
  if (!row) {
    throw new AppError('not_found', 'payment request not found')
  }
  return row
}

function buildChannelHonesty(row: CorePaymentRequestSqlRow) {
  const externalPspConfigured = hasExternalPspGatewayCredentials(row.provider)
  const externalEmailConfigured = hasExternalOutboundEmailCredentials()
  const b008Connected = externalEmailConfigured && row.sending_paused_at === null

  const requestPspActive = row.psp_conn_status === 'ACTIVE' && row.psp_payments_cap_active
  const b007Connected = row.method === 'PSP' ? requestPspActive : row.tenant_has_active_psp

  let b007RestrictionReason: string | null = null
  if (!b007Connected) {
    if (row.method === 'PSP' && row.psp_conn_status === 'SUSPENDED') {
      b007RestrictionReason = row.psp_conn_suspended_reason ?? 'PSP connection is suspended by platform risk control'
    } else if (row.method === 'PSP' && row.psp_conn_status === 'DISCONNECTED') {
      b007RestrictionReason = 'PSP connection has been disconnected'
    } else if (row.method === 'PSP' && !row.psp_payments_cap_active) {
      b007RestrictionReason = 'PSP connection PAYMENTS capability is restricted or inactive'
    } else {
      b007RestrictionReason = 'No active online PSP connection with PAYMENTS capability is configured for this tenant'
    }
  }

  const effectiveCheckoutUrl = row.method === 'PAYMENT_LINK' ? row.payment_link_url : row.checkout_url

  const unconnectedFields: PaymentRequestUnconnectedFields = {
    pspHostedCheckoutUrl: effectiveCheckoutUrl ? 'CONNECTED' : 'UNCONNECTED_B007',
    pspProviderPaymentId: row.provider_payment_id ? 'CONNECTED' : 'UNCONNECTED_B007',
    pspRefundGatewayDispatch: externalPspConfigured ? 'CONNECTED' : 'UNCONNECTED_B007',
    pspDisputeGatewaySync: externalPspConfigured ? 'CONNECTED' : 'UNCONNECTED_B007',
    outboundReminderEmail: b008Connected ? 'CONNECTED' : 'UNCONNECTED_B008',
    bankStatementAutoFeed: row.bank_txn_ref || externalPspConfigured ? 'CONNECTED' : 'UNCONNECTED_B007',
  }

  return {
    b007Connected,
    b007RestrictionReason,
    b008Connected,
    externalPspConfigured,
    effectiveCheckoutUrl,
    unconnectedFields,
  }
}

interface BankSlipSqlRow {
  id: string
  payment_request_id: string
  source: 'BUYER' | 'MERCHANT'
  status: 'SUBMITTED' | 'ACCEPTED' | 'REJECTED'
  currency: string
  amount_minor: string
  payer_reference: string | null
  paid_on: Date | string | null
  slip_storage_key: string
  slip_sha256: string
  slip_mime_type: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'
  slip_size_bytes: string
  submitted_by: string | null
  reviewed_by: string | null
  reviewed_at: Date | null
  review_note: string | null
  created_at: Date
}

async function queryBankSlipsForRequest(tx: Tx, requestId: string): Promise<BankSlipView[]> {
  const res = await tx.query<BankSlipSqlRow>(
    `SELECT id,
            payment_request_id,
            source,
            status,
            currency,
            amount_minor::text AS amount_minor,
            payer_reference,
            paid_on::text AS paid_on,
            slip_storage_key,
            btrim(slip_sha256) AS slip_sha256,
            slip_mime_type,
            slip_size_bytes::text AS slip_size_bytes,
            submitted_by,
            reviewed_by,
            reviewed_at,
            review_note,
            created_at
       FROM bank_transfer_claim
      WHERE tenant_id = app_tenant_id()
        AND payment_request_id = $1::uuid
      ORDER BY created_at DESC, id ASC`,
    [requestId],
  )
  return res.rows.map((r) => ({
    id: r.id,
    paymentRequestId: r.payment_request_id,
    source: r.source,
    status: r.status,
    currency: r.currency,
    amountMinor: r.amount_minor,
    payerReference: r.payer_reference,
    paidOn: toDateOnly(r.paid_on),
    slipStorageKey: r.slip_storage_key,
    slipSha256: r.slip_sha256,
    slipMimeType: r.slip_mime_type,
    slipSizeBytes: r.slip_size_bytes,
    submittedBy: r.submitted_by,
    reviewedBy: r.reviewed_by,
    reviewedAtIso: toIso(r.reviewed_at),
    reviewNote: r.review_note,
    createdAtIso: r.created_at.toISOString(),
  }))
}

function summarizeReconciliationAndPaid(
  pr: CorePaymentRequestSqlRow,
  slips: readonly BankSlipView[],
): { paidMinor: bigint; remainingMinor: bigint; reconciliation: PaymentRequestReconciliationView } {
  const amountMinor = BigInt(pr.amount_minor)
  let acceptedSum = 0n
  let submittedCount = 0
  let acceptedCount = 0
  let rejectedCount = 0
  for (const s of slips) {
    if (s.status === 'ACCEPTED') {
      acceptedCount += 1
      acceptedSum += BigInt(s.amountMinor)
    } else if (s.status === 'SUBMITTED') {
      submittedCount += 1
    } else if (s.status === 'REJECTED') {
      rejectedCount += 1
    }
  }

  let paidMinor = 0n
  if (pr.status === 'SUCCEEDED' || pr.status === 'REFUNDED' || pr.status === 'DISPUTED') {
    paidMinor = amountMinor
  } else if (acceptedSum > 0n) {
    paidMinor = acceptedSum > amountMinor ? amountMinor : acceptedSum
  }
  const remainingMinor = amountMinor > paidMinor ? amountMinor - paidMinor : 0n

  return {
    paidMinor,
    remainingMinor,
    reconciliation: {
      ...(pr.kept_minor === null ? {} : { keptMinor: pr.kept_minor }),
      settlementEnvironment: classifySettlementEnvironment(pr.method, pr.livemode),
      reconciledBy: pr.reconciled_by,
      reconcileNote: pr.reconcile_note,
      bankTxnRef: pr.bank_txn_ref,
      paidAtIso: toIso(pr.paid_at),
      acceptedSlipAmountMinor: acceptedSum.toString(),
      submittedSlipCount: submittedCount,
      acceptedSlipCount: acceptedCount,
      rejectedSlipCount: rejectedCount,
    },
  }
}

interface RefundSqlRow {
  id: string
  payment_request_id: string
  provider: 'PAYPAL' | 'AIRWALLEX'
  currency: string
  amount_minor: string
  reason: string
  status: 'PENDING' | 'SUCCEEDED' | 'FAILED'
  provider_refund_id: string | null
  failure_reason: string | null
  succeeded_at: Date | null
  failed_at: Date | null
  created_at: Date
}

async function queryRefundsForRequest(
  tx: Tx,
  pr: Pick<CorePaymentRequestSqlRow, 'id' | 'method' | 'status' | 'amount_minor' | 'provider'>,
  externalPspConfigured: boolean,
): Promise<{ refunds: RefundRecordView[]; summary: RefundSummaryView }> {
  const res = await tx.query<RefundSqlRow>(
    `SELECT id,
            payment_request_id,
            provider,
            currency,
            amount_minor::text AS amount_minor,
            reason,
            status,
            provider_refund_id,
            failure_reason,
            succeeded_at,
            failed_at,
            created_at
       FROM refund
      WHERE tenant_id = app_tenant_id()
        AND payment_request_id = $1::uuid
      ORDER BY created_at DESC, id ASC`,
    [pr.id],
  )

  const totalAmount = BigInt(pr.amount_minor)
  let succeededSum = 0n
  let pendingSum = 0n

  const refunds: RefundRecordView[] = res.rows.map((r) => {
    const amt = BigInt(r.amount_minor)
    if (r.status === 'SUCCEEDED') {
      succeededSum += amt
    } else if (r.status === 'PENDING') {
      pendingSum += amt
    }

    const timelineStatus: RefundRecordView['status'] =
      r.status === 'SUCCEEDED' ? 'SUCCEEDED' : r.status === 'FAILED' ? 'FAILED' : externalPspConfigured ? 'PSP_PROCESSING' : 'SUBMITTED'

    const completedAt = r.status === 'SUCCEEDED' ? toIso(r.succeeded_at) : r.status === 'FAILED' ? toIso(r.failed_at) : null

    return {
      id: r.id,
      paymentRequestId: r.payment_request_id,
      provider: r.provider,
      currency: r.currency,
      amountMinor: r.amount_minor,
      reason: r.reason,
      status: timelineStatus,
      dbStatus: r.status,
      providerRef: r.provider_refund_id,
      failureReason: r.failure_reason,
      submittedAtIso: r.created_at.toISOString(),
      processingAtIso: timelineStatus === 'SUBMITTED' ? null : r.created_at.toISOString(),
      completedAtIso: completedAt,
      pspDispatchStatus: externalPspConfigured || r.provider_refund_id !== null ? 'CONNECTED' : 'UNCONNECTED_B007',
    }
  })

  const nonFailedSum = succeededSum + pendingSum
  const refundable = pr.method === 'PSP' && pr.status === 'SUCCEEDED' && totalAmount > nonFailedSum ? totalAmount - nonFailedSum : 0n

  return {
    refunds,
    summary: {
      totalAmountMinor: totalAmount.toString(),
      refundedMinor: succeededSum.toString(),
      pendingRefundMinor: pendingSum.toString(),
      refundableMinor: refundable.toString(),
    },
  }
}

interface DisputeSqlRow {
  id: string
  payment_request_id: string
  provider: 'PAYPAL' | 'AIRWALLEX'
  provider_dispute_id: string
  currency: string
  amount_minor: string
  reason_code: string | null
  status: DisputeFourState
  evidence_due_at: Date | null
  evidence_checklist: DisputeChecklistItemView[]
  evidence_submitted_at: Date | null
  submitted_by: string | null
  opened_at: Date
  closed_at: Date | null
}

async function queryDisputesForRequest(
  tx: Tx,
  requestId: string,
  externalPspConfigured: boolean,
): Promise<{ disputes: DisputeRecordView[]; summary: DisputeSummaryView }> {
  const res = await tx.query<DisputeSqlRow>(
    `SELECT id,
            payment_request_id,
            provider,
            provider_dispute_id,
            currency,
            amount_minor::text AS amount_minor,
            reason_code,
            status,
            evidence_due_at,
            evidence_checklist,
            evidence_submitted_at,
            submitted_by,
            opened_at,
            closed_at
       FROM dispute
      WHERE tenant_id = app_tenant_id()
        AND payment_request_id = $1::uuid
      ORDER BY opened_at DESC, created_at DESC, id ASC`,
    [requestId],
  )

  const counts: Record<DisputeFourState, number> = {
    OPEN: 0,
    SUBMITTED: 0,
    WON: 0,
    LOST: 0,
  }
  let activeDisputedMinor = 0n

  const disputes: DisputeRecordView[] = res.rows.map((d) => {
    counts[d.status] += 1
    if (d.status === 'OPEN' || d.status === 'SUBMITTED') {
      activeDisputedMinor += BigInt(d.amount_minor)
    }
    return {
      id: d.id,
      paymentRequestId: d.payment_request_id,
      provider: d.provider,
      providerDisputeId: d.provider_dispute_id,
      currency: d.currency,
      amountMinor: d.amount_minor,
      reasonCode: d.reason_code,
      status: d.status,
      evidenceChecklist: Array.isArray(d.evidence_checklist) ? d.evidence_checklist : [],
      evidenceDueAtIso: toIso(d.evidence_due_at),
      evidenceSubmittedAtIso: toIso(d.evidence_submitted_at),
      submittedBy: d.submitted_by,
      openedAtIso: d.opened_at.toISOString(),
      closedAtIso: toIso(d.closed_at),
      pspEvidenceSyncStatus: externalPspConfigured ? 'CONNECTED' : 'UNCONNECTED_B007',
    }
  })

  return {
    disputes,
    summary: {
      totalCount: disputes.length,
      latestStatus: disputes[0]?.status ?? null,
      countsByStatus: counts,
      activeDisputedMinor: activeDisputedMinor.toString(),
    },
  }
}

async function queryLedgerEntriesForRequest(tx: Tx, requestId: string): Promise<LedgerEntryView[]> {
  const res = await tx.query<{
    id: string
    provider: 'PAYPAL' | 'AIRWALLEX'
    entry_type: LedgerEntryView['entryType']
    settlement_status: LedgerEntryView['settlementStatus']
    provider_txn_id: string
    currency: string
    gross_minor: string
    fee_minor: string | null
    net_minor: string | null
    settlement_batch_id: string | null
    settled_on: string | null
    source: LedgerEntryView['source']
    occurred_at: Date
  }>(
    `SELECT id,
            provider,
            entry_type,
            settlement_status,
            provider_txn_id,
            currency,
            gross_minor::text AS gross_minor,
            fee_minor::text AS fee_minor,
            net_minor::text AS net_minor,
            settlement_batch_id,
            settled_on::text AS settled_on,
            source,
            occurred_at
       FROM ledger_entry
      WHERE tenant_id = app_tenant_id()
        AND payment_request_id = $1::uuid
      ORDER BY occurred_at DESC, id ASC`,
    [requestId],
  )

  return res.rows.map((r) => ({
    id: r.id,
    provider: r.provider,
    entryType: r.entry_type,
    settlementStatus: r.settlement_status,
    providerTxnId: r.provider_txn_id,
    currency: r.currency,
    grossMinor: r.gross_minor,
    feeMinor: r.fee_minor,
    netMinor: r.net_minor,
    settlementBatchId: r.settlement_batch_id,
    settledOn: r.settled_on,
    source: r.source,
    occurredAtIso: r.occurred_at.toISOString(),
  }))
}

async function queryEventsForRequest(tx: Tx, requestId: string): Promise<PaymentRequestEventView[]> {
  const [peRes, auditRes] = await Promise.all([
    tx.query<{
      id: string
      provider: string
      source: string
      event_type: string
      kind: string
      provider_status: string | null
      occurred_at: Date
    }>(
      `SELECT id, provider, source, event_type, kind, provider_status, occurred_at
         FROM payment_event
        WHERE tenant_id = app_tenant_id()
          AND payment_request_id = $1::uuid
        ORDER BY occurred_at DESC, id ASC
        LIMIT 50`,
      [requestId],
    ),
    tx.query<{
      id: string
      actor_type: string
      action: string
      metadata: Record<string, unknown> | null
      created_at: Date
    }>(
      `SELECT id, actor_type, action, metadata, created_at
         FROM audit_log
        WHERE tenant_id = app_tenant_id()
          AND target_id = $1::uuid
        ORDER BY created_at DESC, id ASC
        LIMIT 50`,
      [requestId],
    ),
  ])

  const events: PaymentRequestEventView[] = [
    ...peRes.rows.map((e) => ({
      id: e.id,
      source: 'PAYMENT_EVENT' as const,
      type: e.event_type,
      actorLabel: `${e.provider} (${e.source})`,
      summary: e.provider_status ? `${e.kind} · ${e.provider_status}` : e.kind,
      occurredAtIso: e.occurred_at.toISOString(),
    })),
    ...auditRes.rows.map((a) => ({
      id: a.id,
      source: 'AUDIT_LOG' as const,
      type: a.action,
      actorLabel: a.actor_type,
      summary: typeof a.metadata?.summary === 'string' ? a.metadata.summary : a.action,
      occurredAtIso: a.created_at.toISOString(),
    })),
  ]

  events.sort((x, y) => y.occurredAtIso.localeCompare(x.occurredAtIso))
  return events
}

async function appendAuditLog(tx: Tx, action: string, targetType: string, targetId: string, metadata: Readonly<Record<string, unknown>>): Promise<string> {
  const res = await tx.query<{ id: string }>(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES (app_tenant_id(), 'USER', app_user_id(), $1, $2, $3::uuid, $4::jsonb)
     RETURNING id`,
    [action, targetType, targetId, JSON.stringify(metadata)],
  )
  return res.rows[0]?.id ?? randomUUID()
}

/** The quote's own send and view times say nothing about a request made after them */
const since = (createdAt: Date, at: Date | null) => (at && at > createdAt ? toIso(at) : null)

async function paymentMailSentAt(tx: Parameters<Parameters<Db['asTenant']>[1]>[0], requestId: string): Promise<string | null> {
  const res = await tx.query<{ sent_at: Date | null }>(
    `SELECT min(sent_at) AS sent_at FROM outbound_message
      WHERE tenant_id = app_tenant_id() AND kind = 'PAYMENT_REQUEST' AND starts_with(idempotency_key, 'payreq:' || $1::text || ':')`,
    [requestId],
  )
  return res.rows[0]?.sent_at?.toISOString() ?? null
}

export async function readMerchantPaymentRequestDetail(db: Db, session: AdminSession, requestId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { viewerRole } = await assertTenantPermission(tx, 'payment_request.create', 'read')
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)
    const honesty = buildChannelHonesty(pr)

    const [bankSlips, refundBundle, disputeBundle, ledgerEntries, events] = await Promise.all([
      queryBankSlipsForRequest(tx, pr.id),
      queryRefundsForRequest(tx, pr, honesty.externalPspConfigured),
      queryDisputesForRequest(tx, pr.id, honesty.externalPspConfigured),
      queryLedgerEntriesForRequest(tx, pr.id),
      queryEventsForRequest(tx, pr.id),
    ])

    const { paidMinor, remainingMinor, reconciliation } = summarizeReconciliationAndPaid(pr, bankSlips)
    const redactBuyerContact = viewerRole === 'VIEWER'
    const domain = extractUrlHost(honesty.effectiveCheckoutUrl)

    return {
      b007Connected: honesty.b007Connected,
      b007RestrictionReason: honesty.b007RestrictionReason,
      b008Connected: honesty.b008Connected,
      pspGatewayConnected: honesty.externalPspConfigured,
      detailEndpointConnected: true,
      viewerRole,
      unconnectedFields: honesty.unconnectedFields,
      paymentRequest: {
        id: pr.id,
        planId: pr.plan_id,
        quoteId: pr.quote_id,
        quoteNumber: pr.quote_number,
        buyerName: redactBuyerContact ? null : pr.buyer_name,
        buyerEmail: redactBuyerContact ? null : pr.buyer_email,
        milestoneSeq: Number(pr.milestone_seq),
        milestoneKind: pr.milestone_kind,
        label: pr.label,
        method: pr.method,
        provider: pr.provider,
        providerPaymentId: pr.provider_payment_id,
        status: pr.status,
        currency: pr.currency,
        amountMinor: pr.amount_minor,
        paidMinor: paidMinor.toString(),
        remainingMinor: remainingMinor.toString(),
        livemode: pr.livemode,
        settlementEnvironment: reconciliation.settlementEnvironment,
        reviewStatus: pr.review_status,
        reviewReasons: Array.isArray(pr.review_reasons) ? pr.review_reasons : null,
        expiresAtIso: pr.expires_at.toISOString(),
        createdAtIso: pr.created_at.toISOString(),
        // the payment mail, else the quote going out after the request was made
        sentAtIso: (await paymentMailSentAt(tx, pr.id)) ?? since(pr.created_at, pr.quote_sent_at),
        viewedAtIso: since(pr.created_at, pr.quote_first_viewed_at),
        paidAtIso: toIso(pr.paid_at),
        statusChangedAtIso: pr.status_changed_at.toISOString(),
        note: pr.note,
        linkAttributes: {
          checkoutUrl: honesty.effectiveCheckoutUrl,
          domain,
          method: pr.method,
          provider: pr.provider,
          livemode: pr.livemode,
          transferReference: pr.transfer_reference,
          idempotencyKey: pr.idempotency_key,
          requiresManualRiskReview: pr.review_status === 'PENDING',
        },
      },
      reconciliation,
      bankSlips,
      refunds: refundBundle.refunds,
      refundSummary: refundBundle.summary,
      disputes: disputeBundle.disputes,
      disputeSummary: disputeBundle.summary,
      ledgerEntries,
      events,
    }
  })
}

export async function listMerchantPaymentRequestBankSlips(db: Db, session: AdminSession, requestId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'read')
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)
    const honesty = buildChannelHonesty(pr)
    const bankSlips = await queryBankSlipsForRequest(tx, pr.id)
    const { paidMinor, remainingMinor, reconciliation } = summarizeReconciliationAndPaid(pr, bankSlips)
    return {
      paymentRequest: {
        id: pr.id,
        method: pr.method,
        status: pr.status,
        currency: pr.currency,
        amountMinor: pr.amount_minor,
        paidMinor: paidMinor.toString(),
        remainingMinor: remainingMinor.toString(),
        transferReference: pr.transfer_reference,
      },
      reconciliation,
      bankSlips,
      items: bankSlips,
      unconnectedFields: honesty.unconnectedFields,
    }
  })
}

/** Money recorded as received: tells the owner, finance and the quote's author inside the transaction that records it. */
async function notifyPaymentReceived(tx: Tx, pr: CorePaymentRequestSqlRow, slipId: string): Promise<void> {
  await tx.query(
    `INSERT INTO notification (tenant_id, user_id, channel, template_key, payload, dedupe_key, status, event_type)
     SELECT app_tenant_id(), m.user_id, 'IN_APP', 'payment.succeeded', jsonb_build_object('payment_request_id', $1::text),
            'payment.succeeded:' || $2::text, 'DELIVERED', 'payment.succeeded'
       FROM membership m
      WHERE m.tenant_id = app_tenant_id() AND m.status = 'ACTIVE'
        AND (m.role IN ('OWNER', 'FINANCE') OR m.user_id = (SELECT q.created_by FROM quote q WHERE q.tenant_id = app_tenant_id() AND q.id = $3::uuid))`,
    [pr.id, slipId, pr.quote_id],
  )
}

/** The buyer's receipt for one accepted amount. The payment stays recorded when the mail cannot be sent. */
async function mailBuyerReceipt(db: Db, session: AdminSession, requestId: string, slipId: string): Promise<boolean> {
  const due = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)
    const slips = await queryBankSlipsForRequest(tx, pr.id)
    const slip = slips.find((s) => s.id === slipId)
    if (!pr.buyer_email || slip?.status !== 'ACCEPTED') return null
    const suppressed = await tx.query(`SELECT 1 FROM suppression_list WHERE tenant_id = app_tenant_id() AND lower(email) = lower($1)`, [pr.buyer_email])
    if (suppressed.rows.length > 0) return null
    const { remainingMinor } = summarizeReconciliationAndPaid(pr, slips)
    return { pr, email: pr.buyer_email, ...(await buyerSender(tx, pr.quote_id)), receivedMinor: BigInt(slip.amountMinor), remainingMinor }
  })
  if (!due) return false
  const reference = due.pr.quote_number ?? 'your quote'
  return sendMail({
    email: due.email,
    fromName: due.seller,
    replyTo: due.replyTo,
    subject: `Payment received: ${reference} from ${due.seller}`,
    text: [
      `${due.seller} has received your payment for ${reference} (${shownPaymentLabel(due.pr.label, 'en')}).`,
      `Amount received: ${formatLocalizedMinorAmount(due.receivedMinor, due.pr.currency, 'en')}`,
      due.remainingMinor > 0n
        ? `Still due: ${formatLocalizedMinorAmount(due.remainingMinor, due.pr.currency, 'en')}`
        : 'Nothing further is due on this request.',
    ].join('\n'),
  })
}

/** Tells the buyer that an uploaded slip was not accepted. The reviewer's note is internal and is not sent. */
async function mailBuyerSlipRejected(db: Db, session: AdminSession, requestId: string, slipId: string): Promise<boolean> {
  const due = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)
    const slip = (await queryBankSlipsForRequest(tx, pr.id)).find((s) => s.id === slipId)
    if (!pr.buyer_email || slip?.status !== 'REJECTED' || slip.source !== 'BUYER') return null
    const suppressed = await tx.query(`SELECT 1 FROM suppression_list WHERE tenant_id = app_tenant_id() AND lower(email) = lower($1)`, [pr.buyer_email])
    if (suppressed.rows.length > 0) return null
    return { pr, email: pr.buyer_email, ...(await buyerSender(tx, pr.quote_id)) }
  })
  if (!due) return false
  const reference = due.pr.quote_number ?? 'your quote'
  return sendMail({
    email: due.email,
    fromName: due.seller,
    replyTo: due.replyTo,
    subject: `Payment slip not accepted: ${reference} from ${due.seller}`,
    text: [
      `${due.seller} did not accept the payment slip you uploaded for ${reference} (${shownPaymentLabel(due.pr.label, 'en')}).`,
      due.pr.status === 'PENDING' ? 'You can upload the slip again on your quote page, or contact the seller.' : 'Contact the seller if you have questions.',
    ].join('\n'),
  })
}

/** Who the buyer's mail is from, in the quote's language, and where an answer goes */
async function buyerSender(tx: Tx, quoteId: string) {
  const quote = await tx.query<{ locale: string }>('SELECT locale FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [quoteId])
  const seller = (await sellerNameInTx(tx, quote.rows[0]?.locale ?? 'en')).name
  return { seller, replyTo: (await replySenderInTx(tx, '')).replyToEmail }
}

export async function submitOrReconcileBankSlip(db: Db, session: AdminSession, requestId: string, input: z.infer<typeof createBankSlipSchema>) {
  const result = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const shouldReconcile = input.reconcile === true
    await assertTenantPermission(tx, shouldReconcile ? 'payment.reconcile' : 'payment_request.create', 'write')

    if (shouldReconcile && !input.reconcileNote?.trim()) {
      throw new AppError('invalid_input', 'reconcileNote is required when reconciling a payment request')
    }

    await tx.query(`SELECT id FROM payment_request WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [requestId])
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)

    if (pr.method !== 'BANK_TRANSFER' && pr.method !== 'PAYMENT_LINK') {
      throw new AppError('conflict', 'bank slips can only be submitted for BANK_TRANSFER or PAYMENT_LINK payment requests')
    }
    if (pr.status !== 'PENDING') {
      throw new AppError('conflict', 'bank slips can only be submitted while payment request is PENDING')
    }
    if (input.currency && input.currency !== pr.currency) {
      throw new AppError('invalid_input', 'bank slip currency must match payment request currency')
    }

    const cleanFile = (input.voucherFileName ?? 'bank-slip.pdf').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'bank-slip.pdf'
    const storageKey = input.slipStorageKey ?? `slips/${pr.id}/${randomUUID()}-${cleanFile}`
    const sha256Hex =
      input.slipSha256?.toLowerCase() ??
      createHash('sha256')
        .update(`${pr.id}:${storageKey}:${input.amountMinor}:${input.payerReference ?? ''}`, 'utf8')
        .digest('hex')
    const mimeType = input.slipMimeType ?? 'application/pdf'
    const sizeText = input.slipSizeBytes !== undefined ? String(input.slipSizeBytes) : '1024'

    const insRes = await tx.query<{ id: string }>(
      `INSERT INTO bank_transfer_claim (
         tenant_id, payment_request_id, source, currency, amount_minor,
         payer_reference, paid_on, slip_storage_key, slip_sha256,
         slip_mime_type, slip_size_bytes, submitted_by
       ) VALUES (
         app_tenant_id(), $1::uuid, 'MERCHANT', $2, $3::bigint,
         $4, $5::date, $6, $7,
         $8, $9::bigint, app_user_id()
       ) RETURNING id`,
      [pr.id, pr.currency, input.amountMinor, input.payerReference ?? null, input.paidOn ?? null, storageKey, sha256Hex, mimeType, sizeText],
    )
    const slipId = insRes.rows[0]?.id ?? ''

    let settledNow = false
    let overrode = false
    if (shouldReconcile) {
      if (!input.confirmOverpayment && BigInt(input.amountMinor) > (await stillDueMinor(tx, pr))) throw new AppError('conflict', 'over_due')
      overrode = overrodeDuplicate(await looksBooked(tx, pr.id, slipId), input.confirmDuplicate)
      const note = input.reconcileNote?.trim() ?? 'Bank slip verified'
      await tx.query(
        `UPDATE bank_transfer_claim
            SET status = 'ACCEPTED',
                reviewed_by = app_user_id(),
                review_note = $3
          WHERE tenant_id = app_tenant_id()
            AND payment_request_id = $1::uuid
            AND id = $2::uuid`,
        [pr.id, slipId, note],
      )

      const sumRes = await tx.query<{ accepted_minor: string }>(
        `SELECT coalesce(sum(amount_minor), 0)::text AS accepted_minor
           FROM bank_transfer_claim
          WHERE tenant_id = app_tenant_id()
            AND payment_request_id = $1::uuid
            AND status = 'ACCEPTED'`,
        [pr.id],
      )
      const acceptedTotal = BigInt(sumRes.rows[0]?.accepted_minor ?? '0')
      if (acceptedTotal >= BigInt(pr.amount_minor)) {
        await tx.query(
          `UPDATE payment_request
              SET status = 'SUCCEEDED',
                  reconciled_by = app_user_id(),
                  reconcile_note = $2
            WHERE tenant_id = app_tenant_id()
              AND id = $1::uuid`,
          [pr.id, note],
        )
        settledNow = true
      }
    }

    if (shouldReconcile) await notifyPaymentReceived(tx, pr, slipId)

    const receiptId = await appendAuditLog(tx, shouldReconcile ? 'bank_slip.reconcile' : 'bank_slip.submit', 'PAYMENT_REQUEST', pr.id, {
      slipId,
      amountMinor: input.amountMinor,
      currency: pr.currency,
      reconciled: shouldReconcile,
      ...(overrode ? { confirmDuplicate: true } : {}),
    })

    const updatedPr = await loadCorePaymentRequestOrThrow(tx, pr.id)
    const honesty = buildChannelHonesty(updatedPr)
    const bankSlips = await queryBankSlipsForRequest(tx, pr.id)
    const { paidMinor, remainingMinor, reconciliation } = summarizeReconciliationAndPaid(updatedPr, bankSlips)
    const bankSlip = bankSlips.find((s) => s.id === slipId) ?? null

    return {
      settledNow,
      receiptId,
      objectStorageVerified: Boolean(input.slipStorageKey && input.slipSha256),
      bankSlip,
      paymentRequest: {
        id: updatedPr.id,
        status: updatedPr.status,
        currency: updatedPr.currency,
        amountMinor: updatedPr.amount_minor,
        paidMinor: paidMinor.toString(),
        remainingMinor: remainingMinor.toString(),
        paidAtIso: toIso(updatedPr.paid_at),
        statusChangedAtIso: updatedPr.status_changed_at.toISOString(),
      },
      reconciliation,
      unconnectedFields: honesty.unconnectedFields,
    }
  })
  if (input.reconcile === true && result.bankSlip) await mailBuyerReceipt(db, session, requestId, result.bankSlip.id)
  return result
}

/**
 * Whether a slip looks like a transfer already counted on this request: the same reference, or the same amount. A buyer's
 * file carries no transfer date, and the day it was uploaded or recorded says nothing about the day of the transfer.
 */
async function looksBooked(tx: Tx, requestId: string, slipId: string): Promise<boolean> {
  const booked = await tx.query(
    `SELECT 1 FROM bank_transfer_claim s
       JOIN bank_transfer_claim b ON b.tenant_id = s.tenant_id AND b.payment_request_id = s.payment_request_id AND b.id <> s.id
      WHERE s.tenant_id = app_tenant_id() AND s.payment_request_id = $1::uuid AND s.id = $2::uuid AND b.status = 'ACCEPTED'
        AND (upper(btrim(b.payer_reference)) = upper(btrim(s.payer_reference)) OR b.amount_minor = s.amount_minor)
      LIMIT 1`,
    [requestId, slipId],
  )
  return booked.rows.length > 0
}

/** True when the member's confirmDuplicate overrode a warning, which the audit entry then records; refuses without it. */
function overrodeDuplicate(booked: boolean, confirmed: boolean | undefined): boolean {
  if (booked && !confirmed) throw new AppError('conflict', 'possible_duplicate')
  return booked
}

/** Accepted money still missing on a request */
async function stillDueMinor(tx: Tx, pr: CorePaymentRequestSqlRow): Promise<bigint> {
  const accepted = await tx.query<{ accepted_minor: string }>(
    `SELECT coalesce(sum(amount_minor), 0)::text AS accepted_minor FROM bank_transfer_claim
      WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND status = 'ACCEPTED'`,
    [pr.id],
  )
  return BigInt(pr.amount_minor) - BigInt(accepted.rows[0]?.accepted_minor ?? '0')
}

/** A caller's extra conditions, checked under the row locks before anything is written; it throws to refuse. */
export type BankSlipReviewCheck = (
  request: { status: string; amount_minor: string; currency: string; transfer_reference: string | null },
  claim: { amount_minor: string; currency: string; payer_reference: string | null },
) => void

export async function reviewMerchantBankSlip(
  db: Db,
  session: AdminSession,
  requestId: string,
  slipId: string,
  input: z.infer<typeof reviewBankSlipSchema>,
  check?: BankSlipReviewCheck,
) {
  const result = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'payment.reconcile', 'write')

    const cleanNote = input.reviewNote?.trim() || null
    if (input.status === 'REJECTED' && !cleanNote) {
      throw new AppError('invalid_input', 'reviewNote is required when rejecting a bank slip')
    }

    await tx.query(`SELECT id FROM payment_request WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [requestId])
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)

    const claimRes = await tx.query<{
      id: string
      status: 'SUBMITTED' | 'ACCEPTED' | 'REJECTED'
      amount_minor: string
      currency: string
      payer_reference: string | null
    }>(
      `SELECT id, status, amount_minor::text AS amount_minor, currency, payer_reference
         FROM bank_transfer_claim
        WHERE tenant_id = app_tenant_id()
          AND payment_request_id = $1::uuid
          AND id = $2::uuid
        FOR UPDATE`,
      [pr.id, slipId],
    )
    const claim = claimRes.rows[0]
    if (!claim) {
      throw new AppError('not_found', 'bank slip not found')
    }
    if (claim.status !== 'SUBMITTED') {
      throw new AppError('conflict', 'bank slip has already been reviewed')
    }
    // Money accepted on a returned request would count nowhere and could not be recorded as returned: book it on a new one
    if (input.status === 'ACCEPTED' && pr.status === 'REFUNDED') {
      throw new AppError('conflict', 'this payment request was refunded', { reason: 'request_refunded' })
    }
    check?.(pr, claim)
    // Money above what is still due needs the member's say in every state: the amount on a slip is what the buyer typed, and
    // on a request that is no longer due the slip is often the transfer that was already recorded.
    if (input.status === 'ACCEPTED' && !input.confirmOverpayment && (pr.status !== 'PENDING' || BigInt(claim.amount_minor) > (await stillDueMinor(tx, pr)))) {
      throw new AppError('conflict', 'over_due')
    }
    const overrode = input.status === 'ACCEPTED' && pr.status === 'PENDING' && overrodeDuplicate(await looksBooked(tx, pr.id, slipId), input.confirmDuplicate)

    await tx.query(
      `UPDATE bank_transfer_claim
          SET status = $3,
              reviewed_by = app_user_id(),
              review_note = $4
        WHERE tenant_id = app_tenant_id()
          AND payment_request_id = $1::uuid
          AND id = $2::uuid`,
      [pr.id, slipId, input.status, cleanNote],
    )

    let settledNow = false
    if (input.status === 'ACCEPTED' && input.reconcilePayment !== false && pr.status === 'PENDING') {
      if (pr.method !== 'BANK_TRANSFER' && pr.method !== 'PAYMENT_LINK') {
        throw new AppError('conflict', 'PSP payment requests cannot be reconciled manually via bank slip')
      }
      const sumRes = await tx.query<{ accepted_minor: string }>(
        `SELECT coalesce(sum(amount_minor), 0)::text AS accepted_minor
           FROM bank_transfer_claim
          WHERE tenant_id = app_tenant_id()
            AND payment_request_id = $1::uuid
            AND status = 'ACCEPTED'`,
        [pr.id],
      )
      const acceptedTotal = BigInt(sumRes.rows[0]?.accepted_minor ?? '0')
      if (acceptedTotal >= BigInt(pr.amount_minor)) {
        await tx.query(
          `UPDATE payment_request
              SET status = 'SUCCEEDED',
                  reconciled_by = app_user_id(),
                  reconcile_note = $2
            WHERE tenant_id = app_tenant_id()
              AND id = $1::uuid`,
          [pr.id, cleanNote ?? 'Bank slip verified and reconciled'],
        )
        settledNow = true
      }
    }

    if (input.status === 'ACCEPTED') await notifyPaymentReceived(tx, pr, slipId)

    const receiptId = await appendAuditLog(tx, 'bank_slip.review', 'PAYMENT_REQUEST', pr.id, {
      slipId,
      decision: input.status,
      ...(overrode ? { confirmDuplicate: true } : {}),
    })

    const updatedPr = await loadCorePaymentRequestOrThrow(tx, pr.id)
    const honesty = buildChannelHonesty(updatedPr)
    const bankSlips = await queryBankSlipsForRequest(tx, pr.id)
    const { paidMinor, remainingMinor, reconciliation } = summarizeReconciliationAndPaid(updatedPr, bankSlips)
    const bankSlip = bankSlips.find((s) => s.id === slipId) ?? null

    return {
      /** True only for the review that completed the amount */
      settledNow,
      receiptId,
      bankSlip,
      paymentRequest: {
        id: updatedPr.id,
        status: updatedPr.status,
        currency: updatedPr.currency,
        amountMinor: updatedPr.amount_minor,
        paidMinor: paidMinor.toString(),
        remainingMinor: remainingMinor.toString(),
        paidAtIso: toIso(updatedPr.paid_at),
        statusChangedAtIso: updatedPr.status_changed_at.toISOString(),
      },
      reconciliation,
      unconnectedFields: honesty.unconnectedFields,
    }
  })
  if (input.status === 'ACCEPTED') await mailBuyerReceipt(db, session, requestId, slipId)
  else await mailBuyerSlipRejected(db, session, requestId, slipId)
  return result
}

export async function markMerchantPaymentRequestOffline(
  db: Db,
  session: AdminSession,
  requestId: string,
  input: z.infer<typeof markOfflinePaymentSchema>,
  options?: { readonly requireFullPayment?: boolean },
) {
  const result = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'payment.reconcile', 'write')

    await tx.query(`SELECT id FROM payment_request WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [requestId])
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)

    if (pr.method !== 'BANK_TRANSFER' && pr.method !== 'PAYMENT_LINK') {
      throw new AppError('conflict', 'PSP payment requests cannot be manually reconciled offline')
    }
    if (pr.status !== 'PENDING') {
      throw new AppError('conflict', 'only PENDING offline payment requests can be reconciled')
    }
    if (input.currency && input.currency !== pr.currency) {
      throw new AppError('invalid_input', 'currency does not match payment request')
    }
    await input.serialCheck?.(tx, input.bankReference, input.slipId)

    const bankRef = input.bankReference.trim().toUpperCase()
    const cleanNote = input.note.trim()
    let slipId = ''

    // The same transfer typed twice must not count twice. A booked slip keeps the buyer's note, so the serial typed for it
    // is on record in the audit entry only. The reconciliation desks bring their own serial check with a chosen slip
    // (above), which lets two slips quoting one order number both count; a request body cannot supply one.
    const counted =
      input.slipId && (input.serialCheck || options?.requireFullPayment)
        ? { rows: [] }
        : await tx.query(
            `SELECT 1 FROM bank_transfer_claim
        WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND status = 'ACCEPTED' AND upper(btrim(payer_reference)) = $2
          AND id IS DISTINCT FROM $3::uuid
       UNION ALL
       SELECT 1 FROM audit_log
        WHERE tenant_id = app_tenant_id() AND action = 'payment_request.mark_offline' AND target_id = $1::uuid AND metadata ->> 'bankReference' = $2`,
            [pr.id, bankRef, input.slipId ?? null],
          )
    if (counted.rows.length > 0) throw new AppError('conflict', 'serial_recorded')
    // The desk without a chosen slip refuses a part amount itself and records a full one as typed.
    if ((input.slipId || !options?.requireFullPayment) && !input.confirmOverpayment) {
      if (BigInt(input.receivedAmountMinor) > (await stillDueMinor(tx, pr))) throw new AppError('conflict', 'over_due')
    }

    if (input.slipId) {
      const existingRes = await tx.query<{ id: string; status: string; amount_minor: string }>(
        `SELECT id, status, amount_minor::text AS amount_minor FROM bank_transfer_claim
          WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND id = $2::uuid
          FOR UPDATE`,
        [pr.id, input.slipId],
      )
      const existing = existingRes.rows[0]
      if (!existing) throw new AppError('not_found', 'bank slip not found')
      if (existing.status !== 'SUBMITTED') throw new AppError('conflict', 'bank slip already reviewed')
      // The slip is what gets counted, so another typed amount would be silently ignored.
      if (BigInt(input.receivedAmountMinor) !== BigInt(existing.amount_minor)) throw new AppError('conflict', 'amount_mismatch')
      await tx.query(
        `UPDATE bank_transfer_claim
            SET status = 'ACCEPTED',
                reviewed_by = app_user_id(),
                review_note = $3
          WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND id = $2::uuid`,
        [pr.id, existing.id, `${bankRef} · ${cleanNote}`.slice(0, 1000)],
      )
      slipId = existing.id
    }
    // Reconciliation desk: a typed serial that is already on record would count one transfer twice, on this payment or another.
    // A selected slip keeps its own reference: deposit and balance transfers often quote the same invoice number.
    // The workspace lock makes two simultaneous matches of one serial see each other.
    if (options?.requireFullPayment) {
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
        [bankRef, input.slipId ?? null],
      )
      if (recorded.rows.length > 0) throw new AppError('conflict', 'serial_recorded')
    }
    // One transfer must not be booked twice: by a second file for it, or typed again after its slip.
    const booked = input.slipId
      ? await looksBooked(tx, pr.id, input.slipId)
      : (
          await tx.query(
            `SELECT 1 FROM bank_transfer_claim
              WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND status = 'ACCEPTED' AND amount_minor = $2::bigint
              LIMIT 1`,
            [pr.id, input.receivedAmountMinor],
          )
        ).rows.length > 0
    const overrode = overrodeDuplicate(booked, input.confirmDuplicate)
    if (!input.slipId) {
      const storageKey = `slips/${pr.id}/offline-${randomUUID()}.pdf`
      const sha256Hex = createHash('sha256').update(`${pr.id}:${bankRef}:${input.receivedAmountMinor}:${storageKey}`, 'utf8').digest('hex')
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO bank_transfer_claim (
           tenant_id, payment_request_id, source, currency, amount_minor,
           payer_reference, paid_on, slip_storage_key, slip_sha256,
           slip_mime_type, slip_size_bytes, submitted_by
         ) VALUES (
           app_tenant_id(), $1::uuid, 'MERCHANT', $2, $3::bigint,
           $4, (now() AT TIME ZONE 'UTC')::date, $5, $6,
           'application/pdf', 1024, app_user_id()
         ) RETURNING id`,
        [pr.id, pr.currency, input.receivedAmountMinor, bankRef, storageKey, sha256Hex],
      )
      slipId = ins.rows[0]?.id ?? ''
      await tx.query(
        `UPDATE bank_transfer_claim
            SET status = 'ACCEPTED',
                reviewed_by = app_user_id(),
                review_note = $3
          WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND id = $2::uuid`,
        [pr.id, slipId, `${bankRef} · ${cleanNote}`.slice(0, 1000)],
      )
    }

    const sumRes = await tx.query<{ accepted_minor: string }>(
      `SELECT coalesce(sum(amount_minor), 0)::text AS accepted_minor
         FROM bank_transfer_claim
        WHERE tenant_id = app_tenant_id()
          AND payment_request_id = $1::uuid
          AND status = 'ACCEPTED'`,
      [pr.id],
    )
    const acceptedTotal = BigInt(sumRes.rows[0]?.accepted_minor ?? '0')
    if (acceptedTotal >= BigInt(pr.amount_minor)) {
      await tx.query(
        `UPDATE payment_request
            SET status = 'SUCCEEDED',
                reconciled_by = app_user_id(),
                reconcile_note = $2
          WHERE tenant_id = app_tenant_id()
            AND id = $1::uuid`,
        [pr.id, `${bankRef} · ${cleanNote}`.slice(0, 1000)],
      )
    } else if (options?.requireFullPayment) {
      // Reconciliation desk: a slip that covers only part of the amount changes nothing (the throw rolls the slip back).
      throw new AppError('conflict', 'slip_partial')
    }

    await notifyPaymentReceived(tx, pr, slipId)

    const receiptId = await appendAuditLog(tx, 'payment_request.mark_offline', 'PAYMENT_REQUEST', pr.id, {
      slipId,
      bankReference: bankRef,
      receivedAmountMinor: input.receivedAmountMinor,
      ...(overrode ? { confirmDuplicate: true } : {}),
    })

    const updatedPr = await loadCorePaymentRequestOrThrow(tx, pr.id)
    const honesty = buildChannelHonesty(updatedPr)
    const bankSlips = await queryBankSlipsForRequest(tx, pr.id)
    const { paidMinor, remainingMinor, reconciliation } = summarizeReconciliationAndPaid(updatedPr, bankSlips)

    return {
      receiptId,
      bankSlip: bankSlips.find((s) => s.id === slipId) ?? null,
      paymentRequest: {
        id: updatedPr.id,
        status: updatedPr.status,
        currency: updatedPr.currency,
        amountMinor: updatedPr.amount_minor,
        paidMinor: paidMinor.toString(),
        remainingMinor: remainingMinor.toString(),
        expiresAt: updatedPr.expires_at.toISOString(),
        paidAtIso: toIso(updatedPr.paid_at),
        statusChangedAt: updatedPr.status_changed_at.toISOString(),
      },
      reconciliation,
      unconnectedFields: honesty.unconnectedFields,
    }
  })
  if (result.bankSlip) await mailBuyerReceipt(db, session, requestId, result.bankSlip.id)
  return result
}

export async function listMerchantPaymentRequestRefunds(db: Db, session: AdminSession, requestId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'read')
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)
    const honesty = buildChannelHonesty(pr)
    const { refunds, summary } = await queryRefundsForRequest(tx, pr, honesty.externalPspConfigured)
    return {
      refunds,
      items: refunds,
      summary,
      pspGatewayConnected: honesty.externalPspConfigured,
      b007Connected: honesty.b007Connected,
      unconnectedFields: honesty.unconnectedFields,
    }
  })
}

export async function createMerchantPaymentRequestRefund(
  db: Db,
  session: AdminSession,
  requestId: string,
  stepUpCode: string | null | undefined,
  input: z.infer<typeof createRefundSchema>,
  verifyStepUp: (db: Db, session: AdminSession, code: string | null | undefined) => Promise<unknown> = verifyStepUpCodeOrThrow,
) {
  await verifyStepUp(db, session, stepUpCode)

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'refund.create', 'write')

    await tx.query(`SELECT id FROM payment_request WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [requestId])
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)

    if (pr.method !== 'PSP' || !pr.provider) {
      throw new AppError('conflict', 'original-route refunds are only supported for PSP payment requests')
    }
    if (pr.status !== 'SUCCEEDED') {
      throw new AppError('conflict', 'only SUCCEEDED payment requests can be refunded')
    }
    if (input.currency && input.currency !== pr.currency) {
      throw new AppError('invalid_input', 'refund currency must match payment request currency')
    }

    const existingSumRes = await tx.query<{ non_failed_minor: string }>(
      `SELECT coalesce(sum(amount_minor), 0)::text AS non_failed_minor
         FROM refund
        WHERE tenant_id = app_tenant_id()
          AND payment_request_id = $1::uuid
          AND status <> 'FAILED'`,
      [pr.id],
    )
    const totalMinor = BigInt(pr.amount_minor)
    const alreadyCommittedMinor = BigInt(existingSumRes.rows[0]?.non_failed_minor ?? '0')
    const requestedMinor = BigInt(input.amountMinor)
    if (requestedMinor <= 0n) {
      throw new AppError('invalid_input', 'refund amountMinor must be positive')
    }
    if (alreadyCommittedMinor + requestedMinor > totalMinor) {
      throw new AppError('conflict', 'refund amount exceeds remaining refundable balance')
    }

    const combinedReason = input.note?.trim() ? `${input.reason.trim()}: ${input.note.trim()}`.slice(0, 500) : input.reason.trim()
    const idemKey = input.idempotencyKey ?? `rfd-${pr.id.replace(/-/g, '').slice(0, 16)}-${randomBytes(8).toString('hex')}`

    // Under the row lock: the same refund still waiting for the provider is a second click, not a second refund.
    const repeat = await tx.query(
      `SELECT 1 FROM refund
        WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND status = 'PENDING' AND amount_minor = $2::bigint AND reason = $3`,
      [pr.id, requestedMinor.toString(), combinedReason],
    )
    if (repeat.rows.length > 0) {
      throw new AppError('conflict', 'an identical refund is already awaiting the payment provider')
    }

    let createdId = ''
    try {
      const ins = await tx.query<{ id: string }>(
        `INSERT INTO refund (
           tenant_id, payment_request_id, provider, currency, amount_minor,
           reason, requested_by, requested_mfa_at, idempotency_key
         ) VALUES (
           app_tenant_id(), $1::uuid, $2, $3, $4::bigint,
           $5, app_user_id(), now(), $6
         ) RETURNING id`,
        [pr.id, pr.provider, pr.currency, requestedMinor.toString(), combinedReason, idemKey],
      )
      createdId = ins.rows[0]?.id ?? ''
    } catch (err) {
      if ((err as { code?: string } | null)?.code === '23505') {
        throw new AppError('conflict', 'duplicate refund idempotencyKey')
      }
      throw err
    }

    const receiptId = await appendAuditLog(tx, 'refund.create', 'PAYMENT_REQUEST', pr.id, {
      refundId: createdId,
      amountMinor: requestedMinor.toString(),
      currency: pr.currency,
      reason: input.reason.trim(),
    })

    const honesty = buildChannelHonesty(pr)
    const { refunds, summary } = await queryRefundsForRequest(tx, pr, honesty.externalPspConfigured)
    const refund = refunds.find((r) => r.id === createdId) ?? null

    return {
      receiptId,
      refund,
      summary,
      pspGatewayConnected: honesty.externalPspConfigured,
      dispatchNote: honesty.externalPspConfigured ? null : 'No payment provider is connected. The refund is recorded here and has not been sent to a provider.',
      unconnectedFields: honesty.unconnectedFields,
    }
  })
}

export async function listMerchantPaymentRequestDisputes(db: Db, session: AdminSession, requestId: string, disputeId?: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'read')
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)
    const honesty = buildChannelHonesty(pr)
    const { disputes, summary } = await queryDisputesForRequest(tx, pr.id, honesty.externalPspConfigured)

    if (disputeId) {
      const target = disputes.find((d) => d.id === disputeId)
      if (!target) throw new AppError('not_found', 'dispute not found')
      return {
        dispute: target,
        paymentRequestStatus: pr.status,
        pspGatewayConnected: honesty.externalPspConfigured,
        unconnectedFields: honesty.unconnectedFields,
      }
    }

    return {
      disputes,
      items: disputes,
      summary,
      paymentRequestStatus: pr.status,
      pspGatewayConnected: honesty.externalPspConfigured,
      unconnectedFields: honesty.unconnectedFields,
    }
  })
}

export async function updateMerchantPaymentRequestDispute(
  db: Db,
  session: AdminSession,
  requestId: string,
  input: z.infer<typeof updateDisputeSchema>,
  routeDisputeId?: string,
  /** Builds the new checklist from the stored one, under the row lock. */
  merge?: (stored: readonly DisputeChecklistItemView[]) => DisputeChecklistItemView[],
) {
  if (input.status === 'WON' || input.status === 'LOST') {
    throw new AppError('forbidden', 'dispute adjudication outcomes WON/LOST can only be recorded by verified PSP callbacks')
  }
  const wantsSubmit = input.submit === true || input.status === 'SUBMITTED'
  if (!input.checklist && !wantsSubmit) {
    throw new AppError('invalid_input', 'at least checklist or submit=true must be provided')
  }

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'refund.create', 'write')
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)

    let targetDisputeId = routeDisputeId ?? input.disputeId ?? null
    if (!targetDisputeId) {
      const openRes = await tx.query<{ id: string }>(
        `SELECT id FROM dispute
          WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid
          ORDER BY (status = 'OPEN') DESC, opened_at DESC
          LIMIT 2`,
        [pr.id],
      )
      if (openRes.rows.length === 0) {
        throw new AppError('not_found', 'no dispute found for this payment request')
      }
      if (openRes.rows.length > 1) {
        throw new AppError('invalid_input', 'disputeId is required when multiple disputes exist on a payment request')
      }
      targetDisputeId = openRes.rows[0]?.id ?? null
    }

    const curRes = await tx.query<{
      id: string
      status: DisputeFourState
      evidence_due_at: Date | null
      evidence_checklist: DisputeChecklistItemView[]
    }>(
      `SELECT id, status, evidence_due_at, evidence_checklist
         FROM dispute
        WHERE tenant_id = app_tenant_id()
          AND payment_request_id = $1::uuid
          AND id = $2::uuid
        FOR UPDATE`,
      [pr.id, targetDisputeId],
    )
    const cur = curRes.rows[0]
    if (!cur) {
      throw new AppError('not_found', 'dispute not found')
    }
    if (cur.status !== 'OPEN') {
      throw new AppError('conflict', `dispute in ${cur.status} state is frozen and cannot modify or resubmit evidence`)
    }
    if (wantsSubmit && cur.evidence_due_at !== null && cur.evidence_due_at.getTime() < Date.now()) {
      throw new AppError('conflict', 'dispute evidence submission deadline has passed')
    }

    const checklist = merge ? merge(cur.evidence_checklist) : input.checklist
    if (checklist) {
      await tx.query(
        `UPDATE dispute
            SET evidence_checklist = $3::jsonb
          WHERE tenant_id = app_tenant_id()
            AND payment_request_id = $1::uuid
            AND id = $2::uuid`,
        [pr.id, cur.id, JSON.stringify(checklist)],
      )
    }

    if (wantsSubmit) {
      await tx.query(
        `UPDATE dispute
            SET status = 'SUBMITTED',
                submitted_by = app_user_id()
          WHERE tenant_id = app_tenant_id()
            AND payment_request_id = $1::uuid
            AND id = $2::uuid`,
        [pr.id, cur.id],
      )
    }

    const receiptId = await appendAuditLog(tx, wantsSubmit ? 'dispute.evidence_submit' : 'dispute.evidence_update', 'PAYMENT_REQUEST', pr.id, {
      disputeId: cur.id,
      submitted: wantsSubmit,
    })

    const honesty = buildChannelHonesty(pr)
    const { disputes, summary } = await queryDisputesForRequest(tx, pr.id, honesty.externalPspConfigured)
    const updated = disputes.find((d) => d.id === cur.id) ?? null

    return {
      receiptId,
      dispute: updated,
      summary,
      pspGatewayConnected: honesty.externalPspConfigured,
      pspEvidenceSyncStatus: honesty.externalPspConfigured ? 'QUEUED_FOR_PSP' : 'LOCAL_RECORDED_PSP_UNCONNECTED',
      unconnectedFields: honesty.unconnectedFields,
    }
  })
}

export async function cancelMerchantPaymentRequest(
  db: Db,
  session: AdminSession,
  requestId: string,
  stepUpCode: string | null | undefined,
  input: z.infer<typeof cancelPaymentRequestSchema>,
) {
  await verifyStepUpCodeOrThrow(db, session, stepUpCode)

  const { untold, ...result } = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'write')

    await tx.query(`SELECT id FROM payment_request WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [requestId])
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)

    if (pr.status !== 'PENDING') {
      throw new AppError('conflict', 'only PENDING payment requests can be voided')
    }

    await tx.query(
      `UPDATE payment_request
          SET status = 'EXPIRED'
        WHERE tenant_id = app_tenant_id()
          AND id = $1::uuid`,
      [pr.id],
    )

    const receiptId = await appendAuditLog(tx, 'payment_request.cancel', 'PAYMENT_REQUEST', pr.id, {
      reason: input.reason.trim(),
    })

    const updated = await loadCorePaymentRequestOrThrow(tx, pr.id)
    // a buyer whom the request mail or a reminder reached is told that it is gone
    const mailed = await tx.query<{ to_email: string; suppressed: boolean }>(
      `SELECT m.to_email, EXISTS (SELECT 1 FROM suppression_list s WHERE s.tenant_id = m.tenant_id AND s.email = lower(m.to_email)) AS suppressed
         FROM outbound_message m
        WHERE m.tenant_id = app_tenant_id() AND m.kind = 'PAYMENT_REQUEST' AND starts_with(m.idempotency_key, 'payreq:' || $1::text || ':')
          AND (m.status IN ('SENT', 'DELIVERED') OR (m.status = 'FAILED' AND m.failure_reason ~ $2))
        ORDER BY m.created_at DESC LIMIT 1`,
      [pr.id, MAYBE_ACCEPTED],
    )
    const reminded = mailed.rows[0]
      ? false
      : (await tx.query('SELECT 1 FROM payment_reminder WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND NOT refused LIMIT 1', [pr.id]))
          .rows.length > 0
    const to =
      mailed.rows[0] ??
      (reminded && pr.buyer_email
        ? {
            to_email: pr.buyer_email,
            suppressed:
              (await tx.query('SELECT 1 FROM suppression_list WHERE tenant_id = app_tenant_id() AND email = lower($1)', [pr.buyer_email])).rows.length > 0,
          }
        : undefined)
    const locale = to
      ? (await tx.query<{ locale: string }>('SELECT locale FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [pr.quote_id])).rows[0]?.locale
      : undefined
    const untold = to
      ? {
          email: to.to_email,
          blocked: to.suppressed || !buildChannelHonesty(pr).b008Connected,
          ...(await buyerSender(tx, pr.quote_id)),
          locale: locale ?? 'en',
          number: pr.quote_number,
          amountMinor: BigInt(pr.amount_minor),
          currency: pr.currency,
        }
      : undefined
    return {
      untold,
      receiptId,
      paymentRequest: {
        id: updated.id,
        status: updated.status,
        amountMinor: updated.amount_minor,
        paidMinor: '0',
        expiresAt: updated.expires_at.toISOString(),
        statusChangedAt: updated.status_changed_at.toISOString(),
      },
    }
  })

  if (!untold) return result
  const sent = !untold.blocked && (await sendMail({ email: untold.email, fromName: untold.seller, replyTo: untold.replyTo, ...paymentCancelledMail(untold) }))
  return { ...result, buyerMail: sent ? ('sent' as const) : ('failed' as const) }
}

export async function patchMerchantPaymentRequest(
  db: Db,
  session: AdminSession,
  requestId: string,
  stepUpCode: string | null | undefined,
  input: z.infer<typeof patchPaymentRequestSchema>,
) {
  await verifyStepUpCodeOrThrow(db, session, stepUpCode)
  if (new Date(input.expiresAt).getTime() <= Date.now()) {
    throw new AppError('invalid_input', 'expiresAt must be in the future')
  }

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'write')

    // quote first, as creating a request and sending a revision do
    await tx.query(
      `SELECT id FROM quote WHERE tenant_id = app_tenant_id()
          AND id = (SELECT quote_id FROM payment_request WHERE tenant_id = app_tenant_id() AND id = $1::uuid) FOR UPDATE`,
      [requestId],
    )
    await tx.query(`SELECT id FROM payment_request WHERE tenant_id = app_tenant_id() AND id = $1::uuid FOR UPDATE`, [requestId])
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)

    if (pr.status !== 'PENDING') {
      throw new AppError('conflict', 'only PENDING payment requests can be reissued')
    }
    if (input.amountMinor !== undefined && BigInt(input.amountMinor) !== BigInt(pr.amount_minor)) {
      throw new AppError('conflict', 'payment request amountMinor is pinned to immutable payment_plan milestone; revise quote to alter amount')
    }

    // 0620 规则：收款请求写定后不可原地修改，作废旧 PENDING 单据并在同一计划里程碑上签发新请求
    await tx.query(`UPDATE payment_request SET status = 'EXPIRED' WHERE tenant_id = app_tenant_id() AND id = $1::uuid`, [pr.id])

    const nextTransferRef = pr.method === 'BANK_TRANSFER' ? `BT-${randomBytes(5).toString('hex').toUpperCase()}` : null
    const nextIdemKey = `reissue-${pr.id.replace(/-/g, '').slice(0, 12)}-${randomBytes(6).toString('hex')}`

    const ins = await tx.query<{ id: string }>(
      `INSERT INTO payment_request (
         tenant_id, plan_id, quote_id, milestone_seq, milestone_kind, label,
         method, psp_connection_id, provider, payout_account_id, payment_link_id,
         currency, amount_minor, livemode, expires_at, allowed_payment_methods, note,
         idempotency_key, transfer_reference, created_by
       ) VALUES (
         app_tenant_id(), $1::uuid, $2::uuid, $3::smallint, $4, $5,
         $6, $7::uuid, $8, $9::uuid, $10::uuid,
         $11, 1, $12::boolean, $13::timestamptz, $14::text[], $15,
         $16, $17, app_user_id()
       ) RETURNING id`,
      [
        pr.plan_id,
        pr.quote_id,
        pr.milestone_seq,
        pr.milestone_kind,
        pr.label,
        pr.method,
        pr.psp_connection_id,
        pr.provider,
        pr.payout_account_id,
        pr.payment_link_id,
        pr.currency,
        pr.livemode,
        input.expiresAt,
        pr.allowed_payment_methods,
        input.note !== undefined ? input.note : pr.note,
        nextIdemKey,
        nextTransferRef,
      ],
    )
    const replacementId = ins.rows[0]?.id ?? ''

    const receiptId = await appendAuditLog(tx, 'payment_request.reissue', 'PAYMENT_REQUEST', replacementId, {
      supersededRequestId: pr.id,
      expiresAt: input.expiresAt,
    })

    const replacement = await loadCorePaymentRequestOrThrow(tx, replacementId)
    return {
      receiptId,
      supersededRequestId: pr.id,
      paymentRequest: {
        id: replacement.id,
        status: replacement.status,
        amountMinor: replacement.amount_minor,
        paidMinor: '0',
        expiresAt: replacement.expires_at.toISOString(),
        label: replacement.label,
        statusChangedAt: replacement.status_changed_at.toISOString(),
      },
    }
  })
}

export async function shareMerchantPaymentRequest(db: Db, session: AdminSession, requestId: string, input: z.infer<typeof sharePaymentRequestSchema>) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'write')
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)
    if (pr.status !== 'PENDING') {
      throw new AppError('conflict', 'only PENDING payment requests can be shared')
    }
    const honesty = buildChannelHonesty(pr)
    const channel = input.channel ?? 'portal'
    const receiptId = await appendAuditLog(tx, 'payment_request.share', 'PAYMENT_REQUEST', pr.id, {
      channel,
      externalCheckoutConnected: Boolean(honesty.effectiveCheckoutUrl),
    })

    return {
      receiptId,
      channel,
      checkoutUrl: honesty.effectiveCheckoutUrl,
      externalCheckoutConnected: Boolean(honesty.effectiveCheckoutUrl),
      unconnectedFields: honesty.unconnectedFields,
      paymentRequest: {
        id: pr.id,
        status: pr.status,
        amountMinor: pr.amount_minor,
        expiresAt: pr.expires_at.toISOString(),
      },
    }
  })
}

export async function remindMerchantPaymentRequest(db: Db, session: AdminSession, requestId: string, input: z.infer<typeof remindPaymentRequestSchema>) {
  const due = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'write')
    const pr = await loadCorePaymentRequestOrThrow(tx, requestId)
    if (pr.status !== 'PENDING') {
      throw new AppError('conflict', 'only PENDING payment requests can send reminders')
    }
    // past the due date only a bank transfer can still be paid (E3-03: the due date belongs to the link)
    if (pr.method !== 'BANK_TRANSFER' && pr.expires_at.getTime() <= Date.now()) {
      throw new AppError('conflict', 'the due date has passed; issue the request again', { reason: 'request_expired' })
    }
    const honesty = buildChannelHonesty(pr)
    if (!honesty.b008Connected) {
      throw new AppError('external_unavailable', 'B008_EMAIL_UNCONNECTED')
    }
    // as on the buyer's page: without an active account there is nothing to pay into
    if (pr.method === 'BANK_TRANSFER') {
      const account = await tx.query(`SELECT 1 FROM payout_account WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND status = 'ACTIVE'`, [
        pr.payout_account_id,
      ])
      if (account.rows.length === 0) {
        throw new AppError('conflict', 'the bank account of this request cannot be shown to the buyer', { reason: 'account_unavailable' })
      }
    }
    if (!pr.buyer_email) {
      throw new AppError('precondition_failed', 'no buyer email associated with quote inquiry')
    }
    const suppressed = await tx.query(`SELECT 1 FROM suppression_list WHERE tenant_id = app_tenant_id() AND lower(email) = lower($1)`, [pr.buyer_email])
    if (suppressed.rows.length > 0) {
      throw new AppError('precondition_failed', 'the buyer is on the do-not-send list')
    }
    const { remainingMinor } = summarizeReconciliationAndPaid(pr, await queryBankSlipsForRequest(tx, pr.id))
    // the link already mailed for this request, while it still opens; no new one is made. An overdue bank transfer is
    // reported as request_expired before the quote is looked at, so the quote is checked here
    const mailed = await tx.query<{ body_text: string }>(
      `SELECT body_text FROM outbound_message
        WHERE tenant_id = app_tenant_id() AND kind = 'PAYMENT_REQUEST' AND starts_with(idempotency_key, 'payreq:' || $1::text || ':')
          AND e3_payment_mail_blocker($1::uuid) IN ('ok', 'request_expired') AND e3_payment_mail_link_current(body_text)
          AND EXISTS (SELECT 1 FROM quote q WHERE q.tenant_id = app_tenant_id() AND q.id = $2::uuid
                         AND (q.status = 'ACCEPTED' OR (q.status IN ('SENT', 'VIEWED') AND q.valid_until > now())))
        ORDER BY created_at DESC LIMIT 1`,
      [pr.id, pr.quote_id],
    )
    const viewUrl = /https?:\/\/\S+/.exec(mailed.rows[0]?.body_text ?? '')?.[0]
    const locale = (await tx.query<{ locale: string }>('SELECT locale FROM quote WHERE tenant_id = app_tenant_id() AND id = $1::uuid', [pr.quote_id])).rows[0]
      ?.locale
    // taken before the mail leaves: 3 in 24 hours per request, however many press at once
    const reserved = (await tx.query<{ id: string | null }>('SELECT e3_reserve_reminder($1::uuid)::text AS id', [pr.id])).rows[0]?.id
    if (!reserved) throw new AppError('conflict', 'the reminder limit for this request is reached', { reason: 'reminder_daily_limit' })
    return { pr, honesty, email: pr.buyer_email, ...(await buyerSender(tx, pr.quote_id)), remainingMinor, viewUrl, locale, reserved }
  })

  const { pr, honesty } = due
  const note = input.note?.trim()
  const sent = await sendMailWithReceipt({
    email: due.email,
    fromName: due.seller,
    replyTo: due.replyTo,
    ...paymentReminderMail({
      locale: due.locale ?? 'en',
      seller: due.seller,
      number: pr.quote_number,
      label: pr.label,
      remainingMinor: due.remainingMinor,
      currency: pr.currency,
      expiresAt: pr.expires_at,
      viewUrl: due.viewUrl,
      paymentUrl: honesty.effectiveCheckoutUrl,
      transferReference: pr.transfer_reference,
      note,
    }),
  })
  if (!sent.ok) {
    // a clear refusal does not count; a timeout or a server fault may have sent it
    if (sent.failure === 'NOT_CONFIGURED' || sent.failure?.startsWith('HTTP_4')) {
      await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) => tx.query('SELECT e3_reminder_refused($1::uuid)', [due.reserved]))
    }
    throw new AppError('external_unavailable', 'the reminder email was not accepted by the mail provider')
  }

  const receiptId = await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) =>
    appendAuditLog(tx, 'payment_request.remind', 'PAYMENT_REQUEST', pr.id, { hasNote: Boolean(note) }),
  )

  return {
    receiptId,
    b008Connected: true,
    unconnectedFields: honesty.unconnectedFields,
    paymentRequest: {
      id: pr.id,
      status: pr.status,
      amountMinor: pr.amount_minor,
      expiresAt: pr.expires_at.toISOString(),
    },
  }
}

/** The file a buyer uploaded with a claim; only for members who may see payments */
export async function readMerchantBankSlipFile(db: Db, session: AdminSession, requestId: string, slipId: string) {
  const file = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await assertTenantPermission(tx, 'payment_request.create', 'read')
    const res = await tx.query<{ mime_type: string; content: Uint8Array }>(
      `SELECT mime_type, content FROM bank_transfer_slip_file
        WHERE tenant_id = app_tenant_id() AND payment_request_id = $1::uuid AND claim_id = $2::uuid`,
      [requestId, slipId],
    )
    const row = res.rows[0]
    if (!row) throw new AppError('not_found', 'bank slip file not found')
    return { mimeType: row.mime_type, content: Buffer.from(row.content) }
  })
  // the buyer's upload is not scanned when it arrives, so it is before a member opens it
  await screenUpload(file.content, 'bank-slip')
  return file
}
