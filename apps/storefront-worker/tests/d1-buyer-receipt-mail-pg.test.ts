// D1-08: a website inquiry gets one automatic confirmation; only the mail provider is stood in for.

import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createOwnInquiryQuoteDraftInDb } from '../../../packages/db-repositories/src/own-inquiry-quote-draft.ts'
import { acceptPublicInquiryInDb } from '../../../packages/db-repositories/src/public-inquiry-intake.ts'
import { createStorefrontWorker } from '../src/index.ts'
import { sendInquiryReceipt } from '../src/inquiry-receipt.ts'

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

let fx: TestDb
let edgeDb: Db
let precompiledFilesA: CompiledReleaseArtifact['files']
let precompiledFilesB: CompiledReleaseArtifact['files']
const demoTemplate = buildDemoCompileInput()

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

  const hostA = runtime.siteEngine.allocatePlatformSubdomain(TENANT_A, 'p0-rcpt-pg-a')
  const hostB = runtime.siteEngine.allocatePlatformSubdomain(TENANT_B, 'p0-rcpt-pg-b')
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
    baseUrl: 'https://p0-rcpt-pg-a.sites.neutral-host.test',
    releaseId: REL_A,
  }).files
  precompiledFilesB = renderer.compileStaticSiteRelease({
    ...demoTemplate,
    tenantId: TENANT_B,
    baseUrl: 'https://p0-rcpt-pg-b.sites.neutral-host.test',
    releaseId: REL_B,
  }).files

  const files = loadMigrations()
  expect(files.some((f) => f.name === '0500_d1_inquiry_intake.sql')).toBe(true)
  expect(files.some((f) => f.name === '0910_i2_abuse_report.sql')).toBe(true)
  fx = await createTestDb({ files, cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')

  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ($1, 'p0-rcpt-worker-a', 'Synthetic Alpha Lighting Ltd', '合成甲照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ($2, 'p0-rcpt-worker-b', 'Synthetic Beta Lighting Ltd', '合成乙照明', 'VN', 'lighting', '1.0', 'ACTIVE')`,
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

describe('D1-08 buyer confirmation mail', () => {
  const rows = () =>
    fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (
        await tx.query<{ tenant_id: string; to_email: string; reply_to_email: string; subject: string; body_text: string; status: string }>(
          `SELECT tenant_id::text AS tenant_id, to_email, reply_to_email, subject, body_text, status
             FROM outbound_message WHERE kind = 'RECEIPT' ORDER BY created_at`,
        )
      ).rows
    })

  /** Stands in for the mail provider only. */
  const provider = (status = 200) => {
    const sent: { to: string[]; subject: string; text: string; reply_to?: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: unknown, init: { body: string }) => {
        const mail = JSON.parse(init.body)
        // the new-inquiry alert to the workspace's own member (A6) goes through the same provider; this suite is about the buyer
        if (mail.to[0] === 'owner-a@alpha.example.invalid') return Response.json({ id: `alert_${crypto.randomUUID()}` })
        sent.push(mail)
        return Response.json(status === 200 ? { id: `msg_${sent.length}_${sent[0]?.to[0]}` } : { message: 'no such mailbox' }, { status })
      }),
    )
    return sent
  }
  const inquiry = (key: string, email: string, extra: Record<string, unknown> = {}) =>
    acceptPublicInquiryInDb(
      edgeDb,
      { tenantId: TENANT_A },
      { idempotencyKey: key, buyerEmail: email, message: 'Buy now http://spam.example', consent: { explicit: true }, ...extra },
    )

  it('the public form queues and sends one neutral confirmation in the page language', async () => {
    const env = await setupPgStorefrontWorker()
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    const sent = provider()
    const submit = () =>
      env.worker.fetch(
        new Request(`${env.baseUrlA}/_api/inquiry`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '198.51.100.61', 'accept-language': 'de-DE,de;q=0.9' },
          body: new URLSearchParams({
            idempotencyKey: 'p0-rcpt-form-0000000001',
            name: 'Clara Weber',
            email: 'Clara@weber.example.invalid',
            message: 'Need 250 units.',
            consent: 'on',
            'cf-turnstile-response': 'test-turnstile-pass',
          }).toString(),
        }),
      )
    expect((await submit()).status).toBe(202)
    await vi.waitFor(async () => expect((await rows())[0]?.status).toBe('SENT'), { timeout: 10_000 })
    expect((await submit()).status).toBe(202)
    await new Promise((resolve) => setTimeout(resolve, 500))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: ['clara@weber.example.invalid'], reply_to: 'owner-a@alpha.example.invalid' })
    expect(sent[0]?.subject).toBe('Wir haben Ihre Anfrage erhalten - Synthetic Alpha Lighting Ltd')
    expect(sent[0]?.text).not.toMatch(/250|Clara|\{\{/)
    expect((await rows()).map((r) => r.tenant_id)).toEqual([TENANT_A])
  }, 60_000)

  it('stores the language of the page the buyer wrote from and starts the quote in it', async () => {
    const env = await setupPgStorefrontWorker()
    const response = await env.worker.fetch(
      new Request(`${env.baseUrlA}/_api/inquiry`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'cf-connecting-ip': '198.51.100.62' },
        body: new URLSearchParams({
          idempotencyKey: 'p0-rcpt-lang-0000000001',
          name: 'Lin Buyer',
          email: 'lin@buyer.example.invalid',
          message: 'Need 100 units.',
          consent: 'on',
          landingPath: '/zh-TW/contact',
          'cf-turnstile-response': 'test-turnstile-pass',
        }).toString(),
      }),
    )
    expect(response.status).toBe(202)
    const asPlatform = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
      fx.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T>(sql, params)).rows
      })
    const [row] = await asPlatform<{ id: string; language: string }>(
      `UPDATE inquiry SET assignee_id = $1 WHERE buyer_email = 'lin@buyer.example.invalid' RETURNING id::text AS id, language`,
      [OWNER_A],
    )
    expect(row?.language).toBe('zh-TW')
    const admin = createEntryDb(fx.appDriver, 'admin')
    const input = { inquiryId: row?.id ?? '', currency: 'USD', idempotencyKey: 'p0-rcpt-quote-000000001' }
    await expect(createOwnInquiryQuoteDraftInDb(admin, TENANT_B, OWNER_B, input)).rejects.toMatchObject({ code: 'forbidden' })
    const draft = await createOwnInquiryQuoteDraftInDb(admin, TENANT_A, OWNER_A, input)
    expect(await asPlatform('SELECT locale FROM quote WHERE id = $1', [draft.id])).toEqual([{ locale: 'zh-TW' }])
  }, 60_000)

  it('confirms in Traditional Chinese for a /zh-TW/ page, never for another workspace', async () => {
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    const sent = provider()
    await inquiry('p0-rcpt-hant-00000000001', 'hant@buyer.example.invalid')
    const before = (await rows()).length
    await sendInquiryReceipt(edgeDb, TENANT_B, 'p0-rcpt-hant-00000000001', '/zh-TW/contact', null)
    expect((await rows()).length).toBe(before)
    await sendInquiryReceipt(edgeDb, TENANT_A, 'p0-rcpt-hant-00000000001', '/zh-TW/contact', 'en-US')
    expect(sent[0]?.subject).toBe('我們已收到您的詢價 - 合成甲照明')
    expect(sent[0]?.text).toContain('感謝聯絡')
  }, 60_000)

  it('sends nothing for test, suppressed or paused inquiries, stays queued without a key, and records a refusal', async () => {
    const before = (await rows()).length
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    let sent = provider()
    await inquiry('p0-rcpt-test-00000000001', 'test@buyer.example.invalid', { isTest: true })
    await sendInquiryReceipt(edgeDb, TENANT_A, 'p0-rcpt-test-00000000001', null, null)
    // another workspace cannot send for this workspace's inquiry
    await inquiry('p0-rcpt-nokey-0000000001', 'nokey@buyer.example.invalid')
    await sendInquiryReceipt(edgeDb, TENANT_B, 'p0-rcpt-nokey-0000000001', null, null)
    expect((await rows()).length).toBe(before)

    vi.stubEnv('RESEND_API_KEY', '')
    await sendInquiryReceipt(edgeDb, TENANT_A, 'p0-rcpt-nokey-0000000001', null, null)
    expect((await rows()).at(-1)).toMatchObject({ to_email: 'nokey@buyer.example.invalid', status: 'QUEUED' })

    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    await fx.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      INSERT INTO suppression_list (tenant_id, email, reason) VALUES ('${TENANT_A}', 'stop@buyer.example.invalid', 'HARD_BOUNCE'); COMMIT`)
    await inquiry('p0-rcpt-stop-00000000001', 'stop@buyer.example.invalid')
    await sendInquiryReceipt(edgeDb, TENANT_A, 'p0-rcpt-stop-00000000001', null, null)
    expect((await rows()).at(-1)).toMatchObject({ status: 'SUPPRESSED' })
    expect(sent).toHaveLength(0)

    sent = provider(422)
    await inquiry('p0-rcpt-bad-000000000001', 'bad@buyer.example.invalid')
    await sendInquiryReceipt(edgeDb, TENANT_A, 'p0-rcpt-bad-000000000001', '/es/contact', null)
    expect(sent[0]?.subject).toContain('Hemos recibido')
    expect((await rows()).at(-1)).toMatchObject({ status: 'FAILED' })

    const count = (await rows()).length
    await fx.execWithNotices(`BEGIN; SET LOCAL ROLE app_platform;
      UPDATE inquiry_setting SET sending_paused_at = now(), sending_pause_reason = 'PLATFORM' WHERE tenant_id = '${TENANT_A}'; COMMIT`)
    await inquiry('p0-rcpt-pause-0000000001', 'paused@buyer.example.invalid')
    await sendInquiryReceipt(edgeDb, TENANT_A, 'p0-rcpt-pause-0000000001', null, null)
    expect((await rows()).length).toBe(count)
  }, 60_000)
})
