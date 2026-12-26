import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LiveChatConsole } from '@/components/live-chat-console'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function LiveChatDesktopPage() {
  await requireSession()
  const [locale, navT] = await Promise.all([getLocale(), getTranslations('nav')])
  const copy = locale === 'en' ? en : zhCN
  const title = navT('liveChat')

  return (
    <AppShell current="/live-chat" title={title}>
      <div className="mx-auto w-full max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{copy.subtitle}</p>
          </div>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/inquiries">{copy.openInquiries}</Link>
          </Button>
        </header>
        <LiveChatConsole locale={locale} />
      </div>
    </AppShell>
  )
}
