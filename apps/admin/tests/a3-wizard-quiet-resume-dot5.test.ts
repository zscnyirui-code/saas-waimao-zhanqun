// A3-01/02/14 × A6-04. The test composes three real admin handlers, not wizard UI.
// A saved preview, progress, membership and request identity are fixtures; no step completion is simulated by the preference endpoint.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as effective } from '../src/app/api/notifications/preferences/effective/route'
import { POST as quietHours } from '../src/app/api/notifications/quiet-hours/route'
import { POST as openWizard } from '../src/app/api/onboarding/session/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://admin.example.test'
const tenantId = randomUUID()
const owner = randomUUID()
const editor = randomUUID()
const completedSteps = ['INDUSTRY', 'MARKETS', 'MATERIALS', 'LAYOUT_PARSE', 'ESTIMATE_TOPUP', 'FACTS', 'STYLE', 'PREVIEW']
const checkpoint = { id: randomUUID(), status: 'IN_PROGRESS', currentStep: 'NOTIFICATIONS', completedSteps }
const preview = { revision: 'catalogue-v2', locale: 'en' }
const inherited = { quietStartMinute: 1335, quietEndMinute: 405 }
const ownerPref = { ...inherited, channels: ['EMAIL'], digest: true, timeZone: 'Asia/Singapore' }
const editorPref = { ...inherited, channels: ['WEB_PUSH'], digest: false, timeZone: 'Asia/Kathmandu' }
const customized = { ...editorPref, quietStartMinute: 1380, quietEndMinute: 420 }

async function seed(fixture: TestDb) {
  await fixture.db.asSystem({ workflowKey: 'a3.fixture', runId: 'quiet-hours' }, async (tx) => {
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
      VALUES ($1,'wizard-quiet','Fixture','示例','SG','lighting','1.0','ONBOARDING')`,
      [tenantId],
    )
    await tx.query(
      `INSERT INTO user_account(id,email,display_name,time_zone)
      VALUES ($1,'owner@example.test','Owner','Asia/Singapore'),($2,'editor@example.test','Editor','Asia/Kathmandu')`,
      [owner, editor],
    )
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER'),($1,$3,'EDITOR')", [tenantId, owner, editor])
    await tx.query(
      `INSERT INTO onboarding_session(id,tenant_id,started_by,current_step,completed_steps,step_data,site_locales)
      VALUES ($1,$2,$3,'NOTIFICATIONS',$4::text[],$5::jsonb,ARRAY['en'])`,
      [checkpoint.id, tenantId, owner, completedSteps, JSON.stringify({ PREVIEW: preview })],
    )
    await tx.query(
      `INSERT INTO onboarding_event(tenant_id,session_id,event,step,actor_id,payload)
      VALUES ($1,$2,'FIRST_PREVIEW',NULL,NULL,$4::jsonb),
             ($1,$2,'STEP_COMPLETED','PREVIEW',$3,'{}'),
             ($1,$2,'STEP_ENTERED','NOTIFICATIONS',$3,'{}')`,
      [tenantId, checkpoint.id, owner, JSON.stringify(preview)],
    )
    await tx.query(
      `INSERT INTO notification_pref(tenant_id,user_id,event_type,channels,digest,quiet_start_minute,quiet_end_minute)
      VALUES ($1,NULL,'*',ARRAY['EMAIL'],true,1335,405),($1,$2,'inquiry.received',ARRAY['WEB_PUSH'],false,NULL,NULL)`,
      [tenantId, editor],
    )
  })
}

async function snapshot(fixture: TestDb) {
  return fixture.db.asTenant({ tenantId, userId: null, actor: 'SYSTEM', readOnly: true }, async (tx) => {
    const sessions = await tx.query(
      `SELECT id,started_by,step_data,completed_steps,current_step,site_locales,last_activity_at,xmin::text AS version
      FROM onboarding_session WHERE tenant_id=$1`,
      [tenantId],
    )
    const events = await tx.query(
      `SELECT id,session_id,event,step,actor_id,payload,created_at,xmin::text AS version
      FROM onboarding_event WHERE tenant_id=$1 ORDER BY event,id`,
      [tenantId],
    )
    return { sessions: sessions.rows, events: events.rows }
  })
}

async function check(response: Response, expected: unknown) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toStrictEqual(expected)
}

it('resumes the shared notification step without sharing personal overnight quiet hours or rewriting the first preview', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Only in-process requests'))
  try {
    await seed(fixture)
    const saved = await snapshot(fixture)
    expect(saved.sessions).toMatchObject([
      { id: checkpoint.id, started_by: owner, step_data: { PREVIEW: preview }, completed_steps: completedSteps, version: expect.any(String) },
    ])
    expect(saved.events).toMatchObject([
      { session_id: checkpoint.id, event: 'FIRST_PREVIEW', payload: preview },
      { session_id: checkpoint.id, event: 'STEP_COMPLETED', step: 'PREVIEW' },
      { session_id: checkpoint.id, event: 'STEP_ENTERED', step: 'NOTIFICATIONS' },
    ])

    async function resume(userId: string, preference: typeof editorPref) {
      // Recreate the app DB handle and request identity; the migrated database itself stays alive.
      currentSession.mockResolvedValue({ tenantId, userId })
      getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
      await check(await openWizard(new Request(origin + '/api/onboarding/session', { method: 'POST', headers: { origin } })), { session: checkpoint })
      await check(await effective(new Request(origin + '/api/notifications/preferences/effective?eventType=inquiry.received')), { preference })
      expect(await snapshot(fixture)).toStrictEqual(saved)
    }

    async function save(pair: { startHour: number | null; endHour: number | null }, expectedChanges: number) {
      const req = new Request(origin + '/api/notifications/quiet-hours', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify(pair),
      })
      await check(await quietHours(req), pair)
      expect(await snapshot(fixture)).toStrictEqual(saved)
      await fixture.db.asTenant({ tenantId, userId: null, actor: 'SYSTEM', readOnly: true }, async (tx) => {
        const audits = await tx.query(
          `SELECT actor_type,actor_id,target_type FROM audit_log
          WHERE tenant_id=$1 AND action='notification.quiet_hours_updated'`,
          [tenantId],
        )
        expect(audits.rows).toEqual(Array.from({ length: expectedChanges }, () => ({ actor_type: 'USER', actor_id: editor, target_type: 'notification_pref' })))
        const effects = await tx.query(
          `SELECT (SELECT count(*)::int FROM notification WHERE tenant_id=$1) AS notices,
          (SELECT count(*)::int FROM notification_delivery WHERE tenant_id=$1) AS deliveries`,
          [tenantId],
        )
        expect(effects.rows).toEqual([{ notices: 0, deliveries: 0 }])
      })
    }

    const set = { startHour: 23, endHour: 7 }
    const clear = { startHour: null, endHour: null }
    await resume(editor, editorPref)
    await save(set, 1)
    await resume(owner, ownerPref)
    await resume(editor, customized)
    await save(set, 1)
    await resume(editor, customized)
    await save(clear, 2)
    await resume(owner, ownerPref)
    await resume(editor, editorPref)
    await save(clear, 2)
    await resume(editor, editorPref)
    expect(network).not.toHaveBeenCalled()
  } finally {
    network.mockRestore()
    await fixture.close()
  }
}, 120_000)
