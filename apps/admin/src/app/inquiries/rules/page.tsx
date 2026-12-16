import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import { buildScopeHashKey, type InquiryRulesMessages } from './inquiry-rules-model'
import { InquiryRulesWorkbench } from './inquiry-rules-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

function InquiryRulesPageHeader({ copy }: { readonly copy: InquiryRulesMessages }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1 space-y-1.5">
        <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" className="ui-press-outline min-h-11">
          <Link href="/inquiries/escalation" className="min-h-11">
            {copy.nav.openEscalation}
          </Link>
        </Button>
        <Button asChild variant="outline" className="ui-press-outline min-h-11">
          <Link href="/inquiries" className="min-h-11">
            {copy.nav.backToInquiries}
          </Link>
        </Button>
      </div>
    </header>
  )
}

export default async function InquiryRulesPage() {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = session ? buildScopeHashKey(session.tenantId, session.userId, locale) : locale

  return (
    <AppShell current="/inquiries" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <InquiryRulesPageHeader copy={copy} />

        {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <InquiryRulesWorkbench key={scopeKey} locale={locale} />}
      </div>
    </AppShell>
  )
}
