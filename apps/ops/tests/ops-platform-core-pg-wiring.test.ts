// OPS-PLATFORM-CORE-PG-WIRING（UI-OP-01..04 / P0）独立真库验收测试（J2-03 测试先行）：
// 基于全量迁移 PGlite + DB_ENTRY=ops（仅开放 app_platform / app_auth）验证：
//   1) 真实平台员工会话校验与登录去假绿：合法 UUID 活跃员工通过；非 UUID staffId（如 'staff-demo'）、
//      系统员工、未知或已注销员工、已吊销 OPS 会话、缺会话一律 fail-closed（401/403），且同源 CSRF/JSON 严格拦截；
//   2) 租户列表真库读取、站点应急下线开关（含 edge_route 同事务联动）与租户冻结双人复核（防自审自批）/解冻闭环；
//   3) 页脚举报工单（SITE_FOOTER）真库入库、队列读取、分拣接手与处置结案（含联动站点应急下线）闭环；
//   4) 不可篡改审计日志（audit_log）原子落库、操作人 UUID/理由/请求号核实、数据库级防改删拦截，以及服务端页面与工作台组件真实走通仓储层。

import { randomUUID } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { SYSTEM_STAFF_ID } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { acceptFooterReportInDb } from '../../../packages/db-repositories/src/footer-report-intake.ts'
import {
  listOpsAbuseReportsFromDb,
  listOpsAuditLogsFromDb,
  listOpsTenantsFromDb,
  verifyOpsPlatformStaffInDb,
} from '../../../packages/db-repositories/src/ops-platform-wiring.ts'
import SectionPage from '../src/app/[section]/page'
import { GET as listAuditRoute } from '../src/app/api/ops/audit/route'
import { POST as resolveReportRoute } from '../src/app/api/ops/reports/[reportId]/resolve/route'
import { GET as listReportsRoute } from '../src/app/api/ops/reports/route'
import { GET as getSessionRoute } from '../src/app/api/ops/session/route'
import { GET as getTenantDetailRoute } from '../src/app/api/ops/tenants/[tenantId]/route'
import { POST as mutateTenantStatusRoute } from '../src/app/api/ops/tenants/[tenantId]/status/route'
import { GET as listTenantsRoute } from '../src/app/api/ops/tenants/route'
import { signInOpsStaffAction } from '../src/app/login/actions'
import Home from '../src/app/page'
import TenantDetailPage from '../src/app/tenants/[tenantId]/page'
import { submitOpsGovernanceClientRequest, submitOpsReportResolutionClientRequest } from '../src/components/workbench/ops-live-client'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession, verifyOpsSession } from '../src/server/staff-session'

const TEST_SESSION_SECRET = 'ops-pg-wiring-test-signing-secret-2026-ok'
const ORIGIN = 'https://ops.example.test'

const STAFF_ADMIN_ID = 'e1000000-0000-4000-8000-000000000001'
const STAFF_REVIEWER_ID = 'e1000000-0000-4000-8000-000000000002'
const STAFF_ERASED_ID = 'e1000000-0000-4000-8000-000000000003'
const STAFF_REVOKED_ID = 'e1000000-0000-4000-8000-000000000004'
const MERCHANT_ONLY_USER_ID = 'a1000000-0000-4000-8000-000000000011'

const TENANT_ALPHA = 'a1000000-0000-4000-8000-000000000001'
const SITE_ALPHA = 'a1000000-3333-4000-8000-000000000001'
const TENANT_BETA = 'b2000000-0000-4000-8000-000000000002'
const SITE_BETA = 'b2000000-3333-4000-8000-000000000002'

const { getOpsDbMock, hasConfiguredOpsDatabaseMock, cookieJar, redirectMock } = vi.hoisted(() => {
  const values = new Map<string, string>()
  return {
    getOpsDbMock: vi.fn(),
    hasConfiguredOpsDatabaseMock: vi.fn(() => true),
    cookieJar: {
      values,
      store: {
        get(name: string) {
          const value = values.get(name)
          return value === undefined ? undefined : { name, value }
        },
        set(name: string, value: string) {
          if (value === '') values.delete(name)
          else values.set(name, value)
        },
      },
      clear() {
        values.clear()
      },
    },
    redirectMock: vi.fn((target: string) => {
      throw new Error(`NEXT_REDIRECT:${target}`)
    }),
  }
})

vi.mock('@/server/db', () => ({
  getOpsDb: getOpsDbMock,
  hasConfiguredOpsDatabase: hasConfiguredOpsDatabaseMock,
}))

vi.mock('next/headers', () => ({
  cookies: async () => cookieJar.store,
  headers: async () => new Headers(),
}))

vi.mock('next/navigation', () => ({
  redirect: redirectMock,
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
  useRouter: () => ({
    refresh: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => 'zh-CN',
  getTranslations: async () => () => '跳到正文',
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => null,
}))

function getReq(pathname: string): Request {
  return new Request(`${ORIGIN}${pathname}`, { method: 'GET' })
}

function postJsonReq(pathname: string, body: unknown, originHeader: string | null = ORIGIN): Request {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (originHeader !== null) headers.Origin = originHeader
  return new Request(`${ORIGIN}${pathname}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

async function setSignedOpsCookie(input: { staffId: string; email: string; role?: OpsStaffRole }): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000)
  const token = await signOpsSession(
    {
      staffId: input.staffId,
      email: input.email,
      role: input.role ?? 'OPS_SUPER_ADMIN',
      mfaVerified: true,
      iat: nowSec,
      exp: nowSec + 3600,
    },
    TEST_SESSION_SECRET,
  )
  cookieJar.values.set(OPS_SESSION_COOKIE, token)
  return token
}

describe('OPS-PLATFORM-CORE-PG-WIRING · 平台运营台 DB_ENTRY=ops 真库会话、租户治理、举报工单与不可篡改审计验收', () => {
  let fixture: TestDb
  let opsDb: Db
  let edgeDb: Db
  let prevSessionSecret: string | undefined
  let prevAppProfile: string | undefined

  beforeAll(async () => {
    prevSessionSecret = process.env.OPS_SESSION_SECRET
    prevAppProfile = process.env.APP_PROFILE
    process.env.OPS_SESSION_SECRET = TEST_SESSION_SECRET
    process.env.APP_PROFILE = 'local'

    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    opsDb = createEntryDb(fixture.appDriver, 'ops')
    edgeDb = createEntryDb(fixture.appDriver, 'edge')
    getOpsDbMock.mockResolvedValue(opsDb)
    hasConfiguredOpsDatabaseMock.mockReturnValue(true)

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')

      await tx.query(
        `INSERT INTO user_account (id, email, display_name, email_verified_at, erased_at)
         VALUES
           ($1::uuid, 'ops.admin@platform.example', '李运营（平台管理员）', now(), NULL),
           ($2::uuid, 'ops.reviewer@platform.example', '陈复核（独立复核员）', now(), NULL),
           ($3::uuid, NULL, '已注销员工', NULL, now()),
           ($4::uuid, 'ops.revoked@platform.example', '被踢下线员工', now(), NULL),
           ($5::uuid, 'owner@alpha-lamp.example', '甲灯饰老板', now(), NULL)`,
        [STAFF_ADMIN_ID, STAFF_REVIEWER_ID, STAFF_ERASED_ID, STAFF_REVOKED_ID, MERCHANT_ONLY_USER_ID],
      )

      await tx.query(
        `INSERT INTO staff_account (user_id, role)
         VALUES
           ($1::uuid, 'PLATFORM_ADMIN'),
           ($2::uuid, 'REVIEWER'),
           ($3::uuid, 'SUPPORT'),
           ($4::uuid, 'OPERATIONS')`,
        [STAFF_ADMIN_ID, STAFF_REVIEWER_ID, STAFF_ERASED_ID, STAFF_REVOKED_ID],
      )

      // 为 STAFF_REVOKED_ID 写入一条已被安全吊销的 OPS 会话记录
      await tx.query(
        `INSERT INTO session (
           user_id, app, token_hash, login_method, mfa_verified_at,
           idle_expires_at, expires_at, revoked_at, revoked_reason
         ) VALUES (
           $1::uuid, 'OPS', decode(repeat('ab', 32), 'hex'), 'EMAIL_CODE', now() - interval '2 hours',
           now() + interval '4 hours', now() + interval '8 hours', now() - interval '5 minutes', 'SECURITY'
         )`,
        [STAFF_REVOKED_ID],
      )

      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES
           ($1::uuid, 'alpha-lamp', 'Alpha Lamp Manufacturing Sdn Bhd', '阿尔法灯饰制造', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2::uuid, 'beta-kettle', 'Beta Kettle Appliances Pte Ltd', '贝塔电水壶制造', 'SG', 'small_appliance', '1.0', 'ACTIVE')`,
        [TENANT_ALPHA, TENANT_BETA],
      )

      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role)
         VALUES ($1::uuid, $2::uuid, 'OWNER')`,
        [TENANT_ALPHA, MERCHANT_ONLY_USER_ID],
      )

      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales)
         VALUES
           ($1::uuid, $2::uuid, 'en', ARRAY['en']),
           ($3::uuid, $4::uuid, 'en', ARRAY['en'])`,
        [SITE_ALPHA, TENANT_ALPHA, SITE_BETA, TENANT_BETA],
      )

      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, site_status)
         VALUES
           ('alpha-lamp.sites.example', $1::uuid, $2::uuid, 'SUBDOMAIN_ONLY'),
           ('beta-kettle.sites.example', $3::uuid, $4::uuid, 'SUBDOMAIN_ONLY')`,
        [TENANT_ALPHA, SITE_ALPHA, TENANT_BETA, SITE_BETA],
      )
    })
  }, 180_000)

  beforeEach(() => {
    cookieJar.clear()
    redirectMock.mockClear()
    getOpsDbMock.mockResolvedValue(opsDb)
    hasConfiguredOpsDatabaseMock.mockReturnValue(true)
  })

  afterAll(async () => {
    await fixture?.close()
    if (prevSessionSecret === undefined) delete process.env.OPS_SESSION_SECRET
    else process.env.OPS_SESSION_SECRET = prevSessionSecret
    if (prevAppProfile === undefined) delete process.env.APP_PROFILE
    else process.env.APP_PROFILE = prevAppProfile
  })

  it('Slice 1（真库会话与拒绝非 UUID staffId）：DB_ENTRY=ops 仅开放平台与认证角色，拦截假字符串/未知/注销/吊销员工与跨源请求，登录签发真实 UUID', async () => {
    // 1. DB_ENTRY=ops 角色最小权限边界核验
    expect(opsDb.roles).toEqual(['app_platform', 'app_auth'])
    await expect(opsDb.asTenant({ tenantId: TENANT_ALPHA, userId: MERCHANT_ONLY_USER_ID, actor: 'MEMBER' }, async () => 'bad')).rejects.toThrow(/app_user/)
    await expect(opsDb.asPublic({ tenantId: TENANT_ALPHA }, async () => 'bad')).rejects.toThrow(/app_public/)
    await expect(opsDb.asSystem({ workflowKey: 'ops.check', runId: 'run-1' }, async () => 'bad')).rejects.toThrow(/系统员工账号/)

    // 2. 缺失会话一律 401 fail-closed
    expect((await getSessionRoute(getReq('/api/ops/session'))).status).toBe(401)
    expect((await listTenantsRoute(getReq('/api/ops/tenants'))).status).toBe(401)
    expect((await listReportsRoute(getReq('/api/ops/reports'))).status).toBe(401)
    expect((await listAuditRoute(getReq('/api/ops/audit'))).status).toBe(401)

    // 3. 非 UUID staffId（如历史假绿 'staff-demo' / 'staff-001'）在仓储层与 HTTP 路由一律 401 拒绝
    for (const fakeStaffId of ['staff-demo', 'staff-001', 'staff-deadbeef1234', 'not-a-uuid']) {
      await expect(verifyOpsPlatformStaffInDb(opsDb, { staffId: fakeStaffId })).rejects.toMatchObject({ code: 'unauthenticated' })
      await setSignedOpsCookie({ staffId: fakeStaffId, email: 'ops.admin@platform.example' })
      const res = await getSessionRoute(getReq('/api/ops/session'))
      expect(res.status, `非 UUID ${fakeStaffId} 必须被 401 拒绝`).toBe(401)
    }

    // 4. 系统员工账号、未知 UUID、普通商户账号、已注销员工一律 403 拒绝
    for (const [label, candidateId, email] of [
      ['SYSTEM_STAFF_ID', SYSTEM_STAFF_ID, 'system@platform.example'],
      ['未知随机 UUID', randomUUID(), 'ghost@platform.example'],
      ['仅商户成员非平台员工', MERCHANT_ONLY_USER_ID, 'owner@alpha-lamp.example'],
      ['已注销平台员工', STAFF_ERASED_ID, 'erased@platform.example'],
    ] as const) {
      await setSignedOpsCookie({ staffId: candidateId, email })
      const res = await getSessionRoute(getReq('/api/ops/session'))
      expect(res.status, `${label} 必须被 403 fail-closed 拒绝`).toBe(403)
    }

    // 5. 数据库 OPS 会话已全部吊销的员工返回 401
    await setSignedOpsCookie({ staffId: STAFF_REVOKED_ID, email: 'ops.revoked@platform.example' })
    expect((await getSessionRoute(getReq('/api/ops/session'))).status).toBe(401)

    // 6. 登录 Server Action 彻底消除非 UUID 假绿：商户邮箱拒绝登录，真实平台员工登录签发数据库真实 UUID 与 OPS 会话
    const merchantLoginFd = new FormData()
    merchantLoginFd.set('email', 'owner@alpha-lamp.example')
    merchantLoginFd.set('totp', '246810')
    merchantLoginFd.set('next', '/tenants')
    const merchantLoginRes = await signInOpsStaffAction({}, merchantLoginFd)
    expect(merchantLoginRes.errorCode).toBe('forbidden')
    expect(cookieJar.values.get(OPS_SESSION_COOKIE)).toBeUndefined()

    const staffLoginFd = new FormData()
    staffLoginFd.set('email', 'ops.admin@platform.example')
    staffLoginFd.set('totp', '246810')
    staffLoginFd.set('next', '/tenants')
    await expect(signInOpsStaffAction({}, staffLoginFd)).rejects.toThrow('NEXT_REDIRECT:/tenants')

    const issuedCookie = cookieJar.values.get(OPS_SESSION_COOKIE)
    expect(issuedCookie).toBeTruthy()
    const verifiedCookie = await verifyOpsSession(issuedCookie, TEST_SESSION_SECRET)
    expect(verifiedCookie?.staffId).toBe(STAFF_ADMIN_ID)
    expect(verifiedCookie?.role).toBe('OPS_SUPER_ADMIN')

    const sessionRes = await getSessionRoute(getReq('/api/ops/session'))
    expect(sessionRes.status).toBe(200)
    const sessionBody = (await sessionRes.json()) as {
      ok: boolean
      staff: { staffId: string; email: string; staffRole: string; opsRole: string }
    }
    expect(sessionBody).toMatchObject({
      ok: true,
      staff: {
        staffId: STAFF_ADMIN_ID,
        email: 'ops.admin@platform.example',
        staffRole: 'PLATFORM_ADMIN',
        opsRole: 'OPS_SUPER_ADMIN',
      },
    })

    // 7. 变更路由同源 Origin / JSON Content-Type / 禁传伪造 staffId 严格守卫
    const crossOriginRes = await mutateTenantStatusRoute(
      postJsonReq(
        `/api/ops/tenants/${TENANT_ALPHA}/status`,
        { operation: 'EMERGENCY_OFFLINE', reason: '跨站伪造请求测试', idempotencyKey: 'idem-csrf-block-0001' },
        'https://evil.example',
      ),
      { params: Promise.resolve({ tenantId: TENANT_ALPHA }) },
    )
    expect(crossOriginRes.status).toBe(403)

    const forgedStaffBodyRes = await mutateTenantStatusRoute(
      postJsonReq(`/api/ops/tenants/${TENANT_ALPHA}/status`, {
        staffId: STAFF_REVIEWER_ID,
        operation: 'EMERGENCY_OFFLINE',
        reason: '尝试在请求体覆盖 staffId',
        idempotencyKey: 'idem-forged-staff-0001',
      }),
      { params: Promise.resolve({ tenantId: TENANT_ALPHA }) },
    )
    expect(forgedStaffBodyRes.status).toBe(400)
  })

  it('Slice 2（租户列表读取、应急下线开关与冻结/解冻闭环）：真库查询筛选、应急下线同步 edge_route、高危冻结防自审与双人复核生效及解冻恢复', async () => {
    await setSignedOpsCookie({ staffId: STAFF_ADMIN_ID, email: 'ops.admin@platform.example' })

    // 1. 真库读取租户列表并支持关键词筛选
    const listRes = await listTenantsRoute(getReq('/api/ops/tenants?search=alpha-lamp'))
    expect(listRes.status).toBe(200)
    const listed = (await listRes.json()) as {
      tenants: Array<{ tenantId: string; slug: string; status: string; siteStatus: string; trustLevel: string }>
    }
    expect(listed.tenants).toHaveLength(1)
    expect(listed.tenants[0]).toMatchObject({
      tenantId: TENANT_ALPHA,
      slug: 'alpha-lamp',
      status: 'ACTIVE',
      siteStatus: 'SUBDOMAIN_ONLY',
      trustLevel: 'T0',
    })

    // 2. 通过前端工作台客户端请求函数调用真实 Route Handler 执行站点应急下线开关（EMERGENCY_OFFLINE）
    const routeFetcher: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? new URL(input, ORIGIN) : new URL(input.toString(), ORIGIN)
      const req = new Request(url.toString(), {
        ...init,
        headers: {
          Origin: ORIGIN,
          ...(init?.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : (init?.headers as Record<string, string> | undefined)),
        },
      })
      const match = /^\/api\/ops\/tenants\/([^/]+)\/status$/.exec(url.pathname)
      if (!match?.[1]) throw new Error(`Unexpected path ${url.pathname}`)
      return mutateTenantStatusRoute(req, { params: Promise.resolve({ tenantId: decodeURIComponent(match[1]) }) })
    }

    const offlineOut = await submitOpsGovernanceClientRequest(
      TENANT_ALPHA,
      {
        operation: 'EMERGENCY_OFFLINE',
        reason: '收到高危品牌钓鱼投诉，立即触发应急下线开关阻断外部访问',
        idempotencyKey: 'idem-alpha-emergency-off-0001',
      },
      routeFetcher,
    )
    expect(offlineOut.tenant.siteStatus).toBe('OFFLINE')
    expect(offlineOut.staffAction.actionType).toBe('SITE_TAKEDOWN')

    // 二次读回真库与 edge_route：确认租户站点与边缘路由均已真实变为 OFFLINE，旁店不受影响
    const afterOfflineTenants = await listOpsTenantsFromDb(opsDb, { staffId: STAFF_ADMIN_ID, search: 'alpha-lamp' })
    expect(afterOfflineTenants[0]?.siteStatus).toBe('OFFLINE')

    const edgeRoutesAfterOffline = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ hostname: string; site_status: string }>('SELECT hostname, site_status FROM edge_route ORDER BY hostname')).rows
    })
    expect(edgeRoutesAfterOffline).toEqual([
      { hostname: 'alpha-lamp.sites.example', site_status: 'OFFLINE' },
      { hostname: 'beta-kettle.sites.example', site_status: 'SUBDOMAIN_ONLY' },
    ])

    // 同一幂等键重复提交被 409 拦截
    const duplicateOfflineRes = await mutateTenantStatusRoute(
      postJsonReq(`/api/ops/tenants/${TENANT_ALPHA}/status`, {
        operation: 'EMERGENCY_OFFLINE',
        reason: '重复点击应急下线表单提交',
        idempotencyKey: 'idem-alpha-emergency-off-0001',
      }),
      { params: Promise.resolve({ tenantId: TENANT_ALPHA }) },
    )
    expect(duplicateOfflineRes.status).toBe(409)

    // 应急恢复上线（EMERGENCY_RESTORE）
    const restoreOut = await submitOpsGovernanceClientRequest(
      TENANT_ALPHA,
      {
        operation: 'EMERGENCY_RESTORE',
        reason: '核实争议页面已清理完毕，解除站点应急下线恢复访问',
        idempotencyKey: 'idem-alpha-emergency-on-0001',
      },
      routeFetcher,
    )
    expect(restoreOut.tenant.siteStatus).toBe('SUBDOMAIN_ONLY')

    // 3. 租户状态冻结双人复核（REQUEST_FREEZE -> 拦截自审 -> 第二位员工 APPROVE_FREEZE -> UNFREEZE）
    const freezeReqOut = await submitOpsGovernanceClientRequest(
      TENANT_ALPHA,
      {
        operation: 'REQUEST_FREEZE',
        freezeKind: 'TENANT_FREEZE',
        reason: '连续异常退款争议触发平台风控冻结申请',
        idempotencyKey: 'idem-alpha-freeze-req-0001',
      },
      routeFetcher,
    )
    expect(freezeReqOut.staffAction.status).toBe('PENDING_REVIEW')
    expect(freezeReqOut.tenant.status).toBe('ACTIVE')

    // 发起人尝试自审自批 -> 必须被 403 拒绝且状态保持 ACTIVE
    const selfApproveRes = await mutateTenantStatusRoute(
      postJsonReq(`/api/ops/tenants/${TENANT_ALPHA}/status`, {
        operation: 'APPROVE_FREEZE',
        staffActionId: freezeReqOut.staffAction.id,
        reason: '发起人尝试批准自己的高危冻结请求',
      }),
      { params: Promise.resolve({ tenantId: TENANT_ALPHA }) },
    )
    expect(selfApproveRes.status).toBe(403)

    // 切换为第二位独立复核员工会话批准生效 -> 租户真实变为 SUSPENDED 且站点 OFFLINE
    await setSignedOpsCookie({ staffId: STAFF_REVIEWER_ID, email: 'ops.reviewer@platform.example', role: 'OPS_RISK' })
    const approvedFreezeOut = await submitOpsGovernanceClientRequest(
      TENANT_ALPHA,
      {
        operation: 'APPROVE_FREEZE',
        staffActionId: freezeReqOut.staffAction.id,
        reason: '独立复核核实三笔争议凭证无误，批准冻结该租户',
      },
      routeFetcher,
    )
    expect(approvedFreezeOut.staffAction.status).toBe('EFFECTIVE')
    expect(approvedFreezeOut.tenant.status).toBe('SUSPENDED')
    expect(approvedFreezeOut.tenant.siteStatus).toBe('OFFLINE')

    // 二次独立读回确认真库状态变更
    const detailRes = await getTenantDetailRoute(getReq(`/api/ops/tenants/${TENANT_ALPHA}`), {
      params: Promise.resolve({ tenantId: TENANT_ALPHA }),
    })
    expect(detailRes.status).toBe(200)
    const detailBody = (await detailRes.json()) as {
      detail: { tenant: { status: string; siteStatus: string }; edgeRoutes: Array<{ hostname: string; siteStatus: string }> }
    }
    expect(detailBody.detail.tenant).toMatchObject({ status: 'SUSPENDED', siteStatus: 'OFFLINE' })
    expect(detailBody.detail.edgeRoutes).toEqual([{ hostname: 'alpha-lamp.sites.example', siteStatus: 'OFFLINE' }])

    // 解冻恢复（UNFREEZE）
    const unfreezeOut = await submitOpsGovernanceClientRequest(
      TENANT_ALPHA,
      {
        operation: 'UNFREEZE',
        reason: '商户补齐全部物流签收与结算凭证，解除租户冻结恢复服务',
        idempotencyKey: 'idem-alpha-unfreeze-0001',
      },
      routeFetcher,
    )
    expect(unfreezeOut.tenant).toMatchObject({ status: 'ACTIVE', siteStatus: 'SUBDOMAIN_ONLY' })
  })

  it('Slice 3（页脚举报工单真库读取与处置闭环）：买家端 SITE_FOOTER 举报入库、运营台读取筛选、接手复核、联动应急下线结案与防重开', async () => {
    // 1. 经真实买家端 app_public 入口提交两条页脚举报（SITE_FOOTER）
    await acceptFooterReportInDb(
      edgeDb,
      { tenantId: TENANT_ALPHA, canonicalSiteUrl: 'https://alpha-lamp.sites.example/' },
      { category: 'COUNTERFEIT', submissionId: randomUUID() },
    )
    await acceptFooterReportInDb(
      edgeDb,
      { tenantId: TENANT_BETA, canonicalSiteUrl: 'https://beta-kettle.sites.example/' },
      { category: 'TRADEMARK', submissionId: randomUUID() },
    )

    await setSignedOpsCookie({ staffId: STAFF_ADMIN_ID, email: 'ops.admin@platform.example' })

    // 2. 运营台 API 与仓储读取真实 SITE_FOOTER 举报列表
    const reportsRes = await listReportsRoute(getReq('/api/ops/reports?source=SITE_FOOTER'))
    expect(reportsRes.status).toBe(200)
    const reportsBody = (await reportsRes.json()) as {
      reports: Array<{ id: string; tenantId: string; source: string; category: string; status: string }>
    }
    expect(reportsBody.reports.length).toBeGreaterThanOrEqual(2)
    const alphaReport = reportsBody.reports.find((r) => r.tenantId === TENANT_ALPHA && r.category === 'COUNTERFEIT')
    const betaReport = reportsBody.reports.find((r) => r.tenantId === TENANT_BETA && r.category === 'TRADEMARK')
    expect(alphaReport?.status).toBe('NEW')
    expect(betaReport?.status).toBe('NEW')
    if (!alphaReport || !betaReport) throw new Error('Expected seeded footer reports')

    const reportFetcher: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? new URL(input, ORIGIN) : new URL(input.toString(), ORIGIN)
      const req = new Request(url.toString(), {
        ...init,
        headers: {
          Origin: ORIGIN,
          ...(init?.headers instanceof Headers ? Object.fromEntries(init.headers.entries()) : (init?.headers as Record<string, string> | undefined)),
        },
      })
      const match = /^\/api\/ops\/reports\/([^/]+)\/resolve$/.exec(url.pathname)
      if (!match?.[1]) throw new Error(`Unexpected report path ${url.pathname}`)
      return resolveReportRoute(req, { params: Promise.resolve({ reportId: decodeURIComponent(match[1]) }) })
    }

    // 3. 分拣接手（NEW -> IN_REVIEW）
    const triaged = await submitOpsReportResolutionClientRequest(
      alphaReport.id,
      {
        nextStatus: 'IN_REVIEW',
        reason: '接手核查站点页脚提交的仿牌灯具举报工单',
      },
      reportFetcher,
    )
    expect(triaged.report).toMatchObject({
      id: alphaReport.id,
      status: 'IN_REVIEW',
      assigneeId: STAFF_ADMIN_ID,
    })

    // 4. 处置结案并原子联动站点应急下线（IN_REVIEW -> ACTIONED + emergencyOfflineTenant）
    const actioned = await submitOpsReportResolutionClientRequest(
      alphaReport.id,
      {
        nextStatus: 'ACTIONED',
        reason: '核实页脚举报仿牌属实，执行结案并联动应急下线涉事站点',
        resolutionNote: '已核对品牌权利人公开图册，确认违规展示，执行站点下线并保留 14 天申诉窗口。',
        emergencyOfflineTenant: true,
      },
      reportFetcher,
    )
    expect(actioned.report).toMatchObject({
      id: alphaReport.id,
      status: 'ACTIONED',
      resolvedBy: STAFF_ADMIN_ID,
    })
    expect(actioned.report.resolvedAt).toBeTruthy()

    // 核实涉事租户站点已在同一处置事务中被下线
    const alphaRows = await listOpsTenantsFromDb(opsDb, { staffId: STAFF_ADMIN_ID, search: 'alpha-lamp' })
    expect(alphaRows[0]?.siteStatus).toBe('OFFLINE')

    // 5. 已结案举报禁止二次改写或重开（409 conflict）
    const reopenRes = await resolveReportRoute(
      postJsonReq(`/api/ops/reports/${alphaReport.id}/resolve`, {
        nextStatus: 'DISMISSED',
        reason: '尝试篡改已结案的页脚举报状态',
        resolutionNote: '不应被写入',
      }),
      { params: Promise.resolve({ reportId: alphaReport.id }) },
    )
    expect(reopenRes.status).toBe(409)

    // 6. 驳回不成立的举报（NEW -> DISMISSED），旁店保持正常状态
    const dismissed = await submitOpsReportResolutionClientRequest(
      betaReport.id,
      {
        nextStatus: 'DISMISSED',
        reason: '核查页脚商标举报为商户自有注册商标，予以驳回结案',
        resolutionNote: '商户已公示自有商标注册号，无侵权事实，驳回该条页脚举报。',
      },
      reportFetcher,
    )
    expect(dismissed.report).toMatchObject({
      id: betaReport.id,
      status: 'DISMISSED',
      resolvedBy: STAFF_ADMIN_ID,
    })

    const persistedReports = await listOpsAbuseReportsFromDb(opsDb, { staffId: STAFF_ADMIN_ID, source: 'SITE_FOOTER' })
    expect(persistedReports.find((r) => r.id === alphaReport.id)?.status).toBe('ACTIONED')
    expect(persistedReports.find((r) => r.id === betaReport.id)?.status).toBe('DISMISSED')
  })

  it('Slice 4（不可篡改审计落库与服务端页面真库渲染）：核实全部动作审计留痕、数据库级防改删拦截与 Server Components 真实渲染', async () => {
    await setSignedOpsCookie({ staffId: STAFF_ADMIN_ID, email: 'ops.admin@platform.example' })

    // 1. 通过 HTTP API 与仓储层精确核实不可篡改审计日志
    const auditRes = await listAuditRoute(getReq('/api/ops/audit?limit=100'))
    expect(auditRes.status).toBe(200)
    const auditBody = (await auditRes.json()) as {
      logs: Array<{
        id: string
        tenantId: string | null
        actorType: string
        actorId: string | null
        staffId: string | null
        action: string
        targetType: string
        targetId: string | null
        accessReason: string | null
        requestId: string | null
        createdAt: string
      }>
    }

    const actions = new Set(auditBody.logs.map((row) => row.action))
    for (const expectedAction of [
      'tenant.emergency_offline',
      'tenant.emergency_restore',
      'staff_action.request',
      'staff_action.effective',
      'tenant.frozen',
      'tenant.unfrozen',
      'abuse_report.triage',
      'abuse_report.resolve',
      'abuse_report.update',
    ]) {
      expect(actions.has(expectedAction), `审计表缺少关键动作记录 ${expectedAction}`).toBe(true)
    }

    const freezeAudit = auditBody.logs.find((row) => row.action === 'tenant.frozen' && row.tenantId === TENANT_ALPHA)
    expect(freezeAudit).toMatchObject({
      tenantId: TENANT_ALPHA,
      actorType: 'STAFF',
      actorId: STAFF_REVIEWER_ID,
      staffId: STAFF_REVIEWER_ID,
      targetType: 'tenant',
      targetId: TENANT_ALPHA,
    })
    expect((freezeAudit?.accessReason ?? '').length).toBeGreaterThanOrEqual(4)
    expect(freezeAudit?.requestId).toBeTruthy()
    expect(Number.isNaN(Date.parse(freezeAudit?.createdAt ?? ''))).toBe(false)

    // 2. 数据库级不可篡改（append-only）铁律验证：app_platform 尝试 UPDATE 或 DELETE audit_log 一律被 PostgreSQL 拒绝
    const sampleAuditId = freezeAudit?.id ?? auditBody.logs[0]?.id
    expect(sampleAuditId).toBeTruthy()
    await expect(
      opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '验证审计日志不可修改拦截' }, async (tx) => {
        await tx.query(`UPDATE audit_log SET action = 'tampered.action' WHERE id = $1::uuid`, [sampleAuditId])
      }),
    ).rejects.toThrow()
    await expect(
      opsDb.asPlatform({ staffId: STAFF_ADMIN_ID, reason: '验证审计日志不可删除拦截' }, async (tx) => {
        await tx.query(`DELETE FROM audit_log WHERE id = $1::uuid`, [sampleAuditId])
      }),
    ).rejects.toThrow()

    const countAfterTamperAttempt = (await listOpsAuditLogsFromDb(opsDb, { staffId: STAFF_ADMIN_ID, limit: 100 })).length
    expect(countAfterTamperAttempt).toBe(auditBody.logs.length)

    // 3. 验证 apps/ops 服务端页面（总览 / 租户目录 / 信任安全举报 / 审计日志 / 租户 360 详情）真实走通仓储层渲染入库数据
    const overviewHtml = renderToStaticMarkup(await Home({ searchParams: Promise.resolve({}) }))
    expect(overviewHtml).toContain('data-ops-workbench="overview"')
    expect(overviewHtml).toContain('data-ops-live-connected="true"')

    const tenantsHtml = renderToStaticMarkup(await SectionPage({ params: Promise.resolve({ section: 'tenants' }), searchParams: Promise.resolve({}) }))
    expect(tenantsHtml).toContain('Alpha Lamp Manufacturing Sdn Bhd')
    expect(tenantsHtml).toContain('Beta Kettle Appliances Pte Ltd')
    expect(tenantsHtml).toContain(`/tenants/${TENANT_ALPHA}`)

    const trustHtml = renderToStaticMarkup(await SectionPage({ params: Promise.resolve({ section: 'trust-safety' }), searchParams: Promise.resolve({}) }))
    expect(trustHtml).toContain('COUNTERFEIT')
    expect(trustHtml).toContain('SITE_FOOTER')
    expect(trustHtml).toContain('alpha-lamp.sites.example')

    const auditHtml = renderToStaticMarkup(await SectionPage({ params: Promise.resolve({ section: 'audit' }), searchParams: Promise.resolve({}) }))
    expect(auditHtml).toContain('tenant.frozen')
    expect(auditHtml).toContain('abuse_report.resolve')
    expect(auditHtml).toContain(STAFF_REVIEWER_ID)

    const tenantDetailHtml = renderToStaticMarkup(
      await TenantDetailPage({
        params: Promise.resolve({ tenantId: TENANT_ALPHA }),
        searchParams: Promise.resolve({}),
      }),
    )
    expect(tenantDetailHtml).toContain('Alpha Lamp Manufacturing Sdn Bhd')
    expect(tenantDetailHtml).toContain('alpha-lamp.sites.example')
    expect(tenantDetailHtml).toContain('OFFLINE')
  })
})
