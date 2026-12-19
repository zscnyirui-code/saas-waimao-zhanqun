// LAUNCH-P0-INQUIRY-WORKER-PG：买家站 storefront-worker 表单与页脚举报直连真实 PostgreSQL（PGlite / 隔离 PG 18.7）独立锁测。
// 覆盖按主机名与可信发布版本解析站点归属、直连 acceptPublicInquiryInDb / acceptFooterReportInDb（替换内存 Store）、
// 跨租户隔离、同键幂等、商户收件箱读回与受控回复草稿闭环；全部租户与载荷均为合成测试夹具，零外网调用、零真实发信。

import type { TenantContext } from '@platform/core'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { autoAssignInquiryInDb } from '../../../packages/db-repositories/src/inquiry-auto-assignment.ts'
import { listMemberInquiryInboxInDb } from '../../../packages/db-repositories/src/inquiry-member-inbox.ts'
import { saveOwnManualDraftInDb } from '../../../packages/db-repositories/src/own-manual-draft.ts'
import { getLatestOwnReplyDeliveryInDb } from '../../../packages/db-repositories/src/own-reply-delivery.ts'
import { createStorefrontWorker } from '../src/index.ts'

const uid = (n: number) => `a1000000-2222-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const SITE_A = uid(11)
const SITE_B = uid(12)
const OWNER_A = uid(21)
const OWNER_B = uid(22)
const MEMBER_A = uid(31)
const MEMBER_B = uid(32)
const REL_A = 'rel-launch-p0-a-1'
const REL_B = 'rel-launch-p0-b-1'

function ownerCtx(tenantId: string, userId: string): TenantContext {
  return {
    tenantId,
    userId,
    membershipId: `mem-${tenantId.slice(-2)}`,
    role: 'OWNER',
    grants: [],
    trustLevel: 'T2',
    locale: 'en',
    timeZone: 'UTC',
    requestId: `req-${tenantId.slice(-2)}`,
    ip: '198.51.100.1',
    country: 'US',
  }
}

let fx: TestDb
let edgeDb: Db
let adminDb: Db
let workerDb: Db
let precompiledFilesA: CompiledReleaseArtifact['files']
let precompiledFilesB: CompiledReleaseArtifact['files']
const demoTemplate = buildDemoCompileInput()

async function auditInquiries(tenantId: string, idempotencyKey: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{
      id: string
      tenant_id: string
      site_id: string | null
      channel: string
      status: string
      idempotency_key: string
      buyer_name: string | null
      buyer_email: string | null
      buyer_country: string | null
      subject: string | null
      message: string
    }>(
      `SELECT id, tenant_id, site_id, channel, status, idempotency_key,
              buyer_name, buyer_email, buyer_country, subject, message
         FROM inquiry
        WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, idempotencyKey],
    )
    return res.rows
  })
}

async function auditFooterReports(tenantId: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{
      id: string
      tenant_id: string
      source: string
      category: string
      target_url: string
      status: string
    }>(
      `SELECT id, tenant_id, source, category, target_url, status
         FROM abuse_report
        WHERE tenant_id = $1 AND source = 'SITE_FOOTER'
        ORDER BY received_at ASC, id ASC`,
      [tenantId],
    )
    return res.rows
  })
}

async function setupPgStorefrontWorker(opts?: {
  readonly overrideSiteTarget?: (input: { readonly hostname: string; readonly releaseId: string; readonly tenantId: string }) => {
    readonly tenantId: string
    readonly siteId: string | null
    readonly releaseId: string
    readonly canonicalSiteUrl: string
  } | null
}) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const externalFetch = vi.fn(() => {
    throw new Error('Unexpected external network fetch during isolated PG storefront test')
  })
  vi.stubGlobal('fetch', externalFetch)

  const runtime = createPlatformBackendRuntime()
  expect(runtime.adapters.mail.sandbox).toBe(true)
  expect(runtime.adapters.turnstile.sandbox).toBe(true)

  const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'p0-inq-pg-a')
  const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'p0-inq-pg-b')
  const baseUrlA = `https://${hostA}`
  const baseUrlB = `https://${hostB}`

  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_A,
    releaseId: REL_A,
    trustLevel: demoTemplate.trustLevel,
    servingState: demoTemplate.servingState,
    files: precompiledFilesA,
  })

  await runtime.siteEngine.publishStaticRelease({
    tenantId: TENANT_B,
    releaseId: REL_B,
    trustLevel: demoTemplate.trustLevel,
    servingState: demoTemplate.servingState,
    files: precompiledFilesB,
  })

  const trustedRegistry = new Map([
    [hostA, { tenantId: TENANT_A, siteId: SITE_A, releaseId: REL_A, canonicalSiteUrl: `${baseUrlA}/` }],
    [hostB, { tenantId: TENANT_B, siteId: SITE_B, releaseId: REL_B, canonicalSiteUrl: `${baseUrlB}/` }],
  ])

  const worker = createStorefrontWorker({
    runtime,
    pgEdge: {
      edgeDb,
      resolveSiteTarget: ({ hostname, pointer }) => {
        if (opts?.overrideSiteTarget) {
          return opts.overrideSiteTarget({ hostname, releaseId: pointer.releaseId, tenantId: pointer.tenantId })
        }
        return trustedRegistry.get(hostname) ?? null
      },
    },
  })

  return {
    runtime,
    worker,
    hostA,
    hostB,
    baseUrlA,
    baseUrlB,
    externalFetch,
  }
}

beforeAll(async () => {
  const renderer = createStaticSiteRenderer()
  precompiledFilesA = renderer.compileStaticSiteRelease({
    ...demoTemplate,
    tenantId: TENANT_A,
    baseUrl: 'https://p0-inq-pg-a.sites.neutral-host.test',
    releaseId: REL_A,
  }).files
  precompiledFilesB = renderer.compileStaticSiteRelease({
    ...demoTemplate,
    tenantId: TENANT_B,
    baseUrl: 'https://p0-inq-pg-b.sites.neutral-host.test',
    releaseId: REL_B,
  }).files

  const files = loadMigrations()
  expect(files.some((f) => f.name === '0500_d1_inquiry_intake.sql')).toBe(true)
  expect(files.some((f) => f.name === '0910_i2_abuse_report.sql')).toBe(true)
  fx = await createTestDb({ files, cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')
  workerDb = createEntryDb(fx.appDriver, 'worker')

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ($1, 'p0-inq-worker-a', 'Synthetic Alpha Lighting Ltd', '合成甲照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ($2, 'p0-inq-worker-b', 'Synthetic Beta Lighting Ltd', '合成乙照明', 'VN', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES
        ($1, 'owner-a@alpha.example.invalid', 'Owner Alpha'),
        ($2, 'owner-b@beta.example.invalid', 'Owner Beta')`,
      [OWNER_A, OWNER_B],
    )
    await tx.query(
      `INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES
        ($1, $2, $3, 'OWNER', 'ACTIVE'),
        ($4, $5, $6, 'OWNER', 'ACTIVE')`,
      [MEMBER_A, TENANT_A, OWNER_A, MEMBER_B, TENANT_B, OWNER_B],
    )
    await tx.query(
      `INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
        ($1, $2, 'en', ARRAY['en'], 'LIVE'),
        ($3, $4, 'en', ARRAY['en'], 'LIVE')`,
      [SITE_A, TENANT_A, SITE_B, TENANT_B],
    )
    await tx.query(
      `INSERT INTO inquiry_setting (tenant_id, assignment_mode) VALUES
        ($1, 'ROUND_ROBIN'),
        ($2, 'ROUND_ROBIN')`,
      [TENANT_A, TENANT_B],
    )
    await tx.query(
      `INSERT INTO inquiry_assignment_rule (tenant_id, position, membership_id, enabled) VALUES
        ($1, 0, $2, true),
        ($3, 0, $4, true)`,
      [TENANT_A, MEMBER_A, TENANT_B, MEMBER_B],
    )
  })
}, 120_000)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await fx?.close()
}, 60_000)

describe('LAUNCH-P0-INQUIRY-WORKER-PG: storefront-worker 直连真库询盘、举报与商户收件箱受控回复闭环', () => {
  it('夹具控制：edge 入口仅具 app_public 只写权限，无 SELECT 权限', async () => {
    const res = await edgeDb.asPublic({ tenantId: TENANT_A }, (tx) =>
      tx.query(`SELECT current_user::text AS role,
                       has_column_privilege(current_user, 'inquiry', 'idempotency_key', 'INSERT') AS can_insert_inquiry,
                       has_table_privilege(current_user, 'inquiry', 'SELECT') AS can_select_inquiry,
                       has_table_privilege(current_user, 'abuse_report', 'SELECT') AS can_select_report`),
    )
    expect(res.rows).toStrictEqual([
      {
        role: 'app_public',
        can_insert_inquiry: true,
        can_select_inquiry: false,
        can_select_report: false,
      },
    ])
  }, 60_000)

  it('表单询盘按主机名与可信发布版本归属直连 acceptPublicInquiryInDb（替换内存 Store），同键幂等且跨租户隔离', async () => {
    const env = await setupPgStorefrontWorker()
    const submitMemorySpy = vi.spyOn(env.runtime.crmInquiries, 'submitInquiry')
    const sharedKey = 'p0-worker-idem-shared-0001'

    const makeFormRequest = (baseUrl: string, fields: Record<string, string>, country: string) =>
      new Request(`${baseUrl}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'cf-connecting-ip': '198.51.100.51',
          'cf-ipcountry': country,
        },
        body: new URLSearchParams(fields).toString(),
      })

    // 1. 发往 hostA，载荷故意伪造 tenantId=TENANT_B：必须按主机名与发布版本归属 TENANT_A / SITE_A，绝不写内存 Store
    const firstPayload = {
      tenantId: TENANT_B,
      idempotencyKey: sharedKey,
      name: 'Clara Weber',
      email: 'clara@weber-industrial.example.invalid',
      company: 'Weber Industrial GmbH',
      phone: '+49-40-5550101',
      subject: 'Highbay 150W RFQ',
      quantity: '250',
      message: 'Need FOB quote and IES files for 250 units of 150W highbay fixtures.',
      consent: 'on',
      landingPath: '/products/highbay-150w',
      utmSource: 'google',
      'cf-turnstile-response': 'test-turnstile-pass',
    }
    const [res1, res2] = await Promise.all([
      env.worker.fetch(makeFormRequest(env.baseUrlA, firstPayload, 'DE')),
      env.worker.fetch(makeFormRequest(env.baseUrlA, firstPayload, 'DE')),
    ])
    const res3 = await env.worker.fetch(
      makeFormRequest(env.baseUrlA, { ...firstPayload, message: 'Tampered replay payload must not overwrite existing row.' }, 'DE'),
    )

    for (const res of [res1, res2, res3]) {
      expect(res.status).toBe(202)
      expect(res.headers.get('set-cookie')).toBeNull()
      expect(await res.json()).toStrictEqual({ accepted: true })
    }

    // 内存 Store 必须未被调用、零记录
    expect(submitMemorySpy).not.toHaveBeenCalled()
    expect(env.runtime.crmInquiries.listMerchantInquiries(ownerCtx(TENANT_A, OWNER_A), { includeSpam: true })).toHaveLength(0)

    // 真库仅存 1 条 TENANT_A / SITE_A 记录，且保留首次消息
    const rowsA = await auditInquiries(TENANT_A, sharedKey)
    expect(rowsA).toHaveLength(1)
    expect(rowsA[0]).toMatchObject({
      tenant_id: TENANT_A,
      site_id: SITE_A,
      channel: 'WEB_FORM',
      status: 'NEW',
      idempotency_key: sharedKey,
      buyer_name: 'Clara Weber',
      buyer_email: 'clara@weber-industrial.example.invalid',
      buyer_country: 'DE',
      subject: 'Highbay 150W RFQ',
      message: firstPayload.message,
    })

    // 2. 相同 idempotencyKey 发往 hostB（multipart/form-data）：跨租户独立落库 TENANT_B / SITE_B
    const fdB = new FormData()
    fdB.append('tenantId', TENANT_A)
    fdB.append('idempotencyKey', sharedKey)
    fdB.append('name', 'Kenji Sato')
    fdB.append('email', 'kenji@sato-optics.example.invalid')
    fdB.append('message', 'Requesting sample lead time for Tenant B warehouse lighting.')
    fdB.append('consent', 'on')
    fdB.append('cf-turnstile-response', 'test-turnstile-pass')

    const resB = await env.worker.fetch(
      new Request(`${env.baseUrlB}/_api/inquiry`, {
        method: 'POST',
        headers: { 'cf-connecting-ip': '198.51.100.52', 'cf-ipcountry': 'JP' },
        body: fdB,
      }),
    )
    expect(resB.status).toBe(202)
    expect(await resB.json()).toStrictEqual({ accepted: true })

    const rowsB = await auditInquiries(TENANT_B, sharedKey)
    expect(rowsB).toHaveLength(1)
    expect(rowsB[0]).toMatchObject({
      tenant_id: TENANT_B,
      site_id: SITE_B,
      channel: 'WEB_FORM',
      status: 'NEW',
      idempotency_key: sharedKey,
      buyer_name: 'Kenji Sato',
      buyer_email: 'kenji@sato-optics.example.invalid',
      buyer_country: 'JP',
    })

    // 3. 未知主机名与不可信发布版本映射一律拒绝且零写入
    const unknownRes = await env.worker.fetch(
      makeFormRequest('https://unknown-host.example.test', { ...firstPayload, idempotencyKey: 'p0-worker-unknown-0002' }, 'US'),
    )
    expect(unknownRes.status).toBe(404)
    expect(await auditInquiries(TENANT_A, 'p0-worker-unknown-0002')).toStrictEqual([])

    const mismatchEnv = await setupPgStorefrontWorker({
      overrideSiteTarget: ({ hostname }) => ({
        tenantId: TENANT_B,
        siteId: SITE_B,
        releaseId: 'rel-tampered-999',
        canonicalSiteUrl: `https://${hostname}/`,
      }),
    })
    const mismatchRes = await mismatchEnv.worker.fetch(
      makeFormRequest(mismatchEnv.baseUrlA, { ...firstPayload, idempotencyKey: 'p0-worker-mismatch-0003' }, 'US'),
    )
    expect(mismatchRes.status).toBe(404)
    expect(await auditInquiries(TENANT_A, 'p0-worker-mismatch-0003')).toStrictEqual([])
    expect(await auditInquiries(TENANT_B, 'p0-worker-mismatch-0003')).toStrictEqual([])

    // 4. 商户收件箱真库读回 + 跨租户 RLS 隔离 + 受控回复草稿闭环（不自动外发）
    const inboxA = await listMemberInquiryInboxInDb(adminDb, TENANT_A, OWNER_A)
    const inboxB = await listMemberInquiryInboxInDb(adminDb, TENANT_B, OWNER_B)
    const inquiryAId = rowsA[0]?.id ?? ''
    const inquiryBId = rowsB[0]?.id ?? ''
    expect(inboxA.map((item) => item.id)).toContain(inquiryAId)
    expect(inboxA.map((item) => item.id)).not.toContain(inquiryBId)
    expect(inboxB.map((item) => item.id)).toContain(inquiryBId)
    expect(inboxB.map((item) => item.id)).not.toContain(inquiryAId)

    const assignedUserA = await autoAssignInquiryInDb(workerDb, TENANT_A, inquiryAId)
    expect(assignedUserA).toBe(OWNER_A)

    const draftInput = {
      inquiryId: inquiryAId,
      language: 'en',
      subject: 'Re: Highbay 150W RFQ',
      body: 'Thank you for your inquiry. Attached is our preliminary FOB Ningbo schedule pending your confirmation.',
      idempotencyKey: 'p0-reply-draft-key-0001',
    }
    const draft1 = await saveOwnManualDraftInDb(adminDb, TENANT_A, OWNER_A, draftInput)
    const draft2 = await saveOwnManualDraftInDb(adminDb, TENANT_A, OWNER_A, draftInput)
    expect(draft1.status).toBe('DRAFT')
    expect(draft2).toStrictEqual(draft1)

    // 受控回复验证：仅创建草稿，未审批前无任何外发记录
    expect(await getLatestOwnReplyDeliveryInDb(adminDb, TENANT_A, OWNER_A, inquiryAId)).toBeNull()

    // 跨租户商户尝试回复他店询盘必须被拒绝
    await expect(
      saveOwnManualDraftInDb(adminDb, TENANT_B, OWNER_B, {
        ...draftInput,
        idempotencyKey: 'p0-reply-draft-cross-0002',
      }),
    ).rejects.toThrow()

    expect(mismatchEnv.externalFetch).not.toHaveBeenCalled()
    expect(env.runtime.adapters.mail.listInboxForTenant(TENANT_A)).toHaveLength(0)
  }, 120_000)

  it('页脚举报 /_api/report 按主机名与可信发布版本直连 acceptFooterReportInDb，忽略伪造归属、幂等且跨租户隔离', async () => {
    const env = await setupPgStorefrontWorker()
    const submissionId = 'f1000000-3333-4000-8000-000000000099'

    const reportReqA = () =>
      new Request(`${env.baseUrlA}/_api/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tenantId: TENANT_B,
          targetUrl: 'https://spoofed-target.example.invalid/',
          category: 'COUNTERFEIT',
          submissionId,
        }),
      })

    const r1 = await env.worker.fetch(reportReqA())
    const r2 = await env.worker.fetch(reportReqA())
    expect(r1.status).toBe(202)
    expect(r2.status).toBe(202)
    expect(r1.headers.get('set-cookie')).toBeNull()
    expect(await r1.json()).toStrictEqual({ accepted: true })
    expect(await r2.json()).toStrictEqual({ accepted: true })

    const reportsA = await auditFooterReports(TENANT_A)
    expect(reportsA).toHaveLength(1)
    expect(reportsA[0]).toMatchObject({
      tenant_id: TENANT_A,
      source: 'SITE_FOOTER',
      category: 'COUNTERFEIT',
      target_url: `${env.baseUrlA}/`,
      status: 'NEW',
    })

    // 同 submissionId 以表单提交至 hostB：跨租户命名空间独立入库 TENANT_B
    const formReportB = new URLSearchParams({
      tenantId: TENANT_A,
      category: 'IMPERSONATION',
      submissionId,
    })
    const rB = await env.worker.fetch(
      new Request(`${env.baseUrlB}/_api/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: formReportB.toString(),
      }),
    )
    expect(rB.status).toBe(202)
    expect(await rB.json()).toStrictEqual({ accepted: true })

    const reportsB = await auditFooterReports(TENANT_B)
    expect(reportsB).toHaveLength(1)
    expect(reportsB[0]).toMatchObject({
      tenant_id: TENANT_B,
      source: 'SITE_FOOTER',
      category: 'IMPERSONATION',
      target_url: `${env.baseUrlB}/`,
      status: 'NEW',
    })

    // 非法分类或非 UUIDv4 submissionId 拒绝且零写入
    const badRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/report`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ category: 'NOT_A_CATEGORY', submissionId: 'bad-id' }),
      }),
    )
    expect(badRes.status).toBe(400)
    expect(await auditFooterReports(TENANT_A)).toHaveLength(1)
    expect(env.externalFetch).not.toHaveBeenCalled()
  }, 120_000)
})
