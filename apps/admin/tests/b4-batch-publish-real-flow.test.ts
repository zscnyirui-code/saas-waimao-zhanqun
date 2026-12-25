// B4-09: the batch preflight panel's "publish qualified batch" stores the products. Real handler, migrations and `admin` entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const actor = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: actor.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => actor.session }))

import { POST } from '@/app/api/merchant/products/batch-publish/route'

const ORIGIN = 'https://admin.neutral-host.test'
const item = (sku: string) => ({
  sku,
  modelNo: null,
  nameZh: `灯 ${sku}`,
  slug: sku.toLowerCase(),
  packCode: 'lighting',
  status: 'ACTIVE',
  score: 100,
  copyPreview: { en: `Lamp ${sku}`, 'zh-CN': null, 'zh-TW': null },
})

describe('B4-09 batch publish', () => {
  let tdb: TestDb
  const sessions: Record<string, unknown> = {}
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const publish = async (who: string, skus: string[]) => {
    actor.session = sessions[who]
    const res = await POST(
      new Request(`${ORIGIN}/api/merchant/products/batch-publish`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ items: skus.map(item) }),
      }),
    )
    return res.status
  }
  const stored = () =>
    asPlatform<{ row: string }>(
      `SELECT t.slug || ' ' || p.sku || ' ' || p.status || ' ' || c.title AS row FROM product p JOIN tenant t ON t.id = p.tenant_id
         JOIN product_copy c ON c.product_id = p.id ORDER BY 1`,
    ).then((rows) => rows.map((r) => r.row))

  beforeAll(async () => {
    tdb = await createTestDb()
    actor.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const [who, slug, role] of [
      ['owner', 'acme', 'OWNER'],
      ['sales', 'acme', 'SALES'],
      ['viewer', 'acme', 'VIEWER'],
      ['other', 'other', 'OWNER'],
    ]) {
      await asPlatform(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') ON CONFLICT (slug) DO NOTHING`,
        [slug],
      )
      await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`${who}@x.test`])
      const [row] = await asPlatform(
        `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
          WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
        [slug, `${who}@x.test`, role],
      )
      sessions[who as string] = row
    }
  }, 120_000)
  afterAll(async () => {
    await tdb.close()
  })

  it('stores every row for the publishing workspace, all or none, and only with the right', async () => {
    expect(await publish('sales', ['HB-1'])).toBe(403)
    expect(await publish('viewer', ['HB-1'])).toBe(403)
    expect(await publish('owner', ['HB-1', 'HB-2'])).toBe(201)
    expect(await publish('owner', ['HB-3', 'HB-1'])).toBe(409)
    expect(await stored()).toEqual(['acme HB-1 ACTIVE Lamp HB-1', 'acme HB-2 ACTIVE Lamp HB-2'])
    expect(await publish('other', ['HB-1'])).toBe(201)
    expect(await stored()).toContain('other HB-1 ACTIVE Lamp HB-1')
  })
})
