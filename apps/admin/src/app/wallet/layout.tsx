import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { AiTermsNote } from '@/components/ai-terms-note'
import { AppShell } from '@/components/app-shell'
import { readAiTerms } from '@/server/ai-terms'
import { requireSession } from '@/server/session'
import { isWalletHidden } from '@/server/wallet-access'

export const dynamic = 'force-dynamic'

/** Every wallet page is closed to editor, sales and viewer: say so instead of rendering the page */
export default async function WalletLayout({ children }: { children: ReactNode }) {
  const session = await requireSession()
  if (!(await isWalletHidden(session))) return children
  const title = (await getTranslations('nav'))('wallet')
  const locale = (await getLocale()) === 'en' ? 'en' : 'zh-CN'
  return (
    <AppShell current="/wallet" title={title}>
      <h1 className="text-2xl font-semibold text-ink">{title}</h1>
      <p role="alert" data-wallet-no-access className="mt-3 text-sm text-ink-muted">
        {locale === 'en'
          ? 'Your role in this workspace cannot see the wallet. Ask the owner, an admin or finance.'
          : '你在这个工作区的角色不能查看钱包。请联系所有者、管理员或财务。'}
      </p>
      {/* A5-04: whoever can use AI may read what it costs, without seeing the wallet */}
      <div className="mt-4">
        <AiTermsNote terms={await readAiTerms(session)} locale={locale} topup={false} />
      </div>
    </AppShell>
  )
}
