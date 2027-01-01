/**
 * D-86: publishing one landing page builds on the release that is live. Every file visitors have now is kept byte for byte and
 * the stored specification keeps the live catalog, so edits saved to products or the company profile wait for a site publish.
 */

import { AppError, isSiteLocale, scanFactRefs } from '@platform/core'
import type { Db } from '@platform/db'
import type { SitePageInput } from '@platform/sitespec'
import type { AssembledMerchantSitePayload, StorefrontPublishTarget } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'
import { isInternalFact } from '../lib/fact-evidence-rule.ts'

type ReleaseFile = { readonly content: string | Uint8Array; readonly contentType: string }
type ReleaseFiles = Record<string, ReleaseFile>

const text = (file: ReleaseFile | undefined): string =>
  file === undefined ? '' : typeof file.content === 'string' ? file.content : new TextDecoder().decode(file.content)
const isText = (file: ReleaseFile): boolean => /html|css|javascript|json|xml/.test(file.contentType)

/** Files of the release that a page, stylesheet, script, sitemap or search index points to. */
function referencedPaths(source: string, from = ''): string[] {
  const local = source.replaceAll(/https?:\/\/[^/"'<>\s]+(?=\/)/g, '')
  const paths = new Set<string>()
  for (const [, raw = ''] of local.matchAll(/["'(=,>\s]\/(?!\/)([\w.~%@+/-]*)/g)) {
    const path = raw.replace(/\/+$/, '')
    if (path.startsWith('_api/') || path.split('/').includes('..')) continue
    paths.add(path === '' ? 'index.html' : /\.\w+$/.test(path) ? path : `${path}/index.html`)
  }
  // a stylesheet names its font files relative to itself
  const dir = from.slice(0, from.lastIndexOf('/') + 1)
  for (const [, raw = ''] of source.matchAll(/url\((fonts\/[\w.-]+)\)/g)) paths.add(`${dir}${raw}`)
  return [...paths]
}

/** Every file of a release that can be found: the given paths, and whatever the files found point to. */
async function readReleaseFiles(read: (path: string) => Promise<ReleaseFile | null>, start: readonly string[]): Promise<ReleaseFiles> {
  const files: ReleaseFiles = {}
  const seen = new Set(start)
  let queue = [...seen]
  while (queue.length > 0) {
    const batch = queue.slice(0, 16)
    queue = queue.slice(16)
    const found = await Promise.all(batch.map(async (path) => ({ path, file: await read(path) })))
    for (const { path, file } of found) {
      if (!file) continue
      files[path] = file
      if (!isText(file)) continue
      for (const next of referencedPaths(text(file), path)) {
        if (seen.has(next)) continue
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return files
}

/** The live files plus the landing page in each language, the assets only it uses, and its entries in the sitemap and search index. */
export function addLandingPage(live: ReleaseFiles, compiled: Readonly<ReleaseFiles>, route: string, locales: readonly string[]): ReleaseFiles {
  const slug = route.replace(/^\/+|\/+$/g, '')
  const routes = [slug, ...locales.map((locale) => `${locale}/${slug}`)]
  const files = { ...live }
  const queue: string[] = []
  for (const path of routes.map((r) => `${r}/index.html`)) {
    const page = compiled[path]
    if (!page) continue
    files[path] = page
    queue.push(...referencedPaths(text(page), path))
  }
  if (queue.length === 0) throw new AppError('internal', 'the landing page was not compiled')
  for (let path = queue.pop(); path !== undefined; path = queue.pop()) {
    const asset = compiled[path]
    if (!asset || files[path] || path.endsWith('.html')) continue
    files[path] = asset
    if (isText(asset)) queue.push(...referencedPaths(text(asset), path))
  }

  const isLanding = (url: string) => routes.includes(url.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+|\/+$/g, ''))
  const sitemap = files['sitemap.xml']
  if (sitemap) {
    const blocks = (xml: string) => xml.match(/ *<url>[\s\S]*?<\/url>\n?/g) ?? []
    const loc = (block: string) => /<loc>([^<]+)<\/loc>/.exec(block)?.[1] ?? ''
    const kept = blocks(text(sitemap)).filter((block) => !isLanding(loc(block)))
    const added = blocks(text(compiled['sitemap.xml'])).filter((block) => isLanding(loc(block)))
    const [head = ''] = text(sitemap).split(/ *<url>|<\/urlset>/, 1)
    const entries = [...kept, ...added].map((block) => `${block.trimEnd()}\n`).join('')
    files['sitemap.xml'] = { ...sitemap, content: `${head}${entries}</urlset>` }
  }
  for (const [path, index] of Object.entries(files)) {
    if (!/^search-index\..+\.json$/.test(path)) continue
    const docs = (file: ReleaseFile | undefined) => (file ? (JSON.parse(text(file)) as { route?: string }[]) : [])
    const own = (doc: { route?: string }) => isLanding(doc.route ?? '-')
    files[path] = { ...index, content: JSON.stringify([...docs(index).filter((d) => !own(d)), ...docs(compiled[path]).filter(own)]) }
  }
  return files
}

/** The site as assembled from today's data, with the catalog visitors see now in place of today's. */
function withLiveCatalog(assembled: AssembledMerchantSitePayload, catalog: readonly SitePageInput[], locales: readonly string[]): AssembledMerchantSitePayload {
  const { siteSpec, buyerPages, defaultLocale } = assembled
  const today = new Set(assembled.generatedCatalogPages.map((page) => page.id))
  const pages = [...siteSpec.pages.filter((page) => !today.has(page.id)), ...catalog]
  const ids = new Set(pages.map((page) => page.id))
  const live = new Map(catalog.map((page) => [page.id, page]))
  const nameOf = (id: string): string | undefined => {
    const document = live.get(id)?.document as { locales?: Record<string, { root?: { props?: { title?: unknown } } }> } | undefined
    const title = document?.locales?.[defaultLocale]?.root?.props?.title
    return typeof title === 'string' ? title : undefined
  }
  return {
    ...assembled,
    generatedCatalogPages: catalog,
    ...(assembled.releaseSite ? { releaseSite: { ...assembled.releaseSite, locales: locales.filter(isSiteLocale) } } : {}),
    siteSpec: {
      ...siteSpec,
      pages,
      settings: {
        ...siteSpec.settings,
        header: {
          ...siteSpec.settings.header,
          nav: siteSpec.settings.header.nav.filter((item) => item.link?.kind !== 'page' || ids.has(item.link.pageId)),
        },
        footer: {
          ...siteSpec.settings.footer,
          columns: siteSpec.settings.footer.columns.flatMap((column) => {
            const links = column.links.filter((item) => item.link.kind !== 'page' || ids.has(item.link.pageId))
            return links.length > 0 ? [{ ...column, links }] : []
          }),
        },
      },
    },
    buyerPages: buyerPages.catalog
      ? {
          ...buyerPages,
          catalog: {
            ...buyerPages.catalog,
            products: buyerPages.catalog.products.flatMap((product) => {
              const page = live.get(product.id)
              return page ? [{ ...product, name: nameOf(product.id) ?? product.name, detailHref: page.route }] : []
            }),
          },
        }
      : buyerPages,
  }
}

/**
 * What a publish of the landing page at `route` compiles and where it writes. Null when that cannot be built on the live release:
 * its files cannot be read, or its catalog shows a spec that is no longer confirmed, which no new release may carry.
 */
export async function buildOnLiveRelease(params: {
  readonly db: Db
  readonly session: AdminSession
  readonly siteId: string
  readonly route: string
  readonly assembled: AssembledMerchantSitePayload
  readonly target: StorefrontPublishTarget
  /** Languages of the live site: they stay, whether the landing page is written in them or not */
  readonly locales: readonly string[]
}): Promise<{ readonly assembled: AssembledMerchantSitePayload; readonly target: StorefrontPublishTarget } | null> {
  const { db, session, siteId, target } = params
  const { tenantId } = session
  const live = await db.asTenant({ tenantId, userId: session.userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const res = await tx.query<{
      release_id: string
      catalog: SitePageInput[] | null
      pages: unknown
      withheld: string[] | null
    }>(
      `SELECT r.id::text AS release_id, v.spec -> 'catalogPages' AS catalog, v.spec -> 'pages' AS pages, v.spec -> 'withheldFactIds' AS withheld
         FROM site s
         JOIN site_release r ON r.tenant_id = s.tenant_id AND r.id = s.current_release_id AND r.status = 'LIVE'
         JOIN site_spec_version v ON v.tenant_id = r.tenant_id AND v.id = r.spec_version_id
        WHERE s.tenant_id = $1::uuid AND s.id = $2::uuid`,
      [tenantId, siteId],
    )
    const row = res.rows[0]
    if (!row) return null
    const factIds = [...new Set(scanFactRefs(row.catalog ?? []).refs.map((ref) => ref.factId))]
    const usable = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM fact
        WHERE tenant_id = $1::uuid AND id = ANY($2::uuid[]) AND status = 'CONFIRMED'
          AND (valid_until IS NULL OR valid_until > (now() AT TIME ZONE 'UTC')::date)`,
      [tenantId, factIds],
    )
    if (usable.rows[0]?.n !== factIds.length) return null
    // The live files stay as they are, so a cost or supplier they cite would go out again with this page
    const withheld = new Set(row.withheld ?? [])
    const cited = [...new Set(scanFactRefs([row.catalog, row.pages]).refs.map((ref) => ref.factId))].filter((id) => !withheld.has(id))
    const fields = await tx.query<{ attribute_key: string; names: Record<string, string> | null; buyer_visible: boolean | null }>(
      `SELECT f.attribute_key, d.names, d.buyer_visible FROM fact f
         LEFT JOIN custom_attribute_def d ON d.tenant_id = f.tenant_id AND d.key = f.attribute_key
        WHERE f.tenant_id = $1::uuid AND f.id = ANY($2::uuid[])`,
      [tenantId, cited],
    )
    return fields.rows.some((f) => isInternalFact(f.attribute_key, f.names, f.buyer_visible)) ? null : row
  })
  if (!live) return null

  const read = async (path: string): Promise<ReleaseFile | null> => {
    const key = { tenantId, path: `releases/${tenantId}/${live.release_id}/${path}` }
    const stored = await (target.storage?.getObject ? target.storage.getObject(key) : target.siteEngine.readObject?.(key))?.catch((err: unknown) => {
      // text that only looks like a path can run through a file ("a.css/b"); any other failure must not lose a live page
      if ((err as { code?: unknown } | null)?.code === 'ENOTDIR') return null
      throw err
    })
    return stored ? { content: new Uint8Array(stored.body), contentType: stored.meta.contentType } : null
  }
  if (!(await read('index.html'))) return null

  const assembled = withLiveCatalog(params.assembled, live.catalog ?? [], params.locales)
  return {
    assembled,
    target: {
      ...target,
      siteEngine: {
        ...target.siteEngine,
        async publishStaticRelease(release) {
          // the landing page is compiled in its own languages only, so ask for the live pages of the others by name
          const names = Object.keys(release.files)
          const others = params.locales.flatMap((locale) => [
            `search-index.${locale}.json`,
            ...names.filter((name) => name.endsWith('.html')).map((name) => `${locale}/${name}`),
          ])
          const kept = await readReleaseFiles(read, ['index.html', 'sitemap.xml', ...names, ...others])
          return target.siteEngine.publishStaticRelease({ ...release, files: addLandingPage(kept, release.files, params.route, assembled.locales) })
        },
      },
    },
  }
}
