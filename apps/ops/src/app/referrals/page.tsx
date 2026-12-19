import type { Metadata } from 'next'
import { getLocale, getTranslations } from 'next-intl/server'
import { LanguageSwitcher } from '@/components/language-switcher'
import { OpsShell } from '@/components/ops-shell'
import { getOpsDb } from '@/server/db'
import {
  listReferralShareConfigInDb,
  listReferralsForOpsInDb,
  type OpsReferralItem,
  type ReferralShareConfigItem,
} from '../../../../../packages/db-repositories/src/referral.ts'
import { setReferralShareRateAction } from './actions'
import enCopy from './messages.en.json'
import zhCopy from './messages.zh-CN.json'
import { requireReferralsOpsSession } from './ops-route-session'
import { canWriteReferralShareRate, type ReferralsStatus, resolveReferralsStatus } from './referrals-model'
import { ReferralsOpsView } from './referrals-view'

export const dynamic = 'force-dynamic'

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getLocale()
  const copy = locale === 'en' ? enCopy : zhCopy
  return { title: copy.pageTitle }
}

/** 平台运营台 /referrals：平台级推荐返利比例（只增不改、写审计）与推荐关系、计提与发放金额（所有者 2026-12-18 决定，ADR-0009） */
export default async function OpsReferralsPage({ searchParams }: { readonly searchParams?: Promise<{ status?: string | string[] }> }) {
  const session = await requireReferralsOpsSession('/referrals')
  const [locale, t, params] = await Promise.all([getLocale(), getTranslations(), searchParams ?? Promise.resolve<{ status?: string | string[] }>({})])
  const copy = locale === 'en' ? enCopy : zhCopy
  let status: ReferralsStatus | null = resolveReferralsStatus(params.status)
  let config: ReferralShareConfigItem[] = []
  let referrals: OpsReferralItem[] = []
  try {
    const db = await getOpsDb()
    const ctx = { staffId: session.staffId, reason: '运营台查看推荐返利' }
    ;[config, referrals] = await Promise.all([listReferralShareConfigInDb(db, ctx), listReferralsForOpsInDb(db, ctx)])
  } catch {
    status = 'unavailable'
  }

  return (
    <OpsShell
      current="/referrals"
      locale={locale}
      title={copy.pageTitle}
      skipToContentLabel={t('common.skipToContent')}
      languageSwitcher={<LanguageSwitcher />}
      staffStatusLabel={`${session.email} · ${session.role}`}
    >
      <ReferralsOpsView
        locale={locale}
        config={config}
        referrals={referrals}
        canWrite={canWriteReferralShareRate(session.role) || canWriteReferralShareRate(session.staffRole)}
        status={status}
        action={setReferralShareRateAction}
      />
    </OpsShell>
  )
}
