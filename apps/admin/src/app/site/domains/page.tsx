import { listSiteCustomDomainsFromDb } from '@platform/db-repositories/site-domain-rollback'
import Link from 'next/link'
import { getLocale, getTranslations } from 'next-intl/server'
import { certificateServiceConnected, hasCnameTarget, publicDomain } from '@/app/api/site/domains/public-domain'
import { getSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'
import { AppShell } from '@/components/app-shell'
import { roleGate } from '@/components/role-gate'
import { Button } from '@/components/ui/button'
import { isValidUuid } from '@/server/api-http'
import { getDb } from '@/server/db'
import { memberMay } from '@/server/member-may'
import { memberRole } from '@/server/model-routing-pg'
import { type AdminSession, requireSession } from '@/server/session'
import en from '../messages/en.json'
import zhCN from '../messages/zh-CN.json'
import { type CustomDomainItem, hydrateCustomDomainItem } from './domain-rules'
import { SiteDomainsWorkbench } from './domains-workbench'
import cnameEn from './messages-cname.en.json'
import cnameZh from './messages-cname.zh-CN.json'

export const dynamic = 'force-dynamic'

const STEP_KEYS = ['cname', 'txt', 'mx'] as const

async function readInitialSiteDomains(session: AdminSession): Promise<{
  readonly initialDomains: readonly CustomDomainItem[]
  readonly initialPlatformSite: { readonly hostname: string; readonly liveVersion: number | null } | null
} | null> {
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) {
    return null
  }
  try {
    const deps = getSiteApiRuntimeDeps()
    const snapshot = await listSiteCustomDomainsFromDb(await getDb(), {
      tenantId: session.tenantId,
      userId: session.userId,
      platformSiteRootDomain: deps?.platformSiteRootDomain,
      cnameTarget: deps?.cnameTarget,
    })
    const initialDomains: CustomDomainItem[] = []
    for (const raw of snapshot.domains) {
      // the same marking as the API: an unset CNAME target is never offered for copying
      const item = hydrateCustomDomainItem(publicDomain(raw))
      if (item) initialDomains.push(item)
    }
    return {
      initialDomains,
      initialPlatformSite: snapshot.platformSite,
    }
  } catch {
    return null
  }
}

/** On any doubt: the owner's view, where the server still refuses what the role may not read */
async function readViewer(
  session: AdminSession,
): Promise<{ readonly viewerIsOwner: boolean; readonly viewerCanManage: boolean; readonly viewerCanBind: boolean }> {
  const fallback = { viewerIsOwner: true, viewerCanManage: true, viewerCanBind: false }
  if (!isValidUuid(session.tenantId) || !isValidUuid(session.userId)) return fallback
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const viewerIsOwner = (await memberRole(tx, session)) === 'OWNER'
      // The conditions the server applies: the permission for any change, plus business verification to add a domain
      const res = await tx.query<{ manage: boolean; verified: boolean }>(
        `SELECT app_member_can(app_tenant_id(), 'domain.manage', 'write') AS manage, trust_level <> 'T0' AS verified FROM tenant WHERE id = app_tenant_id()`,
      )
      const manage = res.rows[0]?.manage === true
      return { viewerIsOwner, viewerCanManage: manage, viewerCanBind: manage && res.rows[0]?.verified === true }
    })
  } catch {
    return fallback
  }
}

export default async function SiteDomainsPage() {
  const session = await requireSession()
  // Whoever the server lets read the list sees the page; changing it is decided control by control below
  const mayRead = (await memberMay(session, 'domain.manage', 'read')) || (await memberMay(session, 'page.edit', 'read'))
  const blocked = await roleGate(session, 'domains', '/site/domains', mayRead)
  if (blocked) return blocked
  const [locale, navT, initialLoaded, viewer] = await Promise.all([getLocale(), getTranslations('nav'), readInitialSiteDomains(session), readViewer(session)])
  const copy = (locale === 'en' ? en : zhCN).domains
  const title = navT('siteDomains')
  const certificates = certificateServiceConnected()
  const cname = locale === 'en' ? cnameEn : cnameZh
  const noCnameStep = hasCnameTarget(getSiteApiRuntimeDeps()?.cnameTarget) ? null : { title: cname.guideCnameTitle, desc: cname.guideCnameDesc }

  return (
    <AppShell current="/site/domains" title={title}>
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
            <p className="type-body text-ink-muted">{certificates ? copy.subtitleConnected : copy.subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/onboarding">{copy.goOnboarding}</Link>
            </Button>
            <Button asChild className="min-h-11">
              <Link href="/settings/verification">{copy.goSettings}</Link>
            </Button>
          </div>
        </header>

        <SiteDomainsWorkbench
          locale={locale}
          {...viewer}
          initialCertificateService={certificates}
          {...(initialLoaded ? { initialDomains: initialLoaded.initialDomains, initialPlatformSite: initialLoaded.initialPlatformSite } : {})}
        />

        <section
          aria-labelledby="dns-guide-heading"
          className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <h2 id="dns-guide-heading" className="type-h2 text-ink">
            {copy.dnsTitle}
          </h2>
          <ol className="space-y-3">
            {STEP_KEYS.map((key) => {
              const step =
                key === 'cname' && noCnameStep
                  ? noCnameStep
                  : key === 'txt' && certificates
                    ? { title: copy.steps.txt.title, desc: copy.steps.txt.descConnected }
                    : copy.steps[key]
              return (
                <li
                  key={key}
                  className={`rounded-[var(--radius-control)] border p-4 ${key === 'mx' ? 'border-warn/40 bg-warn-soft/50' : 'border-line bg-canvas'}`}
                >
                  <h3 className="text-sm font-semibold text-ink">{step.title}</h3>
                  <p className="mt-1 text-xs leading-relaxed text-ink-muted">{step.desc}</p>
                </li>
              )
            })}
          </ol>
        </section>
      </div>
    </AppShell>
  )
}
