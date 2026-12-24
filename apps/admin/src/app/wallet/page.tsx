import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { OpsWalletWorkbench } from '@/components/desktop/ops-wallet-workbench'
import { paymentSandboxEnabled } from '@/server/payment-sandbox'
import { requireSession } from '@/server/session'
import { loadWalletOverview } from '@/server/wallet-overview'
import { SandboxChargeButton } from './sandbox-charge-button'
import topupEn from './topup/messages.en.json'
import topupZh from './topup/messages.zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function WalletPage() {
  const session = await requireSession()
  const title = (await getTranslations('nav'))('wallet')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  const sandbox = (locale === 'en' ? topupEn : topupZh).sandbox
  return (
    <AppShell current="/wallet" title={title}>
      {paymentSandboxEnabled() ? (
        <div data-notice="payment-sandbox" className="mb-4 space-y-1 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4">
          <p className="type-h3 text-ink">{sandbox.noticeTitle}</p>
          <p className="type-caption text-ink">{sandbox.noticeBody}</p>
          <SandboxChargeButton copy={sandbox} locale={locale} />
        </div>
      ) : null}
      <OpsWalletWorkbench locale={locale} defaultTab="overview" overview={await loadWalletOverview(session)} sandboxTopup={paymentSandboxEnabled()} />
    </AppShell>
  )
}
