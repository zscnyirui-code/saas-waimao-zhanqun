// The editor's preview of a stored draft: which version it is drawn from, and the other pages behind its links. Pages are
// compiled as publishing compiles them and nothing goes online. How long such versions stay: migration 1450.
import { randomUUID } from 'node:crypto'
import { AppError, type SiteLocale } from '@platform/core'
import type { Db } from '@platform/db'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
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
  const moving = html.replace(/<meta name="site-motion-layer" content="([^"]+)">/, '').replace('</body>', () => {
    const script = /<meta name="site-motion-layer" content="([^"]+)">/.exec(html)?.[1]
    return `${script ? `<script src="${script}"></script>` : ''}</body>`
  })
  return inlineAssets(moving, words).replace(/\/(assets\/[A-Za-z0-9._/-]+\.(avif|jpe?g|png|svg|webp))/g, (address, path: string) => {
    const found = file(path)
    if (!found?.contentType || typeof found.content === 'string') return address
    return `data:${found.contentType.split(';')[0]};base64,${Buffer.from(found.content).toString('base64')}`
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

/** The page of the saved site behind an address such as /products; null when the site has no page there. */
export async function savedPreviewPage(db: Db, session: AdminSession, preview: SavedPreview, address: string): Promise<string | null> {
  const key = JSON.stringify([session.tenantId, session.userId, preview])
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
  return selfContained(file.content, (path) => (Object.hasOwn(files, path) ? files[path] : undefined))
}
