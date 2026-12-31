// The editor's preview of a stored draft: which version it is drawn from, and the other pages behind its links. Pages are
// compiled as publishing compiles them and nothing goes online. How long such versions stay: migration 1450.
import { randomUUID } from 'node:crypto'
import { AppError, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { applyBasketAdd } from '@platform/renderer/buyer-basket-add'
import { normalizeStoredDocument, type PageData, type PageType, type ThemeOverrides } from '@platform/sitespec'
import { inlineAssets } from '../editor/inline-assets.ts'
import {
  assembleMerchantSiteSpecFromDb,
  compileAndCutoverStorefrontRelease,
  resolveEffectiveStorefrontPublishTarget,
  type StorefrontPublishTarget,
} from './merchant-site-compile.ts'
import type { AdminSession } from './session.ts'

type File = { readonly content: string | Uint8Array; readonly contentType: string }

/** What a stored version of a page holds in one language; null when it has no words in that language yet */
export async function storedPageVersion(db: Db, session: AdminSession, pageId: string, version: number, locale: SiteLocale): Promise<PageData | null> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const found = await tx.query<{ data: unknown }>(
      `SELECT v.data FROM page_version v
        WHERE v.tenant_id = $1::uuid AND v.page_id = $2::uuid AND v.version = $3 AND app_member_can(v.tenant_id, 'page.edit', 'read')`,
      [session.tenantId, pageId, version],
    )
    if (!found.rows[0]) throw new AppError('not_found', 'page version not found')
    const doc = normalizeStoredDocument(found.rows[0].data) as { locales?: Partial<Record<string, PageData>> } | null
    return doc?.locales?.[locale] ?? null
  })
}

/** Whether this version is the page's draft, and whether clearing may take it */
export async function draftState(db: Db, session: AdminSession, pageId: string, version: number): Promise<'kept' | 'preview' | 'other'> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const found = await tx.query<{ for_preview: boolean }>(
      `SELECT v.for_preview FROM page_version v
         JOIN page p ON p.id = v.page_id AND p.tenant_id = v.tenant_id AND p.draft_version = v.version
        WHERE v.tenant_id = $1::uuid AND v.page_id = $2::uuid AND v.version = $3 AND app_member_can(v.tenant_id, 'page.edit', 'read')`,
      [session.tenantId, pageId, version],
    )
    const row = found.rows[0]
    // only a row that says so: anything less and the editor saves
    return row?.for_preview === false ? 'kept' : row?.for_preview === true ? 'preview' : 'other'
  })
}

/**
 * The page with its styles, scripts and photos inside: the preview frame has no address of its own that could answer for
 * them. The motion script is named in a tag that the page's own script reads; here it runs from the page itself.
 */
export function selfContained(
  html: string,
  file: (path: string) => { readonly content: string | Uint8Array; readonly contentType?: string } | undefined,
): string {
  const words: Record<string, { content: string }> = {}
  for (const [, path = ''] of html.matchAll(/"\/(assets\/[^"]+\.(?:css|js))"/g)) {
    const found = file(path)?.content
    if (typeof found === 'string') words[path] = { content: found }
  }
  // the published site's click counting has nothing to count in a preview
  const quiet = html.replace(/<script src="\/_api\/events\.js"[^>]*><\/script>\n?/g, '')
  const moving = quiet.replace(/<meta name="site-motion-layer" content="([^"]+)">/, '').replace('</body>', () => {
    const script = /<meta name="site-motion-layer" content="([^"]+)">/.exec(html)?.[1]
    return `${script ? `<script src="${script}"></script>` : ''}</body>`
  })
  return inlineAssets(oneCopy(moving, file), words).replace(PICTURE, (address, before: string, path: string) => {
    const found = file(path)
    if (!found?.contentType || typeof found.content === 'string') return address
    return `${before}data:${found.contentType.split(';')[0]};base64,${Buffer.from(found.content).toString('base64')}`
  })
}

// only where an address of this site begins: share and search tags name the same file with a host in front, and nothing
// in the frame reads those
const PICTURE = /(["'(\s,;=])\/(assets\/[A-Za-z0-9._/-]+\.(?:avif|gif|jpe?g|png|svg|webp))/g

/** Carried inside, every offered size would be a copy of its own: the preview keeps the picture's plain address only */
function oneCopy(html: string, file: (path: string) => { readonly content: string | Uint8Array } | undefined): string {
  const carried = (tag: string, name: string): boolean => {
    const path = new RegExp(`\\s${name}="/(assets/[^"\\s,]+)`).exec(tag)?.[1]
    return path !== undefined && file(path) !== undefined
  }
  return html.replace(/<(img|source|link)\b[^>]*>/g, (tag, element: string) => {
    if (element === 'img') return carried(tag, 'src') ? tag.replace(/\ssrcset="[^"]*,[^"]*"/, '') : tag
    if (element === 'link') return tag.includes('rel="preload"') && tag.includes('as="image"') ? '' : tag
    // a source for another screen size shows another picture; one that only offers formats and sizes can go
    return tag.includes(' media=') || !carried(tag, 'srcset') ? tag : ''
  })
}

export interface SavedPreview {
  readonly pageId: string
  readonly version: number
  readonly locale: SiteLocale
  /** the colors and fonts on the canvas, which are saved on their own */
  readonly overrides?: ThemeOverrides | undefined
}
type Site = Readonly<Record<string, File>>

/** Changes whenever any page or the settings of the site are saved */
async function siteStamp(db: Db, session: AdminSession, pageId: string): Promise<string> {
  return db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ stamp: string }>(
      `SELECT s.updated_at::text || string_agg(p.id::text || ':' || p.draft_version, ',' ORDER BY p.id) AS stamp
         FROM page o
         JOIN site s ON s.id = o.site_id AND s.tenant_id = o.tenant_id
         JOIN page p ON p.site_id = o.site_id AND p.tenant_id = o.tenant_id
        WHERE o.id = $1::uuid AND o.tenant_id = $2::uuid
        GROUP BY s.updated_at`,
      [pageId, session.tenantId],
    )
    return res.rows[0]?.stamp ?? ''
  })
}

// Following links asks for the same site several times
const KEPT_MS = 60_000
const sites = new Map<string, { at: number; files: Promise<Site> }>()

async function compileSavedSite(db: Db, session: AdminSession, preview: SavedPreview): Promise<Site> {
  const page = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ site_id: string; route: string; page_type: PageType }>(
      `SELECT site_id, route, page_type FROM page WHERE id = $1::uuid AND tenant_id = $2::uuid`,
      [preview.pageId, session.tenantId],
    )
    return res.rows[0]
  })
  if (!page) throw new AppError('not_found', 'page not found')
  const document = await storedPageVersion(db, session, preview.pageId, preview.version, preview.locale)

  let files: Site = {}
  const publishing = resolveEffectiveStorefrontPublishTarget()
  const target: StorefrontPublishTarget = {
    storage: publishing?.storage,
    siteEngine: {
      validatePlatformSubdomain: (label) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: () => 'preview.invalid',
      readObject: publishing?.siteEngine.readObject?.bind(publishing.siteEngine),
      async publishStaticRelease(input) {
        files = input.files
        return { storagePrefix: 'preview/' }
      },
    },
  }
  const assembled = await assembleMerchantSiteSpecFromDb({
    db,
    session,
    siteId: page.site_id,
    activeLocale: preview.locale,
    storefrontTarget: target,
    ...(document
      ? page.page_type === 'HOME'
        ? { activeHomePage: document, activeHomePageId: preview.pageId, activeHomeRoute: page.route }
        : { activePage: { pageId: preview.pageId, pageType: page.page_type, route: page.route, document } }
      : {}),
  })
  const { settings } = assembled.siteSpec
  const overrides = preview.overrides && Object.keys(preview.overrides).length > 0 ? preview.overrides : undefined
  await compileAndCutoverStorefrontRelease({
    target,
    repos: createPgDatabaseRepositories(db),
    session,
    releaseId: randomUUID(),
    assembled: {
      ...assembled,
      theme: getBuiltinThemeById(settings.theme.id) ?? assembled.theme,
      siteSpec: { ...assembled.siteSpec, settings: { ...settings, theme: { id: settings.theme.id, ...(overrides ? { overrides } : {}) } } },
    },
  })
  return files
}

/**
 * The page of the saved site behind an address such as /products; null when the site has no page there. `add` is the product
 * of a basket link, put into the basket page as the published site does.
 */
export async function savedPreviewPage(db: Db, session: AdminSession, preview: SavedPreview, address: string, add?: string): Promise<string | null> {
  const key = JSON.stringify([session.tenantId, session.userId, preview, await siteStamp(db, session, preview.pageId)])
  let site = sites.get(key)
  if (!site || Date.now() - site.at > KEPT_MS) {
    site = { at: Date.now(), files: compileSavedSite(db, session, preview) }
    if (sites.size >= 10) sites.clear()
    sites.set(key, site)
    site.files.catch(() => sites.delete(key))
  }
  const files = await site.files
  const wanted = address.replace(/^\/+|\/+$/g, '')
  const name = [wanted, wanted ? `${wanted}/index.html` : 'index.html', `${wanted}.html`].find((path) => path && Object.hasOwn(files, path))
  const file = name ? files[name] : undefined
  if (!file?.contentType.startsWith('text/html') || typeof file.content !== 'string') return null
  const html = add ? applyBasketAdd(file.content, add) : file.content
  return selfContained(html, (path) => (Object.hasOwn(files, path) ? files[path] : undefined))
}
