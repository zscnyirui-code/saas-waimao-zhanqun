import { randomUUID } from 'node:crypto'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { requireSession } from '@/server/session'
import { IndustryDirectory } from './industry-directory'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { OnboardingProgress } from './onboarding-progress'
import { OnboardingWizard } from './onboarding-wizard'

export const dynamic = 'force-dynamic'

/** 商户后台自助开通向导 /onboarding（Figma 2:4 · L04–L05 / L09–L12） */
export default async function OnboardingPage() {
  await requireSession()
  const locale = await getLocale()
  const language = locale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/onboarding" title={copy.title}>
      <OnboardingWizard
        locale={locale}
        progress={<OnboardingProgress key={randomUUID()} locale={language} />}
        directory={<IndustryDirectory key={randomUUID()} locale={language} />}
      />
    </AppShell>
  )
}
