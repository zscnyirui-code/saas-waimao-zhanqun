// LEGAL-RESIGN-GATE-ENFORCE（P0 / UI-AU-06 前置）：
// 全量迁移隔离 PGlite + 受限 admin 登录角色（仅 app_user / app_auth）端到端集成验收测试：
//   1) 协议版本写入 PostgreSQL legal_document_version，/legal-hold 页面直接读回库内实时生效版本；
//   2) /legal-hold Server Action（acceptLegalReconsentAction）真实写入 PostgreSQL legal_acceptance（含签署人、版本、时间与来源 IP），
//      不再只写 Cookie；未勾选全、只读成员（VIEWER）或版本过期时失败关闭且零落库；
//   3) 未接受最新协议版本（即使客户端伪造 admin_legal_reconsent_v Cookie）时，publishReleaseAction、POST /api/editor/publish
//      与 POST /api/releases 均在写库与静态产物落盘前强制失败关闭（code: 'legal_reconsent_required'）；
//   4) 完成 /legal-hold 真实落库（即使随后清除浏览器 Cookie）后发布放行上线 V1；协议升级（如 DPA v2.0 -> v3.0）未重签时
//      再次发布被强制拦截且线上 V1 保持不变，完成新版重签落库后恢复发布上线 V2 并完整保留历史签署证据；
//   5) 跨租户严格隔离（FORCE ROW LEVEL SECURITY）：甲租户已重签不影响对乙租户未签发布的强制拦截，两租户接受记录互不可见；
//   6) 同版幂等重放保留原不可变回执，配置 DATABASE_URL 且数据库异常时严格失败关闭（不退回仅写 Cookie），无 DATABASE_URL 纯单测环境优雅兼容。

import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { POST as postEditorPublishRoute } from '../src/app/api/editor/publish/route'
import { POST as postReleasesRoute } from '../src/app/api/releases/route'
import { publishReleaseAction } from '../src/app/editor/publish-action'
import { acceptLegalReconsentAction } from '../src/app/legal-hold/actions'
import { ALL_LEGAL_DOC_KINDS, LEGAL_RECONSENT_COOKIE, type LegalDocKind } from '../src/app/legal-hold/legal-hold-model'
import LegalHoldPage from '../src/app/legal-hold/page'
import { toPuckData } from '../src/editor/puck-data'
import { resetDefaultStorefrontPublishBundle } from '../src/server/editor-publish'
import {
  evaluateTenantLegalPublishGate,
  listTenantLegalAcceptancesFromDb,
  registerLegalDocumentVersionInDb,
  seedCatalogLegalDocumentVersionsInDb,
} from '../src/server/legal-resign-gate'
import { createHomeDraft, saveDraft } from '../src/server/pages'
import type { AdminSession } from '../src/server/session'

const ORIGIN = 'https://admin.neutral-host.test'

class RedirectSignal extends Error {
  readonly destination: string
  constructor(destination: string) {
    super(`NEXT_REDIRECT:${destination}`)
    this.destination = destination
  }
}

const { sessionRef, getDbMock, cookieJar, headerMap, localeRef, redirectMock } = vi.hoisted(() => ({
  sessionRef: { current: null as AdminSession | null },
  getDbMock: vi.fn<() => Promise<Db>>(),
  cookieJar: new Map<string, string>(),
  headerMap: new Map<string, string>(),
  localeRef: { current: 'zh-CN' as 'zh-CN' | 'en' },
  redirectMock: vi.fn((destination: string): never => {
    throw new RedirectSignal(destination)
  }),
}))

vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('@/server/session', () => ({
  currentSession: async () => sessionRef.current,
  requireSession: async () => {
    if (!sessionRef.current) throw new Error('unauthenticated')
    return sessionRef.current
  },
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) ?? '' } : undefined),
    set: (name: string, value: string) => {
      cookieJar.set(name, value)
    },
    delete: (name: string) => {
      cookieJar.delete(name)
    },
  }),
  headers: async () => ({
    get: (name: string) => headerMap.get(name.toLowerCase()) ?? null,
  }),
}))
vi.mock('next/navigation', () => ({
  redirect: redirectMock,
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => localeRef.current,
}))

function buildHomePage(headline: string, staffFactId: string): PageData {
  return {
    root: {
      props: {
        title: headline,
        description: `${headline} verified industrial export storefront.`,
      },
    },
    content: [
      {
        type: 'Hero',
        props: {
          id: 'hero-legal-gate-1',
          _v: 1,
          headline,
          subheadline: 'Factory-direct industrial luminaires for global projects.',
          media: { kind: 'none' },
          align: 'start',
        },
      },
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-legal-gate-1',
          _v: 1,
          title: 'Factory Scale',
          items: [{ label: 'Team Size', value: { $fact: staffFactId } }],
        },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-legal-gate-1',
          _v: 1,
          title: 'Request Quotation',
          extraFields: ['company', 'country'],
          submitLabel: 'Send Inquiry',
          consentText: 'We process business contact details solely to reply to your inquiry.',
          successMessage: 'Thank you. Your inquiry has been received.',
        },
      },
    ],
  }
}

function makeLegalHoldFormData(params: {
  readonly requiredDocs: readonly LegalDocKind[]
  readonly checkedDocs: readonly LegalDocKind[]
  readonly next?: string
  readonly docVersions?: Partial<Record<LegalDocKind, string>>
}): FormData {
  const fd = new FormData()
  fd.set('requiredDocs', params.requiredDocs.join(','))
  fd.set('next', params.next ?? '/editor')
  for (const kind of params.checkedDocs) {
    fd.set(`accept_${kind}`, 'on')
  }
  if (params.docVersions) {
    for (const [kind, ver] of Object.entries(params.docVersions)) {
      if (ver) fd.set(`docVersion_${kind}`, ver)
    }
  }
  return fd
}

function makeJsonPostRequest(pathname: string, body: unknown): Request {
  return new Request(`${ORIGIN}${pathname}`, {
    method: 'POST',
    headers: {
      Origin: ORIGIN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
}

interface WorkspaceFixture {
  readonly tenantId: string
  readonly siteId: string
  readonly pageId: string
  readonly hostname: string
  readonly owner: AdminSession
  readonly viewer: AdminSession
  readonly sales: AdminSession
  readonly staffFactId: string
  readonly homeV1: PageData
}

describe('LEGAL-RESIGN-GATE-ENFORCE — 协议版本与接受记录写入 PG、/legal-hold 真实落库与网站发布前强制重签门禁', () => {
  let fixture: TestDb
  let adminDb: Db
  let systemDb: Db
  const tempDirs: string[] = []

  async function makeTempStaticRoot(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'legal-resign-gate-static-'))
    tempDirs.push(dir)
    return dir
  }

  function actAs(session: AdminSession, locale: 'zh-CN' | 'en' = 'zh-CN'): void {
    sessionRef.current = session
    localeRef.current = locale
  }

  async function seedTenantWorkspace(slugPrefix: string): Promise<WorkspaceFixture> {
    const tenantId = randomUUID()
    const siteId = randomUUID()
    const ownerId = randomUUID()
    const viewerId = randomUUID()
    const salesId = randomUUID()
    const slug = `${slugPrefix}-${tenantId.slice(0, 8)}`
    const hostname = `${slug}.sites.neutral-host.test`

    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1::uuid, $2, 'Legal Gate Export Lighting Co Ltd', '合规门禁照明制造有限公司', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name)
         VALUES ($1::uuid, $2, 'Owner Rep'), ($3::uuid, $4, 'Viewer Member'), ($5::uuid, $6, 'Sales Member')`,
        [ownerId, `owner-${slug}@example.test`, viewerId, `viewer-${slug}@example.test`, salesId, `sales-${slug}@example.test`],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status)
         VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE'),
                ($1::uuid, $3::uuid, 'VIEWER', 'ACTIVE'),
                ($1::uuid, $4::uuid, 'SALES', 'ACTIVE')`,
        [tenantId, ownerId, viewerId, salesId],
      )
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1::uuid, $2::uuid, 'en', ARRAY['en', 'zh-CN']::text[])`, [
        siteId,
        tenantId,
      ])
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES ($1, $2::uuid, $3::uuid, NULL, 'SUBDOMAIN_ONLY')`,
        [hostname, tenantId, siteId],
      )
    })

    const owner: AdminSession = { tenantId, userId: ownerId }
    const viewer: AdminSession = { tenantId, userId: viewerId }
    const sales: AdminSession = { tenantId, userId: salesId }

    const repos = createPgDatabaseRepositories(adminDb)
    const draftFact = await repos.createDraftFactInDb({
      tenantId,
      userId: ownerId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'employee_count',
      origin: 'OWNER_INPUT',
      value: { t: 'number', n: 180 },
    })
    await repos.confirmFactInDb({
      tenantId,
      actor: { type: 'USER', id: ownerId },
      factId: draftFact.id,
    })

    const homeV1 = buildHomePage(`Legal Gate Storefront V1 (${slugPrefix})`, draftFact.id)
    const created = await createHomeDraft(adminDb, owner, siteId, 'en', homeV1)

    return {
      tenantId,
      siteId,
      pageId: created.pageId,
      hostname,
      owner,
      viewer,
      sales,
      staffFactId: draftFact.id,
      homeV1,
    }
  }

  async function auditTenantReleaseAndLegalTruth(tenantId: string, siteId: string) {
    return fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const site = (await tx.query<{ current_release_id: string | null }>('SELECT current_release_id FROM site WHERE id = $1::uuid', [siteId])).rows[0]
      const route = (await tx.query<{ release_id: string | null }>('SELECT release_id FROM edge_route WHERE site_id = $1::uuid', [siteId])).rows[0]
      const releases = (
        await tx.query<{ id: string; status: string }>(
          'SELECT id, status FROM site_release WHERE tenant_id = $1::uuid AND site_id = $2::uuid ORDER BY created_at ASC, id ASC',
          [tenantId, siteId],
        )
      ).rows
      const specs = (
        await tx.query<{ id: string; version: number }>(
          'SELECT id, version FROM site_spec_version WHERE tenant_id = $1::uuid AND site_id = $2::uuid ORDER BY version ASC',
          [tenantId, siteId],
        )
      ).rows
      const qaReports = (await tx.query<{ id: string }>('SELECT id FROM qa_report WHERE tenant_id = $1::uuid', [tenantId])).rows
      const acceptances = (
        await tx.query<{ doc_type: string; doc_version: string; accepted_by: string; ip: string | null }>(
          `SELECT doc_type, doc_version, accepted_by, host(ip) AS ip
             FROM legal_acceptance
            WHERE tenant_id = $1::uuid
            ORDER BY doc_type ASC, doc_version ASC`,
          [tenantId],
        )
      ).rows
      return {
        currentReleaseId: site?.current_release_id ?? null,
        edgeRouteReleaseId: route?.release_id ?? null,
        releases,
        specs,
        qaReports,
        acceptances,
      }
    })
  }

  beforeAll(async () => {
    vi.stubEnv('APP_PROFILE', 'local')
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    adminDb = createEntryDb(fixture.appDriver, 'admin')
    systemDb = fixture.db
    getDbMock.mockResolvedValue(adminDb)
  }, 120_000)

  beforeEach(() => {
    cookieJar.clear()
    headerMap.clear()
    redirectMock.mockClear()
    getDbMock.mockReset()
    getDbMock.mockResolvedValue(adminDb)
    resetDefaultStorefrontPublishBundle()
  })

  afterEach(() => {
    resetDefaultStorefrontPublishBundle()
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await fixture?.close()
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('1. 协议版本写入 PG、未接受时（含伪造 Cookie）所有发布入口均失败关闭且零写库落盘，/legal-hold 真实落库后（即使清空 Cookie）放行发布', async () => {
    const staticRoot = await makeTempStaticRoot()
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    resetDefaultStorefrontPublishBundle()

    // 1) 将全部 5 类必签协议基线版本写入 PostgreSQL legal_document_version
    const seededVersions = await seedCatalogLegalDocumentVersionsInDb(systemDb, {
      kinds: ALL_LEGAL_DOC_KINDS,
      effectiveAt: new Date('2026-12-01T00:00:00.000Z'),
      requiresReacceptance: true,
    })
    expect(seededVersions.map((v) => `${v.docType}:${v.version}`)).toEqual(['TERMS:v2.0', 'DPA:v2.0', 'PRIVACY:v2.0', 'AI_NOTICE:v1.1', 'AUP:v1.1'])

    const wsA = await seedTenantWorkspace('legal-alpha')
    actAs(wsA.owner, 'zh-CN')

    // 2) /legal-hold 服务端页面直接读取 PG 内待签的 5 类最新生效协议版本
    const pageElement = await LegalHoldPage({ searchParams: Promise.resolve({ next: '/editor' }) })
    const childProps = (pageElement as { props: { children: { props: { requiredDocs: readonly LegalDocKind[]; nextPath: string } } } }).props.children.props
    expect(childProps.requiredDocs).toEqual(['TERMS', 'DPA', 'PRIVACY', 'AI_NOTICE', 'ACCEPTABLE_USE'])
    expect(childProps.nextPath).toBe('/editor')

    // 3) 即使客户端伪造完整 Cookie 印章，只要 PG legal_acceptance 无真实记录，所有发布入口均被强制拦截
    cookieJar.set(LEGAL_RECONSENT_COOKIE, 'TERMS:v2.0,DPA:v2.0,PRIVACY:v2.0,AI_NOTICE:v1.1,ACCEPTABLE_USE:v1.1')

    // 3a) 受保护目标发布（publishReleaseAction 3 参）被拦截
    const blockedGuarded = await publishReleaseAction(toPuckData(wsA.homeV1), 'en', {
      siteId: wsA.siteId,
      pageId: wsA.pageId,
      expectedDraftVersion: 1,
    })
    expect(blockedGuarded.ok).toBe(false)
    if (blockedGuarded.ok || blockedGuarded.code !== 'legal_reconsent_required') {
      throw new Error(`Expected legal_reconsent_required, got ${JSON.stringify(blockedGuarded)}`)
    }
    expect(blockedGuarded.pendingDocs.map((d) => `${d.kind}:${d.requiredVersion}`)).toEqual([
      'TERMS:v2.0',
      'DPA:v2.0',
      'PRIVACY:v2.0',
      'AI_NOTICE:v1.1',
      'ACCEPTABLE_USE:v1.1',
    ])
    expect(blockedGuarded.reconsentUrl).toContain('/legal-hold?docs=TERMS%2CDPA%2CPRIVACY%2CAI_NOTICE%2CACCEPTABLE_USE')

    // 3b) 双参兼容发布（publishReleaseAction 2 参）同样被拦截
    const blockedLegacy = await publishReleaseAction(toPuckData(wsA.homeV1), 'en')
    expect(blockedLegacy).toMatchObject({
      ok: false,
      code: 'legal_reconsent_required',
    })

    // 3c) HTTP POST /api/editor/publish 返回 403 legal_reconsent_required
    const httpEditorBlocked = await postEditorPublishRoute(
      makeJsonPostRequest('/api/editor/publish', {
        data: toPuckData(wsA.homeV1),
        locale: 'en',
        target: { siteId: wsA.siteId, pageId: wsA.pageId, expectedDraftVersion: 1 },
      }),
    )
    expect(httpEditorBlocked.status).toBe(403)
    await expect(httpEditorBlocked.json()).resolves.toMatchObject({
      ok: false,
      code: 'legal_reconsent_required',
    })

    // 3d) HTTP POST /api/releases 同样返回 403 legal_reconsent_required（且无 site.publish 权限的 SALES 仍先返回 403 forbidden）
    const httpReleasesBlocked = await postReleasesRoute(makeJsonPostRequest('/api/releases', { locale: 'en' }))
    expect(httpReleasesBlocked.status).toBe(403)
    await expect(httpReleasesBlocked.json()).resolves.toMatchObject({
      ok: false,
      code: 'legal_reconsent_required',
    })

    actAs(wsA.sales, 'en')
    const salesForbiddenRes = await postReleasesRoute(makeJsonPostRequest('/api/releases', { locale: 'en' }))
    expect(salesForbiddenRes.status).toBe(403)
    await expect(salesForbiddenRes.json()).resolves.toMatchObject({
      code: 'forbidden',
    })
    actAs(wsA.owner, 'zh-CN')

    // 核验拦截后 PG 与静态磁盘均零写入
    const truthBeforeAccept = await auditTenantReleaseAndLegalTruth(wsA.tenantId, wsA.siteId)
    expect(truthBeforeAccept.currentReleaseId).toBeNull()
    expect(truthBeforeAccept.edgeRouteReleaseId).toBeNull()
    expect(truthBeforeAccept.releases).toHaveLength(0)
    expect(truthBeforeAccept.specs).toHaveLength(0)
    expect(truthBeforeAccept.qaReports).toHaveLength(0)
    expect(truthBeforeAccept.acceptances).toHaveLength(0)
    expect(await readdir(staticRoot)).toEqual([])

    // 4) /legal-hold 边界防护校验：漏勾、只读成员（VIEWER）、过期版本号均失败关闭且零落库
    cookieJar.clear()
    const incompleteRes = await acceptLegalReconsentAction(
      {},
      makeLegalHoldFormData({
        requiredDocs: ALL_LEGAL_DOC_KINDS,
        checkedDocs: ['TERMS', 'DPA'],
      }),
    )
    expect(incompleteRes).toEqual({ errorCode: 'incomplete' })
    expect(cookieJar.has(LEGAL_RECONSENT_COOKIE)).toBe(false)
    expect(redirectMock).not.toHaveBeenCalled()

    actAs(wsA.viewer, 'zh-CN')
    const viewerForbidden = await acceptLegalReconsentAction(
      {},
      makeLegalHoldFormData({
        requiredDocs: ALL_LEGAL_DOC_KINDS,
        checkedDocs: ALL_LEGAL_DOC_KINDS,
      }),
    )
    expect(viewerForbidden).toEqual({ errorCode: 'forbidden' })
    expect(cookieJar.has(LEGAL_RECONSENT_COOKIE)).toBe(false)

    actAs(wsA.owner, 'zh-CN')
    const outdatedVerRes = await acceptLegalReconsentAction(
      {},
      makeLegalHoldFormData({
        requiredDocs: ['TERMS'],
        checkedDocs: ['TERMS'],
        docVersions: { TERMS: 'v1.0-stale' },
      }),
    )
    expect(outdatedVerRes).toEqual({ errorCode: 'version_outdated' })
    expect((await auditTenantReleaseAndLegalTruth(wsA.tenantId, wsA.siteId)).acceptances).toHaveLength(0)

    // 5) 企业所有者通过 /legal-hold 正式勾选全部必签协议提交 -> 真实写入 PG legal_acceptance 并跳转
    headerMap.set('x-forwarded-for', '203.0.113.42, 198.51.100.1')
    await expect(
      acceptLegalReconsentAction(
        {},
        makeLegalHoldFormData({
          requiredDocs: ALL_LEGAL_DOC_KINDS,
          checkedDocs: ALL_LEGAL_DOC_KINDS,
          next: '/editor?page=home',
          docVersions: {
            TERMS: 'v2.0',
            DPA: 'v2.0',
            PRIVACY: 'v2.0',
            AI_NOTICE: 'v1.1',
            ACCEPTABLE_USE: 'v1.1',
          },
        }),
      ),
    ).rejects.toMatchObject({ destination: '/editor?page=home' })

    expect(cookieJar.get(LEGAL_RECONSENT_COOKIE)).toBe('TERMS:v2.0,DPA:v2.0,PRIVACY:v2.0,AI_NOTICE:v1.1,ACCEPTABLE_USE:v1.1')

    // 持久读回验证：清空内存 Cookie 后，直接从 PostgreSQL 读回 5 条不可变接受记录（含 IP 与签署人）
    cookieJar.clear()
    const persistedReceiptsA = await listTenantLegalAcceptancesFromDb(adminDb, wsA.owner)
    expect(persistedReceiptsA).toHaveLength(5)
    expect(
      persistedReceiptsA
        .map((r) => ({
          kind: r.kind,
          docType: r.docType,
          version: r.docVersion,
          signer: r.acceptedBy,
          ip: r.ip,
        }))
        .sort((a, b) => a.docType.localeCompare(b.docType)),
    ).toEqual([
      { kind: 'AI_NOTICE', docType: 'AI_NOTICE', version: 'v1.1', signer: wsA.owner.userId, ip: '203.0.113.42' },
      { kind: 'ACCEPTABLE_USE', docType: 'AUP', version: 'v1.1', signer: wsA.owner.userId, ip: '203.0.113.42' },
      { kind: 'DPA', docType: 'DPA', version: 'v2.0', signer: wsA.owner.userId, ip: '203.0.113.42' },
      { kind: 'PRIVACY', docType: 'PRIVACY', version: 'v2.0', signer: wsA.owner.userId, ip: '203.0.113.42' },
      { kind: 'TERMS', docType: 'TERMS', version: 'v2.0', signer: wsA.owner.userId, ip: '203.0.113.42' },
    ])

    // 6) 在浏览器无任何 Cookie 的情况下发起正式发布 -> 因 PG 已完整记录最新协议接受，发布成功上线 V1！
    const pubV1Res = await postEditorPublishRoute(
      makeJsonPostRequest('/api/editor/publish', {
        data: toPuckData(wsA.homeV1),
        locale: 'en',
        target: { siteId: wsA.siteId, pageId: wsA.pageId, expectedDraftVersion: 1 },
      }),
    )
    expect(pubV1Res.status).toBe(200)
    const pubV1Body = (await pubV1Res.json()) as {
      ok: true
      releaseId: string
      version: number
      status: string
    }
    expect(pubV1Body).toMatchObject({
      ok: true,
      version: 1,
      status: 'LIVE',
    })

    const truthAfterV1 = await auditTenantReleaseAndLegalTruth(wsA.tenantId, wsA.siteId)
    expect(truthAfterV1.currentReleaseId).toBe(pubV1Body.releaseId)
    expect(truthAfterV1.edgeRouteReleaseId).toBe(pubV1Body.releaseId)
  }, 90_000)

  it('2. 协议版本升级后未重签立即拦截新发布（保留既有 LIVE V1 不变），完成重签落库后恢复发布 V2 并严格保证跨租户隔离', async () => {
    const staticRoot = await makeTempStaticRoot()
    vi.stubEnv('STOREFRONT_STATIC_ROOT', staticRoot)
    resetDefaultStorefrontPublishBundle()

    const wsAlpha = await seedTenantWorkspace('resign-alpha')
    const wsBeta = await seedTenantWorkspace('resign-beta')

    // 1) 甲租户先完成当前全部有效协议（TERMS v2.0, DPA v2.0, PRIVACY v2.0, AI_NOTICE v1.1, ACCEPTABLE_USE v1.1）签署并成功发布 V1
    actAs(wsAlpha.owner, 'en')
    await expect(
      acceptLegalReconsentAction(
        {},
        makeLegalHoldFormData({
          requiredDocs: ALL_LEGAL_DOC_KINDS,
          checkedDocs: ALL_LEGAL_DOC_KINDS,
          next: '/editor',
        }),
      ),
    ).rejects.toMatchObject({ destination: '/editor' })

    const alphaV1 = await publishReleaseAction(toPuckData(wsAlpha.homeV1), 'en', {
      siteId: wsAlpha.siteId,
      pageId: wsAlpha.pageId,
      expectedDraftVersion: 1,
    })
    expect(alphaV1.ok).toBe(true)
    if (!alphaV1.ok) throw new Error('Expected Alpha V1 publish to succeed')
    expect(alphaV1.version).toBe(1)

    // 2) 跨租户隔离验证（阶段 A）：乙租户仅签署了 TERMS 与 PRIVACY（缺 DPA / AI_NOTICE / ACCEPTABLE_USE）
    //    - 乙租户查不到甲租户的任何 legal_acceptance 记录
    //    - 甲租户的签署绝不会使乙租户获准发布网站
    actAs(wsBeta.owner, 'en')
    expect(await listTenantLegalAcceptancesFromDb(adminDb, wsBeta.owner)).toEqual([])

    await expect(
      acceptLegalReconsentAction(
        {},
        makeLegalHoldFormData({
          requiredDocs: ['TERMS', 'PRIVACY'],
          checkedDocs: ['TERMS', 'PRIVACY'],
          next: '/editor',
        }),
      ),
    ).rejects.toMatchObject({ destination: '/editor' })

    const betaReceiptsPartial = await listTenantLegalAcceptancesFromDb(adminDb, wsBeta.owner)
    expect(betaReceiptsPartial.map((r) => `${r.kind}:${r.docVersion}`).sort()).toEqual(['PRIVACY:v2.0', 'TERMS:v2.0'])

    const betaBlocked = await publishReleaseAction(toPuckData(wsBeta.homeV1), 'en', {
      siteId: wsBeta.siteId,
      pageId: wsBeta.pageId,
      expectedDraftVersion: 1,
    })
    expect(betaBlocked.ok).toBe(false)
    if (betaBlocked.ok || betaBlocked.code !== 'legal_reconsent_required') {
      throw new Error('Expected Beta publish to be blocked by missing DPA/AI_NOTICE/ACCEPTABLE_USE')
    }
    expect(betaBlocked.pendingDocs.map((d) => d.kind)).toEqual(['DPA', 'AI_NOTICE', 'ACCEPTABLE_USE'])
    expect((await auditTenantReleaseAndLegalTruth(wsBeta.tenantId, wsBeta.siteId)).currentReleaseId).toBeNull()

    // 3) 平台发布新生效版本 DPA v3.0（立即生效），同时登记一条尚未到生效时间的未来版本 TERMS v9.0-future
    await registerLegalDocumentVersionInDb(systemDb, {
      kind: 'DPA',
      version: 'v3.0',
      effectiveAt: new Date(Date.now() - 1_000),
      requiresReacceptance: true,
      summary: '新增欧盟跨境子处理方清单与 72 小时安全事件通知义务。',
    })
    await registerLegalDocumentVersionInDb(systemDb, {
      kind: 'TERMS',
      version: 'v9.0-future',
      effectiveAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1_000),
      requiresReacceptance: true,
      summary: '30 天后才生效的远期服务条款版本。',
    })

    // 4) 甲租户保存 V2 草稿并尝试发布 -> 因 DPA 已升级为 v3.0 且甲仅签过 v2.0，必须被强制拦截，而未来未生效的 TERMS v9.0-future 不提前误拦！
    actAs(wsAlpha.owner, 'zh-CN')
    const alphaHomeV2 = buildHomePage('Alpha Upgraded Storefront V2', wsAlpha.staffFactId)
    const savedV2 = await saveDraft(adminDb, wsAlpha.owner, {
      pageId: wsAlpha.pageId,
      locale: 'en',
      baseVersion: 1,
      data: alphaHomeV2,
      requiredBlockIds: ['inq-legal-gate-1'],
    })
    expect(savedV2).toEqual({ ok: true, draftVersion: 2 })

    const gateEvalBeforeReconsent = await evaluateTenantLegalPublishGate(adminDb, wsAlpha.owner, { uiLocale: 'zh-CN' })
    expect(gateEvalBeforeReconsent.allowed).toBe(false)
    if (gateEvalBeforeReconsent.allowed) throw new Error('Expected gate evaluation to block on DPA v3.0')
    expect(gateEvalBeforeReconsent.pendingDocs).toEqual([
      expect.objectContaining({
        kind: 'DPA',
        docType: 'DPA',
        requiredVersion: 'v3.0',
        acceptedVersion: 'v2.0',
        requiresReacceptance: true,
      }),
    ])

    const alphaBlockedOnUpgrade = await publishReleaseAction(toPuckData(alphaHomeV2), 'en', {
      siteId: wsAlpha.siteId,
      pageId: wsAlpha.pageId,
      expectedDraftVersion: 2,
    })
    expect(alphaBlockedOnUpgrade).toMatchObject({
      ok: false,
      code: 'legal_reconsent_required',
      reconsentUrl: '/legal-hold?docs=DPA&next=%2Feditor',
    })

    // 同时核验站点发布台 POST /api/releases 同样拦截甲租户未重签 DPA v3.0 的发布，且甲租户线上指针仍稳定停留在 V1
    const alphaApiReleasesBlocked = await postReleasesRoute(makeJsonPostRequest('/api/releases', { locale: 'en' }))
    expect(alphaApiReleasesBlocked.status).toBe(403)
    await expect(alphaApiReleasesBlocked.json()).resolves.toMatchObject({
      ok: false,
      code: 'legal_reconsent_required',
    })

    const alphaTruthWhileBlocked = await auditTenantReleaseAndLegalTruth(wsAlpha.tenantId, wsAlpha.siteId)
    expect(alphaTruthWhileBlocked.currentReleaseId).toBe(alphaV1.releaseId)
    expect(alphaTruthWhileBlocked.releases).toEqual([{ id: alphaV1.releaseId, status: 'LIVE' }])

    // 5) /legal-hold 无参访问自动精准聚焦待重签的 DPA（且展示最新版本 v3.0），甲租户完成 DPA v3.0 重签落库
    const holdPageForUpgrade = await LegalHoldPage({ searchParams: Promise.resolve({ next: '/editor' }) })
    const upgradeHoldProps = (
      holdPageForUpgrade as {
        props: {
          children: {
            props: {
              requiredDocs: readonly LegalDocKind[]
              docCatalog: Readonly<Record<LegalDocKind, { version: string }>>
            }
          }
        }
      }
    ).props.children.props
    expect(upgradeHoldProps.requiredDocs).toEqual(['DPA'])
    expect(upgradeHoldProps.docCatalog.DPA.version).toBe('v3.0')

    await expect(
      acceptLegalReconsentAction(
        {},
        makeLegalHoldFormData({
          requiredDocs: ['DPA'],
          checkedDocs: ['DPA'],
          next: '/editor',
          docVersions: { DPA: 'v3.0' },
        }),
      ),
    ).rejects.toMatchObject({ destination: '/editor' })

    // 核验甲租户在 PG 中同时保留了 DPA v2.0 历史证据与新签的 DPA v3.0 记录（只增不改）
    const alphaTruthAfterResign = await auditTenantReleaseAndLegalTruth(wsAlpha.tenantId, wsAlpha.siteId)
    expect(alphaTruthAfterResign.acceptances.filter((r) => r.doc_type === 'DPA').map((r) => r.doc_version)).toEqual(['v2.0', 'v3.0'])

    // 6) 甲租户重签 DPA v3.0 后重新发布 V2 -> 成功上线 V2，旧版 V1 转为 SUPERSEDED
    cookieJar.clear()
    const alphaV2 = await publishReleaseAction(toPuckData(alphaHomeV2), 'en', {
      siteId: wsAlpha.siteId,
      pageId: wsAlpha.pageId,
      expectedDraftVersion: 2,
    })
    expect(alphaV2.ok).toBe(true)
    if (!alphaV2.ok) throw new Error('Expected Alpha V2 publish to succeed after DPA v3.0 re-acceptance')
    expect(alphaV2.version).toBe(2)
    expect(alphaV2.status).toBe('LIVE')

    const alphaTruthAfterV2 = await auditTenantReleaseAndLegalTruth(wsAlpha.tenantId, wsAlpha.siteId)
    expect(alphaTruthAfterV2.currentReleaseId).toBe(alphaV2.releaseId)
    expect(alphaTruthAfterV2.releases.find((r) => r.id === alphaV1.releaseId)?.status).toBe('SUPERSEDED')
    expect(alphaTruthAfterV2.releases.find((r) => r.id === alphaV2.releaseId)?.status).toBe('LIVE')

    // 7) 跨租户隔离验证（阶段 B）：甲租户重签 DPA v3.0 并上线 V2 后，乙租户仍因缺 DPA v3.0 / AI_NOTICE v1.1 / ACCEPTABLE_USE v1.1 而被阻断；
    //    乙租户单独补齐自身重签后才独立获准发布 V1，且全程不污染甲租户任何指针
    actAs(wsBeta.owner, 'en')
    const betaStillBlocked = await publishReleaseAction(toPuckData(wsBeta.homeV1), 'en', {
      siteId: wsBeta.siteId,
      pageId: wsBeta.pageId,
      expectedDraftVersion: 1,
    })
    expect(betaStillBlocked.ok).toBe(false)
    if (betaStillBlocked.ok || betaStillBlocked.code !== 'legal_reconsent_required') {
      throw new Error('Expected Beta to remain blocked until Beta accepts latest agreements')
    }
    expect(betaStillBlocked.pendingDocs.map((d) => `${d.kind}:${d.requiredVersion}`)).toEqual(['DPA:v3.0', 'AI_NOTICE:v1.1', 'ACCEPTABLE_USE:v1.1'])

    await expect(
      acceptLegalReconsentAction(
        {},
        makeLegalHoldFormData({
          requiredDocs: ['DPA', 'AI_NOTICE', 'ACCEPTABLE_USE'],
          checkedDocs: ['DPA', 'AI_NOTICE', 'ACCEPTABLE_USE'],
          next: '/editor',
        }),
      ),
    ).rejects.toMatchObject({ destination: '/editor' })

    const betaV1 = await publishReleaseAction(toPuckData(wsBeta.homeV1), 'en', {
      siteId: wsBeta.siteId,
      pageId: wsBeta.pageId,
      expectedDraftVersion: 1,
    })
    expect(betaV1.ok).toBe(true)
    if (!betaV1.ok) throw new Error('Expected Beta V1 publish to succeed after completing re-acceptance')
    expect(betaV1.version).toBe(1)

    expect((await auditTenantReleaseAndLegalTruth(wsAlpha.tenantId, wsAlpha.siteId)).currentReleaseId).toBe(alphaV2.releaseId)
    expect((await auditTenantReleaseAndLegalTruth(wsBeta.tenantId, wsBeta.siteId)).currentReleaseId).toBe(betaV1.releaseId)
  }, 90_000)

  it('3. 同版重复提交幂等保留原回执；配置 DATABASE_URL 且数据库不可用时严格失败关闭（绝不退回仅写 Cookie）；无 DATABASE_URL 纯单测环境优雅兼容', async () => {
    const wsGamma = await seedTenantWorkspace('idempotent-gamma')
    actAs(wsGamma.owner, 'zh-CN')

    // 1) 同版首次提交与二次重放幂等：回执 ID 与时间戳完全一致，不产生重复记录
    await expect(
      acceptLegalReconsentAction(
        {},
        makeLegalHoldFormData({
          requiredDocs: ['TERMS'],
          checkedDocs: ['TERMS'],
          next: '/',
        }),
      ),
    ).rejects.toMatchObject({ destination: '/' })

    const firstReceipts = await listTenantLegalAcceptancesFromDb(adminDb, wsGamma.owner)
    expect(firstReceipts).toHaveLength(1)

    await expect(
      acceptLegalReconsentAction(
        {},
        makeLegalHoldFormData({
          requiredDocs: ['TERMS'],
          checkedDocs: ['TERMS'],
          next: '/',
        }),
      ),
    ).rejects.toMatchObject({ destination: '/' })

    const secondReceipts = await listTenantLegalAcceptancesFromDb(adminDb, wsGamma.owner)
    expect(secondReceipts).toEqual(firstReceipts)

    // 2) 配置了真库 DATABASE_URL 但连接失败时：必须失败关闭，绝不写 Cookie 谎报签署完成
    cookieJar.clear()
    redirectMock.mockClear()
    vi.stubEnv('DATABASE_URL', 'postgres://app_login_admin:unavailable@127.0.0.1:1/unreachable')
    getDbMock.mockRejectedValueOnce(new Error('database connection refused'))

    const dbDownState = await acceptLegalReconsentAction(
      {},
      makeLegalHoldFormData({
        requiredDocs: ['TERMS', 'DPA', 'PRIVACY'],
        checkedDocs: ['TERMS', 'DPA', 'PRIVACY'],
        next: '/editor',
      }),
    )
    expect(dbDownState).toEqual({ errorCode: 'persist_failed' })
    expect(cookieJar.has(LEGAL_RECONSENT_COOKIE)).toBe(false)
    expect(redirectMock).not.toHaveBeenCalled()

    // 3) 无 DATABASE_URL 的纯组件单测环境优雅兼容
    vi.stubEnv('DATABASE_URL', '')
    getDbMock.mockRejectedValueOnce(new Error('缺少 DATABASE_URL'))
    await expect(
      acceptLegalReconsentAction(
        {},
        makeLegalHoldFormData({
          requiredDocs: ['TERMS', 'DPA', 'PRIVACY'],
          checkedDocs: ['TERMS', 'DPA', 'PRIVACY'],
          next: '/onboarding/preflight',
        }),
      ),
    ).rejects.toMatchObject({ destination: '/onboarding/preflight' })
    expect(cookieJar.get(LEGAL_RECONSENT_COOKIE)).toBe('TERMS:v2.0,DPA:v2.0,PRIVACY:v2.0')
  }, 60_000)
})
