import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { buildRecoveryScopeKey, type NotificationRecoveryMessages } from './notification-recovery-model'
import { InquiryNotificationRecoveryWorkbench } from './notification-recovery-workbench'

export const dynamic = 'force-dynamic'

function pickInitialInquiryId(raw: string | string[] | undefined): string | null {
  const candidate = Array.isArray(raw) ? raw[0] : raw
  if (typeof candidate !== 'string') return null
  const trimmed = candidate.trim()
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null
}

function RecoveryPageHeader({ copy }: { readonly copy: NotificationRecoveryMessages }) {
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

export default async function InquiryNotificationRecoveryPage({
  searchParams,
}: {
  readonly searchParams?: Promise<{ readonly inquiryId?: string | string[] }>
} = {}) {
  const session = await requireSession()
  const denied = await roleGate(session, 'inquiries', '/inquiries')
  if (denied) return denied
  const [rawLocale, unprovisionedDemo, resolvedSearch] = await Promise.all([
    getLocale(),
    isUnprovisionedLocalDemoSession(session),
    searchParams ?? Promise.resolve<{ readonly inquiryId?: string | string[] }>({}),
  ])

  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages
  const scopeKey = session ? buildRecoveryScopeKey(session.tenantId, session.userId, locale) : locale
  const initialInquiryId = pickInitialInquiryId(resolvedSearch?.inquiryId)

  return await AppShell({
    current: '/inquiries',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <RecoveryPageHeader copy={copy} />

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <InquiryNotificationRecoveryWorkbench key={scopeKey} locale={locale} initialInquiryId={initialInquiryId} />
        )}
      </div>
    ),
  })
}
