// Slice 3（C6 站点发布台）：
// 读取站点草稿页摘要与发布历史（含质检状态与回滚溯源）、显式触发受控发布（含未确认/UTC 到期事实阻断报告保留）
// 以及按指定历史版本新建回滚候选并经 c6_member_publish_release 受控质检切回 LIVE。

import { randomUUID } from 'node:crypto'
import type { EdgeKvAdapter } from '@platform/adapters'
import { AppError, isAppError, isSiteLocale, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { resolveCnameTarget } from '@platform/db-repositories/site-domain-rollback'
import { PAGE_TEMPLATE_VERSION } from '@platform/renderer'
import { normalizeStoredPage, type PageData, pageDataSchema } from '@platform/sitespec'
import { z } from 'zod'
import { hasCnameTarget } from '@/app/api/site/domains/public-domain'
import { getSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'
import { demoHomePage, type EditorLocale } from '@/app/editor/demo-page'
import type { SiteReleaseRowView, SiteReleasesSnapshotView } from '@/app/site/releases/site-releases-console'
import { pagesOfSpec, siteContentOfSpec } from '@/server/brand-publish'
import {
  type CertificationFinding,
  leftOutPictureNotices,
  type PublishNotice,
  publishNotices,
  releaseCertificationFindings,
} from '@/server/certification-claims'
import { checkSiteTranslations, englishInsteadNotice, leftOutLanguageNotices } from '@/server/editor-publish'
import { exampleBlockNotices } from '@/server/example-notices'
import { markLiveArticlesPublished } from '@/server/marketing-evidence'
import {
  type AssembledMerchantSitePayload,
  assembleMerchantSiteSpecFromDb,
  compileAndCutoverStorefrontRelease,
  isWithdrawnWhilePublishing,
  type LiveSiteContent,
  loadConfirmedFactsForSiteSpec,
  omittedPicturesOf,
  parseReleaseVisualSnapshot,
  resolveEffectiveStorefrontPublishTarget,
  type StorefrontPublishTarget,
  withdrawnText,
} from '@/server/merchant-site-compile'
import { loadHomeDraft } from '@/server/pages'
import { readReleaseQaReport } from '@/server/release-qa-report'
import type { AdminSession } from '@/server/session'
import { isTranslatableLocale, makeDefaultLocaleProducible } from '@/server/site-translation'
import { buyerSpecName } from '@/server/spec-names'
import { isInternalFact } from '../lib/fact-evidence-rule.ts'
import { waitingCertificateNotices } from './certificate-waiting-notice'
import { chineseNameNotices } from './chinese-name-notice'

const C6_CHECKER_VERSION = 'c6-db-fact-check/1.0'

export const publishReleaseBodySchema = z.strictObject({
  locale: z.enum(['en', 'zh-CN']).optional(),
})

interface ReleaseSqlRow {
  id: string
  version: number
  status: string
  qa_status: string | null
  blocking_count: number | null
  warning_count: number | null
  rollback_of_id: string | null
  rollback_of_version: number | null
  published_at: Date | null
  created_at: Date
  records_site: boolean
}

function toReleaseRowView(row: ReleaseSqlRow): SiteReleaseRowView {
  return {
    id: row.id,
    version: Number(row.version ?? 1),
    status: row.status,
    qaStatus: row.qa_status,
    blockingCount: Number(row.blocking_count ?? 0),
    warningCount: Number(row.warning_count ?? 0),
    rollbackOfId: row.rollback_of_id,
    rollbackOfVersion: row.rollback_of_version === null ? null : Number(row.rollback_of_version),
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    recordsSite: row.records_site,
  }
}

const RELEASE_ROW_QUERY = `
  SELECT r.id,
         coalesce(v.version, 1)::int AS version,
         r.status,
         q.status AS qa_status,
         q.blocking_count,
         q.warning_count,
         r.rollback_of_id,
         rv.version::int AS rollback_of_version,
         r.published_at,
         r.created_at,
         coalesce(v.spec -> 'site' ? 'pageTypes', false) AS records_site
    FROM site_release r
    LEFT JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
    LEFT JOIN qa_report q ON q.tenant_id = r.tenant_id AND q.id = r.qa_report_id
    LEFT JOIN site_release rb ON rb.tenant_id = r.tenant_id AND rb.id = r.rollback_of_id
    LEFT JOIN site_spec_version rv ON rv.tenant_id = rb.tenant_id AND rv.id = rb.spec_version_id
`

/** The same target the domains page tells a merchant to enter; null while none is set up. */
function siteCnameTarget(): string | null {
  const explicit = getSiteApiRuntimeDeps()?.cnameTarget
  return hasCnameTarget(explicit) ? resolveCnameTarget(explicit) : null
}

export async function listSiteReleasesSnapshot(db: Db, session: AdminSession): Promise<SiteReleasesSnapshotView> {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'page.edit', 'read') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to view site releases')

    const siteRes = await tx.query<{
      id: string
      default_locale: string
      locales: string[]
      current_release_id: string | null
      draft_page_count: number
    }>(
      `SELECT s.id,
              s.default_locale,
              s.locales,
              s.current_release_id,
              coalesce((SELECT count(*)::int FROM page p WHERE p.tenant_id = s.tenant_id AND p.site_id = s.id), 0) AS draft_page_count
         FROM site s
        WHERE s.tenant_id = app_tenant_id()`,
    )
    const siteRow = siteRes.rows[0]
    if (!siteRow) {
      return { cnameTarget: siteCnameTarget(), site: null, releases: [] }
    }

    const relRes = await tx.query<ReleaseSqlRow>(
      `${RELEASE_ROW_QUERY}
       WHERE r.tenant_id = app_tenant_id() AND r.site_id = $1::uuid
       ORDER BY r.created_at DESC, v.version DESC NULLS LAST, r.id DESC
       LIMIT 50`,
      [siteRow.id],
    )

    const tenantRes = await tx.query<{ slug: string }>('SELECT slug FROM tenant WHERE id = app_tenant_id()')

    return {
      // the address publishing routes this workspace's site to
      publicHost: `${tenantRes.rows[0]?.slug}.${process.env.PLATFORM_SITE_ROOT_DOMAIN || 'residential-agent.com'}`,
      cnameTarget: siteCnameTarget(),
      site: {
        id: siteRow.id,
        defaultLocale: siteRow.default_locale,
        locales: siteRow.locales,
        currentReleaseId: siteRow.current_release_id,
        draftPageCount: Number(siteRow.draft_page_count ?? 0),
      },
      releases: relRes.rows.map(toReleaseRowView),
    }
  })
}

export type ExplicitPublishOutcome =
  | {
      readonly ok: true
      readonly release: SiteReleaseRowView
      /** articles this release leaves out, and why */
      readonly notices?: readonly PublishNotice[]
    }
  | {
      readonly ok: false
      readonly code: 'validation_failed'
      readonly releaseId: string
      readonly qaReportId: string | null
      /** Set when pages of a live language have no translation; nothing was published */
      readonly untranslated?: readonly { locale: SiteLocale; route: string }[]
      readonly findings: ReadonlyArray<{
        readonly id: string
        readonly severity: 'BLOCKER' | 'WARNING'
        readonly code: string
        readonly message: string
        readonly fixUrl: string
      }>
    }

/** Nothing was published: what the release holds was withdrawn while it was being made. */
const withdrawnOutcome = (ui: EditorLocale): ExplicitPublishOutcome => ({
  ok: false,
  code: 'validation_failed',
  releaseId: '',
  qaReportId: null,
  findings: [{ id: 'withdrawn_while_publishing', severity: 'BLOCKER', code: 'withdrawn_while_publishing', message: withdrawnText(ui), fixUrl: '/assets' }],
})

/**
 * Compiles the release, writes its files and switches the public route. Returns the way back, for when the database
 * transaction this runs in does not commit: the route then points where it did before.
 */
async function writePublicFiles(input: Parameters<typeof compileAndCutoverStorefrontRelease>[0]): Promise<() => Promise<void>> {
  const { edgeKv } = input.target
  let previous: Awaited<ReturnType<NonNullable<NonNullable<typeof edgeKv>['resolveHost']>>> = null
  let hostname = ''
  const target: StorefrontPublishTarget = {
    ...input.target,
    siteEngine: {
      ...input.target.siteEngine,
      allocatePlatformSubdomain(tenantId, label) {
        hostname = input.target.siteEngine.allocatePlatformSubdomain(tenantId, label)
        return hostname
      },
      async publishStaticRelease(release) {
        // read before anything is written: the default engine switches the route while it publishes
        previous = (await edgeKv?.resolveHost?.(hostname)) ?? null
        return input.target.siteEngine.publishStaticRelease(release)
      },
    },
  }
  await compileAndCutoverStorefrontRelease({ ...input, target })
  return async () => {
    if (previous) await edgeKv?.putRoute(previous)
    else if (edgeKv && 'deleteRoute' in edgeKv) await (edgeKv as unknown as EdgeKvAdapter).deleteRoute(hostname, input.session.tenantId)
  }
}

async function restoreRoute(undo: (() => Promise<void>) | null): Promise<void> {
  await undo?.().catch((err: unknown) => console.error('[releases] route restore failed:', err instanceof Error ? err.message : err))
}

function translationFinding(untranslated: readonly { locale: SiteLocale; route: string }[], ui: EditorLocale) {
  const names = new Intl.DisplayNames([ui], { type: 'language' })
  const languages = [...new Set(untranslated.map((u) => names.of(u.locale) ?? u.locale))].join(ui === 'en' ? ', ' : '、')
  const pages = [...new Set(untranslated.map((u) => u.route))].join(', ')
  return {
    id: 'translation_missing',
    severity: 'BLOCKER' as const,
    code: 'translation_missing',
    message:
      ui === 'en'
        ? `There is no ${languages} translation yet for ${pages}. Translate these pages under Site → Languages, then publish again.`
        : `这些页面还没有${languages}译文：${pages}。请到“网站 → 网站语言”补齐后再发布。`,
    fixUrl: '/site/languages',
  }
}

/** The site as a publish from the console puts it together, so the checklist reads the same texts as the publish. */
async function assembleForPublish(
  db: Db,
  session: AdminSession,
  siteMeta: { readonly id: string; readonly default_locale: string },
  uiLocale: EditorLocale,
  filesUnread = false,
) {
  const activeLocale: EditorLocale = siteMeta.default_locale === 'en' || siteMeta.default_locale === 'zh-CN' ? siteMeta.default_locale : uiLocale
  const homeLoaded = await loadHomeDraft(db, session, activeLocale)
  if (homeLoaded.status === 'ok' && !homeLoaded.page) {
    throw new AppError(
      'precondition_failed',
      uiLocale === 'en'
        ? 'The home page has no content in the site default language yet. Open the editor to choose what to publish.'
        : '首页还没有网站默认语言的内容。请打开页面编辑器确认要发布什么。',
    )
  }
  const homePage = homeLoaded.status === 'ok' && homeLoaded.page ? homeLoaded.page : demoHomePage(activeLocale)
  const homePageId = homeLoaded.status === 'ok' ? homeLoaded.pageId : undefined
  const homeRoute = homeLoaded.status === 'ok' ? homeLoaded.route : '/'
  const { publishLocales, untranslated, leftOut } = await checkSiteTranslations(db, session, siteMeta.id, siteMeta.default_locale as SiteLocale)
  const assembled = await assembleMerchantSiteSpecFromDb({
    db,
    session,
    siteId: siteMeta.id,
    publishLocales,
    activeLocale,
    activeHomePage: homePage,
    activeHomePageId: homePageId,
    activeHomeRoute: homeRoute,
    filesUnread,
  })
  return { activeLocale, homePage, homePageId, homeRoute, untranslated, leftOutLanguages: leftOut, assembled }
}

/** The languages the next publish would go out without, said before publishing. */
export async function listDraftLanguageNotices(db: Db, session: AdminSession, ui: 'en' | 'zh-CN'): Promise<PublishNotice[]> {
  const site = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string; default_locale: SiteLocale }>(`SELECT id, default_locale FROM site WHERE tenant_id = app_tenant_id()`)
    return res.rows[0] ?? null
  })
  if (!site) return []
  const notices = [
    ...leftOutLanguageNotices((await checkSiteTranslations(db, session, site.id, site.default_locale)).leftOut, ui),
    ...exampleBlockNotices(await readDraftPages(db, session, site.id), ui),
    ...(await waitingCertificateNotices(db, session, ui)),
    ...(await chineseNameNotices(db, session, ui)),
  ]
  return isTranslatableLocale(site.default_locale) ? notices : [englishInsteadNotice(site.default_locale, ui, false), ...notices]
}

/** Every saved page in every language it is written in */
async function readDraftPages(db: Db, session: AdminSession, siteId: string) {
  const rows = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ route: string; draft_data: { locales?: Record<string, unknown> } | null }>(
      'SELECT route, draft_data FROM page WHERE tenant_id = app_tenant_id() AND site_id = $1::uuid',
      [siteId],
    )
    return res.rows
  })
  return rows.flatMap((row) =>
    Object.entries(row.draft_data?.locales ?? {}).flatMap(([locale, raw]) => {
      const page = pageDataSchema.safeParse(normalizeStoredPage(raw))
      return page.success && isSiteLocale(locale) ? [{ route: row.route, locale, document: page.data as PageData }] : []
    }),
  )
}

/**
 * The certification check on what is saved now, for the checklist before publishing, and the pictures that publish would
 * leave out (a warning only). Writes no files.
 */
export async function listDraftChecks(
  db: Db,
  session: AdminSession,
  ui: 'en' | 'zh-CN',
): Promise<{ readonly findings: CertificationFinding[]; readonly pictures: PublishNotice[] }> {
  const siteMeta = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ id: string; default_locale: string }>(`SELECT id, default_locale FROM site WHERE tenant_id = app_tenant_id()`)
    return res.rows[0] ?? null
  })
  if (!siteMeta) return { findings: [], pictures: [] }
  const prepared = await assembleForPublish(db, session, siteMeta, ui, true).catch((error: unknown) => {
    // nothing to publish yet: the checklist's other rows say so
    if (error instanceof AppError && error.code === 'precondition_failed') return null
    throw error
  })
  if (!prepared) return { findings: [], pictures: [] }
  return {
    findings: await releaseCertificationFindings(db, session, prepared.assembled, ui),
    pictures: leftOutPictureNotices(omittedPicturesOf(prepared.assembled), ui),
  }
}

export async function listDraftCertificationFindings(db: Db, session: AdminSession, ui: 'en' | 'zh-CN'): Promise<CertificationFinding[]> {
  return (await listDraftChecks(db, session, ui)).findings
}

export async function triggerExplicitSitePublish(db: Db, session: AdminSession, localeInput?: EditorLocale): Promise<ExplicitPublishOutcome> {
  // 调用方传来的是界面语言（手机审批、开通预检页的发布按钮），不是网站内容语言：一律发布网站默认语言
  const uiLocale: EditorLocale = localeInput === 'zh-CN' ? 'zh-CN' : 'en'

  const siteMeta = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'site.publish', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to publish site')
    const siteRes = await tx.query<{ id: string; default_locale: string }>(`SELECT id, default_locale FROM site WHERE tenant_id = app_tenant_id()`)
    return siteRes.rows[0] ?? null
  })

  if (!siteMeta) {
    throw new AppError('precondition_failed', 'no site configured for current tenant')
  }

  const replaced = await makeDefaultLocaleProducible(db, session)
  if (replaced) siteMeta.default_locale = 'en'

  const { activeLocale, homePageId, homeRoute, untranslated, leftOutLanguages, assembled } = await assembleForPublish(db, session, siteMeta, uiLocale)
  if (untranslated.length > 0) {
    return { ok: false, code: 'validation_failed', releaseId: '', qaReportId: null, untranslated, findings: [translationFinding(untranslated, uiLocale)] }
  }

  const claims = await releaseCertificationFindings(db, session, assembled, uiLocale)
  const blockers = claims.filter((claim) => claim.severity === 'BLOCKER')
  if (blockers.length > 0) return { ok: false, code: 'validation_failed', releaseId: '', qaReportId: null, findings: blockers }

  const storefrontTarget = resolveEffectiveStorefrontPublishTarget()
  if (!storefrontTarget) throw new AppError('precondition_failed', 'storefront publish target is not configured; the release was not published')

  // the files are written under the release id, so the release records that same directory
  const releaseId = randomUUID()
  const storagePrefix = `releases/${session.tenantId}/${releaseId}/`
  const specJson: Record<string, unknown> = {
    schemaVersion: '1.0',
    locale: activeLocale,
    pageId: homePageId ?? null,
    route: homeRoute,
    pageTemplates: PAGE_TEMPLATE_VERSION,
    theme: assembled.visualSnapshot.theme,
    brand: assembled.visualSnapshot.brand,
    pages: assembled.authoredSpecPages,
    ...(assembled.releaseSite ? { site: assembled.releaseSite } : {}),
    ...(assembled.generatedCatalogPages.length > 0 ? { catalogPages: assembled.generatedCatalogPages } : {}),
    withheldFactIds: [...(assembled.internalFactIds ?? [])],
  }

  const checkedAtIso = (storefrontTarget.now ? storefrontTarget.now() : new Date()).toISOString()
  const repos = createPgDatabaseRepositories(db)

  let undoRoute: (() => Promise<void>) | null = null
  try {
    // loaded before the publish transaction so compiling inside it opens no second connection
    const confirmedFacts = await loadConfirmedFactsForSiteSpec({ repos, session, siteSpec: assembled.siteSpec })
    const summary = await repos.publishSiteReleaseInDb({
      tenantId: session.tenantId,
      userId: session.userId,
      defaultLocale: assembled.defaultLocale,
      locales: assembled.locales,
      specJson,
      factCheckJson: { ok: true, checkedAt: checkedAtIso, locale: activeLocale },
      storagePrefix,
      releaseId,
      // writes the public files before the release is marked live; a failure leaves the previous release in place
      beforeCommitLive: async (candidate: { releaseId: string }, tx) => {
        undoRoute = await writePublicFiles({
          approvalTx: tx,
          target: storefrontTarget,
          repos,
          session,
          releaseId: candidate.releaseId,
          assembled,
          confirmedFacts,
        })
      },
    })
    // committed: nothing to take back
    undoRoute = null

    const row = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const res = await tx.query<ReleaseSqlRow>(`${RELEASE_ROW_QUERY} WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`, [summary.releaseId])
      return res.rows[0]
    })
    if (!row) throw new AppError('not_found', 'published release not found')
    await markLiveArticlesPublished(db, session)
    const languages = leftOutLanguageNotices(
      leftOutLanguages.filter((l) => l.locale !== replaced),
      uiLocale,
    )
    const notices = publishNotices(
      claims,
      assembled.omittedArticles ?? [],
      uiLocale,
      [...(replaced ? [englishInsteadNotice(replaced, uiLocale, true)] : []), ...languages, ...exampleBlockNotices(assembled.authoredSpecPages, uiLocale)],
      omittedPicturesOf(assembled),
    )
    return { ok: true, release: toReleaseRowView(row), ...(notices.length ? { notices } : {}) }
  } catch (err) {
    await restoreRoute(undoRoute)
    if (isWithdrawnWhilePublishing(err)) return withdrawnOutcome(uiLocale)
    if (isAppError(err) && err.code === 'validation_failed') {
      const details = (err.details ?? {}) as { releaseId?: unknown; qaReportId?: unknown }
      const releaseId = typeof details.releaseId === 'string' ? details.releaseId : ''
      const qaReportId = typeof details.qaReportId === 'string' ? details.qaReportId : null
      if (releaseId) {
        const qa = await readReleaseQaReport(db, session, releaseId)
        return {
          ok: false,
          code: 'validation_failed',
          releaseId,
          qaReportId: qa.report?.id ?? qaReportId,
          findings: (qa.report?.findings ?? []).map((f) => ({
            id: f.id,
            severity: f.severity,
            code: f.code,
            message: f.message,
            fixUrl: '/facts',
          })),
        }
      }
    }
    throw err
  }
}

/** The earlier release's pages, theme, and brand logo, assembled for the storefront before the rollback transaction opens. */
/** The release being restored, put together as it would go online again. A null target writes no files. */
/**
 * A version that shows a figure corrected or expired since cannot go online again. The quality report names it by id,
 * once per language; the member gets one sentence per figure and page, with their names, in their language.
 * A finding mapped to null repeats one already said.
 */
async function changedFigureSentences(db: Db, session: AdminSession, qaReportId: string, ui: 'en' | 'zh-CN') {
  // the pages of a version, one entry per page and language
  type Entry = { id?: string; route: string; locale: string; document?: { root?: { props?: { title?: string } } } }
  const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{
      id: string
      fact_id: string | null
      route: string | null
      attribute_key: string | null
      names: Record<string, string> | null
      deleted: Entry[] | null
    }>(
      `SELECT q.id, q.fact_id, p.route, f.attribute_key, cad.names,
              -- the pages of that version which cite the figure and are gone now
              (SELECT jsonb_agg(e.page)
                 FROM qa_report r
                 JOIN site_release rel ON rel.tenant_id = r.tenant_id AND rel.id = r.release_id
                 JOIN site_spec_version v ON v.tenant_id = rel.tenant_id AND v.id = rel.spec_version_id
                CROSS JOIN LATERAL jsonb_array_elements(v.spec -> 'pages') AS e(page)
                WHERE q.page_id IS NULL AND r.tenant_id = q.tenant_id AND r.id = q.report_id
                  AND strpos(e.page::text, q.fact_id::text) > 0
                  AND NOT EXISTS (SELECT 1 FROM page x WHERE x.tenant_id = q.tenant_id AND x.id::text = e.page ->> 'id')) AS deleted
         FROM qa_finding q
         LEFT JOIN page p ON p.tenant_id = q.tenant_id AND p.id = q.page_id
         LEFT JOIN fact f ON f.tenant_id = q.tenant_id AND f.id = q.fact_id
         LEFT JOIN custom_attribute_def cad ON cad.tenant_id = f.tenant_id AND cad.key = f.attribute_key
        WHERE q.tenant_id = app_tenant_id() AND q.report_id = $1::uuid AND q.code = 'unconfirmed_fact'`,
      [qaReportId],
    ),
  )
  const said = new Set<string>()
  return new Map(
    rows.map((row) => {
      // each page once, by its name in the member's language when it was written in it
      const pages = new Map([...(row.deleted ?? [])].sort((a, b) => Number(a.locale === ui) - Number(b.locale === ui)).map((page) => [page.route, page]))
      const gone = [...pages.values()].map((page) => page.document?.root?.props?.title || page.route).join(ui === 'zh-CN' ? '、' : ', ')
      const name = row.attribute_key ? buyerSpecName(row.attribute_key, row.names, ui) : null
      const figure = ui === 'zh-CN' ? (name ? `“${name}”` : '一项数据') : name ? `"${name}"` : 'a figure'
      const key = `${row.fact_id} ${row.route ?? gone}`
      if (said.has(key)) return [row.id, null] as const
      said.add(key)
      const where =
        ui === 'zh-CN'
          ? gone
            ? `该版本在之后已删除的页面上显示了${figure}（页面：${gone}）。`
            : `该版本${row.route ? `的页面 ${row.route} ` : ''}显示了${figure}。`
          : gone
            ? `This version shows ${figure} on a page that has been deleted since: ${gone}.`
            : `This version shows ${figure}${row.route ? ` on the page ${row.route}` : ''}.`
      const then =
        ui === 'zh-CN'
          ? `这项数据在发布之后已经改过或已过期，这个版本无法重新上线。请选择其他版本，或${gone ? '按现在的页面发布' : '编辑页面后发布'}。`
          : ` The figure has been changed or has expired since, so it cannot go back online: choose another version, or ${gone ? 'publish your pages as they are now' : 'edit the page and publish'}.`
      return [row.id, where + then] as const
    }),
  )
}

/**
 * The inquiry form is not part of a version: the intake reads today's settings, so the form on the pages must match
 * them (fields, hidden fields, thank-you text and the translations of its wording).
 */
function withFormOfToday(recorded: LiveSiteContent, today: Record<string, unknown> | null): LiveSiteContent {
  const settings: Record<string, unknown> = { ...recorded.settings, inquiryForm: today?.inquiryForm, inquiryFormDesigner: today?.inquiryFormDesigner }
  type Texts = Record<string, Record<string, string>>
  const then = (recorded.settings?.textTranslations ?? {}) as Texts
  const now = (today?.textTranslations ?? {}) as Texts
  const locales = Object.keys({ ...then, ...now })
  if (locales.length) settings.textTranslations = Object.fromEntries(locales.map((l) => [l, { ...then[l], ...now[l] }]))
  return { ...recorded, settings }
}

async function assembleRollbackSite(db: Db, session: AdminSession, targetReleaseId: string, storefrontTarget: StorefrontPublishTarget | null) {
  const row = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      site_id: string
      settings_snapshot: unknown
      settings: Record<string, unknown> | null
      home_id: string | null
      spec: { locale?: unknown; pages?: unknown; site?: unknown }
    }>(
      `SELECT r.site_id,
              r.settings_snapshot,
              s.settings,
              (SELECT p.id FROM page p WHERE p.tenant_id = r.tenant_id AND p.site_id = r.site_id AND p.page_type = 'HOME' ORDER BY p.created_at, p.id LIMIT 1) AS home_id,
              v.spec
         FROM site_release r
         JOIN site s ON s.tenant_id = r.tenant_id AND s.id = r.site_id
         JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
        WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`,
      [targetReleaseId],
    )
    return res.rows[0]
  })
  // unknown or never-published targets are refused by the checks in the rollback transaction
  if (!row) return null
  const { locale, docs } = pagesOfSpec(row.spec, row.home_id)
  // A release that recorded its settings goes back with them: the rolled-back specification says it was published with these
  const recorded = siteContentOfSpec(row.spec, row.home_id)
  // no recorded theme means unknown: compile with the current one
  const visualSnapshot = parseReleaseVisualSnapshot(row.spec, row.settings_snapshot)
  const assembled = await assembleMerchantSiteSpecFromDb({
    db,
    session,
    siteId: row.site_id,
    activeLocale: locale,
    storefrontTarget,
    ...(recorded ? { live: withFormOfToday(recorded, row.settings) } : { publishedDocs: docs }),
    visualSnapshot,
  })
  return assembled
}

async function prepareRollbackFiles(db: Db, session: AdminSession, targetReleaseId: string) {
  const target = resolveEffectiveStorefrontPublishTarget()
  if (!target) throw new AppError('precondition_failed', 'storefront publish target is not configured; the live site was not changed')
  const assembled = await assembleRollbackSite(db, session, targetReleaseId, target)
  if (!assembled) return null
  const repos = createPgDatabaseRepositories(db)
  const confirmedFacts = await loadConfirmedFactsForSiteSpec({ repos, session, siteSpec: assembled.siteSpec })
  return { target, repos, assembled, confirmedFacts }
}

async function rollbackBlockers(db: Db, session: AdminSession, assembled: AssembledMerchantSitePayload, ui: 'en' | 'zh-CN') {
  const findings = await releaseCertificationFindings(db, session, assembled, ui, undefined, { rollback: true })
  return findings.filter((finding) => finding.severity === 'BLOCKER')
}

/**
 * A cost, margin or supplier fact was already confirmed when this release went out and the release does not record that
 * it was left out, so its stored files may hold it.
 */
export async function mayShowInternalFacts(db: Db, session: AdminSession, releaseId: string): Promise<boolean> {
  const { rows } = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ attribute_key: string; names: Record<string, string> | null; buyer_visible: boolean | null }>(
      `SELECT f.attribute_key, d.names, d.buyer_visible
         FROM site_release r
         LEFT JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
         JOIN fact f ON f.tenant_id = r.tenant_id AND f.confirmed_at <= coalesce(r.published_at, r.created_at)
         LEFT JOIN custom_attribute_def d ON d.tenant_id = f.tenant_id AND d.key = f.attribute_key
        WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid
          AND NOT coalesce(v.spec -> 'withheldFactIds', '[]'::jsonb) ? f.id::text`,
      [releaseId],
    ),
  )
  return rows.some((f) => isInternalFact(f.attribute_key, f.names, f.buyer_visible))
}

/**
 * What stops an old release from going back online, for the rollback that restores its stored files. Only for a release
 * the member may roll back to: otherwise the rollback itself says why it is refused.
 */
export async function rollbackCertificationBlockers(
  db: Db,
  session: AdminSession,
  targetReleaseId: string,
  ui: 'en' | 'zh-CN',
): Promise<CertificationFinding[]> {
  const eligible = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query(
      `SELECT 1 FROM site_release r JOIN site s ON s.tenant_id = r.tenant_id AND s.id = r.site_id
        WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid AND r.status IN ('LIVE', 'SUPERSEDED')
          AND s.current_release_id IS DISTINCT FROM r.id AND app_member_can(r.tenant_id, 'site.publish', 'write')`,
      [targetReleaseId],
    ),
  )
  const assembled = eligible.rows.length ? await assembleRollbackSite(db, session, targetReleaseId, null) : null
  return assembled ? rollbackBlockers(db, session, assembled, ui) : []
}

export async function rollbackSiteRelease(
  db: Db,
  session: AdminSession,
  targetReleaseId: string,
  uiLocale: EditorLocale = 'en',
): Promise<ExplicitPublishOutcome> {
  const allowed = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, (tx) =>
    tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'site.publish', 'write') AS allowed`),
  )
  if (!allowed.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to roll back site release')
  const files = await prepareRollbackFiles(db, session, targetReleaseId)
  // a claim refused since then does not go back online with an old release
  const claims = files ? await rollbackBlockers(db, session, files.assembled, uiLocale) : []

  let undoRoute: (() => Promise<void>) | null = null
  const transaction = db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    const perm = await tx.query<{ allowed: boolean }>(`SELECT app_member_can(app_tenant_id(), 'site.publish', 'write') AS allowed`)
    if (!perm.rows[0]?.allowed) throw new AppError('forbidden', 'insufficient permission to roll back site release')

    const targetRes = await tx.query<{
      id: string
      site_id: string
      status: string
      spec_version_id: string | null
      settings_snapshot: unknown
      current_release_id: string | null
    }>(
      `SELECT r.id, r.site_id, r.status, r.spec_version_id, r.settings_snapshot, s.current_release_id
         FROM site_release r
         JOIN site s ON s.tenant_id = r.tenant_id AND s.id = r.site_id
        WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`,
      [targetReleaseId],
    )
    const target = targetRes.rows[0]
    if (!target) throw new AppError('not_found', 'target release not found')
    if (!target.spec_version_id || !['LIVE', 'SUPERSEDED'].includes(target.status)) {
      throw new AppError('conflict', 'only previously published releases can be rolled back')
    }
    if (target.current_release_id === target.id) {
      throw new AppError('conflict', 'target release is already live')
    }
    if (claims.length > 0) return { ok: false as const, releaseId: '', qaReportId: null }

    const specRes = await tx.query<{ schema_version: string; spec: Record<string, unknown>; version: number }>(
      `SELECT schema_version, spec, version
         FROM site_spec_version
        WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND site_id = $2::uuid`,
      [target.spec_version_id, target.site_id],
    )
    const targetSpec = specRes.rows[0]
    if (!targetSpec) throw new AppError('not_found', 'target release specification not found')

    const nextVerRes = await tx.query<{ next_version: number }>(
      `SELECT (coalesce(max(version), 0) + 1)::int AS next_version FROM site_spec_version WHERE tenant_id = app_tenant_id() AND site_id = $1::uuid`,
      [target.site_id],
    )
    const nextVersion = nextVerRes.rows[0]?.next_version ?? 1

    const newSpecRes = await tx.query<{ id: string }>(
      `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
       VALUES (app_tenant_id(), $1::uuid, $2::int, $3, $4::jsonb, 'OWNER', app_user_id(), 'APPROVED')
       RETURNING id`,
      // the files are compiled again now, so they are today's templates
      [
        target.site_id,
        nextVersion,
        targetSpec.schema_version,
        JSON.stringify({
          ...targetSpec.spec,
          // what a later single-page publish keeps: the settings these files were built with, not the old form
          ...(targetSpec.spec.site && files?.assembled.releaseSite
            ? { site: { ...(targetSpec.spec.site as Record<string, unknown>), settings: files.assembled.releaseSite.settings } }
            : {}),
          // product pages are built from today's catalogue, so the quality check and the next single-page publish read today's
          catalogPages: files?.assembled.generatedCatalogPages,
          pageTemplates: PAGE_TEMPLATE_VERSION,
          withheldFactIds: [...(files?.assembled.internalFactIds ?? [])],
        }),
      ],
    )
    const newSpecId = newSpecRes.rows[0]?.id
    if (!newSpecId) throw new AppError('conflict', 'failed to create rollback spec version')

    const candidateId = randomUUID()
    const storagePrefix = `releases/${session.tenantId}/${candidateId}/`
    const newRelRes = await tx.query<{ id: string }>(
      `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, status, storage_prefix, rollback_of_id, published_by)
       VALUES ($5::uuid, app_tenant_id(), $1::uuid, $2::uuid, 'BUILDING', $3, $4::uuid, app_user_id())
       RETURNING id`,
      [target.site_id, newSpecId, storagePrefix, target.id, candidateId],
    )
    const newReleaseId = newRelRes.rows[0]?.id
    if (!newReleaseId) throw new AppError('conflict', 'failed to create rollback release candidate')

    const promoteRes = await tx.query<{
      release_status: string
      qa_report_id: string
      qa_status: string
    }>(
      `SELECT release_status, qa_report_id, qa_status
         FROM public.c6_member_publish_release($1::uuid, $2)`,
      [newReleaseId, C6_CHECKER_VERSION],
    )
    const promoted = promoteRes.rows[0]
    if (!promoted) throw new AppError('conflict', 'rollback release QA returned no rows')

    if (promoted.release_status === 'FAILED' || promoted.qa_status !== 'PASSED') {
      return { ok: false as const, releaseId: newReleaseId, qaReportId: promoted.qa_report_id }
    }

    // D-22: Restore rolled-back release's theme (id + colour/font overrides) and brand (logo + design tokens + tone).
    // A release that recorded none says nothing about them: the current ones stay.
    const restoredVisual = parseReleaseVisualSnapshot(targetSpec.spec, target.settings_snapshot)
    if (restoredVisual.theme) {
      const themePayload = JSON.stringify({
        id: restoredVisual.theme.id,
        ...(restoredVisual.theme.overrides && Object.keys(restoredVisual.theme.overrides).length > 0 ? { overrides: restoredVisual.theme.overrides } : {}),
      })
      await tx.query(
        `UPDATE site
            SET settings = coalesce(
                  settings,
                  jsonb_build_object('schemaVersion', 1, 'defaultLocale', default_locale, 'locales', to_jsonb(locales))
                )
                || jsonb_build_object(
                     'schemaVersion', 1,
                     'defaultLocale', default_locale,
                     'locales', to_jsonb(locales),
                     'theme', $2::jsonb
                   )
          WHERE tenant_id = app_tenant_id() AND id = $1::uuid`,
        [target.site_id, themePayload],
      )
    }
    if (restoredVisual.brand) {
      let validLogoAssetId: string | null = null
      if (restoredVisual.brand.logoAssetId) {
        const assetCheck = await tx.query<{ id: string }>(`SELECT id FROM asset WHERE tenant_id = app_tenant_id() AND id = $1::uuid AND kind = 'IMAGE'`, [
          restoredVisual.brand.logoAssetId,
        ])
        validLogoAssetId = assetCheck.rows[0]?.id ?? null
      }
      if (
        restoredVisual.brand.hadRow ||
        validLogoAssetId !== null ||
        Object.keys(restoredVisual.brand.designTokens).length > 0 ||
        restoredVisual.brand.tone !== null
      ) {
        await tx.query(
          `INSERT INTO brand (tenant_id, logo_asset_id, design_tokens, tone)
           VALUES (app_tenant_id(), $1::uuid, $2::jsonb, $3)
           ON CONFLICT (tenant_id) DO UPDATE
              SET logo_asset_id = EXCLUDED.logo_asset_id,
                  design_tokens = EXCLUDED.design_tokens,
                  tone = EXCLUDED.tone`,
          [validLogoAssetId, JSON.stringify(restoredVisual.brand.designTokens), restoredVisual.brand.tone],
        )
      } else {
        await tx.query(`UPDATE brand SET logo_asset_id = NULL, design_tokens = '{}'::jsonb, tone = NULL WHERE tenant_id = app_tenant_id()`)
      }
    }

    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
       VALUES (
         app_tenant_id(),
         'USER',
         app_user_id(),
         'release.rollback',
         'SITE_RELEASE',
         $1::uuid,
         jsonb_build_object('rollbackOfId', $2::text, 'rollbackOfVersion', $3::int, 'version', $4::int)
       )`,
      [newReleaseId, target.id, targetSpec.version, nextVersion],
    )

    const rowRes = await tx.query<ReleaseSqlRow>(`${RELEASE_ROW_QUERY} WHERE r.tenant_id = app_tenant_id() AND r.id = $1::uuid`, [newReleaseId])
    const row = rowRes.rows[0]
    if (!row) throw new AppError('not_found', 'rolled back release not found')
    // last step of the transaction: if the files or the route cannot be written, the rollback is not recorded
    if (!files) throw new AppError('not_found', 'target release specification not found')
    undoRoute = await writePublicFiles({ ...files, session, releaseId: newReleaseId, approvalTx: tx })
    return { ok: true as const, release: toReleaseRowView(row) }
  })
  const txOutcome = await transaction.catch(async (err: unknown) => {
    await restoreRoute(undoRoute)
    if (isWithdrawnWhilePublishing(err)) return null
    throw err
  })
  if (!txOutcome) return withdrawnOutcome(uiLocale)

  if (claims.length > 0) return { ok: false, code: 'validation_failed', releaseId: '', qaReportId: null, findings: claims }
  if (!txOutcome.ok) {
    const qa = await readReleaseQaReport(db, session, txOutcome.releaseId)
    const changed = qa.report ? await changedFigureSentences(db, session, qa.report.id, uiLocale) : new Map<string, string | null>()
    return {
      ok: false,
      code: 'validation_failed',
      releaseId: txOutcome.releaseId,
      qaReportId: qa.report?.id ?? txOutcome.qaReportId,
      findings: (qa.report?.findings ?? []).flatMap((f) => {
        const message = changed.get(f.id)
        if (message === null) return []
        return message
          ? { id: f.id, severity: f.severity, code: 'rollback_changed_fact', message, fixUrl: '/site/pages' }
          : { id: f.id, severity: f.severity, code: f.code, message: f.message, fixUrl: '/facts' }
      }),
    }
  }

  return txOutcome
}
