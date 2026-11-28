import type { ErrorCode, Permission, StaffRole } from '@platform/core'
import { AppError, ERROR_CODES, fromMajor, isPermission } from '@platform/core'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { describe, expect, it } from 'vitest'
import {
  type AdminProcedureSpec,
  type CursorPageResult,
  createPlatformApiServer,
  type OpsProcedureSpec,
  type PlatformApiServer,
  type SessionResolverResult,
} from '../src/index.ts'

interface JsonEnvelope<T = unknown> {
  readonly ok?: boolean
  readonly data?: T
  readonly error?: {
    readonly code: ErrorCode
    readonly message: string
  }
}

interface StaffSessionEntry {
  readonly staffId: string
  readonly staffRole: StaffRole
}

function createHarness(initialIso = '2026-11-28T05:00:00.000Z') {
  let currentMs = Date.parse(initialIso)
  const runtime: PlatformBackendRuntime = createPlatformBackendRuntime({
    now: () => new Date(currentMs),
  })

  const adminSessions = new Map<string, SessionResolverResult>()
  const staffSessions = new Map<string, StaffSessionEntry>()

  const server: PlatformApiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (token) => adminSessions.get(token) ?? null,
    resolveOpsStaffSession: (token) => staffSessions.get(token) ?? null,
  })

  const advanceMs = (ms: number) => {
    currentMs += ms
  }

  return {
    runtime,
    server,
    adminSessions,
    staffSessions,
    advanceMs,
    nowIso: () => new Date(currentMs).toISOString(),
  }
}

async function registerTenantOwner(runtime: PlatformBackendRuntime, opts: { email: string; userId: string; tenantName: string; tenantSlug: string }) {
  const otp = await runtime.tenancy.requestLoginOtp({ email: opts.email, ip: '203.0.113.10' })
  const code = otp.codeForLocalDevOnly ?? ''
  const reg = await runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code,
    userId: opts.userId,
    tenantName: opts.tenantName,
    tenantSlug: opts.tenantSlug,
    idempotencyKey: `test-reg-${opts.tenantSlug}-${opts.userId}`,
    ip: '203.0.113.10',
  })
  const ownerCtx = runtime.tenancy.switchTenantContext({
    userId: opts.userId,
    targetTenantId: reg.tenant.id,
    requestId: `test-req-${opts.userId}`,
  })
  return { ...reg, ownerCtx }
}

async function addMember(
  runtime: PlatformBackendRuntime,
  ownerCtx: Awaited<ReturnType<typeof registerTenantOwner>>['ownerCtx'],
  opts: { userId: string; email: string; role: 'ADMIN' | 'EDITOR' | 'SALES' | 'FINANCE' | 'VIEWER' },
) {
  const invite = await runtime.tenancy.inviteMember(ownerCtx, {
    email: opts.email,
    role: opts.role,
  })
  await runtime.tenancy.acceptInvite({
    inviteId: invite.id,
    userId: opts.userId,
    email: opts.email,
  })
  return runtime.tenancy.switchTenantContext({
    userId: opts.userId,
    targetTenantId: ownerCtx.tenantId,
    requestId: `test-req-${opts.userId}`,
  })
}

async function callAdminRpc<T = unknown>(
  server: PlatformApiServer,
  procedure: string,
  opts: {
    token?: string
    body?: Record<string, unknown>
    headers?: Record<string, string>
  } = {},
): Promise<{ status: number; json: JsonEnvelope<T> }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(opts.headers ?? {}),
  }
  if (opts.token !== undefined) {
    headers.authorization = `Bearer ${opts.token}`
  }
  const request = new Request(`https://admin.example.test/api/rpc/${procedure}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(opts.body ?? {}),
  })
  const response = await server.handleAdminFetch(request)
  const json = (await response.json()) as JsonEnvelope<T>
  return { status: response.status, json }
}

async function callOpsRpc<T = unknown>(
  server: PlatformApiServer,
  procedure: string,
  opts: {
    token?: string
    body?: Record<string, unknown>
    headers?: Record<string, string>
  } = {},
): Promise<{ status: number; json: JsonEnvelope<T> }> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(opts.headers ?? {}),
  }
  if (opts.token !== undefined) {
    headers.authorization = `Bearer ${opts.token}`
  }
  const request = new Request(`https://ops.example.test/api/rpc/${procedure}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(opts.body ?? {}),
  })
  const response = await server.handleOpsFetch(request)
  const json = (await response.json()) as JsonEnvelope<T>
  return { status: response.status, json }
}

async function expectAppError(fn: () => unknown | Promise<unknown>, expectedCode: ErrorCode): Promise<AppError> {
  try {
    await fn()
    expect.fail(`expected AppError(${expectedCode}) to be thrown`)
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    const appErr = err as AppError
    expect(appErr.code).toBe(expectedCode)
    return appErr
  }
}

describe('PKG-15 @platform/api-server: 零裸接口铁律与过程注册守卫', () => {
  it('预置后台过程数量 >= 10，覆盖开通向导、事实确认、询盘、报价、钱包、经营助手与自助诊断，且每项均有合法权限与读写模式', () => {
    const { server } = createHarness()
    const procedures = server.listAdminProcedures()

    expect(procedures.length).toBeGreaterThanOrEqual(10)
    const names = new Set<string>()
    for (const proc of procedures) {
      expect(proc.name.trim().length).toBeGreaterThan(0)
      expect(isPermission(proc.permission)).toBe(true)
      expect(['read', 'write']).toContain(proc.mode)
      expect(names.has(proc.name)).toBe(false)
      names.add(proc.name)
    }

    const expectedCoreProcedures = [
      'onboarding.startOrResume',
      'onboarding.advanceStep',
      'facts.confirm',
      'inquiries.list',
      'inquiries.draftReply',
      'quotes.createDraft',
      'quotes.approveAndSend',
      'wallet.getSnapshot',
      'assistant.chatTurn',
      'diagnostics.run',
    ]
    for (const procName of expectedCoreProcedures) {
      expect(names.has(procName)).toBe(true)
    }

    const opsProcedures = server.listOpsProcedures()
    expect(opsProcedures.length).toBeGreaterThanOrEqual(2)
    for (const opsProc of opsProcedures) {
      expect(opsProc.name.trim().length).toBeGreaterThan(0)
      expect(opsProc.allowedStaffRoles.length).toBeGreaterThan(0)
    }
  })

  it('registerAdminProcedure 拒绝空权限、非法权限或重名过程，registerOpsProcedure 拒绝空角色集合或重名过程', () => {
    const { server } = createHarness()

    expect(() => {
      server.registerAdminProcedure({
        name: 'naked.missingPermission',
        permission: '' as Permission,
        mode: 'read',
        handler: () => ({ ok: true }),
      })
    }).toThrow()

    expect(() => {
      server.registerAdminProcedure({
        name: 'naked.unknownPermission',
        permission: 'invalid.permission' as Permission,
        mode: 'write',
        handler: () => ({ ok: true }),
      })
    }).toThrow()

    expect(() => {
      server.registerAdminProcedure({
        name: 'inquiries.list',
        permission: 'inquiry.view',
        mode: 'read',
        handler: () => [],
      })
    }).toThrow()

    expect(() => {
      server.registerOpsProcedure({
        name: 'ops.nakedNoRoles',
        allowedStaffRoles: [],
        requiresCrossTenantTicket: true,
        handler: () => ({ ok: true }),
      })
    }).toThrow()

    const validOpsSpec: OpsProcedureSpec<Record<string, unknown>, { ok: boolean }> = {
      name: 'ops.customDuplicateTest',
      allowedStaffRoles: ['PLATFORM_ADMIN'],
      requiresCrossTenantTicket: false,
      handler: () => ({ ok: true }),
    }
    server.registerOpsProcedure(validOpsSpec)
    expect(() => server.registerOpsProcedure(validOpsSpec)).toThrow()
  })

  it('自定义注册的合法后台过程可经 handleAdminFetch 鉴权执行，未知过程返回 HTTP 404 not_found', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner-a@lumina-test.example',
      userId: 'user-owner-a',
      tenantName: 'Lumina Lighting A',
      tenantSlug: 'lumina-a',
    })
    adminSessions.set('test-token-owner-a', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
      locale: 'zh-CN',
      timeZone: 'Asia/Kuala_Lumpur',
    })

    const customSpec: AdminProcedureSpec<Record<string, unknown>, { echoedTenantId: string; note: string }> = {
      name: 'custom.echoContext',
      permission: 'fact.manage',
      mode: 'read',
      handler: (ctx, input) => ({
        echoedTenantId: ctx.tenantId,
        note: String(input.note ?? ''),
      }),
    }
    server.registerAdminProcedure(customSpec)

    const hit = await callAdminRpc<{ echoedTenantId: string; note: string }>(server, 'custom.echoContext', {
      token: 'test-token-owner-a',
      body: { note: 'hello-rpc' },
    })
    expect(hit.status).toBe(200)
    expect(hit.json.ok).toBe(true)
    expect(hit.json.data).toEqual({
      echoedTenantId: tenantA.tenant.id,
      note: 'hello-rpc',
    })

    const missing = await callAdminRpc(server, 'custom.doesNotExist', {
      token: 'test-token-owner-a',
      body: {},
    })
    expect(missing.status).toBe(404)
    expect(missing.json.error?.code).toBe('not_found')
  })
})

describe('PKG-15 @platform/api-server: ErrorCode -> HTTP 状态码与双语公开错误文案映射', () => {
  it('mapErrorCodeToHttpStatus 精确映射全部 24 个 ErrorCode 到 docs/API.md §4 约定状态码', () => {
    const { server } = createHarness()
    const expectedStatusMap: Record<ErrorCode, number> = {
      unauthenticated: 401,
      forbidden: 403,
      not_found: 404,
      invalid_input: 400,
      validation_failed: 422,
      conflict: 409,
      invalid_state: 409,
      invalid_transition: 409,
      idempotency_conflict: 409,
      precondition_failed: 412,
      rate_limited: 429,
      insufficient_balance: 402,
      budget_exceeded: 402,
      trust_level_required: 403,
      consent_required: 403,
      eligibility_required: 403,
      data_level_forbidden: 403,
      grant_required: 403,
      automation_paused: 409,
      gate_blocked: 422,
      fact_unconfirmed: 422,
      external_unavailable: 503,
      not_implemented: 501,
      internal: 500,
    }

    expect(Object.keys(expectedStatusMap).sort()).toEqual(Object.keys(ERROR_CODES).sort())
    for (const [code, expectedStatus] of Object.entries(expectedStatusMap) as Array<[ErrorCode, number]>) {
      expect(server.mapErrorCodeToHttpStatus(code)).toBe(expectedStatus)
    }
  })

  it('getLocalizedErrorMessage 对全部 ErrorCode 在 zh-CN 与 en 均返回非空双语可读文案', () => {
    const { server } = createHarness()
    for (const code of Object.keys(ERROR_CODES) as ErrorCode[]) {
      const zhMsg = server.getLocalizedErrorMessage(code, 'zh-CN')
      const enMsg = server.getLocalizedErrorMessage(code, 'en')
      expect(typeof zhMsg).toBe('string')
      expect(typeof enMsg).toBe('string')
      expect(zhMsg.trim().length).toBeGreaterThan(2)
      expect(enMsg.trim().length).toBeGreaterThan(2)
      expect(zhMsg).not.toBe(code)
      expect(enMsg).not.toBe(code)
      expect(zhMsg).not.toBe(enMsg)
    }
  })

  it('处理器抛出未知原生 Error 时 handleAdminFetch 返回 HTTP 500 internal 且绝不泄露内部堆栈或敏感信息', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner-err@lumina-test.example',
      userId: 'user-owner-err',
      tenantName: 'Err Tenant',
      tenantSlug: 'err-tenant',
    })
    adminSessions.set('test-token-owner-err', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
      locale: 'en',
    })

    server.registerAdminProcedure({
      name: 'custom.explodeNativeError',
      permission: 'fact.manage',
      mode: 'read',
      handler: () => {
        throw new Error('db connection stack secret detail: postgres://internal-host/prod')
      },
    })

    server.registerAdminProcedure({
      name: 'custom.throwAppError',
      permission: 'wallet.manage',
      mode: 'read',
      handler: () => {
        throw new AppError('insufficient_balance', 'raw internal balance error')
      },
    })

    const nativeRes = await callAdminRpc(server, 'custom.explodeNativeError', {
      token: 'test-token-owner-err',
      body: {},
    })
    expect(nativeRes.status).toBe(500)
    expect(nativeRes.json.error?.code).toBe('internal')
    expect(nativeRes.json.error?.message.trim().length).toBeGreaterThan(0)
    const serialized = JSON.stringify(nativeRes.json)
    expect(serialized).not.toContain('db connection stack')
    expect(serialized).not.toContain('secret detail')
    expect(serialized).not.toContain('postgres://')

    const appErrRes = await callAdminRpc(server, 'custom.throwAppError', {
      token: 'test-token-owner-err',
      body: {},
    })
    expect(appErrRes.status).toBe(402)
    expect(appErrRes.json.error?.code).toBe('insufficient_balance')
    expect(appErrRes.json.error?.message).toBe(server.getLocalizedErrorMessage('insufficient_balance', 'en'))
  })
})

describe('PKG-15 @platform/api-server: 会话鉴权与跨租户参数伪造隔离', () => {
  it('缺失 Authorization 头或携带无效会话令牌请求 handleAdminFetch 一律返回 HTTP 401 unauthenticated', async () => {
    const { server } = createHarness()

    const noHeader = await callAdminRpc(server, 'inquiries.list', { body: {} })
    expect(noHeader.status).toBe(401)
    expect(noHeader.json.error?.code).toBe('unauthenticated')

    const invalidHeader = await callAdminRpc(server, 'inquiries.list', {
      token: 'test-invalid-session-token-999',
      body: {},
    })
    expect(invalidHeader.status).toBe(401)
    expect(invalidHeader.json.error?.code).toBe('unauthenticated')

    const nonBearerReq = new Request('https://admin.example.test/api/rpc/inquiries.list', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Basic test-not-bearer',
      },
      body: JSON.stringify({}),
    })
    const nonBearerRes = await server.handleAdminFetch(nonBearerReq)
    expect(nonBearerRes.status).toBe(401)
    const nonBearerJson = (await nonBearerRes.json()) as JsonEnvelope
    expect(nonBearerJson.error?.code).toBe('unauthenticated')
  })

  it('Tenant A 会话在请求体蓄意伪造 tenantId 为 Tenant B 时，服务端强制绑定会话租户并只返回 Tenant A 的询盘与周报', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner-a@alpha-led.example',
      userId: 'user-alpha-owner',
      tenantName: 'Alpha LED',
      tenantSlug: 'alpha-led',
    })
    const tenantB = await registerTenantOwner(runtime, {
      email: 'owner-b@beta-app.example',
      userId: 'user-beta-owner',
      tenantName: 'Beta Appliance',
      tenantSlug: 'beta-app',
    })
    adminSessions.set('test-token-alpha-owner', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
      locale: 'zh-CN',
    })

    await runtime.crmInquiries.submitInquiry({
      tenantId: tenantA.tenant.id,
      idempotencyKey: 'test-inq-a-1',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Buyer Alpha',
      buyerEmail: 'buyer.alpha@importer-eu.example',
      buyerPhone: '+491701112233',
      message: 'Need CE datasheet and FOB quotation for 500pcs floodlight.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.11',
      resolvedCountryCode: 'DE',
    })
    await runtime.crmInquiries.submitInquiry({
      tenantId: tenantB.tenant.id,
      idempotencyKey: 'test-inq-b-1',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Buyer Beta Confidential',
      buyerEmail: 'buyer.beta@secret-client.example',
      buyerPhone: '+447700900123',
      message: 'Confidential Tenant B inquiry requesting CIF quote.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.22',
      resolvedCountryCode: 'GB',
    })

    runtime.growthOps.recordStorefrontVisit({
      tenantId: tenantB.tenant.id,
      pathname: '/products/kettle-pro',
      userAgent: 'Mozilla/5.0 Chrome/130.0',
      countryCode: 'GB',
    })

    const observedInputs: Record<string, unknown>[] = []
    let observedTenantId = ''
    server.registerAdminProcedure({
      name: 'custom.inspectSanitizedInput',
      permission: 'inquiry.view',
      mode: 'read',
      handler: (ctx, sanitizedInput) => {
        observedTenantId = ctx.tenantId
        observedInputs.push(sanitizedInput)
        return { tenantId: ctx.tenantId }
      },
    })

    const inspectRes = await callAdminRpc(server, 'custom.inspectSanitizedInput', {
      token: 'test-token-alpha-owner',
      body: { tenantId: tenantB.tenant.id, query: 'safe' },
    })
    expect(inspectRes.status).toBe(200)
    expect(observedTenantId).toBe(tenantA.tenant.id)
    expect(observedInputs).toHaveLength(1)
    expect(observedInputs[0]?.tenantId).not.toBe(tenantB.tenant.id)

    const inqRes = await callAdminRpc<Array<{ tenantId: string; buyerEmail: string }>>(server, 'inquiries.list', {
      token: 'test-token-alpha-owner',
      body: { tenantId: tenantB.tenant.id },
    })
    expect(inqRes.status).toBe(200)
    expect(inqRes.json.data).toHaveLength(1)
    expect(inqRes.json.data?.[0]?.tenantId).toBe(tenantA.tenant.id)
    expect(inqRes.json.data?.[0]?.buyerEmail).toBe('buyer.alpha@importer-eu.example')
    expect(JSON.stringify(inqRes.json.data)).not.toContain('buyer.beta@secret-client.example')

    const digestRes = await callAdminRpc<{ tenantId: string; totalVisits: number; totalInquiries: number }>(server, 'analytics.weeklyDigest', {
      token: 'test-token-alpha-owner',
      body: { tenantId: tenantB.tenant.id },
    })
    expect(digestRes.status).toBe(200)
    expect(digestRes.json.data?.tenantId).toBe(tenantA.tenant.id)
    expect(digestRes.json.data?.totalVisits).toBe(0)
  })

  it('Tenant A 会话伪造 tenantId 尝试确认 Tenant B 的草稿事实时返回 HTTP 404 或 403，且 Tenant B 事实保持 DRAFT', async () => {
    const { runtime, server, adminSessions, nowIso } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner-a@fact-iso.example',
      userId: 'user-fact-a',
      tenantName: 'Fact Tenant A',
      tenantSlug: 'fact-tenant-a',
    })
    const tenantB = await registerTenantOwner(runtime, {
      email: 'owner-b@fact-iso.example',
      userId: 'user-fact-b',
      tenantName: 'Fact Tenant B',
      tenantSlug: 'fact-tenant-b',
    })
    adminSessions.set('test-token-fact-a', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
    })

    const draftFactB = await runtime.catalogFacts.createCandidateFact({
      tenantId: tenantB.tenant.id,
      actor: { type: 'AI', id: 'intake.extract' },
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'company_name',
      value: { t: 'text', text: 'Beta Private Factory Ltd' },
      sourceKind: 'MERCHANT_INPUT',
    })

    const res = await callAdminRpc(server, 'facts.confirm', {
      token: 'test-token-fact-a',
      body: {
        tenantId: tenantB.tenant.id,
        factId: draftFactB.id,
        confirmedAtIso: nowIso(),
      },
    })
    expect([403, 404]).toContain(res.status)
    expect(['forbidden', 'not_found']).toContain(res.json.error?.code)

    const confirmedInB = await runtime.catalogFacts.readerForTenant(tenantB.tenant.id).confirmedFor('COMPANY', null)
    expect(confirmedInB).toHaveLength(0)
  })

  it('Tenant A 会话伪造 tenantId 尝试批准或操作 Tenant B 的报价单时返回 HTTP 404 或 403，且 Tenant B 报价单保持 DRAFT', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner-a@quote-iso.example',
      userId: 'user-quote-a',
      tenantName: 'Quote Tenant A',
      tenantSlug: 'quote-tenant-a',
    })
    const tenantB = await registerTenantOwner(runtime, {
      email: 'owner-b@quote-iso.example',
      userId: 'user-quote-b',
      tenantName: 'Quote Tenant B',
      tenantSlug: 'quote-tenant-b',
    })
    adminSessions.set('test-token-quote-a', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
    })

    const payoutB = await runtime.tradePayments.proposePayoutAccount(tenantB.ownerCtx, {
      channel: 'AIRWALLEX_DIRECT',
      beneficiaryName: 'Beta Trade Co',
      maskedAccountDisplay: '****8821',
      stepUpVerified: true,
      ownerConsented: true,
    })
    const quoteB = await runtime.tradePayments.createQuoteDraft(tenantB.ownerCtx, {
      inquiryId: 'inq-b-001',
      currency: 'USD',
      incoterm: 'FOB',
      lines: [{ sku: 'LED-HB-100', description: '100W High Bay Light', quantity: 100, unitPriceMinor: 3500 }],
      payoutAccountId: payoutB.id,
      validUntilIso: '2026-12-30T00:00:00.000Z',
    })

    const hijackRes = await callAdminRpc(server, 'quotes.approveAndSend', {
      token: 'test-token-quote-a',
      body: {
        tenantId: tenantB.tenant.id,
        quoteId: quoteB.id,
      },
    })
    expect([403, 404]).toContain(hijackRes.status)
    expect(['forbidden', 'not_found']).toContain(hijackRes.json.error?.code)

    await expectAppError(() => runtime.tradePayments.viewQuoteByBuyerToken(quoteB.buyerViewToken), 'invalid_state')
  })
})

describe('PKG-15 @platform/api-server: RBAC 权限矩阵、VIEWER 脱敏与步进验证 (2FA)', () => {
  it('VIEWER 只读角色调用写过程（推进向导、确认事实、回复询盘、批准报价）全部返回 HTTP 403 forbidden', async () => {
    const { runtime, server, adminSessions, nowIso } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@rbac.example',
      userId: 'user-rbac-owner',
      tenantName: 'RBAC Co',
      tenantSlug: 'rbac-co',
    })
    const viewerCtx = await addMember(runtime, tenantA.ownerCtx, {
      userId: 'user-rbac-viewer',
      email: 'viewer@rbac.example',
      role: 'VIEWER',
    })
    adminSessions.set('test-token-rbac-viewer', {
      userId: viewerCtx.userId,
      tenantId: viewerCtx.tenantId,
    })

    const draftFact = await runtime.catalogFacts.createCandidateFact({
      tenantId: tenantA.tenant.id,
      actor: { type: 'AI', id: 'intake.extract' },
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'company_name',
      value: { t: 'text', text: 'RBAC Co Ltd' },
      sourceKind: 'MERCHANT_INPUT',
    })
    const payout = await runtime.tradePayments.proposePayoutAccount(tenantA.ownerCtx, {
      channel: 'AIRWALLEX_DIRECT',
      beneficiaryName: 'RBAC Co Ltd',
      maskedAccountDisplay: '****9910',
      stepUpVerified: true,
      ownerConsented: true,
    })
    const quote = await runtime.tradePayments.createQuoteDraft(tenantA.ownerCtx, {
      inquiryId: 'inq-rbac-1',
      currency: 'USD',
      incoterm: 'FOB',
      lines: [{ sku: 'LAMP-01', description: 'LED Lamp', quantity: 50, unitPriceMinor: 1200 }],
      payoutAccountId: payout.id,
      validUntilIso: '2026-12-30T00:00:00.000Z',
    })

    const advanceRes = await callAdminRpc(server, 'onboarding.advanceStep', {
      token: 'test-token-rbac-viewer',
      body: { completedStep: 'SELECT_INDUSTRY' },
    })
    expect(advanceRes.status).toBe(403)
    expect(advanceRes.json.error?.code).toBe('forbidden')

    const confirmRes = await callAdminRpc(server, 'facts.confirm', {
      token: 'test-token-rbac-viewer',
      body: { factId: draftFact.id, confirmedAtIso: nowIso() },
    })
    expect(confirmRes.status).toBe(403)
    expect(confirmRes.json.error?.code).toBe('forbidden')

    const replyRes = await callAdminRpc(server, 'inquiries.draftReply', {
      token: 'test-token-rbac-viewer',
      body: { inquiryId: 'inq-rbac-1', referencedFactIds: [], templateBody: 'Thank you' },
    })
    expect(replyRes.status).toBe(403)
    expect(replyRes.json.error?.code).toBe('forbidden')

    const approveQuoteRes = await callAdminRpc(server, 'quotes.approveAndSend', {
      token: 'test-token-rbac-viewer',
      body: { quoteId: quote.id },
    })
    expect(approveQuoteRes.status).toBe(403)
    expect(approveQuoteRes.json.error?.code).toBe('forbidden')
  })

  it('VIEWER 调用 inquiries.list 返回 HTTP 200 且买家邮箱与电话被彻底脱敏，而 OWNER 可读完整联系方式', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@redact.example',
      userId: 'user-redact-owner',
      tenantName: 'Redact Lighting',
      tenantSlug: 'redact-lighting',
    })
    const viewerCtx = await addMember(runtime, tenantA.ownerCtx, {
      userId: 'user-redact-viewer',
      email: 'viewer@redact.example',
      role: 'VIEWER',
    })
    adminSessions.set('test-token-redact-owner', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
    })
    adminSessions.set('test-token-redact-viewer', {
      userId: viewerCtx.userId,
      tenantId: viewerCtx.tenantId,
    })

    const rawBuyerEmail = 'klaus.muller@german-importer.de'
    const rawBuyerPhone = '+491701234567'
    await runtime.crmInquiries.submitInquiry({
      tenantId: tenantA.tenant.id,
      idempotencyKey: 'test-redact-inq-1',
      entryKind: 'QUOTE_FORM',
      buyerName: 'Klaus Muller',
      buyerEmail: rawBuyerEmail,
      buyerPhone: rawBuyerPhone,
      message: `Please email quote to ${rawBuyerEmail} or call ${rawBuyerPhone} for MOQ 200.`,
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.33',
      resolvedCountryCode: 'DE',
    })

    const viewerRes = await callAdminRpc<Array<{ buyerEmail: string; buyerPhone: string | null; message: string }>>(server, 'inquiries.list', {
      token: 'test-token-redact-viewer',
      body: {},
    })
    expect(viewerRes.status).toBe(200)
    expect(viewerRes.json.data).toHaveLength(1)
    const viewerSerialized = JSON.stringify(viewerRes.json.data)
    expect(viewerSerialized).not.toContain(rawBuyerEmail)
    expect(viewerSerialized).not.toContain(rawBuyerPhone)
    expect(viewerRes.json.data?.[0]?.buyerEmail).not.toBe(rawBuyerEmail)

    const ownerRes = await callAdminRpc<Array<{ buyerEmail: string; buyerPhone: string | null }>>(server, 'inquiries.list', {
      token: 'test-token-redact-owner',
      body: {},
    })
    expect(ownerRes.status).toBe(200)
    expect(ownerRes.json.data).toHaveLength(1)
    expect(ownerRes.json.data?.[0]?.buyerEmail).toBe(rawBuyerEmail)
    expect(ownerRes.json.data?.[0]?.buyerPhone).toBe(rawBuyerPhone)
  })

  it('RBAC 矩阵拦截未授权跨角色操作（EDITOR 查询盘、SALES 改收款户、FINANCE 无 ownerConsented）', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@matrix.example',
      userId: 'user-matrix-owner',
      tenantName: 'Matrix Mfg',
      tenantSlug: 'matrix-mfg',
    })
    const editorCtx = await addMember(runtime, tenantA.ownerCtx, {
      userId: 'user-matrix-editor',
      email: 'editor@matrix.example',
      role: 'EDITOR',
    })
    const salesCtx = await addMember(runtime, tenantA.ownerCtx, {
      userId: 'user-matrix-sales',
      email: 'sales@matrix.example',
      role: 'SALES',
    })
    const financeCtx = await addMember(runtime, tenantA.ownerCtx, {
      userId: 'user-matrix-finance',
      email: 'finance@matrix.example',
      role: 'FINANCE',
    })

    adminSessions.set('test-token-matrix-owner', { userId: tenantA.owner.userId, tenantId: tenantA.tenant.id })
    adminSessions.set('test-token-matrix-editor', { userId: editorCtx.userId, tenantId: editorCtx.tenantId })
    adminSessions.set('test-token-matrix-sales', { userId: salesCtx.userId, tenantId: salesCtx.tenantId })
    adminSessions.set('test-token-matrix-finance', { userId: financeCtx.userId, tenantId: financeCtx.tenantId })

    const editorListInq = await callAdminRpc(server, 'inquiries.list', {
      token: 'test-token-matrix-editor',
      body: {},
    })
    expect(editorListInq.status).toBe(403)
    expect(editorListInq.json.error?.code).toBe('forbidden')

    await runtime.tenancy.recordStepUpAuth(salesCtx)
    const salesPayout = await callAdminRpc(server, 'payoutAccounts.propose', {
      token: 'test-token-matrix-sales',
      body: {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'Rogue Sales',
        maskedAccountDisplay: '****1111',
      },
    })
    expect(salesPayout.status).toBe(403)
    expect(salesPayout.json.error?.code).toBe('forbidden')

    await runtime.tenancy.recordStepUpAuth(financeCtx)
    const financeWithoutConsent = await callAdminRpc(server, 'payoutAccounts.propose', {
      token: 'test-token-matrix-finance',
      body: {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'Matrix Mfg',
        maskedAccountDisplay: '****2222',
        ownerConsented: false,
      },
    })
    expect(financeWithoutConsent.status).toBe(403)
    expect(financeWithoutConsent.json.error?.code).toBe('forbidden')

    const ownerWallet = await callAdminRpc(server, 'wallet.getSnapshot', {
      token: 'test-token-matrix-owner',
      body: {},
    })
    expect(ownerWallet.status).toBe(200)

    const ownerDiag = await callAdminRpc<{ items: unknown[] }>(server, 'diagnostics.run', {
      token: 'test-token-matrix-owner',
      body: {},
    })
    expect(ownerDiag.status).toBe(200)
    expect(ownerDiag.json.data?.items).toHaveLength(4)

    const ownerAssist = await callAdminRpc<{ mode: string }>(server, 'assistant.chatTurn', {
      token: 'test-token-matrix-owner',
      body: { utterance: '本周有多少访问量和询盘？' },
    })
    expect(ownerAssist.status).toBe(200)
    expect(ownerAssist.json.data?.mode).toBe('DIRECT_READONLY_ANSWER')
  })

  it('高敏过程（绑定收款户、导出询盘 CSV、停用租户）未执行 recordStepUpAuth 时返回 HTTP 401 或 403', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@stepup-block.example',
      userId: 'user-stepup-block',
      tenantName: 'StepUp Block Co',
      tenantSlug: 'stepup-block',
    })
    adminSessions.set('test-token-stepup-block', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
    })

    const payoutRes = await callAdminRpc(server, 'payoutAccounts.propose', {
      token: 'test-token-stepup-block',
      body: {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'StepUp Block Co',
        maskedAccountDisplay: '****4455',
        ownerConsented: true,
      },
    })
    expect([401, 403]).toContain(payoutRes.status)
    expect(['unauthenticated', 'forbidden']).toContain(payoutRes.json.error?.code)

    const exportRes = await callAdminRpc(server, 'inquiries.exportCsv', {
      token: 'test-token-stepup-block',
      body: {},
    })
    expect([401, 403]).toContain(exportRes.status)
    expect(['unauthenticated', 'forbidden']).toContain(exportRes.json.error?.code)

    const deactivateRes = await callAdminRpc(server, 'tenant.deactivateAndPurge', {
      token: 'test-token-stepup-block',
      body: {},
    })
    expect([401, 403]).toContain(deactivateRes.status)
    expect(['unauthenticated', 'forbidden']).toContain(deactivateRes.json.error?.code)
    expect(runtime.tenancy.getTenant(tenantA.tenant.id)?.status).toBe('ACTIVE')
  })

  it('完成 recordStepUpAuth 后高敏过程（绑定收款户、导出询盘 CSV、停用并清除租户）全部放行返回 HTTP 200', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@stepup-pass.example',
      userId: 'user-stepup-pass',
      tenantName: 'StepUp Pass Co',
      tenantSlug: 'stepup-pass',
    })
    adminSessions.set('test-token-stepup-pass', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
    })

    await runtime.crmInquiries.submitInquiry({
      tenantId: tenantA.tenant.id,
      idempotencyKey: 'test-export-inq-1',
      entryKind: 'CONTACT_FORM',
      buyerName: 'Helena Berg',
      buyerEmail: 'helena@nordic-lighting.se',
      message: 'Requesting datasheet and CIF Stockholm quote.',
      turnstileVerified: true,
      hasValidMxRecord: true,
      sourceIpForRateLimit: '198.51.100.44',
      resolvedCountryCode: 'SE',
    })

    await runtime.tenancy.recordStepUpAuth(tenantA.ownerCtx)

    const payoutRes = await callAdminRpc<{ id: string; status: string }>(server, 'payoutAccounts.propose', {
      token: 'test-token-stepup-pass',
      body: {
        channel: 'AIRWALLEX_DIRECT',
        beneficiaryName: 'StepUp Pass Co',
        maskedAccountDisplay: '****7788',
        ownerConsented: true,
      },
    })
    expect(payoutRes.status).toBe(200)
    expect(payoutRes.json.data?.status).toBe('ACTIVE_LOCKED')

    const exportRes = await callAdminRpc<string>(server, 'inquiries.exportCsv', {
      token: 'test-token-stepup-pass',
      body: {},
    })
    expect(exportRes.status).toBe(200)
    expect(String(exportRes.json.data)).toContain('helena@nordic-lighting.se')

    const deactivateRes = await callAdminRpc<{ completed: boolean }>(server, 'tenant.deactivateAndPurge', {
      token: 'test-token-stepup-pass',
      body: {},
    })
    expect(deactivateRes.status).toBe(200)
    expect(deactivateRes.json.data?.completed).toBe(true)
    expect(runtime.tenancy.getTenant(tenantA.tenant.id)?.status).toBe('DELETED')
  })
})

describe('PKG-15 @platform/api-server: 写接口幂等键重放缓存与游标分页校验', () => {
  it('idempotentWrite 写过程带相同 x-idempotency-key 与相同载荷连发两次时，handler 仅执行 1 次并返回一致结果', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@idem.example',
      userId: 'user-idem-owner',
      tenantName: 'Idem Corp',
      tenantSlug: 'idem-corp',
    })
    adminSessions.set('test-token-idem-a', {
      userId: tenantA.owner.userId,
      tenantId: tenantA.tenant.id,
    })

    let executionCount = 0
    server.registerAdminProcedure({
      name: 'custom.idempotentWriteOp',
      permission: 'fact.manage',
      mode: 'write',
      idempotentWrite: true,
      handler: (ctx, input) => {
        executionCount += 1
        return {
          tenantId: ctx.tenantId,
          executionCount,
          sku: String(input.sku ?? ''),
        }
      },
    })

    const first = await callAdminRpc<{ tenantId: string; executionCount: number; sku: string }>(server, 'custom.idempotentWriteOp', {
      token: 'test-token-idem-a',
      headers: { 'x-idempotency-key': 'idem-key-alpha-01' },
      body: { sku: 'LED-PRO-200', qty: 10 },
    })
    expect(first.status).toBe(200)
    expect(first.json.data).toEqual({
      tenantId: tenantA.tenant.id,
      executionCount: 1,
      sku: 'LED-PRO-200',
    })

    const replay = await callAdminRpc<{ tenantId: string; executionCount: number; sku: string }>(server, 'custom.idempotentWriteOp', {
      token: 'test-token-idem-a',
      headers: { 'x-idempotency-key': 'idem-key-alpha-01' },
      body: { sku: 'LED-PRO-200', qty: 10 },
    })
    expect(replay.status).toBe(200)
    expect(replay.json.data).toEqual(first.json.data)
    expect(executionCount).toBe(1)
  })

  it('idempotentWrite 同一幂等键更换不同载荷重放返回 HTTP 409 idempotency_conflict，不同租户同键互不冲突', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner-a@idem-conflict.example',
      userId: 'user-idem-ca',
      tenantName: 'Idem Conflict A',
      tenantSlug: 'idem-conflict-a',
    })
    const tenantB = await registerTenantOwner(runtime, {
      email: 'owner-b@idem-conflict.example',
      userId: 'user-idem-cb',
      tenantName: 'Idem Conflict B',
      tenantSlug: 'idem-conflict-b',
    })
    adminSessions.set('test-token-idem-ca', { userId: tenantA.owner.userId, tenantId: tenantA.tenant.id })
    adminSessions.set('test-token-idem-cb', { userId: tenantB.owner.userId, tenantId: tenantB.tenant.id })

    let calls = 0
    server.registerAdminProcedure({
      name: 'custom.idempotentConflictOp',
      permission: 'product.manage',
      mode: 'write',
      idempotentWrite: true,
      handler: (ctx, input) => {
        calls += 1
        return { tenantId: ctx.tenantId, calls, model: String(input.model ?? '') }
      },
    })

    const okA = await callAdminRpc(server, 'custom.idempotentConflictOp', {
      token: 'test-token-idem-ca',
      headers: { 'x-idempotency-key': 'shared-idem-key-01' },
      body: { model: 'M-100' },
    })
    expect(okA.status).toBe(200)
    expect(calls).toBe(1)

    const conflictA = await callAdminRpc(server, 'custom.idempotentConflictOp', {
      token: 'test-token-idem-ca',
      headers: { 'x-idempotency-key': 'shared-idem-key-01' },
      body: { model: 'M-200-MUTATED' },
    })
    expect(conflictA.status).toBe(409)
    expect(conflictA.json.error?.code).toBe('idempotency_conflict')
    expect(calls).toBe(1)

    const okB = await callAdminRpc<{ tenantId: string; calls: number; model: string }>(server, 'custom.idempotentConflictOp', {
      token: 'test-token-idem-cb',
      headers: { 'x-idempotency-key': 'shared-idem-key-01' },
      body: { model: 'M-999-B' },
    })
    expect(okB.status).toBe(200)
    expect(okB.json.data).toEqual({
      tenantId: tenantB.tenant.id,
      calls: 2,
      model: 'M-999-B',
    })
  })

  it('idempotentWrite 支持请求体 idempotencyKey 字段完成重放缓存与冲突拒绝', async () => {
    const { runtime, server, adminSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@idem-body.example',
      userId: 'user-idem-body',
      tenantName: 'Idem Body Corp',
      tenantSlug: 'idem-body-corp',
    })
    adminSessions.set('test-token-idem-body', { userId: tenantA.owner.userId, tenantId: tenantA.tenant.id })

    let count = 0
    server.registerAdminProcedure({
      name: 'custom.idempotentBodyKeyOp',
      permission: 'fact.manage',
      mode: 'write',
      idempotentWrite: true,
      handler: (_ctx, input) => {
        count += 1
        return { count, tag: String(input.tag ?? '') }
      },
    })

    const r1 = await callAdminRpc<{ count: number; tag: string }>(server, 'custom.idempotentBodyKeyOp', {
      token: 'test-token-idem-body',
      body: { idempotencyKey: 'body-idem-99', tag: 'stable' },
    })
    const r2 = await callAdminRpc<{ count: number; tag: string }>(server, 'custom.idempotentBodyKeyOp', {
      token: 'test-token-idem-body',
      body: { idempotencyKey: 'body-idem-99', tag: 'stable' },
    })
    expect(r1.status).toBe(200)
    expect(r2.status).toBe(200)
    expect(r2.json.data).toEqual(r1.json.data)
    expect(count).toBe(1)

    const r3 = await callAdminRpc(server, 'custom.idempotentBodyKeyOp', {
      token: 'test-token-idem-body',
      body: { idempotencyKey: 'body-idem-99', tag: 'changed' },
    })
    expect(r3.status).toBe(409)
    expect(r3.json.error?.code).toBe('idempotency_conflict')
  })

  it('paginateByCursor 对 limit=0 或 limit=101 抛 invalid_input (HTTP 400)，正常游标翻页不漏行不重行', async () => {
    const { server } = createHarness()
    const rows = [
      { id: 'row-1', label: 'A' },
      { id: 'row-2', label: 'B' },
      { id: 'row-3', label: 'C' },
      { id: 'row-4', label: 'D' },
      { id: 'row-5', label: 'E' },
    ] as const

    await expectAppError(() => server.paginateByCursor(rows, { limit: 0 }), 'invalid_input')
    await expectAppError(() => server.paginateByCursor(rows, { limit: 101 }), 'invalid_input')
    await expectAppError(() => server.paginateByCursor(rows, { limit: -5 }), 'invalid_input')

    const collectedIds: string[] = []
    let cursor: string | null | undefined = null
    let pages = 0

    do {
      const page: CursorPageResult<{ readonly id: string; readonly label: string }> = server.paginateByCursor(rows, { cursor, limit: 2 })
      pages += 1
      for (const item of page.items) {
        collectedIds.push(item.id)
      }
      cursor = page.nextCursor
    } while (cursor !== null)

    expect(pages).toBe(3)
    expect(collectedIds).toEqual(['row-1', 'row-2', 'row-3', 'row-4', 'row-5'])
    expect(server.paginateByCursor([], { limit: 20 })).toEqual({ items: [], nextCursor: null })
  })
})

describe('PKG-15 @platform/api-server: 平台运营台 handleOpsFetch 角色限定与跨租户工单强制审计 (I1/I2 + R-046)', () => {
  it('handleOpsFetch 拒绝无效员工会话并返回 401；SUPPORT 越权执行紧急冻结或财务冲正返回 HTTP 403 forbidden', async () => {
    const { runtime, server, staffSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@ops-rbac.example',
      userId: 'user-ops-rbac',
      tenantName: 'Ops Target Co',
      tenantSlug: 'ops-target-co',
    })
    staffSessions.set('test-staff-support', { staffId: 'staff-sup-01', staffRole: 'SUPPORT' })
    staffSessions.set('test-staff-finance', { staffId: 'staff-fin-01', staffRole: 'FINANCE_OPS' })

    const unauthOps = await callOpsRpc(server, 'ops.emergencyFreezeTenant', {
      body: { tenantId: tenantA.tenant.id, ticketId: 'TICKET-1', reason: 'phishing' },
    })
    expect(unauthOps.status).toBe(401)
    expect(unauthOps.json.error?.code).toBe('unauthenticated')

    const supportFreeze = await callOpsRpc(server, 'ops.emergencyFreezeTenant', {
      token: 'test-staff-support',
      body: { tenantId: tenantA.tenant.id, ticketId: 'TICKET-101', reason: 'suspected abuse' },
    })
    expect(supportFreeze.status).toBe(403)
    expect(supportFreeze.json.error?.code).toBe('forbidden')
    expect(runtime.growthOps.isTenantEmergencyFrozen(tenantA.tenant.id)).toBe(false)

    const financeFreeze = await callOpsRpc(server, 'ops.emergencyFreezeTenant', {
      token: 'test-staff-finance',
      body: { tenantId: tenantA.tenant.id, ticketId: 'TICKET-102', reason: 'billing check' },
    })
    expect(financeFreeze.status).toBe(403)
    expect(financeFreeze.json.error?.code).toBe('forbidden')

    const supportFinanceAdjust = await callOpsRpc(server, 'ops.postDisputeAdjustment', {
      token: 'test-staff-support',
      body: {
        tenantId: tenantA.tenant.id,
        ticketId: 'TICKET-103',
        reason: 'customer asked credit',
        creditMicros: 500_000,
        idempotencyKey: 'test-adj-sup-1',
      },
    })
    expect(supportFinanceAdjust.status).toBe(403)
    expect(supportFinanceAdjust.json.error?.code).toBe('forbidden')
  })

  it('requiresCrossTenantTicket 为 true 的运营台操作缺少 ticketId 或 reason 返回 HTTP 400 或 422 且不执行冻结', async () => {
    const { runtime, server, staffSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@ops-ticket.example',
      userId: 'user-ops-ticket',
      tenantName: 'Ops Ticket Co',
      tenantSlug: 'ops-ticket-co',
    })
    staffSessions.set('test-staff-admin', { staffId: 'staff-adm-01', staffRole: 'PLATFORM_ADMIN' })

    const missingTicket = await callOpsRpc(server, 'ops.emergencyFreezeTenant', {
      token: 'test-staff-admin',
      body: { tenantId: tenantA.tenant.id, reason: 'phishing site detected' },
    })
    expect([400, 422]).toContain(missingTicket.status)
    expect(['invalid_input', 'validation_failed']).toContain(missingTicket.json.error?.code)

    const missingReason = await callOpsRpc(server, 'ops.emergencyFreezeTenant', {
      token: 'test-staff-admin',
      body: { tenantId: tenantA.tenant.id, ticketId: 'SEC-2026-88', reason: '   ' },
    })
    expect([400, 422]).toContain(missingReason.status)
    expect(['invalid_input', 'validation_failed']).toContain(missingReason.json.error?.code)
    expect(runtime.growthOps.isTenantEmergencyFrozen(tenantA.tenant.id)).toBe(false)
  })

  it('PLATFORM_ADMIN 带齐工单号与理由执行紧急冻结返回 HTTP 200，验证冻结状态与 I3 审计链完整留痕', async () => {
    const { runtime, server, staffSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@ops-freeze.example',
      userId: 'user-ops-freeze',
      tenantName: 'Abuse Target Co',
      tenantSlug: 'abuse-target-co',
    })
    staffSessions.set('test-staff-admin-ok', { staffId: 'staff-adm-02', staffRole: 'PLATFORM_ADMIN' })

    const freezeRes = await callOpsRpc<{ siteFrozen: boolean; automationsPaused: boolean; cancelledSlots: number }>(server, 'ops.emergencyFreezeTenant', {
      token: 'test-staff-admin-ok',
      body: {
        tenantId: tenantA.tenant.id,
        ticketId: 'INC-2026-0912',
        reason: 'Confirmed counterfeit luxury brand landing page',
      },
    })

    expect(freezeRes.status).toBe(200)
    expect(freezeRes.json.data?.siteFrozen).toBe(true)
    expect(freezeRes.json.data?.automationsPaused).toBe(true)
    expect(runtime.growthOps.isTenantEmergencyFrozen(tenantA.tenant.id)).toBe(true)

    const integrity = runtime.growthOps.auditLedger.verifyChainIntegrity()
    expect(integrity.intact).toBe(true)

    const tenantAudits = runtime.growthOps.auditLedger.queryForTenant(tenantA.tenant.id)
    const ticketAudit = tenantAudits.find((rec) => rec.actorKind === 'STAFF' && rec.actorId === 'staff-adm-02' && rec.safeMetadata.ticketId === 'INC-2026-0912')
    expect(ticketAudit).toBeDefined()
    expect(ticketAudit?.safeMetadata.reason).toBe('Confirmed counterfeit luxury brand landing page')
  })

  it('FINANCE_OPS 按 R-046 带工单号执行财务账单冲正调整返回 HTTP 200 并写入完整 I3 审计链', async () => {
    const { runtime, server, staffSessions } = createHarness()
    const tenantA = await registerTenantOwner(runtime, {
      email: 'owner@ops-fin.example',
      userId: 'user-ops-fin',
      tenantName: 'Finance Ops Target',
      tenantSlug: 'finance-ops-target',
    })
    await runtime.wallet.topup({
      tenantId: tenantA.tenant.id,
      amount: fromMajor('20', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'test-topup-ops-fin-1',
    })
    staffSessions.set('test-staff-fin-ok', { staffId: 'staff-fin-02', staffRole: 'FINANCE_OPS' })

    const adjRes = await callOpsRpc<{ deltaMicros: number; balanceAfterMicros: number }>(server, 'ops.postDisputeAdjustment', {
      token: 'test-staff-fin-ok',
      body: {
        tenantId: tenantA.tenant.id,
        ticketId: 'FIN-2026-041',
        reason: 'Approved billing dispute credit',
        creditMicros: 1_500_000,
        idempotencyKey: 'test-ops-fin-adj-01',
      },
    })

    expect(adjRes.status).toBe(200)
    expect(adjRes.json.data?.deltaMicros).toBe(1_500_000)
    expect(runtime.wallet.getWalletSnapshot(tenantA.tenant.id).availableMicros).toBe(21_500_000)

    const integrity = runtime.growthOps.auditLedger.verifyChainIntegrity()
    expect(integrity.intact).toBe(true)

    const tenantAudits = runtime.growthOps.auditLedger.queryForTenant(tenantA.tenant.id)
    const finAudit = tenantAudits.find((rec) => rec.actorKind === 'STAFF' && rec.actorId === 'staff-fin-02' && rec.safeMetadata.ticketId === 'FIN-2026-041')
    expect(finAudit).toBeDefined()
  })
})
