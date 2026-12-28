import { getLocale, getTranslations } from 'next-intl/server'
import { canWriteWalletFinance } from '@/app/api/wallet/_shared'
import { AiTermsNote } from '@/components/ai-terms-note'
import { AppShell } from '@/components/app-shell'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import { readAiTerms } from '@/server/ai-terms'
import { airwallexSettings, checkPendingTopups } from '@/server/airwallex'
import { getDb } from '@/server/db'
import { loadWalletRole } from '@/server/payment-sandbox'
import { requireSession } from '@/server/session'
import { loadPaymentSandbox, loadWalletOverview } from '@/server/wallet-overview'
import { SandboxChargeButton } from './sandbox-charge-button'
import { SandboxWeeklyReportButton } from './sandbox-weekly-report-button'
import topupEn from './topup/messages.en.json'
import topupZh from './topup/messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function WalletPage() {
  const session = await requireSession()
  if (airwallexSettings()) await checkPendingTopups(await getDb(), session)
  const title = (await getTranslations('nav'))('wallet')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const sandbox = (locale === 'en' ? topupEn : topupZh).sandbox
  const sandboxAllowed = await loadPaymentSandbox(session)
  // The server refuses test payments from other roles and the report from anyone but the owner: do not offer them
  const role = sandboxAllowed ? await loadWalletRole(session) : ''
  const canPay = canWriteWalletFinance(role)
  return (
    <AppShell current="/wallet" title={title}>
      {sandboxAllowed ? (
        <div data-notice="payment-sandbox" className="mb-4 space-y-1 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4">
          <p className="type-h3 text-ink">{sandbox.noticeTitle}</p>
          <p className="type-caption text-ink">{sandbox.noticeBody}</p>
          {canPay ? <SandboxChargeButton copy={sandbox} locale={locale} /> : null}
          {role === 'OWNER' ? <SandboxWeeklyReportButton locale={locale} scope={`${session.tenantId}:${session.userId}`} /> : null}
        </div>
      ) : null}
      <AiTermsNote terms={await readAiTerms(session)} locale={locale} />
      <OpsWalletWorkbench locale={locale} defaultTab="overview" overview={await loadWalletOverview(session)} sandboxTopup={canPay} />
    </AppShell>
  )
}
