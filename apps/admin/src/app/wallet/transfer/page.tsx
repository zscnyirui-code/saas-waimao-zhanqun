import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import {
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
} from '@/app/api/wallet/_shared'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { hasConfiguredDatabaseUrl, isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import type { SingleOverrunGrant, TransferSlipReceipt } from './wallet-governance-model'
import { WalletGovernancePanel } from './wallet-governance-panel'

export const dynamic = 'force-dynamic'

export default async function WalletTransferPage() {
  const session = await requireSession()
  const rawLocale = await getLocale()
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = session ? `${toShortWalletCode(session.tenantId, 'TNT')}:${toShortWalletCode(session.userId, 'USR')}:${locale}` : locale

  let initialBalanceCents = 0
  let initialSpentCents = 0
  let initialMonthlyCapCents: number | null = null
  let initialWarning80Enabled = true
  let initialFreeze100Enabled = true
  let initialOverrunGrant: SingleOverrunGrant | null = null
  let walletCurrency: SupportedWalletCurrency = 'CNY'
  let initialSlipRecords: readonly TransferSlipReceipt[] = []
  let liveApiEnabled = false

  if (session && hasConfiguredDatabaseUrl() && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      const db = await getDb()
      const loaded = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
        await requireActiveWalletMemberRole(tx, session)
        const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
        const currency: SupportedWalletCurrency = snapshot.currency ?? 'CNY'
        const divisor = microsPerMinorUnit(currency)
        const availMinor = snapshot.walletOpened ? Number(toBigIntSafe(snapshot.availableMicros) / divisor) : 0
        const spentMinor = snapshot.walletOpened ? Number(toBigIntSafe(snapshot.monthlySpendMicros) / divisor) : 0

        const [budgetRes, topupsRes, overrunRes] = await Promise.all([
          tx.query<{
            limit_micros: string
            warning_80_enabled: boolean
            freeze_100_enabled: boolean
          }>(
            `SELECT limit_micros::text AS limit_micros,
                    COALESCE(warning_80_enabled, true) AS warning_80_enabled,
                    COALESCE(freeze_100_enabled, true) AS freeze_100_enabled
               FROM budget
              WHERE tenant_id = $1::uuid
                AND scope = 'TOTAL'
                AND period = 'MONTHLY'
              LIMIT 1`,
            [session.tenantId],
          ),
          tx.query<{
            id: string
            amount_minor: string
            note: string | null
            created_at: Date | string
          }>(
            `SELECT id::text AS id, amount_minor::text AS amount_minor, note, created_at
               FROM topup
              WHERE tenant_id = $1::uuid
                AND method = 'MANUAL'
                AND status = 'PENDING'
              ORDER BY created_at DESC
              LIMIT 50`,
            [session.tenantId],
          ),
          tx.query<{
            id: string
            overrun_limit_micros: string
            reason: string
            created_at: Date | string
          }>(
            `SELECT id::text AS id, overrun_limit_micros::text AS overrun_limit_micros, reason, created_at
               FROM wallet_overrun_grant
              WHERE tenant_id = $1::uuid
                AND status = 'ACTIVE'
              ORDER BY created_at DESC
              LIMIT 1`,
            [session.tenantId],
          ),
        ])

        const bRow = budgetRes.rows[0]
        const capMinor = bRow ? Number(toBigIntSafe(bRow.limit_micros) / divisor) : null
        const warn80 = bRow ? bRow.warning_80_enabled : true
        const freeze100 = bRow ? bRow.freeze_100_enabled : true

        const fallbackPayerLabel = locale === 'en' ? 'Corporate Remitter' : '企业对公汇款账户'
        const slips: TransferSlipReceipt[] = topupsRes.rows.map((row) => {
          const rawNote = row.note ?? ''
          const sepIdx = rawNote.indexOf(' | ')
          const remRef = (sepIdx >= 0 ? rawNote.slice(0, sepIdx) : rawNote).trim() || toShortWalletCode(row.id, 'TRF')
          const payer = (sepIdx >= 0 ? rawNote.slice(sepIdx + 3) : '').trim() || fallbackPayerLabel
          return {
            receiptId: toShortWalletCode(row.id, 'SLIP'),
            remittanceRef: remRef,
            normalizedRef: remRef.toUpperCase(),
            amountCents: Number(toBigIntSafe(row.amount_minor)),
            payerAccountName: payer,
            fileName: 'transfer-slip.pdf',
            fileSize: 1024,
            fileType: 'application/pdf',
            submittedAt: toIsoString(row.created_at),
            verificationState: 'PENDING_FINANCE_REVIEW' as const,
          }
        })

        const oRow = overrunRes.rows[0]
        const overrunGrant: SingleOverrunGrant | null = oRow
          ? {
              grantId: toShortWalletCode(oRow.id, 'OVR'),
              overrunLimitCents: Number(toBigIntSafe(oRow.overrun_limit_micros) / divisor),
              reason: oRow.reason,
              authorizedAt: toIsoString(oRow.created_at),
              scope: 'SINGLE_BATCH_ONLY',
            }
          : null

        return { availMinor, spentMinor, capMinor, warn80, freeze100, overrunGrant, currency, slips }
      })

      initialBalanceCents = loaded.availMinor
      initialSpentCents = loaded.spentMinor
      initialMonthlyCapCents = loaded.capMinor !== null && loaded.capMinor > 0 ? loaded.capMinor : null
      initialWarning80Enabled = loaded.warn80
      initialFreeze100Enabled = loaded.freeze100
      initialOverrunGrant = loaded.overrunGrant
      walletCurrency = loaded.currency
      initialSlipRecords = loaded.slips
      liveApiEnabled = true
    } catch {
      liveApiEnabled = true
    }
  }

  return (
    <AppShell current="/wallet/transfer" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet">{copy.backToWallet}</Link>
            </Button>
          </div>
        </header>

        <WalletGovernancePanel
          key={scopeKey}
          locale={locale}
          initialBalanceCents={initialBalanceCents}
          initialSpentCents={initialSpentCents}
          initialMonthlyCapCents={initialMonthlyCapCents}
          initialWarning80Enabled={initialWarning80Enabled}
          initialFreeze100Enabled={initialFreeze100Enabled}
          initialOverrunGrant={initialOverrunGrant}
          initialSlipRecords={initialSlipRecords}
          walletCurrency={walletCurrency}
          liveApiEnabled={liveApiEnabled}
        />
      </div>
    </AppShell>
  )
}
