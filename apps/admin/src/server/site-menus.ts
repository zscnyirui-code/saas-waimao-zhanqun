// The menu editor's data: what the header menu and footer columns hold now, which pages they can link to, and saving them.
// They are site-wide and have no draft of their own: a save shows in the next preview and reaches buyers with the next publish.
import { AppError, isSiteLocale, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { type Link, REQUIRED_PAGE_TYPES, type SiteSettings, siteSettingsSchema } from '@platform/sitespec'
import { listSitePages } from './editor-lifecycle.ts'
import {
  assembleMerchantSiteSpecFromDb,
  generatedCatalogPageId,
  generatedRequiredPageId,
  hasSavedMenus,
  menuLinkOf,
  storedFooterColumns,
  storedHeaderMenu,
} from './merchant-site-compile.ts'
import type { PageSession } from './pages.ts'

export type HeaderMenu = SiteSettings['header']['nav']
export type FooterColumns = SiteSettings['footer']['columns']
export type MenuText = Partial<Record<SiteLocale, string>>
export interface MenuPage {
  readonly id: string
  readonly route: string
  readonly title: MenuText
}
export interface SiteMenus {
  readonly siteId: string
  /** Changes only when the menus do, so saving colours or a form elsewhere is no conflict here */
  readonly revision: string
  readonly canEdit: boolean
  readonly defaultLocale: SiteLocale
  readonly locales: readonly SiteLocale[]
  readonly header: HeaderMenu
  readonly footer: FooterColumns
  readonly pages: readonly MenuPage[]
}
export type SaveMenusResult =
  | { readonly ok: true; readonly revision: string }
  | { readonly ok: false; readonly reason: 'conflict' | 'read_only' | 'no_site' | 'invalid' }
  | { readonly ok: false; readonly reason: 'page_gone'; readonly pageIds: readonly string[] }

const MENU_REVISION = `md5(concat_ws('|', settings #> '{header,nav}', settings #> '{footer,columns}'))`
const PRODUCTS: MenuText = { en: 'Products', 'zh-CN': '产品', 'zh-TW': '產品' }

type SiteRow = { id: string; default_locale: string; locales: string[]; settings: unknown; revision: string; writable: boolean }
const member = (s: PageSession) => ({ tenantId: s.tenantId, userId: s.userId, actor: 'MEMBER' as const })

/** Null before the site exists. */
export async function loadSiteMenus(db: Db, session: PageSession): Promise<SiteMenus | null> {
  const site = await db.asTenant({ ...member(session), readOnly: true }, async (tx) => {
    const res = await tx.query<SiteRow>(
      `SELECT id, default_locale, locales, settings, ${MENU_REVISION} AS revision, app_member_can(tenant_id, 'page.edit', 'write') AS writable
         FROM site WHERE tenant_id = $1 ORDER BY created_at LIMIT 1`,
      [session.tenantId],
    )
    return res.rows[0]
  })
  if (!site?.settings || !isSiteLocale(site.default_locale)) return null
  const defaultLocale = site.default_locale
  const locales = site.locales.filter(isSiteLocale)

  // The same assembly a publish starts from, so the menu shown first is the one buyers would get
  const built = await assembleMerchantSiteSpecFromDb({ db, session, siteId: site.id, activeLocale: defaultLocale, filesUnread: true })
  const catalogId = generatedCatalogPageId(site.id)
  const generated = new Set(built.generatedCatalogPages.map((page) => page.id))
  const pages: MenuPage[] = built.siteSpec.pages
    .filter((page) => page.type !== 'NOT_FOUND' && !generated.has(page.id))
    .map((page) => {
      const docs = (page.document as { locales?: Partial<Record<SiteLocale, { root?: { props?: { title?: unknown } } }>> }).locales ?? {}
      const title = locales.flatMap((l) => {
        const text = docs[l]?.root?.props?.title
        return typeof text === 'string' && text.trim() ? [[l, text.trim()] as const] : []
      })
      return { id: page.id, route: page.route, title: Object.fromEntries(title) }
    })
  // The product list is offered before the first product too: its link appears with the first published product
  let catalog = pages.find((page) => page.route === '/products')
  if (!catalog) {
    catalog = { id: catalogId, route: '/products', title: PRODUCTS }
    pages.push(catalog)
  }

  const targetOf = menuLinkOf(site.id, built.siteSpec.pages)
  let header = storedHeaderMenu(site.settings).map((item) => (item.link ? { ...item, link: targetOf(item.link) } : item))
  if (!hasSavedMenus(site.settings)) {
    // Before the first save publishing adds the product list by itself, so it stands in the menu the merchant starts from
    const { id } = catalog
    header = built.siteSpec.settings.header.nav
    if (!header.some((item) => item.link?.kind === 'page' && item.link.pageId === id))
      header = [...header.slice(0, 1), { label: PRODUCTS, link: { kind: 'page', pageId: id } }, ...header.slice(1)]
  }
  const footer = storedFooterColumns(site.settings).map((column) => ({
    ...column,
    links: column.links.map((item) => ({ ...item, link: targetOf(item.link) })),
  }))

  return {
    siteId: site.id,
    revision: site.revision,
    canEdit: site.writable === true,
    defaultLocale,
    locales,
    header,
    footer,
    pages,
  }
}

export interface SaveMenusInput {
  readonly siteId: unknown
  readonly revision: unknown
  readonly header: unknown
  readonly footer: unknown
}

export async function saveSiteMenus(db: Db, session: PageSession, input: SaveMenusInput): Promise<SaveMenusResult> {
  const { shape } = siteSettingsSchema
  const header = shape.header.shape.nav.min(1).safeParse(input.header)
  const footer = shape.footer.shape.columns.safeParse(input.footer)
  if (!header.success || !footer.success || typeof input.siteId !== 'string' || typeof input.revision !== 'string') return { ok: false, reason: 'invalid' }
  const ownPages = await listSitePages(db, session)

  return db.asTenant(member(session), async (tx): Promise<SaveMenusResult> => {
    const res = await tx.query<SiteRow>(
      `SELECT id, default_locale, locales, settings, ${MENU_REVISION} AS revision,
              app_member_can(tenant_id, 'page.edit', 'write') AS writable
         FROM site WHERE tenant_id = $1 AND id::text = $2 FOR UPDATE`,
      [session.tenantId, input.siteId],
    )
    const site = res.rows[0]
    if (!site?.settings) return { ok: false, reason: 'no_site' }
    if (site.writable !== true) return { ok: false, reason: 'read_only' }
    if (site.revision !== input.revision) return { ok: false, reason: 'conflict' }

    const locale = site.default_locale as SiteLocale
    const texts = [...header.data.map((item) => item.label), ...footer.data.flatMap((column) => [column.title, ...column.links.map((item) => item.label)])]
    if (texts.some((text) => !text[locale]?.trim()) || header.data.some((item) => !item.link && !item.children?.length)) return { ok: false, reason: 'invalid' }

    // A link to a page made at publish time (a required page, the product list) or kept from an earlier save has no row here
    const pageIds = (links: readonly (Link | undefined)[]) => links.flatMap((link) => (link?.kind === 'page' ? [link.pageId] : []))
    const linksOf = (menu: HeaderMenu, columns: FooterColumns) => [
      ...menu.flatMap((item) => [item.link, ...(item.children ?? []).map((child) => child.link)]),
      ...columns.flatMap((column) => column.links.map((item) => item.link)),
    ]
    const kept = new Set(pageIds(linksOf(storedHeaderMenu(site.settings), storedFooterColumns(site.settings))))
    const fresh = pageIds(linksOf(header.data, footer.data)).filter((id) => !kept.has(id))
    const known = new Set([
      ...ownPages.map((page) => page.pageId),
      generatedCatalogPageId(site.id),
      ...REQUIRED_PAGE_TYPES.map((type) => generatedRequiredPageId(site.id, type)),
    ])
    const gone = fresh.filter((id) => !known.has(id))
    if (gone.length > 0) return { ok: false, reason: 'page_gone', pageIds: gone }

    const updated = await tx.query<{ revision: string }>(
      `UPDATE site
          SET settings = settings || jsonb_build_object(
                'menusSaved', true,
                'header', coalesce(settings -> 'header', '{}'::jsonb) || jsonb_build_object('nav', $3::jsonb),
                'footer', coalesce(settings -> 'footer', '{}'::jsonb) || jsonb_build_object('columns', $4::jsonb))
        WHERE tenant_id = $1 AND id = $2
        RETURNING ${MENU_REVISION} AS revision`,
      [session.tenantId, site.id, JSON.stringify(header.data), JSON.stringify(footer.data)],
    )
    const saved = updated.rows[0]
    if (!saved) throw new AppError('not_found', 'site not found')
    await tx.query(
      `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id)
       VALUES ($1, 'USER', $2, 'site.menus_updated', 'site_settings', $1)`,
      [session.tenantId, session.userId],
    )
    return { ok: true, revision: saved.revision }
  })
}
