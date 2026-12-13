// A2-01/02/09, A3-02, B3-07. Explicit handoff between merchant routes and the
// ordinary repository reader. No browser orchestration or translation provider.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { getMerchantCompanyStory } from '@platform/db-repositories/company-story'
import type { CompanyStoryEditBaseline } from '@platform/db-repositories/company-story-edit-baseline'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as confirm } from '../src/app/api/company/story/confirm/route'
import { GET as baseline } from '../src/app/api/company/story/edit-baseline/route'
import { POST as resume } from '../src/app/api/onboarding/session/route'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { requireSession } from '../src/server/session'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const original = { en: 'Sample workshop.', 'zh-CN': '示例工作室。' }
const completed = ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP']
const keys: string[] = []
async function open(role: 'EDITOR' | 'OWNER' | 'VIEWER') {
  const email = role.toLowerCase() + '-story@example.test'
  const challenge = await startEmailLogin(email)
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Local session fixture unavailable')
  keys.push(signed.token)
  cookie.mockImplementation((name: string) => (name === SESSION_COOKIE ? { value: signed.token } : undefined))
  const member = await requireSession()
  expect(member).toStrictEqual({ tenantId: signed.tenantId, userId: signed.userId })
  return member
}
afterEach(async () => {
  for (const key of keys.splice(0)) await endSession(key)
  cookie.mockReset()
  getDb.mockReset()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function ok<T>(response: Response): Promise<T> {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toMatch(/private, no-store/)
  return response.json()
}
async function inspect() {
  return ok<CompanyStoryEditBaseline>(await baseline(new Request(origin + '/api/company/story/edit-baseline', { headers: { origin } })))
}
async function save(base: CompanyStoryEditBaseline, story: Record<string, string>) {
  const req = new Request(origin + '/api/company/story/confirm', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ ...base, story }),
  })
  return ok<{ changed: boolean; revision: string }>(await confirm(req))
}
async function reopen() {
  return ok(await resume(new Request(origin + '/api/onboarding/session', { method: 'POST', headers: { origin } })))
}

it('入驻团队从同一向导续做，编辑补译后业主更正另一语，重复确认不转移归属', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const network = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    throw new Error('No network in local story handoff')
  })
  const t = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const db = createEntryDb(t.appDriver, 'admin')
    getDb.mockResolvedValue(db)
    const owner = await open('OWNER')
    const viewer = await open('VIEWER')
    const editor = await open('EDITOR')
    const { tenantId } = owner
    const sessionId = randomUUID()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'story-return','Example','示例','VN','lighting','1.0','ONBOARDING')",
        [tenantId],
      )
      for (const [member, role] of [
        [owner, 'OWNER'],
        [editor, 'EDITOR'],
        [viewer, 'VIEWER'],
      ] as const) {
        expect(member.tenantId).toBe(tenantId)
        await tx.query('INSERT INTO user_account(id,email,display_name) VALUES($1,$2,$3)', [member.userId, role.toLowerCase() + '-story@example.test', role])
        await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES($1,$2,$3,'ACTIVE')", [tenantId, member.userId, role])
      }
      await tx.query("INSERT INTO company_profile(tenant_id,story,intro_zh) VALUES($1,$2::jsonb,'fixture notes')", [tenantId, JSON.stringify(original)])
      await tx.query(
        "INSERT INTO onboarding_session(tenant_id,id,current_step,completed_steps,step_data,started_by) VALUES($1,$2,'FACTS',$3::text[],$4::jsonb,$5)",
        [tenantId, sessionId, completed, JSON.stringify({ MARKETS: { choice: 'VN' } }), owner.userId],
      )
      await tx.query("INSERT INTO onboarding_event(tenant_id,session_id,event,step,actor_id) VALUES($1,$2,'STEP_ENTERED','FACTS',$3)", [
        tenantId,
        sessionId,
        owner.userId,
      ])
    })

    const snapshot = () =>
      t.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const {
          rows: [profile],
        } = await tx.query<{ actor: string; stamp: Date | string; revision: string; version: string }>(
          'SELECT story_confirmed_by AS actor, story_confirmed_at AS stamp, story_revision AS revision,xmin::text AS version FROM company_profile WHERE tenant_id=$1',
          [tenantId],
        )
        if (!profile) throw new Error('Missing company profile')
        const audits = await tx.query(
          "SELECT id,actor_id,actor_type,target_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='company_profile.story.confirm' ORDER BY created_at,id",
          [tenantId],
        )
        const sessions = await tx.query('SELECT id,step_data,started_by,xmin::text AS version FROM onboarding_session WHERE tenant_id=$1', [tenantId])
        const events = await tx.query('SELECT id,step,actor_id FROM onboarding_event WHERE tenant_id=$1', [tenantId])
        return { profile, audits: audits.rows, wizard: { sessions: sessions.rows, events: events.rows } }
      })
    async function checkReader(story: Record<string, string>, stamp: Date | string) {
      const member = await open('VIEWER')
      expect(member).toStrictEqual(viewer)
      expect(await getMerchantCompanyStory(db, member)).toStrictEqual({ story, confirmedAtIso: new Date(stamp).toISOString() })
    }

    const before = await snapshot()
    const progress = { session: { id: sessionId, status: 'IN_PROGRESS', currentStep: 'FACTS', completedSteps: completed } }
    expect(await reopen()).toStrictEqual(progress)
    const initial = await inspect()
    expect(initial).toStrictEqual({ expectedStory: original, expectedRevision: before.profile.revision })
    const translated = { ...initial.expectedStory, vi: 'Xưởng mẫu.' }
    const first = await save(initial, translated)
    expect(first.changed).toBe(true)
    expect(first.revision).not.toBe(initial.expectedRevision)
    const edited = await snapshot()
    expect(edited.profile).toMatchObject({ actor: editor.userId, revision: first.revision })
    expect(edited.audits).toMatchObject([{ actor_id: editor.userId }])
    await checkReader(translated, edited.profile.stamp)

    expect(await open('OWNER')).toStrictEqual(owner)
    expect(await reopen()).toStrictEqual(progress)
    const next = await inspect()
    expect(next).toStrictEqual({ expectedStory: translated, expectedRevision: first.revision })
    const revised = { ...next.expectedStory, en: 'Sample lighting workshop.' }
    const second = await save(next, revised)
    expect(second.changed).toBe(true)
    expect(new Set([initial.expectedRevision, first.revision, second.revision]).size).toBe(3)
    const saved = await snapshot()
    expect(saved.profile).toMatchObject({ actor: owner.userId, revision: second.revision })
    expect(saved.audits).toMatchObject(
      [editor, owner].map((member) => ({ actor_id: member.userId, actor_type: 'USER', target_id: tenantId, metadata: { field: 'story' } })),
    )
    expect(saved.wizard).toStrictEqual(before.wizard)
    await checkReader(revised, saved.profile.stamp)

    expect(await open('EDITOR')).toStrictEqual(editor)
    const fresh = await inspect()
    expect(fresh).toStrictEqual({ expectedStory: { ...translated, en: 'Sample lighting workshop.' }, expectedRevision: second.revision })
    expect(await save(fresh, revised)).toStrictEqual({ changed: false, revision: second.revision })
    expect(await reopen()).toStrictEqual(progress)
    await checkReader(revised, saved.profile.stamp)
    expect(await snapshot()).toStrictEqual(saved)
    expect(network).not.toHaveBeenCalled()
  } finally {
    await t.close()
  }
}, 120_000)
