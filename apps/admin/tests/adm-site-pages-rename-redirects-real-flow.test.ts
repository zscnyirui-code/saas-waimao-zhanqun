// C3-10 page management, "改路由（自动加 301）": a page that takes an address again must be reachable there, so no 301 may lead away from it.
// Real migrations, the real rename/create actions, the real release assembly.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import type { ReactNode } from 'react'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' }, locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => mocks.session, requireSession: async () => mocks.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { createPageAction, renamePageRouteAction } from '@/app/editor/lifecycle-actions'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { createHomeDraft } from '@/server/pages'

const page = (title: string): PageData => ({
  root: { props: { title } },
  content: [
    {
      type: 'InquiryForm',
      props: { id: 'form-1', _v: 1, title, intro: '', submitLabel: 'Send', consentText: 'I agree', successMessage: 'Thanks', extraFields: [] },
    },
  ],
})

interface Shop {
  tenantId: string
  ownerId: string
  viewerId: string
  siteId: string
  homeId: string
}

describe('site pages: move', () => {
  let tdb: TestDb
  let shop: Shop
  let n = 0

  const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, [...params])).rows
    })
  const signIn = (s: Shop, userId = s.ownerId) => {
    mocks.session = { tenantId: s.tenantId, userId }
  }

  async function openShop(locales = ['en', 'zh-CN']): Promise<Shop> {
    const slug = `pages-${++n}`
    const [tenantId, ownerId, viewerId, siteId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
    await sql(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, $2, $2, 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, slug],
    )
    for (const [id, role] of [
      [ownerId, 'OWNER'],
      [viewerId, 'VIEWER'],
    ] as const) {
      await sql('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${role.toLowerCase()}@${slug}.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, id, role])
    }
    await sql("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', $3::text[])", [siteId, tenantId, locales])
    const { pageId } = await createHomeDraft(await mocks.getDb(), { tenantId, userId: ownerId }, siteId, 'en', page('Home'))
    return { tenantId, ownerId, viewerId, siteId, homeId: pageId }
  }

  async function addPage(route: string): Promise<string> {
    const res = await createPageAction({ route, pageType: 'CUSTOM', locale: 'en', title: `Page ${route}` })
    if (!res.ok) throw new Error(res.message)
    return res.pageId
  }
  async function move(pageId: string, newRoute: string) {
    const version = (await sql<{ draft_version: number }>('SELECT draft_version FROM page WHERE id = $1', [pageId]))[0]?.draft_version
    return renamePageRouteAction(pageId, newRoute, version, 'en')
  }
  /** The 301 table that the next release hands to the buyer site. */
  async function releaseRedirects(s: Shop): Promise<Readonly<Record<string, string>>> {
    const assembled = await assembleMerchantSiteSpecFromDb({
      db: await mocks.getDb(),
      session: { tenantId: s.tenantId, userId: s.ownerId },
      siteId: s.siteId,
      activeLocale: 'en',
      activeHomePage: page('Home'),
    })
    return assembled.redirectMap ?? {}
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://unused.invalid/test')
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })
  beforeEach(async () => {
    mocks.locale = 'en'
    shop = await openShop()
    signIn(shop)
  })

  it('a page moved away and back is not redirected away from its own address', async () => {
    const id = await addPage('/guide')
    expect(await move(id, '/handbook')).toMatchObject({ ok: true, route: '/handbook' })
    expect((await releaseRedirects(shop))['/zh-CN/guide']).toBe('/zh-CN/handbook')

    expect(await move(id, '/guide')).toMatchObject({ ok: true, route: '/guide' })
    const map = await releaseRedirects(shop)
    expect(map['/zh-CN/handbook']).toBe('/zh-CN/guide')
    expect(map).not.toHaveProperty(['/zh-CN/guide'])
  })

  it('a different page that takes a former address, by rename or by creation, is not redirected away', async () => {
    const first = await addPage('/guide')
    const second = await addPage('/notes')
    await move(first, '/handbook')
    expect(await move(second, '/guide')).toMatchObject({ ok: true })
    expect(await releaseRedirects(shop)).not.toHaveProperty(['/zh-CN/guide'])

    await addPage('/notes')
    const map = await releaseRedirects(shop)
    expect(map).not.toHaveProperty(['/zh-CN/notes'])
  })

  it('a refused rename and a rename in another workspace leave the existing 301s alone', async () => {
    const id = await addPage('/guide')
    await move(id, '/handbook')
    const before = await releaseRedirects(shop)
    expect(before['/zh-CN/guide']).toBe('/zh-CN/handbook')

    signIn(shop, shop.viewerId)
    expect(await move(id, '/guide')).toMatchObject({ ok: false })
    expect(await releaseRedirects(shop)).toEqual(before)

    const foreign = await openShop()
    signIn(foreign)
    const foreignId = await addPage('/guide')
    await move(foreignId, '/handbook')
    await move(foreignId, '/guide')
    expect(await releaseRedirects(shop)).toEqual(before)
  })
})
