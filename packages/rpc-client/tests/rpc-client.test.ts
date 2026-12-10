import { createPlatformApiServer, type PlatformApiServer, type SessionResolverResult } from '@platform/api-server'
import type { CertificateRecord, LedgerFactEntry, ProductCatalogItem } from '@platform/catalog-facts'
import { type ErrorCode, fromMajor, isPermission, type StaffRole } from '@platform/core'
import {
  createVisualEditorEngine,
  type EditorPageRecord,
  type PreviewLinkGrant,
  type VersionDiffSummary,
  type VisualEditorEngine,
} from '@platform/editor-engine'
import type { ComplianceDsrTicket, ConnectedSocialAccount, PlannedSocialSlot } from '@platform/growth-ops'
import { createPlatformMarketingFunnelService, type PortableTenantExportBundle, type RegistrationFunnelReport } from '@platform/marketing-funnel'
import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { createPlatformScheduler, type JobExecutionOutcome } from '@platform/scheduler'
import type { BoundDomainRecord } from '@platform/site-engine'
import type { MilestonePaymentRequest, QuoteVersionRecord } from '@platform/trade-payments'
import { createWebhooksAndChannelsHub, type RedactedSuppressionRecord } from '@platform/webhooks-and-channels'
import { describe, expect, it } from 'vitest'
import { createAdminRpcClient, createOpsRpcClient, type DomainProceduresMountDeps, mountExtendedDomainProcedures, RpcClientError } from '../src/index.ts'

const OWNER_TOKEN = 'test-owner-token'
const VIEWER_TOKEN = 'test-viewer-token'
const OPS_TOKEN = 'test-ops-token'

type SeedSettingsArg = Parameters<VisualEditorEngine['seedSiteSettings']>[1]
type CreatePageInitialData = Parameters<VisualEditorEngine['createPage']>[1]['initialData']

interface OpsSessionPrincipal {
  readonly staffId: string
  readonly staffRole: StaffRole
}

function makeEditorSiteSettings(): SeedSettingsArg {
  return {
    schemaVersion: 1,
    theme: { id: 'lighting-studio' },
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    header: {
      logo: null,
      nav: [],
      languageSwitcher: true,
      inquiryButton: {
        enabled: true,
        label: { en: 'Contact Us', 'zh-CN': '联系我们' },
      },
    },
    footer: {
      columns: [],
      legal: {
        privacyPageId: '20000000-0000-4000-8000-000000000003',
        termsPageId: '20000000-0000-4000-8000-000000000004',
      },
      copyright: { en: 'Copyright Lumina Lighting', 'zh-CN': '版权所有 明光照明' },
      social: [],
      aiNotice: false,
    },
    contact: {
      email: 'sales@lumina-export.example',
    },
    seo: {
      titleTemplate: { en: '%s | Lumina Lighting', 'zh-CN': '%s | 明光照明' },
      defaultDescription: { en: 'Industrial LED manufacturer', 'zh-CN': '工业 LED 照明制造商' },
    },
    analytics: {},
  }
}

function makeHomePageData(headline = 'Industrial LED High Bay'): CreatePageInitialData {
  return {
    root: {
      props: {
        title: 'Lumina Home',
        description: 'Factory-direct industrial LED fixtures.',
      },
    },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-main',
          headline,
          subheadline: 'Engineered for warehouses and logistics hubs',
          media: { kind: 'none' },
          align: 'start',
        },
      },
    ],
  }
}

function createTestHarness(initialIso = '2026-11-28T06:00:00.000Z') {
  let currentMs = Date.parse(initialIso)
  const now = () => new Date(currentMs)
  const advanceMs = (deltaMs: number) => {
    currentMs += deltaMs
  }

  const runtime: PlatformBackendRuntime = createPlatformBackendRuntime({ now })
  const adminSessions = new Map<string, SessionResolverResult>()
  const opsSessions = new Map<string, OpsSessionPrincipal>()
  const trackedTenantIds = new Set<string>()

  const apiServer: PlatformApiServer = createPlatformApiServer({
    runtime,
    resolveAdminSession: (tok) => adminSessions.get(tok) ?? null,
    resolveOpsStaffSession: (tok) => opsSessions.get(tok) ?? null,
  })

  const editor = createVisualEditorEngine({
    audit: runtime.growthOps.auditLedger,
    now,
  })

  const marketingFunnel = createPlatformMarketingFunnelService({
    audit: runtime.growthOps.auditLedger,
    growthOps: runtime.growthOps,
    now,
  })

  const scheduler = createPlatformScheduler({
    runtime,
    getKnownTenantIds: () => [...trackedTenantIds],
    now,
  })

  const webhooksHub = createWebhooksAndChannelsHub({
    mailAdapter: runtime.adapters.mail,
    audit: runtime.growthOps.auditLedger,
    now,
  })

  const mountDeps: DomainProceduresMountDeps = {
    apiServer,
    runtime,
    editor,
    marketingFunnel,
    scheduler,
    webhooksHub,
  }

  const capturedAdminRequests: Request[] = []
  const capturedOpsRequests: Request[] = []

  const adminFetch = async (req: Request): Promise<Response> => {
    capturedAdminRequests.push(req.clone())
    return apiServer.handleAdminFetch(req)
  }

  const opsFetch = async (req: Request): Promise<Response> => {
    capturedOpsRequests.push(req.clone())
    return apiServer.handleOpsFetch(req)
  }

  return {
    runtime,
    apiServer,
    editor,
    marketingFunnel,
    scheduler,
    webhooksHub,
    mountDeps,
    adminSessions,
    opsSessions,
    trackedTenantIds,
    capturedAdminRequests,
    capturedOpsRequests,
    adminFetch,
    opsFetch,
    advanceMs,
    nowIso: () => now().toISOString(),
  }
}

async function seedTenantWithOwnerAndViewer(harness: ReturnType<typeof createTestHarness>, slug = 'lumina-lighting') {
  const otp = await harness.runtime.tenancy.requestLoginOtp({
    email: `owner@${slug}.example`,
    ip: '203.0.113.10',
  })
  const reg = await harness.runtime.tenancy.registerWithOtp({
    challengeId: otp.challengeId,
    code: otp.codeForLocalDevOnly ?? '',
    userId: `user-owner-${slug}`,
    tenantName: `Tenant ${slug}`,
    tenantSlug: slug,
    idempotencyKey: `idem-reg-${slug}`,
    ip: '203.0.113.10',
  })

  const ownerCtx = harness.runtime.tenancy.switchTenantContext({
    userId: reg.owner.userId,
    targetTenantId: reg.tenant.id,
    locale: 'zh-CN',
    requestId: `req-owner-${slug}`,
  })

  const viewerInvite = await harness.runtime.tenancy.inviteMember(ownerCtx, {
    email: `viewer@${slug}.example`,
    role: 'VIEWER',
  })
  const viewerMembership = await harness.runtime.tenancy.acceptInvite({
    inviteId: viewerInvite.id,
    userId: `user-viewer-${slug}`,
    email: `viewer@${slug}.example`,
  })

  harness.trackedTenantIds.add(reg.tenant.id)
  harness.adminSessions.set(OWNER_TOKEN, {
    userId: reg.owner.userId,
    tenantId: reg.tenant.id,
    locale: 'zh-CN',
    timeZone: 'Asia/Kuala_Lumpur',
  })
  harness.adminSessions.set(VIEWER_TOKEN, {
    userId: viewerMembership.userId,
    tenantId: reg.tenant.id,
    locale: 'en',
    timeZone: 'Asia/Singapore',
  })
  harness.opsSessions.set(OPS_TOKEN, {
    staffId: 'staff-platform-admin-1',
    staffRole: 'PLATFORM_ADMIN',
  })

  return {
    tenant: reg.tenant,
    owner: reg.owner,
    ownerCtx,
    viewerMembership,
  }
}

async function expectRpcClientError(
  fn: () => Promise<unknown>,
  expected: {
    readonly code?: ErrorCode | 'network_error' | readonly (ErrorCode | 'network_error')[]
    readonly httpStatus?: number | readonly number[]
  },
): Promise<RpcClientError> {
  try {
    await fn()
    expect.fail('expected RpcClientError to be thrown')
  } catch (err) {
    expect(err).toBeInstanceOf(RpcClientError)
    const rpcErr = err as RpcClientError
    if (expected.code !== undefined) {
      if (Array.isArray(expected.code)) {
        expect(expected.code).toContain(rpcErr.code)
      } else {
        expect(rpcErr.code).toBe(expected.code)
      }
    }
    if (expected.httpStatus !== undefined) {
      if (Array.isArray(expected.httpStatus)) {
        expect(expected.httpStatus).toContain(rpcErr.httpStatus)
      } else {
        expect(rpcErr.httpStatus).toBe(expected.httpStatus)
      }
    }
    return rpcErr
  }
}

describe('PKG-27 @platform/rpc-client: 全域过程挂载完备性与权限声明守卫', () => {
  it('mountExtendedDomainProcedures 新增后台过程 >= 24 个、新增运营过程 >= 4 个，总过程数 >= 44 个且零裸接口', () => {
    const harness = createTestHarness()
    const beforeAdminCount = harness.apiServer.listAdminProcedures().length
    const beforeOpsCount = harness.apiServer.listOpsProcedures().length
    expect(beforeAdminCount + beforeOpsCount).toBe(16)

    const mounted = mountExtendedDomainProcedures(harness.mountDeps)
    expect(mounted.mountedAdminProcedures.length).toBeGreaterThanOrEqual(24)
    expect(mounted.mountedOpsProcedures.length).toBeGreaterThanOrEqual(4)

    const allAdmin = harness.apiServer.listAdminProcedures()
    const allOps = harness.apiServer.listOpsProcedures()
    expect(allAdmin.length + allOps.length).toBeGreaterThanOrEqual(44)

    const adminNameSet = new Set<string>()
    for (const proc of allAdmin) {
      expect(proc.name.trim().length).toBeGreaterThan(0)
      expect(isPermission(proc.permission)).toBe(true)
      expect(['read', 'write']).toContain(proc.mode)
      expect(adminNameSet.has(proc.name)).toBe(false)
      adminNameSet.add(proc.name)
    }

    const opsNameSet = new Set<string>()
    for (const opsProc of allOps) {
      expect(opsProc.name.trim().length).toBeGreaterThan(0)
      expect(opsProc.allowedStaffRoles.length).toBeGreaterThan(0)
      expect(opsNameSet.has(opsProc.name)).toBe(false)
      opsNameSet.add(opsProc.name)
    }
  })

  it('挂载后的商户后台过程完整覆盖成员/KYB、资产事实、域名改站、可视化编辑器全套、交易收款、社媒合规与外发压制', () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const adminNames = harness.apiServer.listAdminProcedures().map((item) => item.name)
    const adminNameSet = new Set(adminNames)

    expect(adminNames.some((name) => name.startsWith('members.'))).toBe(true)
    expect(adminNames.some((name) => name.startsWith('kyb.'))).toBe(true)

    const requiredAdminProcedures = [
      'members.invite',
      'kyb.submitCase',
      'facts.createDraft',
      'facts.list',
      'certificates.register',
      'products.upsert',
      'glossary.upsertTerm',
      'domains.claimSubdomain',
      'domains.requestCustomDomain',
      'site.patchByChat',
      'editor.seedSettings',
      'editor.createPage',
      'editor.acquireLock',
      'editor.applyCommand',
      'editor.autosave',
      'editor.undo',
      'editor.redo',
      'editor.createPreviewLink',
      'editor.revokePreviewLinks',
      'payments.createMilestone',
      'payments.requestRefund',
      'social.connectAccount',
      'social.generatePlan',
      'compliance.openTicket',
      'compliance.exportBundle',
      'channels.listSuppressions',
    ] as const

    for (const procName of requiredAdminProcedures) {
      expect(adminNameSet.has(procName), `missing admin procedure: ${procName}`).toBe(true)
    }
  })

  it('挂载后的平台运营台过程精确覆盖 KYB 审核、哈希链校验、租户 SLO 评估、全量巡检清扫与注册漏斗报表', () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const opsNameSet = new Set(harness.apiServer.listOpsProcedures().map((item) => item.name))

    const requiredOpsProcedures = [
      'ops.emergencyFreezeTenant',
      'ops.postDisputeAdjustment',
      'ops.reviewKybCase',
      'ops.verifyAuditChain',
      'ops.evaluateTenantSlo',
      'ops.runSchedulerSweep',
      'ops.getFunnelReport',
    ] as const

    for (const procName of requiredOpsProcedures) {
      expect(opsNameSet.has(procName), `missing ops procedure: ${procName}`).toBe(true)
    }
  })

  it('对同一 apiServer 重复调用 mountExtendedDomainProcedures 时保持幂等或显式拒绝，绝不污染重复过程项', () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const firstAdminCount = harness.apiServer.listAdminProcedures().length
    const firstOpsCount = harness.apiServer.listOpsProcedures().length

    try {
      const secondMount = mountExtendedDomainProcedures(harness.mountDeps)
      expect(secondMount.mountedAdminProcedures.length).toBeGreaterThanOrEqual(0)
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
    }

    expect(harness.apiServer.listAdminProcedures().length).toBe(firstAdminCount)
    expect(harness.apiServer.listOpsProcedures().length).toBe(firstOpsCount)
  })
})

describe('PKG-27 @platform/rpc-client: 类型安全客户端请求头注入、多语言协商与 RpcClientError 解码', () => {
  it('createAdminRpcClient 自动注入 Authorization: Bearer、Accept-Language 与 Idempotency-Key 请求头', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    await seedTenantWithOwnerAndViewer(harness)

    const adminClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local/',
      getBearerToken: async () => OWNER_TOKEN,
      fetchImpl: harness.adminFetch,
      defaultLocale: 'en',
    })

    const snapshot = await adminClient.call<{ exists: boolean; availableMicros: number }>(
      'wallet.getSnapshot',
      {},
      {
        idempotencyKey: 'idem-header-check-001',
        acceptLanguage: 'zh-CN',
      },
    )
    expect(snapshot.availableMicros).toBe(0)
    expect(harness.capturedAdminRequests).toHaveLength(1)

    const captured = harness.capturedAdminRequests[0]
    expect(captured?.method).toBe('POST')
    expect(new URL(captured?.url ?? '').pathname).toBe('/api/rpc/wallet.getSnapshot')
    expect(captured?.headers.get('authorization')).toBe(`Bearer ${OWNER_TOKEN}`)
    expect(captured?.headers.get('accept-language')).toBe('zh-CN')
    expect(captured?.headers.get('idempotency-key')).toBe('idem-header-check-001')

    await adminClient.call('wallet.getSnapshot')
    const secondReq = harness.capturedAdminRequests[1]
    expect(secondReq?.headers.get('accept-language')).toBe('en')
    expect(secondReq?.headers.get('idempotency-key')).toBeNull()
  })

  it('createOpsRpcClient 自动注入 Authorization: Bearer、Accept-Language、x-ops-ticket-id 与 x-ops-reason 请求头', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    await seedTenantWithOwnerAndViewer(harness)

    const opsClient = createOpsRpcClient({
      baseUrl: 'https://ops.platform.local',
      getBearerToken: () => OPS_TOKEN,
      fetchImpl: harness.opsFetch,
      defaultLocale: 'zh-CN',
    })

    const auditResult = await opsClient.call<{ valid: boolean; totalRecords: number }>(
      'ops.verifyAuditChain',
      {},
      {
        ticketId: 'OPS-TICKET-101',
        reason: 'Verify ledger hash chain before release',
        acceptLanguage: 'en',
      },
    )
    expect(auditResult.valid).toBe(true)
    expect(harness.capturedOpsRequests).toHaveLength(1)

    const captured = harness.capturedOpsRequests[0]
    expect(captured?.method).toBe('POST')
    expect(new URL(captured?.url ?? '').pathname).toBe('/api/rpc/ops.verifyAuditChain')
    expect(captured?.headers.get('authorization')).toBe(`Bearer ${OPS_TOKEN}`)
    expect(captured?.headers.get('accept-language')).toBe('en')
    expect(captured?.headers.get('x-ops-ticket-id')).toBe('OPS-TICKET-101')
    expect(captured?.headers.get('x-ops-reason')).toBe('Verify ledger hash chain before release')
  })

  it('缺失或无效会话令牌调用时解码 HTTP 401 为 RpcClientError(code=unauthenticated, httpStatus=401)', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)

    const unauthAdminClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => null,
      fetchImpl: harness.adminFetch,
      defaultLocale: 'en',
    })
    const err1 = await expectRpcClientError(() => unauthAdminClient.call('inquiries.list'), {
      code: 'unauthenticated',
      httpStatus: 401,
    })
    expect(err1.message.trim().length).toBeGreaterThan(0)

    const invalidOpsClient = createOpsRpcClient({
      baseUrl: 'https://ops.platform.local',
      getBearerToken: () => 'test-expired-ops-token',
      fetchImpl: harness.opsFetch,
      defaultLocale: 'zh-CN',
    })
    await expectRpcClientError(
      () =>
        invalidOpsClient.call(
          'ops.verifyAuditChain',
          {},
          {
            ticketId: 'OPS-TICKET-401',
            reason: 'Expired session probe',
          },
        ),
      {
        code: 'unauthenticated',
        httpStatus: 401,
      },
    )
  })

  it('服务端返回 403 forbidden、412 precondition_failed 与 404 not_found 时统一抛出精确 RpcClientError', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    await seedTenantWithOwnerAndViewer(harness)

    const ownerClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => OWNER_TOKEN,
      fetchImpl: harness.adminFetch,
      defaultLocale: 'zh-CN',
    })
    const viewerClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => VIEWER_TOKEN,
      fetchImpl: harness.adminFetch,
      defaultLocale: 'en',
    })

    await expectRpcClientError(() => viewerClient.call('domains.claimSubdomain', { label: 'lumina-view' }), {
      code: 'forbidden',
      httpStatus: 403,
    })

    await expectRpcClientError(
      () =>
        ownerClient.call('kyb.submitCase', {
          registrationCountry: 'MY',
          registrationNumber: '202601009988',
          legalName: 'Lumina Industrial Sdn Bhd',
          legalRepresentative: 'Tan Mei Ling',
          registeredAddress: '18 Jalan Ampang, Kuala Lumpur',
          operatingAddress: '18 Jalan Ampang, Kuala Lumpur',
          beneficialOwners: [
            {
              name: 'Tan Mei Ling',
              nationality: 'MY',
              residencyCountry: 'MY',
              ownershipPercent: 100,
            },
          ],
          documents: [
            {
              docKind: 'BUSINESS_REGISTRATION',
              encryptedStorageKey: 'enc://kyb/ssm-cert.pdf',
              retainUntilIso: '2033-11-28T00:00:00.000Z',
            },
          ],
          domainOrCorporateEmailVerified: true,
          idempotencyKey: 'idem-kyb-before-topup',
        }),
      {
        code: 'precondition_failed',
        httpStatus: 412,
      },
    )

    await expectRpcClientError(() => ownerClient.call('nonexistent.procedureName', {}), {
      code: 'not_found',
      httpStatus: 404,
    })
  })

  it('底层 fetchImpl 网络中断拒绝时包装抛出 RpcClientError(code=network_error)', async () => {
    const offlineClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => OWNER_TOKEN,
      fetchImpl: async () => {
        throw new TypeError('Failed to fetch upstream endpoint')
      },
    })

    const netErr = await expectRpcClientError(() => offlineClient.call('wallet.getSnapshot'), {
      code: 'network_error',
    })
    expect(netErr.name).toBe('RpcClientError')
  })
})

describe('PKG-27 @platform/rpc-client: 跨业务域端到端 RPC 真实闭环验证', () => {
  it('adminClient 跑通 facts.createDraft -> facts.confirm -> products.upsert -> domains.claimSubdomain -> editor 建页与预览链接作废闭环', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const { tenant } = await seedTenantWithOwnerAndViewer(harness)

    const adminClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => OWNER_TOKEN,
      fetchImpl: harness.adminFetch,
    })

    const draftFact = await adminClient.call<LedgerFactEntry>('facts.createDraft', {
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'company_name',
      value: { t: 'text', text: 'Lumina Industrial Lighting Sdn Bhd' },
      sourceKind: 'MERCHANT_INPUT',
    })
    expect(draftFact.status).toBe('DRAFT')
    expect(draftFact.tenantId).toBe(tenant.id)

    const confirmRes = await adminClient.call<{ confirmed: LedgerFactEntry }>('facts.confirm', {
      factId: draftFact.id,
    })
    expect(confirmRes.confirmed.status).toBe('CONFIRMED')

    const confirmedFacts = await adminClient.call<readonly LedgerFactEntry[]>('facts.list', {
      subjectType: 'COMPANY',
      subjectId: null,
    })
    expect(Array.isArray(confirmedFacts)).toBe(true)
    expect(confirmedFacts.some((item) => item.id === draftFact.id)).toBe(true)

    const upsertedProduct = await adminClient.call<ProductCatalogItem>('products.upsert', {
      productId: 'prod-hb-150',
      modelCode: 'LUM-HB-150W',
      categoryCode: 'industrial_high_bay',
      variants: [
        {
          sku: 'LUM-HB-150W-5000K',
          attributes: {
            wattage: { t: 'number', n: 150, unit: 'W' },
          },
        },
      ],
    })
    expect(upsertedProduct.id).toBe('prod-hb-150')
    expect(upsertedProduct.modelCode).toBe('LUM-HB-150W')

    const subdomainRes = await adminClient.call<{ fqdn: string }>('domains.claimSubdomain', {
      label: 'lumina-led',
    })
    expect(subdomainRes.fqdn).toBe('lumina-led.sites.neutral-host.test')

    const seededSettings = await adminClient.call<SeedSettingsArg>('editor.seedSettings', {
      settings: makeEditorSiteSettings(),
    })
    expect(seededSettings.defaultLocale).toBe('en')

    const createdPage = await adminClient.call<EditorPageRecord>('editor.createPage', {
      pageId: '20000000-0000-4000-8000-000000000001',
      pageType: 'home',
      route: '/',
      sourceMode: 'TEMPLATE',
      initialData: makeHomePageData(),
      locale: 'en',
    })
    expect(createdPage.pageId).toBe('20000000-0000-4000-8000-000000000001')
    expect(createdPage.status).toBe('DRAFT')

    const previewGrant = await adminClient.call<PreviewLinkGrant>('editor.createPreviewLink', {
      ttlDays: 7,
    })
    expect(previewGrant.tenantId).toBe(tenant.id)
    expect(previewGrant.token.length).toBeGreaterThan(10)

    const revoked = await adminClient.call<{ nextPreviewEpoch: number }>('editor.revokePreviewLinks', {})
    expect(revoked.nextPreviewEpoch).toBeGreaterThan(previewGrant.previewEpoch)
  })

  it('adminClient 跑通编辑器排他锁 acquireLock、命令编辑 applyCommand、撤销/重做 undo/redo 与自动保存 autosave 并发冲突检测', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    await seedTenantWithOwnerAndViewer(harness)

    const adminClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => OWNER_TOKEN,
      fetchImpl: harness.adminFetch,
    })

    await adminClient.call('editor.seedSettings', {
      settings: makeEditorSiteSettings(),
    })

    const pageId = '20000000-0000-4000-8000-000000000011'
    const initialPage = await adminClient.call<EditorPageRecord>('editor.createPage', {
      pageId,
      pageType: 'home',
      route: '/',
      sourceMode: 'TEMPLATE',
      initialData: makeHomePageData('Original Headline'),
      locale: 'en',
    })

    const lockRes = await adminClient.call<{ granted: boolean; readOnly: boolean }>('editor.acquireLock', {
      pageId,
      displayName: 'Owner Editor',
    })
    expect(lockRes.granted).toBe(true)
    expect(lockRes.readOnly).toBe(false)

    const editedPage = await adminClient.call<EditorPageRecord>('editor.applyCommand', {
      pageId,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'UPDATE_TEXT_FIELD',
        locale: 'en',
        blockId: 'hero-main',
        propKey: 'headline',
        nextValue: 'Updated High Efficiency Headline',
      },
    })
    expect(editedPage.draftVersion).toBeGreaterThan(initialPage.draftVersion)

    const undonePage = await adminClient.call<EditorPageRecord>('editor.undo', { pageId })
    const undoneHero = undonePage.locales.en?.content[0]?.props as { headline?: string } | undefined
    expect(undoneHero?.headline).toBe('Original Headline')

    const redonePage = await adminClient.call<EditorPageRecord>('editor.redo', { pageId })
    const redoneHero = redonePage.locales.en?.content[0]?.props as { headline?: string } | undefined
    expect(redoneHero?.headline).toBe('Updated High Efficiency Headline')

    const savedRes = await adminClient.call<{ saved: true; page: EditorPageRecord }>('editor.autosave', {
      pageId,
      expectedVersion: redonePage.draftVersion,
      locale: 'en',
      pendingData: makeHomePageData('Autosaved Headline V3'),
    })
    expect(savedRes.saved).toBe(true)
    expect(savedRes.page.draftVersion).toBeGreaterThan(redonePage.draftVersion)

    const conflictRes = await adminClient.call<{
      saved: false
      conflict: true
      serverVersion: number
      diff: VersionDiffSummary
    }>('editor.autosave', {
      pageId,
      expectedVersion: initialPage.draftVersion,
      locale: 'en',
      pendingData: makeHomePageData('Stale Browser Tab Data'),
    })
    expect(conflictRes.saved).toBe(false)
    expect(conflictRes.conflict).toBe(true)
    expect(conflictRes.serverVersion).toBe(savedRes.page.draftVersion)
  })

  it('跑通 members.invite、首充后 kyb.submitCase、运营侧 ops.reviewKybCase 升 T2、domains.requestCustomDomain 与 site.patchByChat', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const { tenant } = await seedTenantWithOwnerAndViewer(harness, 'lumina-kyb')

    const adminClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => OWNER_TOKEN,
      fetchImpl: harness.adminFetch,
    })
    const opsClient = createOpsRpcClient({
      baseUrl: 'https://ops.platform.local',
      getBearerToken: () => OPS_TOKEN,
      fetchImpl: harness.opsFetch,
    })

    const invite = await adminClient.call<{ id: string; email: string; role: string; status: string }>('members.invite', {
      email: 'sales.lead@lumina-kyb.example',
      role: 'SALES',
    })
    expect(invite.status).toBe('PENDING')
    expect(invite.role).toBe('SALES')

    await harness.runtime.wallet.topup({
      tenantId: tenant.id,
      amount: fromMajor('50.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'idem-topup-kyb-1',
    })
    harness.runtime.tenancy.markFirstTopupCompleted(tenant.id)

    const submittedKyb = await adminClient.call<{ id: string; status: string }>('kyb.submitCase', {
      registrationCountry: 'MY',
      registrationNumber: '202601088776',
      legalName: 'Lumina KYB Manufacturing Sdn Bhd',
      legalRepresentative: 'Lim Wei Jie',
      registeredAddress: '88 Jalan Sultan Ismail, Kuala Lumpur',
      operatingAddress: '88 Jalan Sultan Ismail, Kuala Lumpur',
      beneficialOwners: [
        {
          name: 'Lim Wei Jie',
          nationality: 'MY',
          residencyCountry: 'MY',
          ownershipPercent: 100,
        },
      ],
      documents: [
        {
          docKind: 'BUSINESS_REGISTRATION',
          encryptedStorageKey: 'enc://kyb/lumina-ssm.pdf',
          retainUntilIso: '2033-11-28T00:00:00.000Z',
        },
      ],
      domainOrCorporateEmailVerified: true,
      idempotencyKey: 'idem-kyb-submit-001',
    })
    expect(submittedKyb.id.length).toBeGreaterThan(0)

    const reviewedKyb = await opsClient.call<{ id: string; status: string }>(
      'ops.reviewKybCase',
      {
        tenantId: tenant.id,
        caseId: submittedKyb.id,
        decision: 'APPROVE_T2',
      },
      {
        ticketId: 'OPS-KYB-2026-01',
        reason: 'Verified Malaysian SSM business registration and corporate domain ownership',
      },
    )
    expect(reviewedKyb.status).toBe('APPROVED')
    expect(harness.runtime.tenancy.getTenant(tenant.id)?.trustLevel).toBe('T2')

    const customDomain = await adminClient.call<BoundDomainRecord>('domains.requestCustomDomain', {
      hostname: 'www.lumina-lighting-my.com',
    })
    expect(customDomain.hostname).toBe('www.lumina-lighting-my.com')
    expect(customDomain.txtRecordName.length).toBeGreaterThan(0)
    expect(customDomain.sslStatus).toBe('PENDING_TXT')

    const patchRes = await adminClient.call<{
      updatedSite: { readonly pages: readonly Record<string, unknown>[] }
      staleLocalesForPage: readonly string[]
    }>('site.patchByChat', {
      site: {
        settings: makeEditorSiteSettings(),
        pages: [
          {
            id: 'page-home-1',
            type: 'home',
            route: '/',
            document: {
              schemaVersion: 1,
              locales: {
                en: makeHomePageData('Before Chat Patch'),
                'zh-CN': makeHomePageData('对话改站前标题'),
              },
            },
          },
        ],
      },
      pageId: 'page-home-1',
      locale: 'en',
      operations: [
        {
          op: 'replace',
          path: '/content/0/props/headline',
          value: 'After Safe Chat Patch',
        },
      ],
    })
    expect(patchRes.staleLocalesForPage).toContain('zh-CN')
  })

  it('adminClient 跑通 certificates.register 证书登记与 glossary.upsertTerm 品牌禁译术语写入', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const { tenant } = await seedTenantWithOwnerAndViewer(harness, 'lumina-cert')

    const adminClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => OWNER_TOKEN,
      fetchImpl: harness.adminFetch,
    })

    const certRes = await adminClient.call<{ certificate: CertificateRecord; fact: LedgerFactEntry }>('certificates.register', {
      certNumber: 'CE-LVD-2026-7788',
      standard: 'EN 60598-1',
      issuer: 'TUV SUD',
      applicableModels: ['LUM-HB-150W'],
      holderName: 'Tenant lumina-cert',
      tenantLegalName: 'Tenant lumina-cert',
      hasAuthorizationDoc: true,
      validUntilDate: '2028-12-31',
      evidenceFileId: 'file-ce-7788',
    })
    expect(certRes.certificate.certNumber).toBe('CE-LVD-2026-7788')
    expect(certRes.certificate.status).toBe('ACTIVE')
    expect(certRes.fact.tenantId).toBe(tenant.id)

    const glossaryRes = await adminClient.call<{ termKey: string }>('glossary.upsertTerm', {
      termKey: 'LuminaOptic',
      lockedDoNotTranslate: true,
      translations: {
        en: 'LuminaOptic',
        'zh-CN': 'LuminaOptic',
      },
      sourceFactId: null,
    })
    expect(glossaryRes.termKey).toBe('LuminaOptic')

    const locked = harness.runtime.catalogFacts.applyGlossaryLocks(tenant.id, 'zh-CN', 'Equipped with LuminaOptic lens')
    expect(locked.restore('配备 __GLOSSARY_0__ 光学透镜')).toContain('LuminaOptic')
  })

  it('B7-01 错误译法不能覆盖已保存术语；合法更新和无译文字典的禁译词仍可保存', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const { tenant } = await seedTenantWithOwnerAndViewer(harness, 'glossary-validation')
    const client = createAdminRpcClient({ baseUrl: 'https://admin.platform.local', getBearerToken: () => OWNER_TOKEN, fetchImpl: harness.adminFetch })
    const termKey = '图样'
    const upsert = (values: Record<string, unknown>) => client.call('glossary.upsertTerm', { termKey, ...values })
    const current = () => {
      const lock = harness.runtime.catalogFacts.applyGlossaryLocks(tenant.id, 'en', termKey)
      return lock.restore(lock.protectedText)
    }
    await upsert({ translations: { en: 'drawing' } })
    for (const invalid of [
      { translations: { en: ' ' } },
      { translations: { en: 5 } },
      { translations: { en: 'valid', xx: 'invalid' } },
      { translations: [] },
      { translations: 'drawing' },
      { translations: {} },
      {},
      { translations: { en: 'drawing' }, lockedDoNotTranslate: 'false' },
      { translations: { en: 'drawing' }, lockedDoNotTranslate: true },
    ]) {
      await expectRpcClientError(() => upsert(invalid), { code: 'invalid_input', httpStatus: [400, 422] })
      expect(current()).toBe('drawing')
    }
    await upsert({ translations: { en: 'diagram', de: 'Skizze' } })
    expect(current()).toBe('diagram')
    await upsert({ lockedDoNotTranslate: true })
    expect(current()).toBe(termKey)
  })

  it('VIEWER 角色令牌调用 products.upsert、domains.claimSubdomain、editor.createPage 与 social.connectAccount 一律抛 403 forbidden', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    await seedTenantWithOwnerAndViewer(harness, 'lumina-viewer-rbac')

    const viewerClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => VIEWER_TOKEN,
      fetchImpl: harness.adminFetch,
      defaultLocale: 'en',
    })

    await expectRpcClientError(
      () =>
        viewerClient.call('products.upsert', {
          modelCode: 'UNAUTHORIZED-01',
          categoryCode: 'floodlight',
          variants: [],
        }),
      {
        code: 'forbidden',
        httpStatus: 403,
      },
    )

    await expectRpcClientError(
      () =>
        viewerClient.call('domains.claimSubdomain', {
          label: 'viewer-attempt',
        }),
      {
        code: 'forbidden',
        httpStatus: 403,
      },
    )

    await expectRpcClientError(
      () =>
        viewerClient.call('editor.createPage', {
          pageType: 'home',
          route: '/',
          sourceMode: 'BLANK',
          initialData: makeHomePageData(),
        }),
      {
        code: 'forbidden',
        httpStatus: 403,
      },
    )

    await expectRpcClientError(
      () =>
        viewerClient.call('social.connectAccount', {
          platform: 'LINKEDIN',
          handle: '@viewer-hijack',
          tokenExpiresAtIso: '2027-03-01T00:00:00.000Z',
        }),
      {
        code: 'forbidden',
        httpStatus: 403,
      },
    )

    const readInquiries = await viewerClient.call<readonly unknown[]>('inquiries.list', {})
    expect(Array.isArray(readInquiries)).toBe(true)
  })

  it('幂等写过程（quotes.createDraft 与 payments.createMilestone）携带相同 idempotencyKey 连续调用两次返回一致对象且支持 payments.requestRefund', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const { tenant, ownerCtx } = await seedTenantWithOwnerAndViewer(harness, 'lumina-pay')

    const adminClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => OWNER_TOKEN,
      fetchImpl: harness.adminFetch,
    })
    const opsClient = createOpsRpcClient({
      baseUrl: 'https://ops.platform.local',
      getBearerToken: () => OPS_TOKEN,
      fetchImpl: harness.opsFetch,
    })

    await harness.runtime.wallet.topup({
      tenantId: tenant.id,
      amount: fromMajor('50.00', 'USD'),
      channel: 'AIRWALLEX',
      idempotencyKey: 'idem-topup-pay-1',
    })
    harness.runtime.tenancy.markFirstTopupCompleted(tenant.id)
    const kybCase = await harness.runtime.tenancy.submitKybCase(ownerCtx, {
      registrationCountry: 'SG',
      registrationNumber: '202612345K',
      legalName: 'Lumina Pay Pte Ltd',
      legalRepresentative: 'Chua Boon Kiat',
      registeredAddress: '10 Anson Road, Singapore',
      operatingAddress: '10 Anson Road, Singapore',
      beneficialOwners: [{ name: 'Chua Boon Kiat', nationality: 'SG', residencyCountry: 'SG', ownershipPercent: 100 }],
      documents: [
        {
          docKind: 'BUSINESS_REGISTRATION',
          encryptedStorageKey: 'enc://kyb/acra-bizfile.pdf',
          retainUntilIso: '2033-11-28T00:00:00.000Z',
        },
      ],
      domainOrCorporateEmailVerified: true,
      idempotencyKey: 'idem-kyb-pay-t2',
    })
    await opsClient.call(
      'ops.reviewKybCase',
      {
        tenantId: tenant.id,
        caseId: kybCase.id,
        decision: 'APPROVE_T2',
      },
      {
        ticketId: 'OPS-PAY-T2',
        reason: 'Approve T2 for online payment milestone testing',
      },
    )

    await harness.runtime.tenancy.recordStepUpAuth(ownerCtx)
    const payout = await adminClient.call<{ id: string }>('payoutAccounts.propose', {
      channel: 'AIRWALLEX_DIRECT',
      beneficiaryName: 'Lumina Pay Pte Ltd',
      maskedAccountDisplay: '****6628',
      ownerConsented: true,
    })

    const quoteInput = {
      inquiryId: 'inq-pay-001',
      currency: 'USD',
      incoterm: 'FOB',
      lines: [
        {
          sku: 'LUM-HB-150W',
          description: '150W Industrial LED High Bay',
          quantity: 20,
          unitPriceMinor: 4500,
        },
      ],
      payoutAccountId: payout.id,
      validUntilIso: '2026-12-31T00:00:00.000Z',
    }

    const quoteFirst = await adminClient.call<QuoteVersionRecord>('quotes.createDraft', quoteInput, {
      idempotencyKey: 'idem-quote-rpc-001',
    })
    const quoteSecond = await adminClient.call<QuoteVersionRecord>('quotes.createDraft', quoteInput, {
      idempotencyKey: 'idem-quote-rpc-001',
    })
    expect(quoteSecond).toEqual(quoteFirst)

    await adminClient.call('quotes.approveAndSend', { quoteId: quoteFirst.id })

    const milestoneInput = {
      quoteId: quoteFirst.id,
      milestoneKind: 'DEPOSIT',
      amountMinor: 27_000,
      channel: 'AIRWALLEX_DIRECT',
      expiresAtIso: '2026-12-20T00:00:00.000Z',
    }
    const milestoneFirst = await adminClient.call<MilestonePaymentRequest>('payments.createMilestone', milestoneInput, {
      idempotencyKey: 'idem-milestone-rpc-001',
    })
    const milestoneSecond = await adminClient.call<MilestonePaymentRequest>('payments.createMilestone', milestoneInput, {
      idempotencyKey: 'idem-milestone-rpc-001',
    })
    expect(milestoneSecond).toEqual(milestoneFirst)
    expect(milestoneFirst.status).toBe('PENDING')

    await harness.runtime.tradePayments.ingestPaymentEvent({
      eventId: 'evt-pay-succeeded-1',
      tenantId: tenant.id,
      paymentRequestId: milestoneFirst.id,
      reportedStatus: 'SUCCEEDED',
      amountMinor: 27_000,
      currency: 'USD',
      pspFeeMinor: 500,
    })
    expect(harness.runtime.tradePayments.listSettlementRows(tenant.id)).toHaveLength(1)

    await harness.runtime.tenancy.recordStepUpAuth(ownerCtx)
    const refunded = await adminClient.call<MilestonePaymentRequest>(
      'payments.requestRefund',
      {
        paymentRequestId: milestoneFirst.id,
        amountMinor: 27_000,
      },
      {
        idempotencyKey: 'idem-refund-rpc-001',
      },
    )
    expect(refunded.status).toBe('REFUNDED')
  })

  it('adminClient 跑通 social.connectAccount、social.generatePlan、compliance.openTicket、compliance.exportBundle 与 channels.listSuppressions', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const { tenant, ownerCtx } = await seedTenantWithOwnerAndViewer(harness, 'lumina-social')

    const adminClient = createAdminRpcClient({
      baseUrl: 'https://admin.platform.local',
      getBearerToken: () => OWNER_TOKEN,
      fetchImpl: harness.adminFetch,
    })

    const draftFact = await adminClient.call<LedgerFactEntry>('facts.createDraft', {
      subjectType: 'PRODUCT',
      subjectId: 'prod-1',
      attributeKey: 'luminous_efficacy',
      value: { t: 'number', n: 160, unit: 'lm/W' },
      sourceKind: 'MERCHANT_INPUT',
    })
    await adminClient.call('facts.confirm', { factId: draftFact.id })

    const connectedAccount = await adminClient.call<ConnectedSocialAccount>('social.connectAccount', {
      platform: 'LINKEDIN',
      handle: '@lumina-industrial',
      tokenExpiresAtIso: '2027-06-01T00:00:00.000Z',
    })
    expect(connectedAccount.status).toBe('CONNECTED')
    expect(connectedAccount.platform).toBe('LINKEDIN')

    const plannedSlots = await adminClient.call<readonly PlannedSocialSlot[]>('social.generatePlan', {
      platforms: ['LINKEDIN'],
      industryCode: 'lighting',
      pillars: [
        {
          code: 'PRODUCT_SPEC',
          labels: { 'zh-CN': '产品参数', en: 'Product Specifications' },
        },
      ],
      weekStartIso: '2026-11-30T00:00:00.000Z',
    })
    expect(Array.isArray(plannedSlots)).toBe(true)
    expect(plannedSlots.length).toBeGreaterThanOrEqual(1)
    expect(plannedSlots[0]?.sourceFactId).toBe(draftFact.id)

    const rawRequesterEmail = 'buyer.privacy@eu-client.example'
    const dsrTicket = await adminClient.call<ComplianceDsrTicket>('compliance.openTicket', {
      kind: 'DATA_EXPORT',
      requesterEmail: rawRequesterEmail,
    })
    expect(dsrTicket.status).toBe('OPEN')
    expect(dsrTicket.requesterEmailHash).not.toContain(rawRequesterEmail)

    await harness.runtime.tenancy.recordStepUpAuth(ownerCtx)
    const exportBundle = await adminClient.call<PortableTenantExportBundle>('compliance.exportBundle', {
      records: {
        company: 'Lumina Social Co',
        confirmedFactIds: [draftFact.id],
      },
    })
    expect(exportBundle.tenantId).toBe(tenant.id)
    expect(exportBundle.sha256Checksum).toMatch(/^[0-9a-f]{64}$/)

    const suppressedEmail = 'unsubscribed.buyer@importer.example'
    harness.webhooksHub.recordBuyerErasureSuppressionTombstone(tenant.id, suppressedEmail)

    const suppressions = await adminClient.call<readonly RedactedSuppressionRecord[]>('channels.listSuppressions', {})
    expect(suppressions).toHaveLength(1)
    expect(suppressions[0]?.reason).toBe('GDPR_ERASURE_TOMBSTONE')
    expect(JSON.stringify(suppressions)).not.toContain(suppressedEmail)
  })

  it('opsClient 携带工单号跑通 ops.verifyAuditChain(valid=true)、ops.evaluateTenantSlo、ops.runSchedulerSweep 与 ops.getFunnelReport', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const { tenant } = await seedTenantWithOwnerAndViewer(harness, 'lumina-ops-e2e')

    const opsClient = createOpsRpcClient({
      baseUrl: 'https://ops.platform.local',
      getBearerToken: () => OPS_TOKEN,
      fetchImpl: harness.opsFetch,
    })

    harness.runtime.growthOps.recordSyntheticProbe({
      tenantId: tenant.id,
      target: 'HOMEPAGE',
      statusCode: 200,
      latencyMs: 95,
    })
    harness.runtime.growthOps.recordSyntheticProbe({
      tenantId: tenant.id,
      target: 'INQUIRY_API',
      statusCode: 200,
      latencyMs: 120,
    })

    harness.marketingFunnel.recordLandingVisit({
      visitorSessionKey: 'sess-funnel-001',
      path: '/pricing',
      locale: 'en',
      utmSource: 'linkedin',
    })
    harness.marketingFunnel.recordMerchantSignup({
      visitorSessionKey: 'sess-funnel-001',
      tenantId: tenant.id,
    })

    const ticketOpts = {
      ticketId: 'OPS-2026-9901',
      reason: 'Scheduled platform integrity, SLO, sweep and funnel verification',
    }

    const chainCheck = await opsClient.call<{ valid: boolean; intact: boolean; totalRecords: number }>('ops.verifyAuditChain', {}, ticketOpts)
    expect(chainCheck.valid).toBe(true)
    expect(chainCheck.totalRecords).toBeGreaterThan(0)

    const sloCheck = await opsClient.call<{ healthy: boolean; errorRateBps: number; p95LatencyMs: number }>(
      'ops.evaluateTenantSlo',
      { tenantId: tenant.id },
      ticketOpts,
    )
    expect(sloCheck.healthy).toBe(true)
    expect(sloCheck.errorRateBps).toBe(0)

    const sweepOutcomes = await opsClient.call<readonly JobExecutionOutcome[]>('ops.runSchedulerSweep', { hoursInactiveForOnboarding: 24 }, ticketOpts)
    expect(sweepOutcomes).toHaveLength(8)
    expect(sweepOutcomes.every((job) => job.status === 'SUCCEEDED')).toBe(true)

    const funnelReport = await opsClient.call<RegistrationFunnelReport>('ops.getFunnelReport', {}, ticketOpts)
    expect(funnelReport.overall.visits).toBeGreaterThanOrEqual(1)
    expect(funnelReport.overall.signups).toBeGreaterThanOrEqual(1)
  })

  it('opsClient 空工单号或空理由调用运营过程一律被拒绝抛 RpcClientError，且低权限运营角色越权调用抛 403 forbidden', async () => {
    const harness = createTestHarness()
    mountExtendedDomainProcedures(harness.mountDeps)
    const { tenant } = await seedTenantWithOwnerAndViewer(harness, 'lumina-ops-guard')

    const opsClient = createOpsRpcClient({
      baseUrl: 'https://ops.platform.local',
      getBearerToken: () => OPS_TOKEN,
      fetchImpl: harness.opsFetch,
    })

    await expectRpcClientError(
      () =>
        opsClient.call(
          'ops.verifyAuditChain',
          {},
          {
            ticketId: '   ',
            reason: 'Missing ticket identifier',
          },
        ),
      {
        code: ['invalid_input', 'validation_failed'],
        httpStatus: [400, 422],
      },
    )

    await expectRpcClientError(
      () =>
        opsClient.call(
          'ops.evaluateTenantSlo',
          { tenantId: tenant.id },
          {
            ticketId: 'OPS-2026-9999',
            reason: '',
          },
        ),
      {
        code: ['invalid_input', 'validation_failed'],
        httpStatus: [400, 422],
      },
    )

    const supportOpsToken = 'test-ops-token-support-readonly'
    harness.opsSessions.set(supportOpsToken, {
      staffId: 'staff-support-1',
      staffRole: 'SUPPORT',
    })
    const supportOpsClient = createOpsRpcClient({
      baseUrl: 'https://ops.platform.local',
      getBearerToken: () => supportOpsToken,
      fetchImpl: harness.opsFetch,
    })

    await expectRpcClientError(
      () =>
        supportOpsClient.call(
          'ops.runSchedulerSweep',
          {},
          {
            ticketId: 'OPS-2026-7777',
            reason: 'Support attempting restricted sweep',
          },
        ),
      {
        code: 'forbidden',
        httpStatus: 403,
      },
    )
  })
})
