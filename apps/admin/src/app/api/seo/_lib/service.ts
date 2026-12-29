// ADM-SEO-META-REDIRECT-API：SEO 逐页 meta、站点级 SEO 模板与站内 301 重定向 PostgreSQL 服务层。
// 全部查询与写入均通过 db.asTenant({ ...session, actor: 'MEMBER' }) 执行，严格遵循 RLS 租户隔离与成员权限。
import { randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { normalizeStoredDocument, normalizeStoredPage, pageRootSchema } from '@platform/sitespec'
import type { AdminSession } from '@/server/session'
import { liveNoindexSinceVerification } from '@/server/site-noindex'
import {
  detectRedirectCycleOrDuplicate,
  isUuid,
  type NormalizedRedirectInput,
  type PageMetaPatchInput,
  type RobotsDirective,
  SEO_LOCALES,
  type SeoLocale,
} from './validation'

type MemberRole = 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER'
type ActorRole = 'owner' | 'admin' | 'editor' | 'viewer'

interface LocalizedMetaEntry {
  readonly title: string
  readonly description: string
  readonly canonicalPath: string
  readonly robots: RobotsDirective
  readonly noindex: boolean
}

export type SiteIndexingStatus = 'open' | 'unpublished' | 'subdomain_noindex' | 'republish_needed' | 'frozen' | 'site_noindex'

interface SiteRow {
  id: string
  default_locale: string
  locales: string[]
  settings: Record<string, unknown> | null
  status?: string
  current_release_id?: string | null
}

interface PageRow {
  id: string
  site_id: string
  route: string
  page_type: string
  status: string
  draft_data: Record<string, unknown> | null
  draft_version: number
}

interface RedirectRow {
  id: string
  site_id: string
  from_path: string
  to_path: string
  source: string
  page_id: string | null
  created_at: Date | string
  updated_at: Date | string
}

export interface FormattedRedirectRule {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly fromPath: string
  readonly toPath: string
  readonly statusCode: 301
  readonly source: string
  readonly pageId: string | null
  readonly updatedAt: string
}

const DEFAULT_TITLE_TEMPLATE = '{{pageTitle}} | {{siteName}}'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function toActorRole(role: string): ActorRole {
  const lower = role.toLowerCase()
  if (lower === 'owner' || lower === 'admin' || lower === 'editor') return lower
  return 'viewer'
}

function toPageKind(pageType: string): 'home' | 'category' | 'content' | 'product_template' | 'custom' {
  switch (pageType) {
    case 'HOME':
      return 'home'
    case 'CATEGORY':
      return 'category'
    case 'PRODUCT':
      return 'product_template'
    case 'ABOUT':
    case 'FACTORY':
    case 'OEM':
    case 'DOWNLOADS':
    case 'CONTACT':
    case 'FAQ':
    case 'ARTICLE':
    case 'ARTICLE_LIST':
    case 'PRIVACY':
    case 'TERMS':
    case 'LEGAL':
      return 'content'
    default:
      return 'custom'
  }
}

function extractLocalizedMeta(draftData: Record<string, unknown> | null, locale: SeoLocale, route: string): LocalizedMetaEntry {
  const localesObj = isRecord(draftData?.locales) ? draftData.locales : {}
  const locData = isRecord(localesObj[locale]) ? localesObj[locale] : {}
  const stored: unknown = normalizeStoredPage(locData)
  const rootObj = isRecord(stored) && isRecord(stored.root) ? stored.root : {}
  const rootProps = isRecord(rootObj.props) ? rootObj.props : {}

  const title = typeof rootProps.title === 'string' ? rootProps.title : ''
  const description = typeof rootProps.description === 'string' ? rootProps.description : ''
  const noindex = rootProps.noindex === true

  return { title, description, canonicalPath: route, robots: robotsFor(noindex), noindex }
}

/** 页面结构只存 noindex；robots 由它推出 */
function robotsFor(noindex: boolean): RobotsDirective {
  return noindex ? 'noindex, follow' : 'index, follow'
}

export type SeoRejectReason = 'TITLE_NOT_ALLOWED' | 'DESCRIPTION_NOT_ALLOWED' | 'NO_PAGE_IN_LANGUAGE' | 'CANONICAL_NOT_SUPPORTED' | 'ROBOTS_NOT_SUPPORTED'

const REJECT_MESSAGES: Record<SeoRejectReason, string> = {
  TITLE_NOT_ALLOWED: 'The title must be plain text without HTML tags or control characters.',
  DESCRIPTION_NOT_ALLOWED: 'The description must be plain text without HTML tags or control characters.',
  NO_PAGE_IN_LANGUAGE: 'This page has no content in this language yet. Add the language version before saving its search text.',
  CANONICAL_NOT_SUPPORTED: 'A custom canonical address cannot be stored; only the page’s own address is accepted.',
  ROBOTS_NOT_SUPPORTED: 'Only the noindex setting can be stored; link-following rules cannot be customised.',
}

export class SeoMetaRejected extends AppError {
  readonly reason: SeoRejectReason
  constructor(reason: SeoRejectReason) {
    super('invalid_input', REJECT_MESSAGES[reason])
    this.reason = reason
  }
}

function isSiteLevelNoindex(settings: Record<string, unknown> | null): boolean {
  if (!isRecord(settings)) return false
  if (settings.noindex === true) return true
  const seo = isRecord(settings.seo) ? settings.seo : null
  if (seo?.noindex === true) return true
  const robots = isRecord(settings.robots) ? settings.robots : null
  return robots?.disallowAll === true || robots?.noindex === true
}

function extractSiteSeoConfig(site: SiteRow, indexingStatus: SiteIndexingStatus = 'open', siteDomain = '') {
  const settings = isRecord(site.settings) ? site.settings : {}
  const seo = isRecord(settings.seo) ? settings.seo : {}
  const rawTpl = isRecord(seo.titleTemplate) ? seo.titleTemplate : {}
  const rawDesc = isRecord(seo.defaultDescription) ? seo.defaultDescription : {}
  const rawSiteName = isRecord(settings.siteName) ? settings.siteName : {}

  const titleTemplates: Record<SeoLocale, string> = {
    en: typeof rawTpl.en === 'string' && rawTpl.en.trim() ? rawTpl.en : DEFAULT_TITLE_TEMPLATE,
    'zh-CN': typeof rawTpl['zh-CN'] === 'string' && rawTpl['zh-CN'].trim() ? rawTpl['zh-CN'] : DEFAULT_TITLE_TEMPLATE,
    'zh-TW': typeof rawTpl['zh-TW'] === 'string' && rawTpl['zh-TW'].trim() ? rawTpl['zh-TW'] : DEFAULT_TITLE_TEMPLATE,
  }
  const defaultDescriptions: Record<SeoLocale, string> = {
    en: typeof rawDesc.en === 'string' ? rawDesc.en : '',
    'zh-CN': typeof rawDesc['zh-CN'] === 'string' ? rawDesc['zh-CN'] : '',
    'zh-TW': typeof rawDesc['zh-TW'] === 'string' ? rawDesc['zh-TW'] : '',
  }
  const siteNames: Record<SeoLocale, string> = {
    en: typeof rawSiteName.en === 'string' && rawSiteName.en.trim() ? rawSiteName.en : 'Merchant Official Site',
    'zh-CN': typeof rawSiteName['zh-CN'] === 'string' && rawSiteName['zh-CN'].trim() ? rawSiteName['zh-CN'] : '商户官方站点',
    'zh-TW': typeof rawSiteName['zh-TW'] === 'string' && rawSiteName['zh-TW'].trim() ? rawSiteName['zh-TW'] : '商戶官方站點',
  }

  return {
    siteId: site.id,
    defaultLocale: site.default_locale,
    locales: site.locales,
    siteDomain,
    siteNames,
    titleTemplates,
    defaultDescriptions,
    indexingStatus,
  }
}

function formatRedirectRow(row: RedirectRow): FormattedRedirectRule {
  const updatedAt = row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(row.updated_at).toISOString()
  return {
    id: row.id,
    from: row.from_path,
    to: row.to_path,
    fromPath: row.from_path,
    toPath: row.to_path,
    statusCode: 301,
    source: row.source,
    pageId: row.page_id,
    updatedAt,
  }
}

export async function resolveMemberAccess(
  tx: { query: <T>(sql: string, params?: readonly unknown[]) => Promise<{ rows: T[] }> },
  session: AdminSession,
  mode: 'read' | 'write',
): Promise<{ role: MemberRole; trustLevel: string; tenantSiteStatus: string }> {
  const { rows } = await tx.query<{
    role: MemberRole
    can_access: boolean
    trust_level: string | null
    tenant_site_status: string | null
  }>(
    `SELECT m.role,
            app_member_can(m.tenant_id, 'page.edit', $3) AS can_access,
            t.trust_level,
            t.site_status AS tenant_site_status
     FROM membership m
     JOIN tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.status = 'ACTIVE'
       AND t.status IN ('ONBOARDING', 'ACTIVE')`,
    [session.tenantId, session.userId, mode],
  )
  const row = rows[0]
  if (!row?.can_access) {
    throw new AppError('forbidden', mode === 'write' ? '当前成员无权修改 SEO 设置' : '当前成员无权读取 SEO 设置')
  }
  return {
    role: row.role,
    trustLevel: row.trust_level ?? 'T0',
    tenantSiteStatus: row.tenant_site_status ?? 'SUBDOMAIN_ONLY',
  }
}

async function resolveTenantSite(
  tx: { query: <T>(sql: string, params?: readonly unknown[]) => Promise<{ rows: T[] }> },
  tenantId: string,
  siteIdOrCurrent?: string,
): Promise<SiteRow> {
  if (siteIdOrCurrent && siteIdOrCurrent !== 'current') {
    if (!isUuid(siteIdOrCurrent)) {
      throw new AppError('invalid_input', '站点编号格式不合法')
    }
    const { rows } = await tx.query<SiteRow>(
      `SELECT id, default_locale, locales, settings, status, current_release_id::text AS current_release_id
       FROM site
       WHERE tenant_id = $1 AND id = $2
       LIMIT 1`,
      [tenantId, siteIdOrCurrent],
    )
    if (!rows[0]) throw new AppError('not_found', '站点不存在')
    return rows[0]
  }
  const { rows } = await tx.query<SiteRow>(
    `SELECT id, default_locale, locales, settings, status, current_release_id::text AS current_release_id
     FROM site
     WHERE tenant_id = $1
     ORDER BY created_at ASC
     LIMIT 1`,
    [tenantId],
  )
  if (!rows[0]) throw new AppError('not_found', '站点不存在')
  return rows[0]
}

async function resolveSiteIndexingStatus(
  tx: { query: <T>(sql: string, params?: readonly unknown[]) => Promise<{ rows: T[] }> },
  tenantId: string,
  site: SiteRow,
  member: { trustLevel: string; tenantSiteStatus: string },
): Promise<SiteIndexingStatus> {
  if (member.tenantSiteStatus === 'FROZEN' || member.tenantSiteStatus === 'OFFLINE' || member.tenantSiteStatus === 'SUSPENDED') {
    return 'frozen'
  }
  if (!site.current_release_id) {
    return 'unpublished'
  }
  const { rows: liveRows } = await tx.query<{ id: string }>(
    `SELECT id::text AS id
     FROM site_release
     WHERE tenant_id = $1::uuid AND site_id = $2::uuid AND id = $3::uuid AND status = 'LIVE'
     LIMIT 1`,
    [tenantId, site.id, site.current_release_id],
  )
  if (!liveRows[0]) {
    return 'unpublished'
  }
  if (isSiteLevelNoindex(site.settings)) {
    return 'site_noindex'
  }
  // the compiler goes by the trust level alone (site.indexable); the stored site status stays SUBDOMAIN_ONLY after verification
  if (member.trustLevel === 'T0') {
    return 'subdomain_noindex'
  }
  if (await liveNoindexSinceVerification(tx as Tx)) {
    return 'republish_needed'
  }
  return 'open'
}

/**
 * The domain buyers actually reach this site on: a verified custom domain (site_domain
 * ACTIVE, primary first) when there is one, otherwise the tenant's assigned platform
 * subdomain (<slug>.<PLATFORM_SITE_ROOT_DOMAIN>, the same host publishing routes to).
 */
async function resolveSiteDomain(tx: { query: <T>(sql: string, params?: readonly unknown[]) => Promise<{ rows: T[] }> }, tenantId: string): Promise<string> {
  const { rows } = await tx.query<{ hostname: string | null; slug: string | null }>(
    `SELECT (SELECT d.hostname FROM site_domain d
              WHERE d.tenant_id = t.id AND d.status = 'ACTIVE'
              ORDER BY d.is_primary DESC, d.created_at ASC LIMIT 1) AS hostname,
            t.slug
       FROM tenant t WHERE t.id = $1`,
    [tenantId],
  )
  const custom = rows[0]?.hostname?.trim().toLowerCase()
  if (custom) return custom
  const slug = rows[0]?.slug?.trim().toLowerCase()
  if (!slug) return ''
  const rootDomain = (process.env.PLATFORM_SITE_ROOT_DOMAIN ?? '').trim().toLowerCase() || 'residential-agent.com'
  return `${slug}.${rootDomain}`
}

export async function listSeoPagesMeta(db: Db, session: AdminSession, siteIdOrCurrent?: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await resolveMemberAccess(tx, session, 'read')
    const site = await resolveTenantSite(tx, session.tenantId, siteIdOrCurrent)
    const indexingStatus = await resolveSiteIndexingStatus(tx, session.tenantId, site, member)

    const { rows: pageRows } = await tx.query<PageRow>(
      `SELECT id, site_id, route, page_type, status, draft_data, draft_version
       FROM page
       WHERE tenant_id = $1 AND site_id = $2
       ORDER BY route ASC`,
      [session.tenantId, site.id],
    )

    const pages = pageRows.map((p) => {
      const locales: Record<SeoLocale, LocalizedMetaEntry> = {
        en: extractLocalizedMeta(p.draft_data, 'en', p.route),
        'zh-CN': extractLocalizedMeta(p.draft_data, 'zh-CN', p.route),
        'zh-TW': extractLocalizedMeta(p.draft_data, 'zh-TW', p.route),
      }
      const defaultMeta = locales[(site.default_locale as SeoLocale) || 'en'] ?? locales.en
      return {
        pageId: p.id,
        id: p.id,
        slugPath: p.route,
        route: p.route,
        pageName: defaultMeta.title || p.route,
        pageKind: toPageKind(p.page_type),
        pageType: p.page_type,
        isProductTemplate: p.page_type === 'PRODUCT',
        status: p.status,
        draftVersion: p.draft_version,
        noindex: defaultMeta.noindex,
        robots: defaultMeta.robots,
        locales,
      }
    })

    return {
      actorRole: toActorRole(member.role),
      site: extractSiteSeoConfig(site, indexingStatus, await resolveSiteDomain(tx, session.tenantId)),
      pages,
      confirmedFacts: [] as string[],
    }
  })
}

export async function getPageSeoMeta(db: Db, session: AdminSession, pageId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await resolveMemberAccess(tx, session, 'read')
    const { rows } = await tx.query<PageRow>(
      `SELECT id, site_id, route, page_type, status, draft_data, draft_version
       FROM page
       WHERE tenant_id = $1 AND id = $2
       LIMIT 1`,
      [session.tenantId, pageId],
    )
    const page = rows[0]
    if (!page) throw new AppError('not_found', '页面不存在')

    const locales: Record<SeoLocale, LocalizedMetaEntry> = {
      en: extractLocalizedMeta(page.draft_data, 'en', page.route),
      'zh-CN': extractLocalizedMeta(page.draft_data, 'zh-CN', page.route),
      'zh-TW': extractLocalizedMeta(page.draft_data, 'zh-TW', page.route),
    }

    return {
      pageId: page.id,
      siteId: page.site_id,
      route: page.route,
      pageType: page.page_type,
      status: page.status,
      draftVersion: page.draft_version,
      locales,
    }
  })
}

export async function updatePageSeoMeta(db: Db, session: AdminSession, pageId: string, input: PageMetaPatchInput) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await resolveMemberAccess(tx, session, 'write')
    const { rows } = await tx.query<PageRow>(
      `SELECT id, site_id, route, page_type, status, draft_data, draft_version
       FROM page
       WHERE tenant_id = $1 AND id = $2
       FOR UPDATE`,
      [session.tenantId, pageId],
    )
    const page = rows[0]
    if (!page) throw new AppError('not_found', '页面不存在')

    const rootProps = pageRootSchema.shape.props.shape
    if (!rootProps.title.safeParse(input.title).success) throw new SeoMetaRejected('TITLE_NOT_ALLOWED')
    if (!rootProps.description.safeParse(input.description).success) throw new SeoMetaRejected('DESCRIPTION_NOT_ALLOWED')

    const doc = normalizeStoredDocument(page.draft_data)
    const locales = isRecord(doc) && isRecord(doc.locales) ? doc.locales : {}
    const entry = locales[input.locale]
    if (!isRecord(entry) || !isRecord(entry.root) || !isRecord(entry.root.props)) throw new SeoMetaRejected('NO_PAGE_IN_LANGUAGE')

    const props: Record<string, unknown> = { ...entry.root.props, title: input.title, description: input.description }
    // 空描述不入库：存 '' 会盖掉站点默认描述
    if (input.description === '') delete props.description
    if (input.noindex !== undefined) props.noindex = input.noindex
    const noindex = props.noindex === true
    // 页面结构里没有 canonical 和 robots 的位置：本来就成立的值照收，存不下的明确拒绝
    const ownPaths = [page.route, `/${input.locale.toLowerCase()}${page.route === '/' ? '' : page.route}`]
    if (input.canonicalPath !== undefined && !ownPaths.includes(input.canonicalPath)) throw new SeoMetaRejected('CANONICAL_NOT_SUPPORTED')
    if (input.robots !== undefined && input.robots !== robotsFor(noindex)) throw new SeoMetaRejected('ROBOTS_NOT_SUPPORTED')

    const nextDraftData = {
      schemaVersion: 1,
      locales: { ...locales, [input.locale]: { ...entry, root: { ...entry.root, props } } },
    }

    const nextVersion = page.draft_version + 1
    const nextStatus = page.status === 'PUBLISHED' ? 'DRAFT' : page.status

    await tx.query(
      `UPDATE page
       SET draft_data = $3::jsonb, draft_version = $4, status = $5
       WHERE tenant_id = $1 AND id = $2`,
      [session.tenantId, page.id, JSON.stringify(nextDraftData), nextVersion, nextStatus],
    )

    const revisionId = randomUUID()
    return {
      ok: true,
      pageId: page.id,
      siteId: page.site_id,
      revisionId,
      draftVersion: nextVersion,
      status: nextStatus,
      locale: input.locale,
      meta: {
        title: input.title,
        description: input.description,
        canonicalPath: page.route,
        robots: robotsFor(noindex),
        noindex,
      },
    }
  })
}

export async function getSiteSeoSettings(db: Db, session: AdminSession, siteIdOrCurrent?: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await resolveMemberAccess(tx, session, 'read')
    const site = await resolveTenantSite(tx, session.tenantId, siteIdOrCurrent)
    return extractSiteSeoConfig(site, 'open', await resolveSiteDomain(tx, session.tenantId))
  })
}

export async function updateSiteSeoSettings(
  db: Db,
  session: AdminSession,
  siteIdOrCurrent: string | undefined,
  input: { readonly locale: SeoLocale; readonly titleTemplate: string; readonly defaultDescription?: string },
) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await resolveMemberAccess(tx, session, 'write')
    const site = await resolveTenantSite(tx, session.tenantId, siteIdOrCurrent)

    const currentSettings: Record<string, unknown> = isRecord(site.settings)
      ? { ...site.settings }
      : { schemaVersion: 1, defaultLocale: site.default_locale, locales: site.locales, theme: { id: 'modern-light' } }
    const currentSeo: Record<string, unknown> = isRecord(currentSettings.seo) ? { ...currentSettings.seo } : {}
    const currentTitleTpl: Record<string, unknown> = isRecord(currentSeo.titleTemplate) ? { ...currentSeo.titleTemplate } : {}
    const currentDefaultDesc: Record<string, unknown> = isRecord(currentSeo.defaultDescription) ? { ...currentSeo.defaultDescription } : {}

    currentTitleTpl[input.locale] = input.titleTemplate
    if (input.defaultDescription !== undefined) {
      currentDefaultDesc[input.locale] = input.defaultDescription.trim()
    }

    const nextSettings = {
      ...currentSettings,
      schemaVersion: 1,
      defaultLocale: site.default_locale,
      locales: site.locales,
      seo: {
        ...currentSeo,
        titleTemplate: currentTitleTpl,
        defaultDescription: currentDefaultDesc,
      },
    }

    await tx.query('UPDATE site SET settings = $3::jsonb WHERE tenant_id = $1 AND id = $2', [session.tenantId, site.id, JSON.stringify(nextSettings)])

    const revisionId = randomUUID()
    const nextConfig = extractSiteSeoConfig({ ...site, settings: nextSettings }, 'open', await resolveSiteDomain(tx, session.tenantId))

    return {
      ok: true,
      siteId: site.id,
      revisionId,
      locale: input.locale,
      titleTemplate: nextConfig.titleTemplates[input.locale],
      defaultDescription: nextConfig.defaultDescriptions[input.locale],
      titleTemplates: nextConfig.titleTemplates,
      defaultDescriptions: nextConfig.defaultDescriptions,
    }
  })
}

function getLatestUpdatedAt(items: readonly FormattedRedirectRule[]): string | null {
  let latest: string | null = null
  for (const item of items) {
    if (latest === null || item.updatedAt > latest) {
      latest = item.updatedAt
    }
  }
  return latest
}

export async function listSiteRedirects(db: Db, session: AdminSession, siteIdOrCurrent?: string) {
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const member = await resolveMemberAccess(tx, session, 'read')
    const site = await resolveTenantSite(tx, session.tenantId, siteIdOrCurrent)

    const { rows } = await tx.query<RedirectRow>(
      `SELECT id, site_id, from_path, to_path, source, page_id, created_at, updated_at
       FROM redirect
       WHERE tenant_id = $1 AND site_id = $2
       ORDER BY created_at ASC, from_path ASC`,
      [session.tenantId, site.id],
    )

    const rules = rows.map(formatRedirectRow)
    const lastUpdatedAt = getLatestUpdatedAt(rules)

    return {
      siteId: site.id,
      actorRole: toActorRole(member.role),
      rules,
      redirects: rules,
      allowedHosts: [] as string[],
      lastUpdatedAt,
    }
  })
}

/** Adds one or many rules in one transaction: either all of a pasted batch is saved, or none. */
export async function createSiteRedirects(db: Db, session: AdminSession, siteIdOrCurrent: string | undefined, rules: readonly NormalizedRedirectInput[]) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await resolveMemberAccess(tx, session, 'write')
    const site = await resolveTenantSite(tx, session.tenantId, siteIdOrCurrent)

    const { rows: existing } = await tx.query<{ id: string; from_path: string; to_path: string }>(
      'SELECT id, from_path, to_path FROM redirect WHERE tenant_id = $1 AND site_id = $2',
      [session.tenantId, site.id],
    )

    const candidateGraph = [...existing.map((r) => ({ from: r.from_path, to: r.to_path })), ...rules.map((r) => ({ from: r.from, to: r.to }))]
    const cycleCheck = detectRedirectCycleOrDuplicate(candidateGraph)
    if (!cycleCheck.ok) {
      throw new AppError('invalid_input', cycleCheck.errorCode)
    }

    const created = []
    for (const rule of rules) {
      const { rows: inserted } = await tx.query<RedirectRow>(
        `INSERT INTO redirect(tenant_id, site_id, from_path, to_path, source, page_id, created_by)
         VALUES ($1, $2, $3, $4, 'MANUAL', $5, $6)
         RETURNING id, site_id, from_path, to_path, source, page_id, created_at, updated_at`,
        [session.tenantId, site.id, rule.from, rule.to, rule.pageId ?? null, session.userId],
      )
      const insertedRow = inserted[0]
      if (!insertedRow) throw new AppError('internal', '创建重定向规则失败')
      created.push(formatRedirectRow(insertedRow))
    }
    return { siteId: site.id, created }
  })
}

export async function createSiteRedirect(db: Db, session: AdminSession, siteIdOrCurrent: string | undefined, rule: NormalizedRedirectInput) {
  const { siteId, created } = await createSiteRedirects(db, session, siteIdOrCurrent, [rule])
  const formatted = created[0]
  if (!formatted) throw new AppError('internal', '创建重定向规则失败')
  return { ok: true, siteId, redirect: formatted, rule: formatted }
}

export async function updateSiteRedirect(
  db: Db,
  session: AdminSession,
  siteIdOrCurrent: string | undefined,
  redirectId: string,
  rule: NormalizedRedirectInput,
) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await resolveMemberAccess(tx, session, 'write')
    const site = await resolveTenantSite(tx, session.tenantId, siteIdOrCurrent)

    const { rows: existing } = await tx.query<{ id: string; from_path: string; to_path: string }>(
      'SELECT id, from_path, to_path FROM redirect WHERE tenant_id = $1 AND site_id = $2',
      [session.tenantId, site.id],
    )
    if (!existing.some((r) => r.id === redirectId)) {
      throw new AppError('not_found', '重定向规则不存在')
    }

    const candidateGraph = [...existing.filter((r) => r.id !== redirectId).map((r) => ({ from: r.from_path, to: r.to_path })), { from: rule.from, to: rule.to }]
    const cycleCheck = detectRedirectCycleOrDuplicate(candidateGraph)
    if (!cycleCheck.ok) {
      throw new AppError('invalid_input', cycleCheck.errorCode)
    }

    const { rows: updated } = await tx.query<RedirectRow>(
      `UPDATE redirect
       SET from_path = $4, to_path = $5, page_id = COALESCE($6, page_id)
       WHERE tenant_id = $1 AND site_id = $2 AND id = $3
       RETURNING id, site_id, from_path, to_path, source, page_id, created_at, updated_at`,
      [session.tenantId, site.id, redirectId, rule.from, rule.to, rule.pageId ?? null],
    )
    if (!updated[0]) throw new AppError('not_found', '重定向规则不存在')

    const formatted = formatRedirectRow(updated[0])
    return { ok: true, siteId: site.id, redirect: formatted, rule: formatted }
  })
}

export async function replaceSiteRedirects(db: Db, session: AdminSession, siteIdOrCurrent: string | undefined, rules: readonly NormalizedRedirectInput[]) {
  const cycleCheck = detectRedirectCycleOrDuplicate(rules)
  if (!cycleCheck.ok) {
    throw new AppError('invalid_input', cycleCheck.errorCode)
  }

  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await resolveMemberAccess(tx, session, 'write')
    const site = await resolveTenantSite(tx, session.tenantId, siteIdOrCurrent)

    await tx.query('DELETE FROM redirect WHERE tenant_id = $1 AND site_id = $2', [session.tenantId, site.id])

    const inserted: FormattedRedirectRule[] = []
    for (const rule of rules) {
      const id = rule.id && isUuid(rule.id) ? rule.id : randomUUID()
      const { rows } = await tx.query<RedirectRow>(
        `INSERT INTO redirect(id, tenant_id, site_id, from_path, to_path, source, page_id, created_by)
         VALUES ($1, $2, $3, $4, $5, 'MANUAL', $6, $7)
         RETURNING id, site_id, from_path, to_path, source, page_id, created_at, updated_at`,
        [id, session.tenantId, site.id, rule.from, rule.to, rule.pageId ?? null, session.userId],
      )
      const insertedRow = rows[0]
      if (!insertedRow) throw new AppError('internal', '写入重定向规则失败')
      inserted.push(formatRedirectRow(insertedRow))
    }

    const lastUpdatedAt = getLatestUpdatedAt(inserted)

    return {
      ok: true,
      siteId: site.id,
      revisionId: randomUUID(),
      rules: inserted,
      redirects: inserted,
      lastUpdatedAt,
    }
  })
}

export async function deleteSiteRedirect(db: Db, session: AdminSession, siteIdOrCurrent: string | undefined, redirectId: string) {
  return db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
    await resolveMemberAccess(tx, session, 'write')
    const site = await resolveTenantSite(tx, session.tenantId, siteIdOrCurrent)

    const { rows } = await tx.query<{ id: string }>(
      `DELETE FROM redirect
       WHERE tenant_id = $1 AND site_id = $2 AND id = $3
       RETURNING id`,
      [session.tenantId, site.id, redirectId],
    )
    if (!rows[0]) throw new AppError('not_found', '重定向规则不存在')

    return { ok: true, siteId: site.id, deletedId: rows[0].id }
  })
}

export function normalizeSupportedLocales(): readonly SeoLocale[] {
  return SEO_LOCALES
}
