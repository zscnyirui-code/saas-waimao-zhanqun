// B3-07: review a specific revision, even when multiple editors approve the same text at different times.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { HEAD, POST } from '../src/app/api/company/story/confirm/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const url = origin + '/api/company/story/confirm'
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const initial = { en: 'Our first studio.', vi: 'Xưởng đầu tiên.' }
const edited = { ...initial, en: 'Our family studio.' }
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

async function fixture() {
  const tenantId = randomUUID()
  const owner = randomUUID()
  const editors = [randomUUID(), randomUUID()] as const
  const viewer = randomUUID()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,$2,'Studio','Studio','VN','lighting','1.0','ACTIVE')",
      [tenantId, 'rev-' + tenantId.slice(0, 12)],
    )
    for (const [id, role] of [
      [owner, 'OWNER'],
      [editors[0], 'EDITOR'],
      [editors[1], 'EDITOR'],
      [viewer, 'VIEWER'],
    ] as const) {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Member')", [id, id + '@example.test'])
      await tx.query('INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,$3)', [tenantId, id, role])
    }
    await tx.query("INSERT INTO company_profile(tenant_id,story,intro_zh) VALUES($1,$2::jsonb,'Private notes')", [tenantId, JSON.stringify(initial)])
  })
  const as = (userId: string) => currentSession.mockResolvedValue({ tenantId, userId })
  as(editors[0])
  const state = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const profile = await tx.query(
        'SELECT story,story_confirmed_by AS actor,story_confirmed_at::text AS stamp,updated_at::text AS touched,intro_zh FROM company_profile WHERE tenant_id=$1',
        [tenantId],
      )
      const audits = await tx.query(
        "SELECT id,actor_id,actor_type,metadata,created_at::text AS stamp FROM audit_log WHERE tenant_id=$1 AND action='company_profile.story.confirm' ORDER BY created_at,id",
        [tenantId],
      )
      return { profile: profile.rows[0], audits: audits.rows }
    })
  return { tenantId, editors, viewer, as, state }
}

const head = (headers: Record<string, string> = { origin }) => HEAD(new Request(url, { method: 'HEAD', headers }))
async function revision() {
  const response = await head()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  expect(await response.text()).toBe('')
  const value = response.headers.get('story-revision')
  expect(value).toMatch(uuid)
  if (!value) throw new Error('Expected a story revision')
  return value
}
const post = (body: unknown) => POST(new Request(url, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }))
async function save(body: unknown, changed: boolean) {
  const response = await post(body)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toContain('no-store')
  const result = await response.json()
  expect(result).toEqual({ changed, revision: expect.stringMatching(uuid) })
  expect(await revision()).toBe(result.revision)
  return result.revision as string
}

describe('B3-07 authenticated story review revisions', () => {
  it('returns a stable, bodyless revision to authorized editors only, without recording a confirmation', async () => {
    const f = await fixture()
    const before = await f.state()
    const rev = await revision()
    f.as(f.editors[1])
    expect((await head({})).headers.get('story-revision')).toBe(rev)
    f.as(f.viewer)
    for (const expected of [403, 401]) {
      const response = await head()
      expect(response.status).toBe(expected)
      expect(response.headers.get('story-revision')).toBeNull()
      expect(response.headers.get('cache-control')).toContain('no-store')
      expect(await response.text()).toBe('')
      currentSession.mockResolvedValue(null)
    }
    expect(await f.state()).toEqual(before)
  })

  it('requires a well-formed review revision and still checks the entire reviewed map', async () => {
    const f = await fixture()
    const before = await f.state()
    const request = { expectedStory: initial, story: edited }
    for (const expectedRevision of [undefined, null, 'not-a-revision']) {
      expect((await post({ ...request, expectedRevision })).status).toBe(400)
    }
    const rev = await revision()
    const mismatch = await post({ ...request, expectedRevision: rev, expectedStory: { ...initial, vi: 'Xưởng.' } })
    expect(mismatch.status).toBe(409)
    expect(await mismatch.json()).toEqual({ code: 'conflict' })
    expect(await revision()).toBe(rev)
    expect(await f.state()).toEqual(before)
  })

  it('rotates on first confirmation without a text edit, preserves the stamp on retry, and accepts a fresh revision', async () => {
    const f = await fixture()
    const first = { expectedStory: initial, story: initial, expectedRevision: await revision() }
    const confirmed = await save(first, true)
    expect(confirmed).not.toBe(first.expectedRevision)
    const saved = await f.state()
    expect(saved.profile).toMatchObject({ story: initial, actor: f.editors[0], stamp: expect.any(String), intro_zh: 'Private notes' })
    expect(saved.audits).toHaveLength(1)
    expect(await save(first, false)).toBe(confirmed)
    expect(await f.state()).toEqual(saved)
    const update = { expectedStory: initial, story: edited, expectedRevision: confirmed }
    const next = await save(update, true)
    expect(next).not.toBe(confirmed)
    const updated = await f.state()
    expect(updated.profile).toMatchObject({ story: edited, actor: f.editors[0], intro_zh: 'Private notes' })
    expect(updated.audits).toHaveLength(2)
    expect(await save(update, false)).toBe(next)
    expect(await f.state()).toEqual(updated)
    for (const text of [initial.en, initial.vi, edited.en, 'Private notes']) expect(JSON.stringify(updated.audits)).not.toContain(text)
  })

  it('distinguishes identical text across two editors’ reviews and accepts a newly reviewed edit', async () => {
    const f = await fixture()
    const first = { expectedStory: initial, story: edited, expectedRevision: await revision() }
    const published = await save(first, true)
    f.as(f.editors[1])
    const restored = await save({ expectedStory: edited, story: initial, expectedRevision: published }, true)
    expect(restored).not.toBe(first.expectedRevision)
    expect(restored).not.toBe(published)
    const current = await f.state()
    expect(current.profile).toMatchObject({ story: initial, actor: f.editors[1], stamp: expect.any(String) })
    expect(current.audits).toHaveLength(2)
    f.as(f.editors[0])
    const delayed = await post(first)
    expect(delayed.status).toBe(409)
    expect(await delayed.json()).toEqual({ code: 'conflict' })
    expect(await revision()).toBe(restored)
    expect(await f.state()).toEqual(current)
    const fresh = await save({ ...first, expectedRevision: restored }, true)
    expect([first.expectedRevision, published, restored]).not.toContain(fresh)
    const final = await f.state()
    expect(final.profile).toMatchObject({ story: edited, actor: f.editors[0] })
    expect(final.audits).toHaveLength(3)
  })

  it('tracks draft changes outside the confirmation route even while the confirmation stamp stays null', async () => {
    const f = await fixture()
    const versions = [await revision()]
    for (const story of [edited, initial]) {
      await t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        await tx.query('UPDATE company_profile SET story=$2::jsonb WHERE tenant_id=$1', [f.tenantId, JSON.stringify(story)])
      })
      versions.push(await revision())
    }
    expect(new Set(versions).size).toBe(3)
    const final = await f.state()
    expect(final.profile).toMatchObject({ story: initial, actor: null, stamp: null })
    expect(final.audits).toHaveLength(0)
  })

  it('preserves the first editor’s confirmation when both editors submit the same reviewed target', async () => {
    const f = await fixture()
    const first = { expectedStory: initial, story: edited, expectedRevision: await revision() }
    f.as(f.editors[1])
    const second = { expectedStory: initial, story: edited, expectedRevision: await revision() }
    expect(second.expectedRevision).toBe(first.expectedRevision)
    f.as(f.editors[0])
    const confirmed = await save(first, true)
    const saved = await f.state()
    expect(saved.profile).toMatchObject({ story: edited, actor: f.editors[0], stamp: expect.any(String) })
    expect(saved.audits).toHaveLength(1)
    expect(saved.audits[0]).toMatchObject({ actor_id: f.editors[0], actor_type: 'USER' })
    f.as(f.editors[1])
    expect(await save(second, false)).toBe(confirmed)
    expect(await f.state()).toEqual(saved)
  })
})
