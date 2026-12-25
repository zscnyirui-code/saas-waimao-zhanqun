import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import { microsPerMinorUnit, readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole, toShortWalletCode } from '../../api/wallet/_shared'
import {
  type BillingAdjustmentEntryInput,
  type BillingDocumentRecordInput,
  containsRawUuid,
  type UsageLineItemInput,
  validateBillingPeriod,
} from './wallet-billing-model'

const SANDBOX_TASK = 'sandbox.test_charge'
// Hundredths of the wallet major unit: formatBillingCents formats every amount with two decimals
const toCents = (micros: string | bigint): number => Math.round(Number(micros) / 10_000)

function minorToBillingCents(rawMinor: string | number | bigint, currency: string | null | undefined): number {
  const minor = Number(rawMinor)
  if (!Number.isFinite(minor) || minor <= 0) return 0
  // Zero-decimal currencies (e.g. VND: 1 minor = 1,000,000 micros) scale by 100 into hundredths for formatBillingCents
  const factor = microsPerMinorUnit(currency) === 1_000_000n ? 100 : 1
  return Math.round(minor * factor)
}

export async function readBillingLedger(session: AdminSession) {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireActiveWalletMemberRole(tx, session)
    const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
    const [res, profileRes, invoiceRefsRes, invoiceAppsRes, disputeTicketsRes] = await Promise.all([
      tx.query<{
        id: string
        kind: 'USAGE' | 'ADJUSTMENT' | 'COMPENSATION'
        amount_micros: string
        occurred: string
        charge_kind: string | null
        task_key: string | null
        input_tokens: string | null
        output_tokens: string | null
        reason: string | null
      }>(
        `SELECT l.id, l.kind, l.amount_micros::text AS amount_micros,
                to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred,
                u.charge_kind, u.task_key, u.input_tokens::text AS input_tokens, u.output_tokens::text AS output_tokens, l.reason
           FROM wallet_ledger l
           LEFT JOIN LATERAL (SELECT * FROM usage_charge x WHERE x.tenant_id = l.tenant_id AND (x.id = l.usage_charge_id OR x.hold_id = l.hold_id) LIMIT 1) u ON true
          WHERE l.tenant_id = $1::uuid
            AND l.kind IN ('USAGE', 'ADJUSTMENT', 'COMPENSATION')
            AND l.reverses_entry_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id)
            AND l.created_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '2 months'
          ORDER BY l.seq DESC`,
        [session.tenantId],
      ),
      tx.query<{ legal_name: string; tax_id: string; registered_address: string; billing_email: string }>(
        'SELECT legal_name, tax_id, registered_address, billing_email FROM invoice_profile WHERE tenant_id = $1::uuid LIMIT 1',
        [session.tenantId],
      ),
      tx.query<{
        id: string
        doc_type: string
        number: string
        currency: string
        total_minor: string
        period: string
        issued_date: string
        file_storage_key: string | null
      }>(
        `SELECT id::text AS id,
                doc_type,
                number,
                currency,
                total_minor::text AS total_minor,
                to_char(COALESCE(period_start::timestamp, issued_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS period,
                to_char(issued_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS issued_date,
                file_storage_key
           FROM invoice_ref
          WHERE tenant_id = $1::uuid
            AND voided_at IS NULL
          ORDER BY issued_at DESC, id DESC
          LIMIT 100`,
        [session.tenantId],
      ),
      tx.query<{
        id: string
        status: string
        invoice_title: string | null
        amount_range_note: string | null
        period: string
        issued_date: string
      }>(
        `SELECT id::text AS id,
                status,
                context ->> 'invoiceTitle' AS invoice_title,
                context ->> 'amountRangeNote' AS amount_range_note,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM') AS period,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS issued_date
           FROM ticket
          WHERE tenant_id = $1::uuid
            AND category = 'PAYMENT'
            AND context ->> 'requestKind' = 'WALLET_INVOICE_APPLICATION'
          ORDER BY created_at DESC, id DESC
          LIMIT 50`,
        [session.tenantId],
      ),
      tx.query<{
        id: string
        charge_ref: string | null
      }>(
        `SELECT id::text AS id,
                context ->> 'chargeRef' AS charge_ref
           FROM ticket
          WHERE tenant_id = $1::uuid
            AND category = 'BILLING_DISPUTE'
            AND status NOT IN ('RESOLVED', 'CLOSED')
          ORDER BY created_at DESC
          LIMIT 100`,
        [session.tenantId],
      ),
    ])

    const disputedRefs = new Set<string>()
    for (const d of disputeTicketsRes.rows) {
      const ref = (d.charge_ref ?? '').trim().toUpperCase()
      if (ref) disputedRefs.add(ref)
    }

    const usageItems: UsageLineItemInput[] = []
    const adjustments: BillingAdjustmentEntryInput[] = []
    const periodRollups = new Map<string, { modelCents: number; passThroughCents: number; adjustmentCents: number; latestDate: string }>()

    const ensureRollup = (period: string, dateStr: string) => {
      const existing = periodRollups.get(period)
      if (existing) {
        if (dateStr > existing.latestDate) existing.latestDate = dateStr
        return existing
      }
      const created = { modelCents: 0, passThroughCents: 0, adjustmentCents: 0, latestDate: dateStr }
      periodRollups.set(period, created)
      return created
    }

    for (const row of res.rows) {
      const period = row.occurred.slice(0, 7)
      const dateStr = row.occurred.slice(0, 10)
      if (row.kind !== 'USAGE') {
        const deltaCents = -toCents(row.amount_micros)
        adjustments.push({ id: row.id, period, recordedAt: row.occurred, reason: row.reason ?? row.kind, deltaCents })
        const rollup = ensureRollup(period, dateStr)
        rollup.adjustmentCents += deltaCents
        continue
      }
      const sandbox = row.task_key === SANDBOX_TASK
      const tokens = Number(row.input_tokens ?? 0) + Number(row.output_tokens ?? 0)
      const amountCents = -toCents(row.amount_micros)
      const category = row.charge_kind === 'MODEL' ? 'model' : 'pass_through'
      usageItems.push({
        id: row.id,
        period,
        occurredAt: row.occurred,
        category,
        modelOrChannel: sandbox ? 'SANDBOX test charge (no real money)' : (row.task_key ?? row.kind),
        tokensCount: tokens > 0 ? tokens : null,
        unitRateNote: sandbox ? 'SANDBOX' : (row.charge_kind ?? ''),
        taskId: row.id,
        amountCents,
      })
      const rollup = ensureRollup(period, dateStr)
      if (category === 'model') rollup.modelCents += amountCents
      else rollup.passThroughCents += amountCents
    }

    const statements: BillingDocumentRecordInput[] = []

    for (const inv of invoiceRefsRes.rows) {
      const shortRef = toShortWalletCode(inv.id, 'INV')
      const cleanNumber = inv.number.trim()
      const isDisputed = disputedRefs.has(shortRef.toUpperCase()) || disputedRefs.has(cleanNumber.toUpperCase())
      const rawFileKey = (inv.file_storage_key ?? '').trim()
      const hasSafeDownloadUrl = /^(\/|https:\/\/)/i.test(rawFileKey) && !containsRawUuid(rawFileKey)
      statements.push({
        id: shortRef,
        period: inv.period,
        issuedDate: inv.issued_date,
        kind: 'official_invoice',
        title: inv.doc_type === 'RECEIPT' ? `Top-Up Receipt · ${cleanNumber}` : `Official Invoice · ${cleanNumber}`,
        amountCents: minorToBillingCents(inv.total_minor, inv.currency),
        status: isDisputed ? 'DISPUTED' : 'ISSUED',
        officialInvoiceRef: cleanNumber,
        attachmentUrl: hasSafeDownloadUrl ? rawFileKey : null,
        attachmentTrusted: true,
      })
    }

    for (const app of invoiceAppsRes.rows) {
      const shortRef = toShortWalletCode(app.id, 'INV')
      const isDisputed = disputedRefs.has(shortRef.toUpperCase())
      const rollup = periodRollups.get(app.period)
      const periodNetCents = rollup ? Math.max(0, rollup.modelCents + rollup.passThroughCents + rollup.adjustmentCents) : 0
      const cleanTitle = (app.invoice_title ?? 'Invoice Application').trim()
      const cleanScope = (app.amount_range_note ?? '').trim()
      statements.push({
        id: shortRef,
        period: app.period,
        issuedDate: app.issued_date,
        kind: 'official_invoice',
        title: cleanScope ? `${cleanTitle} (${cleanScope})`.slice(0, 180) : cleanTitle.slice(0, 180),
        amountCents: periodNetCents,
        status: isDisputed ? 'DISPUTED' : app.status === 'RESOLVED' || app.status === 'CLOSED' ? 'ISSUED' : 'PENDING_REVIEW',
        officialInvoiceRef: null,
        attachmentUrl: null,
        attachmentTrusted: true,
      })
    }

    for (const [period, rollup] of [...periodRollups.entries()].sort((a, b) => b[0].localeCompare(a[0]))) {
      const stmRef = `STM-${period.replace('-', '')}`
      const isDisputed = disputedRefs.has(stmRef.toUpperCase())
      const netCents = Math.max(0, rollup.modelCents + rollup.passThroughCents + rollup.adjustmentCents)
      statements.push({
        id: stmRef,
        period,
        issuedDate: rollup.latestDate,
        kind: 'sample_statement',
        title: `${period} Metered Usage & Adjustment Statement`,
        amountCents: netCents,
        modelUsageCents: rollup.modelCents,
        passThroughCents: rollup.passThroughCents,
        adjustmentCents: rollup.adjustmentCents,
        status: isDisputed ? 'DISPUTED' : 'SAMPLE_ONLY',
        officialInvoiceRef: null,
        attachmentUrl: null,
        attachmentTrusted: false,
      })
    }

    const periodSet = new Set<string>(recentBillingPeriods())
    for (const s of statements) {
      if (validateBillingPeriod(s.period)) periodSet.add(s.period.trim())
    }
    for (const u of usageItems) {
      if (validateBillingPeriod(u.period)) periodSet.add(u.period.trim())
    }
    for (const a of adjustments) {
      if (validateBillingPeriod(a.period)) periodSet.add(a.period.trim())
    }
    const availablePeriods = [...periodSet].sort((a, b) => b.localeCompare(a))

    const profile = profileRes.rows[0]

    return {
      taxProfile: profile
        ? { legalTitle: profile.legal_name, taxId: profile.tax_id, billingEmail: profile.billing_email, addressPhone: profile.registered_address }
        : null,
      currency: snapshot.currency,
      balanceCents: snapshot.walletOpened ? toCents(snapshot.availableMicros ?? 0n) : null,
      sandboxCents: toCents(snapshot.sandboxMicros ?? 0n),
      availablePeriods,
      statements,
      usageItems,
      adjustments,
    }
  })
}

/** The current UTC month and the two before it, newest first */
export function recentBillingPeriods(now = new Date()): string[] {
  return [0, 1, 2].map((back) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 7))
}
