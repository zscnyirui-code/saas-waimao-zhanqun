import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import {
  canWriteWalletFinance,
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
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { buildManualTransferReceipt, type PendingManualTransferRow } from '@/server/manual-transfer-receipt'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  normalizePersistedTransferReceipt,
  type PlatformBeneficiaryAccount,
  type SingleOverrunGrant,
  type TransferSlipReceipt,
} from './wallet-governance-model'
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
  let exact: { balanceMicros: string; spentMicros: string } | undefined
  let initialMonthlyCapCents: number | null = null
  let initialWarning80Enabled = true
  let initialWarningRatioPct = 80
  let beneficiaryAccount: PlatformBeneficiaryAccount | null = null
  let initialFreeze100Enabled = true
  let initialOverrunGrant: SingleOverrunGrant | null = null
  let walletCurrency: SupportedWalletCurrency | null = null
  let remittanceCode: string | null = null
  let initialSlipRecords: readonly TransferSlipReceipt[] = []
  let liveApiEnabled = false
  let readOnly = false

  if (session && isValidUuid(session.tenantId) && isValidUuid(session.userId)) {
    try {
      const db = await getDb()
      const loaded = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const role = await requireActiveWalletMemberRole(tx, session)
        const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
        const currency: SupportedWalletCurrency = snapshot.currency ?? 'CNY'
        const divisor = microsPerMinorUnit(currency)
        const availMinor = snapshot.walletOpened ? Number(toBigIntSafe(snapshot.availableMicros) / divisor) : 0
        const spentMinor = snapshot.walletOpened ? Number(toBigIntSafe(snapshot.monthlySpendMicros) / divisor) : 0

        const [budgetRes, topupsRes, overrunRes, receivingRes] = await Promise.all([
          tx.query<{
            limit_micros: string
            warning_80_enabled: boolean
            warning_ratio_pct: number
            freeze_100_enabled: boolean
          }>(
            `SELECT limit_micros::text AS limit_micros,
                    COALESCE(warning_80_enabled, true) AS warning_80_enabled,
                    warning_ratio_pct,
                    COALESCE(freeze_100_enabled, true) AS freeze_100_enabled
               FROM budget
              WHERE tenant_id = $1::uuid
                AND scope = 'TOTAL'
                AND period = 'MONTHLY'
              LIMIT 1`,
            [session.tenantId],
          ),
          tx.query<PendingManualTransferRow>(
            `SELECT id::text AS id, currency, amount_minor::text AS amount_minor, note, created_at, slip_storage_key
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
          // The platform's own account, saved by its staff: the same row the top-up dialog shows
          tx.query<{ account_name: string; bank_name: string; account_number: string; swift_bic: string | null; currency: string }>(
            'SELECT account_name, bank_name, account_number, swift_bic, currency FROM platform_receiving_account',
          ),
        ])

        const bRow = budgetRes.rows[0]
        const capMinor = bRow ? Number(toBigIntSafe(bRow.limit_micros) / divisor) : null
        const warn80 = bRow ? bRow.warning_80_enabled : true
        const freeze100 = bRow ? bRow.freeze_100_enabled : true

        const slips = topupsRes.rows.flatMap((row) => {
          const receipt = normalizePersistedTransferReceipt(buildManualTransferReceipt(row))
          return receipt ? [receipt] : []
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

        const account = receivingRes.rows[0]
        const receiving: PlatformBeneficiaryAccount | null = account
          ? {
              accountName: account.account_name,
              bankName: account.bank_name,
              // Shown in full, as in the top-up dialog: the merchant has to type it into the bank form
              accountNumberMasked: account.account_number,
              swiftBic: account.swift_bic,
              currency: account.currency,
            }
          : null

        return {
          receiving,
          ratio: bRow?.warning_ratio_pct ?? 80,
          availMinor,
          spentMinor,
          exact: snapshot.walletOpened
            ? { balanceMicros: String(snapshot.availableMicros ?? 0n), spentMicros: String(snapshot.monthlySpendMicros ?? 0n) }
            : undefined,
          capMinor,
          warn80,
          freeze100,
          overrunGrant,
          currency: snapshot.currency,
          remittanceCode: snapshot.remittanceCode,
          slips,
          readOnly: !canWriteWalletFinance(role),
        }
      })

      initialBalanceCents = loaded.availMinor
      initialSpentCents = loaded.spentMinor
      exact = loaded.exact
      initialMonthlyCapCents = loaded.capMinor !== null && loaded.capMinor > 0 ? loaded.capMinor : null
      initialWarning80Enabled = loaded.warn80
      initialWarningRatioPct = loaded.ratio
      beneficiaryAccount = loaded.receiving
      initialFreeze100Enabled = loaded.freeze100
      initialOverrunGrant = loaded.overrunGrant
      walletCurrency = loaded.currency
      remittanceCode = loaded.remittanceCode
      initialSlipRecords = loaded.slips
      liveApiEnabled = true
      readOnly = loaded.readOnly
    } catch {
      walletCurrency = null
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
          {...exact}
          initialMonthlyCapCents={initialMonthlyCapCents}
          initialWarning80Enabled={initialWarning80Enabled}
          initialWarningRatioPct={initialWarningRatioPct}
          beneficiaryAccount={beneficiaryAccount}
          initialFreeze100Enabled={initialFreeze100Enabled}
          initialOverrunGrant={initialOverrunGrant}
          initialSlipRecords={initialSlipRecords}
          walletCurrency={walletCurrency}
          remittanceCode={remittanceCode}
          liveApiEnabled={liveApiEnabled}
          readOnly={readOnly}
        />
      </div>
    </AppShell>
  )
}
