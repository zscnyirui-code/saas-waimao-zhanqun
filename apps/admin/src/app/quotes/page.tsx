import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { DisputeEvidence } from './dispute-evidence'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

export default async function QuotesPage() {
  await requireSession()
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const title = t('nav.quotes')

  return (
    <AppShell current="/quotes" title={title}>
      <h1 className="sr-only md:not-sr-only md:text-2xl md:font-semibold">{title}</h1>
      <DisputeEvidence key={randomUUID()} locale={locale} copy={locale === 'en' ? en : zhCN} />
    </AppShell>
  )
}
