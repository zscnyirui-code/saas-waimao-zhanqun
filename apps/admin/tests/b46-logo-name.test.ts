// A logo sent on the brand page is listed under the name of the file the merchant picked, not under its hash.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const ctx = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: ctx.currentSession }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const { POST } = await import('@/app/api/brands/route')
const { findAssets } = await import('@/server/asset-finder')
const { listLibraryAssets, listEditorPhotos } = await import('@/server/merchant-assets')
const { createEntryDb } = await import('../../../packages/db/src/connect.ts')

const T = 'b4600000-0000-4000-8000-00000000aaaa'
const U = 'b4600000-0000-4000-8000-00000000bbbb'
const session = { tenantId: T, userId: U }
const ORIGIN = 'https://merchant.example.test'

/** a 1x1 PNG; `seed` changes the bytes without changing the picture */
const png = (seed: number) => {
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  return Buffer.concat([bytes, Buffer.from([seed])])
}

let tdb: TestDb
let root: string
let db: ReturnType<typeof createEntryDb>
const platform = async <R>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<R & Record<string, unknown>>(sql, params)).rows
  })

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'logo-name-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  ctx.getDb.mockResolvedValue(db)
  ctx.currentSession.mockResolvedValue(session)
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [T],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@t.test', 'O')", [U])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [T, U])
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
  rmSync(root, { recursive: true, force: true })
})

describe('the name of an uploaded logo', () => {
  it('is the picked file name everywhere the library names it', async () => {
    const form = new FormData()
    for (const [key, value] of Object.entries({ action: 'save', brandName: 'Sub', tone: 'INDUSTRIAL', siteSlug: 'acme-sub' })) form.set(key, value)
    form.set('logoFile', new File([png(1)], 'C:\\fakepath\\Acme Logo.png', { type: 'image/png' }))
    const res = await POST(new Request(`${ORIGIN}/api/brands`, { method: 'POST', headers: { origin: ORIGIN }, body: form }))
    expect(res.headers.get('location')).toContain('done=saved')
    expect((await listLibraryAssets(db, session)).map((a) => a.fileName)).toEqual(['Acme Logo.png'])
    expect((await listEditorPhotos(db, session, 'en')).map((a) => a.label)).toEqual(['Acme Logo.png'])
    expect((await findAssets(db, session, { q: 'acme logo' })).assets.map((a) => a.fileName)).toEqual(['Acme Logo.png'])
  })

  it('is a short readable name for a logo stored before names were kept', async () => {
    await platform("UPDATE asset SET provenance = NULL, sha256 = repeat('ab', 32) WHERE tenant_id = $1", [T])
    expect((await listLibraryAssets(db, session)).map((a) => a.fileName)).toEqual(['logo-abababab.png'])
    expect((await findAssets(db, session, { q: 'logo-abab' })).assets.map((a) => a.fileName)).toEqual(['logo-abababab.png'])
  })
})
