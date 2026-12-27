// C10-06: "Buyers can use a page to ask for access, correction or deletion; it reaches the merchant and leaves a record on the platform."
// The published /privacy-center page is loaded from the real storefront worker, filled in and sent the way a browser would send it
// (by the page's own script, or natively when the script leaves the submit alone), and must be stored on the real schema (PGlite).
// Synthetic data only; no external network calls.

import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { type CompiledReleaseArtifact, createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { createStorefrontWorker } from '../src/index.ts'

interface DomEl {
  value: string
  readonly nodeType: number
  readonly tagName?: string
  readonly textContent: string | null
  readonly childNodes: Iterable<DomEl>
  getAttribute(name: string): string | null
  dispatchEvent(ev: unknown): boolean
  querySelector(sel: string): DomEl | null
  querySelectorAll(sel: string): Iterable<DomEl>
}

const { Window } = createRequire(import.meta.resolve('vitest'))('happy-dom') as {
  Window: new (
    opts?: Record<string, unknown>,
  ) => {
    DOMParser: new () => { parseFromString(html: string, mime: string): DomEl }
    Event: new (type: string, init?: Record<string, unknown>) => { readonly defaultPrevented: boolean }
    FormData: new (form?: unknown) => Iterable<[string, string]>
  }
}

const uid = (n: number) => `c1006000-2222-4000-8000-${String(n).padStart(12, '0')}`
const SELLER_A = { tenantId: uid(1), siteId: uid(11), releaseId: 'rel-dsar-a-1', slug: 'dsar-form-a' }
const SELLER_B = { tenantId: uid(2), siteId: uid(12), releaseId: 'rel-dsar-b-1', slug: 'dsar-form-b' }
const SELLERS = [SELLER_A, SELLER_B]

let fx: TestDb
let edgeDb: Db
const artifacts = new Map<string, CompiledReleaseArtifact>()

beforeAll(async () => {
  const demo = buildDemoCompileInput()
  for (const seller of SELLERS) {
    artifacts.set(
      seller.tenantId,
      createStaticSiteRenderer().compileStaticSiteRelease({
        ...demo,
        tenantId: seller.tenantId,
        releaseId: seller.releaseId,
        baseUrl: `https://${seller.slug}.sites.neutral-host.test`,
        // the same privacyCenter values the merchant publish path passes
        buyerPages: {
          brandName: 'Synthetic Seller',
          legalEntityName: 'Synthetic Seller Ltd',
          privacyCenter: {
            controllerName: 'Synthetic Seller Ltd',
            processorName: 'Trade Platform Storefront Hosting',
            subProcessors: [],
            dsarFormAction: '/_api/dsar',
            cookieConsentDefault: 'essential_only',
          },
        },
      }),
    )
  }
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const seller of SELLERS) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Seller Ltd', '合成卖家', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [seller.tenantId, seller.slug],
      )
      await tx.query(`INSERT INTO site (id, tenant_id, default_locale, locales, status) VALUES ($1, $2, 'en', ARRAY['en'], 'LIVE')`, [
        seller.siteId,
        seller.tenantId,
      ])
    }
  })
}, 120_000)

afterAll(async () => {
  await fx?.close()
}, 60_000)

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function storedRequests(email: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ tenant_id: string; request_type: string; subject_kind: string; status: string }>(
      `SELECT tenant_id, request_type, subject_kind, status FROM data_subject_request WHERE requester_email = $1 ORDER BY request_type`,
      [email],
    )
    return res.rows
  })
}

async function storedKeys(email: string): Promise<(string | null)[]> {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ idempotency_key: string | null }>('SELECT idempotency_key FROM data_subject_request WHERE requester_email = $1', [email])
    return res.rows.map((r) => r.idempotency_key)
  })
}

/** Text a buyer can see: no scripts, styles or parts marked hidden. */
function visibleText(node: DomEl): string {
  if (node.nodeType === 3) return node.textContent ?? ''
  if (node.nodeType !== 1 || /^(script|style|template)$/i.test(node.tagName ?? '')) return ''
  if (node.getAttribute('hidden') !== null || /display:\s*none/.test(node.getAttribute('style') ?? '')) return ''
  return [...node.childNodes].map(visibleText).join(' ').replace(/\s+/g, ' ').trim()
}

async function startStorefront() {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected external network call')
    }),
  )
  const runtime = createPlatformBackendRuntime()
  const sites = new Map<string, { tenantId: string; siteId: string; releaseId: string; canonicalSiteUrl: string }>()
  const urls = new Map<string, string>()
  for (const seller of SELLERS) {
    const host = runtime.siteEngine.allocatePlatformSubdomain(seller.tenantId, seller.slug)
    await runtime.siteEngine.publishStaticRelease({
      tenantId: seller.tenantId,
      releaseId: seller.releaseId,
      trustLevel: 'T2',
      servingState: 'NORMAL',
      files: artifacts.get(seller.tenantId)!.files,
    })
    sites.set(host, { tenantId: seller.tenantId, siteId: seller.siteId, releaseId: seller.releaseId, canonicalSiteUrl: `https://${host}/` })
    urls.set(seller.tenantId, `https://${host}`)
  }
  const worker = createStorefrontWorker({ runtime, pgEdge: { edgeDb, resolveSiteTarget: ({ hostname }) => sites.get(hostname) ?? null } })
  return { worker, urlA: urls.get(SELLER_A.tenantId)!, urlB: urls.get(SELLER_B.tenantId)! }
}

/** Opens the published page and runs its own scripts, as a buyer's browser would. */
async function openRequestPage(env: Awaited<ReturnType<typeof startStorefront>>, baseUrl: string, path = '/privacy-center') {
  const pageRes = await env.worker.fetch(new Request(`${baseUrl}${path}`))
  expect(pageRes.status).toBe(200)
  const html = await pageRes.text()
  const win = new Window({
    url: `${baseUrl}${path}`,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  const doc = new win.DOMParser().parseFromString(html, 'text/html')

  const answers: { status: number; text: string }[] = []
  const send = async (input: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const headers = new Headers(init.headers)
    headers.set('origin', baseUrl)
    headers.set('sec-fetch-site', 'same-origin')
    let body: string | URLSearchParams | FormData
    if (typeof init.body === 'string') body = init.body
    else if (init.body instanceof URLSearchParams) body = init.body
    else {
      body = new FormData()
      for (const [key, value] of init.body as Iterable<[string, string]>) body.append(key, value)
    }
    const res = await env.worker.fetch(new Request(new URL(input, baseUrl), { method: init.method ?? 'GET', headers, body }))
    answers.push({ status: res.status, text: await res.clone().text() })
    return res
  }
  const globals = {
    document: doc,
    location: { pathname: path, search: '', href: `${baseUrl}${path}` },
    addEventListener: () => {},
    matchMedia: () => ({ matches: true }),
    fetch: send,
    FormData: win.FormData,
    URLSearchParams,
    Uint8Array,
    setTimeout,
    crypto: globalThis.crypto,
  }
  const context = { ...globals, window: globals }
  for (const [, src] of html.matchAll(/<script\b[^>]*\ssrc="(\/assets\/buyer\.[0-9a-f]+\.js)"/g)) {
    const script = await (await env.worker.fetch(new Request(`${baseUrl}${src}`))).text()
    runInNewContext(script, context, { timeout: 1000 })
  }

  const form = doc.querySelector('form[action="/_api/dsar"]')
  if (!form) throw new Error(`No data request form on ${path}`)
  const section = doc.querySelector('#dsar')
  if (!section) throw new Error(`No data request section on ${path}`)

  /** choice: 0 = access, 1 = correct, 2 = delete, in the order the page lists them */
  const fill = (email: string, choice: number) => {
    const select = form.querySelector('select')
    const options = [...(select?.querySelectorAll('option') ?? [])]
    expect(options.length).toBeGreaterThanOrEqual(3)
    select!.value = options[choice]!.getAttribute('value')!
    form.querySelector('input[type="email"]')!.value = email
  }
  /** One press of the button. Without a script that takes over, the browser sends the form's own fields and shows the answer as a page. */
  let nativePage: string | null = null
  const press = async () => {
    const ev = new win.Event('submit', { bubbles: true, cancelable: true })
    form.dispatchEvent(ev)
    if (ev.defaultPrevented) return
    const fields = [...new win.FormData(form)].map(([k, v]): [string, string] => [k, String(v)])
    const res = await send(form.getAttribute('action')!, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    })
    // raw JSON in the window is not a message for a buyer
    nativePage = res.headers.get('content-type')?.includes('text/html') ? await res.text() : ''
  }
  return {
    answers,
    fill,
    press,
    /** What the buyer reads in the form's section, or on the page that replaced it. */
    shown: () => (nativePage === null ? visibleText(section) : visibleText(new win.DOMParser().parseFromString(nativePage, 'text/html').querySelector('body')!)),
    async submit(email: string, choice: number) {
      fill(email, choice)
      const before = answers.length
      await press()
      await vi.waitFor(() => expect(answers.length).toBeGreaterThan(before), { timeout: 5000 })
      return answers.at(-1)!
    },
  }
}

describe('C10-06 data request form on the published privacy page', () => {
  it.each([
    { name: 'access', choice: 0, stored: 'ACCESS', path: '/privacy-center' },
    { name: 'correction', choice: 1, stored: 'RECTIFICATION', path: '/privacy-center' },
    { name: 'deletion', choice: 2, stored: 'ERASURE', path: '/zh-CN/privacy-center' },
  ])(
    '$name request sent from $path is accepted and stored for this merchant only',
    async ({ name, choice, stored, path }) => {
      const env = await startStorefront()
      const page = await openRequestPage(env, env.urlA, path)
      const email = `${name}@dsar-buyer.example.test`
      const answer = await page.submit(email, choice)
      expect(answer).toMatchObject({ status: 202 })
      expect(await storedRequests(email)).toEqual([{ tenant_id: SELLER_A.tenantId, request_type: stored, subject_kind: 'BUYER', status: 'RECEIVED' }])
    },
    60_000,
  )

  it('sending the same page twice stores one request; two separate visits are two requests, never swallowed as duplicates', async () => {
    const env = await startStorefront()
    const first = await openRequestPage(env, env.urlA)
    expect((await first.submit('twice@dsar-buyer.example.test', 0)).status).toBe(202)
    expect((await first.submit('twice@dsar-buyer.example.test', 0)).status).toBe(202)
    expect(await storedRequests('twice@dsar-buyer.example.test')).toHaveLength(1)

    const second = await openRequestPage(env, env.urlA)
    expect((await second.submit('another@dsar-buyer.example.test', 0)).status).toBe(202)
    expect(await storedRequests('another@dsar-buyer.example.test')).toHaveLength(1)
  }, 60_000)

  it("a request sent on the other merchant's site belongs to that merchant", async () => {
    const env = await startStorefront()
    const page = await openRequestPage(env, env.urlB)
    expect((await page.submit('b-side@dsar-buyer.example.test', 2)).status).toBe(202)
    expect((await storedRequests('b-side@dsar-buyer.example.test')).map((r) => r.tenant_id)).toEqual([SELLER_B.tenantId])
  }, 60_000)

  it('pressing the button twice in a row stores one request, with an idempotency key', async () => {
    const env = await startStorefront()
    const page = await openRequestPage(env, env.urlA)
    const email = 'double-press@dsar-buyer.example.test'
    page.fill(email, 1)
    await Promise.all([page.press(), page.press()])
    await vi.waitFor(() => expect(page.answers.length).toBeGreaterThan(0), { timeout: 5000 })
    await new Promise((resolve) => setTimeout(resolve, 300)) // a second answer, if any, has arrived
    expect(page.answers.map((a) => a.status)).toEqual(page.answers.map(() => 202))
    expect(await storedRequests(email)).toEqual([{ tenant_id: SELLER_A.tenantId, request_type: 'RECTIFICATION', subject_kind: 'BUYER', status: 'RECEIVED' }])
    expect(await storedKeys(email)).toEqual([expect.stringMatching(/^[A-Za-z0-9_.:-]{16,128}$/)])
  }, 60_000)

  it('an invalid email shows an error, stores nothing, and the corrected form can still be sent', async () => {
    const env = await startStorefront()
    const page = await openRequestPage(env, env.urlA)
    const untouched = page.shown()
    // browsers accept an address without a dot, the platform does not
    page.fill('buyer@localhost', 0)
    await page.press()
    await vi.waitFor(
      () => {
        expect(page.shown(), 'a message appears').not.toBe(untouched)
        expect(page.shown(), 'a message appears').not.toBe('')
      },
      { timeout: 3000 },
    )
    const refused = page.shown()
    expect(page.answers.filter((a) => a.status < 400)).toEqual([])
    expect(await storedRequests('buyer@localhost')).toEqual([])

    expect((await page.submit('corrected@dsar-buyer.example.test', 0)).status).toBe(202)
    await vi.waitFor(() => expect(page.shown(), 'success reads differently from the error').not.toBe(refused), { timeout: 3000 })
    expect(await storedRequests('corrected@dsar-buyer.example.test')).toHaveLength(1)
  }, 60_000)
})
