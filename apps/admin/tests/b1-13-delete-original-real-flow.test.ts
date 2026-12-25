// B1-04 / B1-13: real upload and delete handlers, real migrations, `admin` database entry; only the session is stubbed.
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn(), db: null as unknown }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))

import { DELETE, GET } from '@/app/api/merchant/source-files/[fileId]/route'
import { createImportSource } from '@/server/onboarding-sources'
import { readOriginals } from '@/server/source-originals'

const ORIGIN = 'https://admin.neutral-host.test'
const id = (n: number) => `b1130000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [tenantA, tenantB, owner, other, viewer] = [id(1), id(2), id(3), id(4), id(5)]
const CSV = 'Model,Rated power (W)\nLP-1,40\n'

describe('B1-13 deleting an original', () => {
  let tdb: TestDb
  let root = ''
  const platform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })
  const as = (tenantId: string, userId: string) => {
    browser.session = { tenantId, userId }
    return browser.session
  }
  const upload = () =>
    createImportSource(browser.db as never, browser.session, {
      kind: 'file',
      fileName: 'catalog.csv',
      fileSizeBytes: Buffer.byteLength(CSV),
      mimeType: 'text/csv',
      contentBase64: Buffer.from(CSV).toString('base64'),
    })
  const call = (handler: typeof DELETE, method: string, fileId: string) =>
    handler(
      new Request(`${ORIGIN}/api/merchant/source-files/${fileId}`, {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        ...(method === 'DELETE' ? { body: '{}' } : {}),
      }),
      { params: Promise.resolve({ fileId }) },
    )
  const files = () => platform<{ id: string; tenant_id: string }>('SELECT id, tenant_id FROM source_file ORDER BY created_at')
  const storedObjects = () => readdirSync(root, { recursive: true }).filter((f) => String(f).endsWith('.csv')).length

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'b113-'))
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.db = db
    browser.getDb.mockResolvedValue(db)
    for (const [tenant, slug] of [
      [tenantA, 'b113-a'],
      [tenantB, 'b113-b'],
    ]) {
      await platform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    for (const [user, tenant, role] of [
      [owner, tenantA, 'OWNER'],
      [other, tenantB, 'OWNER'],
      [viewer, tenantA, 'VIEWER'],
    ]) {
      await platform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [user, `${user}@example.test`])
      await platform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [tenant, user, role])
    }
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('recognises the same content again, keeps workspaces apart, and marks facts when the original is deleted', async () => {
    as(tenantA, owner)
    const first = await upload()
    expect((await upload()).id).toBe(first.id)
    expect(await files()).toHaveLength(1)

    as(tenantB, other)
    const theirs = await upload()
    expect(theirs.id).not.toBe(first.id)
    expect(await files()).toHaveLength(2)
    // 别的租户看不到、删不掉
    expect((await call(DELETE, 'DELETE', first.id)).status).toBe(404)

    as(tenantA, viewer)
    expect((await readOriginals(browser.db as never, browser.session)).canDelete).toBe(false)
    expect((await call(GET, 'GET', first.id)).status).toBe(403)
    expect((await call(DELETE, 'DELETE', first.id)).status).toBe(403)
    expect(await files()).toHaveLength(2)

    // 租户 A 确认这条参数并发布产品：它的详情页应列为受影响页面
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)`, [tenantA, owner])
      await tx.query(`UPDATE fact SET status = 'CONFIRMED', confirmed_by = $2, confirmed_at = now() WHERE tenant_id = $1`, [tenantA, owner])
      await tx.query(`UPDATE product SET status = 'ACTIVE' WHERE tenant_id = $1`, [tenantA])
    })

    as(tenantA, owner)
    const impact = (await (await call(GET, 'GET', first.id)).json()) as { affected: { attributeKey: string; pages: string[] }[] }
    expect(impact.affected.length).toBeGreaterThan(0)
    expect(impact.affected[0]?.pages.join()).toContain('/products/lp-1-')
    expect(storedObjects()).toBe(2)
    const res = await call(DELETE, 'DELETE', first.id.replaceAll('-', ''))
    expect(res.status).toBe(200)

    expect((await files()).map((f) => f.tenant_id)).toEqual([tenantB])
    expect(storedObjects()).toBe(1)
    const facts = await platform<{ tenant_id: string; source_file_id: string | null; marked: boolean }>(
      'SELECT tenant_id, source_file_id, source_deleted_at IS NOT NULL AS marked FROM fact',
    )
    expect(facts.filter((f) => f.tenant_id === tenantA).every((f) => f.marked && f.source_file_id === null)).toBe(true)
    expect(facts.filter((f) => f.tenant_id === tenantB).every((f) => !f.marked && f.source_file_id === theirs.id)).toBe(true)
    const after = await readOriginals(browser.db as never, browser.session)
    expect(after.files).toEqual([])
    expect(after.missing).toHaveLength(impact.affected.length)
  }, 60_000)
})
