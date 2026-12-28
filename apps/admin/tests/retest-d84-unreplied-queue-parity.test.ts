// @vitest-environment happy-dom
// Retest D-84 regression suite (real PGlite + route handlers + SSR queue loader + DOM workbench):
// Verifies strict parity between `todos.unrepliedInquiries` on `/api/merchant/home/summary`,
// `GET /api/merchant/inquiries?status=unreplied`, `loadHomeSummaryQueues`, `parseFilteredQueueItemsFromPayload`,
// `resolveFallbackTodoFromHttp`, mounted `HomeSummaryWorkbench` `[data-section="filtered-queue"]`,
// and SSR `/inquiries?status=unreplied`.

import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, isValidElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  getDb: vi.fn(),
  locale: 'en' as 'en' | 'zh-CN',
}))

vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('UNAUTHENTICATED')
    return ctx.session
  },
}))
vi.mock('@/server/demo-workspace-guard', () => ({
  isUnprovisionedLocalDemoSession: async () => false,
}))
vi.mock('@/components/app-shell', () => ({
  AppShell: ({ children }: { children: ReactNode }) => h('main', { id: 'main' }, children),
}))
vi.mock('@/components/role-gate', () => ({
  roleGate: async () => null,
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async () => (key: string) => key,
}))

import { GET as getHomeSummary } from '@/app/api/merchant/home/summary/route'
import { GET as getMerchantInquiries } from '@/app/api/merchant/inquiries/route'
import {
  buildHomeWorkspaceScope,
  HOME_TODO_DESCRIPTORS,
  parseFilteredQueueItemsFromPayload,
  resolveFallbackTodoFromHttp,
} from '@/app/dashboard-summary/home-summary-model'
import { loadHomeSummaryQueues } from '@/app/dashboard-summary/home-summary-queues'
import { HomeSummaryWorkbench } from '@/app/dashboard-summary/home-summary-workbench'
import InquiriesPage from '@/app/inquiries/page'
import { type InitialSalesInboxPayload, SalesInquiriesDesktop } from '@/components/desktop/sales-inquiries'

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const uid = (n: number) => `d8400000-4444-4000-8000-${String(n).padStart(12, '0')}`
const TENANT_A = uid(1)
const TENANT_B = uid(2)
const OWNER_A = uid(11)
const OWNER_B = uid(12)

async function flushUi(cycles = 6) {
  for (let i = 0; i < cycles; i += 1) {
    await act(async () => {
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function findComponentProps(node: unknown, targetType: unknown): Record<string, unknown> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findComponentProps(child, targetType)
      if (found) return found
    }
    return null
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null
  if (node.type === targetType) return node.props
  return findComponentProps(node.props.children, targetType)
}

describe('Retest D-84: unrepliedInquiries summary count and queue parity across API, SSR preload, and client workbench', () => {
  let fx: TestDb
  let host: HTMLDivElement
  let root: Root

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://retest-d84-pglite')
    fx = await createTestDb({ files: loadMigrations(), cache: false })
    ctx.getDb.mockResolvedValue(createEntryDb(fx.appDriver, 'admin'))

    await fx.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
           ($1, 'retest-d84-a', 'Apex Industrial Ltd', '巅峰工业', 'MY', 'lighting', '1.0', 'ACTIVE'),
           ($2, 'retest-d84-b', 'Foreign Co Ltd', '外部公司', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT_A, TENANT_B],
      )
      await tx.query(
        `INSERT INTO user_account (id, email, display_name) VALUES
           ($1, 'owner@apex-d84.test', 'Apex Owner'),
           ($2, 'owner@foreign-d84.test', 'Foreign Owner')`,
        [OWNER_A, OWNER_B],
      )
      await tx.query(
        `INSERT INTO membership (tenant_id, user_id, role, status) VALUES
           ($1, $2, 'OWNER', 'ACTIVE'),
           ($3, $4, 'OWNER', 'ACTIVE')`,
        [TENANT_A, OWNER_A, TENANT_B, OWNER_B],
      )

      const insertInquiry = async (opts: {
        seq: number
        tenantId?: string
        status: string
        buyerName: string
        replied: boolean
        isTest?: boolean
        heldForReview?: boolean
      }) => {
        const id = uid(100 + opts.seq)
        const tenantId = opts.tenantId ?? TENANT_A
        await tx.query(
          `INSERT INTO inquiry (
             id, tenant_id, channel, status, buyer_name, buyer_company, buyer_email, buyer_country,
             subject, message, first_replied_at, is_test, held_for_review, received_at, idempotency_key
           ) VALUES (
             $1, $2, 'WEB_FORM', $3, $4, 'Buyer Corp', $5, 'DE',
             $6, $7, $8, $9, $10, now() - make_interval(mins => $11), $12
           )`,
          [
            id,
            tenantId,
            opts.status,
            opts.buyerName,
            `buyer${opts.seq}@buyer-d84.test`,
            `Inquiry Subject ${opts.seq}`,
            `Need quotation details for batch ${opts.seq}.`,
            opts.replied ? new Date() : null,
            opts.isTest ?? false,
            opts.heldForReview ?? false,
            opts.seq,
            `retest-d84-idem-${String(opts.seq).padStart(4, '0')}`,
          ],
        )
      }

      // 1..5: 5 NEW with first_replied_at IS NULL (INCLUDED -> 5)
      for (let i = 1; i <= 5; i += 1) {
        await insertInquiry({ seq: i, status: 'NEW', buyerName: `Unreplied New Buyer ${i}`, replied: false })
      }
      // 6..8: 3 IN_PROGRESS with first_replied_at IS NULL (INCLUDED -> +3 = 8)
      for (let i = 1; i <= 3; i += 1) {
        await insertInquiry({ seq: 5 + i, status: 'IN_PROGRESS', buyerName: `Unreplied InProgress Buyer ${i}`, replied: false })
      }
      // 9..10: 2 IN_PROGRESS with first_replied_at = now() (EXCLUDED: already replied)
      for (let i = 1; i <= 2; i += 1) {
        await insertInquiry({ seq: 8 + i, status: 'IN_PROGRESS', buyerName: `Replied InProgress Buyer ${i}`, replied: true })
      }
      // 11: 1 NEW with first_replied_at = now() (EXCLUDED: already replied)
      await insertInquiry({ seq: 11, status: 'NEW', buyerName: 'Replied New Buyer 1', replied: true })
      // 12..13: 2 SPAM with first_replied_at IS NULL (one confirmed SPAM, one held_for_review QUARANTINED; EXCLUDED)
      await insertInquiry({ seq: 12, status: 'SPAM', buyerName: 'Spam Unreplied Buyer 1', replied: false, heldForReview: false })
      await insertInquiry({ seq: 13, status: 'SPAM', buyerName: 'Quarantined Unreplied Buyer 2', replied: false, heldForReview: true })
      // 14: 1 QUOTED with first_replied_at IS NULL (EXCLUDED: status QUOTED)
      await insertInquiry({ seq: 14, status: 'QUOTED', buyerName: 'Quoted Buyer 1', replied: false })
      // 15: 1 is_test = true NEW with first_replied_at IS NULL (EXCLUDED: test inquiry)
      await insertInquiry({ seq: 15, status: 'NEW', buyerName: 'Synthetic Test Buyer 1', replied: false, isTest: true })
      // 16: Foreign tenant unreplied NEW (EXCLUDED: tenant isolation)
      await insertInquiry({ seq: 16, tenantId: TENANT_B, status: 'NEW', buyerName: 'Foreign Tenant Buyer 1', replied: false })
    })
  }, 180_000)

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    ctx.session = { tenantId: TENANT_A, userId: OWNER_A }
    ctx.locale = 'en'
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await fx?.close()
  })

  async function renderIntl(node: ReactNode, locale: 'en' | 'zh-CN' = 'en') {
    ctx.locale = locale
    await act(async () => {
      root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' }, node))
    })
    await flushUi()
  }

  it('keeps exact 8 === 8 parity across home/summary, inquiries?status=unreplied, SSR loadHomeSummaryQueues, client filter/fallback, and mounted filtered-queue DOM', async () => {
    const expectedIncludedBuyers = [
      'Unreplied New Buyer 1',
      'Unreplied New Buyer 2',
      'Unreplied New Buyer 3',
      'Unreplied New Buyer 4',
      'Unreplied New Buyer 5',
      'Unreplied InProgress Buyer 1',
      'Unreplied InProgress Buyer 2',
      'Unreplied InProgress Buyer 3',
    ]
    const expectedExcludedBuyers = [
      'Replied InProgress Buyer 1',
      'Replied InProgress Buyer 2',
      'Replied New Buyer 1',
      'Spam Unreplied Buyer 1',
      'Quarantined Unreplied Buyer 2',
      'Quoted Buyer 1',
      'Synthetic Test Buyer 1',
      'Foreign Tenant Buyer 1',
    ]

    // 1. Real GET /api/merchant/home/summary counts exact 8 unreplied inquiries (5 NEW + 3 IN_PROGRESS unreplied)
    const summaryRes = await getHomeSummary(new Request('https://admin.example.test/api/merchant/home/summary'))
    expect(summaryRes.status).toBe(200)
    const summaryPayload = (await summaryRes.json()) as {
      todos: { unrepliedInquiries: number | null }
    }
    expect(summaryPayload.todos.unrepliedInquiries).toBe(8)

    // 2. Real GET /api/merchant/inquiries?status=unreplied returns exact 8 items and matched === 8 (while total non-test rows in workspace is 14)
    const queueRes = await getMerchantInquiries(new Request('https://admin.example.test/api/merchant/inquiries?status=unreplied'))
    expect(queueRes.status).toBe(200)
    const queuePayload = (await queueRes.json()) as {
      total: number
      matched: number
      counts?: { unreplied: number; last7Days: number }
      items: Array<{
        id: string
        buyerName: string | null
        status: string
        unreplied?: boolean
        firstRepliedAtIso?: string | null
      }>
    }
    expect(queuePayload.total).toBe(14)
    expect(queuePayload.counts?.unreplied).toBe(8)
    expect(queuePayload.matched).toBe(8)
    expect(queuePayload.items).toHaveLength(8)
    expect(queuePayload.items.map((item) => item.buyerName)).toEqual(expectedIncludedBuyers)
    for (const item of queuePayload.items) {
      expect(['NEW', 'IN_PROGRESS']).toContain(item.status)
      expect(item.unreplied).toBe(true)
      expect(item.firstRepliedAtIso).toBeNull()
    }

    // 3. Client parseFilteredQueueItemsFromPayload & resolveFallbackTodoFromHttp preserve all 8 items (including IN_PROGRESS) and do NOT jump to total (14)
    const parsedClientQueue = parseFilteredQueueItemsFromPayload('unrepliedInquiries', queuePayload)
    expect(parsedClientQueue).toHaveLength(8)
    expect(parsedClientQueue.map((item) => item.title)).toEqual(expectedIncludedBuyers)

    const unrepliedDesc = HOME_TODO_DESCRIPTORS.find((d) => d.key === 'unrepliedInquiries')
    expect(unrepliedDesc).toBeDefined()
    if (!unrepliedDesc) throw new Error('Missing unrepliedInquiries descriptor')
    const fallbackCell = resolveFallbackTodoFromHttp(unrepliedDesc, 200, queuePayload)
    expect(fallbackCell).toMatchObject({ status: 'ready', count: 8 })

    // 4. Real SSR loadHomeSummaryQueues preloads exact 8 unreplied items
    const preloadedQueues = await loadHomeSummaryQueues({ tenantId: TENANT_A, userId: OWNER_A })
    expect(preloadedQueues?.unrepliedInquiries).toHaveLength(8)
    expect(preloadedQueues?.unrepliedInquiries?.map((item) => item.title)).toEqual(expectedIncludedBuyers)

    // 5. Mount HomeSummaryWorkbench against real route handlers, click unrepliedInquiries card, verify card badge stays '8' and queue renders exact 8 rows
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, 'https://admin.example.test')
        if (url.pathname === '/api/merchant/home/summary') {
          return getHomeSummary(new Request(url.toString()))
        }
        if (url.pathname === '/api/merchant/inquiries') {
          return getMerchantInquiries(new Request(url.toString()))
        }
        return Response.json({ items: [] })
      }),
    )

    const scope = buildHomeWorkspaceScope({ rawTenantId: TENANT_A, rawUserId: OWNER_A })
    await renderIntl(h(HomeSummaryWorkbench, { locale: 'en', workspaceScope: scope, autoFetch: true }), 'en')

    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('8')

    const unrepliedCardLink = host.querySelector<HTMLAnchorElement>('a[data-todo-link="unrepliedInquiries"]')
    expect(unrepliedCardLink).not.toBeNull()
    await act(async () => {
      unrepliedCardLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
    })
    await flushUi()

    // Card badge must remain '8' (must NOT jump to 14 from root.total!) and match the 8 rendered rows
    expect(host.querySelector('[data-todo-count="unrepliedInquiries"]')?.textContent?.trim()).toBe('8')
    const queueSection = host.querySelector<HTMLElement>('[data-section="filtered-queue"]')
    expect(queueSection).not.toBeNull()
    expect(queueSection?.getAttribute('data-active-queue')).toBe('unrepliedInquiries')
    const queueRows = queueSection?.querySelectorAll('[data-filtered-queue-item]') ?? []
    expect(queueRows).toHaveLength(8)

    const queueText = queueSection?.textContent ?? ''
    for (const buyer of expectedIncludedBuyers) {
      expect(queueText).toContain(buyer)
    }
    for (const excluded of expectedExcludedBuyers) {
      expect(queueText).not.toContain(excluded)
    }
    expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

    // 6. SSR /inquiries?status=unreplied ("Open in workspace") pre-filters initialInbox to exact 8 unreplied inquiries, while plain /inquiries loads all 14
    const filteredInquiriesTree = await InquiriesPage({ searchParams: Promise.resolve({ status: 'unreplied' }) })
    const filteredInbox = findComponentProps(filteredInquiriesTree, SalesInquiriesDesktop)?.initialInbox as InitialSalesInboxPayload | null
    expect(filteredInbox?.matched).toBe(8)
    expect(filteredInbox?.items).toHaveLength(8)
    expect(filteredInbox?.items.map((item) => item.buyerName)).toEqual(expectedIncludedBuyers)

    const plainInquiriesTree = await InquiriesPage({ searchParams: Promise.resolve({}) })
    const plainInbox = findComponentProps(plainInquiriesTree, SalesInquiriesDesktop)?.initialInbox as InitialSalesInboxPayload | null
    expect(plainInbox?.matched).toBe(14)
    expect(plainInbox?.items).toHaveLength(14)
  })
})
