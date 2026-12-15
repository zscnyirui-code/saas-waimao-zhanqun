// B4-07 / C2-05 / C6-01、07：商户按款、按语言保存文案，显式发布后买家才读到译文。
// 合成会话和上架状态、显式配置的进程内发布目标；不验证商品审批、冷启动、部署或真实访问。
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import type { MerchantProductCopy } from '@platform/db-repositories/merchant-product-copy'
import type { SearchIndexDocument } from '@platform/renderer'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'
import { GET, PUT } from '../src/app/api/merchant/products/[productId]/copy/[locale]/route'
import { publishReleaseAction } from '../src/app/editor/actions'
import { configureStorefrontPublishTarget, getConfiguredStorefrontPublishTarget } from '../src/server/editor-publish'
import { createHomeDraft, loadHomeDraft } from '../src/server/pages'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession, requireSession: currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const lamp = { sku: 'CD-12', modelNo: 'C-12', nameZh: '内部甲基础款', slug: 'cedar-12' }
const rail = { sku: 'CD-12P', modelNo: 'C-12P', nameZh: '内部乙加长款', slug: 'cedar-12p' }
function copy(locale: 'en' | 'zh-CN', title: string, description: string) {
  return { locale, title, description, sellingPoints: [], applications: [] } satisfies MerchantProductCopy
}
const lampEn = copy('en', 'Cedar C-12 Desk Lamp', 'Warm light for reading desks.')
const lampZh = copy('zh-CN', '雪松 C-12 书桌灯', '适用于阅读桌的暖光灯。')
const railEn = copy('en', 'Cedar C-12P Rail Light', 'Wide beam for display rails.')
const railZh = copy('zh-CN', '雪松 C-12P 轨道灯', '适用于展示架的宽光束灯。')

function endpoint(productId: string, locale: string) {
  const origin = 'https://merchant.example.test'
  return { origin, url: `${origin}/api/merchant/products/${productId}/copy/${locale}`, params: Promise.resolve({ productId, locale }) }
}

async function readCopy(productId: string, locale: string, expected: MerchantProductCopy | null) {
  const { url, params } = endpoint(productId, locale)
  const res = await GET(new Request(url), { params })
  expect(res.status).toBe(200)
  expect(await res.json()).toStrictEqual({ copy: expected })
}

async function addCopy(productId: string, next: MerchantProductCopy) {
  const { origin, url, params } = endpoint(productId, next.locale)
  const request = new Request(url, {
    method: 'PUT',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ expected: null, next }),
  })
  const res = await PUT(request, { params })
  expect(res.status).toBe(200)
  expect(await res.json()).toStrictEqual({ changed: true })
  await readCopy(productId, next.locale, next)
}

// 通过本地 Worker 按链接找商品而非按卡片顺序；保留 8 个响应，稍后与首版存储逐件对照。
async function buyerPages(worker: ReturnType<typeof createStorefrontWorker>, host: string, translated: boolean) {
  const files = new Map<string, string>()
  async function read(path: string) {
    const res = await worker.fetch(new Request(`https://${host}${path}`))
    expect(res.status, path).toBe(200)
    const text = await res.text()
    files.set(path.endsWith('.json') ? path.slice(1) : path.slice(1) + '/index.html', text)
    return text
  }
  for (const locale of ['en', 'zh-CN'] as const) {
    const zh = locale === 'zh-CN'
    const catalog = zh ? '/zh-CN/products' : '/products'
    const html = await read(catalog)
    const cards = html.match(/<article\b[^>]*>[\s\S]*?<\/article>/g) ?? []
    expect(cards).toHaveLength(2)
    const index = JSON.parse(await read(`/search-index.${locale}.json`)) as SearchIndexDocument[]
    const products = [
      [lamp, zh && translated ? lampZh : lampEn],
      [rail, zh ? railZh : railEn],
    ] as const
    for (const [item, { title, description }] of products) {
      const route = `${catalog}/${item.slug}`
      const linked = cards.filter((card) => card.includes(`href="${route}"`))
      expect(linked, route).toHaveLength(1)
      expect(linked[0]).toContain(`<h3>${title}</h3>`)
      expect(linked[0]).toContain(`<p>${description}</p>`)
      const detail = await read(route)
      const fullTitle = `${title} · ${zh ? '雪松照明' : 'Cedar Lighting'}`
      expect(detail).toContain(`<h1>${title}</h1>`)
      expect(detail).toContain(`<p class="subheadline">${description}</p>`)
      expect(detail).toContain(`<title>${fullTitle}</title>`)
      expect(detail).toContain(`<meta name="description" content="${description}">`)
      expect(detail).toContain(`<meta property="og:title" content="${fullTitle}">`)
      expect(detail).toContain(`<meta property="og:description" content="${description}">`)
      expect(detail).toContain(`<meta property="og:locale" content="${locale}">`)
      const hit = index.filter((doc) => doc.route === route)
      expect(hit, route).toHaveLength(1)
      expect(hit[0]).toMatchObject({ locale, title })
      expect(hit[0]?.excerpt).toContain(description)
    }
  }
  expect(files.size).toBe(8)
  return files
}

it('同店相近型号：补存甲款简中后，目录、详情分享信息与搜索仅在再次发布时从英文回退切换；乙款、英语和首版保留', async () => {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  const { tenantId, userId } = session
  const siteId = randomUUID()
  const previous = getConfiguredStorefrontPublishTarget()
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('ADAPTER_MODE', undefined)
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    const outbound = vi.fn(() => {
      throw new Error('Local requests only')
    })
    vi.stubGlobal('fetch', outbound)
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    currentSession.mockResolvedValue(session)
    const now = () => new Date('2026-12-14T12:45:00.000Z')
    const runtime = createPlatformBackendRuntime({ now })
    const { storage, edgeKv } = runtime.adapters
    expect([storage.impl, edgeKv.impl]).toEqual(['builtin', 'builtin'])
    configureStorefrontPublishTarget({ siteEngine: runtime.siteEngine, edgeKv, now })
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const slug = 'merchant-cedar-lamp'
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, slug)
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
                       VALUES ($1, $2, 'Cedar Lighting', '雪松照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'cedar@example.test','Cedar Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES($1,$2,'en',ARRAY['en','zh-CN']::text[])", [siteId, tenantId])
      await tx.query("INSERT INTO edge_route(hostname,tenant_id,site_id,release_id,site_status) VALUES($1,$2,$3,NULL,'SUBDOMAIN_ONLY')", [
        host,
        tenantId,
        siteId,
      ])
    })
    await createHomeDraft(db, session, siteId, 'en', {
      root: { props: { title: 'Cedar Lighting', description: 'Cedar lighting catalog.' } },
      content: [
        { type: 'Hero', props: { id: 'home-hero', _v: 1, headline: 'Cedar Lighting', media: { kind: 'none' }, align: 'start' } },
        {
          type: 'InquiryForm',
          props: {
            id: 'home-inquiry',
            _v: 1,
            title: 'Request Details',
            extraFields: ['company', 'country'],
            submitLabel: 'Send Inquiry',
            consentText: 'For reply only.',
            successMessage: 'Received.',
          },
        },
      ],
    })
    async function publish() {
      const home = await loadHomeDraft(db, session, 'en')
      if (home.status !== 'ok' || !home.page) throw new Error('Missing saved home page')
      const receipt = await publishReleaseAction(home.page, 'en')
      if (!receipt.ok) throw new Error(JSON.stringify(receipt))
      expect(receipt).toMatchObject({ siteId, status: 'LIVE' })
      expect(receipt.qaReportId).toBeTruthy()
      const ptr = await edgeKv.resolveHost(host)
      if (!ptr) throw new Error('Missing local release pointer')
      expect(ptr).toMatchObject({ tenantId, releaseId: receipt.releaseId })
      return ptr
    }
    // 只有商品状态由夹具显式控制；文案不预写 SQL，也不手工填充索引、产物或发布指针。
    const repo = createExtendedPgRepositories(db)
    const stage = (item: typeof lamp, status: 'DRAFT' | 'ACTIVE') => repo.upsertProductInDb({ ...session, ...item, status })
    const a = await stage(lamp, 'DRAFT')
    const b = await stage(rail, 'DRAFT')
    await addCopy(a.id, lampEn)
    await addCopy(b.id, railEn)
    await addCopy(b.id, railZh)
    await readCopy(a.id, 'zh-CN', null)
    expect((await stage(lamp, 'ACTIVE')).id).toBe(a.id)
    expect((await stage(rail, 'ACTIVE')).id).toBe(b.id)
    const first = await publish()
    const original = await buyerPages(worker, host, false)

    expect((await stage(lamp, 'DRAFT')).id).toBe(a.id)
    await addCopy(a.id, lampZh)
    expect((await stage(lamp, 'ACTIVE')).id).toBe(a.id)
    expect(await edgeKv.resolveHost(host)).toEqual(first)
    expect(await buyerPages(worker, host, false)).toEqual(original)

    const second = await publish()
    expect(second.releaseId).not.toBe(first.releaseId)
    expect(second.storagePrefix).not.toBe(first.storagePrefix)
    await buyerPages(worker, host, true)
    for (const [file, text] of original) {
      const stored = await storage.getObject({ tenantId, path: `${first.storagePrefix}/${file}` })
      expect(stored, file).not.toBeNull()
      expect(new TextDecoder().decode(stored?.body), file).toBe(text)
    }
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    configureStorefrontPublishTarget(previous)
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await fixture.close()
  }
}, 120_000)
