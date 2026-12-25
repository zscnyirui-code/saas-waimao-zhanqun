// STOREFRONT:/ & STOREFRONT-PUBLIC-DOMAIN-MOUNT:
// 1. Published three-step /inquiry flow mounts Cloudflare Turnstile when turnstileSiteKey is configured,
//    lazy-loads Turnstile SDK without third-party scripts in initial HTML, blocks empty token before POST,
//    resets one-time Turnstile tokens on retry while preserving idempotencyKey, and submits to PostgreSQL.
// 2. Incremental compile and static-root bundle writer propagate turnstileSiteKey updates.
// 3. startStorefrontServer wires default PostgreSQL app_public site target resolution so inquiries persist
//    the published site_id and canonical landing_url while frozen/offline/cross-tenant edge_route hosts return 404.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { compileIncrementalSiteRelease, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { auditCompiledReleasePerformance } from '@platform/renderer/perf-audit'
import { renderCompileBundleFileToStaticRoot, writeCompiledReleaseToStaticRoot } from '@platform/renderer/release-writer'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { computeDurableInquiryReceiptRef } from '../src/index.ts'
import { type RunningStorefrontServer, startStorefrontServer } from '../src/server-runtime.ts'

interface DomEl {
  hidden: boolean
  textContent: string | null
  type: string
  name: string
  value: string
  checked: boolean
  appendChild(child: DomEl): DomEl
  click(): void
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomEl | null
  querySelectorAll(sel: string): Iterable<DomEl>
}

interface DomDoc {
  head: DomEl
  createElement(tag: string): DomEl
  querySelector(sel: string): DomEl | null
  querySelectorAll(sel: string): Iterable<DomEl>
}

const happyDomRequire = createRequire(import.meta.resolve('vitest'))
const { Window } = happyDomRequire('happy-dom') as {
  Window: new (
    opts?: Record<string, unknown>,
  ) => {
    DOMParser: new () => { parseFromString(html: string, mime: string): DomDoc }
    Event: new (type: string, init?: Record<string, unknown>) => unknown
    FocusEvent: new (type: string, init?: Record<string, unknown>) => unknown
  }
}

function mustQuery(parent: { querySelector(sel: string): DomEl | null }, sel: string): DomEl {
  const found = parent.querySelector(sel)
  if (!found) throw new Error(`Missing expected element: ${sel}`)
  return found
}

const uid = (n: number) => `a3100000-2026-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const SITE_A = uid(11)
const SPEC_VER_A = uid(21)
const RELEASE_A = uid(31)
const OWNER_A = uid(41)

const TENANT_B = uid(2)
const SITE_B = uid(12)
const SPEC_VER_B = uid(22)
const RELEASE_B = uid(32)
const OWNER_B = uid(42)

const ROOT_DOMAIN = 'sites.neutral-host.test'
const HOST_A_ALIAS = `alpha-alias.${ROOT_DOMAIN}`
const HOST_A_CANONICAL = `alpha-primary.${ROOT_DOMAIN}`
const HOST_A_FROZEN = `alpha-frozen.${ROOT_DOMAIN}`
const HOST_B = `bravo-store.${ROOT_DOMAIN}`
const SITE_KEY = '0x4AAAAAAATestTurnstileKeyT3'

function sendStorefrontHttp(params: {
  readonly port: number
  readonly hostHeader: string
  readonly pathname: string
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}): Promise<{ readonly status: number; readonly headers: Record<string, string | string[] | undefined>; readonly body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: params.port,
        path: params.pathname,
        method: params.method ?? 'GET',
        headers: {
          host: params.hostHeader,
          ...params.headers,
          ...(params.body !== undefined ? { 'content-length': String(Buffer.byteLength(params.body, 'utf8')) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        })
      },
    )
    req.on('error', reject)
    if (params.body !== undefined) req.write(params.body)
    req.end()
  })
}

describe('Track 3 · Storefront Turnstile /inquiry flow & PostgreSQL site_id inquiry persistence', () => {
  let fx: TestDb
  let staticRoot: string
  let server: RunningStorefrontServer

  beforeAll(async () => {
    staticRoot = mkdtempSync(path.join(tmpdir(), 't3-storefront-turnstile-pg-'))
    fx = await createTestDb({ files: loadMigrations(), cache: false })

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account (id, email, display_name) VALUES
           ($1, 'owner-a@t3-storefront.test', 'Owner Alpha'),
           ($2, 'owner-b@t3-storefront.test', 'Owner Bravo')`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
           ($1, 't3-alpha', 'Alpha Luminaires Ltd', '阿尔法照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2, 't3-bravo', 'Bravo Appliances Ltd', '布拉沃电器', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
           ($1, $2, 'OWNER', 'ACTIVE'),
           ($3, $4, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, TENANT_B, OWNER_B],
      )
      await tx.query(
        `INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES
           ($1, $2, 'en', ARRAY['en','zh-CN'], 'LIVE'),
           ($3, $4, 'en', ARRAY['en','zh-CN'], 'LIVE')`,
        [SITE_A, TENANT_A, SITE_B, TENANT_B],
      )
      await tx.query(
        `INSERT INTO site_spec_version (id, tenant_id, site_id, version, schema_version, spec, author_type, author_id, status) VALUES
           ($1, $2, $3, 1, '1.0', '{"pages":[]}'::jsonb, 'OWNER', $4, 'APPROVED'),
           ($5, $6, $7, 1, '1.0', '{"pages":[]}'::jsonb, 'OWNER', $8, 'APPROVED')`,
        [SPEC_VER_A, TENANT_A, SITE_A, OWNER_A, SPEC_VER_B, TENANT_B, SITE_B, OWNER_B],
      )
      for (const [relId, tenantId, siteId, specVerId, ownerId, qaId] of [
        [RELEASE_A, TENANT_A, SITE_A, SPEC_VER_A, OWNER_A, uid(51)],
        [RELEASE_B, TENANT_B, SITE_B, SPEC_VER_B, OWNER_B, uid(52)],
      ] as const) {
        await tx.query(
          `INSERT INTO site_release (id, tenant_id, site_id, spec_version_id, settings_snapshot, change_summary, published_by)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, '{"schemaVersion":1}'::jsonb, '[]'::jsonb, $5::uuid)`,
          [relId, tenantId, siteId, specVerId, ownerId],
        )
        await tx.query(`INSERT INTO qa_report (id, tenant_id, release_id, checker_version) VALUES ($1::uuid, $2::uuid, $3::uuid, 't3-turnstile')`, [
          qaId,
          tenantId,
          relId,
        ])
        await tx.query(`UPDATE qa_report SET status = 'PASSED', finished_at = now() WHERE id = $1::uuid`, [qaId])
        await tx.query(
          `UPDATE site_release SET qa_report_id = $2::uuid, status = 'READY', storage_prefix = $3, content_hash = repeat('a', 64) WHERE id = $1::uuid`,
          [relId, qaId, `releases/${tenantId}/rel-db-v1/`],
        )
        await tx.query(`UPDATE site_release SET status = 'LIVE', published_at = now() WHERE id = $1::uuid`, [relId])
      }
      await tx.query(`UPDATE site SET current_release_id = $1 WHERE id = $2`, [RELEASE_A, SITE_A])
      await tx.query(`UPDATE site SET current_release_id = $1 WHERE id = $2`, [RELEASE_B, SITE_B])

      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES
           ($1, $2, $3, $4, 'NORMAL'),
           ($5, $2, $3, $4, 'NORMAL'),
           ($6, $2, $3, $4, 'NORMAL'),
           ($7, $8, $9, $10, 'NORMAL')`,
        [HOST_A_CANONICAL, TENANT_A, SITE_A, RELEASE_A, HOST_A_ALIAS, HOST_A_FROZEN, HOST_B, TENANT_B, SITE_B, RELEASE_B],
      )
      await tx.query(`UPDATE edge_route SET site_status = 'NORMAL' WHERE hostname IN ($1, $2, $3)`, [HOST_A_CANONICAL, HOST_A_ALIAS, HOST_B])
      await tx.query(`UPDATE edge_route SET canonical_hostname = $1 WHERE hostname = $2`, [HOST_A_CANONICAL, HOST_A_ALIAS])
      await tx.query(`UPDATE edge_route SET site_status = 'FROZEN' WHERE hostname = $1`, [HOST_A_FROZEN])
    })

    const renderer = createStaticSiteRenderer()
    const baseDemo = buildDemoCompileInput()
    const artifactA = renderer.compileStaticSiteRelease({
      ...baseDemo,
      tenantId: TENANT_A,
      releaseId: RELEASE_A,
      baseUrl: `https://${HOST_A_CANONICAL}`,
      trustLevel: 'T1',
      turnstileSiteKey: SITE_KEY,
    })
    for (const host of [HOST_A_CANONICAL, HOST_A_ALIAS, HOST_A_FROZEN]) {
      await writeCompiledReleaseToStaticRoot({
        staticRootDir: staticRoot,
        tenantId: TENANT_A,
        releaseId: RELEASE_A,
        hostname: host,
        artifact: artifactA,
        trustLevel: 'T1',
        servingState: 'NORMAL',
      })
    }

    const artifactB = renderer.compileStaticSiteRelease({
      ...baseDemo,
      tenantId: TENANT_B,
      releaseId: RELEASE_B,
      baseUrl: `https://${HOST_B}`,
      trustLevel: 'T1',
      turnstileSiteKey: SITE_KEY,
    })
    await writeCompiledReleaseToStaticRoot({
      staticRootDir: staticRoot,
      tenantId: TENANT_B,
      releaseId: RELEASE_B,
      hostname: HOST_B,
      artifact: artifactB,
      trustLevel: 'T1',
      servingState: 'NORMAL',
    })

    server = await startStorefrontServer({
      port: 0,
      host: '127.0.0.1',
      staticRootDir: staticRoot,
      platformSiteRootDomain: ROOT_DOMAIN,
      env: { APP_PROFILE: 'local', STOREFRONT_STATIC_ROOT: staticRoot },
      pgEdge: { edgeDb: createEntryDb(fx.appDriver, 'edge') },
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await server?.close()
    await fx?.close()
    if (staticRoot) rmSync(staticRoot, { recursive: true, force: true })
  })

  async function readTenantInquiries(tenantId: string) {
    return fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      const res = await tx.query<{
        tenant_id: string
        site_id: string | null
        idempotency_key: string
        buyer_email: string | null
        landing_url: string | null
        contact_id: string | null
      }>(
        `SELECT tenant_id::text, site_id::text, idempotency_key, buyer_email, landing_url, contact_id::text
           FROM inquiry
          WHERE tenant_id = $1::uuid
          ORDER BY created_at ASC`,
        [tenantId],
      )
      return res.rows
    })
  }

  it('1. /inquiry & /zh-CN/inquiry mount Turnstile lazily, reset one-time token on retry without rotating idempotencyKey, and persist resolved site_id + canonical landing_url + CRM contact', async () => {
    const pageRes = await sendStorefrontHttp({
      port: server.port,
      hostHeader: HOST_A_ALIAS,
      pathname: '/inquiry',
    })
    expect(pageRes.status).toBe(200)
    expect(pageRes.body).toContain('class="cf-turnstile"')
    expect(pageRes.body).toContain(`data-sitekey="${SITE_KEY}"`)
    expect(pageRes.body).toContain('data-turnstile-container="true"')
    expect(pageRes.body).not.toMatch(/<script[^>]+challenges\.cloudflare\.com/i)

    const zhPageRes = await sendStorefrontHttp({
      port: server.port,
      hostHeader: HOST_A_ALIAS,
      pathname: '/zh-CN/inquiry',
    })
    expect(zhPageRes.status).toBe(200)
    expect(zhPageRes.body).toContain(`data-sitekey="${SITE_KEY}"`)
    expect(zhPageRes.body).toContain('请先完成人机验证后再提交。')

    const jsRelPath = pageRes.body.match(/<script src="\/(assets\/inquiry-flow\.[0-9a-f]+\.js)" defer><\/script>/)?.[1] ?? ''
    expect(jsRelPath).toBeTruthy()
    const jsRes = await sendStorefrontHttp({
      port: server.port,
      hostHeader: HOST_A_ALIAS,
      pathname: `/${jsRelPath}`,
    })
    expect(jsRes.status).toBe(200)

    const domWin = new Window({ url: `https://${HOST_A_ALIAS}/inquiry` })
    const doc = new domWin.DOMParser().parseFromString(pageRes.body, 'text/html')

    const sentBodies: Array<Record<string, unknown>> = []
    let resetCalls = 0
    const tokenInput = doc.createElement('input')
    tokenInput.type = 'hidden'
    tokenInput.name = 'cf-turnstile-response'
    tokenInput.value = ''
    mustQuery(doc, '[data-turnstile-container]').appendChild(tokenInput)

    const bridgeFetch = vi.fn(async (input: string, init?: RequestInit) => {
      const rawBody = typeof init?.body === 'string' ? init.body : ''
      if (rawBody) sentBodies.push(JSON.parse(rawBody) as Record<string, unknown>)
      const headersRecord: Record<string, string> = {
        origin: `https://${HOST_A_ALIAS}`,
        referer: `https://${HOST_A_ALIAS}/inquiry`,
      }
      const rawHeaders = init?.headers as Record<string, string> | undefined
      if (rawHeaders) {
        for (const [k, v] of Object.entries(rawHeaders)) headersRecord[k.toLowerCase()] = v
      }
      const targetPath = input.startsWith('/') ? input : new URL(input).pathname
      const res = await sendStorefrontHttp({
        port: server.port,
        hostHeader: HOST_A_ALIAS,
        pathname: targetPath,
        method: init?.method ?? 'POST',
        headers: headersRecord,
        body: rawBody,
      })
      return new Response(res.body, {
        status: res.status,
        headers: { 'content-type': String(res.headers['content-type'] ?? 'application/json') },
      })
    })

    const sandboxWin = {
      location: { pathname: '/inquiry' },
      crypto: globalThis.crypto,
      turnstile: {
        reset: () => {
          resetCalls += 1
          tokenInput.value = 'test-turnstile-pass'
          tokenInput.dispatchEvent(new domWin.Event('change', { bubbles: true }))
        },
      },
    }

    runInNewContext(
      jsRes.body,
      {
        document: doc,
        window: sandboxWin,
        location: sandboxWin.location,
        crypto: globalThis.crypto,
        fetch: bridgeFetch,
      },
      { timeout: 1500 },
    )

    const form = mustQuery(doc, '[data-buyer-inquiry-flow] form')
    const nameEl = mustQuery(form, 'input[name="name"]')
    const emailEl = mustQuery(form, 'input[name="email"]')
    const companyEl = mustQuery(form, 'input[name="company"]')
    const messageEl = mustQuery(form, 'textarea[name="message"]')
    const consentEl = mustQuery(form, 'input[name="consent"]')
    const toReviewBtn = mustQuery(doc, '[data-action="to-review"]')
    const statusEl = mustQuery(doc, '[data-inquiry-status]')
    const refEl = mustQuery(doc, '[data-inquiry-ref]')
    const stepSent = mustQuery(doc, '[data-step="sent"]')
    const tsWrap = mustQuery(doc, '[data-inquiry-turnstile-wrap]')

    // Focusing the form lazily mounts the Cloudflare Turnstile SDK script exactly once
    nameEl.dispatchEvent(new domWin.FocusEvent('focusin', { bubbles: true }))
    expect(Array.from(doc.head.querySelectorAll('script[data-turnstile-sdk="true"]'))).toHaveLength(1)

    nameEl.value = ' Clara Neumann '
    nameEl.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    emailEl.value = 'clara.neumann@lichtwerk.example'
    emailEl.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    companyEl.value = 'Lichtwerk GmbH'
    companyEl.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    messageEl.value = 'Please quote 600 pcs 180W IP66 high-bay luminaires CIF Hamburg.'
    messageEl.dispatchEvent(new domWin.Event('input', { bubbles: true }))
    consentEl.checked = true
    consentEl.dispatchEvent(new domWin.Event('change', { bubbles: true }))

    toReviewBtn.click()

    // 1a. Missing Turnstile token blocks submission client-side with localized prompt and 0 network calls
    form.dispatchEvent(new domWin.Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 20))
    expect(bridgeFetch).toHaveBeenCalledTimes(0)
    expect(statusEl.getAttribute('data-state')).toBe('error')
    expect(statusEl.textContent).toBe('Please complete the human verification check before submitting.')
    expect(await readTenantInquiries(TENANT_A)).toHaveLength(0)

    // 1b. Failed Turnstile token returns 403, displays localized verification failure, resets widget to fresh token, preserves idempotencyKey, and writes 0 rows
    tokenInput.value = 'fail-bot-token'
    form.dispatchEvent(new domWin.Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(resetCalls).toBe(1), { timeout: 5000 })
    expect(bridgeFetch).toHaveBeenCalledTimes(1)
    expect(statusEl.getAttribute('data-state')).toBe('error')
    expect(statusEl.textContent).toBe('Human verification failed. Please retry.')
    expect(stepSent.hidden).toBe(true)
    expect(await readTenantInquiries(TENANT_A)).toHaveLength(0)
    const firstIdempotencyKey = String(sentBodies[0]?.idempotencyKey ?? '')
    expect(firstIdempotencyKey.length).toBeGreaterThanOrEqual(16)

    // 1c. Retry with reset valid token keeps the same idempotencyKey, transitions to sent, hides Turnstile, shows durable receipt bound to SITE_A, and persists site_id + contact_id
    expect(tokenInput.value).toBe('test-turnstile-pass')
    form.dispatchEvent(new domWin.Event('submit', { bubbles: true, cancelable: true }))
    await vi.waitFor(() => expect(stepSent.hidden).toBe(false), { timeout: 5000 })
    expect(bridgeFetch).toHaveBeenCalledTimes(2)
    expect(sentBodies[1]?.idempotencyKey).toBe(firstIdempotencyKey)
    expect(sentBodies[1]?.['cf-turnstile-response']).toBe('test-turnstile-pass')

    const expectedReceipt = computeDurableInquiryReceiptRef({
      tenantId: TENANT_A,
      siteId: SITE_A,
      idempotencyKey: firstIdempotencyKey,
    })
    expect(tsWrap.hidden).toBe(true)
    expect(refEl.textContent).toBe(expectedReceipt)

    const rowsA = await readTenantInquiries(TENANT_A)
    expect(rowsA).toHaveLength(1)
    expect(rowsA[0]).toMatchObject({
      tenant_id: TENANT_A,
      site_id: SITE_A,
      idempotency_key: firstIdempotencyKey,
      buyer_email: 'clara.neumann@lichtwerk.example',
      landing_url: `https://${HOST_A_CANONICAL}/inquiry`,
    })
    expect(rowsA[0]?.contact_id).toMatch(/^[0-9a-f-]{36}$/i)
    expect(await readTenantInquiries(TENANT_B)).toHaveLength(0)
  })

  it('2. incremental republish and static-root bundle writer propagate turnstileSiteKey, and frozen edge_route hosts reject inquiry intake with 404', async () => {
    const renderer = createStaticSiteRenderer()
    const prevInput = buildDemoCompileInput()
    const prevArtifact = renderer.compileStaticSiteRelease(prevInput)
    expect(prevArtifact.files['inquiry/index.html']?.content).not.toContain('data-turnstile-container="true"')

    const nextInput = { ...prevInput, turnstileSiteKey: SITE_KEY }
    const inc = compileIncrementalSiteRelease(prevArtifact, prevInput, nextInput, renderer.fullBlockRegistry)
    expect(inc.mode).toBe('FULL_REBUILD')
    expect(inc.artifact.files['inquiry/index.html']?.content).toContain(`data-sitekey="${SITE_KEY}"`)
    expect(inc.artifact.files['contact/index.html']?.content).toContain(`data-sitekey="${SITE_KEY}"`)

    const perfAudit = auditCompiledReleasePerformance(inc.artifact, 'inquiry/index.html')
    expect(perfAudit.thirdPartyScriptCount).toBe(0)
    expect(perfAudit.withinBudget).toBe(true)

    // Static-root bundle writer picks up TURNSTILE_SITE_KEY from environment
    const bundleDir = mkdtempSync(path.join(tmpdir(), 't3-bundle-writer-'))
    try {
      const bundleFile = path.join(bundleDir, 'bundle.json')
      writeFileSync(
        bundleFile,
        JSON.stringify({
          tenantId: TENANT_B,
          releaseId: RELEASE_B,
          hostname: HOST_B,
          today: prevInput.today,
          site: prevInput.site,
          theme: prevInput.theme,
        }),
      )
      vi.stubEnv('TURNSTILE_SITE_KEY', SITE_KEY)
      const bundleOutRoot = path.join(bundleDir, 'out')
      await renderCompileBundleFileToStaticRoot({
        bundleJsonPath: bundleFile,
        staticRootDir: bundleOutRoot,
      })
      const { readFileSync } = await import('node:fs')
      const compiledInquiry = readFileSync(path.join(bundleOutRoot, 'objects', 'releases', TENANT_B, RELEASE_B, 'inquiry', 'index.html'), 'utf8')
      expect(compiledInquiry).toContain(`data-sitekey="${SITE_KEY}"`)
    } finally {
      vi.unstubAllEnvs()
      rmSync(bundleDir, { recursive: true, force: true })
    }

    // Frozen route in PostgreSQL edge_route rejects inquiry submission with 404 even when static files exist on disk
    const beforeCount = (await readTenantInquiries(TENANT_A)).length
    const frozenRes = await sendStorefrontHttp({
      port: server.port,
      hostHeader: HOST_A_FROZEN,
      pathname: '/_api/inquiry',
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: `https://${HOST_A_FROZEN}`,
      },
      body: JSON.stringify({
        idempotencyKey: 'frozen-route-blocked-key-0001',
        buyerName: 'Blocked Buyer',
        buyerEmail: 'blocked@example.com',
        message: 'Should be rejected because edge_route is FROZEN.',
        consent: true,
        'cf-turnstile-response': 'test-turnstile-pass',
      }),
    })
    expect(frozenRes.status).toBe(404)
    expect((await readTenantInquiries(TENANT_A)).length).toBe(beforeCount)
  })
})
