import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { microsPerMinorUnit, requireActiveWalletMemberRole, toBigIntSafe, toIsoString } from '@/app/api/wallet/_shared'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { type AdminSession, requireSession } from '@/server/session'
import { canDecideWallet } from '@/server/wallet-access'
import { NoWalletNotice } from '../no-wallet-notice'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildScopeHashKey, createBudgetsSnapshotFromCents, type WalletBudgetsSnapshot } from './wallet-budget-overrun-model'
import { WalletBudgetOverrunWorkbench } from './wallet-budget-overrun-workbench'

export const dynamic = 'force-dynamic'

type StoredBudgetScope = 'TOTAL' | 'SOCIAL' | 'INQUIRY' | 'SITE_CHAT' | 'WEEKLY_REPORT'

async function readInitialBudgets(session: AdminSession): Promise<{ readonly budgets: WalletBudgetsSnapshot; readonly currency: string | null } | null> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) {
    return null
  }
  try {
    const db = await getDb()
    return await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const walletRes = await tx.query<{ currency: string }>(`SELECT currency FROM wallet WHERE tenant_id = $1::uuid LIMIT 1`, [session.tenantId])
      const currency = walletRes.rows[0]?.currency ?? null
      if (!currency) {
        return {
          currency: null,
          budgets: createBudgetsSnapshotFromCents({
            monthlyTotalCents: 0n,
            socialMarketing: 0n,
            inquiryHandling: 0n,
            siteSupport: 0n,
            weeklyReport: 0n,
            updatedAt: null,
          }),
        }
      }
      const res = await tx.query<{ scope: StoredBudgetScope; limit_micros: string; updated_at: Date | string }>(
        `SELECT scope, limit_micros::text AS limit_micros, updated_at
           FROM budget
          WHERE tenant_id = $1::uuid
            AND period = 'MONTHLY'`,
        [session.tenantId],
      )
      const factor = microsPerMinorUnit(currency)
      const byScope = new Map<StoredBudgetScope, bigint>()
      let latestUpdatedAt: string | null = null
      for (const row of res.rows) {
        byScope.set(row.scope, toBigIntSafe(row.limit_micros) / factor)
        const iso = toIsoString(row.updated_at)
        if (!latestUpdatedAt || iso > latestUpdatedAt) {
          latestUpdatedAt = iso
        }
      }
      return {
        currency,
        budgets: createBudgetsSnapshotFromCents({
          monthlyTotalCents: byScope.get('TOTAL') ?? 0n,
          socialMarketing: byScope.get('SOCIAL') ?? 0n,
          inquiryHandling: byScope.get('INQUIRY') ?? 0n,
          siteSupport: byScope.get('SITE_CHAT') ?? 0n,
          weeklyReport: byScope.get('WEEKLY_REPORT') ?? 0n,
          updatedAt: latestUpdatedAt,
        }),
      }
    })
  } catch {
    return null
  }
}

export default async function WalletBudgetOverrunPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const canDecide = unprovisionedDemo || (await canDecideWallet(session))
  const scopeKey = session ? buildScopeHashKey(session.tenantId, session.userId, locale) : locale
  const initialLoaded = !unprovisionedDemo && session ? await readInitialBudgets(session) : null

  return (
    <AppShell current="/wallet/budget-overrun" title={copy.pageTitle}>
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
              <Link href="/wallet/topup" className="min-h-11">
                {copy.nav.openTopup}
              </Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/wallet/billing" className="min-h-11">
                {copy.nav.openBilling}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : initialLoaded && !initialLoaded.currency ? (
          <NoWalletNotice locale={locale} />
        ) : (
          // The estimate card holds example tasks only: it must not tell a merchant a task was started
          <WalletBudgetOverrunWorkbench
            key={scopeKey}
            locale={locale}
            scopeKey={scopeKey}
            showEstimatePreview={false}
            canDecide={canDecide}
            {...(initialLoaded ? { initialBudgets: initialLoaded.budgets, initialCurrency: initialLoaded.currency } : {})}
          />
        )}
      </div>
    </AppShell>
  )
}
