import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { GET, POST } from '@/app/api/r3r4/growth/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session }))

const ORIGIN = 'http://admin.test'
let tdb: TestDb
type Member = { tenantId: string; userId: string }
let a: Member
let b: Member

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}

async function owner(slug: string): Promise<Member> {
  const [t] = await sql(
    "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$1,$1,'SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
    [slug],
  )
  const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`${slug}@example.test`])
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [t?.id, u?.id])
  return { tenantId: String(t?.id), userId: String(u?.id) }
}

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  a = await owner('g6-once-a')
  b = await owner('g6-once-b')
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

function submit(who: Member, formToken: string) {
  mocks.session.mockResolvedValue(who)
  const form = new FormData()
  for (const [k, v] of Object.entries({ action: 'create_api_key', keyLabel: 'ERP', returnTo: '/settings/data-api', scopes: 'products:read', formToken }))
    form.set(k, v)
  return POST(new Request(`${ORIGIN}/api/r3r4/growth`, { method: 'POST', headers: { accept: 'text/html', origin: ORIGIN }, body: form }))
}
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0] ?? ''
async function receipt(who: Member, cookie: string) {
  mocks.session.mockResolvedValue(who)
  const res = await GET(new Request(`${ORIGIN}/api/r3r4/growth?receipt=api_key`, { headers: { cookie } }))
  const html = await res.text()
  return { res, html, key: /tp_live_[0-9a-f]{36}/.exec(html)?.[0] }
}
const keys = async (who: Member) => Number((await sql('SELECT count(*)::int AS n FROM tenant_open_api_key WHERE tenant_id = $1::uuid', [who.tenantId]))[0]?.n)

it('answers the post with a redirect and shows the key once, never in a URL or a readable cookie', async () => {
  const res = await submit(a, 'form-token-0000000001')
  expect(res.status).toBe(303)
  expect(res.headers.get('location')).toBe(`${ORIGIN}/api/r3r4/growth?receipt=api_key`)
  expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/i)
  expect(await res.text()).not.toContain('tp_live_')
  const first = await receipt(a, cookieOf(res))
  expect(first.key).toBeTruthy()
  expect(first.res.headers.get('cache-control')).toContain('no-store')
  expect(first.res.headers.get('set-cookie')).toMatch(/Max-Age=0/i)
  expect(decodeURIComponent(cookieOf(res))).not.toContain(first.key as string)
  expect(Buffer.from(cookieOf(res).split('=')[1] ?? '', 'base64url').toString('utf8')).not.toContain('tp_live_')
  // The reload: the browser dropped the cookie.
  const reload = await receipt(a, '')
  expect(reload.key).toBeUndefined()
  expect(reload.html).toContain('cannot be shown again')
  expect(await keys(a)).toBe(1)
})

it('a double click makes one key; the same form later makes none and shows nothing', async () => {
  const before = await keys(a)
  const [one, two] = await Promise.all([submit(a, 'form-token-0000000002'), submit(a, 'form-token-0000000002')])
  expect([one.status, two.status]).toEqual([303, 303])
  expect((await receipt(a, cookieOf(two))).key).toBe((await receipt(a, cookieOf(one))).key)
  expect(await keys(a)).toBe(before + 1)

  await sql("UPDATE tenant_open_api_key SET created_at = now() - interval '1 minute' WHERE tenant_id = $1::uuid", [a.tenantId])
  const late = await submit(a, 'form-token-0000000002')
  expect(late.headers.get('location')).toBe(`${ORIGIN}/settings/data-api?error=api_key_form_already_used`)
  expect(late.headers.get('set-cookie')).toBeNull()
  expect(await keys(a)).toBe(before + 1)
})

it('keeps another workspace out: the same form token gives a different key and a receipt cookie opens only for its owner', async () => {
  const mine = await submit(a, 'form-token-0000000003')
  expect((await receipt(b, cookieOf(mine))).key).toBeUndefined()
  const theirs = await submit(b, 'form-token-0000000003')
  expect((await receipt(b, cookieOf(theirs))).key).not.toBe((await receipt(a, cookieOf(mine))).key)
  expect(await keys(b)).toBe(1)
})
