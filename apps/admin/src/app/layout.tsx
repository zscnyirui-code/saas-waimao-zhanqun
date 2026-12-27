import type { Metadata, Viewport } from 'next'
import { NextIntlClientProvider } from 'next-intl'
import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { NavAccessProvider } from '@/components/nav-access'
import { MotionProvider } from '@/components/providers'
import { ToastProvider } from '@/components/ui/toast-viewport'
import { hiddenNavHrefs } from '@/server/nav-access'
import { currentSession } from '@/server/session'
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
  // Navigation only: pages and APIs check the role themselves, so a failed read here just leaves every entry
  const hiddenNav = await currentSession()
    .then((session) => (session ? hiddenNavHrefs(session) : []))
    .catch(() => [])
  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider>
          <MotionProvider>
            <ToastProvider locale={locale}>
              <NavAccessProvider hidden={hiddenNav}>{children}</NavAccessProvider>
            </ToastProvider>
          </MotionProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  )
}
