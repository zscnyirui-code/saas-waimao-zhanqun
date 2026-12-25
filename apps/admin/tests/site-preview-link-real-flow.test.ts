import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { DELETE as revoke } from '@/app/api/merchant/sites/[siteId]/preview-links/[linkId]/route'
import { POST as create, GET as list } from '@/app/api/merchant/sites/[siteId]/preview-links/route'
import { GET as view } from '@/app/api/preview/[token]/[[...path]]/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session }))

const ORIGIN = 'http://admin.test'
type Session = { tenantId: string; userId: string }
let tdb: TestDb
let a: Session
let b: Session
let editor: Session

async function sql(text: string, params: unknown[] = []) {
  return (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
}

beforeAll(async () => {
  process.env.SESSION_SECRET = 'preview-test-secret-preview-test-secret'
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  async function member(tenantId: string, label: string, role: string): Promise<Session> {
    const [u] = await sql('INSERT INTO user_account (email,display_name) VALUES ($1,$1) RETURNING id::text AS id', [`preview-${label}@example.test`])
    await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,$3,'ACTIVE')", [tenantId, u?.id, role])
    return { tenantId, userId: String(u?.id) }
  }
  async function tenant(label: string) {
    const [t] = await sql(
      "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$1,$1,'SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
      [`preview-${label}`],
    )
    const id = String(t?.id)
    await sql('INSERT INTO site (tenant_id) VALUES ($1::uuid)', [id])
    return id
  }
  a = await member(await tenant('alpha'), 'a', 'OWNER')
  b = await member(await tenant('bravo'), 'b', 'OWNER')
  editor = await member(a.tenantId, 'sales', 'SALES')
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

const ctx = <T>(params: T) => ({ params: Promise.resolve(params) })
const json = (method: string, body?: unknown) =>
  new Request(`${ORIGIN}/api/merchant/sites/current/preview-links`, {
    method,
    headers: { origin: ORIGIN, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })

async function make(session: Session, body: Record<string, unknown> = {}) {
  mocks.session.mockResolvedValue(session)
  return create(json('POST', { targetScope: 'draft', durationHours: 24, ...body }), ctx({ siteId: 'current' }))
}
async function open(url: string) {
  mocks.session.mockResolvedValue(null)
  const [token, ...path] = new URL(url).pathname.replace('/api/preview/', '').split('/').filter(Boolean)
  return view(new Request(url), ctx({ token: String(token), path }))
}
const listed = async (session: Session) => {
  mocks.session.mockResolvedValue(session)
  return ((await (await list(json('GET'), ctx({ siteId: 'current' }))).json()) as { links: { id: string; url: string }[] }).links
}

it('shows only the owning tenant draft, signed out, watermarked and unindexed, until revoked or expired', async () => {
  const created = await make(a, { note: 'for the distributor' })
  expect(created.status).toBe(201)
  const { link } = (await created.json()) as { link: { id: string; url: string } }
  expect(link.url).toMatch(new RegExp(`^${ORIGIN}/api/preview/[A-Za-z0-9_-]{43}$`))

  const page = await open(link.url)
  expect(page.status).toBe(200)
  expect(page.headers.get('x-robots-tag')).toContain('noindex')
  expect(page.headers.get('content-security-policy')).toContain('sandbox')
  expect(page.headers.get('content-security-policy')).not.toContain('allow-same-origin')
  const html = await page.text()
  expect(html).toContain('data-preview-watermark')
  expect(html).toMatch(/<meta name="robots" content="noindex/)
  expect(html).toContain('preview-alpha')
  expect(html).not.toContain('preview-bravo')
  // Every local reference stays inside the preview, and resolves.
  const refs = [...html.matchAll(/(?:href|src)="(\/[^"]*)"/g)].map((m) => String(m[1]))
  expect(refs.length).toBeGreaterThan(0)
  expect(refs.filter((r) => !r.startsWith(new URL(link.url).pathname))).toEqual([])
  for (const ref of new Set(refs)) expect([ref, (await open(`${ORIGIN}${ref.split(/[?#]/)[0]}`)).status]).toEqual([ref, 200])

  // Survives a reload of the list with the same address; nothing but the hash is stored.
  expect((await listed(a)).map((l) => l.url)).toEqual([link.url])
  const [row] = await sql('SELECT row_to_json(l)::text AS t FROM site_preview_link l WHERE id = $1::uuid', [link.id])
  expect(String(row?.t)).not.toContain(link.url.split('/').at(-1))

  expect(await listed(b)).toEqual([])
  mocks.session.mockResolvedValue(b)
  expect((await revoke(json('DELETE'), ctx({ siteId: 'current', linkId: link.id }))).status).toBe(404)
  expect((await open(link.url)).status).toBe(200)
  expect((await open(link.url.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')))).status).toBe(404)

  mocks.session.mockResolvedValue(a)
  expect((await revoke(json('DELETE'), ctx({ siteId: 'current', linkId: link.id }))).status).toBe(200)
  expect((await open(link.url)).status).toBe(404)
  expect(await listed(a)).toEqual([])

  const second = ((await (await make(a)).json()) as { link: { id: string; url: string } }).link
  await sql("UPDATE site_preview_link SET created_at = now() - interval '2 days', expires_at = now() - interval '1 minute' WHERE id = $1::uuid", [second.id])
  expect((await open(second.url)).status).toBe(404)
}, 120_000)

it('refuses members without publish rights and a published link before anything is live', async () => {
  expect((await make(editor)).status).toBe(403)
  mocks.session.mockResolvedValue(editor)
  expect((await list(json('GET'), ctx({ siteId: 'current' }))).status).toBe(403)
  const published = await make(a, { targetScope: 'published' })
  expect(published.status).toBe(412)
  expect(await listed(a)).toHaveLength(1)
})
