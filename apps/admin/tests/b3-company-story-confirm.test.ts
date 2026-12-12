// B3-07 merchant confirmation: real route, migrations, RLS and audit; only the authenticated session and DB factory are injected.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HEAD, POST } from '../src/app/api/company/story/confirm/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const route = origin + '/api/company/story/confirm'
const action = 'company_profile.story.confirm'
const original = { en: 'The original workshop.', vi: 'Xưởng đầu tiên.' }
const reviewed = { ...original, en: 'We make lamps by hand.', 'zh-CN': '我们手工制作灯具。' }
const request = (expectedStory: unknown, story: unknown, expectedRevision: string = randomUUID()) => ({ expectedStory, story, expectedRevision })
const revision = async () => {
  const value = (await HEAD(new Request(route, { method: 'HEAD' }))).headers.get('Story-Revision')
  if (!value) throw new Error('missing story revision in test setup')
  return value
}
const post = (body: unknown, headers: Record<string, string> = {}, url = route) =>
  POST(new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }))

let t: TestDb
beforeAll(async () => {
  t = await createTestDb()
}, 120_000)
afterAll(async () => {
  await t?.close()
})
beforeEach(() => {
  currentSession.mockReset()
  getDb.mockReset().mockResolvedValue(t.db)
})

interface FixtureOptions {
  role?: 'OWNER' | 'EDITOR' | 'VIEWER'
  suspendedMember?: boolean
  suspendedTenant?: boolean
  story?: Record<string, string> | null
}
async function fixture({ role = 'EDITOR', suspendedMember = false, suspendedTenant = false, story = original }: FixtureOptions = {}) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const contacts = { email: { value: 'private@example.test', public: false } }
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Workshop','Workshop','VN','lighting','1.0',$3)",
      [tenantId, 'story-' + tenantId.slice(0, 12), suspendedTenant ? 'SUSPENDED' : 'ACTIVE'],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Editor')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status,suspended_at) VALUES($1,$2,$3,$4,CASE WHEN $4='SUSPENDED' THEN now() END)", [
      tenantId,
      userId,
      role,
      suspendedMember ? 'SUSPENDED' : 'ACTIVE',
    ])
    if (story !== null)
      await tx.query('INSERT INTO company_profile(tenant_id,story,contacts,intro_zh) VALUES($1,$2::jsonb,$3::jsonb,$4)', [
        tenantId,
        JSON.stringify(story),
        JSON.stringify(contacts),
        'Merchant interview notes',
      ])
  })
  // Assert committed DB state independently, including on suspended tenants where an app read would fail.
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const { rows } = await tx.query<{ story: Record<string, string>; actor: string | null; at: string | null; contacts: unknown; intro_zh: string }>(
        'SELECT story,story_confirmed_by AS actor,story_confirmed_at::text AS at,contacts,intro_zh FROM company_profile WHERE tenant_id=$1',
        [tenantId],
      )
      const audits = await tx.query<{ actor_id: string; actor_type: string; metadata: unknown }>(
        'SELECT actor_id,actor_type,metadata FROM audit_log WHERE tenant_id=$1 AND action=$2 ORDER BY created_at,id',
        [tenantId, action],
      )
      return { profile: rows[0] ?? null, audits: audits.rows }
    })
  return { session: { tenantId, userId }, state }
}

describe('B3-07 POST /api/company/story/confirm', () => {
  it('confirms the reviewed multilingual map as the session actor, without altering other locales, profile fields or tenants', async () => {
    const f = await fixture()
    const other = await fixture()
    const otherBefore = await other.state()
    const before = await f.state()
    currentSession.mockResolvedValue(f.session)
    const body = request(original, reviewed, await revision())
    const res = await post(body)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.json()).toMatchObject({ changed: true })
    const saved = await f.state()
    expect(saved.profile).toEqual({ ...before.profile, story: reviewed, actor: f.session.userId, at: expect.any(String) })
    expect(Number.isFinite(Date.parse(saved.profile?.at ?? ''))).toBe(true)
    expect(saved.audits).toHaveLength(1)
    expect(saved.audits[0]).toMatchObject({ actor_id: f.session.userId, actor_type: 'USER' })
    for (const privateText of [...Object.values(reviewed), 'private@example.test']) expect(JSON.stringify(saved.audits)).not.toContain(privateText)
    expect(await other.state()).toEqual(otherBefore)
    // Retrying the exact successful request must preserve its original timestamp and audit entry.
    expect(await (await post(body)).json()).toMatchObject({ changed: false })
    expect(await f.state()).toEqual(saved)
  })

  it('records first confirmation even without text changes, then requires fresh confirmation for an edit', async () => {
    const f = await fixture({ role: 'OWNER' })
    currentSession.mockResolvedValue(f.session)
    expect(await (await post(request(original, original, await revision()))).json()).toMatchObject({ changed: true })
    const first = await f.state()
    expect(first.profile).toMatchObject({ actor: f.session.userId, at: expect.any(String) })
    expect((await post(request(original, reviewed, await revision()))).status).toBe(200)
    const second = await f.state()
    expect(second.profile).toMatchObject({ story: reviewed, actor: f.session.userId })
    expect(second.profile?.at).not.toBe(first.profile?.at)
    expect(second.audits).toHaveLength(2)
  })

  it('permits an empty previous map, but rejects stale edits and deletion by omission', async () => {
    const f = await fixture({ story: {} })
    currentSession.mockResolvedValue(f.session)
    expect((await post(request({}, reviewed, await revision()))).status).toBe(200)
    const saved = await f.state()
    expect((await post(request({}, { ...reviewed, en: 'Another draft.' }, await revision()))).status).toBe(409)
    expect([400, 409]).toContain((await post(request(reviewed, { en: 'Only one language.' }, await revision()))).status)
    expect(await f.state()).toEqual(saved)
  })

  it('does not let competing confirmations from the same snapshot overwrite each other', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    const stories = [reviewed, { ...original, en: 'A different reviewed text.' }]
    const expectedRevision = await revision()
    const replies = await Promise.all(stories.map((story) => post(request(original, story, expectedRevision))))
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409])
    const saved = await f.state()
    expect(saved.profile?.story).toEqual(stories[replies.findIndex((r) => r.status === 200)])
    expect(saved.audits).toHaveLength(1)
  })

  it('rejects absent sessions, wrong tenants, suspended accounts or tenants, and members without write permission', async () => {
    currentSession.mockResolvedValue(null)
    expect((await post(request(original, reviewed))).status).toBe(401)
    expect(getDb).not.toHaveBeenCalled()
    const source = await fixture()
    for (const options of [{ role: 'VIEWER' }, { suspendedMember: true }, { suspendedTenant: true }, {}] as const) {
      const target = await fixture(options)
      const before = await target.state()
      currentSession.mockResolvedValue(Object.keys(options).length ? target.session : { ...target.session, userId: source.session.userId })
      expect((await post(request(original, reviewed))).status).toBe(403)
      expect(await target.state()).toEqual(before)
    }
  })

  it('does not synthesize a profile for a tenant with no record', async () => {
    const f = await fixture({ story: null })
    currentSession.mockResolvedValue(f.session)
    expect((await post(request({}, reviewed))).status).toBe(404)
    expect(await f.state()).toEqual({ profile: null, audits: [] })
  })

  it('rejects invalid inputs as a unit rather than applying the valid subset', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    const before = await f.state()
    for (const body of [
      { story: reviewed },
      request(original, {}),
      request(original, { ...reviewed, en: ' \t\n' }),
      request(original, { ...reviewed, vi: 3 }),
      request(original, { ...reviewed, unsupported: 'Not a site locale' }),
      request(original, ['not a locale map']),
      { ...request(original, reviewed), tenantId: randomUUID() },
      { ...request(original, reviewed), confirmedBy: randomUUID(), confirmedAt: '2000-01-01' },
    ])
      expect((await post(body)).status).toBe(400)
    expect((await post(request(original, reviewed), { origin: 'https://other.example.test' })).status).toBe(403)
    expect((await post(request(original, reviewed), { 'content-type': 'text/plain' })).status).toBe(415)
    expect((await post(request(original, reviewed), {}, route + '?tenant=other')).status).toBe(400)
    expect(await f.state()).toEqual(before)
  })

  it('rolls back text, actor and timestamp if the confirmation audit cannot be persisted', async () => {
    const f = await fixture()
    currentSession.mockResolvedValue(f.session)
    const before = await f.state()
    await t.admin.exec(
      `ALTER TABLE audit_log ADD CONSTRAINT test_b3_story_audit CHECK (tenant_id <> '${f.session.tenantId}'::uuid OR action <> '${action}') NOT VALID`,
    )
    try {
      const res = await post(request(original, reviewed, await revision()))
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual({ code: 'external_unavailable' })
      expect(await f.state()).toEqual(before)
    } finally {
      await t.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT test_b3_story_audit')
    }
  })
})
