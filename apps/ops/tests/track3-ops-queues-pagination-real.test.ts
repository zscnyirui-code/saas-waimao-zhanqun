// @vitest-environment happy-dom
import { randomBytes } from 'node:crypto'
import { act, createElement as h, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET as getOpsQueues } from '../src/app/api/ops/queues/route'
import OpsHome from '../src/app/page'
import en from '../src/components/messages/en.json'
import { FiveQueuesPanel } from '../src/components/queues/five-queues-panel'
import { createOpsTicketRecord } from '../src/components/queues/queues-tickets-model'
import type { OpsQueuePagePayload } from '../src/components/workbench/ops-live-client'
import { OverviewWorkbench } from '../src/components/workbench/overview-tenants'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const ORIGIN = 'https://ops.residential-agent.com'
const ADMIN_STAFF_ID = 'e9000000-0000-4000-8000-000000000901'
const QA_REVIEWER_ID = 'e9000000-0000-4000-8000-000000000902'
const SECRET = randomBytes(32).toString('hex')

const { dbMock, cookieToken, localeState } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  cookieToken: { value: '' },
  localeState: { value: 'en' },
}))

vi.mock('@/server/db', () => ({
  getOpsDb: dbMock,
  hasConfiguredOpsDatabase: () => true,
}))

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (name === OPS_SESSION_COOKIE && cookieToken.value ? { name, value: cookieToken.value } : undefined),
  }),
  headers: async () => new Headers(),
}))

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}))

vi.mock('next-intl/server', () => ({
  getLocale: async () => localeState.value,
  getTranslations: async () => (key: string) => key,
}))

vi.mock('@/components/language-switcher', () => ({
  LanguageSwitcher: () => null,
}))

let fixture: TestDb
let adminToken = ''
let qaReviewerToken = ''
let tenantA = ''
let tenantB = ''
let orderedOpenTicketIds: string[] = []
let tenantAOpenTicketIds: string[] = []
let kybOpenId = ''

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('OPS_QA_READONLY_SESSION_ENABLED', '1')
  vi.stubEnv('OPS_QA_READONLY_EMAIL', 'qa-queue-reader@example.test')

  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fixture.appDriver, 'ops'))

  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')

    await tx.query(
      `INSERT INTO user_account (id, email, display_name, email_verified_at)
       VALUES ($1::uuid, 'ops-queue-admin@example.test', 'Queue Admin', now()),
              ($2::uuid, 'qa-queue-reader@example.test', 'QA Queue Reader', now())`,
      [ADMIN_STAFF_ID, QA_REVIEWER_ID],
    )
    await tx.query("SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'Seed queue pagination test', true)", [ADMIN_STAFF_ID])
    await tx.query(
      `INSERT INTO staff_account (user_id, role)
       VALUES ($1::uuid, 'PLATFORM_ADMIN'),
              ($2::uuid, 'REVIEWER')`,
      [ADMIN_STAFF_ID, QA_REVIEWER_ID],
    )

    const tRes = await tx.query<{ id: string; slug: string }>(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('queue-page-alpha', 'Queue Page Alpha Sdn Bhd', '队列分页甲', 'MY', 'lighting', '1.0', 'ACTIVE'),
              ('queue-page-beta', 'Queue Page Beta Sdn Bhd', '队列分页乙', 'MY', 'lighting', '1.0', 'ACTIVE')
       RETURNING id::text AS id, slug`,
    )
    tenantA = tRes.rows.find((r) => r.slug === 'queue-page-alpha')?.id ?? ''
    tenantB = tRes.rows.find((r) => r.slug === 'queue-page-beta')?.id ?? ''

    // Seed 1 open KYB case on tenantA
    const kybRes = await tx.query<{ id: string }>(
      `INSERT INTO kyb_case (
         tenant_id, legal_name, registration_country, registration_no, legal_representative, registered_address, status, submitted_at
       )
       VALUES ($1::uuid, 'Queue Page Alpha Sdn Bhd', 'MY', 'SSM-990011', 'Lim Wei', 'Jalan Tun Razak, Kuala Lumpur', 'IN_REVIEW', '2026-12-20T01:00:00Z')
       RETURNING id::text AS id`,
      [tenantA],
    )
    kybOpenId = kybRes.rows[0]?.id ?? ''

    // Seed 25 open support tickets (22 for tenantA, 3 for tenantB), with identical timestamps on items 19-21 to verify deterministic (created_at ASC, id ASC) tie-breaking
    const insertedTickets: Array<{ id: string; tenantId: string; tsMs: number }> = []
    const baseMs = Date.parse('2026-12-20T02:00:00.000Z')
    for (let i = 0; i < 25; i += 1) {
      const targetTenant = i < 22 ? tenantA : tenantB
      const sameTimestampGroup = i >= 18 && i <= 21
      const tsIso = new Date(sameTimestampGroup ? baseMs + 18 * 60_000 : baseMs + i * 60_000).toISOString()
      const res = await tx.query<{ id: string }>(
        `INSERT INTO ticket (tenant_id, category, priority, status, subject, source, created_at, updated_at)
         VALUES ($1::uuid, 'DOMAIN', 'NORMAL', 'OPEN', $2, 'STAFF', $3::timestamptz, $3::timestamptz)
         RETURNING id::text AS id`,
        [targetTenant, `Support Queue Item ${String(i + 1).padStart(2, '0')}`, tsIso],
      )
      if (i % 3 === 0) {
        await tx.query("UPDATE ticket SET status = 'WAITING_CUSTOMER' WHERE id = $1::uuid", [res.rows[0]?.id])
      }
      insertedTickets.push({ id: res.rows[0]?.id ?? '', tenantId: targetTenant, tsMs: Date.parse(tsIso) })
    }

    // Seed 2 terminal tickets (RESOLVED and CLOSED) that must never appear in open queue counts or pages
    const term1 = await tx.query<{ id: string }>(
      `INSERT INTO ticket (tenant_id, category, priority, status, subject, source, created_at)
       VALUES ($1::uuid, 'GENERAL', 'LOW', 'OPEN', 'Resolved ticket excluded', 'STAFF', '2026-12-19T01:00:00Z') RETURNING id::text AS id`,
      [tenantA],
    )
    await tx.query("UPDATE ticket SET status = 'RESOLVED', resolved_at = now() WHERE id = $1::uuid", [term1.rows[0]?.id])
    const term2 = await tx.query<{ id: string }>(
      `INSERT INTO ticket (tenant_id, category, priority, status, subject, source, created_at)
       VALUES ($1::uuid, 'GENERAL', 'LOW', 'OPEN', 'Closed ticket excluded', 'STAFF', '2026-12-19T02:00:00Z') RETURNING id::text AS id`,
      [tenantA],
    )
    await tx.query("UPDATE ticket SET status = 'CLOSED', resolved_at = now(), closed_at = now() WHERE id = $1::uuid", [term2.rows[0]?.id])

    insertedTickets.sort((a, b) => (a.tsMs !== b.tsMs ? a.tsMs - b.tsMs : a.id.localeCompare(b.id)))
    orderedOpenTicketIds = insertedTickets.map((t) => t.id)
    tenantAOpenTicketIds = insertedTickets.filter((t) => t.tenantId === tenantA).map((t) => t.id)

    // Seed 23 open abuse reports + 1 dismissed report
    for (let i = 0; i < 23; i += 1) {
      const tsIso = new Date(baseMs + i * 60_000).toISOString()
      await tx.query(
        `INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key, status, received_at)
         VALUES ($1::uuid, 'SITE_FOOTER', 'FRAUD', $2, 'Reported storefront listing check', $3, 'NEW', $4::timestamptz)`,
        [i < 21 ? tenantA : tenantB, `https://storefront.residential-agent.com/item-${i + 1}`, `abuse-ref-${String(i + 1).padStart(3, '0')}`, tsIso],
      )
    }
    const closedAbuse = await tx.query<{ id: string }>(
      `INSERT INTO abuse_report (tenant_id, source, category, target_url, description, dedupe_key, status, received_at)
       VALUES ($1::uuid, 'SITE_FOOTER', 'OTHER', 'https://storefront.residential-agent.com/closed', 'Dismissed item', 'abuse-closed-001', 'NEW', now())
       RETURNING id::text AS id`,
      [tenantA],
    )
    await tx.query(
      "UPDATE abuse_report SET status = 'DISMISSED', resolution_note = 'Verified benign', resolved_by = $2::uuid, resolved_at = now() WHERE id = $1::uuid",
      [closedAbuse.rows[0]?.id, ADMIN_STAFF_ID],
    )

    // Seed 22 open DSAR requests + 1 completed request
    for (let i = 0; i < 22; i += 1) {
      const tsIso = new Date(baseMs + i * 60_000).toISOString()
      const dueIso = new Date(baseMs + (i + 30 * 24 * 60) * 60_000).toISOString()
      await tx.query(
        `INSERT INTO data_subject_request (tenant_id, request_type, subject_kind, jurisdiction, requester_email, status, received_at, due_at)
         VALUES ($1::uuid, 'ACCESS', 'BUYER', 'MY', $2, 'RECEIVED', $3::timestamptz, $4::timestamptz)`,
        [i < 20 ? tenantA : tenantB, `requester${i + 1}@buyer.example`, tsIso, dueIso],
      )
    }
  })

  vi.stubEnv('OPS_QA_READONLY_TENANT_IDS', tenantA)

  const nowSec = Math.floor(Date.now() / 1000)
  adminToken = await signOpsSession(
    {
      staffId: ADMIN_STAFF_ID,
      email: 'ops-queue-admin@example.test',
      role: 'OPS_SUPER_ADMIN',
      mfaVerified: true,
      iat: nowSec,
      exp: nowSec + 3600,
    },
    SECRET,
  )
  const qaSessionId = await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("SELECT set_config('app.staff_id', $1, true), set_config('app.access_reason', 'Seed QA session row', true)", [QA_REVIEWER_ID])
    const sRes = await tx.query<{ id: string }>(
      `INSERT INTO session (user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
       VALUES ($1::uuid, 'OPS', sha256(gen_random_uuid()::text::bytea), 'EMAIL_CODE', now(), now() + interval '15 minutes', now() + interval '15 minutes')
       RETURNING id::text AS id`,
      [QA_REVIEWER_ID],
    )
    return sRes.rows[0]?.id ?? ''
  })
  qaReviewerToken = await signOpsSession(
    {
      staffId: QA_REVIEWER_ID,
      email: 'qa-queue-reader@example.test',
      role: 'OPS_READONLY',
      staffRole: 'REVIEWER',
      sessionId: qaSessionId,
      qaTenantIds: [tenantA],
      mfaVerified: true,
      iat: nowSec,
      exp: nowSec + 900,
    },
    SECRET,
  )
}, 180_000)

afterAll(async () => {
  await fixture?.close()
  vi.unstubAllEnvs()
})

beforeEach(() => {
  cookieToken.value = adminToken
  localeState.value = 'en'
})

describe('OPS-QUEUES-PAGINATION-REAL · PostgreSQL five-queue pagination API, SSR, and interactive controls', () => {
  it('enforces authentication and validates queue, page, pageSize, and cursor inputs on GET /api/ops/queues', async () => {
    cookieToken.value = ''
    const unauth = await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?queue=billing-dispute`))
    expect(unauth.status).toBe(401)

    cookieToken.value = adminToken
    for (const badQuery of [
      '',
      'queue=unknown_queue',
      'queue=billing-dispute&page=0',
      'queue=billing-dispute&page=-1',
      'queue=billing-dispute&pageSize=0',
      'queue=billing-dispute&pageSize=101',
      'queue=billing-dispute&cursor=not-a-valid-cursor',
    ]) {
      const res = await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?${badQuery}`))
      expect(res.status, `expected 400 for query: ${badQuery}`).toBe(400)
    }
  })

  it('paginates support tickets, abuse reports, DSAR requests, and KYB cases beyond 20 rows via both page/pageSize and cursor without overlap or truncation', async () => {
    const p1Res = await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?queue=billing-dispute&page=1&pageSize=20`))
    expect(p1Res.status).toBe(200)
    expect(p1Res.headers.get('cache-control')).toBe('private, no-store')
    const p1 = (await p1Res.json()) as OpsQueuePagePayload
    expect(p1.queue).toBe('billing-dispute')
    expect(p1.panelQueue).toBe('merchant_support')
    expect(p1.totalCount).toBe(25)
    expect(p1.page).toBe(1)
    expect(p1.pageSize).toBe(20)
    expect(p1.totalPages).toBe(2)
    expect(p1.hasPrevious).toBe(false)
    expect(p1.hasMore).toBe(true)
    expect(p1.items).toHaveLength(20)
    expect(typeof p1.nextCursor).toBe('string')
    expect(p1.items[0]?.href).toContain('/tickets/')

    // Page 2 using FiveQueues alias `merchant_support`
    const p2Res = await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?queue=merchant_support&page=2&pageSize=20`))
    expect(p2Res.status).toBe(200)
    const p2 = (await p2Res.json()) as OpsQueuePagePayload
    expect(p2.queue).toBe('billing-dispute')
    expect(p2.totalCount).toBe(25)
    expect(p2.page).toBe(2)
    expect(p2.hasPrevious).toBe(true)
    expect(p2.hasMore).toBe(false)
    expect(p2.nextCursor).toBeNull()
    expect(p2.items).toHaveLength(5)

    const combinedIds = [...p1.items.map((r) => r.id), ...p2.items.map((r) => r.id)]
    expect(combinedIds).toEqual(orderedOpenTicketIds)

    // Cursor pagination from page 1 nextCursor returns the exact same 5 tail items
    const cursorRes = await getOpsQueues(
      new Request(`${ORIGIN}/api/ops/queues?queue=billing-dispute&cursor=${encodeURIComponent(p1.nextCursor ?? '')}&pageSize=20`),
    )
    expect(cursorRes.status).toBe(200)
    const cursorPage = (await cursorRes.json()) as OpsQueuePagePayload
    expect(cursorPage.items.map((r) => r.id)).toEqual(orderedOpenTicketIds.slice(20))
    expect(cursorPage.hasMore).toBe(false)
    expect(cursorPage.nextCursor).toBeNull()

    // Abuse reports queue (>20 open items)
    const abuseP2 = (await (await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?queue=abuse_risk&page=2&pageSize=20`))).json()) as OpsQueuePagePayload
    expect(abuseP2.queue).toBe('trust-safety')
    expect(abuseP2.totalCount).toBe(23)
    expect(abuseP2.items).toHaveLength(3)

    // DSAR queue (>20 open items)
    const dsarP2 = (await (
      await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?queue=privacy_compliance&page=2&pageSize=20`))
    ).json()) as OpsQueuePagePayload
    expect(dsarP2.queue).toBe('compliance-dsar')
    expect(dsarP2.totalCount).toBe(22)
    expect(dsarP2.items).toHaveLength(2)

    // KYB queue
    const kybP1 = (await (await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?queue=kyb&page=1&pageSize=20`))).json()) as OpsQueuePagePayload
    expect(kybP1.totalCount).toBe(1)
    expect(kybP1.items[0]?.id).toBe(kybOpenId)
    expect(kybP1.items[0]?.href).toBe(`/kyb/${kybOpenId}`)
  })

  it('isolates QA read-only sessions strictly to authorized qaTenantIds across queue counts and pages', async () => {
    const prevNodeEnv = process.env.NODE_ENV
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('ACCESS_GATE_PASSWORD', randomBytes(16).toString('hex'))
    try {
      cookieToken.value = qaReviewerToken
      const qaP1Res = await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?queue=billing-dispute&page=1&pageSize=20`))
      expect(qaP1Res.status).toBe(200)
      const qaP1 = (await qaP1Res.json()) as OpsQueuePagePayload
      expect(qaP1.totalCount).toBe(22)
      expect(qaP1.items).toHaveLength(20)

      const qaP2 = (await (await getOpsQueues(new Request(`${ORIGIN}/api/ops/queues?queue=billing-dispute&page=2&pageSize=20`))).json()) as OpsQueuePagePayload
      expect(qaP2.totalCount).toBe(22)
      expect(qaP2.items).toHaveLength(2)
      expect([...qaP1.items.map((r) => r.id), ...qaP2.items.map((r) => r.id)]).toEqual(tenantAOpenTicketIds)
      for (const row of [...qaP1.items, ...qaP2.items]) {
        expect(row.href).not.toContain(tenantB)
      }
    } finally {
      vi.stubEnv('NODE_ENV', prevNodeEnv ?? 'test')
    }
  })

  it('renders SSR page 2 on OpsHome (/?queue=billing-dispute&page=2) with items 21-25 in both English and Chinese', async () => {
    localeState.value = 'en'
    const enHtml = renderToStaticMarkup(
      await OpsHome({
        searchParams: Promise.resolve({ queue: 'billing-dispute', page: '2' }),
      }),
    )
    expect(enHtml).toContain('Showing 21-25 of 25 · Page 2 of 2')
    expect(enHtml).toContain('Support Queue Item 25')
    expect(enHtml).not.toContain('Support Queue Item 01')
    expect(enHtml).not.toMatch(/[\u4e00-\u9fff]/)

    localeState.value = 'zh-CN'
    const zhHtml = renderToStaticMarkup(
      await OpsHome({
        searchParams: Promise.resolve({ queue: 'merchant_support', page: '2' }),
      }),
    )
    expect(zhHtml).toContain('显示第 21-25 条 / 共 25 条 · 第 2 / 2 页')
    expect(zhHtml).toContain('Support Queue Item 25')
  })

  it('supports interactive Next / Previous pagination in OverviewWorkbench and FiveQueuesPanel', async () => {
    const liveData = await loadOpsLiveSectionData('overview')
    const fetcher: typeof fetch = async (input) => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${ORIGIN}${rawUrl}`
      return getOpsQueues(new Request(fullUrl))
    }

    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root: Root = createRoot(host)

    try {
      await act(async () =>
        root.render(
          h(
            StrictMode,
            null,
            h(OverviewWorkbench, {
              wb: en.workbench,
              locale: 'en',
              liveData,
              queuePageFetcher: fetcher,
            }),
          ),
        ),
      )

      // Switch Overview queue to billing-dispute (25 open tickets)
      const ovSupportTab = host.querySelector<HTMLButtonElement>('button[data-ops-queue-tab="billing-dispute"]')
      expect(ovSupportTab).not.toBeNull()
      await act(async () => ovSupportTab?.click())

      const ovPagination = host.querySelector('[data-ops-queue-pagination="billing-dispute"]')
      expect(ovPagination?.textContent).toContain('Showing 1-20 of 25 · Page 1 of 2')
      expect(host.textContent).toContain('Support Queue Item 01')

      const ovPrevBtn = host.querySelector<HTMLButtonElement>('button[data-ops-queue-page-action="prev"]')
      const ovNextBtn = host.querySelector<HTMLButtonElement>('button[data-ops-queue-page-action="next"]')
      expect(ovPrevBtn?.disabled).toBe(true)
      expect(ovNextBtn?.disabled).toBe(false)
      expect(ovNextBtn?.className).toContain('min-h-11')

      await act(async () => {
        ovNextBtn?.click()
      })
      await vi.waitFor(() => {
        expect(host.querySelector('[data-ops-queue-pagination="billing-dispute"]')?.textContent).toContain('Showing 21-25 of 25 · Page 2 of 2')
      })
      expect(host.textContent).toContain('Support Queue Item 25')

      // Switch FiveQueuesPanel to merchant_support and paginate to page 2
      const fqSupportTab = host.querySelector<HTMLButtonElement>('button[data-five-queue-tab="merchant_support"]')
      await act(async () => fqSupportTab?.click())
      expect(host.querySelector('[data-five-queue-pagination="merchant_support"]')?.textContent).toContain('Showing 1-20 of 25 · Page 1 of 2')

      const fqNextBtn = host.querySelector<HTMLButtonElement>('button[data-five-queue-page-action="next"]')
      expect(fqNextBtn?.disabled).toBe(false)
      await act(async () => {
        fqNextBtn?.click()
      })
      await vi.waitFor(() => {
        expect(host.querySelector('[data-five-queue-pagination="merchant_support"]')?.textContent).toContain('Showing 21-25 of 25 · Page 2 of 2')
      })

      const fqPrevBtn = host.querySelector<HTMLButtonElement>('button[data-five-queue-page-action="prev"]')
      expect(fqPrevBtn?.disabled).toBe(false)
      await act(async () => {
        fqPrevBtn?.click()
      })
      await vi.waitFor(() => {
        expect(host.querySelector('[data-five-queue-pagination="merchant_support"]')?.textContent).toContain('Showing 1-20 of 25 · Page 1 of 2')
      })

      // Prop-driven FiveQueuesPanel with 24 items also paginates cleanly
      const propTickets = Array.from({ length: 24 }, (_, idx) =>
        createOpsTicketRecord({
          ticketId: `tkt-prop-${String(idx + 1).padStart(2, '0')}`,
          tenantId: 'tnt-prop',
          queue: 'merchant_support',
          subject: `Prop Ticket ${String(idx + 1).padStart(2, '0')}`,
          createdAt: '2026-12-15T09:30:00+08:00',
        }),
      )
      await act(async () =>
        root.render(
          h(
            StrictMode,
            null,
            h(FiveQueuesPanel, {
              locale: 'en',
              isLiveConnected: true,
              defaultQueue: 'merchant_support',
              items: propTickets,
              nowMs: Date.parse('2026-12-15T10:00:00+08:00'),
            }),
          ),
        ),
      )
      expect(host.querySelector('[data-five-queue-count="merchant_support"]')?.textContent?.trim()).toBe('24')
      expect(host.querySelector('[data-five-queue-pagination="merchant_support"]')?.textContent).toContain('Showing 1-20 of 24 · Page 1 of 2')
      expect(host.textContent).not.toContain('tkt-prop-24')

      await act(async () => host.querySelector<HTMLButtonElement>('button[data-five-queue-page-action="next"]')?.click())
      expect(host.querySelector('[data-five-queue-pagination="merchant_support"]')?.textContent).toContain('Showing 21-24 of 24 · Page 2 of 2')
      expect(host.textContent).toContain('tkt-prop-24')
    } finally {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})
