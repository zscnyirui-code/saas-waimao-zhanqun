import { randomUUID } from 'node:crypto'
import { BUILTIN_DEMOS, demoSection } from '@platform/renderer/builtin-demos'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { readIndustryPackChoice } from '@/server/industry-pack-choice'
import { memberMay } from '@/server/member-may'
import { readContentPolicy } from '@/server/onboarding-content-policy'
import { readWizardState, type SavedWizardState } from '@/server/onboarding-wizard'
import { type AdminSession, requireSession } from '@/server/session'
import type { WizardDesign } from './design-cards'
import { IndustryDirectory } from './industry-directory'
import { IndustryPackChoice } from './industry-pack-choice'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { OnboardingProgress } from './onboarding-progress'
import { OnboardingWizard } from './onboarding-wizard'

export const dynamic = 'force-dynamic'

/** The demo designs of the shop's trade with their home page, as the editor's gallery would draw it */
function designsOf(industry: string | null | undefined, locale: 'en' | 'zh-CN'): WizardDesign[] {
  return BUILTIN_DEMOS.filter((demo) => demo.industry === industry).map((demo) => ({
    id: demo.id,
    name: demo.name,
    home: (demo.pages.find((p) => p.kind === 'home')?.blocks ?? []).map((block, at) =>
      demoSection(block, { locale, industry: demo.industry, kind: 'home', demo: demo.id, photos: true }, `${demo.id}-${at}`),
    ),
  }))
}

async function savedState(session: AdminSession): Promise<SavedWizardState | undefined> {
  try {
    return await readWizardState(await getDb(), session)
  } catch {
    // no database or no permission: the wizard stays usable and each save reports its own error
    return undefined
  }
}

async function storedPolicy(session: AdminSession) {
  try {
    return await readContentPolicy(await getDb(), session)
  } catch {
    return null
  }
}

async function industryChoice(session: AdminSession) {
  try {
    return await readIndustryPackChoice(await getDb(), session)
  } catch {
    // no database: the browsing directory stands in
    return null
  }
}

/** 商户后台自助开通向导 /onboarding（Figma 2:4 · L04–L05 / L09–L12） */
export default async function OnboardingPage(props?: { searchParams?: Promise<{ step?: string }> }) {
  const session = await requireSession()
  const saved = await savedState(session)
  const choice = await industryChoice(session)
  const query = await props?.searchParams
  const locale = await getLocale()
  const language = locale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN
  // only a workspace with data has a stored policy or a role to ask about
  const [contentPolicy, canSaveContentPolicy] = saved ? await Promise.all([storedPolicy(session), memberMay(session, 'site.publish')]) : [null, true]

  return (
    <AppShell current="/onboarding" title={copy.title}>
      <OnboardingWizard
        locale={locale}
        saved={saved}
        designs={designsOf(saved?.industryCode, language)}
        step={query?.step}
        contentPolicy={contentPolicy}
        canSaveContentPolicy={canSaveContentPolicy}
        industryChangeable={choice?.isOwner && choice.blockers.length === 0}
        progress={<OnboardingProgress key={randomUUID()} locale={language} />}
        directory={choice ? <IndustryPackChoice locale={language} choice={choice} /> : <IndustryDirectory key={randomUUID()} locale={language} />}
      />
    </AppShell>
  )
}
