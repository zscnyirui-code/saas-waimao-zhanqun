// @vitest-environment happy-dom
// The sample product on the home page is an LED downlight with a lighting inquiry. It is offered to lighting shops only,
// and the route behind the button puts it into no other shop. The real page and the real route on migrated PGlite.
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { onPlatform, type Shop, TEN } from './w2-industry-kit'

const ctx = vi.hoisted(() => ({ session: null as null | { tenantId: string; userId: string }, locale: 'en' as 'en' | 'zh-CN', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale, getTranslations: async () => (key: string) => key }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => h('div', null, children) }))
vi.mock('@/components/mobile/mobile-home-worklist', () => ({ MobileHomeWorklist: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

import { POST as seedStarter } from '@/app/api/home/seed-starter/route'
import HomePage from '@/app/page'

const OTHERS = TEN.filter((code) => code !== 'lighting')
const ORIGIN = 'https://admin.neutral-host.test'

describe('the lighting sample on the home page', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root
  const shops = new Map<string, Shop>()
  const { sql, openShop, ensurePacks } = onPlatform(() => tdb)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await ensurePacks()
    for (const code of TEN) shops.set(code, await openShop(`starter-${code.replaceAll('_', '-')}`, code))
    shops.set('none', await openShop('starter-none', null))
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })
  beforeEach(() => {
    ctx.locale = 'en'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ code: 'forbidden' }, { status: 403 })),
    )
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const as = (name: string): Shop => {
    const shop = shops.get(name)
    if (!shop) throw new Error(`no shop ${name}`)
    ctx.session = { tenantId: shop.tenantId, userId: shop.userId }
    return shop
  }
  const home = async () => {
    const page = await HomePage()
    await act(async () => root.render(page))
    // the page did read this shop: its figures are there
    expect(host.querySelector('ul[aria-label="nav.analytics"]')).not.toBeNull()
    return host.textContent ?? ''
  }
  const button = () => host.querySelector('form[action="/api/home/seed-starter"]')
  const press = () => {
    const request = new Request(`${ORIGIN}/api/home/seed-starter`, { method: 'POST' })
    request.headers.set('origin', ORIGIN)
    return seedStarter(request)
  }
  const stock = async (tenantId: string) =>
    (
      await sql<Record<string, number>>(
        `SELECT (SELECT count(*)::int FROM product WHERE tenant_id = $1) AS products,
                (SELECT count(*)::int FROM product_category WHERE tenant_id = $1) AS categories,
                (SELECT count(*)::int FROM fact WHERE tenant_id = $1) AS facts,
                (SELECT count(*)::int FROM inquiry WHERE tenant_id = $1) AS inquiries`,
        [tenantId],
      )
    )[0]
  const EMPTY = { products: 0, categories: 0, facts: 0, inquiries: 0 }

  it.each([...OTHERS, 'none'].flatMap((name) => (['en', 'zh-CN'] as const).map((locale) => [name, locale] as const)))(
    'is not offered to an empty shop of the trade %s, nor spoken of (%s)',
    async (name, locale) => {
      as(name)
      ctx.locale = locale
      const text = await home()
      expect(button()).toBeNull()
      expect(text).not.toMatch(/downlight|sample (SKU|data)|筒灯|光效|示例产品|样板数据/i)
    },
  )

  it.each([...OTHERS, 'none'])('is refused by the route for the trade %s, with a reason a program can read, and nothing is created', async (name) => {
    const shop = as(name)
    const res = await press()
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(res.status).toBeLessThan(500)
    expect(await res.json()).toMatchObject({ code: expect.stringMatching(/^[a-z_]+$/) })
    expect(await stock(shop.tenantId)).toEqual(EMPTY)
  })

  it('is offered to an empty lighting shop in both languages, and pressing twice creates it once, there only (guard)', async () => {
    const shop = as('lighting')
    for (const [locale, words] of [
      ['en', /downlight/i],
      ['zh-CN', /筒灯/],
    ] as const) {
      ctx.locale = locale
      expect(await home()).toMatch(words)
      expect(button()).not.toBeNull()
    }
    const others = () => Promise.all([...shops].filter(([name]) => name !== 'lighting').map(([, other]) => stock(other.tenantId)))
    const before = await others()
    for (let n = 0; n < 2; n++) {
      const res = await press()
      expect(res.status).toBe(303)
      expect(new URL(res.headers.get('location') ?? '', ORIGIN).pathname).toBe('/')
    }
    expect(await stock(shop.tenantId)).toEqual({ products: 1, categories: 1, facts: 1, inquiries: 1 })
    expect(await others()).toEqual(before)
  })
})
