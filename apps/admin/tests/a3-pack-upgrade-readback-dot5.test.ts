// A3-01/02 + B6-15. Real local route handlers with a synthetic owner session.
// Industry confirmation is a MEMBER repository call, not an HTTP or UI action.
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb } from '@platform/db/testing'
import { confirmOnboardingIndustry } from '@platform/db-repositories/onboarding-industry'
import { expect, it, vi } from 'vitest'
import { GET as upgradePreview } from '@/app/api/merchant/industry-pack/upgrade-preview/route'
import { GET as directory } from '@/app/api/merchant/industry-packs/route'
import { POST as openSession } from '@/app/api/onboarding/session/route'
import { requireSession } from '@/server/session'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { cookie, getDb } = vi.hoisted(() => ({ cookie: vi.fn(), getDb: vi.fn() }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: cookie }) }))
vi.mock('@/server/db', () => ({ getDb }))
const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: (value?: string) => (value ? auth.verifySession(value) : null),
}))

const origin = 'https://merchant.example.test'
const packCode = 'a3_fixture_lamps'
const firstDate = '2025-09-12T03:15:12.000Z'
const nextDate = '2025-10-01T08:17:20.000Z'

async function success(result: Promise<Response>) {
  const response = await result
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}
const preview = () => success(upgradePreview(new Request(origin + '/api/merchant/industry-pack/upgrade-preview')))
const open = () => success(openSession(new Request(origin + '/api/onboarding/session', { method: 'POST', headers: { origin } })))

it('keeps the industry chosen from the directory when the owner returns to MARKETS after a pack update', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const tenantId = randomUUID()
  const userId = randomUUID()
  const packId = randomUUID()
  const versionId = randomUUID()
  const successorId = randomUUID()
  const network = vi.fn(async () => {
    throw new Error('Only in-process handlers are expected')
  })
  vi.stubGlobal('fetch', network)
  try {
    // No initial pin, wizard session, or events. Only the first catalog version is published.
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES($1,'pack-readback','Fixture','示例','MY',NULL,NULL,'ONBOARDING')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES($1,'owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES($1,$2,'OWNER')", [tenantId, userId])
      await tx.query(`INSERT INTO industry_pack(id,code,names) VALUES($1,$2,'{"en":"Sample lamps","zh-CN":"示例灯具"}')`, [packId, packCode])
      await tx.query(
        `INSERT INTO pack_version(id,pack_id,version,based_on_version_id,changelog)
        VALUES ($1,$2,'1.0',NULL,'{"en":"First"}'),($3,$2,'1.1',$1,'{"en":"Next"}')`,
        [versionId, packId, successorId],
      )
      for (const [id, codes] of [
        [versionId, ['pendant', 'table_lamp']],
        [successorId, ['pendant', 'wall_lamp', 'floor_lamp']],
      ] as const) {
        for (const code of codes)
          await tx.query('INSERT INTO pack_category(pack_version_id,code,names) VALUES($1,$2,$3::jsonb)', [
            id,
            code,
            JSON.stringify({ en: code, 'zh-CN': '示例 ' + code }),
          ])
      }
      await tx.query("UPDATE pack_version SET status='PUBLISHED',published_at=$2 WHERE id=$1", [versionId, firstDate])
    })
    const enter = async () => {
      const local = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
      cookie.mockImplementation((name: string) => (name === 'admin_session' ? { value: local.tokenHash } : undefined))
      const db = createEntryDb(fixture.appDriver, 'admin')
      getDb.mockResolvedValue(db)
      const member = await requireSession()
      expect(member).toStrictEqual({ tenantId, userId })
      return {
        sessionId: local.sessionId,
        confirm: (input: Parameters<typeof confirmOnboardingIndustry>[1]) =>
          db.asTenant({ ...member, actor: 'MEMBER' }, (tx) => confirmOnboardingIndustry(tx, input)),
      }
    }
    const checkpoint = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const tenant = await tx.query('SELECT industry_pack,industry_pack_version,xmin::text AS stamp FROM tenant WHERE id=$1', [tenantId])
        const sessions = await tx.query(
          `SELECT id,industry_pack,industry_pack_version,step_data,current_step,completed_steps,last_activity_at::text AS activity,xmin::text AS stamp
           FROM onboarding_session WHERE tenant_id=$1`,
          [tenantId],
        )
        const events = await tx.query('SELECT id,actor_id,session_id,event,step,xmin::text AS stamp FROM onboarding_event WHERE tenant_id=$1 ORDER BY id', [
          tenantId,
        ])
        return { tenant: tenant.rows, sessions: sessions.rows, events: events.rows }
      })

    const original = await enter()
    const options = (await success(directory(new Request(origin + '/api/merchant/industry-packs?limit=100')))) as {
      packs: { code: string; names: { en: string } }[]
    }
    const selected = options.packs.find((pack) => pack.names.en === 'Sample lamps')
    if (!selected) throw new Error('Published fixture not available in the onboarding directory')
    expect(selected).toStrictEqual({ code: packCode, names: { en: 'Sample lamps', 'zh-CN': '示例灯具' } })
    expect(await preview()).toStrictEqual({ pinned: null, candidates: [], hasMore: false })
    const initial = (await open()) as { session: { id: string } }
    expect(initial).toStrictEqual({ session: { id: expect.any(String), status: 'IN_PROGRESS', currentStep: 'INDUSTRY', completedSteps: [] } })
    const sessionId = initial.session.id
    const choice = { sessionId, industryCode: selected.code, businessType: 'manufacturer' }
    expect(await original.confirm(choice)).toBe(true)
    const pinned = { packCode, version: '1.0', status: 'PUBLISHED', publishedAt: firstDate }
    expect(await preview()).toStrictEqual({ pinned, candidates: [], hasMore: false })
    const saved = await checkpoint()
    const binding = { industry_pack: packCode, industry_pack_version: '1.0' }
    expect(saved.tenant).toMatchObject([binding])
    expect(saved.sessions).toMatchObject([
      { ...binding, id: sessionId, current_step: 'MARKETS', completed_steps: ['INDUSTRY'], step_data: { INDUSTRY: { businessType: choice.businessType } } },
    ])
    const actor = { actor_id: userId, session_id: sessionId }
    expect(saved.events).toHaveLength(3)
    for (const [event, step] of [
      ['STEP_ENTERED', 'INDUSTRY'],
      ['STEP_COMPLETED', 'INDUSTRY'],
      ['STEP_ENTERED', 'MARKETS'],
    ]) {
      expect(saved.events).toContainEqual(expect.objectContaining({ ...actor, event, step }))
    }

    // The platform fixture publishes a successor; the merchant has not opted in.
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE pack_version SET status='PUBLISHED',published_at=$2 WHERE id=$1", [successorId, nextDate])
    })
    const returning = await enter()
    expect(returning.sessionId).not.toBe(original.sessionId)
    const resumed = { session: { id: sessionId, status: 'IN_PROGRESS', currentStep: 'MARKETS', completedSteps: ['INDUSTRY'] } }
    const diff = { pinned, candidates: [{ version: '1.1', publishedAt: nextDate, addedCategoryCount: '2', removedCategoryCount: '1' }], hasMore: false }
    expect(await open()).toStrictEqual(resumed)
    expect(await preview()).toStrictEqual(diff)
    expect(await returning.confirm(choice)).toBe(false)
    expect(await open()).toStrictEqual(resumed)
    expect(await preview()).toStrictEqual(diff)
    expect(await checkpoint()).toStrictEqual(saved)
    expect(network).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
    await fixture.close()
  }
}, 120_000)
