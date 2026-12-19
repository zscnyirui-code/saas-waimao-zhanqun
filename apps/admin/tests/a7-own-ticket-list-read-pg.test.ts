// Wave 4 Track-1 P1 A7-OWN-TICKET-LIST-READ-PG 独立 PostgreSQL / PGlite 验收测试（J2-03）：
// 覆盖 GET /api/support/tickets：
//   1) 未登录 401 unauthenticated、携带任何查询串 400 invalid_input（且不触库）、停用成员或已关闭租户 403 forbidden；
//   2) 仅返回当前登录成员本人在当前租户、source = 'ADMIN' 且 category IN ('GENERAL', 'SITE') 的工单列表，
//      按 created_at DESC, id DESC 排序（最多 50 条），严格排除同租户同事工单、他租户工单、ACCOUNT_RECOVERY / BILLING_DISPUTE / DATA_SUBJECT_REQUEST 及非 ADMIN 来源工单；
//   3) 每项严格只含 { id, status, firstResponseDueAt, firstRespondedAt } 四键，绝不泄露 subject / body / context / assigneeId / openedBy / tenantId，
//      响应头带 Cache-Control: private, no-store。

import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET } from '../src/app/api/support/tickets/route'

const { currentSession, getDb } = vi.hoisted(() => ({
  currentSession: vi.fn(),
  getDb: vi.fn(),
}))

vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const uid = (n: number) => `a7021000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const TENANT_CLOSED = uid(3)

const MEMBER_A1 = uid(11)
const MEMBER_A2 = uid(12)
const MEMBER_SUSPENDED = uid(13)
const MEMBER_CLOSED_OWNER = uid(14)

const TICKET_OWN_OLDER = uid(101)
const TICKET_OWN_NEWER = uid(102)
const TICKET_COLLEAGUE = uid(103)
const TICKET_OTHER_TENANT = uid(104)
const TICKET_RECOVERY = uid(105)
const TICKET_BILLING = uid(106)
const TICKET_DSAR = uid(107)
const TICKET_WIZARD_SRC = uid(108)
const TICKET_STAFF_SRC = uid(109)

const listTickets = (query = '') => GET(new Request(`https://merchant.example.test/api/support/tickets${query}`, { method: 'GET' }))

describe('A7-OWN-TICKET-LIST-READ-PG · GET /api/support/tickets 本人已提交工单只读列表真库验收', () => {
  let fx: TestDb
  let adminDb: Db

  beforeAll(async () => {
    fx = await createTestDb({ files: loadMigrations() })
    adminDb = createEntryDb(fx.appDriver, 'admin')

    await fx.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'a7-list-alpha', 'Alpha Support Co.', '阿尔法支持', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'a7-list-bravo', 'Bravo Support Co.', '布拉沃支持', 'SG', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_CLOSED}', 'a7-list-closed', 'Closed Co.', '已关闭商户', 'SG', 'lighting', '1.0', 'CLOSED');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${MEMBER_A1}', 'a1@a7-list.example', 'Member A1'),
        ('${MEMBER_A2}', 'a2@a7-list.example', 'Member A2'),
        ('${MEMBER_SUSPENDED}', 'susp@a7-list.example', 'Suspended Member'),
        ('${MEMBER_CLOSED_OWNER}', 'closed@a7-list.example', 'Closed Owner');
      INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES
        ('${TENANT_A}', '${MEMBER_A1}', 'SALES', 'ACTIVE', NULL),
        ('${TENANT_B}', '${MEMBER_A1}', 'SALES', 'ACTIVE', NULL),
        ('${TENANT_A}', '${MEMBER_A2}', 'OWNER', 'ACTIVE', NULL),
        ('${TENANT_A}', '${MEMBER_SUSPENDED}', 'EDITOR', 'SUSPENDED', now()),
        ('${TENANT_CLOSED}', '${MEMBER_CLOSED_OWNER}', 'OWNER', 'ACTIVE', NULL);

      INSERT INTO ticket (
        id, tenant_id, category, source, opened_by, subject, status,
        first_response_due_at, first_responded_at, context, assignee_id, created_at
      ) VALUES
        ('${TICKET_OWN_OLDER}', '${TENANT_A}', 'GENERAL', 'ADMIN', '${MEMBER_A1}', 'Sensitive subject older', 'OPEN',
         '2026-12-20 10:00:00+00', NULL, '{"secretToken":"do-not-leak"}', NULL, '2026-12-18 08:00:00+00'),
        ('${TICKET_OWN_NEWER}', '${TENANT_A}', 'SITE', 'ADMIN', '${MEMBER_A1}', 'Sensitive subject newer', 'WAITING_CUSTOMER',
         '2026-12-20 15:00:00+03', '2026-12-19 09:30:00+00', '{"internalNote":"private"}', '${MEMBER_A2}', '2026-12-19 08:00:00+00'),
        ('${TICKET_COLLEAGUE}', '${TENANT_A}', 'GENERAL', 'ADMIN', '${MEMBER_A2}', 'Colleague ticket', 'OPEN',
         NULL, NULL, '{}', NULL, '2026-12-19 09:00:00+00'),
        ('${TICKET_OTHER_TENANT}', '${TENANT_B}', 'GENERAL', 'ADMIN', '${MEMBER_A1}', 'Other tenant ticket', 'OPEN',
         NULL, NULL, '{}', NULL, '2026-12-19 09:15:00+00'),
        ('${TICKET_RECOVERY}', '${TENANT_A}', 'ACCOUNT_RECOVERY', 'ADMIN', '${MEMBER_A1}', 'Account recovery appeal', 'OPEN',
         NULL, NULL, '{}', NULL, '2026-12-19 09:20:00+00'),
        ('${TICKET_BILLING}', '${TENANT_A}', 'BILLING_DISPUTE', 'ADMIN', '${MEMBER_A1}', 'Billing dispute', 'OPEN',
         NULL, NULL, '{}', NULL, '2026-12-19 09:25:00+00'),
        ('${TICKET_DSAR}', '${TENANT_A}', 'DATA_SUBJECT_REQUEST', 'ADMIN', '${MEMBER_A1}', 'DSAR ticket', 'OPEN',
         NULL, NULL, '{}', NULL, '2026-12-19 09:28:00+00'),
        ('${TICKET_WIZARD_SRC}', '${TENANT_A}', 'SITE', 'WIZARD', '${MEMBER_A1}', 'Wizard ticket', 'OPEN',
         NULL, NULL, '{}', NULL, '2026-12-19 09:30:00+00'),
        ('${TICKET_STAFF_SRC}', '${TENANT_A}', 'GENERAL', 'STAFF', NULL, 'Staff ticket', 'OPEN',
         NULL, NULL, '{}', NULL, '2026-12-19 09:35:00+00');
      RESET ROLE;
    `)
  }, 180_000)

  afterAll(async () => {
    await fx?.close()
  })

  beforeEach(() => {
    currentSession.mockReset().mockResolvedValue({ tenantId: TENANT_A, userId: MEMBER_A1 })
    getDb.mockReset().mockResolvedValue(adminDb)
  })

  it('1. 仅返回本人本租户 ADMIN 来源 GENERAL/SITE 工单，按 created_at DESC 排序，且每条严格只含 4 个安全字段', async () => {
    const res = await listTickets()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')

    const body = (await res.json()) as {
      items: Array<Record<string, unknown>>
    }
    expect(body.items).toEqual([
      {
        id: TICKET_OWN_NEWER,
        status: 'WAITING_CUSTOMER',
        firstResponseDueAt: '2026-12-20T12:00:00.000Z',
        firstRespondedAt: '2026-12-19T09:30:00.000Z',
      },
      {
        id: TICKET_OWN_OLDER,
        status: 'OPEN',
        firstResponseDueAt: '2026-12-20T10:00:00.000Z',
        firstRespondedAt: null,
      },
    ])

    for (const item of body.items) {
      expect(Object.keys(item).sort()).toEqual(['firstRespondedAt', 'firstResponseDueAt', 'id', 'status'])
    }
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain('Sensitive subject')
    expect(serialized).not.toContain('do-not-leak')
    expect(serialized).not.toContain(MEMBER_A2)
    expect(serialized).not.toContain(TENANT_A)
  })

  it('2. 跨租户与同租户跨成员严格隔离：切到 TENANT_B 或 MEMBER_A2 只看到各自归属的工单', async () => {
    currentSession.mockResolvedValue({ tenantId: TENANT_B, userId: MEMBER_A1 })
    const resB = await listTickets()
    expect(resB.status).toBe(200)
    expect(await resB.json()).toEqual({
      items: [
        {
          id: TICKET_OTHER_TENANT,
          status: 'OPEN',
          firstResponseDueAt: null,
          firstRespondedAt: null,
        },
      ],
    })

    currentSession.mockResolvedValue({ tenantId: TENANT_A, userId: MEMBER_A2 })
    const resColleague = await listTickets()
    expect(resColleague.status).toBe(200)
    expect(await resColleague.json()).toEqual({
      items: [
        {
          id: TICKET_COLLEAGUE,
          status: 'OPEN',
          firstResponseDueAt: null,
          firstRespondedAt: null,
        },
      ],
    })
  })

  it('3. 鉴权与入参门禁：未登录 401，带查询参数 400（不触库），停用成员与已关闭租户 403', async () => {
    currentSession.mockResolvedValueOnce(null)
    const unauth = await listTickets()
    expect(unauth.status).toBe(401)
    expect(await unauth.json()).toEqual({ code: 'unauthenticated' })

    const withQuery = await listTickets(`?userId=${MEMBER_A2}&tenantId=${TENANT_B}`)
    expect(withQuery.status).toBe(400)
    expect(await withQuery.json()).toEqual({ code: 'invalid_input' })
    expect(getDb).not.toHaveBeenCalled()

    currentSession.mockResolvedValueOnce({ tenantId: TENANT_A, userId: MEMBER_SUSPENDED })
    const suspendedRes = await listTickets()
    expect(suspendedRes.status).toBe(403)
    expect(await suspendedRes.json()).toEqual({ code: 'forbidden' })

    currentSession.mockResolvedValueOnce({ tenantId: TENANT_CLOSED, userId: MEMBER_CLOSED_OWNER })
    const closedTenantRes = await listTickets()
    expect(closedTenantRes.status).toBe(403)
    expect(await closedTenantRes.json()).toEqual({ code: 'forbidden' })
  })
})
