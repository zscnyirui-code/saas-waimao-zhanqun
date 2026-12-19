// ADM-SEO-META-REDIRECT-API：SEO 逐页 meta 与 301 重定向读写接口验收锁测。
// 使用真实 pglite 数据库、全量迁移、RLS 与 trg_page_guard / redirect CHECK 约束验证：
// 1. 未登录 401（全部 SEO / merchant / pages / sites 接口）
// 2. 同源 Origin 校验 403 与非法 UUID 400
// 3. 逐页 SEO meta（title / description / canonicalPath / robots / noindex）多语读写回显与 draft_version 递增（保留已有 Puck 内容）
// 4. 站点级 SEO 设置（titleTemplate / defaultDescription）读写与缺少占位符校验 400
// 5. 301 重定向完整 CRUD（GET / POST / PUT 批量与单条 / DELETE）
// 6. 自循环、多跳成环、开放重定向（//evil.com、https://evil.com、/\evil.com、javascript:）、非法路径与重复来源校验拒收 400
// 7. 租户隔离（跨租户 pageId / siteId / redirectId 返回 404，列表不泄漏他租户数据）
// 8. 权限校验（VIEWER 只读成员写操作拒收 403）

import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getMerchantPageMeta, PATCH as patchMerchantPageMeta, PUT as putMerchantPageMeta } from '../src/app/api/merchant/pages/[pageId]/meta/route'
import { GET as getMerchantPagesMetaInventory } from '../src/app/api/merchant/pages/meta/route'
import {
  DELETE as deleteMerchantSiteRedirect,
  GET as getMerchantSiteRedirects,
  POST as postMerchantSiteRedirect,
  PUT as putMerchantSiteRedirects,
} from '../src/app/api/merchant/sites/[siteId]/redirects/route'
import {
  GET as getMerchantSiteSeoSettings,
  PATCH as patchMerchantSiteSeoSettings,
  PUT as putMerchantSiteSeoSettings,
} from '../src/app/api/merchant/sites/[siteId]/settings/seo/route'
import { GET as getPageMeta, PATCH as patchPageMeta } from '../src/app/api/pages/[pageId]/meta/route'
import { GET as getSeoMeta, PATCH as patchSeoMeta, PUT as putSeoMeta } from '../src/app/api/seo/meta/route'
import { DELETE as deleteSeoRedirect, GET as getSeoRedirects, POST as postSeoRedirect, PUT as putSeoRedirects } from '../src/app/api/seo/redirects/route'
import {
  DELETE as deleteSiteRedirect,
  GET as getSiteRedirects,
  POST as postSiteRedirect,
  PUT as putSiteRedirects,
} from '../src/app/api/sites/[siteId]/redirects/route'
import { GET as getSiteSeoSettings, PATCH as patchSiteSeoSettings } from '../src/app/api/sites/[siteId]/settings/seo/route'

const { cookieMock, getDbMock } = vi.hoisted(() => ({ cookieMock: vi.fn(), getDbMock: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookieMock }) }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))

const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const ORIGIN = 'https://merchant.example.test'

const tenantA = randomUUID()
const tenantB = randomUUID()
const ownerA = randomUUID()
const viewerA = randomUUID()
const ownerB = randomUUID()
const siteA = randomUUID()
const siteB = randomUUID()
const pageAHome = randomUUID()
const pageAAbout = randomUUID()
const pageBHome = randomUUID()
const redirectBId = randomUUID()

let fixture: TestDb
let db: Db

async function signInAs(userId: string, tenantId: string, _role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER' = 'OWNER') {
  const local = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookieMock.mockImplementation((name: string) => (name === 'admin_session' ? { name, value: local.tokenHash } : undefined))
}

function signOut() {
  cookieMock.mockImplementation(() => undefined)
}

function jsonRequest(path: string, method: string, body?: unknown, originHeader: string | null = ORIGIN): Request {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (originHeader !== null) headers.origin = originHeader
  if (body !== undefined) headers['content-type'] = 'application/json'
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
}

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')

  const baseSettings = {
    schemaVersion: 1,
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    theme: { id: 'modern-light' },
    seo: {
      titleTemplate: { en: '{{pageTitle}} | Acme Lighting', 'zh-CN': '{{pageTitle}} | 艾克照明' },
      defaultDescription: { en: 'Industrial lighting manufacturer.', 'zh-CN': '工业照明制造商。' },
    },
  }

  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const [id, email, name] of [
      [ownerA, 'owner-a@example.test', 'Owner A'],
      [viewerA, 'viewer-a@example.test', 'Viewer A'],
      [ownerB, 'owner-b@example.test', 'Owner B'],
    ] as const) {
      await tx.query('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $3)', [id, email, name])
    }

    await tx.query(
      "INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1, $2, 'Acme A', '甲公司', 'US', 'lighting', '1.0', 'ACTIVE'), ($3, $4, 'Beta B', '乙公司', 'DE', 'lighting', '1.0', 'ACTIVE')",
      [tenantA, `acme-${tenantA.slice(0, 8)}`, tenantB, `beta-${tenantB.slice(0, 8)}`],
    )

    await tx.query(
      "INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($1, $3, 'VIEWER', 'ACTIVE'), ($4, $5, 'OWNER', 'ACTIVE')",
      [tenantA, ownerA, viewerA, tenantB, ownerB],
    )

    await tx.query(
      "INSERT INTO site(id, tenant_id, default_locale, locales, status, settings) VALUES ($1, $2, 'en', ARRAY['en', 'zh-CN'], 'DRAFT', $3::jsonb), ($4, $5, 'en', ARRAY['en', 'zh-CN'], 'DRAFT', $6::jsonb)",
      [siteA, tenantA, JSON.stringify(baseSettings), siteB, tenantB, JSON.stringify(baseSettings)],
    )

    const homeDocA = {
      schemaVersion: 1,
      locales: {
        en: {
          content: [{ type: 'Hero', props: { id: 'hero-1', heading: 'Welcome A' } }],
          root: { props: { title: 'Original Home A' } },
        },
        'zh-CN': {
          content: [{ type: 'Hero', props: { id: 'hero-1', heading: '欢迎 A' } }],
          root: { props: { title: '首页 A' } },
        },
      },
    }

    const aboutDocA = {
      schemaVersion: 1,
      locales: {
        en: {
          content: [],
          root: { props: { title: 'About A' } },
        },
      },
    }

    const homeDocB = {
      schemaVersion: 1,
      locales: {
        en: {
          content: [],
          root: { props: { title: 'Secret Tenant B Home' } },
        },
      },
    }

    await tx.query(
      "INSERT INTO page(id, tenant_id, site_id, route, page_type, status, draft_data, draft_version) VALUES ($1, $2, $3, '/', 'HOME', 'DRAFT', $4::jsonb, 0), ($5, $2, $3, '/about', 'ABOUT', 'DRAFT', $6::jsonb, 0), ($7, $8, $9, '/', 'HOME', 'DRAFT', $10::jsonb, 0)",
      [pageAHome, tenantA, siteA, JSON.stringify(homeDocA), pageAAbout, JSON.stringify(aboutDocA), pageBHome, tenantB, siteB, JSON.stringify(homeDocB)],
    )

    await tx.query(
      "INSERT INTO redirect(id, tenant_id, site_id, from_path, to_path, source, created_by) VALUES ($1, $2, $3, '/b-old', '/b-new', 'MANUAL', $4)",
      [redirectBId, tenantB, siteB, ownerB],
    )
  })
}, 120000)

afterAll(async () => {
  await fixture?.close()
})

beforeEach(() => {
  cookieMock.mockReset()
  getDbMock.mockReset().mockResolvedValue(db)
  signOut()
})

describe('ADM-SEO-META-REDIRECT-API', () => {
  it('1. 未登录访问全部 SEO / merchant / pages / sites 接口统一返回 401', async () => {
    const res1 = await getSeoMeta(jsonRequest('/api/seo/meta', 'GET', undefined, null))
    expect(res1.status).toBe(401)

    const res2 = await patchSeoMeta(jsonRequest('/api/seo/meta', 'PATCH', { pageId: pageAHome, locale: 'en', title: 'Hi' }))
    expect(res2.status).toBe(401)

    const res3 = await getSeoRedirects(jsonRequest('/api/seo/redirects', 'GET', undefined, null))
    expect(res3.status).toBe(401)

    const res4 = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/a', to: '/b' }))
    expect(res4.status).toBe(401)

    const res5 = await getMerchantPagesMetaInventory(jsonRequest('/api/merchant/pages/meta', 'GET', undefined, null))
    expect(res5.status).toBe(401)

    const res6 = await patchMerchantPageMeta(jsonRequest(`/api/merchant/pages/${pageAHome}/meta`, 'PATCH', { locale: 'en', title: 'Hi' }), {
      params: Promise.resolve({ pageId: pageAHome }),
    })
    expect(res6.status).toBe(401)

    const res7 = await patchMerchantSiteSeoSettings(
      jsonRequest(`/api/merchant/sites/${siteA}/settings/seo`, 'PATCH', { locale: 'en', titleTemplate: '{{pageTitle}} | X' }),
      {
        params: Promise.resolve({ siteId: siteA }),
      },
    )
    expect(res7.status).toBe(401)

    const res8 = await getMerchantSiteRedirects(jsonRequest(`/api/merchant/sites/${siteA}/redirects`, 'GET', undefined, null), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(res8.status).toBe(401)

    const res9 = await patchPageMeta(jsonRequest(`/api/pages/${pageAHome}/meta`, 'PATCH', { locale: 'en', title: 'Hi' }), {
      params: Promise.resolve({ pageId: pageAHome }),
    })
    expect(res9.status).toBe(401)

    const res10 = await getSiteRedirects(jsonRequest(`/api/sites/${siteA}/redirects`, 'GET', undefined, null), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(res10.status).toBe(401)

    const res11 = await patchSiteSeoSettings(jsonRequest(`/api/sites/${siteA}/settings/seo`, 'PATCH', { locale: 'en', titleTemplate: '{{pageTitle}} | X' }), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(res11.status).toBe(401)
  })

  it('2. 跨源 Origin 写请求返回 403，非法 UUID 返回 400', async () => {
    await signInAs(ownerA, tenantA, 'OWNER')

    const csrfRes = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/old', to: '/new' }, 'https://evil.example.test'))
    expect(csrfRes.status).toBe(403)

    const badUuidPage = await getMerchantPageMeta(jsonRequest('/api/merchant/pages/not-a-uuid/meta', 'GET', undefined, null), {
      params: Promise.resolve({ pageId: 'not-a-uuid' }),
    })
    expect(badUuidPage.status).toBe(400)

    const badUuidSite = await getMerchantSiteRedirects(jsonRequest('/api/merchant/sites/not-a-uuid/redirects', 'GET', undefined, null), {
      params: Promise.resolve({ siteId: 'not-a-uuid' }),
    })
    expect(badUuidSite.status).toBe(400)
  })

  it('3. 逐页 SEO meta 读写回显、递增 draft_version 且保留已有 Puck content', async () => {
    await signInAs(ownerA, tenantA, 'OWNER')

    const invRes = await getMerchantPagesMetaInventory(jsonRequest('/api/merchant/pages/meta', 'GET', undefined, null))
    expect(invRes.status).toBe(200)
    const inv = await invRes.json()
    expect(inv.site.siteId).toBe(siteA)
    expect(inv.pages.map((p: { pageId: string }) => p.pageId).sort()).toEqual([pageAAbout, pageAHome].sort())

    // Write via /api/merchant/pages/[pageId]/meta
    const patchRes = await patchMerchantPageMeta(
      jsonRequest(`/api/merchant/pages/${pageAHome}/meta`, 'PATCH', {
        locale: 'en',
        title: 'Industrial LED Lighting',
        description: 'CE/UL certified high-bay LED fixtures for warehouses.',
        canonicalPath: '/',
        robots: 'index, follow',
        noindex: false,
      }),
      { params: Promise.resolve({ pageId: pageAHome }) },
    )
    expect(patchRes.status).toBe(200)
    const patchBody = await patchRes.json()
    expect(patchBody.ok).toBe(true)
    expect(patchBody.draftVersion).toBe(1)
    expect(patchBody.meta.title).toBe('Industrial LED Lighting')
    expect(patchBody.meta.description).toBe('CE/UL certified high-bay LED fixtures for warehouses.')
    expect(patchBody.meta.canonicalPath).toBe('/')
    expect(patchBody.meta.robots).toBe('index, follow')
    expect(patchBody.meta.noindex).toBe(false)

    // Write zh-CN via /api/seo/meta
    const putRes = await putSeoMeta(
      jsonRequest('/api/seo/meta', 'PUT', {
        pageId: pageAHome,
        locale: 'zh-CN',
        title: '工业 LED 照明',
        description: '仓库专用高棚灯与工矿灯。',
        canonicalPath: '/zh-cn',
        noindex: true,
      }),
    )
    expect(putRes.status).toBe(200)
    const putBody = await putRes.json()
    expect(putBody.draftVersion).toBe(2)
    expect(putBody.meta.noindex).toBe(true)
    expect(putBody.meta.robots).toBe('noindex, follow')

    // Read back via /api/pages/[pageId]/meta
    const readRes = await getPageMeta(jsonRequest(`/api/pages/${pageAHome}/meta`, 'GET', undefined, null), {
      params: Promise.resolve({ pageId: pageAHome }),
    })
    expect(readRes.status).toBe(200)
    const readBody = await readRes.json()
    expect(readBody.draftVersion).toBe(2)
    expect(readBody.locales.en.title).toBe('Industrial LED Lighting')
    expect(readBody.locales.en.canonicalPath).toBe('/')
    expect(readBody.locales['zh-CN'].title).toBe('工业 LED 照明')
    expect(readBody.locales['zh-CN'].noindex).toBe(true)

    // Verify existing Puck content was NOT clobbered in PostgreSQL
    const dbCheck = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ draft_data: { locales: { en: { content: unknown[] } } }; draft_version: number }>(
        'SELECT draft_data, draft_version FROM page WHERE id = $1',
        [pageAHome],
      )
    })
    expect(dbCheck.rows[0]?.draft_version).toBe(2)
    expect(dbCheck.rows[0]?.draft_data.locales.en.content).toHaveLength(1)

    // Site SEO settings PATCH & GET
    const sitePatchRes = await patchMerchantSiteSeoSettings(
      jsonRequest(`/api/merchant/sites/${siteA}/settings/seo`, 'PATCH', {
        locale: 'en',
        titleTemplate: '{{pageTitle}} — Acme Global',
        defaultDescription: 'Updated default description.',
      }),
      { params: Promise.resolve({ siteId: siteA }) },
    )
    expect(sitePatchRes.status).toBe(200)
    const sitePatchBody = await sitePatchRes.json()
    expect(sitePatchBody.ok).toBe(true)
    expect(sitePatchBody.titleTemplate).toBe('{{pageTitle}} — Acme Global')

    const siteGetRes = await getSiteSeoSettings(jsonRequest(`/api/sites/${siteA}/settings/seo`, 'GET', undefined, null), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(siteGetRes.status).toBe(200)
    const siteGetBody = await siteGetRes.json()
    expect(siteGetBody.titleTemplates.en).toBe('{{pageTitle}} — Acme Global')
    expect(siteGetBody.defaultDescriptions.en).toBe('Updated default description.')

    // Also verify PUT /api/merchant/sites/[siteId]/settings/seo and GET /api/merchant/sites/[siteId]/settings/seo
    const sitePutRes = await putMerchantSiteSeoSettings(
      jsonRequest(`/api/merchant/sites/${siteA}/settings/seo`, 'PUT', {
        locale: 'zh-CN',
        titleTemplate: '%s - 艾克官方',
      }),
      { params: Promise.resolve({ siteId: siteA }) },
    )
    expect(sitePutRes.status).toBe(200)
    const mSiteGet = await getMerchantSiteSeoSettings(jsonRequest(`/api/merchant/sites/${siteA}/settings/seo`, 'GET', undefined, null), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect((await mSiteGet.json()).titleTemplates['zh-CN']).toBe('%s - 艾克官方')

    // Also verify PUT /api/merchant/pages/[pageId]/meta
    const putMetaRes = await putMerchantPageMeta(
      jsonRequest(`/api/merchant/pages/${pageAAbout}/meta`, 'PUT', {
        locale: 'en',
        title: 'About Acme',
        description: 'Our factory story.',
      }),
      { params: Promise.resolve({ pageId: pageAAbout }) },
    )
    expect(putMetaRes.status).toBe(200)
  })

  it('4. 301 重定向 CRUD（POST 创建 / GET 读取 / PUT 更新与批量替换 / DELETE 删除）', async () => {
    await signInAs(ownerA, tenantA, 'OWNER')

    // POST create via /api/seo/redirects
    const createRes = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/legacy-home/', to: '/' }))
    expect(createRes.status).toBe(201)
    const created = await createRes.json()
    expect(created.ok).toBe(true)
    expect(created.redirect.from).toBe('/legacy-home')
    expect(created.redirect.to).toBe('/')
    expect(created.redirect.statusCode).toBe(301)
    const createdId = created.redirect.id as string

    // POST create second rule via /api/merchant/sites/[siteId]/redirects
    const createRes2 = await postMerchantSiteRedirect(
      jsonRequest(`/api/merchant/sites/${siteA}/redirects`, 'POST', { fromPath: '/old-about', toPath: '/about' }),
      { params: Promise.resolve({ siteId: siteA }) },
    )
    expect(createRes2.status).toBe(201)

    // GET list via /api/sites/[siteId]/redirects
    const listRes = await getSiteRedirects(jsonRequest(`/api/sites/${siteA}/redirects`, 'GET', undefined, null), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(listRes.status).toBe(200)
    const listBody = await listRes.json()
    expect(listBody.rules).toHaveLength(2)

    // PUT update single via /api/seo/redirects
    const updRes = await putSeoRedirects(jsonRequest('/api/seo/redirects', 'PUT', { id: createdId, from: '/legacy-home', to: '/about' }))
    expect(updRes.status).toBe(200)
    expect((await updRes.json()).redirect.to).toBe('/about')

    // PUT batch replace via /api/merchant/sites/[siteId]/redirects
    const batchRes = await putMerchantSiteRedirects(
      jsonRequest(`/api/merchant/sites/${siteA}/redirects`, 'PUT', {
        rules: [
          { id: createdId, from: '/legacy-home', to: '/about', statusCode: 301 },
          { from: '/promo-2025', to: '/products', statusCode: 301 },
        ],
      }),
      { params: Promise.resolve({ siteId: siteA }) },
    )
    expect(batchRes.status).toBe(200)
    const batchBody = await batchRes.json()
    expect(batchBody.rules).toHaveLength(2)

    // DELETE single via /api/seo/redirects?id=...
    const delRes = await deleteSeoRedirect(jsonRequest(`/api/seo/redirects?id=${createdId}`, 'DELETE'))
    expect(delRes.status).toBe(200)
    expect((await delRes.json()).deletedId).toBe(createdId)

    // Verify only 1 rule remains
    const afterDel = await getSeoRedirects(jsonRequest('/api/seo/redirects', 'GET', undefined, null))
    const afterBody = await afterDel.json()
    expect(afterBody.rules).toHaveLength(1)
    expect(afterBody.rules[0].from).toBe('/promo-2025')
    const promoId = afterBody.rules[0].id as string

    // DELETE via /api/merchant/sites/[siteId]/redirects
    const delM = await deleteMerchantSiteRedirect(jsonRequest(`/api/merchant/sites/${siteA}/redirects?id=${promoId}`, 'DELETE'), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(delM.status).toBe(200)

    // POST & DELETE via /api/sites/[siteId]/redirects
    const c3 = await postSiteRedirect(jsonRequest(`/api/sites/${siteA}/redirects`, 'POST', { from: '/tmp-old', to: '/about' }), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(c3.status).toBe(201)
    const c3Id = (await c3.json()).redirect.id as string
    const d3 = await deleteSiteRedirect(jsonRequest(`/api/sites/${siteA}/redirects?id=${c3Id}`, 'DELETE'), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(d3.status).toBe(200)

    // PUT replace via /api/sites/[siteId]/redirects (clean out)
    const rClean = await putSiteRedirects(jsonRequest(`/api/sites/${siteA}/redirects`, 'PUT', { rules: [] }), {
      params: Promise.resolve({ siteId: siteA }),
    })
    expect(rClean.status).toBe(200)
    expect((await rClean.json()).rules).toHaveLength(0)
  })

  it('5. 校验拒收 400：自循环、多跳成环、开放重定向、非法路径、重复来源、非法 SEO meta', async () => {
    await signInAs(ownerA, tenantA, 'OWNER')

    // Self-loop redirect
    const selfRes = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/loop', to: '/loop' }))
    expect(selfRes.status).toBe(400)

    // Self-loop after normalization (/loop/ -> /loop)
    const selfNormRes = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/loop/', to: '/loop' }))
    expect(selfNormRes.status).toBe(400)

    // Open redirects & illegal protocols
    for (const badTo of [
      '//evil.example/phish',
      'https://evil.example/phish',
      'http://evil.example',
      '/\\evil.example',
      'javascript:alert(1)',
      'data:text/html,hi',
    ]) {
      const res = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/safe-src', to: badTo }))
      expect(res.status).toBe(400)
    }

    // Invalid source paths
    for (const badFrom of ['no-leading-slash', '/a/../b', '/bad space', '//double', 'https://other.com/x']) {
      const res = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: badFrom, to: '/about' }))
      expect(res.status).toBe(400)
    }

    // Multi-hop cycle in batch PUT (/a -> /b -> /a)
    const cycleRes = await putMerchantSiteRedirects(
      jsonRequest(`/api/merchant/sites/${siteA}/redirects`, 'PUT', {
        rules: [
          { from: '/a', to: '/b', statusCode: 301 },
          { from: '/b', to: '/a', statusCode: 301 },
        ],
      }),
      { params: Promise.resolve({ siteId: siteA }) },
    )
    expect(cycleRes.status).toBe(400)

    // Duplicate source in batch PUT
    const dupRes = await putMerchantSiteRedirects(
      jsonRequest(`/api/merchant/sites/${siteA}/redirects`, 'PUT', {
        rules: [
          { from: '/dup', to: '/about', statusCode: 301 },
          { from: '/dup/', to: '/', statusCode: 301 },
        ],
      }),
      { params: Promise.resolve({ siteId: siteA }) },
    )
    expect(dupRes.status).toBe(400)

    // Cycle against existing rule on POST
    const step1 = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/c1', to: '/c2' }))
    expect(step1.status).toBe(201)
    const step2 = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/c2', to: '/c1' }))
    expect(step2.status).toBe(400)

    // Clean up c1
    await putSeoRedirects(jsonRequest('/api/seo/redirects', 'PUT', { rules: [] }))

    // Invalid SEO meta: title > 60 chars, description > 160 chars, open redirect canonical, missing placeholder
    const longTitle = await patchMerchantPageMeta(
      jsonRequest(`/api/merchant/pages/${pageAHome}/meta`, 'PATCH', { locale: 'en', title: 'A'.repeat(61), description: 'ok' }),
      { params: Promise.resolve({ pageId: pageAHome }) },
    )
    expect(longTitle.status).toBe(400)

    const longDesc = await patchMerchantPageMeta(
      jsonRequest(`/api/merchant/pages/${pageAHome}/meta`, 'PATCH', { locale: 'en', title: 'Valid', description: 'D'.repeat(161) }),
      { params: Promise.resolve({ pageId: pageAHome }) },
    )
    expect(longDesc.status).toBe(400)

    const badCanonical = await patchMerchantPageMeta(
      jsonRequest(`/api/merchant/pages/${pageAHome}/meta`, 'PATCH', { locale: 'en', title: 'Valid', description: 'ok', canonicalPath: '//evil.com' }),
      { params: Promise.resolve({ pageId: pageAHome }) },
    )
    expect(badCanonical.status).toBe(400)

    const badTemplate = await patchSiteSeoSettings(
      jsonRequest(`/api/sites/${siteA}/settings/seo`, 'PATCH', { locale: 'en', titleTemplate: 'Static Title Without Placeholder' }),
      { params: Promise.resolve({ siteId: siteA }) },
    )
    expect(badTemplate.status).toBe(400)

    const emptyTitle = await patchPageMeta(jsonRequest(`/api/pages/${pageAHome}/meta`, 'PATCH', { locale: 'en', title: '   ', description: 'ok' }), {
      params: Promise.resolve({ pageId: pageAHome }),
    })
    expect(emptyTitle.status).toBe(400)
  })

  it('6. 租户隔离：跨租户 pageId / siteId / redirectId 返回 404 且列表不泄漏', async () => {
    await signInAs(ownerA, tenantA, 'OWNER')

    // Tenant A cannot read Tenant B's page meta
    const crossReadPage = await getMerchantPageMeta(jsonRequest(`/api/merchant/pages/${pageBHome}/meta`, 'GET', undefined, null), {
      params: Promise.resolve({ pageId: pageBHome }),
    })
    expect(crossReadPage.status).toBe(404)

    // Tenant A cannot write Tenant B's page meta
    const crossWritePage = await patchMerchantPageMeta(jsonRequest(`/api/merchant/pages/${pageBHome}/meta`, 'PATCH', { locale: 'en', title: 'Hacked' }), {
      params: Promise.resolve({ pageId: pageBHome }),
    })
    expect(crossWritePage.status).toBe(404)

    // Tenant A cannot access Tenant B's site redirects
    const crossSiteRdr = await getMerchantSiteRedirects(jsonRequest(`/api/merchant/sites/${siteB}/redirects`, 'GET', undefined, null), {
      params: Promise.resolve({ siteId: siteB }),
    })
    expect(crossSiteRdr.status).toBe(404)

    // Tenant A cannot delete Tenant B's redirect
    const crossDelRdr = await deleteSeoRedirect(jsonRequest(`/api/seo/redirects?id=${redirectBId}`, 'DELETE'))
    expect(crossDelRdr.status).toBe(404)

    // Tenant A cannot patch Tenant B's site SEO settings
    const crossSiteSeo = await patchMerchantSiteSeoSettings(
      jsonRequest(`/api/merchant/sites/${siteB}/settings/seo`, 'PATCH', { locale: 'en', titleTemplate: '{{pageTitle}} | Evil' }),
      { params: Promise.resolve({ siteId: siteB }) },
    )
    expect(crossSiteSeo.status).toBe(404)

    // Tenant A's redirect list does not contain /b-old
    const listA = await getSeoRedirects(jsonRequest('/api/seo/redirects', 'GET', undefined, null))
    expect(listA.status).toBe(200)
    const bodyA = await listA.json()
    expect(bodyA.rules.some((r: { from: string }) => r.from === '/b-old')).toBe(false)

    // Tenant A's page inventory does not contain Tenant B's page
    const invA = await getMerchantPagesMetaInventory(jsonRequest('/api/merchant/pages/meta', 'GET', undefined, null))
    const invABody = await invA.json()
    expect(invABody.pages.some((p: { pageId: string }) => p.pageId === pageBHome)).toBe(false)
  })

  it('7. 权限隔离：VIEWER 只读成员可读取但写操作返回 403', async () => {
    await signInAs(viewerA, tenantA, 'VIEWER')

    const readOk = await getMerchantPagesMetaInventory(jsonRequest('/api/merchant/pages/meta', 'GET', undefined, null))
    expect(readOk.status).toBe(200)

    const readRdrOk = await getSeoRedirects(jsonRequest('/api/seo/redirects', 'GET', undefined, null))
    expect(readRdrOk.status).toBe(200)

    const writePageDenied = await patchMerchantPageMeta(jsonRequest(`/api/merchant/pages/${pageAHome}/meta`, 'PATCH', { locale: 'en', title: 'Viewer Edit' }), {
      params: Promise.resolve({ pageId: pageAHome }),
    })
    expect(writePageDenied.status).toBe(403)

    const writeRdrDenied = await postSeoRedirect(jsonRequest('/api/seo/redirects', 'POST', { from: '/viewer-try', to: '/about' }))
    expect(writeRdrDenied.status).toBe(403)

    const writeSiteDenied = await patchSiteSeoSettings(
      jsonRequest(`/api/sites/${siteA}/settings/seo`, 'PATCH', { locale: 'en', titleTemplate: '{{pageTitle}} | Viewer' }),
      { params: Promise.resolve({ siteId: siteA }) },
    )
    expect(writeSiteDenied.status).toBe(403)
  })
})
