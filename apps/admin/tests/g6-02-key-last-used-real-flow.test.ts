// G6-02 (V4.4: read-only API, keys issued per tenant): the merchant follows a key on the page they manage it from.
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
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children: unknown }) => createElement('div', null, children as never),
}))

import { GET as getOpenApi } from '@/app/api/open/v1/[resource]/route'
import { POST as postGrowth } from '@/app/api/r3r4/growth/route'
import DataApiPage from '@/app/settings/data-api/page'

const ORIGIN = 'http://admin.test'
type Actor = { tenantId: string; userId: string }
let tdb: TestDb
let ownerA: Actor
let ownerB: Actor

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}

async function owner(slug: string): Promise<Actor> {
  const tenantId = String(
    (
      await sql(
        "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$1,$1,'SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
        [slug],
      )
    )[0]?.id,
  )
  const userId = String((await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`${slug}@example.test`]))[0]?.id)
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [tenantId, userId])
  return { tenantId, userId }
}

/** Submits the page's own form the way a browser does and reads the key off the page that comes back. */
async function issueKey(actor: Actor, label: string): Promise<string> {
  mocks.session.mockResolvedValue(actor)
  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'create_api_key', keyLabel: label, scopes: 'products:read', returnTo: '/settings/data-api' })) form.set(k, v)
  const res = await postGrowth(
    new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { accept: 'text/html,*/*;q=0.8', origin: ORIGIN }, body: form }),
  )
  expect(res.status).toBe(201)
  const key = /tp_live_[0-9a-f]{36}/.exec(await res.text())?.[0]
  if (!key) throw new Error('the issued key was not shown to the merchant')
  return key
}

const read = (key: string) =>
  getOpenApi(new Request(`${ORIGIN}/api/open/v1/products`, { headers: { 'X-API-Key': key } }), { params: Promise.resolve({ resource: 'products' }) })

async function pageHtml(actor: Actor): Promise<string> {
  mocks.session.mockResolvedValue(actor)
  return renderToStaticMarkup(await DataApiPage())
}

/** Visible text of one key's row in the list. */
async function keyRow(actor: Actor, label: string): Promise<string> {
  const row = [...(await pageHtml(actor)).matchAll(/<li\b[\s\S]*?<\/li>/g)].map((m) => m[0].replace(/<[^>]+>/g, ' ')).find((t) => t.includes(label))
  if (!row) throw new Error(`no row for key ${label}`)
  return row
}

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  ownerA = await owner('g6-keys-a')
  ownerB = await owner('g6-keys-b')
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

it('the key list says when each key was last used, says so when it never was, and only in the owning workspace', async () => {
  const used = await issueKey(ownerA, 'ERP sync')
  await issueKey(ownerA, 'Spare key')
  await issueKey(ownerB, 'Other workspace key')
  expect((await read(used)).status).toBe(200)

  // The successful read is what stamps the key; the untouched keys stay unstamped.
  const stamped = await sql('SELECT key_label FROM tenant_open_api_key WHERE last_used_at IS NOT NULL')
  expect(stamped.map((r) => r.key_label)).toEqual(['ERP sync'])
  // A fixed noon-UTC moment makes the date shown checkable in any display time zone near UTC.
  await sql("UPDATE tenant_open_api_key SET last_used_at = '2026-03-14T12:00:00Z' WHERE key_label = 'ERP sync'")

  mocks.locale = 'en'
  const usedRow = await keyRow(ownerA, 'ERP sync')
  expect(usedRow).toMatch(/last used/i)
  expect(usedRow).toMatch(/2026-03-14|(Mar\w* 14|14 Mar\w*),? 2026|0?3\/14\/(20)?26|14\/0?3\/2026/)
  const spareRow = await keyRow(ownerA, 'Spare key')
  expect(spareRow).toMatch(/never used|not used yet/i)
  expect(spareRow).not.toContain('2026')
  const other = await pageHtml(ownerB)
  expect(other).toContain('Other workspace key')
  expect(other).not.toContain('ERP sync')
  expect(other).not.toContain('2026-03-14')

  mocks.locale = 'zh-CN'
  expect(await keyRow(ownerA, 'ERP sync')).toMatch(/(最近|上次|最后)使用/)
  expect(await keyRow(ownerA, 'Spare key')).toMatch(/从未使用|尚未使用|未使用过/)
}, 60_000)

it('every active key stays in the list, however many newer keys there are', async () => {
  const owner = ownerB
  const before = await sql("SELECT key_label FROM tenant_open_api_key WHERE key_label = 'Other workspace key'")
  expect(before).toHaveLength(1)
  for (let i = 0; i < 21; i++) await issueKey(owner, `Newer key ${i}`)
  mocks.locale = 'en'
  expect(await keyRow(owner, 'Other workspace key')).toMatch(/revoke/i)
}, 60_000)
