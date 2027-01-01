// D5-02 / D5-03 / D1-04 / D1-06: independent acceptance tests for "leave your details" in the chat window of a published site.
// The published page and the chat script come from the real storefront worker; the inquiry is stored on the real schema (PGlite).
// Expected: a buyer who is asked for (or offered) contact details can really send them on a site with the human check switched on,
// sees success only once the inquiry is stored, and a "my colleague will follow up" answer always gives a way to leave contact details.
// The human check is a local stand-in with Cloudflare's rules: it accepts only tokens it issued itself, each of them once.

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
import { listMemberInquiryInboxInDb } from '../../../packages/db-repositories/src/inquiry-member-inbox.ts'
import { computeDurableInquiryReceiptRef, createStorefrontWorker } from '../src/index.ts'

interface DomEl {
  hidden: boolean
  textContent: string | null
  type: string
  name: string
  value: string
  checked: boolean
  appendChild(child: DomEl): DomEl
  dispatchEvent(ev: unknown): boolean
  getAttribute(name: string): string | null
  querySelector(sel: string): DomEl | null
}

interface DomDoc {
  createElement(tag: string): DomEl
  querySelector(sel: string): DomEl | null
}

const vitestRequire = createRequire(import.meta.resolve('vitest'))
const { Window } = vitestRequire('happy-dom') as {
  Window: new (
    opts?: Record<string, unknown>,
  ) => {
    DOMParser: new () => { parseFromString(html: string, mime: string): DomDoc }
    Event: new (type: string, init?: Record<string, unknown>) => unknown
  }
}

const uid = (n: number) => `d5c00000-2222-4000-8000-${String(n).padStart(12, '0')}`
const SELLER_A = { tenantId: uid(1), siteId: uid(11), userId: uid(21), slug: 'chatlead-a' }
const SELLER_B = { tenantId: uid(2), siteId: uid(12), userId: uid(22), slug: 'chatlead-b' }
const SELLERS = [SELLER_A, SELLER_B]
const SITE_KEY = '0x4AAAAAAATestChatLeadKey'
const PRICE_QUESTION = 'What is your FOB price for 500 pcs?'
const UNKNOWN_CERT_QUESTION = 'Do your lamps have an FDA certificate?'

let fx: TestDb
let edgeDb: Db
let adminDb: Db
const artifacts = new Map<string, CompiledReleaseArtifact>()

beforeAll(async () => {
  const demo = buildDemoCompileInput()
  for (const seller of SELLERS) {
    for (const humanCheck of [true, false]) {
      artifacts.set(
        `${seller.slug}:${humanCheck}`,
        createStaticSiteRenderer().compileStaticSiteRelease({
          ...demo,
          tenantId: seller.tenantId,
          releaseId: `rel-${seller.slug}`,
          baseUrl: `https://${seller.slug}.sites.neutral-host.test`,
          enableStorefrontChat: true,
          ...(humanCheck ? { turnstileSiteKey: SITE_KEY } : {}),
        }),
      )
    }
  }
  fx = await createTestDb({ files: loadMigrations(), cache: false })
  edgeDb = createEntryDb(fx.appDriver, 'edge')
  adminDb = createEntryDb(fx.appDriver, 'admin')
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    for (const seller of SELLERS) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Synthetic Seller Ltd', '合成卖家', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [seller.tenantId, seller.slug],
      )
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Synthetic Owner')`, [
        seller.userId,
        `owner@${seller.slug}.example.invalid`,
      ])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [seller.tenantId, seller.userId])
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
})

async function storedInquiries(buyerEmail: string) {
  return fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ id: string; tenant_id: string; site_id: string; idempotency_key: string; message: string; entry_kind: string }>(
      `SELECT id, tenant_id, site_id, idempotency_key, message, intake_signals->>'entryKind' AS entry_kind FROM inquiry WHERE buyer_email = $1`,
      [buyerEmail],
    )
    return res.rows
  })
}

async function startStorefront(humanCheck: boolean) {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('Unexpected external network call')
    }),
  )
  const base = createPlatformBackendRuntime()
  const unusedTokens = new Set<string>()
  let issued = 0
  const issueToken = () => {
    const token = ["human", "check", String(++issued)].join("-")
    unusedTokens.add(token)
    return token
  }
  const runtime = humanCheck
    ? {
        ...base,
        adapters: {
          ...base.adapters,
          turnstile: {
            ...base.adapters.turnstile,
            impl: 'cloud_live' as const,
            sandbox: false,
            verifyToken: async ({ token }: { token: string }) => ({ verified: unusedTokens.delete(token), sandbox: false, challengeId: 'local' }),
          },
        },
      }
    : base
  const sites = new Map<string, { tenantId: string; siteId: string; releaseId: string; canonicalSiteUrl: string }>()
  const urls = new Map<string, string>()
  for (const seller of SELLERS) {
    const host = runtime.siteEngine.allocatePlatformSubdomain(seller.tenantId, seller.slug)
    const releaseId = `rel-${seller.slug}`
    await runtime.siteEngine.publishStaticRelease({
      tenantId: seller.tenantId,
      releaseId,
      trustLevel: 'T2',
      servingState: 'NORMAL',
      files: artifacts.get(`${seller.slug}:${humanCheck}`)!.files,
    })
    sites.set(host, { tenantId: seller.tenantId, siteId: seller.siteId, releaseId, canonicalSiteUrl: `https://${host}/` })
    urls.set(seller.slug, `https://${host}`)
  }
  const worker = createStorefrontWorker({ runtime, pgEdge: { edgeDb, resolveSiteTarget: ({ hostname }) => sites.get(hostname) ?? null } })
  return { worker, issueToken, url: urls.get(SELLER_A.slug)!, otherUrl: urls.get(SELLER_B.slug)! }
}

/** Opens the published home page and runs its chat script, as a buyer's browser would. */
async function openChat(env: Awaited<ReturnType<typeof startStorefront>>) {
  const html = await (await env.worker.fetch(new Request(`${env.url}/`))).text()
  const scriptSrc = /<script\b[^>]*\ssrc="(\/assets\/buyer-chat-widget\.[0-9a-f]+\.js)"/.exec(html)?.[1]
  if (!scriptSrc) throw new Error('No chat script on the published page')
  const script = await (await env.worker.fetch(new Request(`${env.url}${scriptSrc}`))).text()
  const win = new Window({
    url: `${env.url}/`,
    settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true, enableJavaScriptEvaluation: false, handleDisabledFileLoadingAsSuccess: true },
  })
  const doc = new win.DOMParser().parseFromString(html, 'text/html')
  const el = (selector: string) => {
    const found = doc.querySelector(selector)
    if (!found) throw new Error(`Missing ${selector}`)
    return found
  }

  const answers: { path: string; status: number; sent: Record<string, unknown> }[] = []
  const pageFetch = async (input: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    const headers = new Headers(init.headers)
    headers.set('origin', env.url)
    headers.set('sec-fetch-site', 'same-origin')
    const res = await env.worker.fetch(new Request(new URL(input, env.url), { method: init.method ?? 'GET', headers, body: init.body }))
    answers.push({ path: input, status: res.status, sent: JSON.parse(init.body ?? '{}') as Record<string, unknown> })
    return res
  }

  // Cloudflare's script fills a hidden field in every marked box, but only once the page has loaded that script.
  const leadForm = el('[data-chat-lead-form]')
  const solveHumanCheck = () => {
    const box = leadForm.querySelector(`.cf-turnstile[data-sitekey="${SITE_KEY}"]`)
    if (!box || !doc.querySelector('script[src^="https://challenges.cloudflare.com/turnstile/"]')) return
    let field = box.querySelector('[name="cf-turnstile-response"]')
    if (!field) {
      field = doc.createElement('input')
      field.type = 'hidden'
      field.name = 'cf-turnstile-response'
      box.appendChild(field)
    }
    field.value = env.issueToken()
  }
  const globals: Record<string, unknown> = {
    document: doc,
    location: { pathname: '/', search: '' },
    fetch: pageFetch,
    crypto: globalThis.crypto,
    turnstile: { reset: solveHumanCheck },
  }
  runInNewContext(script, { ...globals, window: globals }, { timeout: 1000 })

  const waitForAnswer = async (count: number) => {
    await vi.waitFor(() => expect(answers).toHaveLength(count), { timeout: 5000 })
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  return {
    el,
    answers,
    leadSection: el('[data-chat-lead-section]'),
    leadStatus: el('[data-lead-status]'),
    async ask(question: string) {
      el('[data-chat-input]').value = question
      el('[data-chat-form]').dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
      await waitForAnswer(answers.length + 1)
    },
    fillLead(email: string) {
      leadForm.dispatchEvent(new win.Event('focusin', { bubbles: true }))
      leadForm.querySelector('[name="buyerName"]')!.value = 'Clara Hoffmann'
      leadForm.querySelector('[name="buyerEmail"]')!.value = email
      leadForm.querySelector('[name="consent"]')!.checked = true
      solveHumanCheck()
    },
    async submitLead() {
      const before = answers.length
      leadForm.dispatchEvent(new win.Event('submit', { bubbles: true, cancelable: true }))
      // A widget that refuses to send shows a message instead; do not hang on it.
      await vi.waitFor(() => expect(answers.length > before || Boolean(el('[data-lead-status]').textContent)).toBe(true), { timeout: 5000 })
      await new Promise((resolve) => setTimeout(resolve, 100))
    },
  }
}

const successPrefix = (chat: Awaited<ReturnType<typeof openChat>>) => chat.el('[data-buyer-chat-widget]').getAttribute('data-msg-lead-success')!

describe('Chat window on a published site: leaving contact details', () => {
  it('asking for a price on a site with the human check on: the lead is stored once and the buyer sees its receipt', async () => {
    const env = await startStorefront(true)
    const chat = await openChat(env)
    await chat.ask(PRICE_QUESTION)
    expect(chat.leadSection.hidden).toBe(false)
    chat.fillLead('price@buyer.example.test')
    await chat.submitLead()

    const rows = await storedInquiries('price@buyer.example.test')
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row).toMatchObject({ tenant_id: SELLER_A.tenantId, site_id: SELLER_A.siteId, message: PRICE_QUESTION, entry_kind: 'AI_CHAT_HANDOFF' })
    const receipt = computeDurableInquiryReceiptRef({ tenantId: row.tenant_id, siteId: row.site_id, idempotencyKey: row.idempotency_key })
    expect(chat.leadStatus.textContent).toBe(`${successPrefix(chat)}${receipt}`)

    // Pressing the button again must not create a second inquiry or replace the success with an error.
    await chat.submitLead()
    expect(await storedInquiries('price@buyer.example.test')).toHaveLength(1)
    expect(chat.leadStatus.textContent).toBe(`${successPrefix(chat)}${receipt}`)

    expect((await listMemberInquiryInboxInDb(adminDb, SELLER_A.tenantId, SELLER_A.userId)).map((item) => item.id)).toContain(row.id)
    expect((await listMemberInquiryInboxInDb(adminDb, SELLER_B.tenantId, SELLER_B.userId)).map((item) => item.id)).not.toContain(row.id)
  })

  it('without the chat human check in place, a stored lead is still confirmed to the buyer with its receipt', async () => {
    const env = await startStorefront(false)
    const chat = await openChat(env)
    await chat.ask(PRICE_QUESTION)
    chat.fillLead('plain@buyer.example.test')
    await chat.submitLead()

    const rows = await storedInquiries('plain@buyer.example.test')
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    const receipt = computeDurableInquiryReceiptRef({ tenantId: row.tenant_id, siteId: row.site_id, idempotencyKey: row.idempotency_key })
    expect(chat.leadStatus.textContent).toBe(`${successPrefix(chat)}${receipt}`)
  })

  it.each([true, false])(
    '"a colleague will follow up" offers the contact form, and the question reaches the seller (human check on: %s)',
    async (humanCheck) => {
      const email = `handoff-${humanCheck}@buyer.example.test`
      const env = await startStorefront(humanCheck)
      const chat = await openChat(env)
      await chat.ask(UNKNOWN_CERT_QUESTION)
      expect(chat.el('[data-chat-mode="HANDOFF_TO_COLLEAGUE"]').textContent).toContain('I will ask a colleague to follow up with you')
      expect(chat.leadSection.hidden).toBe(false)

      chat.fillLead(email)
      await chat.submitLead()
      const rows = await storedInquiries(email)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ tenant_id: SELLER_A.tenantId, message: UNKNOWN_CERT_QUESTION, entry_kind: 'AI_CHAT_HANDOFF' })
      expect(chat.leadStatus.textContent).toMatch(/INQ-[0-9A-F]{16}$/)
    },
  )

  it('guard: with the human check on, a chat reply alone does not open the inquiry endpoint, on this site or another', async () => {
    const env = await startStorefront(true)
    const post = (baseUrl: string, path: string, body: object) =>
      env.worker.fetch(
        new Request(`${baseUrl}/_api/${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: baseUrl, 'sec-fetch-site': 'same-origin' },
          body: JSON.stringify(body),
        }),
      )
    const reply = (await (await post(env.url, 'chat', { sessionId: 's-1', visitorMessage: PRICE_QUESTION })).json()) as { leadHandoffToken: string }
    expect(reply.leadHandoffToken).toEqual(expect.any(String))
    for (const baseUrl of [env.url, env.otherUrl]) {
      const res = await post(baseUrl, 'inquiry', {
        idempotencyKey: 'bot-lead-attempt-0001',
        entryKind: 'AI_CHAT_HANDOFF',
        sessionId: 's-1',
        leadHandoffToken: reply.leadHandoffToken,
        buyerName: 'Bot',
        buyerEmail: 'bot@buyer.example.test',
        message: 'automated',
        consent: true,
      })
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({ code: 'forbidden' })
    }
    expect(await storedInquiries('bot@buyer.example.test')).toHaveLength(0)
  })
})
