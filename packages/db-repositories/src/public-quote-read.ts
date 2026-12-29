// BUYER-QUOTE-CHECKOUT-PG: public read-only buyer quote & milestone checkout verification repository.
// Uses edge entry (app_public) only inside an explicit READ ONLY transaction with transaction-local
// app.buyer_token so 0610/0620 RLS policies strictly enforce tenant binding, SHA-256 token match,
// active status / validity window, and zero PII / private storage key leakage.
import { AppError, toAppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput, toIsoTimestamp } from './helpers.ts'
import { type PublicBankAccountView, readQuoteBankAccountsInTx } from './public-quote-bank-account.ts'

const MIN_BUYER_TOKEN_LEN = 20
const MAX_BUYER_TOKEN_LEN = 256
const MAX_HOSTNAME_LEN = 253

export interface PublicQuoteReadTarget {
  readonly tenantId: string
  readonly siteId?: string | null
  readonly hostname?: string | null
  readonly requireLiveEdgeRoute?: boolean
}

export interface PublicQuoteLineView {
  readonly position: number
  readonly kind: 'ITEM' | 'SHIPPING'
  readonly sku: string | null
  readonly description: string
  readonly quantity: string
  readonly unit: string | null
  readonly unitPriceMinor: string
  readonly amountMinor: string
}

export interface PublicQuotePaymentRequestView {
  readonly id: string
  readonly milestoneSeq: number
  readonly milestoneKind: 'SAMPLE_FEE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM'
  readonly label: string
  readonly method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly currency: string
  readonly amountMinor: string
  readonly status: string
  readonly expiresAtIso: string
  readonly allowedPaymentMethods: readonly string[]
  readonly note: string | null
  readonly checkoutUrl: string | null
  readonly transferReference: string | null
  readonly paidAtIso: string | null
  /** What the seller confirmed as received and still holds, and what is still due, in minor units of `currency` */
  readonly receivedMinor: string
  readonly stillDueMinor: string
  /** Bank transfers sent back and succeeded provider refunds; `status` reads REFUNDED once nothing is kept */
  readonly returnedMinor: string
  /** The buyer's newest slip was not accepted and nothing has been confirmed or sent for review since */
  readonly slipRejected: boolean
  /** When the buyer's newest slip still waiting for the seller was sent; absent when none waits. Nothing else of the slip. */
  readonly slipSentAtIso?: string
  /** With a slip waiting: whether the stated amounts of the waiting slips reach what is still due. Yes or no only. */
  readonly slipCoversDue?: boolean
  /** PENDING past its due date; only a bank transfer is still shown then */
  readonly overdue: boolean
  /** Only on an unpaid BANK_TRANSFER request whose account is active */
  readonly bankAccount: PublicBankAccountView | null
}

export interface PublicQuoteViewRecord {
  /** Set once the seller has marked the order of this quote as shipped (E3-10) */
  readonly shipment: { readonly shippedAtIso: string; readonly carrier: string | null; readonly trackingNumber: string } | null
  readonly quoteId: string
  readonly tenantId: string
  readonly versionId: string
  readonly kind: 'QUOTE' | 'PROFORMA' | 'SAMPLE'
  readonly quoteNumber: string
  readonly revision: number
  readonly status: 'SENT' | 'VIEWED' | 'ACCEPTED'
  readonly locale: string
  readonly currency: string
  readonly totalMinor: string
  readonly totalAmountMinor: number
  readonly sellerLegalName: string | null
  readonly incoterm: string | null
  readonly incotermPlace: string | null
  readonly paymentTerms: string | null
  readonly leadTime: string | null
  readonly terms: string | null
  readonly validUntilIso: string | null
  readonly sentAtIso: string | null
  readonly issuedAtIso: string
  readonly acceptedAtIso: string | null
  readonly contentSha256: string
  readonly lines: readonly PublicQuoteLineView[]
  readonly paymentRequests: readonly PublicQuotePaymentRequestView[]
}

interface QuoteJoinRow {
  readonly quote_id: string
  readonly tenant_id: string
  readonly kind: 'QUOTE' | 'PROFORMA' | 'SAMPLE'
  readonly quote_number: string | null
  readonly revision: number
  readonly status: 'SENT' | 'VIEWED' | 'ACCEPTED'
  readonly locale: string
  readonly currency: string
  readonly total_minor: string
  readonly valid_until: Date | string | null
  readonly sent_at: Date | string | null
  readonly accepted_at: Date | string | null
  readonly version_id: string
  readonly document: unknown
  readonly content_sha256: string
  readonly issued_at: Date | string
}

interface PaymentRequestRow {
  readonly id: string
  readonly milestone_seq: number
  readonly milestone_kind: 'SAMPLE_FEE' | 'DEPOSIT' | 'BALANCE' | 'CUSTOM'
  readonly label: string
  readonly method: 'PSP' | 'BANK_TRANSFER' | 'PAYMENT_LINK'
  readonly currency: string
  readonly amount_minor: string
  readonly status: string
  readonly expires_at: Date | string
  readonly allowed_payment_methods: readonly string[] | null
  readonly note: string | null
  readonly checkout_url: string | null
  readonly transfer_reference: string | null
  readonly paid_at: Date | string | null
  readonly accepted_minor: string
  readonly returned_minor: string
  readonly slip_rejected: boolean
  readonly slip_sent_at: Date | string | null
  readonly slip_waiting_minor: string
  readonly overdue: boolean
}

interface EdgeRouteBindingRow {
  readonly tenant_id: string
  readonly site_id: string
  readonly release_id: string | null
  readonly site_status: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeOptionalHostname(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') {
    throw new AppError('invalid_input', 'hostname must be a string')
  }
  const normalized = raw.trim().toLowerCase().replace(/\.+$/, '')
  if (!normalized) return null
  if (normalized.length > MAX_HOSTNAME_LEN || /[\s\0/\\]/.test(normalized)) {
    throw new AppError('invalid_input', 'Invalid hostname')
  }
  return normalized
}

function readOptionalTrimmedText(value: unknown, maxLen: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed
}

function readMinorText(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return String(Math.trunc(value))
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return value.trim()
  }
  return '0'
}

function readQuantityText(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return String(value)
  }
  if (typeof value === 'string' && /^(?:[1-9]\d*|0)(?:\.\d+)?$/.test(value.trim())) {
    return value.trim()
  }
  return '1'
}

function parseFrozenLines(rawLines: unknown): readonly PublicQuoteLineView[] {
  if (!Array.isArray(rawLines)) return []
  const out: PublicQuoteLineView[] = []
  for (let idx = 0; idx < rawLines.length && idx < 200; idx += 1) {
    const item = rawLines[idx]
    if (!isPlainObject(item)) continue
    const description = readOptionalTrimmedText(item.description, 2000)
    if (!description) continue
    const rawPos = typeof item.position === 'number' && Number.isInteger(item.position) && item.position >= 0 ? item.position : idx
    const kind = item.kind === 'SHIPPING' ? 'SHIPPING' : 'ITEM'
    const sku = readOptionalTrimmedText(item.sku ?? item.model_no ?? item.modelNo, 120)
    const unit = readOptionalTrimmedText(item.unit, 30)
    const unitPriceMinor = readMinorText(item.unit_price_minor ?? item.unitPriceMinor)
    const amountMinor = readMinorText(item.amount_minor ?? item.amountMinor)
    out.push({
      position: rawPos,
      kind,
      sku,
      description,
      quantity: readQuantityText(item.quantity),
      unit,
      unitPriceMinor,
      amountMinor,
    })
  }
  return out
}

function parseFrozenDocument(doc: unknown) {
  const rec = isPlainObject(doc) ? doc : {}
  return {
    sellerLegalName: readOptionalTrimmedText(rec.sellerLegalName ?? rec.seller_legal_name ?? rec.seller, 300),
    incoterm: readOptionalTrimmedText(rec.incoterm, 16),
    incotermPlace: readOptionalTrimmedText(rec.incotermPlace ?? rec.incoterm_place, 200),
    paymentTerms: readOptionalTrimmedText(rec.paymentTerms ?? rec.payment_terms, 2000),
    leadTime: readOptionalTrimmedText(rec.leadTime ?? rec.lead_time, 200),
    terms: readOptionalTrimmedText(rec.terms, 50_000),
    lines: parseFrozenLines(rec.lines),
  }
}

/** Refuses a host whose published route belongs to another tenant or site, or is not live. */
export async function assertQuoteRouteInTx(
  tx: Tx,
  target: { readonly tenantId: string; readonly siteId: string | null; readonly hostname: string | null; readonly requireLiveEdgeRoute?: boolean },
): Promise<void> {
  if (target.hostname === null) return
  const routeRes = await tx.query<EdgeRouteBindingRow>(
    `SELECT tenant_id, site_id, release_id, site_status
       FROM public.edge_route
      WHERE hostname = $1`,
    [target.hostname],
  )
  const routeRow = routeRes.rows[0]
  if (!routeRow) {
    if (target.requireLiveEdgeRoute) throw new AppError('not_found', 'Published storefront route not found')
    return
  }
  if (
    routeRow.tenant_id.toLowerCase() !== target.tenantId ||
    (target.siteId !== null && routeRow.site_id.toLowerCase() !== target.siteId) ||
    routeRow.site_status === 'FROZEN' ||
    routeRow.site_status === 'OFFLINE' ||
    !routeRow.release_id
  ) {
    throw new AppError('not_found', 'Quote not found for this storefront')
  }
}

export function checkBuyerToken(buyerToken: unknown): string {
  const token = typeof buyerToken === 'string' ? buyerToken.trim() : ''
  if (token.length < MIN_BUYER_TOKEN_LEN || token.length > MAX_BUYER_TOKEN_LEN || /[\s\0]/.test(token)) {
    throw new AppError('not_found', 'Quote not found')
  }
  return token
}

/**
 * A settled request is received in full; otherwise only confirmed slips count, never more than the amount asked.
 * Money sent back comes off what arrived (an overpayment first), as on the merchant side. A request that had money
 * returned is closed: nothing is due on it and it offers no way to pay.
 */
function moneyState(pr: PaymentRequestRow) {
  const amount = BigInt(pr.amount_minor)
  const accepted = BigInt(pr.accepted_minor)
  const returned = BigInt(pr.returned_minor)
  const settled = pr.status === 'SUCCEEDED' || pr.status === 'REFUNDED' || pr.status === 'DISPUTED'
  const arrived = settled && accepted < amount ? amount : accepted
  const left = arrived > returned ? arrived - returned : 0n
  const kept = left > amount ? amount : left
  return {
    status: returned > 0n && kept === 0n ? 'REFUNDED' : pr.status,
    receivedMinor: String(kept),
    stillDueMinor: String(returned > 0n ? 0n : amount - kept),
    returnedMinor: String(returned),
    // a provider's hosted page stays stored after payment; it is offered only while the request still takes money
    checkoutUrl: returned === 0n && (pr.status === 'PENDING' || pr.status === 'PROCESSING') ? pr.checkout_url : null,
  }
}

/**
 * Public read-only buyer quote & active payment request reader (`app_public` / edge entry).
 * Verifies tenant & optional edge_route site binding and sets transaction-local `app.buyer_token`
 * inside a `READ ONLY` transaction so PostgreSQL RLS (`0610` / `0620`) blocks cross-tenant,
 * forged, draft, revised, or expired quotes without leaking any buyer PII or private PDF keys.
 */
export async function readPublicQuoteByTokenInDb(db: Db, target: PublicQuoteReadTarget, buyerToken: string): Promise<PublicQuoteViewRecord> {
  if (db.roles.length !== 1 || db.roles[0] !== 'app_public') {
    throw new AppError('forbidden', 'Edge entry required')
  }
  if (!isPlainObject(target)) {
    throw new AppError('invalid_input', 'Invalid quote read target')
  }

  const tenantId = assertUuidInput(target.tenantId, 'tenantId')
  const siteId = target.siteId === undefined || target.siteId === null ? null : assertUuidInput(target.siteId, 'siteId')
  const hostname = normalizeOptionalHostname(target.hostname)
  const requireLiveEdgeRoute = target.requireLiveEdgeRoute === true

  const normalizedToken = checkBuyerToken(buyerToken)

  try {
    return await db.asPublic({ tenantId }, async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY')
      await tx.query("SELECT set_config('app.buyer_token', $1, true)", [normalizedToken])

      await assertQuoteRouteInTx(tx, { tenantId, siteId, hostname, requireLiveEdgeRoute })

      const quoteRes = await tx.query<QuoteJoinRow>(
        `SELECT q.id AS quote_id,
                q.tenant_id,
                q.kind,
                q.number AS quote_number,
                q.revision,
                q.status,
                q.locale,
                q.currency,
                q.total_minor::text AS total_minor,
                q.valid_until,
                q.sent_at,
                q.accepted_at,
                qv.id AS version_id,
                qv.document,
                encode(qv.content_sha256, 'hex') AS content_sha256,
                qv.issued_at
           FROM public.quote q
           JOIN public.quote_version qv
             ON qv.tenant_id = q.tenant_id
            AND qv.quote_id = q.id
          WHERE q.tenant_id = $1::uuid
          LIMIT 2`,
        [tenantId],
      )

      if (quoteRes.rows.length !== 1) {
        throw new AppError('not_found', 'Quote not found')
      }
      const q = quoteRes.rows[0]
      if (!q || q.tenant_id.toLowerCase() !== tenantId || !q.quote_number || (q.status !== 'SENT' && q.status !== 'VIEWED' && q.status !== 'ACCEPTED')) {
        throw new AppError('not_found', 'Quote not found')
      }

      // A PAYMENT_LINK request has no checkout_url: the address is the merchant's stored link, offered only while unpaid.
      // RLS (1214) hides disabled links and links that are not attached to a request this token can see.
      const prRes = await tx.query<PaymentRequestRow>(
        `SELECT r.id,
                r.milestone_seq,
                r.milestone_kind,
                r.label,
                r.method,
                r.currency,
                r.amount_minor::text AS amount_minor,
                r.status,
                r.expires_at,
                (r.status = 'PENDING' AND r.expires_at <= now()) AS overdue,
                r.allowed_payment_methods,
                r.note,
                coalesce(r.checkout_url, CASE WHEN r.status = 'PENDING' THEN l.url END) AS checkout_url,
                r.transfer_reference,
                r.paid_at,
                (SELECT coalesce(sum(c.amount_minor), 0)::text FROM public.e3_buyer_slip_outcomes() c
                  WHERE c.payment_request_id = r.id AND c.status = 'ACCEPTED') AS accepted_minor,
                (SELECT coalesce(sum(b.returned_minor), 0)::text FROM public.e3_buyer_sent_back() b
                  WHERE b.payment_request_id = r.id) AS returned_minor,
                (r.status = 'PENDING' AND EXISTS (
                   SELECT 1 FROM public.e3_buyer_slip_outcomes() x
                    WHERE x.payment_request_id = r.id AND x.source = 'BUYER' AND x.status = 'REJECTED'
                      AND NOT EXISTS (SELECT 1 FROM public.e3_buyer_slip_outcomes() n
                                       WHERE n.payment_request_id = r.id
                                         AND (n.status = 'SUBMITTED' OR (n.created_at > x.created_at
                                              AND (n.status = 'ACCEPTED' OR n.source = 'BUYER')))))) AS slip_rejected,
                (SELECT max(w.created_at) FROM public.e3_buyer_slip_outcomes() w
                  WHERE r.status = 'PENDING' AND w.payment_request_id = r.id AND w.source = 'BUYER' AND w.status = 'SUBMITTED') AS slip_sent_at,
                (SELECT coalesce(sum(w.amount_minor), 0)::text FROM public.e3_buyer_slip_outcomes() w
                  WHERE w.payment_request_id = r.id AND w.source = 'BUYER' AND w.status = 'SUBMITTED') AS slip_waiting_minor
           FROM public.payment_request r
           LEFT JOIN public.payment_link l ON l.tenant_id = r.tenant_id AND l.id = r.payment_link_id
          WHERE r.tenant_id = $1::uuid
            AND r.quote_id = $2::uuid
          ORDER BY r.milestone_seq ASC, r.id ASC`,
        [tenantId, q.quote_id],
      )

      const bankAccounts = await readQuoteBankAccountsInTx(tx, tenantId, q.quote_id)
      const shipped = (
        await tx.query<{ shipped_at: Date | string; carrier: string | null; tracking_number: string }>(
          'SELECT shipped_at, carrier, tracking_number FROM public.e3_buyer_shipment()',
        )
      ).rows[0]
      const frozen = parseFrozenDocument(q.document)
      const parsedTotalNum = Number(q.total_minor)
      const totalAmountMinor = Number.isSafeInteger(parsedTotalNum) ? parsedTotalNum : 0

      return {
        quoteId: q.quote_id,
        shipment: shipped
          ? { shippedAtIso: toIsoTimestamp(shipped.shipped_at) ?? '', carrier: shipped.carrier, trackingNumber: shipped.tracking_number }
          : null,
        tenantId,
        versionId: q.version_id,
        kind: q.kind,
        quoteNumber: q.quote_number,
        revision: Number(q.revision),
        status: q.status,
        locale: q.locale,
        currency: q.currency,
        totalMinor: q.total_minor,
        totalAmountMinor,
        sellerLegalName: frozen.sellerLegalName,
        incoterm: frozen.incoterm,
        incotermPlace: frozen.incotermPlace,
        paymentTerms: frozen.paymentTerms,
        leadTime: frozen.leadTime,
        terms: frozen.terms,
        validUntilIso: toIsoTimestamp(q.valid_until),
        sentAtIso: toIsoTimestamp(q.sent_at),
        issuedAtIso: toIsoTimestamp(q.issued_at) ?? new Date(0).toISOString(),
        acceptedAtIso: toIsoTimestamp(q.accepted_at),
        contentSha256: q.content_sha256,
        lines: frozen.lines,
        paymentRequests: prRes.rows.map((pr) => ({
          slipRejected: pr.slip_rejected === true,
          ...(pr.slip_sent_at
            ? { slipSentAtIso: toIsoTimestamp(pr.slip_sent_at) ?? '', slipCoversDue: BigInt(pr.slip_waiting_minor) >= BigInt(moneyState(pr).stillDueMinor) }
            : {}),
          overdue: pr.overdue === true,
          id: pr.id,
          milestoneSeq: Number(pr.milestone_seq),
          milestoneKind: pr.milestone_kind,
          label: pr.label,
          method: pr.method,
          currency: pr.currency,
          amountMinor: pr.amount_minor,
          expiresAtIso: toIsoTimestamp(pr.expires_at) ?? new Date(0).toISOString(),
          allowedPaymentMethods: Array.isArray(pr.allowed_payment_methods) ? [...pr.allowed_payment_methods] : [],
          note: pr.note,
          ...moneyState(pr),
          transferReference: pr.transfer_reference,
          paidAtIso: toIsoTimestamp(pr.paid_at),
          bankAccount: bankAccounts.get(pr.id) ?? null,
        })),
      }
    })
  } catch (err) {
    throw toAppError(err)
  }
}
