// A3-02/14: no saved progress fixture. A failed first event must not leave an
// orphan wizard; a retry and a later visit must not inflate the entry count.
// Next's cookie jar, redirect and database provider are local test boundaries.
import { createTestDb } from '@platform/db/testing'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST } from '../src/app/api/onboarding/session/route'
import { requestCode, signOut, verifyCode } from '../src/app/login/actions'
import { INITIAL_LOGIN_STATE } from '../src/app/login/state'
import { endSession, SESSION_COOKIE } from '../src/server/auth'
import { currentSession, requireSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  getDb: vi.fn(),
}))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (key: string) => (jar.has(key) ? { value: jar.get(key) } : undefined),
    set: (key: string, value: string) => jar.set(key, value),
    delete: (key: string) => jar.delete(key),
  }),
}))
vi.mock('next/navigation', () => ({
  redirect: (path: string) => {
    throw Object.assign(new Error('Fixture redirect'), { path })
  },
}))

afterEach(async () => {
  await endSession(jar.get(SESSION_COOKIE))
  jar.clear()
  getDb.mockReset()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const email = 'wizard-return@example.test'
async function signIn() {
  const form = new FormData()
  form.set('email', email)
  const challenge = await requestCode(INITIAL_LOGIN_STATE, form)
  if (challenge.step !== 'code' || !challenge.devCode) throw new Error('Expected a local login challenge')
  const confirmation = new FormData()
  confirmation.set('code', challenge.devCode)
  await expect(verifyCode(challenge, confirmation)).rejects.toMatchObject({ path: '/' })
  return requireSession()
}

async function openWizard(status: number) {
  const origin = 'https://admin.example.test'
  const reply = await POST(new Request(origin + '/api/onboarding/session', { method: 'POST', headers: { origin } }))
  expect(reply.status).toBe(status)
  expect(reply.headers.get('cache-control')).toBe('private, no-store')
  return reply
}

it('首次进入事件写失败时不留半份进度，恢复后重试及退出重登只计一次进入', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const outside = vi.fn(() => {
      throw new Error('In-process calls only')
    })
    vi.stubGlobal('fetch', outside)
    const owner = await signIn()
    const { tenantId, userId } = owner
    // Local sign-in is not production provisioning. Give this fixture identity
    // its own matching membership, leaving both wizard tables empty.
    await fixture.db.asSystem({ workflowKey: 'a3.fixture', runId: 'first-open' }, async (tx) => {
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,status)
         VALUES($1,'wizard-return','Sample workshop','示例工坊','SG','ONBOARDING')`,
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,$2,'Fixture Owner')", [userId, email])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
    })

    const snapshot = () =>
      fixture.db.asTenant({ tenantId, userId: null, actor: 'SYSTEM', readOnly: true }, async (tx) => {
        const sessions = await tx.query<{ id: string; version: string }>(
          `SELECT id,started_by,status,current_step,completed_steps,step_data,last_activity_at,xmin::text AS version
         FROM onboarding_session WHERE tenant_id=$1`,
          [tenantId],
        )
        const events = await tx.query(
          `SELECT id,session_id,actor_id,event,step,created_at,xmin::text AS version
         FROM onboarding_event WHERE tenant_id=$1`,
          [tenantId],
        )
        return { sessions: sessions.rows, events: events.rows }
      })

    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const empty = { sessions: [], events: [] }
    expect(await snapshot()).toStrictEqual(empty)
    // Only this isolated database rejects the second insert. The route and
    // transaction remain unmocked, including their actual failure handling.
    await fixture.admin.exec("ALTER TABLE onboarding_event ADD CONSTRAINT fixture_boot_retry CHECK (event <> 'STEP_ENTERED') NOT VALID")
    try {
      const failed = await openWizard(503)
      expect(await failed.json()).toStrictEqual({ code: 'external_unavailable' })
      expect(await snapshot()).toStrictEqual(empty)
    } finally {
      await fixture.admin.exec('ALTER TABLE onboarding_event DROP CONSTRAINT fixture_boot_retry')
    }

    // The client closes before reading the successful response. No returned
    // wizard ID, draft or progress is passed into the next request.
    const created = await openWizard(200)
    await created.body?.cancel()
    const saved = await snapshot()
    expect(saved.sessions).toMatchObject([
      {
        id: expect.any(String),
        started_by: userId,
        status: 'IN_PROGRESS',
        current_step: 'INDUSTRY',
        completed_steps: [],
        step_data: {},
        version: expect.any(String),
      },
    ])
    const row = saved.sessions[0]
    if (!row) throw new Error('Missing saved progress')
    expect(saved.events).toMatchObject([
      {
        session_id: row.id,
        actor_id: userId,
        event: 'STEP_ENTERED',
        step: 'INDUSTRY',
        version: row.version,
      },
    ])

    await expect(signOut()).rejects.toMatchObject({ path: '/login' })
    expect(await currentSession()).toBeNull()
    jar.clear()
    expect(await signIn()).toStrictEqual(owner)
    // A fresh application handle points to the same live PGlite database.
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const resumed = await openWizard(200)
    expect(await resumed.json()).toStrictEqual({
      session: { id: row.id, status: 'IN_PROGRESS', currentStep: 'INDUSTRY', completedSteps: [] },
    })
    expect(await snapshot()).toStrictEqual(saved)
    expect(outside).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
