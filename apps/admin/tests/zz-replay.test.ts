import { createTestDb, type TestDb } from '@platform/db/testing'
import { createElement, Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'

const ctx = vi.hoisted(() => ({ session: null as any, locale: 'en', getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: any) => createElement(Fragment, null, children) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale, getTranslations: async () => (k: string) => k }))
vi.mock('next-intl', () => ({ useTranslations: () => (k: string) => k, useLocale: () => ctx.locale }))

const id = (kind: number, n: number) => `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B] = [id(1, 1), id(1, 2)]
const [OWNER_A, OWNER_B, EDITOR_A, SALES_A] = [id(2, 1), id(2, 2), id(2, 3), id(2, 4)]
let tdb: TestDb
beforeAll(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://test')
  tdb = await createTestDb()
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
      VALUES ('${A}','rp-a','Alpha','Alpha','VN','lighting','1.0','ACTIVE'), ('${B}','rp-b','Bravo','Bravo','VN','lighting','1.0','ACTIVE');
    INSERT INTO user_account (id, email, display_name) VALUES ('${OWNER_A}','a@rp.test','A'), ('${OWNER_B}','b@rp.test','B'), ('${EDITOR_A}','e@rp.test','E'), ('${SALES_A}','s@rp.test','S');
    INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A}','${OWNER_A}','OWNER','ACTIVE'), ('${B}','${OWNER_B}','OWNER','ACTIVE'), ('${A}','${EDITOR_A}','EDITOR','ACTIVE'), ('${A}','${SALES_A}','SALES','ACTIVE');
    INSERT INTO inquiry(tenant_id,channel,status,message,received_at) SELECT '${A}','WEB_FORM','NEW','recent', now() - interval '1 hour' FROM generate_series(1,103);
    INSERT INTO inquiry(tenant_id,channel,status,message,received_at) VALUES ('${A}','WEB_FORM','SPAM','spam', now()), ('${A}','WEB_FORM','NEW','old', now() - interval '40 days');
    INSERT INTO inquiry(tenant_id,channel,status,is_test,message) VALUES ('${A}','WEB_FORM','NEW',true,'test');
    INSERT INTO analytics_event(tenant_id,event_type,visitor_hash,channel,page_path,occurred_at) VALUES ('${A}','PAGE_VIEW',repeat('a',64),'DIRECT','/',now()), ('${A}','PAGE_VIEW',repeat('b',64),'SOCIAL','/',now());
    INSERT INTO analytics_daily(tenant_id,day,metric,dimension,dimension_value,value) VALUES ('${A}',(now() at time zone 'utc')::date - 1,'PAGEVIEWS','TOTAL','',7);
    RESET ROLE;
  `)
}, 120_000)
afterAll(async () => { await tdb?.close() })

const as = (t: string, u: string) => { ctx.session = { tenantId: t, userId: u, user: { id: u } } }
const get = async (path: string, mod: string) => {
  const route = await import(mod)
  const res = await route.GET(new Request('https://admin.example.test' + path))
  return `${res.status} ${JSON.stringify(await res.json()).slice(0, 400)}`
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

it('replay', async () => {
  for (const [name, t, u] of [['ownerA', A, OWNER_A], ['salesA', A, SALES_A], ['editorA', A, EDITOR_A], ['ownerB', B, OWNER_B], ['ownerB->A', A, OWNER_B]] as const) {
    as(t, u)
    console.log(name, 'SUMMARY', await get('/api/merchant/home/summary', '@/app/api/merchant/home/summary/route'))
    console.log(name, 'traffic', await get('/api/analytics/traffic-sources', '@/app/api/analytics/traffic-sources/route'))
    console.log(name, 'pageviews', await get('/api/analytics/pageviews', '@/app/api/analytics/pageviews/route'))
    console.log(name, 'top', await get('/api/analytics/top-products', '@/app/api/analytics/top-products/route'))
    if (name === 'ownerB->A') continue
    for (const [p, mod] of [['/analytics', '@/app/analytics/page'], ['/performance', '@/app/analytics/performance/page'], ['/weekly', '@/app/analytics/weekly/page'], ['/summary', '@/app/dashboard-summary/page']]) {
      for (ctx.locale of name === 'ownerA' ? ['en', 'zh-CN'] : ['en']) {
        try {
          const page = (await import(mod as string)).default
          console.log(name, p, ctx.locale, text(renderToStaticMarkup(await page({}))).slice(0, 900))
        } catch (e) { console.log(name, p, 'ERR', String(e).slice(0, 200)) }
      }
    }
  }
  expect(1).toBe(1)
}, 120_000)
