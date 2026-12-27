import type { SiteLocale } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { getLocale } from 'next-intl/server'
import { AppShell } from '@/components/app-shell'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import { getDb } from '@/server/db'
import { isUnprovisionedLocalDemoSession } from '@/server/demo-workspace-guard'
import { loadHomeDraft } from '@/server/pages'
import { requireSession } from '@/server/session'
import { buildFormDesignerSiteSummary } from './form-designer-model'
import { FormDesignerWorkbench } from './form-designer-workbench'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export const dynamic = 'force-dynamic'

// The only page that may ask to be returned to; anything else in `next` is ignored
const PREFLIGHT_PATH = '/onboarding/preflight'

const UUID_EXACT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface EditorFormDesignerPageProps {
  readonly searchParams?: Promise<{ readonly siteId?: string | string[]; readonly next?: string | string[] }>
}

async function resolveTargetSiteId(
  session: { readonly tenantId: string; readonly userId: string },
  locale: EnabledAdminLocale,
  requestedSiteId: string | undefined,
): Promise<string | null> {
  try {
    const db = await getDb()
    if (requestedSiteId && UUID_EXACT_RE.test(requestedSiteId)) {
      const verified = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const res = await tx.query<{ id: string }>(`SELECT id FROM site WHERE tenant_id = $1 AND id = $2 LIMIT 1`, [session.tenantId, requestedSiteId])
        return res.rows[0]?.id ?? null
      })
      return verified
    }

    const loaded = await loadHomeDraft(db, session, locale)
    if (loaded.status === 'ok' || loaded.status === 'no_page') {
      return loaded.siteId
    }
    return null
  } catch {
    return null
  }
}

async function readSiteAccess(session: { readonly tenantId: string; readonly userId: string }, siteId: string) {
  try {
    const db = await getDb()
    return await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<{ default_locale: SiteLocale; can_edit: boolean }>(
        `SELECT default_locale, app_member_can(tenant_id, 'page.edit', 'write') AS can_edit FROM site WHERE tenant_id = $1 AND id = $2`,
        [session.tenantId, siteId],
      )
      return res.rows[0]
    })
  } catch {
    // Unknown access keeps the defaults; the save checks permission again on the server.
    return undefined
  }
}

export default async function EditorFormDesignerPage(props?: EditorFormDesignerPageProps) {
  const session = await requireSession()
  const [rawLocale, unprovisionedDemo] = await Promise.all([getLocale(), isUnprovisionedLocalDemoSession(session)])
  const locale: EnabledAdminLocale = rawLocale === 'en' ? 'en' : 'zh-CN'
  const copy = locale === 'en' ? enMessages : zhMessages

  const resolvedParams = props?.searchParams ? await props.searchParams : undefined
  const rawSiteParam = typeof resolvedParams?.siteId === 'string' ? resolvedParams.siteId.trim() : undefined

  const returnHref = resolvedParams?.next === PREFLIGHT_PATH ? PREFLIGHT_PATH : undefined

  const resolvedSiteId = unprovisionedDemo ? null : await resolveTargetSiteId(session, locale, rawSiteParam)

  // 读取接口只接受站点启用的语言；中文后台配英文站时按站点默认语言读取。
  const access = resolvedSiteId ? await readSiteAccess(session, resolvedSiteId) : undefined

  // 绝不向 DOM 渲染原始 36 位租户、用户或站点 UUID。
  const siteSummary = buildFormDesignerSiteSummary({
    rawTenantId: session.tenantId,
    rawSiteId: resolvedSiteId,
    locale,
  })

  return await AppShell({
    current: '/editor/form-designer',
    title: copy.pageTitle,
    children: (
      <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1.5">
            <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {returnHref ? (
              <Button asChild className="min-h-11">
                <Link href={returnHref} className="min-h-11">
                  {copy.nav.backToPreflight}
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/site/releases" className="min-h-11">
                {copy.nav.openReleases}
              </Link>
            </Button>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/editor" className="min-h-11">
                {copy.nav.backToEditor}
              </Link>
            </Button>
          </div>
        </header>

        {unprovisionedDemo ? (
          <LocalDemoNotice locale={locale} />
        ) : (
          <FormDesignerWorkbench
            key={siteSummary.scopeKey}
            locale={locale}
            siteId={resolvedSiteId}
            siteSummary={siteSummary}
            contentLocale={access?.default_locale}
            initialReadOnly={access?.can_edit === false}
            returnHref={returnHref}
            autoFetch
          />
        )}
      </div>
    ),
  })
}
