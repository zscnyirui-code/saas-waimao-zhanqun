import { randomUUID } from 'node:crypto'
import { getLocale, getTranslations } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { SalesQuotesReadonlyDesktop } from '@/components/desktop/sales-quotes-readonly'
import { requireSession } from '@/server/session'
import { DisputeEvidence } from './dispute-evidence'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export const dynamic = 'force-dynamic'

/** 报价与收款主页面：按 Figma 2:2 D04 (6:578) 呈现只读桌面工作台，原样挂载既有 DisputeEvidence 争议举证队列（完整交互版在 /quotes/editor） */
export default async function QuotesPage() {
  await requireSession()
  const [locale, t] = await Promise.all([getLocale(), getTranslations()])
  const title = t('nav.quotes')

  return (
    <AppShell current="/quotes" title={title}>
      <SalesQuotesReadonlyDesktop locale={locale} title={title}>
        <DisputeEvidence key={randomUUID()} locale={locale} copy={locale === 'en' ? en : zhCN} />
      </SalesQuotesReadonlyDesktop>
    </AppShell>
  )
}
