// R-071(3): A6-05 reminder/escalation preferences must never become D2-05 first-response deadlines.
// In-process merchant routes and worker preview only. No dispatcher, mail or user login.
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { previewOverdueFirstResponses } from '@platform/db-repositories/inquiry-first-response-preview'
import { listMemberInquiryInboxInDb } from '@platform/db-repositories/inquiry-member-inbox'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET, POST } from '../src/app/api/notifications/inquiry-escalation/route'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const origin = 'https://merchant.example.test'
const endpoint = origin + '/api/notifications/inquiry-escalation'
const shops = [
  { label: 'default 120', stored: null, overdueCount: '1' },
  { label: 'custom 60', stored: 60, overdueCount: '2' },
].map((shop) => ({ ...shop, tenantId: randomUUID(), userId: randomUUID(), recent: randomUUID(), older: randomUUID() }))
let fixture: TestDb
let admin: Db
let worker: Db

beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  admin = createEntryDb(fixture.appDriver, 'admin')
  worker = createEntryDb(fixture.appDriver, 'worker')
  // A single transaction gives both pairs the same received_at. Only the older inquiry breaches 120 minutes.
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const { tenantId, userId, stored, recent, older } of shops) {
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0','ACTIVE')",
        [tenantId, 'timers-' + tenantId.slice(0, 12)],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId, userId + '@example.test'])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
      if (stored !== null) await tx.query('INSERT INTO inquiry_setting(tenant_id,first_response_target_minutes) VALUES ($1,$2)', [tenantId, stored])
      await tx.query(
        `INSERT INTO inquiry(id,tenant_id,channel,message,status,received_at) VALUES
        ($1,$3,'WEB_FORM','Sample size','NEW',now()-interval '75 minutes'),
        ($2,$3,'WEB_FORM','Packaging','NEW',now()-interval '150 minutes')`,
        [recent, older, tenantId],
      )
    }
  })
}, 120_000)
afterAll(async () => {
  await fixture?.close()
})

async function savedState(tenantId: string) {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const targets = await tx.query('SELECT first_response_target_minutes AS minutes, xmin::text AS version FROM inquiry_setting WHERE tenant_id=$1', [tenantId])
    const requests = await tx.query(
      'SELECT id,received_at::text AS received,first_replied_at AS replied,xmin::text AS version FROM inquiry WHERE tenant_id=$1 ORDER BY received_at DESC',
      [tenantId],
    )
    const audits = await tx.query(`SELECT id,actor_id FROM audit_log WHERE tenant_id=$1 AND action='notification.inquiry_escalation.update' ORDER BY id`, [
      tenantId,
    ])
    return { target: targets.rows, requests: requests.rows, audits: audits.rows }
  })
}

it.each(shops)(
  'changing A6 on both sides of the inbox ages preserves D2 with $label minutes',
  async ({ tenantId, userId, stored, overdueCount, recent, older }) => {
    currentSession.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(admin)
    const inbox = () => listMemberInquiryInboxInDb(admin, tenantId, userId)
    const before = await inbox()
    expect(before).toEqual([recent, older].map((id) => ({ id, channel: 'WEB_FORM', status: 'NEW', receivedAtIso: expect.any(String) })))
    const initial = await savedState(tenantId)
    expect(initial.target).toEqual(stored === null ? [] : [{ minutes: stored, version: expect.any(String) }])
    expect(initial.requests).toMatchObject([
      { id: recent, replied: null },
      { id: older, replied: null },
    ])

    const check = async (timers: { remindMinutes: number; escalateMinutes: number }, edits: number) => {
      const response = await GET(new Request(endpoint))
      expect(response.status).toBe(200)
      expect(await response.json()).toStrictEqual(timers)
      expect(await previewOverdueFirstResponses(worker, { tenantId })).toStrictEqual({ overdueCount })
      expect(await inbox()).toStrictEqual(before)
      const state = await savedState(tenantId)
      expect(state.target).toStrictEqual(initial.target)
      expect(state.requests).toStrictEqual(initial.requests)
      expect(state.audits).toEqual(Array.from({ length: edits }, () => ({ id: expect.any(String), actor_id: userId })))
      return state.audits
    }
    await check({ remindMinutes: 5, escalateMinutes: 30 }, 0)
    // Substituting either A6 timer for D2 would count both inquiries, then neither.
    const settings = [
      { remindMinutes: 15, escalateMinutes: 30 },
      { remindMinutes: 180, escalateMinutes: 240 },
    ]
    for (const [index, timers] of settings.entries()) {
      const save = async (changed: boolean) => {
        const response = await POST(
          new Request(endpoint, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(timers) }),
        )
        expect(response.status).toBe(200)
        expect(await response.json()).toStrictEqual({ changed })
        return check(timers, index + 1)
      }
      const afterEdit = await save(true)
      expect(await save(false)).toStrictEqual(afterEdit)
    }
  },
)
