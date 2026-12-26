import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { microsPerMinorUnit, readWalletFinancialSnapshotInTx, requireActiveWalletMemberRole, toBigIntSafe, toShortWalletCode } from '@/app/api/wallet/_shared'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type AdminSession, requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildScopeHashKey } from './wallet-live-model'
import { WalletLiveWorkbench } from './wallet-live-workbench'

export const dynamic = 'force-dynamic'

const ADJUSTMENTS_PAGE_SIZE = 50

async function readInitialUsageLedgerWallet(session: AdminSession): Promise<Record<string, unknown> | undefined> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) {
    return undefined
  }
  try {
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const role = await requireActiveWalletMemberRole(tx, session)
      const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const perMinor = microsPerMinorUnit(wallet.currency)
      const cap = await tx.query<{ limit_micros: string }>(
        "SELECT limit_micros::text AS limit_micros FROM budget WHERE tenant_id = $1::uuid AND scope = 'TOTAL' AND period = 'MONTHLY' LIMIT 1",
        [session.tenantId],
      )
      const adjustmentTotal = await tx.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM wallet_ledger WHERE tenant_id = $1::uuid AND kind IN ('ADJUSTMENT', 'COMPENSATION')",
        [session.tenantId],
      )
      const adjustments = await tx.query<{ id: string; at: string; amount: string; reason: string | null }>(
        `SELECT l.id::text AS id, to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') AS at, l.amount_micros::text AS amount,
                COALESCE(l.reason, g.reason) AS reason
           FROM wallet_ledger l
           LEFT JOIN credit_grant g ON g.tenant_id = l.tenant_id AND g.id = l.credit_grant_id
          WHERE l.tenant_id = $1::uuid AND l.kind IN ('ADJUSTMENT', 'COMPENSATION')
          ORDER BY l.seq DESC LIMIT $2 OFFSET 0`,
        [session.tenantId, ADJUSTMENTS_PAGE_SIZE],
      )
      const limit = cap.rows[0]?.limit_micros
      return {
        connected: true,
        walletOpened: wallet.walletOpened,
        canWrite: ['OWNER', 'ADMIN', 'FINANCE'].includes(role),
        pspConfigured: false,
        currency: wallet.walletOpened ? wallet.currency : null,
        availableBalanceMicros: String(wallet.availableMicros ?? 0n),
        monthlyUsageMicros: String(wallet.monthlySpendMicros ?? 0n),
        monthlyBudgetCapMicros: limit ?? null,
        availableBalanceMinor: String((wallet.availableMicros ?? 0n) / perMinor),
        monthlyUsageMinor: String((wallet.monthlySpendMicros ?? 0n) / perMinor),
        monthlyBudgetCapMinor: limit === undefined ? null : String(toBigIntSafe(limit) / perMinor),
        adjustmentsPage: 1,
        adjustmentsTotalPages: Math.max(1, Math.ceil((adjustmentTotal.rows[0]?.n ?? 0) / ADJUSTMENTS_PAGE_SIZE)),
        adjustments: adjustments.rows.map((row) => {
          const micros = toBigIntSafe(row.amount)
          return {
            id: toShortWalletCode(row.id, 'ADJ'),
            recordedAt: row.at,
            direction: micros < 0n ? 'DEBIT' : 'CREDIT',
            deltaMicros: String(micros < 0n ? -micros : micros),
            deltaMinor: String((micros < 0n ? -micros : micros) / perMinor),
            reason: row.reason ?? '',
          }
        }),
      }
    })
  } catch {
    return undefined
  }
}

export default async function WalletUsageLedgerPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = session ? buildScopeHashKey(session.tenantId, session.userId, locale) : locale
  const initialWallet = !unprovisionedDemo && session ? await readInitialUsageLedgerWallet(session) : undefined

  return await AppShell({
    current: '/wallet/usage-ledger',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet" className="min-h-11">
                {copy.nav.backToWallet}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/transfer" className="min-h-11">
                {copy.nav.openTransfer}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/billing" className="min-h-11">
                {copy.nav.openBilling}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/cost-cap" className="min-h-11">
                {copy.nav.openCostCap}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <WalletLiveWorkbench key={scopeKey} locale={locale} {...(initialWallet ? { initialWallet, autoFetch: true } : {})} />
        )}
      </div>
    ),
  })
}
