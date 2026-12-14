// J4 × B3-07: upgrade a populated pre-1011 store, not a fresh empty schema.
// Only the connection factory and the two synthetic sessions are fixtures.
// No Next process, external DB, network request or publication.
import { randomUUID } from 'node:crypto'
import { connectFromEnv } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { getMerchantCompanyStory } from '@platform/db-repositories/company-story'
import type { CompanyStoryEditBaseline } from '@platform/db-repositories/company-story-edit-baseline'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations, migrateUp, migrationStatus } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/company/story/confirm/route'
import { GET as baseline } from '../src/app/api/company/story/edit-baseline/route'
import { GET as health } from '../src/app/api/health/route'
import { register } from '../src/instrumentation'
import { getDb } from '../src/server/db'
import type { AdminSession } from '../src/server/session'

const { currentSession } = vi.hoisted(() => ({ currentSession: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock(import('@platform/db'), async (original) => ({ ...(await original()), connectFromEnv: vi.fn() }))

afterEach(() => {
  currentSession.mockReset()
  vi.mocked(connectFromEnv).mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const origin = 'https://merchant.example.test'
const story = { en: 'Sample workshop.\nLighting studio.', 'zh-CN': '示例灯具工坊。', vi: 'Xưởng đèn mẫu.' }
const oldStamp = '2026-02-04T12:15:30.123Z'

async function seed(fixture: TestDb, confirmed: boolean): Promise<AdminSession> {
  const userId = randomUUID()
  const tenantId = randomUUID()
  const slug = confirmed ? 'verified-studio' : 'draft-studio'
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Studio','示例','VN','lighting','1.0','ACTIVE')",
      [tenantId, slug],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId, slug + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    await tx.query('INSERT INTO company_profile(tenant_id,story,story_confirmed_by,story_confirmed_at) VALUES ($1,$2::jsonb,$3,$4)', [
      tenantId,
      JSON.stringify(story),
      confirmed ? userId : null,
      confirmed ? oldStamp : null,
    ])
  })
  if (confirmed) {
    await fixture.db.asTenant({ tenantId, userId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO audit_log(tenant_id,actor_type,actor_id,action,target_type,target_id,metadata)
         VALUES ($1,'USER',$2,'company_profile.story.confirm','COMPANY_PROFILE',$1,'{"field":"story"}'::jsonb)`,
        [tenantId, userId],
      )
    })
  }
  return { tenantId, userId }
}

function snapshot(fixture: TestDb, member: AdminSession) {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const {
      rows: [profile],
    } = await tx.query<{ actor: string | null; stamp: Date | string | null }>(
      'SELECT story,story_confirmed_by AS actor,story_confirmed_at AS stamp,updated_at::text FROM company_profile WHERE tenant_id=$1',
      [member.tenantId],
    )
    if (!profile) throw new Error('Missing profile')
    const audits = await tx.query(
      "SELECT id,actor_id,actor_type,target_id,metadata,created_at::text FROM audit_log WHERE tenant_id=$1 AND action='company_profile.story.confirm' ORDER BY created_at,id",
      [member.tenantId],
    )
    return { profile, audits: audits.rows }
  })
}

async function inspect(member: AdminSession, confirmedAtIso: string | null): Promise<CompanyStoryEditBaseline> {
  currentSession.mockResolvedValue(member)
  const response = await baseline(new Request(origin + '/api/company/story/edit-baseline', { headers: { origin } }))
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const result: CompanyStoryEditBaseline = await response.json()
  expect(result).toStrictEqual({ expectedStory: story, expectedRevision: expect.stringMatching(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i) })
  expect(await getMerchantCompanyStory(await getDb(), member)).toStrictEqual({ story, confirmedAtIso })
  return result
}

async function confirm(member: AdminSession, initial: CompanyStoryEditBaseline) {
  currentSession.mockResolvedValue(member)
  const response = await POST(
    new Request(origin + '/api/company/story/confirm', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ ...initial, story: initial.expectedStory }),
    }),
  )
  expect(response.status).toBe(200)
  return response.json() as Promise<{ changed: boolean; revision: string }>
}

it('1003 旧库带数据升级后，两店同文不共用确认；旧确认留存，草稿确认重放只写一次', async () => {
  vi.stubGlobal('__platformDb', undefined)
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('ADAPTER_MODE', 'sandbox')
  vi.stubEnv('DB_ENTRY', 'admin')
  vi.stubEnv('DATABASE_URL', undefined)
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('Unexpected boot exit')
  })
  const files = loadMigrations()
  const old = files.filter((file) => file.name.slice(0, 4) <= '1003')
  const fixture = await createTestDb({ engine: 'pglite', files: old, cache: false })
  try {
    const reviewed = await seed(fixture, true)
    const draft = await seed(fixture, false)
    const prior = await snapshot(fixture, reviewed)
    const unreviewed = await snapshot(fixture, draft)
    expect(prior.audits).toMatchObject([{ actor_id: reviewed.userId, target_id: reviewed.tenantId }])
    expect(prior.profile.actor).toBe(reviewed.userId)
    expect(unreviewed).toMatchObject({ profile: { actor: null, stamp: null }, audits: [] })

    const before = await migrationStatus(fixture.admin, files)
    expect(before.latest).toBe('1003_d2_platform_first_reply.sql')
    expect(before.pending).toContain('1011_b3_story_revision.sql')
    const latest = files.at(-1)?.name
    expect(await migrateUp(fixture.admin, { files })).toStrictEqual({ applied: before.pending, latest })
    const after = await migrationStatus(fixture.admin, files)
    expect(after).toMatchObject({ latest, pending: [], modified: [], missing: [] })
    expect(after.applied).toHaveLength(files.length)
    expect(after.applied.slice(0, old.length)).toStrictEqual(before.applied)

    const connect = vi.mocked(connectFromEnv).mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    await register()
    expect(exit).not.toHaveBeenCalled()
    const ready = await health()
    expect(ready.status).toBe(200)
    expect(await ready.json()).toMatchObject({ ok: true, db: 'ok', role: 'app_auth', profile: 'local' })
    const retained = await inspect(reviewed, oldStamp)
    const initial = await inspect(draft, null)
    expect(initial.expectedRevision).not.toBe(retained.expectedRevision)
    expect(await snapshot(fixture, reviewed)).toStrictEqual(prior)
    expect(await snapshot(fixture, draft)).toStrictEqual(unreviewed)

    // First confirmation must rotate even without changing a single character.
    const saved = await confirm(draft, initial)
    expect(saved.changed).toBe(true)
    expect(new Set([saved.revision, initial.expectedRevision, retained.expectedRevision]).size).toBe(3)
    const confirmed = await snapshot(fixture, draft)
    expect(confirmed.profile.actor).toBe(draft.userId)
    expect(confirmed.audits).toMatchObject([{ actor_id: draft.userId, actor_type: 'USER', target_id: draft.tenantId, metadata: { field: 'story' } }])
    if (!confirmed.profile.stamp) throw new Error('Missing confirmation time')
    const stamp = new Date(confirmed.profile.stamp).toISOString()
    expect(await inspect(draft, stamp)).toStrictEqual({ expectedStory: story, expectedRevision: saved.revision })
    expect(await confirm(draft, initial)).toStrictEqual({ changed: false, revision: saved.revision })
    expect(await migrateUp(fixture.admin, { files })).toStrictEqual({ applied: [], latest })
    expect(await migrationStatus(fixture.admin, files)).toStrictEqual(after)
    expect(await inspect(reviewed, oldStamp)).toStrictEqual(retained)
    expect(await inspect(draft, stamp)).toStrictEqual({ expectedStory: story, expectedRevision: saved.revision })
    expect(await snapshot(fixture, reviewed)).toStrictEqual(prior)
    expect(await snapshot(fixture, draft)).toStrictEqual(confirmed)
    expect(connect).toHaveBeenCalledExactlyOnceWith({ entry: 'admin' })
  } finally {
    await fixture.close()
  }
}, 120_000)
