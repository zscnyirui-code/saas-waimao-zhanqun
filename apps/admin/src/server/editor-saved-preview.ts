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
type Carried = { readonly content: string | Uint8Array; readonly contentType?: string; readonly beyond?: boolean }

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
 * Photos have a limit all together (PHOTO_CHARS): what goes beyond shows a plain gray picture, so no page is too large.
 */
export function selfContained(html: string, file: (path: string) => Carried | undefined): string {
  let used = 0
  return withoutPhotos(html, file).replace(PICTURE, (address, before: string, path: string) => {
    const found = file(path)
    if (found?.beyond) return `${before}${NEUTRAL}`
    if (!found?.contentType || typeof found.content === 'string') return address
    const size = base64Length(found.content)
    if (used + size > PHOTO_CHARS) return `${before}${NEUTRAL}`
    used += size
    return `${before}data:${found.contentType.split(';')[0]};base64,${Buffer.from(found.content).toString('base64')}`
  })
}
// base64 characters of photos in one answer, each copy counted
const PHOTO_CHARS = 60_000_000
const base64Length = (bytes: string | Uint8Array): number => Math.ceil(bytes.length / 3) * 4
const NEUTRAL = 'data:image/gif;base64,R0lGODlhAQABAIAAAMzMzAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw=='

/** Everything but the photos */
function withoutPhotos(html: string, file: (path: string) => Carried | undefined): string {
  const words: Record<string, { content: string }> = {}
  for (const [, path = ''] of html.matchAll(/"\/(assets\/[^"]+\.(?:css|js))"/g)) {
    const found = file(path)?.content
    if (typeof found === 'string') words[path] = { content: path.endsWith('.css') ? fontsInside(found, file) : found }
  }
  // the published site's click counting has nothing to count in a preview
  const quiet = html.replace(/<script src="\/_api\/events\.js"[^>]*><\/script>\n?/g, '')
  const moving = quiet.replace(/<meta name="site-motion-layer" content="([^"]+)">/, '').replace('</body>', () => {
    const script = /<meta name="site-motion-layer" content="([^"]+)">/.exec(html)?.[1]
    return `${script ? `<script src="${script}"></script>` : ''}</body>`
  })
  return inlineAssets(sharedPhotos(oneCopy(moving, file), file), words)
}

// what stands inside these is not a picture of the page
const IMAGES = /<(script|style|template|noscript|textarea|title)\b[^>]*>[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<img\b[^>]*>/gi
const PHOTO_SRC = /\ssrc="\/(assets\/[A-Za-z0-9._/-]+\.(?:avif|gif|jpe?g|png|svg|webp))"/

/** A photo that several <img> show is written into the first only; one small script hands it on to the others */
function sharedPhotos(html: string, file: (path: string) => Carried | undefined): string {
  const photo = (tag: string): string | undefined => {
    const path = tag.startsWith('<img') ? PHOTO_SRC.exec(tag)?.[1] : undefined
    return path !== undefined && file(path) !== undefined ? path : undefined
  }
  const uses = new Map<string, number>()
  for (const [tag] of html.matchAll(IMAGES)) {
    const path = photo(tag)
    if (path) uses.set(path, (uses.get(path) ?? 0) + 1)
  }
  const ids = new Map<string, number>()
  const marked = html.replace(IMAGES, (tag) => {
    const path = photo(tag)
    if (!path || uses.get(path) === 1) return tag
    const id = ids.get(path)
    if (id !== undefined) return tag.replace(PHOTO_SRC, ` src="${NEUTRAL}" data-photo-of="${id}"`)
    ids.set(path, ids.size)
    return tag.replace('<img', `<img data-photo="${ids.size - 1}"`)
  })
  // merchant words are escaped, so these two finds meet only tags
  const last = marked.lastIndexOf(' data-photo-of="')
  if (last < 0) return marked
  // before the page's own scripts, so that they find the photos in place
  const own = marked.indexOf('<script src="', last)
  const at = own >= 0 ? own : marked.indexOf('</body>', last)
  const end = at >= 0 ? at : marked.length
  return `${marked.slice(0, end)}${HAND_ON}${marked.slice(end)}`
}
const HAND_ON = `<script>for(const e of document.querySelectorAll('img[data-photo-of]'))e.src=document.querySelector('img[data-photo="'+e.dataset.photoOf+'"]').getAttribute('src')</script>`

/** A stylesheet with its font files inside. Only ever a stylesheet: in the page the same words can be a merchant's own text. */
export function fontsInside(css: string, file: (path: string) => { readonly content: string | Uint8Array } | undefined): string {
  return css.replace(FONT, (address, _quote: string, name: string) => {
    const found = file(`assets/fonts/${name}`)?.content
    if (!found || typeof found === 'string') return address
    return `url(data:font/woff2;base64,${Buffer.from(found).toString('base64')})`
  })
}
const FONT = /url\((["']?)(?:\/assets\/)?fonts\/([A-Za-z0-9._-]+\.woff2)\1\)/g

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
    // nothing to fetch early: what the page needs is in it
    if (element === 'link') return tag.includes('rel="preload"') && /as="(image|font)"/.test(tag) ? '' : tag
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

/**
 * Changes whenever any page or the settings of the site are saved. Asked before anything that is kept is served: it is
 * refused to whoever may no longer read the pages.
 */
async function siteStamp(db: Db, session: AdminSession, pageId: string): Promise<string> {
  const stamp = await db.asTenant({ tenantId: session.tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{ stamp: string }>(
      `SELECT s.updated_at::text || string_agg(p.id::text || ':' || p.draft_version, ',' ORDER BY p.id) AS stamp
         FROM page o
         JOIN site s ON s.id = o.site_id AND s.tenant_id = o.tenant_id
         JOIN page p ON p.site_id = o.site_id AND p.tenant_id = o.tenant_id
        WHERE o.id = $1::uuid AND o.tenant_id = $2::uuid AND app_member_can(o.tenant_id, 'page.edit', 'read')
        GROUP BY s.updated_at`,
      [pageId, session.tenantId],
    )
    return res.rows[0]?.stamp
  })
  if (!stamp) throw new AppError('not_found', 'page not found')
  return stamp
}

type OnRequest = Readonly<Record<string, { readonly storageKey: string; readonly contentType: string }>>

/**
 * The page self-contained, with the photos that the compile only listed (filesOnRequest) read now: those the answer will
 * carry, a few at a time, so that a compiled site that is kept holds no photo.
 */
export async function selfContainedWithPhotos(session: AdminSession, html: string, files: Site | StringFiles, onRequest: OnRequest = {}): Promise<string> {
  const publishing = resolveEffectiveStorefrontPublishTarget()
  const listed = new Map(Object.entries(onRequest).filter(([, wanted]) => wanted.contentType.startsWith('image/')))
  const read = new Map<string, Carried | undefined>()
  const load = async (name: string): Promise<void> => {
    const wanted = listed.get(name)
    if (!wanted) return
    const input = { tenantId: session.tenantId, path: wanted.storageKey }
    const stored = publishing?.storage ? await publishing.storage.getObject(input) : await publishing?.siteEngine.readObject?.(input)
    read.set(name, stored ? { content: stored.body, contentType: wanted.contentType } : undefined)
  }
  const file = (path: string): Carried | undefined => (Object.hasOwn(files, path) ? files[path] : read.get(path))
  // until they are read, the listed ones count as there
  const page = withoutPhotos(html, (path) => (listed.has(path) ? { content: '' } : file(path)))
  const shown = Array.from(page.matchAll(PICTURE), (match) => match[2] ?? '')
  const unread = (path: string): boolean => listed.has(path) && !Object.hasOwn(files, path) && !read.has(path)
  const waiting = [...new Set(shown)].filter(unread)
  let next = 0
  let used = 0
  let size = 0
  for (const path of shown) {
    if (unread(path)) {
      // four at a time, fewer near the limit
      const few = size ? Math.max(1, Math.min(4, Math.floor((PHOTO_CHARS - used) / size))) : 4
      await Promise.all(waiting.slice(next, next + few).map(load))
      next += few
    }
    const found = file(path)
    if (!found?.contentType || typeof found.content === 'string') continue
    size = base64Length(found.content)
    if (used + size > PHOTO_CHARS) break
    used += size
  }
  return selfContained(html, (path) => (unread(path) ? { content: '', beyond: true } : file(path)))
}
type StringFiles = Readonly<Record<string, { readonly content: string | Uint8Array; readonly contentType?: string }>>

// Following links asks for the same site several times. Each member has one kept (the last that was looked at), and all
// together they are few and of bounded size: a site with its fonts and downloads is large.
const KEPT_MS = 60_000
const KEPT_SITES = 2
const KEPT_BYTES = 256 * 1024 * 1024
interface Compiled {
  readonly files: Site
  readonly onRequest: OnRequest
}
interface Kept {
  readonly key: string
  readonly at: number
  readonly compiled: Promise<Compiled>
  bytes: number
  timer?: ReturnType<typeof setTimeout>
}
const sites = new Map<string, Kept>()

function drop(member: string): void {
  clearTimeout(sites.get(member)?.timer)
  sites.delete(member)
}

function keptSite(member: string, key: string, compile: () => Promise<Compiled>): Promise<Compiled> {
  for (const [who, entry] of sites) if (Date.now() - entry.at >= KEPT_MS) drop(who)
  const found = sites.get(member)
  drop(member)
  if (found?.key === key) {
    // put back as the last one looked at
    sites.set(member, found)
    expire(member, found)
    return found.compiled
  }
  for (const who of sites.keys()) if (sites.size >= KEPT_SITES) drop(who)
  const fresh: Kept = { key, at: Date.now(), compiled: compile(), bytes: 0 }
  sites.set(member, fresh)
  expire(member, fresh)
  fresh.compiled.then(
    ({ files }) => {
      fresh.bytes = Object.values(files).reduce((sum, file) => sum + file.content.length, 0)
      let total = [...sites.values()].reduce((sum, entry) => sum + entry.bytes, 0)
      for (const [who, entry] of sites) {
        if (total <= KEPT_BYTES) break
        total -= entry.bytes
        drop(who)
      }
    },
    () => {
      if (sites.get(member) === fresh) drop(member)
    },
  )
  return fresh.compiled
}

/** Lets go of it when its time is over, also when nobody asks again */
function expire(member: string, entry: Kept): void {
  entry.timer = setTimeout(
    () => {
      if (sites.get(member) === entry) drop(member)
    },
    entry.at + KEPT_MS - Date.now(),
  )
  ;(entry.timer as { unref?: () => void }).unref?.()
}

async function compileSavedSite(db: Db, session: AdminSession, preview: SavedPreview): Promise<Compiled> {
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
    filesOnRequest: true,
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
  return { files, onRequest: assembled.filesOnRequest ?? {} }
}

/**
 * The page of the saved site behind an address such as /products; null when the site has no page there. `add` is the product
 * of a basket link, put into the basket page as the published site does.
 */
export async function savedPreviewPage(db: Db, session: AdminSession, preview: SavedPreview, address: string, add?: string): Promise<string | null> {
  const key = JSON.stringify([preview, await siteStamp(db, session, preview.pageId)])
  const { files, onRequest } = await keptSite(`${session.tenantId}:${session.userId}`, key, () => compileSavedSite(db, session, preview))
  const wanted = address.replace(/^\/+|\/+$/g, '')
  const name = [wanted, wanted ? `${wanted}/index.html` : 'index.html', `${wanted}.html`].find((path) => path && Object.hasOwn(files, path))
  const file = name ? files[name] : undefined
  if (!file?.contentType.startsWith('text/html') || typeof file.content !== 'string') return null
  const html = add ? applyBasketAdd(file.content, add) : file.content
  return selfContainedWithPhotos(session, html, files, onRequest)
}
