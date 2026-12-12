// A story accepted on first confirmation must still fit the optimistic-concurrency contract on its next edit.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { HEAD, POST } from '../src/app/api/company/story/confirm/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const session = { tenantId: randomUUID(), userId: randomUUID() }
let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES($1,$2,'Workshop','Workshop','VN','lighting','1.0')",
      [session.tenantId, 'story-' + session.tenantId.slice(0, 12)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Merchant')", [session.userId, session.userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [session.tenantId, session.userId])
    await tx.query('INSERT INTO company_profile(tenant_id) VALUES($1)', [session.tenantId])
  })
  currentSession.mockResolvedValue(session)
  getDb.mockResolvedValue(t.db)
}, 120_000)
afterAll(async () => {
  await t?.close()
})

const route = origin + '/api/company/story/confirm'
const post = async (expectedStory: Record<string, string>, story: Record<string, string>) => {
  const expectedRevision = (await HEAD(new Request(route, { method: 'HEAD' }))).headers.get('Story-Revision')
  if (!expectedRevision) throw new Error('missing story revision in test setup')
  return POST(
    new Request(route, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ expectedStory, story, expectedRevision }),
    }),
  )
}

it('round-trips an accepted multilingual story through a small edit with its full expected snapshot', async () => {
  // 11,500 UTF-16 units per supported locale. The first body is ~69 kB, and the valid subsequent edit is ~138 kB.
  const first = { 'zh-CN': '手工制作。'.repeat(2300), ja: '手しごと。'.repeat(2300) }
  const edited = { ...first, ja: first.ja + '灯' }
  expect((await post({}, first)).status).toBe(200)
  const res = await post(first, edited)
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ changed: true })
  const stored = await t.db.asTenant(
    { ...session, actor: 'MEMBER', readOnly: true },
    async (tx) => (await tx.query('SELECT story,story_confirmed_by AS actor FROM company_profile WHERE tenant_id=$1', [session.tenantId])).rows,
  )
  expect(stored).toEqual([{ story: edited, actor: session.userId }])
})
