// @vitest-environment happy-dom
// Wave 2 Worker 3 (ADM-PRODUCTS-FACTS-INBOX-CHATWOOT-HELP) — Reproduction & Verification Suite
// Covers all 6 assigned MEDIUM defects against real migrated PostgreSQL (`DB_ENTRY=admin`) + real UI components:
//   1. D-58: "Delete Permanently" on /dialogs/export-spam-product permanently deletes the product in PostgreSQL
//      (enforcing tenant isolation + product.manage write RBAC + audit_log, while keeping GET-only /api/merchant/products/[productId] untouched).
//   2. D-28: Product trade & packaging fields (carton size, gross weight, units/carton, and MOQ) are persisted end-to-end
//      in PostgreSQL across create/update and read back accurately on /products (list snapshot, edit drawer, and packaging state view).
//   3. D-35: "Verify Later" (defer) on /facts/adjudicate persists to PostgreSQL and survives full page reload.
//   4. D-55: Opening /inquiries SSR-hydrates stored inquiries immediately without requiring a manual "Load inbox" click.
//   5. D-61: /live-chat and /mobile/chat expose honest Chatwoot CE (MIT) + Turnstile visitor-gate connection readiness
//      and display an explicit "Not connected" status banner when external Chatwoot / Turnstile is unconfigured instead of falsely promising live website chat.
//   6. D-82: /help renders real non-empty operational help guides across categories even before Ops publishes DB articles,
//      and ticket lookup on both /help and /settings/tickets (+ GET /api/support/tickets/[ticketId]/status) accepts the exact displayed ticket number (TKT-XX-XXXXXX / TKT-XXXXXX) as well as canonical UUIDs with strict tenant & submitter isolation.

import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  getDb: vi.fn(),
  locale: 'en' as 'en' | 'zh-CN',
}))

vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('NEXT_REDIRECT;/login')
    return ctx.session
  },
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: async () => false,
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async () => (key: string) => key,
}))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: ctx.locale }) }),
  headers: async () => new Headers({ 'accept-language': ctx.locale }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/inquiries',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children?: ReactNode }) => h('main', { id: 'main' }, children),
}))
vi.mock('@/app/products/pack-preview', () => ({ PackPreview: () => null }))

import * as liveChatRoute from '@/app/api/live-chat/route'
import * as factRoutes from '@/app/api/merchant/facts/route'
import * as productBasicRoute from '@/app/api/merchant/products/[productId]/basic/route'
import * as productDetailRoute from '@/app/api/merchant/products/[productId]/route'
import * as productsRoute from '@/app/api/merchant/products/route'
import * as ticketStatusRoute from '@/app/api/support/tickets/[ticketId]/status/route'
import * as ticketsRoute from '@/app/api/support/tickets/route'
import { ExportSpamProductWorkbench } from '@/app/dialogs/export-spam-product/export-spam-product-workbench'
import { FactAdjudicateWorkbench } from '@/app/facts/adjudicate/fact-adjudicate-workbench'
import HelpCenterPage from '@/app/help/page'
import InquiriesPage from '@/app/inquiries/page'
import ProductsPage from '@/app/products/page'
import { TicketsTracker } from '@/app/settings/tickets/tickets-tracker'
import { LiveChatConsole } from '@/components/live-chat-console'
import { createMerchantDraftFact, createMerchantProduct } from '@/server/merchant-catalog-ledger'
import { setWebChatEnabled } from '@/server/web-chat-pg'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `b2030000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const OWNER_A = uid(11)
const VIEWER_A = uid(12)
const OWNER_B = uid(13)

function serverRequest(url: URL, method: string, body?: string): Request {
  const headers = new Headers(body !== undefined ? { 'content-type': 'application/json' } : {})
  const req = new Request(url.href, { method, headers, ...(body !== undefined ? { body } : {}) })
  const origGet = req.headers.get.bind(req.headers)
  Object.defineProperty(req.headers, 'get', {
    value: (name: string) => (name.toLowerCase() === 'origin' ? ORIGIN : origGet(name)),
  })
  return req
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushUi(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
  }
}

describe('Wave 2 Worker 3 · D-58, D-28, D-35, D-55, D-61, D-82 real PostgreSQL & UI verification', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root

  const asPlatform = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://in-process.test/admin')
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)

    for (const [tenantId, slug] of [
      [TENANT_A, 'ub2-alpha'],
      [TENANT_B, 'ub2-beta'],
    ] as const) {
      await asPlatform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenantId, slug],
      )
    }

    for (const [userId, tenantId, role, email] of [
      [OWNER_A, TENANT_A, 'OWNER', 'owner-a@ub2.test'],
      [VIEWER_A, TENANT_A, 'VIEWER', 'viewer-a@ub2.test'],
      [OWNER_B, TENANT_B, 'OWNER', 'owner-b@ub2.test'],
    ] as const) {
      await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [userId, email])
      await asPlatform('INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, $4)', [tenantId, userId, role, 'ACTIVE'])
    }
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  beforeEach(() => {
    ctx.session = { tenantId: TENANT_A, userId: OWNER_A }
    ctx.locale = 'en'
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  function withIntl(children: ReactNode) {
    return h(NextIntlClientProvider, { locale: ctx.locale, messages: MESSAGES[ctx.locale], timeZone: 'UTC', children })
  }

  it('D-58: clicking "Delete Permanently" permanently removes the product from PostgreSQL, writes audit_log, and enforces RBAC & tenant isolation', async () => {
    const prodA = await createMerchantProduct(
      db,
      { tenantId: TENANT_A, userId: OWNER_A },
      {
        nameZh: 'Explosion-Proof Floodlight',
        slug: 'd58-floodlight',
        sku: 'SKU-D58-01',
        modelNo: 'FLD-58',
        status: 'DRAFT',
      },
    )
    const prodB = await createMerchantProduct(
      db,
      { tenantId: TENANT_B, userId: OWNER_B },
      {
        nameZh: 'Other Tenant Lamp',
        slug: 'd58-other-lamp',
        sku: 'SKU-D58-B',
        modelNo: 'FLD-B',
        status: 'DRAFT',
      },
    )

    // Simulate real Next.js routing: /api/merchant/products/[id] is GET-only (405 on DELETE), while /basic handles PATCH & DELETE
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = init?.body == null ? undefined : String(init.body)
        const req = serverRequest(url, method, body)

        if (url.pathname === '/api/merchant/inquiries') {
          return Response.json({ items: [] })
        }
        if (url.pathname === '/api/merchant/products' && method === 'GET') {
          return productsRoute.GET(req)
        }
        const basicMatch = /^\/api\/merchant\/products\/([^/]+)\/basic$/.exec(url.pathname)
        if (basicMatch?.[1]) {
          const params = { params: Promise.resolve({ productId: basicMatch[1] }) }
          if (method === 'PATCH') return productBasicRoute.PATCH(req, params)
          const delFn = (productBasicRoute as unknown as { DELETE?: (r: Request, p: typeof params) => Promise<Response> }).DELETE
          if (method === 'DELETE' && delFn) return delFn(req, params)
          return new Response(null, { status: 405 })
        }
        const detailMatch = /^\/api\/merchant\/products\/([^/]+)$/.exec(url.pathname)
        if (detailMatch?.[1]) {
          if (method === 'GET') {
            return productDetailRoute.GET(req, { params: Promise.resolve({ productId: detailMatch[1] }) })
          }
          // Real Next.js behavior when route.ts exports only GET
          return new Response(null, { status: 405 })
        }
        return Response.json({ code: 'not_found' }, { status: 404 })
      }),
    )

    // 1. VIEWER cannot delete (403) and cross-tenant product returns 404
    const delFn = (
      productBasicRoute as unknown as {
        DELETE?: (r: Request, p: { params: Promise<{ productId: string }> }) => Promise<Response>
      }
    ).DELETE
    expect(delFn).toBeTypeOf('function')
    if (delFn) {
      ctx.session = { tenantId: TENANT_A, userId: VIEWER_A }
      const viewerRes = await delFn(serverRequest(new URL(`${ORIGIN}/api/merchant/products/${prodA.id}/basic`), 'DELETE'), {
        params: Promise.resolve({ productId: prodA.id }),
      })
      expect(viewerRes.status).toBe(403)

      ctx.session = { tenantId: TENANT_A, userId: OWNER_A }
      const foreignRes = await delFn(serverRequest(new URL(`${ORIGIN}/api/merchant/products/${prodB.id}/basic`), 'DELETE'), {
        params: Promise.resolve({ productId: prodB.id }),
      })
      expect(foreignRes.status).toBe(404)
    }

    // 2. Mount ExportSpamProductWorkbench as OWNER_A, open Delete Permanently dialog, confirm phrase + impact ack, and delete
    ctx.session = { tenantId: TENANT_A, userId: OWNER_A }
    await act(async () => {
      root.render(withIntl(h(ExportSpamProductWorkbench, { locale: 'en', autoFetch: true })))
    })
    await flushUi()

    expect(host.textContent).toContain('SKU-D58-01')
    const openDeleteBtn = host.querySelector<HTMLButtonElement>('[data-action="open-product-lifecycle-dialog"][data-lifecycle-action="DELETE"]')
    expect(openDeleteBtn).not.toBeNull()
    await act(async () => openDeleteBtn?.click())
    await flushUi()

    const dialog = host.querySelector<HTMLDialogElement>('dialog#product-lifecycle-confirm-dialog')
    expect(dialog?.open).toBe(true)
    const phraseInput = dialog?.querySelector<HTMLInputElement>('input[name="confirmProductPhrase"]')
    const ackCheckbox = dialog?.querySelector<HTMLInputElement>('input[name="acknowledgeProductImpact"]')
    const confirmBtn = dialog?.querySelector<HTMLButtonElement>('[data-action="confirm-product-lifecycle"]')
    expect(phraseInput).not.toBeNull()
    expect(ackCheckbox).not.toBeNull()
    expect(confirmBtn).not.toBeNull()

    await act(async () => {
      if (phraseInput) setControlValue(phraseInput, 'SKU-D58-01')
      if (ackCheckbox && !ackCheckbox.checked) ackCheckbox.click()
    })
    await flushUi()
    expect(confirmBtn?.disabled).toBe(false)

    await act(async () => confirmBtn?.click())
    await flushUi()

    expect(host.querySelector('[data-product-delete-honest="unconnected"]')).toBeNull()
    expect(host.querySelector('[data-section="product-lifecycle-list"]')?.textContent ?? '').not.toContain('SKU-D58-01')

    const remainingA = await asPlatform<{ id: string }>('SELECT id FROM product WHERE id = $1', [prodA.id])
    expect(remainingA).toEqual([])
    const remainingB = await asPlatform<{ id: string }>('SELECT id FROM product WHERE id = $1', [prodB.id])
    expect(remainingB).toHaveLength(1)
    const audits = await asPlatform<{ action: string }>(
      "SELECT action FROM audit_log WHERE tenant_id = $1 AND target_id = $2 AND action IN ('product.delete', 'product.deleted')",
      [TENANT_A, prodA.id],
    )
    expect(audits.length).toBeGreaterThanOrEqual(1)
  })

  it('D-28: carton size, gross weight, and MOQ entered on a product are persisted in PostgreSQL and displayed back on /products', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = init?.body == null ? undefined : String(init.body)
        const req = serverRequest(url, method, body)
        if (url.pathname === '/api/merchant/products') {
          return method === 'GET' ? productsRoute.GET(req) : productsRoute.POST(req)
        }
        const basicMatch = /^\/api\/merchant\/products\/([^/]+)\/basic$/.exec(url.pathname)
        if (basicMatch?.[1] && method === 'PATCH') {
          return productBasicRoute.PATCH(req, { params: Promise.resolve({ productId: basicMatch[1] }) })
        }
        return Response.json({ code: 'not_found' }, { status: 404 })
      }),
    )

    // Create a product with carton size, weight, and MOQ via POST /api/merchant/products
    const createRes = await productsRoute.POST(
      serverRequest(
        new URL(`${ORIGIN}/api/merchant/products`),
        'POST',
        JSON.stringify({
          nameZh: 'Tri-Proof Batten 60W',
          slug: 'd28-batten-60w',
          sku: 'SKU-D28-60W',
          modelNo: 'TP-60W',
          status: 'DRAFT',
          moq: '120',
          cartonDimensionsMm: '1240x240x180',
          grossWeightKg: '9.4',
          unitsPerCarton: '6',
        }),
      ),
    )
    expect(createRes.status).toBe(201)
    const createdJson = (await createRes.json()) as {
      product: {
        id: string
        tradePackaging?: {
          moq: string | null
          cartonDimensionsMm: string | null
          grossWeightKg: string | null
          unitsPerCarton: string | null
        }
      }
    }
    expect(createdJson.product.tradePackaging).toMatchObject({
      moq: '120',
      cartonDimensionsMm: '1240x240x180',
      grossWeightKg: '9.4',
      unitsPerCarton: '6',
    })

    // Mount /products page -> open Edit drawer -> verify carton size, weight, and MOQ are displayed back and editable
    const pageEl = await ProductsPage()
    await act(async () => root.render(withIntl(pageEl)))
    await flushUi()

    const editBtn = host.querySelector<HTMLButtonElement>(`[data-product-live-action="edit"][data-product-id="${createdJson.product.id}"]`)
    expect(editBtn).not.toBeNull()
    await act(async () => editBtn?.click())
    await flushUi()

    const moqField = document.querySelector<HTMLInputElement>('[data-product-field="moq"]')
    const cartonField = document.querySelector<HTMLInputElement>('[data-product-field="cartonDimensionsMm"]')
    const weightField = document.querySelector<HTMLInputElement>('[data-product-field="grossWeightKg"]')
    expect(moqField?.value).toBe('120')
    expect(cartonField?.value).toBe('1240x240x180')
    expect(weightField?.value).toBe('9.4')

    // Update MOQ, carton size, and weight in the drawer, save, and verify PostgreSQL readback
    await act(async () => {
      if (moqField) setControlValue(moqField, '200')
      if (cartonField) setControlValue(cartonField, '1260x250x190')
      if (weightField) setControlValue(weightField, '10.2')
    })
    await act(async () => document.querySelector<HTMLButtonElement>('[data-product-live-action="save"]')?.click())
    await flushUi()

    const listRes = await productsRoute.GET(serverRequest(new URL(`${ORIGIN}/api/merchant/products`), 'GET'))
    expect(listRes.status).toBe(200)
    const listJson = (await listRes.json()) as {
      products: Array<{
        id: string
        tradePackaging?: { moq: string | null; cartonDimensionsMm: string | null; grossWeightKg: string | null }
      }>
    }
    const updatedProd = listJson.products.find((p) => p.id === createdJson.product.id)
    expect(updatedProd?.tradePackaging).toMatchObject({
      moq: '200',
      cartonDimensionsMm: '1260x250x190',
      grossWeightKg: '10.2',
    })
  })

  it('D-35: clicking "Verify Later" on /facts/adjudicate persists deferred state to PostgreSQL and survives reload', async () => {
    const draftFact = await createMerchantDraftFact(
      db,
      { tenantId: TENANT_A, userId: OWNER_A },
      {
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'warranty_years',
        value: { t: 'number', n: 5, unit: 'years' },
      },
    )

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = init?.body == null ? undefined : String(init.body)
        const req = serverRequest(url, method, body)

        if (url.pathname === '/api/merchant/facts' && method === 'GET') {
          return factRoutes.GET(req)
        }
        const deferMatch = /^\/api\/merchant\/facts\/([^/]+)\/defer$/.exec(url.pathname)
        if (deferMatch?.[1] && method === 'POST') {
          try {
            const deferModulePath = '../src/app/api/merchant/facts/[factId]/defer/route.ts'
            const deferRoute = (await import(/* @vite-ignore */ deferModulePath)) as {
              POST: (r: Request, p: { params: Promise<{ factId: string }> }) => Promise<Response>
            }
            return deferRoute.POST(req, { params: Promise.resolve({ factId: deferMatch[1] }) })
          } catch {
            return Response.json({ code: 'not_found' }, { status: 404 })
          }
        }
        return Response.json({ code: 'not_found' }, { status: 404 })
      }),
    )

    // 1. Mount FactAdjudicateWorkbench (fetches GET /api/merchant/facts) and click "Verify Later"
    await act(async () => {
      root.render(withIntl(h(FactAdjudicateWorkbench, { locale: 'en' })))
    })
    await flushUi()

    const groupBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-conflict-item]')).find((b) => b.textContent?.includes('warranty_years'))
    expect(groupBtn).toBeDefined()
    await act(async () => groupBtn?.click())
    await flushUi()

    const deferBtn = host.querySelector<HTMLButtonElement>('button[data-adjudicate-action="defer"]')
    expect(deferBtn).not.toBeNull()
    await act(async () => deferBtn?.click())
    await flushUi()

    expect(host.querySelector('[data-adjudicate-receipt]')?.getAttribute('data-receipt-outcome')).toBe('defer')

    // 2. Unmount & mount a brand-new FactAdjudicateWorkbench instance (simulating browser page reload)
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(withIntl(h(FactAdjudicateWorkbench, { locale: 'en' })))
    })
    await flushUi()

    // Verify the "Verify Later" / Deferred filter still holds the deferred fact after reload!
    const deferredTab = host.querySelector<HTMLButtonElement>('button[data-queue-filter="deferred"]')
    await act(async () => deferredTab?.click())
    await flushUi()

    const deferredItemsAfterReload = Array.from(host.querySelectorAll<HTMLButtonElement>('button[data-conflict-item][data-conflict-deferred="true"]'))
    expect(deferredItemsAfterReload.some((el) => el.textContent?.includes('warranty_years'))).toBe(true)

    const auditRows = await asPlatform<{ action: string }>(
      "SELECT action FROM audit_log WHERE tenant_id = $1 AND target_id = $2 AND action = 'fact.deferred'",
      [TENANT_A, draftFact.id],
    )
    expect(auditRows).toHaveLength(1)
  })

  it('D-55: opening /inquiries renders stored PostgreSQL inquiries immediately on SSR without clicking "Load inbox"', async () => {
    const inqId = uid(550)
    await asPlatform(
      `INSERT INTO inquiry (id, tenant_id, channel, status, buyer_name, buyer_company, buyer_email, buyer_country, message, idempotency_key)
       VALUES ($1, $2, 'WEB_FORM', 'NEW', 'lena-schmidt-d55', 'Nordic Solar GmbH', 'lena@nordic-solar.test', 'DE', 'Need quote for 500 high-bay units.', 'd5500000000000000000000000000550')`,
      [inqId, TENANT_A],
    )

    // Stub fetch to reject so we prove stored inquiries are already hydrated on SSR without ANY client button click or fetch
    const fetchSpy = vi.fn(async () => {
      throw new Error('No client fetch needed when SSR hydrated')
    })
    vi.stubGlobal('fetch', fetchSpy)

    const pageEl = await InquiriesPage({ searchParams: Promise.resolve({}) })
    await act(async () => root.render(withIntl(pageEl)))
    await flushUi(2)

    const desktopSection = host.querySelector<HTMLElement>('[data-desktop-section="inquiries"]')
    expect(desktopSection).not.toBeNull()
    expect(desktopSection?.textContent ?? '').toContain('lena-schmidt-d55')
    expect(desktopSection?.textContent ?? '').toContain('Nordic Solar GmbH')
  })

  it('D-61: /live-chat and /mobile/chat expose Chatwoot CE + Turnstile readiness and display an honest "Not connected" status banner when unconfigured', async () => {
    delete process.env.CHATWOOT_BASE_URL
    delete process.env.TURNSTILE_SITE_KEY
    delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY
    delete process.env.TURNSTILE_SECRET_KEY
    delete process.env.TURNSTILE_GATE_READY

    await setWebChatEnabled(db, { tenantId: TENANT_A, userId: OWNER_A }, true)

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = init?.body == null ? undefined : String(init.body)
        const req = serverRequest(url, method, body)
        if (url.pathname === '/api/live-chat') {
          return method === 'PUT' ? liveChatRoute.PUT(req) : liveChatRoute.GET()
        }
        return Response.json({ code: 'not_found' }, { status: 404 })
      }),
    )

    const liveRes = await liveChatRoute.GET()
    expect(liveRes.status).toBe(200)
    const livePayload = (await liveRes.json()) as {
      enabled: boolean
      chatwootConnected?: boolean
      visitorGateReady?: boolean
    }
    expect(livePayload.enabled).toBe(true)
    expect(livePayload.chatwootConnected).toBe(false)
    expect(livePayload.visitorGateReady).toBe(false)

    await act(async () => {
      root.render(withIntl(h(LiveChatConsole, { locale: 'en' })))
    })
    await flushUi()

    const banner = host.querySelector<HTMLElement>('[data-live-chat-connection="not-connected"]')
    expect(banner).not.toBeNull()
    expect(banner?.textContent ?? '').toMatch(/not connected/i)
    // Must NOT falsely promise that publishing the site alone makes the chat window appear while visitor gate / Chatwoot is unconnected
    expect(host.textContent ?? '').not.toContain('On. Publish the site again for the window to appear on published pages.')
  })

  it('D-82: Help Center renders real non-empty guides when DB help_article is empty, and ticket lookup accepts the displayed TKT reference with tenant isolation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input), ORIGIN)
        const method = (init?.method ?? 'GET').toUpperCase()
        const body = init?.body == null ? undefined : String(init.body)
        const req = serverRequest(url, method, body)

        if (url.pathname === '/api/help/guides' && method === 'GET') {
          return Response.json({ locale: 'en', items: [] })
        }
        if (url.pathname === '/api/changelog' && method === 'GET') {
          return Response.json({ locale: 'en', items: [] })
        }
        if (url.pathname === '/api/support/tickets') {
          return method === 'POST' ? ticketsRoute.POST(req) : ticketsRoute.GET(req)
        }
        const statusMatch = /^\/api\/support\/tickets\/([^/]+)\/status$/.exec(url.pathname)
        if (statusMatch?.[1] && method === 'GET') {
          const ticketId = decodeURIComponent(statusMatch[1])
          return ticketStatusRoute.GET(req, { params: Promise.resolve({ ticketId }) })
        }
        return Response.json({ code: 'not_found' }, { status: 404 })
      }),
    )

    // 1. Mount /help when DB has 0 help_article rows -> HelpGuidesSection must render real non-empty guides!
    const helpEl = await HelpCenterPage()
    await act(async () => root.render(withIntl(helpEl)))
    await flushUi()

    const guideCards = host.querySelectorAll('article[data-guide-card]')
    expect(guideCards.length).toBeGreaterThan(0)

    // 2. Create a ticket on /help, read the EXACT displayed reference (e.g. TKT-XXXXXX), and look it up via /help lookup form
    const createForm = host.querySelector<HTMLFormElement>('form[data-ticket-create-form]')
    const subjectInput = createForm?.querySelector<HTMLInputElement>('input[name="subject"]')
    const bodyInput = createForm?.querySelector<HTMLTextAreaElement>('textarea[name="body"]')
    expect(subjectInput).not.toBeNull()
    expect(bodyInput).not.toBeNull()

    await act(async () => {
      if (subjectInput) setControlValue(subjectInput, 'Custom domain DNS check')
      if (bodyInput) setControlValue(bodyInput, 'Please verify TXT record propagation for our storefront domain.')
    })
    await act(async () => {
      createForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    const receiptEl = host.querySelector<HTMLElement>('[data-ticket-submit-receipt]')
    const shownRef = receiptEl?.getAttribute('data-ticket-submit-receipt') ?? ''
    expect(shownRef).toMatch(/^TKT-[0-9A-F]{6}$/)

    // Advance ticket status in DB to WAITING_CUSTOMER, then look up using the EXACT shownRef!
    await asPlatform("UPDATE ticket SET status = 'WAITING_CUSTOMER' WHERE tenant_id = $1 AND subject = 'Custom domain DNS check'", [TENANT_A])

    const helpLookupForm = host.querySelector<HTMLFormElement>('form[data-ticket-lookup-form]')
    const helpLookupInput = helpLookupForm?.querySelector<HTMLInputElement>('input[name="ticketId"]')
    expect(helpLookupInput).not.toBeNull()
    await act(async () => {
      if (helpLookupInput) setControlValue(helpLookupInput, shownRef)
    })
    await act(async () => {
      helpLookupForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(helpLookupInput?.getAttribute('aria-invalid')).not.toBe('true')
    expect(host.querySelector('article[data-tracked-ticket-card]')?.getAttribute('data-ticket-status')).toBe('WAITING_CUSTOMER')

    // 3. Tenant B looking up Tenant A's shownRef MUST get 404 (strict tenant isolation)
    ctx.session = { tenantId: TENANT_B, userId: OWNER_B }
    const crossTenantRes = await ticketStatusRoute.GET(serverRequest(new URL(`${ORIGIN}/api/support/tickets/${encodeURIComponent(shownRef)}/status`), 'GET'), {
      params: Promise.resolve({ ticketId: shownRef }),
    })
    expect(crossTenantRes.status).toBe(404)

    // 4. Mount /settings/tickets TicketsTracker as OWNER_A and verify lookup also accepts shownRef!
    ctx.session = { tenantId: TENANT_A, userId: OWNER_A }
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => {
      root.render(withIntl(h(TicketsTracker, { locale: 'en' })))
    })
    await flushUi()

    const trackerLookupForm = host.querySelector<HTMLFormElement>('form[data-ticket-lookup-form]')
    const trackerLookupInput = trackerLookupForm?.querySelector<HTMLInputElement>('input[name="ticketId"]')
    expect(trackerLookupInput).not.toBeNull()
    await act(async () => {
      if (trackerLookupInput) setControlValue(trackerLookupInput, shownRef)
    })
    await act(async () => {
      trackerLookupForm?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    await flushUi()

    expect(trackerLookupInput?.getAttribute('aria-invalid')).toBe('false')
    expect(host.querySelector('article[data-tracked-ticket]')?.getAttribute('data-ticket-status')).toBe('WAITING_CUSTOMER')
  })
})
