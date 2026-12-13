import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { requireSession } from '@/server/session'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

const GUIDE_KEYS = ['channels', 'takeover', 'handoff'] as const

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
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/inquiries">{copy.openInquiries}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/mobile/chat">{copy.openMobileChat}</Link>
            </Button>
          </div>
        </header>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
          <span className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{copy.channelBadge}</span>
          <span className="text-xs text-ink-muted">{copy.windowBadge}</span>
        </div>

        <section className="rounded-[var(--radius-card)] border border-dashed border-line bg-surface p-6 text-center shadow-[var(--shadow-card)] md:p-8">
          <div className="mx-auto max-w-xl space-y-3">
            <h2 className="type-h2 text-ink">{copy.emptyTitle}</h2>
            <p className="text-sm leading-relaxed text-ink-muted">{copy.emptyBody}</p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
              <Button asChild className="min-h-11">
                <Link href="/settings">{copy.openSettings}</Link>
              </Button>
              <Button asChild variant="outline" className="min-h-11">
                <Link href="/inquiries/escalation">{copy.openEscalation}</Link>
              </Button>
            </div>
          </div>
        </section>

        <section aria-labelledby="live-chat-guide-heading" className="space-y-3">
          <h2 id="live-chat-guide-heading" className="type-h2 text-ink">
            {copy.setupHeading}
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {GUIDE_KEYS.map((key) => {
              const card = copy.cards[key]
              return (
                <article key={key} className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
                  <h3 className="type-h3 text-ink">{card.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">{card.desc}</p>
                </article>
              )
            })}
          </div>
        </section>
      </div>
    </AppShell>
  )
}
