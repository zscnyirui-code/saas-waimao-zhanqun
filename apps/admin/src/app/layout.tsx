import type { Metadata, Viewport } from 'next'
import { NextIntlClientProvider } from 'next-intl'
import { getLocale, getTranslations } from 'next-intl/server'
import type { ReactNode } from 'react'
import { MotionProvider } from '@/components/providers'
import { ToastProvider } from '@/components/ui/toast-viewport'
import './globals.css'

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('common')
  return {
    title: { default: t('appName'), template: `%s · ${t('appName')}` },
    // 后台不给搜索引擎收录
    robots: { index: false, follow: false },
  }
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#0b57d0' }

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale()
  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider>
          <MotionProvider>
            <ToastProvider locale={locale}>{children}</ToastProvider>
          </MotionProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  )
}
