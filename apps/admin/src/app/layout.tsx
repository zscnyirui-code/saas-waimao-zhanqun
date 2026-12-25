import type { Metadata, Viewport } from 'next'
import { NextIntlClientProvider } from 'next-intl'
import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { MotionProvider } from '@/components/providers'
import { ToastProvider } from '@/components/ui/toast-viewport'
import { WalletAccessProvider } from '@/components/wallet-access'
import { currentSession } from '@/server/session'
import { isWalletHidden } from '@/server/wallet-access'
import './globals.css'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common')
  return {
    title: { default: t('appName'), template: `%s · ${t('appName')}` },
    // 后台不给搜索引擎收录
    robots: { index: false, follow: false },
  }
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#4f46e5' }

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale()
  // Navigation only: the wallet APIs and pages check the role themselves, so a failed read here just leaves the link
  const walletHidden = await currentSession()
    .then((session) => (session ? isWalletHidden(session) : false))
    .catch(() => false)
  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider>
          <MotionProvider>
            <ToastProvider locale={locale}>
              <WalletAccessProvider hidden={walletHidden}>{children}</WalletAccessProvider>
            </ToastProvider>
          </MotionProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  )
}
