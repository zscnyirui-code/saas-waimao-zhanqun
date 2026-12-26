import { redirect as serverRedirect } from 'next/dist/client/components/navigation'
import { cookies } from 'next/headers'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { LEGAL_RECONSENT_COOKIE } from '@/app/legal-hold/legal-hold-model'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { evaluateTenantLegalPublishGate } from '@/server/legal-resign-gate'
import { type AdminSession, requireSession } from '@/server/session'
import { loadSiteOverview } from '@/server/site-overview'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'
import { hasValidLegalConsentStamp } from './preflight-done-model'
import { OnboardingPreflightDoneWorkbench } from './preflight-done-workbench'

export const dynamic = 'force-dynamic'

async function enforcePreflightSession(): Promise<AdminSession> {
  try {
    return await requireSession()
  } catch (err) {
    if (err instanceof Error && err.message.includes('No "redirect" export is defined')) {
      return serverRedirect('/login')
    }
    throw err
  }
}

// The stored acceptances decide, as they do when publishing. The cookie only answers when they cannot be read.
async function legalState(session: AdminSession, cookieStamp: string | null): Promise<{ accepted: boolean; pending: string | null }> {
  try {
    const gate = await evaluateTenantLegalPublishGate(await getDb(), session)
    if (gate.hasConfiguredVersions) {
      const pending = gate.pendingDocs.map((doc) => `${doc.kind} ${doc.requiredVersion}`).join(' / ')
      return { accepted: gate.allowed, pending: pending || null }
    }
  } catch {
    // no database: fall back to the stamp set by the signing page
  }
  return { accepted: hasValidLegalConsentStamp(cookieStamp), pending: null }
}

// The database decides who may publish. When it cannot answer, the checks and publishing still refuse on their own.
async function mayPublish(session: AdminSession): Promise<boolean> {
  try {
    const db = await getDb()
    const res = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, (tx) =>
      tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'site.publish', 'write') AS allowed`),
    )
    return res.rows[0]?.allowed !== false
  } catch {
    return true
  }
}

// The public address the receipt links to; unknown is shown as before, without a link
async function publicHostname(session: AdminSession): Promise<string | null> {
  try {
    return (await loadSiteOverview(await getDb(), session))?.hostname ?? null
  } catch {
    return null
  }
}

export default async function OnboardingPreflightPage() {
  const session = await enforcePreflightSession()
  const [rawLocale, unprovisionedDemo, cookieStore] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session), cookies()])
  const uiLocale: 'zh-CN' | 'en' = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  const legalConsentStamp = cookieStore.get(LEGAL_RECONSENT_COOKIE)?.value ?? null
  const legal = unprovisionedDemo ? { accepted: hasValidLegalConsentStamp(legalConsentStamp), pending: null } : await legalState(session, legalConsentStamp)

  return (
    <AppShell current="/onboarding" title={copy.pageTitle}>
      <header className="max-w-6xl space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="type-h1 text-ink">{copy.pageTitle}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/site/releases">{copy.openReleaseConsole}</Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/onboarding">{copy.backToWizard}</Link>
            </Button>
          </div>
        </div>
        <p className="type-body text-ink-muted">{copy.pageSubtitle}</p>
      </header>

      {unprovisionedDemo ? (
        <div className="mt-5 max-w-6xl">
          <LocalDemoNotice locale={uiLocale} />
        </div>
      ) : !(await mayPublish(session)) ? (
        <p data-preflight-forbidden="" className="mt-5 max-w-6xl rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm text-ink">
          {copy.checklist.publishForbiddenAlert}
        </p>
      ) : (
        <OnboardingPreflightDoneWorkbench
          key={uiLocale}
          locale={uiLocale}
          legalConsentActive={legal.accepted}
          pendingAgreements={legal.pending}
          siteHostname={await publicHostname(session)}
        />
      )}
    </AppShell>
  )
}
