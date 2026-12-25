import { randomUUID } from 'node:crypto'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { getDb } from '@/server/db'
import { readSavedDraft } from '@/server/onboarding-generate'
import { listImportSources } from '@/server/onboarding-sources'
import { type AdminSession, requireSession } from '@/server/session'
import { IndustryDirectory } from './industry-directory'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { OnboardingProgress } from './onboarding-progress'
import { OnboardingWizard } from './onboarding-wizard'

export const dynamic = 'force-dynamic'

/** What a reload must not lose: the workspace's industry (for the theme) and the files already stored. */
async function readSavedState(session: AdminSession) {
  try {
    const db = await getDb()
    const tenant = await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) =>
      tx.query<{ industry: string | null }>('SELECT industry_pack AS industry FROM tenant WHERE id = app_tenant_id()'),
    )
    const files = (await listImportSources(db, session)).flatMap((s) => (s.kind === 'file' ? [{ id: s.id, name: String(s.fileName) }] : []))
    return { industry: tenant.rows[0]?.industry ?? null, files, draft: await readSavedDraft(db, session) }
  } catch {
    return { industry: null, files: [], draft: null }
  }
}

/** 商户后台自助开通向导 /onboarding（Figma 2:4 · L04–L05 / L09–L12） */
export default async function OnboardingPage() {
  const session = await requireSession()
  const [locale, saved] = await Promise.all([getLocale(), readSavedState(session)])
  const language = locale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? en : zhCN

  return (
    <AppShell current="/onboarding" title={copy.title}>
      <OnboardingWizard
        locale={locale}
        savedIndustry={saved.industry}
        savedFiles={saved.files}
        savedDraft={saved.draft}
        progress={<OnboardingProgress key={randomUUID()} locale={language} />}
        directory={<IndustryDirectory key={randomUUID()} locale={language} />}
      />
    </AppShell>
  )
}
