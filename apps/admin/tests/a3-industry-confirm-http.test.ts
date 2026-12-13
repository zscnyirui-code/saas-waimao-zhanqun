// A3-01/02/14 + B6-15：通过真实开向导、读已发布行业目录和新增同源 POST 确认行业与业务类型，
// 验证同会话与换会话续读同一 sessionId 到 MARKETS、租户与向导双绑定同版、完成与进入事件各一次、同选幂等重试与失败零部分变更。
import { randomUUID } from 'node:crypto'
import { createBuiltinAuthAdapter } from '@platform/adapters/auth-storage-edge'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as listIndustryPacks } from '@/app/api/merchant/industry-packs/route'
import { POST as confirmIndustry } from '@/app/api/onboarding/industry/route'
import { POST as openOrResumeSession } from '@/app/api/onboarding/session/route'

const { cookieLookup, getDb } = vi.hoisted(() => ({
  cookieLookup: vi.fn<(name: string) => { value: string } | undefined>(),
  getDb: vi.fn(),
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({ get: cookieLookup }),
}))
vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
}))
vi.mock('@/server/db', () => ({ getDb }))

const auth = createBuiltinAuthAdapter('local')
vi.mock('@/server/auth', () => ({
  SESSION_COOKIE: 'admin_session',
  readSession: async (value?: string) => {
    if (!value) return null
    const verified = await auth.verifySession(value)
    return verified ? { tenantId: verified.tenantId, userId: verified.userId } : null
  },
}))

const origin = 'https://admin.example.test'
const sessionEndpoint = `${origin}/api/onboarding/session`
const directoryEndpoint = `${origin}/api/merchant/industry-packs`
const confirmEndpoint = `${origin}/api/onboarding/industry`

const packs = {
  multi: 'a3_http_multi',
  replay: 'a3_http_replay',
  other: 'a3_http_other',
  disabled: 'a3_http_disabled',
  retired: 'a3_http_retired',
  draft: 'a3_http_draft',
  ephemeral: 'a3_http_ephemeral',
} as const

interface SessionPayload {
  session: {
    id: string
    status: 'IN_PROGRESS' | 'COMPLETED'
    currentStep: string
    completedSteps: string[]
  }
}

interface DirectoryPayload {
  packs: { code: string; names: { en: string; 'zh-CN': string } }[]
  nextCursor: string | null
}

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO industry_pack (code, names, enabled)
       SELECT code, jsonb_build_object('en', 'EN ' || code, 'zh-CN', '示例 ' || code), code <> $7
       FROM unnest(ARRAY[$1::text, $2::text, $3::text, $4::text, $5::text, $6::text, $7::text]) AS f(code)`,
      [packs.multi, packs.replay, packs.other, packs.retired, packs.draft, packs.ephemeral, packs.disabled],
    )
    await tx.query(
      `INSERT INTO pack_version (pack_id, version)
       SELECT id, '1.0' FROM industry_pack WHERE code = ANY($1::text[])`,
      [[packs.other, packs.disabled, packs.retired, packs.draft, packs.ephemeral]],
    )
    await tx.query(
      `INSERT INTO pack_version (pack_id, version)
       SELECT id, v FROM industry_pack
       CROSS JOIN unnest(ARRAY['9.3', '1.10', '1.9', '99.0']) AS f(v)
       WHERE code = ANY($1::text[])`,
      [[packs.multi, packs.replay]],
    )
    await tx.query(
      `UPDATE pack_version
          SET status = 'PUBLISHED',
              changelog = $2::jsonb,
              published_at = now() - CASE WHEN version = '9.3' THEN interval '2 days' ELSE interval '1 day' END
        WHERE pack_code = ANY($1::text[]) AND version <> '99.0'`,
      [[packs.multi, packs.replay, packs.other, packs.disabled, packs.retired, packs.ephemeral], JSON.stringify({ en: 'Fixture' })],
    )
    await tx.query("UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = $1", [packs.retired])
  })
}, 120_000)

afterAll(async () => {
  await t?.close()
}, 30_000)

beforeEach(() => {
  cookieLookup.mockReset().mockReturnValue(undefined)
  getDb.mockReset().mockResolvedValue(t.db)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('Only in-process route handlers are allowed')
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function signInAs(tenantId: string, userId: string): Promise<{ authSessionId: string }> {
  const created = await auth.createSession({ tenantId, userId, ttlSec: 3600 })
  cookieLookup.mockImplementation((name: string) => (name === 'admin_session' ? { value: created.tokenHash } : undefined))
  return { authSessionId: created.sessionId }
}

function signOutCookie(): void {
  cookieLookup.mockReturnValue(undefined)
}

async function seedTenantFixture(tenantStatus: 'ONBOARDING' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED' = 'ONBOARDING') {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const editorId = randomUUID()
  const viewerId = randomUUID()
  const salesId = randomUUID()
  const suspendedEditorId = randomUUID()
  const initialPack = tenantStatus === 'ONBOARDING' ? null : 'lighting'
  const initialVersion = tenantStatus === 'ONBOARDING' ? null : '1.0'

  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, closed_at)
       VALUES ($1, $2, 'Fixture Co', '合成商户', 'MY', $4, $5, $3, CASE WHEN $3 = 'CLOSED' THEN now() ELSE NULL END)`,
      [tenantId, `a3-http-${tenantId.slice(0, 12)}`, tenantStatus, initialPack, initialVersion],
    )
    for (const [idx, uid] of [ownerId, editorId, viewerId, salesId, suspendedEditorId].entries()) {
      await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Fixture Member')", [uid, `a3-http-${idx}-${uid}@example.test`])
    }
    await tx.query(
      `INSERT INTO membership (tenant_id, user_id, role, status, suspended_at) VALUES
       ($1, $2, 'OWNER', 'ACTIVE', NULL),
       ($1, $3, 'EDITOR', 'ACTIVE', NULL),
       ($1, $4, 'VIEWER', 'ACTIVE', NULL),
       ($1, $5, 'SALES', 'ACTIVE', NULL),
       ($1, $6, 'EDITOR', 'SUSPENDED', now())`,
      [tenantId, ownerId, editorId, viewerId, salesId, suspendedEditorId],
    )
  })

  const snapshot = () =>
    t.admin.transaction(async (tx) => {
      await tx.query('SET TRANSACTION READ ONLY')
      await tx.query('SET LOCAL ROLE app_platform')
      const tenantRow = (
        await tx.query<{
          industry_pack: string | null
          industry_pack_version: string | null
          status: string
          stamp: string
        }>('SELECT industry_pack, industry_pack_version, status, xmin::text AS stamp FROM tenant WHERE id = $1', [tenantId])
      ).rows[0]
      if (!tenantRow) throw new Error('Missing fixture tenant')
      const sessions = (
        await tx.query<{
          id: string
          started_by: string
          status: string
          current_step: string
          completed_steps: string[]
          industry_pack: string | null
          industry_pack_version: string | null
          step_data: Record<string, unknown>
          activity: string
          stamp: string
        }>(
          `SELECT id, started_by, status, current_step, completed_steps, industry_pack, industry_pack_version,
                  step_data, last_activity_at::text AS activity, xmin::text AS stamp
             FROM onboarding_session
            WHERE tenant_id = $1`,
          [tenantId],
        )
      ).rows
      const events = (
        await tx.query<{
          session_id: string
          actor_id: string
          event: string
          step: string
          stamp: string
        }>(
          `SELECT session_id, actor_id, event, step, xmin::text AS stamp
             FROM onboarding_event
            WHERE tenant_id = $1
            ORDER BY (xmin::text)::bigint ASC,
                     CASE event WHEN 'STEP_COMPLETED' THEN 1 WHEN 'STEP_ENTERED' THEN 2 ELSE 3 END ASC,
                     step ASC`,
          [tenantId],
        )
      ).rows
      return { tenant: tenantRow, sessions, events }
    })

  return { tenantId, ownerId, editorId, viewerId, salesId, suspendedEditorId, snapshot }
}

function expectNoStore(response: Response): void {
  const cc = response.headers.get('cache-control') ?? ''
  expect(cc).toMatch(/\bprivate\b/i)
  expect(cc).toMatch(/\bno-store\b/i)
}

async function callOpenSession(expectedStatus = 200): Promise<Response> {
  const response = await openOrResumeSession(new Request(sessionEndpoint, { method: 'POST', headers: { origin } }))
  expect(response.status).toBe(expectedStatus)
  expectNoStore(response)
  return response
}

async function openSessionJson(): Promise<SessionPayload> {
  const response = await callOpenSession(200)
  return (await response.json()) as SessionPayload
}

async function readDirectoryJson(search = '?limit=100'): Promise<DirectoryPayload> {
  const response = await listIndustryPacks(new Request(`${directoryEndpoint}${search}`))
  expect(response.status).toBe(200)
  expectNoStore(response)
  return (await response.json()) as DirectoryPayload
}

async function postConfirm(
  body: unknown,
  opts: { origin?: string | null; contentType?: string | null; query?: string; rawBody?: string } = {},
): Promise<Response> {
  const reqHeaders = new Headers()
  if (opts.origin !== null) reqHeaders.set('origin', opts.origin ?? origin)
  if (opts.contentType !== null) reqHeaders.set('content-type', opts.contentType ?? 'application/json; charset=utf-8')
  const init: RequestInit = {
    method: 'POST',
    headers: reqHeaders,
    ...(opts.rawBody !== undefined ? { body: opts.rawBody } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  }
  const response = await confirmIndustry(new Request(`${confirmEndpoint}${opts.query ?? ''}`, init))
  expectNoStore(response)
  return response
}

describe('A3-INDUSTRY-CONFIRM-HTTP POST /api/onboarding/industry', () => {
  it('真实开向导、读目录并确认行业后，同会话与换会话续读同 ID 到 MARKETS、双绑定同版、两事件各一次，同选重试不重写且另一租户不变', async () => {
    const merchant = await seedTenantFixture('ONBOARDING')
    const peer = await seedTenantFixture('ONBOARDING')

    await signInAs(peer.tenantId, peer.ownerId)
    const peerOpened = await openSessionJson()
    const peerInitial = await peer.snapshot()

    const firstLogin = await signInAs(merchant.tenantId, merchant.ownerId)
    expect(await merchant.snapshot()).toMatchObject({
      tenant: { status: 'ONBOARDING', industry_pack: null, industry_pack_version: null },
      sessions: [],
      events: [],
    })

    const opened = await openSessionJson()
    const sessionId = opened.session.id
    expect(sessionId).not.toBe(peerOpened.session.id)
    expect(opened).toStrictEqual({
      session: { id: sessionId, status: 'IN_PROGRESS', currentStep: 'INDUSTRY', completedSteps: [] },
    })

    const dir = await readDirectoryJson()
    const codes = dir.packs.map((p) => p.code)
    expect(codes).toContain(packs.replay)
    expect(codes).toContain(packs.other)
    for (const ineligible of [packs.disabled, packs.retired, packs.draft]) {
      expect(codes).not.toContain(ineligible)
    }

    const selection = { sessionId, industryCode: packs.replay, businessType: 'oem_factory' }
    const confirmed = await postConfirm(selection)
    expect(confirmed.status).toBe(200)
    expect(await confirmed.json()).toStrictEqual({ changed: true })

    // 保持原无参 POST /api/onboarding/session 续读契约（仅四字段，不泄露 step_data 等内部列）
    const expectedResume: SessionPayload = {
      session: { id: sessionId, status: 'IN_PROGRESS', currentStep: 'MARKETS', completedSteps: ['INDUSTRY'] },
    }
    expect(await openSessionJson()).toStrictEqual(expectedResume)

    const afterConfirm = await merchant.snapshot()
    const expectedBinding = { industry_pack: packs.replay, industry_pack_version: '1.9' }
    expect(afterConfirm.tenant).toMatchObject(expectedBinding)
    expect(afterConfirm.sessions).toHaveLength(1)
    expect(afterConfirm.sessions[0]).toMatchObject({
      ...expectedBinding,
      id: sessionId,
      started_by: merchant.ownerId,
      status: 'IN_PROGRESS',
      current_step: 'MARKETS',
      completed_steps: ['INDUSTRY'],
      step_data: { INDUSTRY: { businessType: 'oem_factory' } },
      stamp: afterConfirm.tenant.stamp,
    })
    expect(afterConfirm.events).toHaveLength(3)
    expect(afterConfirm.events[0]).toMatchObject({
      session_id: sessionId,
      actor_id: merchant.ownerId,
      event: 'STEP_ENTERED',
      step: 'INDUSTRY',
    })
    expect(afterConfirm.events.slice(1)).toEqual([
      {
        session_id: sessionId,
        actor_id: merchant.ownerId,
        event: 'STEP_COMPLETED',
        step: 'INDUSTRY',
        stamp: afterConfirm.tenant.stamp,
      },
      {
        session_id: sessionId,
        actor_id: merchant.ownerId,
        event: 'STEP_ENTERED',
        step: 'MARKETS',
        stamp: afterConfirm.tenant.stamp,
      },
    ])

    // 换新会话（退出旧 Cookie 后同成员重登 + 同租户另一位 EDITOR 登录）续读同一 sessionId 仍为 MARKETS，不增写事件
    signOutCookie()
    const ownerRelogin = await signInAs(merchant.tenantId, merchant.ownerId)
    expect(ownerRelogin.authSessionId).not.toBe(firstLogin.authSessionId)
    expect(await openSessionJson()).toStrictEqual(expectedResume)

    const editorLogin = await signInAs(merchant.tenantId, merchant.editorId)
    expect(editorLogin.authSessionId).not.toBe(ownerRelogin.authSessionId)
    expect(await openSessionJson()).toStrictEqual(expectedResume)
    expect(await merchant.snapshot()).toStrictEqual(afterConfirm)

    // 同选重试（含原响应丢失重试、目录后来发布新版并退役已绑旧版）返回 changed: false，不重写、不升版
    const replayByEditor = await postConfirm(selection)
    expect(replayByEditor.status).toBe(200)
    expect(await replayByEditor.json()).toStrictEqual({ changed: false })
    expect(await merchant.snapshot()).toStrictEqual(afterConfirm)

    // pack_version 状态机单向推进（DRAFT -> PUBLISHED -> RETIRED），使用独立 packs.replay 夹具不影响后续用例
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = $1 AND version = '1.9'", [packs.replay])
      await tx.query("UPDATE pack_version SET status = 'PUBLISHED', changelog = $2::jsonb, published_at = now() WHERE pack_code = $1 AND version = '99.0'", [
        packs.replay,
        JSON.stringify({ en: 'Next' }),
      ])
    })

    const replayAfterCatalogChange = await postConfirm(selection)
    expect(replayAfterCatalogChange.status).toBe(200)
    expect(await replayAfterCatalogChange.json()).toStrictEqual({ changed: false })
    expect(await openSessionJson()).toStrictEqual(expectedResume)
    expect(await merchant.snapshot()).toStrictEqual(afterConfirm)

    // 对照租户全程不受影响
    expect(await peer.snapshot()).toStrictEqual(peerInitial)
    await signInAs(peer.tenantId, peer.ownerId)
    expect(await openSessionJson()).toStrictEqual(peerOpened)
  })

  it('校验同源、JSON 媒体类型、查询串与字节上限，拒绝多余字段或客户端伪造租户与成员标识', async () => {
    const merchant = await seedTenantFixture('ONBOARDING')
    const peer = await seedTenantFixture('ONBOARDING')

    await signInAs(peer.tenantId, peer.ownerId)
    const peerOpened = await openSessionJson()
    const peerBefore = await peer.snapshot()

    await signInAs(merchant.tenantId, merchant.ownerId)
    const opened = await openSessionJson()
    const valid = { sessionId: opened.session.id, industryCode: packs.other, businessType: 'trading_company' }
    const before = await merchant.snapshot()

    for (const badOrigin of [null, '', 'null', 'https://evil.example.test']) {
      const res = await postConfirm(valid, { origin: badOrigin })
      expect(res.status).toBe(403)
      expect(await res.json()).toStrictEqual({ code: 'forbidden' })
    }

    for (const badType of [null, 'text/plain', 'application/x-www-form-urlencoded']) {
      const res = await postConfirm(valid, { contentType: badType })
      expect(res.status).toBe(415)
      expect(await res.json()).toStrictEqual({ code: 'invalid_input' })
    }

    const withQuery = await postConfirm(valid, { query: `?tenantId=${peer.tenantId}` })
    expect(withQuery.status).toBe(400)
    expect(await withQuery.json()).toStrictEqual({ code: 'invalid_input' })

    const baseJson = JSON.stringify(valid)
    const exactLimitRaw = `${baseJson}${' '.repeat(4096 - new TextEncoder().encode(baseJson).byteLength)}`
    const overLimit = await postConfirm(undefined, { rawBody: `${exactLimitRaw} ` })
    expect(overLimit.status).toBe(413)
    expect(await overLimit.json()).toStrictEqual({ code: 'invalid_input' })

    for (const badRaw of ['', '{', 'null', '[]', '"text"', '123']) {
      const res = await postConfirm(undefined, { rawBody: badRaw })
      expect(res.status).toBe(400)
      expect(await res.json()).toStrictEqual({ code: 'invalid_input' })
    }

    for (const invalidBody of [
      {},
      { sessionId: valid.sessionId, industryCode: valid.industryCode },
      { sessionId: valid.sessionId, businessType: valid.businessType },
      { industryCode: valid.industryCode, businessType: valid.businessType },
      { ...valid, tenantId: peer.tenantId },
      { ...valid, userId: peer.ownerId },
      { ...valid, actorId: peer.ownerId },
      { ...valid, industryPackVersion: '1.0' },
      { ...valid, version: '1.0' },
      { ...valid, currentStep: 'MARKETS' },
      { ...valid, sessionId: 'not-a-uuid' },
      { ...valid, industryCode: 'a' },
      { ...valid, industryCode: 'A3_HTTP_OTHER' },
      { ...valid, industryCode: ' a3_http_other' },
      { ...valid, industryCode: `a${'b'.repeat(40)}` },
      { ...valid, businessType: '' },
      { ...valid, businessType: 'Trading' },
      { ...valid, businessType: 'trading_company ' },
      { ...valid, businessType: 'a'.repeat(41) },
    ]) {
      const res = await postConfirm(invalidBody)
      expect(res.status).toBe(400)
      expect(await res.json()).toStrictEqual({ code: 'invalid_input' })
    }

    const protoRaw = JSON.stringify(valid).replace(/\}$/, ',"__proto__":{"role":"OWNER"}}')
    const protoRes = await postConfirm(undefined, { rawBody: protoRaw })
    expect(protoRes.status).toBe(400)
    expect(await protoRes.json()).toStrictEqual({ code: 'invalid_input' })

    // 用当前租户会话提交另一租户的 sessionId，按租户隔离返回 404，两侧均不写入
    const crossTenantSession = await postConfirm({ ...valid, sessionId: peerOpened.session.id })
    expect(crossTenantSession.status).toBe(404)
    expect(await crossTenantSession.json()).toStrictEqual({ code: 'not_found' })

    expect(await merchant.snapshot()).toStrictEqual(before)
    expect(await peer.snapshot()).toStrictEqual(peerBefore)

    // 恰好 4096 字节的合法同源 JSON 可正常确认
    const atLimit = await postConfirm(undefined, { rawBody: exactLimitRaw })
    expect(atLimit.status).toBe(200)
    expect(await atLimit.json()).toStrictEqual({ changed: true })
    expect(await peer.snapshot()).toStrictEqual(peerBefore)
  })

  it('拒绝未登录、无 fact.manage 写权限成员、停用成员、非本租户成员及停用或关闭的租户', async () => {
    const merchant = await seedTenantFixture('ONBOARDING')
    const outsider = await seedTenantFixture('ONBOARDING')
    const suspendedTenant = await seedTenantFixture('SUSPENDED')
    const closedTenant = await seedTenantFixture('CLOSED')

    await signInAs(merchant.tenantId, merchant.ownerId)
    const opened = await openSessionJson()
    const selection = { sessionId: opened.session.id, industryCode: packs.other, businessType: 'brand_owner' }
    const before = await merchant.snapshot()

    signOutCookie()
    getDb.mockClear()
    const unauth = await postConfirm(selection)
    expect(unauth.status).toBe(401)
    expect(await unauth.json()).toStrictEqual({ code: 'unauthenticated' })
    expect(getDb).not.toHaveBeenCalled()

    for (const [tid, uid] of [
      [merchant.tenantId, merchant.viewerId],
      [merchant.tenantId, merchant.salesId],
      [merchant.tenantId, merchant.suspendedEditorId],
      [merchant.tenantId, outsider.ownerId],
      [suspendedTenant.tenantId, suspendedTenant.ownerId],
      [closedTenant.tenantId, closedTenant.ownerId],
    ] as const) {
      await signInAs(tid, uid)
      const res = await postConfirm(selection)
      expect(res.status).toBe(403)
      expect(await res.json()).toStrictEqual({ code: 'forbidden' })
    }

    expect(await merchant.snapshot()).toStrictEqual(before)

    // 合法确认后，无写权限成员或租户被暂停时重放同样必须拒绝
    await signInAs(merchant.tenantId, merchant.editorId)
    const ok = await postConfirm(selection)
    expect(ok.status).toBe(200)
    expect(await ok.json()).toStrictEqual({ changed: true })
    const saved = await merchant.snapshot()

    await signInAs(merchant.tenantId, merchant.viewerId)
    const viewerReplay = await postConfirm(selection)
    expect(viewerReplay.status).toBe(403)
    expect(await viewerReplay.json()).toStrictEqual({ code: 'forbidden' })

    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1", [merchant.tenantId])
    })
    await signInAs(merchant.tenantId, merchant.ownerId)
    const suspendedReplay = await postConfirm(selection)
    expect(suspendedReplay.status).toBe(403)
    expect(await suspendedReplay.json()).toStrictEqual({ code: 'forbidden' })
    expect((await merchant.snapshot()).sessions).toStrictEqual(saved.sessions)
    expect((await merchant.snapshot()).events).toStrictEqual(saved.events)
  })

  it('向导缺失、目录选项失效、选择冲突或事务失败时零部分变更，恢复后重试仅生效一次且保留其他步骤草稿', async () => {
    const merchant = await seedTenantFixture('ONBOARDING')
    const peer = await seedTenantFixture('ONBOARDING')

    await signInAs(peer.tenantId, peer.ownerId)
    await openSessionJson()
    const peerBefore = await peer.snapshot()

    await signInAs(merchant.tenantId, merchant.ownerId)
    const emptyBefore = await merchant.snapshot()

    // 未开向导时提交不存在的 sessionId 返回 404，不隐式创建向导
    const missingRes = await postConfirm({ sessionId: randomUUID(), industryCode: packs.other, businessType: 'oem_factory' })
    expect(missingRes.status).toBe(404)
    expect(await missingRes.json()).toStrictEqual({ code: 'not_found' })
    expect(await merchant.snapshot()).toStrictEqual(emptyBefore)

    const opened = await openSessionJson()
    const sessionId = opened.session.id

    // 预置其他步骤草稿，确认推进时不得丢失
    await t.db.asTenant({ tenantId: merchant.tenantId, userId: merchant.ownerId, actor: 'MEMBER' }, async (tx) => {
      await tx.query('UPDATE onboarding_session SET step_data = $2::jsonb WHERE id = $1', [sessionId, JSON.stringify({ MARKETS: { primary: 'MY' } })])
    })
    const openedSnapshot = await merchant.snapshot()

    // 从目录读到可用选项后，提交前该版本退役（以及禁用、仅草稿、仅退役行业）均返回 412，零部分写入
    const beforeRetireDir = await readDirectoryJson()
    expect(beforeRetireDir.packs.map((p) => p.code)).toContain(packs.ephemeral)
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = $1", [packs.ephemeral])
    })
    for (const invalidPack of [packs.ephemeral, packs.disabled, packs.retired, packs.draft, 'a3_http_nonexistent']) {
      const res = await postConfirm({ sessionId, industryCode: invalidPack, businessType: 'oem_factory' })
      expect(res.status).toBe(412)
      expect(await res.json()).toStrictEqual({ code: 'precondition_failed' })
    }
    expect(await merchant.snapshot()).toStrictEqual(openedSnapshot)

    // 模拟数据库事务在写入 MARKETS 进入事件时中断：整笔事务原子回滚，不留半份绑定或进度，且不泄露数据库内部错误
    const selection = { sessionId, industryCode: packs.other, businessType: 'oem_factory' }
    await t.admin.exec(
      `ALTER TABLE onboarding_event ADD CONSTRAINT fixture_a3_http_tx_abort
         CHECK (tenant_id <> '${merchant.tenantId}'::uuid OR step <> 'MARKETS') NOT VALID`,
    )
    try {
      const aborted = await postConfirm(selection)
      expect(aborted.status).toBe(503)
      const abortedBody = await aborted.json()
      expect(abortedBody).toStrictEqual({ code: 'external_unavailable' })
      expect(JSON.stringify(abortedBody)).not.toContain('fixture_a3_http_tx_abort')
      expect(await merchant.snapshot()).toStrictEqual(openedSnapshot)
      expect(await openSessionJson()).toStrictEqual(opened)
    } finally {
      await t.admin.exec('ALTER TABLE onboarding_event DROP CONSTRAINT fixture_a3_http_tx_abort')
    }

    getDb.mockRejectedValueOnce(new Error('private connection string failure detail'))
    const dbDown = await postConfirm(selection)
    expect(dbDown.status).toBe(503)
    expect(await dbDown.json()).toStrictEqual({ code: 'external_unavailable' })
    expect(await merchant.snapshot()).toStrictEqual(openedSnapshot)

    // 恢复后重试仅成功一次，保留 MARKETS 草稿；之后改行业或改业务类型均返回 409 conflict 且不改写
    const succeeded = await postConfirm(selection)
    expect(succeeded.status).toBe(200)
    expect(await succeeded.json()).toStrictEqual({ changed: true })
    const committed = await merchant.snapshot()
    expect(committed.tenant).toMatchObject({ industry_pack: packs.other, industry_pack_version: '1.0' })
    expect(committed.sessions).toMatchObject([
      {
        id: sessionId,
        industry_pack: packs.other,
        industry_pack_version: '1.0',
        current_step: 'MARKETS',
        completed_steps: ['INDUSTRY'],
        step_data: { MARKETS: { primary: 'MY' }, INDUSTRY: { businessType: 'oem_factory' } },
      },
    ])
    expect(committed.events).toHaveLength(3)

    for (const conflicting of [
      { ...selection, businessType: 'wholesaler' },
      { ...selection, industryCode: packs.multi },
    ]) {
      const conflictRes = await postConfirm(conflicting)
      expect(conflictRes.status).toBe(409)
      expect(await conflictRes.json()).toStrictEqual({ code: 'conflict' })
    }
    expect(await merchant.snapshot()).toStrictEqual(committed)

    // 租户已有旧绑定或向导已不在首步时同样返回 409 conflict，零改动
    const prePinned = await seedTenantFixture('ONBOARDING')
    await signInAs(prePinned.tenantId, prePinned.ownerId)
    const prePinnedOpen = await openSessionJson()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE tenant SET status = 'ACTIVE', industry_pack = $2, industry_pack_version = '1.0' WHERE id = $1", [
        prePinned.tenantId,
        packs.other,
      ])
    })
    const prePinnedBefore = await prePinned.snapshot()
    const prePinnedRes = await postConfirm({
      sessionId: prePinnedOpen.session.id,
      industryCode: packs.other,
      businessType: 'oem_factory',
    })
    expect(prePinnedRes.status).toBe(409)
    expect(await prePinnedRes.json()).toStrictEqual({ code: 'conflict' })
    expect(await prePinned.snapshot()).toStrictEqual(prePinnedBefore)

    const wrongStep = await seedTenantFixture('ONBOARDING')
    await signInAs(wrongStep.tenantId, wrongStep.ownerId)
    const wrongStepOpen = await openSessionJson()
    await t.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE onboarding_session SET current_step = 'MARKETS' WHERE id = $1", [wrongStepOpen.session.id])
    })
    const wrongStepBefore = await wrongStep.snapshot()
    const wrongStepRes = await postConfirm({
      sessionId: wrongStepOpen.session.id,
      industryCode: packs.other,
      businessType: 'oem_factory',
    })
    expect(wrongStepRes.status).toBe(409)
    expect(await wrongStepRes.json()).toStrictEqual({ code: 'conflict' })
    expect(await wrongStep.snapshot()).toStrictEqual(wrongStepBefore)

    expect(await peer.snapshot()).toStrictEqual(peerBefore)
  })
})
