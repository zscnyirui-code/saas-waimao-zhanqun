// What the buyer site carries after a page was saved in the editor and published.
// (1) C3-04 / B5: a photo the release does not carry leaves no image and no private path behind; carried photos still show.
// (2) C3-12: a site that saved the form designer before keeps its thank-you text; a text the merchant wrote is published as written.
// Real migrations, the real create/save/publish actions, the real assembly and compiler; files are read back from the publish storage.
import { createHash, randomUUID } from 'node:crypto'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session, requireSession: async () => mocks.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { createHomeAction, publishReleaseAction, saveDraftAction } from '@/app/editor/actions'
import { createPageAction } from '@/app/editor/lifecycle-actions'
import { toPuckData } from '@/editor/puck-data'
import { configureStorefrontPublishTarget, getDefaultStorefrontPublishBundle, resetDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import { loadHomeDraft } from '@/server/pages'

// 1x1 PNG; a suffix after the image end keeps every photo's bytes different
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

interface Shop {
  tenantId: string
  userId: string
  siteId: string
}
interface Photo {
  id: string
  fileName: string
  storageKey: string
  shown: Buffer
}
type Release = Map<string, Buffer>

describe('the release of a page saved in the editor', () => {
  let tdb: TestDb
  let shop: Shop
  let n = 0

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const bundle = () => {
    const found = getDefaultStorefrontPublishBundle()
    if (!found) throw new Error('no local publish target')
    return found
  }
  const signIn = (s: Shop) => {
    mocks.session = { tenantId: s.tenantId, userId: s.userId }
  }

  async function openShop(): Promise<Shop> {
    const slug = `release-shop-${++n}`
    const [tenantId, userId, siteId] = [randomUUID(), randomUUID(), randomUUID()]
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, slug],
    )
    await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, `owner@${slug}.test`])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [tenantId, userId])
    await sql("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en'])", [siteId, tenantId])
    const made = { tenantId, userId, siteId }
    signIn(made)
    expect(await createHomeAction(siteId, 'en')).toEqual({ ok: true })
    return made
  }

  /** What the upload stores: the original under a private key that contains the tenant id. */
  async function upload(s: Shop, name: string): Promise<Photo> {
    const [id, sourceId] = [randomUUID(), randomUUID()]
    const fileName = `${name}.png`
    const storageKey = `tenants/${s.tenantId}/uploads/${fileName}`
    const original = Buffer.concat([PNG, Buffer.from(`original ${name}`)])
    await bundle().storage.putObject({ tenantId: s.tenantId, path: storageKey, body: original, contentType: 'image/png' })
    await sql(
      `INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by, data_level,
         data_level_confirmed_by, data_level_confirmed_at, scan_status)
       VALUES ($1, $2, 'IMAGE', $3, 'image/png', $4, $5, $6, $7, 'PUBLIC', $7, now(), 'CLEAN')`,
      [sourceId, s.tenantId, fileName, original.byteLength, sha(original), storageKey, s.userId],
    )
    await sql(
      `INSERT INTO asset (id, tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, width, height, source_file_id)
       VALUES ($1, $2, 'IMAGE', 'UPLOADED', $3, 'image/png', $4, $5, 1, 1, $6)`,
      [id, s.tenantId, storageKey, original.byteLength, sha(original), sourceId],
    )
    return { id, fileName, storageKey, shown: original }
  }

  /** The confirmed public main photo of a product on sale, with the rendition that may be shown. */
  async function uploadMainPhoto(s: Shop, name: string): Promise<Photo> {
    const photo = await upload(s, name)
    const productId = randomUUID()
    const shown = Buffer.concat([PNG, Buffer.from(`rendition ${name}`)])
    const renditionKey = `tenants/${s.tenantId}/renditions/${name}-960.png`
    await bundle().storage.putObject({ tenantId: s.tenantId, path: renditionKey, body: shown, contentType: 'image/png' })
    await sql(
      `INSERT INTO asset_rendition (tenant_id, asset_id, purpose, format, width, height, storage_key, mime_type, size_bytes)
       VALUES ($1, $2, 'RESPONSIVE', 'PNG', 960, 720, $3, 'image/png', $4)`,
      [s.tenantId, photo.id, renditionKey, shown.byteLength],
    )
    await sql(`INSERT INTO product (id, tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1, $2, $3, $3, $3, $3, 'ACTIVE')`, [
      productId,
      s.tenantId,
      `sku-${name}`,
    ])
    await sql(
      `INSERT INTO product_asset (tenant_id, product_id, asset_id, role, sort_order, match_method, confirmed_by, confirmed_at)
       VALUES ($1, $2, $3, 'MAIN', 0, 'MANUAL', $4, now())`,
      [s.tenantId, productId, photo.id, s.userId],
    )
    return { ...photo, shown }
  }

  async function savedHome(s: Shop) {
    const home = await loadHomeDraft(await mocks.getDb(), s, 'en')
    if (home.status !== 'ok' || !home.page) throw new Error('no home page')
    return { pageId: home.pageId, draftVersion: home.draftVersion, page: home.page }
  }
  async function editHome(s: Shop, edit: (page: PageData) => PageData): Promise<void> {
    const home = await savedHome(s)
    expect(await saveDraftAction(home.pageId, 'en', home.draftVersion, toPuckData(edit(home.page)))).toMatchObject({ ok: true })
  }

  /** Publishes the saved home page and returns every file of that release, by path. */
  async function publish(s: Shop): Promise<Release> {
    const put = vi.spyOn(bundle().storage, 'putObject')
    try {
      const res = await publishReleaseAction(toPuckData((await savedHome(s)).page), 'en')
      if (!res.ok) throw new Error(`not published: ${JSON.stringify(res)}`)
      expect(res.status).toBe('LIVE')
      const prefix = `releases/${s.tenantId}/${res.releaseId}/`
      const files: Release = new Map()
      for (const [object] of put.mock.calls) {
        if (object.path.startsWith(prefix)) files.set(object.path.slice(prefix.length), Buffer.from(object.body as Uint8Array | string))
      }
      expect(files.has('index.html'), 'home page released').toBe(true)
      return files
    } finally {
      put.mockRestore()
    }
  }
  const html = (files: Release, path = 'index.html') => files.get(path)?.toString('utf8') ?? ''

  /** Every image address in a page: tags, preloads, social image, inline styles and JSON-LD. */
  function imagePaths(page: string): string[] {
    const out: string[] = []
    for (const [tag] of page.matchAll(/<(?:img|source|video|link|meta)\b[^>]*>/g)) {
      const attr = (name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]
      const isLink = tag.startsWith('<link')
      const isMeta = tag.startsWith('<meta')
      if (!isLink && !isMeta) out.push(...[attr('src'), attr('poster')].filter((v) => v !== undefined))
      if (isLink && (attr('as') === 'image' || /icon/.test(attr('rel') ?? ''))) out.push(attr('href') ?? '')
      if (isMeta && /^(?:og|twitter):image(?::url|:secure_url)?$/.test(attr('property') ?? attr('name') ?? '')) out.push(attr('content') ?? '')
      for (const set of [attr('srcset'), attr('imagesrcset')]) out.push(...(set?.split(',').map((part) => part.trim().split(/\s+/)[0] ?? '') ?? []))
    }
    for (const [, url] of page.matchAll(/url\(\s*(?:&quot;|["'])?([^"')&]+)/g)) if (url) out.push(url)
    const walk = (node: unknown, key = ''): void => {
      if (typeof node === 'string') {
        if (/^(?:image|logo|thumbnailUrl|contentUrl)$/.test(key)) out.push(node)
      } else if (Array.isArray(node)) for (const child of node) walk(child, key)
      else if (node && typeof node === 'object')
        for (const [k, child] of Object.entries(node))
          walk(child, k === 'url' && (node as Record<string, unknown>)['@type'] === 'ImageObject' ? 'contentUrl' : k)
    }
    for (const [, json] of page.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)) walk(JSON.parse(json ?? 'null'))
    return out
  }
  function expectEveryImageReleased(files: Release): void {
    for (const [path, body] of files) {
      if (!path.endsWith('.html')) continue
      const page = body.toString('utf8')
      const ownHost = /<meta property="og:url" content="(https:\/\/[^/"]+)/.exec(page)?.[1] ?? 'https://own.invalid'
      for (const raw of imagePaths(page)) {
        if (raw.startsWith('data:')) continue
        const url = new URL(raw, ownHost)
        if (url.origin !== ownHost) continue
        expect(files.has(decodeURIComponent(url.pathname.slice(1))), `${path} shows ${raw}, which is not in the release`).toBe(true)
      }
    }
  }
  /** No released file names the photo: not its key or file name, nor any path with the tenant id. */
  function expectNoTraceOf(files: Release, photo: Photo, owner: Shop): void {
    for (const [path, body] of files) {
      const text = `${path}\n${body.toString('utf8')}`
      for (const secret of [photo.storageKey, photo.fileName, `/${owner.tenantId}/`]) {
        expect(text.includes(secret), `${path} contains ${secret}`).toBe(false)
      }
      expect(body.equals(photo.shown), `${path} is the photo itself`).toBe(false)
    }
  }
  const pathOf = (files: Release, photo: Photo) => [...files].find(([, body]) => body.equals(photo.shown))?.[0]
  const imageRef = (photo: Photo) => ({ assetId: photo.id, alt: '' })
  const heroWith = (media: unknown) => ({
    type: 'Hero',
    props: { id: 'hero-photo', _v: 1, headline: 'Valves made in Ningbo', subheadline: 'Drawings welcome', media, align: 'start' },
  })
  const withBlocks = (page: PageData, blocks: unknown[], rootProps: Record<string, unknown> = {}): PageData =>
    ({
      ...page,
      root: { props: { ...page.root.props, ...rootProps } },
      content: [...blocks, ...page.content.filter((block) => block.type === 'InquiryForm')],
    }) as PageData

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('STOREFRONT_STATIC_ROOT', undefined)
    configureStorefrontPublishTarget(null)
    resetDefaultStorefrontPublishBundle()
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 120_000)
  afterAll(async () => {
    resetDefaultStorefrontPublishBundle()
    vi.unstubAllEnvs()
    await tdb?.close()
  })
  beforeEach(async () => {
    shop = await openShop()
  })

  describe('photos', () => {
    it('an ordinary upload picked in a Hero is left out, without a trace, and the page is published with its texts', async () => {
      const photo = await upload(shop, 'workshop-line-7')
      await editHome(shop, (page) => withBlocks(page, [heroWith({ kind: 'image', image: imageRef(photo) })]))

      const files = await publish(shop)
      expect(html(files)).toContain('Valves made in Ningbo')
      expect(html(files)).toContain('Drawings welcome')
      expectNoTraceOf(files, photo, shop)
      expect(html(files)).not.toMatch(/<img\b/)
      expectEveryImageReleased(files)
    })

    it('the same holds for the social image, a carousel and an image block', async () => {
      const [first, second, social] = [await upload(shop, 'line-a'), await upload(shop, 'line-b'), await upload(shop, 'social-c')]
      await editHome(shop, (page) =>
        withBlocks(
          page,
          [
            heroWith({ kind: 'carousel', images: [imageRef(first), imageRef(second)] }),
            { type: 'Image', props: { id: 'image-1', _v: 1, image: imageRef(second), aspect: 'auto', caption: 'Our second line' } },
          ],
          { ogImage: imageRef(social) },
        ),
      )

      const files = await publish(shop)
      expect(html(files)).toContain('Valves made in Ningbo')
      for (const photo of [first, second, social]) expectNoTraceOf(files, photo, shop)
      expect(html(files)).not.toMatch(/<img\b|og:image/)
      expectEveryImageReleased(files)
    })

    it('a photo id of another workspace shows nothing, even when that workspace publishes the photo itself', async () => {
      const theirs = await uploadMainPhoto(shop, 'their-valve')
      const owner = shop
      const mine = await openShop()
      await editHome(mine, (page) => withBlocks(page, [heroWith({ kind: 'image', image: imageRef(theirs) })]))

      const files = await publish(mine)
      expect(html(files)).toContain('Valves made in Ningbo')
      expectNoTraceOf(files, theirs, owner)
      expect(html(files)).not.toMatch(/<img\b/)
      expectEveryImageReleased(files)
    })

    it('the confirmed main photo and the logo still appear, next to a photo that is left out', async () => {
      const main = await uploadMainPhoto(shop, 'ball-valve')
      const logo = await upload(shop, 'company-mark')
      const left = await upload(shop, 'spare-shot')
      await sql('INSERT INTO brand (tenant_id, logo_asset_id) VALUES ($1, $2)', [shop.tenantId, logo.id])
      await editHome(shop, (page) =>
        withBlocks(
          page,
          [
            heroWith({ kind: 'image', image: imageRef(main) }),
            { type: 'Image', props: { id: 'image-1', _v: 1, image: imageRef(left), aspect: 'auto' } },
            { type: 'Image', props: { id: 'image-2', _v: 1, image: imageRef(logo), aspect: 'auto' } },
          ],
          { ogImage: imageRef(main) },
        ),
      )

      const files = await publish(shop)
      const home = html(files)
      const [mainPath, logoPath] = [pathOf(files, main), pathOf(files, logo)]
      expect(mainPath, 'rendition of the main photo released').toBeDefined()
      expect(logoPath, 'logo released').toBeDefined()
      const hero = /<section\b[^>]*block-hero[\s\S]*?<\/section>/.exec(home)?.[0] ?? ''
      expect(imagePaths(hero)).toEqual([`/${mainPath}`])
      expect(/<img\b[^>]*data-brand-logo="true"[^>]*>/.exec(home)?.[0]).toContain(`src="/${logoPath}"`)
      // the header logo and the logo picked in the image block
      expect(imagePaths(home).filter((src) => src === `/${logoPath}`)).toHaveLength(2)
      expect(/<meta property="og:image" content="([^"]*)"/.exec(home)?.[1]).toMatch(new RegExp(`^https://[^/]+/${mainPath}$`))
      expectNoTraceOf(files, left, shop)
      expectEveryImageReleased(files)
    })
  })

  describe('thank-you text of the inquiry form', () => {
    const KEPT = { en: 'Thank you. We will reply by email.', zh: '感谢询盘，我们会通过邮件回复您。' }
    // What the form designer stored for a merchant who only saved the field list
    const saveDesignerBefore = (s: Shop, en = KEPT.en) =>
      sql('UPDATE site SET settings = $2::jsonb WHERE id = $1', [
        s.siteId,
        JSON.stringify({
          schemaVersion: 1,
          theme: { id: 'lighting-studio' },
          defaultLocale: 'en',
          locales: ['en'],
          inquiryForm: {
            fields: [
              { key: 'email', labelEn: 'Email', labelZh: '邮箱', required: true },
              { key: 'name', labelEn: 'Name', labelZh: '姓名', required: true },
              { key: 'company', labelEn: 'Buyer firm', labelZh: '公司', required: false },
              { key: 'message', labelEn: 'Message', labelZh: '留言', required: true },
            ],
            postSubmitMessageEn: en,
            postSubmitMessageZh: KEPT.zh,
          },
        }),
      ])
    const thanks = (files: Release, path = 'index.html') =>
      /<form\b[^>]*data-inquiry-form="true"[^>]*data-success-message="([^"]*)"/.exec(html(files, path))?.[1]
    const writeThanks = (s: Shop, text: string) =>
      editHome(s, (page) => ({
        ...page,
        content: page.content.map((block) =>
          block.type === 'InquiryForm' ? { ...block, props: { ...block.props, successMessage: text } } : block,
        ) as PageData['content'],
      }))
    const REPLY_TIME = /business day|within \w+ (?:hour|day)|工作日|小时内/i

    it('a site that saved the designer before and never wrote a text keeps "We will reply by email." on its next publish', async () => {
      const added = await createPageAction({ route: '/ask', pageType: 'CUSTOM', locale: 'en', title: 'Ask us' })
      expect(added).toMatchObject({ ok: true })
      await saveDesignerBefore(shop)

      for (const round of ['next publish', 'publish after that']) {
        const files = await publish(shop)
        expect(html(files), 'the saved field label is live, so the settings were read').toContain('Buyer firm')
        expect(thanks(files), `home, ${round}`).toBe(KEPT.en)
        expect(thanks(files, 'ask/index.html'), `added page, ${round}`).toBe(KEPT.en)
        for (const [path, body] of files) {
          if (path.endsWith('.html')) expect(REPLY_TIME.exec(body.toString('utf8'))?.[0], `${path} promises a reply time`).toBeUndefined()
        }
      }
    })

    it('the ready-made text of the form block is not taken for the merchant text', async () => {
      const readyMade = String((coreRegistry.get('InquiryForm')?.defaults as { successMessage?: unknown } | undefined)?.successMessage)
      expect(readyMade).toMatch(REPLY_TIME)
      await writeThanks(shop, readyMade)
      await saveDesignerBefore(shop)
      expect(thanks(await publish(shop))).toBe(KEPT.en)
    })

    it('a text the merchant wrote on the form is published as written, also when it names a reply time', async () => {
      await saveDesignerBefore(shop)
      for (const text of ['Our Hamburg desk calls you today.', 'We answer within one business day from Ningbo.']) {
        await writeThanks(shop, text)
        expect(thanks(await publish(shop))).toBe(text)
      }
    })

    it('a text stored in the settings by the merchant wins, and only on that site', async () => {
      const other = await openShop()
      await saveDesignerBefore(shop, 'Stored by the merchant.')
      await saveDesignerBefore(other)
      signIn(shop)
      expect(thanks(await publish(shop))).toBe('Stored by the merchant.')
      signIn(other)
      expect(thanks(await publish(other))).toBe(KEPT.en)
    })
  })
})
