// B4-09：批量上架把每行填写的规格写成待确认事实（与单品建档一致），不丢弃。全迁移，真实处理器。
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const actor = vi.hoisted(() => ({ session: null as unknown, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: actor.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => actor.session }))

import { POST } from '@/app/api/merchant/products/batch-publish/route'
import { buildStandardBatchTemplateRows, evaluateBatchSkuPreflight } from '@/app/products/new-sku/new-sku-model'

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
const sessions: Record<string, unknown> = {}
const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

beforeAll(async () => {
  tdb = await createTestDb()
  actor.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  for (const [who, slug, role] of [
    ['owner', 'acme', 'OWNER'],
    ['sales', 'acme', 'SALES'],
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

it('页面的发布载荷落库后带着规格草稿事实；SALES 写不进', async () => {
  const [row] = buildStandardBatchTemplateRows('lighting')
  if (!row) throw Error('missing template row')
  const payload = evaluateBatchSkuPreflight([row], 'lighting').publishPayload
  const publish = async (who: string) => {
    actor.session = sessions[who]
    const res = await POST(
      new Request(`${ORIGIN}/api/merchant/products/batch-publish`, {
        method: 'POST',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      }),
    )
    return res.status
  }
  const facts = () =>
    asPlatform<{ row: string }>(
      `SELECT t.slug || ' ' || f.attribute_key || ' ' || f.status AS row FROM fact f JOIN tenant t ON t.id = f.tenant_id
         JOIN product p ON p.id = f.subject_id ORDER BY 1`,
    ).then((rows) => rows.map((r) => r.row))

  expect(await publish('sales')).toBe(403)
  expect(await facts()).toEqual([])
  expect(await publish('owner')).toBe(201)
  expect(await facts()).toEqual(expect.arrayContaining(['acme moq DRAFT', 'acme country_of_origin DRAFT', 'acme gross_weight_kg DRAFT']))
  expect((await facts()).every((f) => f.startsWith('acme ') && f.endsWith(' DRAFT'))).toBe(true)
  expect((await facts()).length).toBe(payload.items[0]?.facts.length)
})
