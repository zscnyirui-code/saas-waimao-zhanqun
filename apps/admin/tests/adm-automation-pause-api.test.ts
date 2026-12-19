// ADM-AUTOMATION-PAUSE-API（P1 · 自动化一键暂停读写接口 GET/PUT /api/automation/pause）：
// 在真实 PGlite 迁移 + app_user 受限连接（DB_ENTRY=admin）下验证：
//   1. 未登录 GET/PUT 返回 401（private, no-store）
//   2. GET 读取当前暂停状态（默认未暂停、含角色/canManage/queueCounts）
//   3. PUT 开启/恢复一键暂停（校验同源 Origin、415 Content-Type、非法 JSON/缺失必填字段/非法 scope/越权 tenantId 400）
//   4. 幂等持久化读写回显与 audit_log 审计去重（重复暂停/重复恢复不产生重复行或重复审计）
//   5. 权限门禁：VIEWER 只读可 GET（canManage: false），PUT 返回 403 且零副作用
//   6. 租户隔离：租户 A 与租户 B 互不串读、互不串改
//   7. 平台级暂停保护：平台按下的暂停（paused_by_type='PLATFORM'）商户不可恢复（409 conflict）
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as getPauseRoute, PUT as putPauseRoute } from '../src/app/api/automation/pause/route'
import type { AdminSession } from '../src/server/session'

const { sessionRef, getDb } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDb: vi.fn(),
}))

vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))

const ORIGIN = 'https://admin.example.test'

const TENANT_A = 'aa220000-0000-4000-8000-000000000001'
const OWNER_A = 'aa220000-0000-4000-8000-000000000011'
const VIEWER_A = 'aa220000-0000-4000-8000-000000000012'

const TENANT_B = 'bb220000-0000-4000-8000-000000000001'
const OWNER_B = 'bb220000-0000-4000-8000-000000000011'

function putReq(body: unknown, opts?: { origin?: string | null; contentType?: string; path?: string; rawBody?: string }): Request {
  const headers = new Headers()
  const originVal = opts && 'origin' in opts ? opts.origin : ORIGIN
  if (originVal !== null && originVal !== undefined) headers.set('Origin', originVal)
  headers.set('Content-Type', opts?.contentType ?? 'application/json')
  const payload = opts?.rawBody !== undefined ? opts.rawBody : body === undefined ? undefined : JSON.stringify(body)
  return new Request(`${ORIGIN}${opts?.path ?? '/api/automation/pause'}`, {
    method: 'PUT',
    headers,
    body: payload,
  })
}

describe('ADM-AUTOMATION-PAUSE-API · GET/PUT /api/automation/pause', () => {
  let fixture: TestDb
  let db: Db

  function asMember(tenantId: string, userId: string): AdminSession {
    const next = { tenantId, userId }
    sessionRef.current = next
    return next
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    db = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(db)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'pause-alpha', 'Alpha Lighting Co.', '阿尔法照明', 'CN', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'pause-beta', 'Beta Pumps AB', '贝塔泵业', 'SE', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES
           ($1::uuid, 'owner@pause-alpha.test', 'Alpha Owner'),
           ($2::uuid, 'viewer@pause-alpha.test', 'Alpha Viewer'),
           ($3::uuid, 'owner@pause-beta.test', 'Beta Owner')`,
        [OWNER_A, VIEWER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES
           ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
           ($1::uuid, $3::uuid, 'VIEWER', 'ACTIVE'),
           ($4::uuid, $5::uuid, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, VIEWER_A, TENANT_B, OWNER_B],
      )
    })
  }, 120000)

  afterAll(async () => {
    await fixture?.close()
  })

  beforeEach(async () => {
    sessionRef.current = null
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('DELETE FROM automation_switch WHERE tenant_id IN ($1::uuid, $2::uuid)', [TENANT_A, TENANT_B])
      await tx.query('DELETE FROM platform_automation_switch')
    })
  })

  it('未登录时 GET 与 PUT 均返回 401 且带 no-store 头', async () => {
    const getRes = await getPauseRoute()
    expect(getRes.status).toBe(401)
    expect(getRes.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await getRes.json()).toMatchObject({ code: 'unauthenticated' })

    const putRes = await putPauseRoute(putReq({ paused: true }))
    expect(putRes.status).toBe(401)
    expect(putRes.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await putRes.json()).toMatchObject({ code: 'unauthenticated' })
  })

  it('初始 GET 返回未暂停状态，并包含角色与 canManage 信息', async () => {
    asMember(TENANT_A, OWNER_A)
    const res = await getPauseRoute()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    const data = await res.json()
    expect(data).toMatchObject({
      paused: false,
      scope: null,
      activeScope: null,
      dbScope: null,
      pausedBy: null,
      tenantPaused: false,
      platformPaused: false,
      role: 'owner',
      canManage: true,
      switches: [],
    })
    expect(data.queueCounts).toMatchObject({
      socialPendingCount: 0,
      followUpScheduledCount: 0,
      weeklyReportScheduledCount: 0,
      withdrawnDuringPauseCount: 0,
    })
  })

  it('PUT 拒绝跨站 Origin、非 JSON、查询参数、非法 JSON、缺少必填字段、非法 scope 与越权 tenantId', async () => {
    asMember(TENANT_A, OWNER_A)

    expect((await putPauseRoute(putReq({ paused: true }, { origin: 'https://evil.example' }))).status).toBe(403)
    expect((await putPauseRoute(putReq({ paused: true }, { origin: null }))).status).toBe(403)
    expect((await putPauseRoute(putReq({ paused: true }, { contentType: 'text/plain' }))).status).toBe(415)
    expect((await putPauseRoute(putReq({ paused: true }, { path: '/api/automation/pause?foo=1' }))).status).toBe(400)
    expect((await putPauseRoute(putReq(undefined, { rawBody: '{not json' }))).status).toBe(400)
    expect((await putPauseRoute(putReq(undefined, { rawBody: '' }))).status).toBe(400)
    expect((await putPauseRoute(putReq({}))).status).toBe(400)
    expect((await putPauseRoute(putReq({ paused: 'yes' }))).status).toBe(400)
    expect((await putPauseRoute(putReq({ paused: true, scope: 'invalid_scope' }))).status).toBe(400)
    expect((await putPauseRoute(putReq({ paused: true, tenantId: TENANT_B }))).status).toBe(400)
    expect((await putPauseRoute(putReq(undefined, { rawBody: '{"paused":true,"__proto__":{"polluted":true}}' }))).status).toBe(400)
  })

  it('VIEWER 可只读 GET（canManage: false），但 PUT 返回 403 且不落库', async () => {
    asMember(TENANT_A, VIEWER_A)
    const getRes = await getPauseRoute()
    expect(getRes.status).toBe(200)
    expect(await getRes.json()).toMatchObject({ paused: false, role: 'viewer', canManage: false })

    const putRes = await putPauseRoute(putReq({ paused: true, scope: 'all_automation' }))
    expect(putRes.status).toBe(403)
    expect(await putRes.json()).toMatchObject({ code: 'forbidden' })

    const after = await (await getPauseRoute()).json()
    expect(after.paused).toBe(false)
  })

  it('PUT 开启/恢复一键暂停：真实落库、幂等重复提交、写回显与审计去重', async () => {
    asMember(TENANT_A, OWNER_A)

    const pauseRes1 = await putPauseRoute(putReq({ paused: true, scope: 'all_automation', reason: '排查社媒文案', idempotencyKey: 'ks-pause-1' }))
    expect(pauseRes1.status).toBe(200)
    expect(pauseRes1.headers.get('Cache-Control')).toBe('private, no-store')
    const paused1 = await pauseRes1.json()
    expect(paused1).toMatchObject({
      paused: true,
      scope: 'all_automation',
      activeScope: 'all_automation',
      dbScope: 'ALL',
      pausedBy: 'TENANT',
      tenantPaused: true,
      platformPaused: false,
      reason: '排查社媒文案',
    })
    expect(typeof paused1.receiptId).toBe('string')
    expect(typeof paused1.pausedAt).toBe('string')

    // 幂等重复开启：返回相同 receiptId，不重复插行、不重复写审计
    const pauseRes2 = await putPauseRoute(putReq({ paused: true, scope: 'all_automation', reason: '重复提交' }))
    expect(pauseRes2.status).toBe(200)
    const paused2 = await pauseRes2.json()
    expect(paused2.receiptId).toBe(paused1.receiptId)

    const readBack = await (await getPauseRoute()).json()
    expect(readBack).toMatchObject({
      paused: true,
      activeScope: 'all_automation',
      dbScope: 'ALL',
      pausedBy: 'TENANT',
      receiptId: paused1.receiptId,
    })

    // 叠加局部 social_dispatch 暂停，然后只恢复 social_dispatch，all_automation 应保持暂停
    const socialPause = await (await putPauseRoute(putReq({ paused: true, scope: 'social_dispatch' }))).json()
    expect(socialPause.paused).toBe(true)
    expect(socialPause.switches).toHaveLength(2)

    const resumeSocial = await (await putPauseRoute(putReq({ paused: false, scope: 'social_dispatch' }))).json()
    expect(resumeSocial.paused).toBe(true)
    expect(resumeSocial.activeScope).toBe('all_automation')
    expect(resumeSocial.switches).toHaveLength(1)

    // 恢复全部 + 幂等重复恢复
    const resumeAll1 = await (await putPauseRoute(putReq({ paused: false }))).json()
    expect(resumeAll1).toMatchObject({
      paused: false,
      activeScope: null,
      dbScope: null,
      pausedBy: null,
      switches: [],
    })
    const resumeAll2 = await (await putPauseRoute(putReq({ paused: false }))).json()
    expect(resumeAll2.paused).toBe(false)

    // 校验审计条数：2 次暂停 + 2 次恢复 = 4（重复提交未多记）
    const auditRows = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ action: string }>(
          "SELECT action FROM audit_log WHERE tenant_id = $1::uuid AND action IN ('automation.paused', 'automation.resumed') ORDER BY created_at, id",
          [TENANT_A],
        )
      ).rows
    })
    expect(auditRows.filter((r) => r.action === 'automation.paused')).toHaveLength(2)
    expect(auditRows.filter((r) => r.action === 'automation.resumed')).toHaveLength(2)
  })

  it('租户隔离：租户 A 与租户 B 暂停状态互不串读、互不串改', async () => {
    asMember(TENANT_A, OWNER_A)
    const pauseA = await putPauseRoute(putReq({ paused: true, scope: 'all_automation', reason: 'A 租户暂停' }))
    expect(pauseA.status).toBe(200)

    asMember(TENANT_B, OWNER_B)
    const readB = await (await getPauseRoute()).json()
    expect(readB).toMatchObject({ paused: false, activeScope: null, switches: [] })

    // B 恢复不影响 A
    const resumeB = await putPauseRoute(putReq({ paused: false }))
    expect(resumeB.status).toBe(200)
    expect((await resumeB.json()).paused).toBe(false)

    asMember(TENANT_A, OWNER_A)
    const readAAfter = await (await getPauseRoute()).json()
    expect(readAAfter).toMatchObject({ paused: true, activeScope: 'all_automation', reason: 'A 租户暂停' })
  })

  it('平台级暂停保护：PLATFORM 按下的暂停商户可读但不可自行恢复（返回 409）', async () => {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO automation_switch (tenant_id, scope, paused_by_type, reason)
         VALUES ($1::uuid, 'ALL', 'PLATFORM', '风控核查中')`,
        [TENANT_A],
      )
    })

    asMember(TENANT_A, OWNER_A)
    const readRes = await (await getPauseRoute()).json()
    expect(readRes).toMatchObject({
      paused: true,
      pausedBy: 'PLATFORM',
      platformPaused: true,
      tenantPaused: false,
      activeScope: 'all_automation',
      reason: '风控核查中',
    })

    const resumeRes = await putPauseRoute(putReq({ paused: false }))
    expect(resumeRes.status).toBe(409)
    const body = await resumeRes.json()
    expect(body).toMatchObject({
      code: 'conflict',
      paused: true,
      pausedBy: 'PLATFORM',
      platformPaused: true,
    })

    const stillPaused = await (await getPauseRoute()).json()
    expect(stillPaused.paused).toBe(true)
    expect(stillPaused.platformPaused).toBe(true)
  })
})
