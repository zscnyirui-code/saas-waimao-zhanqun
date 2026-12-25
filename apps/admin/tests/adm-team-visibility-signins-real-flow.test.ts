// A2-06: the figures built from inquiries count only what a sales member may see. A2-09: the owner's audit log lists each
// member's sign-ins beside their actions. Real migrations, `admin` database entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as EVENTS } from '@/app/api/audit/events/route'
import { POST as ASSIGN } from '@/app/api/merchant/inquiries/[inquiryId]/assign/route'
import { readOverviewFigures, readResponseTimes } from '@/server/analytics-measurements'
import { loadD6ShowsOperationsWorkspace } from '@/server/d6-f7-operations-pg'
import { readWeeklyTodos } from '@/server/weekly-todos'

const id = (n: number) => `46000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const A = { tenant: id(1), owner: id(11), sales: id(12), other: id(13), open: id(33) }
const B = { tenant: id(2), owner: id(15) }
const as = (userId: string, tenantId = A.tenant) => ({ tenantId, userId }) as never

describe('sales visibility in figures and member sign-ins', () => {
  let tdb: TestDb
  const figures = async (userId: string, tenantId = A.tenant) => ({
    overview: (await readOverviewFigures(as(userId, tenantId)))['90d'].inquiries,
    response: (await readResponseTimes(as(userId, tenantId)))?.reduce((n, b) => n + b.inquiries, 0),
    unanswered: (await readWeeklyTodos(as(userId, tenantId))).find((t) => t.key === 'unanswered')?.count,
  })
  const events = async (userId: string, tenantId = A.tenant, query = '') => {
    ctx.session = { tenantId, userId }
    const res = await EVENTS(new Request(`https://admin.neutral-host.test/api/audit/events${query}`))
    const body = (await res.json()) as { events?: { action: string; actorId: string; ipAddress: string | null }[] }
    return { status: res.status, rows: (body.events ?? []).map((e) => `${e.action} ${e.actorId} ${e.ipAddress}`).sort() }
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, status, sales_sees_own_inquiries_only) VALUES
        ('${A.tenant}', 'vis-a', 'A', '甲', 'CN', 'ONBOARDING', true), ('${B.tenant}', 'vis-b', 'B', '乙', 'CN', 'ONBOARDING', true);
      INSERT INTO user_account (id, email, display_name) VALUES ('${A.owner}', 'o@a.example', 'O'), ('${A.sales}', 's@a.example', 'S'),
        ('${A.other}', 'x@a.example', 'X'), ('${B.owner}', 'o@b.example', 'O');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${A.tenant}', '${A.owner}', 'OWNER', 'ACTIVE'),
        ('${A.tenant}', '${A.sales}', 'SALES', 'ACTIVE'), ('${A.tenant}', '${A.other}', 'SALES', 'ACTIVE'), ('${B.tenant}', '${B.owner}', 'OWNER', 'ACTIVE');
      INSERT INTO inquiry (id, tenant_id, channel, message, assignee_id) VALUES ('${id(31)}', '${A.tenant}', 'MANUAL', 'mine', '${A.sales}'),
        ('${id(32)}', '${A.tenant}', 'MANUAL', 'theirs', '${A.other}'), ('${A.open}', '${A.tenant}', 'MANUAL', 'open', NULL),
        ('${id(34)}', '${B.tenant}', 'MANUAL', 'b', NULL);
      INSERT INTO trade_show_event (tenant_id, show_name, city_country, booth_no, checkin_slug) VALUES ('${A.tenant}', 'Fair', 'Hannover, DE', 'B1', 'fair');
      UPDATE inquiry SET utm = '{"campaign":"fair"}' WHERE tenant_id = '${A.tenant}';
      INSERT INTO login_event (user_id, event, method, app, ip) VALUES ('${A.sales}', 'LOGIN', 'EMAIL_CODE', 'ADMIN', '203.0.113.7'),
        ('${A.sales}', 'CODE_SENT', 'EMAIL_CODE', 'ADMIN', NULL), ('${B.owner}', 'LOGIN', 'EMAIL_CODE', 'ADMIN', '203.0.113.9');
      COMMIT`)
  }, 120_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb.close()
  })

  it('counts only assigned inquiries for a sales member and everything for the owner', async () => {
    expect(await figures(A.sales)).toEqual({ overview: 1, response: 1, unanswered: 1 })
    expect(await figures(A.owner)).toEqual({ overview: 3, response: 3, unanswered: 3 })
    expect(await figures(B.owner, B.tenant)).toEqual({ overview: 1, response: 1, unanswered: 1 })
  })

  it('counts only assigned booth inquiries for a sales member', async () => {
    const booth = async (userId: string) => (await loadD6ShowsOperationsWorkspace(as(userId))).shows.map((show) => show.boothInquiriesCount)
    expect(await booth(A.sales)).toEqual([1])
    expect(await booth(A.owner)).toEqual([3])
  })

  it('shows each workspace its own members sign-ins, and refuses a sales member', async () => {
    expect((await events(A.owner)).rows).toEqual([`auth.login ${A.sales} 203.0.113.7`])
    expect((await events(B.owner, B.tenant)).rows).toEqual([`auth.login ${B.owner} 203.0.113.9`])
    expect((await events(A.owner, A.tenant, '?category=AUTH&actor=s')).rows).toEqual([`auth.login ${A.sales} 203.0.113.7`])
    expect((await events(A.owner, A.tenant, '?category=MEMBER')).rows).toEqual([])
    expect((await events(A.sales)).status).toBe(403)
  })

  it('lets a sales member claim an unassigned inquiry only while the switch is off', async () => {
    const sql = <T>(text: string) =>
      tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T>(text)).rows
      })
    const claim = async (userId: string, tenantId = A.tenant) => {
      ctx.session = { tenantId, userId }
      const origin = 'https://admin.neutral-host.test'
      const request = new Request(`${origin}/api/x`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' })
      return (await ASSIGN(request, { params: Promise.resolve({ inquiryId: A.open }) })).status
    }
    const assignee = async () => (await sql<{ a: string | null }>(`SELECT assignee_id AS a FROM inquiry WHERE id = '${A.open}'`))[0]?.a

    expect([await claim(A.sales), await claim(B.owner, B.tenant), await assignee()]).toEqual([404, 404, null])
    await sql(`UPDATE tenant SET sales_sees_own_inquiries_only = false WHERE id = '${A.tenant}'`)
    expect([await claim(A.sales), await assignee()]).toEqual([200, A.sales])
  })
})
