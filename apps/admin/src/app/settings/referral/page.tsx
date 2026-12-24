import { isAppError } from '@platform/core'
import { getMyReferralSummaryInDb } from '@platform/db-repositories/referral'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { requireSession } from '@/server/session'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { referralWwwOrigin } from './referral-model'
import { type ReferralSettingsState, ReferralSettingsView } from './referral-view'

export const dynamic = 'force-dynamic'

/** 商户后台 /settings/referral：本店推荐码、分享链接与返利收益（所有者 2026-12-18 决定，ADR-0009；所有者/管理员/财务可见） */
export default async function SettingsReferralPage() {
  const session = await requireSession()
  const rawLocale = await getLocale()
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  let state: ReferralSettingsState
  try {
    const summary = await getMyReferralSummaryInDb(await getDb(), { tenantId: session.tenantId, userId: session.userId })
    state = { kind: 'ready', summary }
  } catch (error) {
    state = isAppError(error) && error.code === 'forbidden' ? { kind: 'forbidden' } : { kind: 'unavailable' }
  }

  return (
    <AppShell current="/settings/referral" title={copy.pageTitle}>
      <div className="mx-auto w-full min-w-0 max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/settings">{copy.backToSettings}</Link>
          </Button>
        </header>
        <ReferralSettingsView locale={locale} state={state} wwwOrigin={referralWwwOrigin(process.env)} />
      </div>
    </AppShell>
  )
}
