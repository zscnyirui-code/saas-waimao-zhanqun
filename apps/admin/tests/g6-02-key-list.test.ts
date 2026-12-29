// G6-02: the key list on /settings/data-api says when each key was last used and never drops an active key.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn(), locale: 'en' as 'en' | 'zh-CN' }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => createElement('div', null, children as never) }))

import { GET as getOpenApi } from '@/app/api/open/v1/[resource]/route'
import { GET as getReceipt, POST as postGrowth } from '@/app/api/r3r4/growth/route'
import DataApiPage from '@/app/settings/data-api/page'

const ORIGIN = 'http://admin.test'
type Member = { tenantId: string; userId: string }
let tdb: TestDb
let n = 0

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}
async function member(tenantId: string, role: string): Promise<Member> {
  const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`k${++n}@example.test`])
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,$3,'ACTIVE')", [tenantId, u?.id, role])
  return { tenantId, userId: String(u?.id) }
}
async function owner(): Promise<Member> {
  const [t] = await sql(
    "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$1,$1,'SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
    [`g6-list-${++n}`],
  )
  return member(String(t?.id), 'OWNER')
}

/** Today's issue flow: the post redirects, and the receipt address shows the key once. */
async function issueKey(who: Member, label: string): Promise<string> {
  mocks.session.mockResolvedValue(who)
  const form = new FormData()
  for (const [k, v] of Object.entries({
    action: 'create_api_key',
    keyLabel: label,
    scopes: 'products:read',
    returnTo: '/settings/data-api',
    formToken: `form-token-${String(++n).padStart(10, '0')}`,
  }))
    form.set(k, v)
  const res = await postGrowth(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { accept: 'text/html', origin: ORIGIN }, body: form }))
  expect(res.status).toBe(303)
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
  const html = await (await getReceipt(new Request(`${ORIGIN}/api/r3r4/growth?receipt=api_key`, { headers: { cookie } }))).text()
  const key = /tp_live_[0-9a-f]{36}/.exec(html)?.[0]
  if (!key) throw new Error('the issued key was not shown')
  return key
}
async function page(who: Member) {
  mocks.session.mockResolvedValue(who)
  return renderToStaticMarkup(await DataApiPage()).replace(/<!-- -->/g, '')
}
const row = async (who: Member, label: string) =>
  [...(await page(who)).matchAll(/<li\b[\s\S]*?<\/li>/g)].map((m) => m[0].replace(/<[^>]+>/g, ' ')).find((t) => t.includes(label)) ?? ''

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

it('says when a key was last used, in both languages, only to its own owners, without the secret', async () => {
  const a = await owner()
  const b = await owner()
  const viewer = await member(a.tenantId, 'VIEWER')
  const used = await issueKey(a, 'ERP sync')
  await issueKey(a, 'Spare key')
  await issueKey(b, 'Other key')
  const read = await getOpenApi(new Request(`${ORIGIN}/api/open/v1/products`, { headers: { 'X-API-Key': used } }), {
    params: Promise.resolve({ resource: 'products' }),
  })
  expect(read.status).toBe(200)
  await sql("UPDATE tenant_open_api_key SET last_used_at = '2026-03-14T12:00:00Z' WHERE key_label = 'ERP sync'")

  mocks.locale = 'en'
  expect(await row(a, 'ERP sync')).toContain('Last used 2026-03-14 12:00 UTC')
  expect(await row(a, 'Spare key')).toContain('Never used')
  expect(await page(a)).not.toContain(used)
  expect(await page(b)).not.toMatch(/ERP sync|2026-03-14/)
  expect(await page(viewer)).not.toMatch(/ERP sync|2026-03-14|tp_live_[0-9a-f]{36}/)
  mocks.locale = 'zh-CN'
  expect(await row(a, 'ERP sync')).toContain('最近使用：2026-03-14 12:00 UTC')
  expect(await row(a, 'Spare key')).toContain('从未使用')
}, 60_000)

it('keeps every active key in the list, however many newer keys there are', async () => {
  const a = await owner()
  await issueKey(a, 'Oldest key')
  for (let i = 0; i < 21; i++) await issueKey(a, `Newer ${i}`)
  mocks.locale = 'en'
  expect(await row(a, 'Oldest key')).toContain('Revoke')
}, 90_000)
