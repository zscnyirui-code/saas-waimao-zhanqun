// FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT：公开买家询盘服务端核验与明确同意一致性独立验收测试（J2-03 TDD 锁测）。
// 仅在无凭据、无外部网络的隔离内存 PGlite 环境下，以温和的合成合法业务提交、正常重试与默认拒绝控制流进行验收：
// 1. JSON 与表单（urlencoded / multipart）统一依据服务端 runtime.adapters.turnstile.verifyToken 结果与明确同意受理；
// 2. 核验缺失/未通过（403）、核验适配器不可用或异常（503）、明确同意无法确认（422 且不消耗核验令牌）时不受理、零落库；
// 3. 客户端自述 turnstileVerified / syntheticProbe 不得替代服务端核验或篡改公开询盘 is_test 标记；
// 4. 保留匿名回执 202 { accepted: true }（无 Set-Cookie）、同键正常重试幂等与商户收件箱真库读回。

import { createPlatformBackendRuntime, type PlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { listMemberInquiryInboxInDb } from '../../../packages/db-repositories/src/inquiry-member-inbox.ts'
import { createStorefrontWorker } from '../src/index.ts'

const uid = (n: number) => `d1c00000-5555-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const SITE_A = uid(11)
const OWNER_A = uid(21)
const MEMBER_A = uid(31)
const REL_A = 'rel-fix-d1-consent-verify-a-1'

interface AuditedInquiryRow {
  readonly id: string
  readonly tenant_id: string
  readonly site_id: string | null
  readonly channel: string
  readonly status: string
  readonly idempotency_key: string
  readonly buyer_name: string | null
  readonly buyer_email: string | null
  readonly message: string
  readonly consent: Record<string, unknown>
  readonly is_test: boolean
}

let fx: TestDb
let edgeDb: Db
let adminDb: Db
let precompiledFilesA: CompiledReleaseArtifact['files']
const demoTemplate = buildDemoCompileInput()

async function auditInquiriesByKey(tenantId: string, idempotencyKey: string): Promise<readonly AuditedInquiryRow[]> {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<AuditedInquiryRow>(
      `SELECT id, tenant_id, site_id, channel, status, idempotency_key,
              buyer_name, buyer_email, message, consent, is_test
         FROM inquiry
        WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, idempotencyKey],
    )
    return res.rows
  })
}

async function countTenantInquiries(tenantId: string): Promise<number> {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ readonly total: number }>(
      `SELECT count(*)::int AS total
         FROM inquiry
        WHERE tenant_id = $1`,
      [tenantId],
    )
    return res.rows[0]?.total ?? 0
  })
}

async function setupPgStorefrontWorker(opts?: { readonly customizeRuntime?: (baseRuntime: PlatformBackendRuntime) => PlatformBackendRuntime }) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  const externalFetch = vi.fn(() => {
    throw new Error('Unexpected external network fetch during isolated D1 verification & consent PG test')
  })
  vi.stubGlobal('fetch', externalFetch)

  const baseRuntime = createPlatformBackendRuntime()
  expect(baseRuntime.adapters.mail.sandbox).toBe(true)
  expect(baseRuntime.adapters.turnstile.sandbox).toBe(true)

  const hostA = baseRuntime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'fix-d1-verify-consent-a')
  const baseUrlA = `https://${hostA}`

  await baseRuntime.siteEngine.publishStaticRelease({
    tenantId: TENANT_A,
    releaseId: REL_A,
    trustLevel: demoTemplate.trustLevel,
    servingState: demoTemplate.servingState,
    files: precompiledFilesA,
  })

  const runtime = opts?.customizeRuntime ? opts.customizeRuntime(baseRuntime) : baseRuntime
  const trustedRegistry = new Map([[hostA, { tenantId: TENANT_A, siteId: SITE_A, releaseId: REL_A, canonicalSiteUrl: `${baseUrlA}/` }]])

  const worker = createStorefrontWorker({
    runtime,
    pgEdge: {
      edgeDb,
      resolveSiteTarget: ({ hostname }) => trustedRegistry.get(hostname) ?? null,
    },
  })

  return {
    baseRuntime,
    runtime,
    worker,
    hostA,
    baseUrlA,
    externalFetch,
  }
}

beforeAll(async () => {
  const renderer = createStaticSiteRenderer()
  precompiledFilesA = renderer.compileStaticSiteRelease({
    ...demoTemplate,
    tenantId: TENANT_A,
    baseUrl: 'https://fix-d1-verify-consent-a.sites.neutral-host.test',
    releaseId: REL_A,
  }).files

  const files = loadMigrations()
  expect(files.some((f) => f.name === '0500_d1_inquiry_intake.sql')).toBe(true)
  fx = await createTestDb({ files, cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ($1, 'fix-d1-verify-consent-a', 'Synthetic Nordic Fixtures Co', '合成北欧灯具', 'SE', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT_A],
    )
    await tx.query(
      `INSERT INTO user_account (id, email, display_name) VALUES
        ($1, 'owner@nordic-fixtures.example.invalid', 'Owner Nordic')`,
      [OWNER_A],
    )
    await tx.query(
      `INSERT INTO membership (id, tenant_id, user_id, role, status) VALUES
        ($1, $2, $3, 'OWNER', 'ACTIVE')`,
      [MEMBER_A, TENANT_A, OWNER_A],
    )
    await tx.query(
      `INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
        ($1, $2, 'en', ARRAY['en'], 'LIVE')`,
      [SITE_A, TENANT_A],
    )
  })
}, 120_000)

beforeEach(async () => {
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query('DELETE FROM inquiry WHERE tenant_id = $1', [TENANT_A])
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await fx?.close()
}, 60_000)

describe('FIX-D1-PUBLIC-INQUIRY-VERIFICATION-CONSENT: 公开买家询盘服务端核验与明确同意统一门禁', () => {
  it('1. JSON 格式正向受理与正常重试幂等：携带明确同意（true 或 { explicit: true }）与有效核验令牌时真实调用 verifyToken、返回 202 { accepted: true }、幂等落库且收件箱可读回', async () => {
    const env = await setupPgStorefrontWorker()
    const verifySpy = vi.spyOn(env.runtime.adapters.turnstile, 'verifyToken')

    const keyBoolConsent = 'fix-d1-json-consent-bool-0001'
    const makeBoolJsonRequest = (token: string) =>
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '198.51.100.21',
          'cf-ipcountry': 'SE',
        },
        body: JSON.stringify({
          idempotencyKey: keyBoolConsent,
          entryKind: 'CONTACT_FORM',
          buyerName: 'Astrid Lind',
          buyerEmail: 'astrid@nordic-buyer.example.invalid',
          companyName: 'Nordic Facility Supply AB',
          subject: 'IP65 Linear Luminaire Schedule',
          message: 'Please share the standard lead time and photometric files for 120 units.',
          consent: true,
          turnstileToken: token,
        }),
      })

    const firstRes = await env.worker.fetch(makeBoolJsonRequest('synth-json-token-first-001'))
    expect(firstRes.status).toBe(202)
    expect(firstRes.headers.get('set-cookie')).toBeNull()
    expect(await firstRes.json()).toStrictEqual({ accepted: true })
    expect(verifySpy).toHaveBeenCalledWith({
      tenantId: TENANT_A,
      token: 'synth-json-token-first-001',
      remoteAction: 'inquiry_form',
    })

    // 同一 idempotencyKey 正常重试：保持相同匿名回执 202 { accepted: true }，真库仍仅 1 行记录
    const retryRes = await env.worker.fetch(makeBoolJsonRequest('synth-json-token-retry-001'))
    expect(retryRes.status).toBe(202)
    expect(retryRes.headers.get('set-cookie')).toBeNull()
    expect(await retryRes.json()).toStrictEqual({ accepted: true })

    const rowsBool = await auditInquiriesByKey(TENANT_A, keyBoolConsent)
    expect(rowsBool).toHaveLength(1)
    expect(rowsBool[0]?.consent.explicit).toBe(true)
    expect(rowsBool[0]?.is_test).toBe(false)

    // 另一笔独立 JSON 合法提交：使用对象形式明确同意 { explicit: true, source: 'buyer_form' } 与 cf-turnstile-response 令牌字段
    const keyObjConsent = 'fix-d1-json-consent-object-0002'
    const secondRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cf-connecting-ip': '198.51.100.22',
          'cf-ipcountry': 'DK',
        },
        body: JSON.stringify({
          idempotencyKey: keyObjConsent,
          entryKind: 'QUOTE_FORM',
          buyerName: 'Mikkel Holm',
          buyerEmail: 'mikkel@holm-electrical.example.invalid',
          message: 'Requesting quotation for 80 pcs of tri-proof 40W batten lights.',
          consent: { explicit: true, source: 'buyer_form' },
          'cf-turnstile-response': 'synth-json-token-obj-002',
        }),
      }),
    )
    expect(secondRes.status).toBe(202)
    expect(secondRes.headers.get('set-cookie')).toBeNull()
    expect(await secondRes.json()).toStrictEqual({ accepted: true })
    expect(verifySpy).toHaveBeenCalledWith({
      tenantId: TENANT_A,
      token: 'synth-json-token-obj-002',
      remoteAction: 'inquiry_form',
    })

    const rowsObj = await auditInquiriesByKey(TENANT_A, keyObjConsent)
    expect(rowsObj).toHaveLength(1)
    expect(rowsObj[0]?.consent.explicit).toBe(true)
    expect(rowsObj[0]?.is_test).toBe(false)
    expect(await countTenantInquiries(TENANT_A)).toBe(2)

    // 商户收件箱可正常读回两笔公开询盘
    const inbox = await listMemberInquiryInboxInDb(adminDb, TENANT_A, OWNER_A)
    const inboxIds = inbox.map((item) => item.id)
    expect(inboxIds).toContain(rowsBool[0]?.id ?? '')
    expect(inboxIds).toContain(rowsObj[0]?.id ?? '')
    expect(env.externalFetch).not.toHaveBeenCalled()
  }, 60_000)

  it('2. 表单格式（urlencoded 与 multipart/form-data）正向一致性：携带明确同意与有效服务端核验令牌时经 verifyToken 通过后落库', async () => {
    const env = await setupPgStorefrontWorker()
    const verifySpy = vi.spyOn(env.runtime.adapters.turnstile, 'verifyToken')

    // 2a. application/x-www-form-urlencoded（consent=on）
    const urlencodedKey = 'fix-d1-form-urlencoded-ok-0001'
    const urlencodedRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'cf-connecting-ip': '198.51.100.31',
          'cf-ipcountry': 'DE',
        },
        body: new URLSearchParams({
          idempotencyKey: urlencodedKey,
          name: 'Hannah Becker',
          email: 'hannah@becker-bau.example.invalid',
          company: 'Becker Bautechnik GmbH',
          message: 'Please send product datasheet and packing specification for highbay series.',
          consent: 'on',
          'cf-turnstile-response': 'synth-form-url-token-001',
        }).toString(),
      }),
    )
    expect(urlencodedRes.status).toBe(202)
    expect(urlencodedRes.headers.get('set-cookie')).toBeNull()
    expect(await urlencodedRes.json()).toStrictEqual({ accepted: true })
    expect(verifySpy).toHaveBeenCalledWith({
      tenantId: TENANT_A,
      token: 'synth-form-url-token-001',
      remoteAction: 'inquiry_form',
    })

    const urlRows = await auditInquiriesByKey(TENANT_A, urlencodedKey)
    expect(urlRows).toHaveLength(1)
    expect(urlRows[0]?.consent.explicit).toBe(true)
    expect(urlRows[0]?.is_test).toBe(false)

    // 2b. multipart/form-data（consent=true）
    const multipartKey = 'fix-d1-form-multipart-ok-0002'
    const fd = new FormData()
    fd.append('idempotencyKey', multipartKey)
    fd.append('name', 'Elena Conti')
    fd.append('email', 'elena@conti-lighting.example.invalid')
    fd.append('message', 'Looking for 200 units of outdoor floodlights with standard warranty terms.')
    fd.append('consent', 'true')
    fd.append('turnstileToken', 'synth-form-mp-token-002')

    const multipartRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'cf-connecting-ip': '198.51.100.32',
          'cf-ipcountry': 'IT',
        },
        body: fd,
      }),
    )
    expect(multipartRes.status).toBe(202)
    expect(multipartRes.headers.get('set-cookie')).toBeNull()
    expect(await multipartRes.json()).toStrictEqual({ accepted: true })
    expect(verifySpy).toHaveBeenCalledWith({
      tenantId: TENANT_A,
      token: 'synth-form-mp-token-002',
      remoteAction: 'inquiry_form',
    })

    const mpRows = await auditInquiriesByKey(TENANT_A, multipartKey)
    expect(mpRows).toHaveLength(1)
    expect(mpRows[0]?.consent.explicit).toBe(true)
    expect(mpRows[0]?.is_test).toBe(false)

    const inbox = await listMemberInquiryInboxInDb(adminDb, TENANT_A, OWNER_A)
    const inboxIds = inbox.map((item) => item.id)
    expect(inboxIds).toContain(urlRows[0]?.id ?? '')
    expect(inboxIds).toContain(mpRows[0]?.id ?? '')
    expect(env.externalFetch).not.toHaveBeenCalled()
  }, 60_000)

  it('3. 默认拒绝控制流（核验门禁）：缺令牌或核验失败拒收 403（不信 turnstileVerified 自述）；核验器不可用或抛错一致返回 503；syntheticProbe 自述不篡改公开询盘 is_test', async () => {
    const env = await setupPgStorefrontWorker()
    const verifySpy = vi.spyOn(env.runtime.adapters.turnstile, 'verifyToken')

    // 3a. JSON 未提供服务端核验令牌（即便请求体携带客户端自述 turnstileVerified: true）-> 403 且 0 写入
    const missingTokenRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'fix-d1-json-missing-token-0001',
          buyerName: 'Client Self Claim',
          buyerEmail: 'claim@buyer-corp.example.invalid',
          message: 'Inquiry without server verification token.',
          consent: true,
          turnstileVerified: true,
        }),
      }),
    )
    expect(missingTokenRes.status).toBe(403)
    expect(verifySpy).not.toHaveBeenCalled()
    expect(await countTenantInquiries(TENANT_A)).toBe(0)

    // 3b. JSON 提供令牌且携带 turnstileVerified: true，但服务端 verifyToken 返回 { verified: false } -> 403 且 0 写入
    verifySpy.mockResolvedValueOnce({
      verified: false,
      sandbox: true,
      challengeId: 'sbx-ts-unverified',
    })
    const unverifiedRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'fix-d1-json-unverified-token-0002',
          buyerName: 'Unverified Token Buyer',
          buyerEmail: 'unverified@buyer-corp.example.invalid',
          message: 'Inquiry with unverified challenge token.',
          consent: true,
          turnstileVerified: true,
          turnstileToken: 'synth-token-not-verified',
        }),
      }),
    )
    expect(unverifiedRes.status).toBe(403)
    expect(verifySpy).toHaveBeenCalledTimes(1)
    expect(await countTenantInquiries(TENANT_A)).toBe(0)

    // 3c. verifyToken 抛出异常时，JSON 与表单路径一致失败关闭返回 503，且 0 写入
    verifySpy.mockRejectedValueOnce(new Error('Synthetic verifier timeout'))
    const jsonThrowRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'fix-d1-json-verifier-error-0003',
          buyerName: 'Outage Buyer JSON',
          buyerEmail: 'outage-json@buyer-corp.example.invalid',
          message: 'Inquiry submitted while verification adapter throws.',
          consent: true,
          turnstileToken: 'synth-token-during-error',
        }),
      }),
    )
    expect(jsonThrowRes.status).toBe(503)

    verifySpy.mockRejectedValueOnce(new Error('Synthetic verifier timeout'))
    const formThrowRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          idempotencyKey: 'fix-d1-form-verifier-error-0004',
          name: 'Outage Buyer Form',
          email: 'outage-form@buyer-corp.example.invalid',
          message: 'Form inquiry submitted while verification adapter throws.',
          consent: 'on',
          'cf-turnstile-response': 'synth-token-during-error',
        }).toString(),
      }),
    )
    expect(formThrowRes.status).toBe(503)
    expect(await countTenantInquiries(TENANT_A)).toBe(0)

    // 3d. runtime.adapters.turnstile 不可用时，JSON 与表单路径一致返回 503，且 0 写入
    const noTurnstileEnv = await setupPgStorefrontWorker({
      customizeRuntime: (base) => ({
        ...base,
        adapters: {
          ...base.adapters,
          turnstile: undefined as unknown as PlatformBackendRuntime['adapters']['turnstile'],
        },
      }),
    })

    const jsonUnavailableRes = await noTurnstileEnv.worker.fetch(
      new Request(`${noTurnstileEnv.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: 'fix-d1-json-adapter-missing-0005',
          buyerName: 'Adapter Missing JSON',
          buyerEmail: 'missing-json@buyer-corp.example.invalid',
          message: 'Inquiry when turnstile adapter is absent.',
          consent: true,
          turnstileToken: 'synth-token-adapter-missing',
        }),
      }),
    )
    expect(jsonUnavailableRes.status).toBe(503)

    const formUnavailableRes = await noTurnstileEnv.worker.fetch(
      new Request(`${noTurnstileEnv.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          idempotencyKey: 'fix-d1-form-adapter-missing-0006',
          name: 'Adapter Missing Form',
          email: 'missing-form@buyer-corp.example.invalid',
          message: 'Form inquiry when turnstile adapter is absent.',
          consent: 'on',
          'cf-turnstile-response': 'synth-token-adapter-missing',
        }).toString(),
      }),
    )
    expect(formUnavailableRes.status).toBe(503)
    expect(await countTenantInquiries(TENANT_A)).toBe(0)

    // 3e. 正常公开 JSON 提交即便携带客户端自述 syntheticProbe: true，落库仍保持普通公开询盘 is_test: false 且商户收件箱可见
    const probeClaimKey = 'fix-d1-json-synthetic-claim-0007'
    const probeClaimRes = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'cf-connecting-ip': '198.51.100.39',
          'cf-ipcountry': 'NL',
        },
        body: JSON.stringify({
          idempotencyKey: probeClaimKey,
          buyerName: 'Regular Buyer With Flag',
          buyerEmail: 'regular@nl-lighting.example.invalid',
          message: 'Standard quotation request for 60 panel lights.',
          consent: true,
          turnstileToken: 'synth-token-regular-007',
          syntheticProbe: true,
        }),
      }),
    )
    expect(probeClaimRes.status).toBe(202)
    expect(await probeClaimRes.json()).toStrictEqual({ accepted: true })

    const probeRows = await auditInquiriesByKey(TENANT_A, probeClaimKey)
    expect(probeRows).toHaveLength(1)
    expect(probeRows[0]?.is_test).toBe(false)
    expect(probeRows[0]?.consent.explicit).toBe(true)

    const inbox = await listMemberInquiryInboxInDb(adminDb, TENANT_A, OWNER_A)
    expect(inbox.map((item) => item.id)).toContain(probeRows[0]?.id ?? '')
  }, 60_000)

  it('4. 默认拒绝控制流（明确同意门禁）：consent 缺失或无法确认为明确同意时返回 422（validation_failed）、零写入，且不提前调用 verifyToken 消耗一次性核验令牌', async () => {
    const env = await setupPgStorefrontWorker()
    const verifySpy = vi.spyOn(env.runtime.adapters.turnstile, 'verifyToken')

    // 4a. JSON 提交：覆盖缺失、false、null、""、{}、{ explicit: false }
    const unconfirmedJsonConsents: readonly { readonly label: string; readonly hasKey: boolean; readonly value?: unknown }[] = [
      { label: 'missing', hasKey: false },
      { label: 'false', hasKey: true, value: false },
      { label: 'null', hasKey: true, value: null },
      { label: 'empty_string', hasKey: true, value: '' },
      { label: 'empty_object', hasKey: true, value: {} },
      { label: 'explicit_false_object', hasKey: true, value: { explicit: false } },
    ]

    for (const [idx, item] of unconfirmedJsonConsents.entries()) {
      const payload: Record<string, unknown> = {
        idempotencyKey: `fix-d1-json-no-consent-000${idx + 1}`,
        buyerName: 'Unconfirmed Consent Buyer',
        buyerEmail: 'noconsent@buyer-corp.example.invalid',
        message: 'Requesting product catalog without confirmed consent.',
        turnstileToken: `synth-unconsumed-json-token-${idx + 1}`,
        turnstileVerified: true,
      }
      if (item.hasKey) {
        payload.consent = item.value
      }

      const res = await env.worker.fetch(
        new Request(`${env.baseUrlA}/_api/inquiry`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      )

      expect(res.status, `JSON consent case: ${item.label}`).toBe(422)
      const errBody = (await res.json()) as { readonly code?: string }
      expect(errBody.code, `JSON consent code: ${item.label}`).toBe('validation_failed')
    }

    // 4b. 表单提交（urlencoded 与 multipart/form-data）：覆盖缺失、""、"false"
    const unconfirmedFormConsents: readonly (string | undefined)[] = [undefined, '', 'false']

    for (const [idx, rawConsent] of unconfirmedFormConsents.entries()) {
      const params = new URLSearchParams({
        idempotencyKey: `fix-d1-urlform-no-consent-000${idx + 1}`,
        name: 'Form Unconfirmed Buyer',
        email: 'form-noconsent@buyer-corp.example.invalid',
        message: 'Form submission without confirmed consent.',
        'cf-turnstile-response': `synth-unconsumed-url-token-${idx + 1}`,
      })
      if (rawConsent !== undefined) {
        params.set('consent', rawConsent)
      }

      const urlRes = await env.worker.fetch(
        new Request(`${env.baseUrlA}/_api/inquiry`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
        }),
      )
      expect(urlRes.status, `urlencoded consent=${String(rawConsent)}`).toBe(422)
      const urlErr = (await urlRes.json()) as { readonly code?: string }
      expect(urlErr.code).toBe('validation_failed')

      const fd = new FormData()
      fd.append('idempotencyKey', `fix-d1-mpform-no-consent-000${idx + 1}`)
      fd.append('name', 'Multipart Unconfirmed Buyer')
      fd.append('email', 'mp-noconsent@buyer-corp.example.invalid')
      fd.append('message', 'Multipart submission without confirmed consent.')
      if (rawConsent !== undefined) {
        fd.append('consent', rawConsent)
      }
      fd.append('cf-turnstile-response', `synth-unconsumed-mp-token-${idx + 1}`)

      const mpRes = await env.worker.fetch(
        new Request(`${env.baseUrlA}/_api/inquiry`, {
          method: 'POST',
          body: fd,
        }),
      )
      expect(mpRes.status, `multipart consent=${String(rawConsent)}`).toBe(422)
      const mpErr = (await mpRes.json()) as { readonly code?: string }
      expect(mpErr.code).toBe('validation_failed')
    }

    // 所有同意缺失/无效请求均在预校验阶段拦截：verifyToken 调用次数为 0，且真库 0 写入
    expect(verifySpy).toHaveBeenCalledTimes(0)
    expect(await countTenantInquiries(TENANT_A)).toBe(0)
  }, 60_000)
})
