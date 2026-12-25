import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { isWalletHidden } from '@/server/wallet-access'

export const dynamic = 'force-dynamic'

/** Every wallet page is closed to editor, sales and viewer: say so instead of rendering the page */
export default async function WalletLayout({ children }: { children: ReactNode }) {
  if (!(await isWalletHidden(await requireSession()))) return children
  const title = (await getTranslations('nav'))('wallet')
  return (
    <AppShell current="/wallet" title={title}>
      <h1 className="text-2xl font-semibold text-ink">{title}</h1>
      <p role="alert" data-wallet-no-access className="mt-3 text-sm text-ink-muted">
        {(await getLocale()) === 'en'
          ? 'Your role in this workspace cannot see the wallet. Ask the owner, an admin or finance.'
          : '你在这个工作区的角色不能查看钱包。请联系所有者、管理员或财务。'}
      </p>
    </AppShell>
  )
}
