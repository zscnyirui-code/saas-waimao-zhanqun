import { randomUUID } from 'node:crypto'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { readWizardState, type SavedWizardState } from '@/server/onboarding-wizard'
import { type AdminSession, requireSession } from '@/server/session'
import { IndustryDirectory } from './industry-directory'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { OnboardingProgress } from './onboarding-progress'
import { OnboardingWizard } from './onboarding-wizard'

export const dynamic = 'force-dynamic'

async function savedState(session: AdminSession): Promise<SavedWizardState | undefined> {
  try {
    return await readWizardState(await getDb(), session)
  } catch {
    // no database or no permission: the wizard stays usable and each save reports its own error
    return undefined
  }
}

/** 商户后台自助开通向导 /onboarding（Figma 2:4 · L04–L05 / L09–L12） */
export default async function OnboardingPage(props?: { searchParams?: Promise<{ step?: string }> }) {
  const session = await requireSession()
  const saved = await savedState(session)
  const query = await props?.searchParams
  const locale = await getLocale()
  const language = locale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/onboarding" title={copy.title}>
      <OnboardingWizard
        locale={locale}
        saved={saved}
        step={query?.step}
        progress={<OnboardingProgress key={randomUUID()} locale={language} />}
        directory={<IndustryDirectory key={randomUUID()} locale={language} />}
      />
    </AppShell>
  )
}
