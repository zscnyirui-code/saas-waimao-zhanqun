// @vitest-environment happy-dom
// UB3 Wave 3 Lane 4 regression suite:
// - D-19: page views undercounted across /analytics (readOverviewFigures), /analytics/performance & /analytics/weekly (readDailyPageviews), and /api/analytics/traffic-sources
// - D-83: weekly report recipient form & API accept human-readable team member selection / workspace email without requiring raw 36-char UUIDs
// - D-59: /automation/approvals accurately scopes the automation pause / kill-switch without overpromising to halt inquiry alerts, weekly digests, manual actions, or already-dispatched messages
// - D-84: /dashboard-summary summary cards agree with underlying filtered queues and clicking any summary card opens its promised pre-filtered list

import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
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
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async () => (key: string) => key,
}))

import weeklyEn from '@/app/analytics/weekly/messages.en.json'
import weeklyZh from '@/app/analytics/weekly/messages.zh-CN.json'
import WeeklyAnalyticsPage from '@/app/analytics/weekly/page'
import { WeeklyAnalyticsWorkbench } from '@/app/analytics/weekly/weekly-analytics-workbench'
import { GET as getTrafficSources } from '@/app/api/analytics/traffic-sources/route'
import { GET as getWeeklyCandidates } from '@/app/api/reports/weekly/candidates/route'
import { GET as getWeeklyRecipients, POST as postWeeklyRecipient } from '@/app/api/reports/weekly/recipients/route'
import { AutomationApprovalsWorkbench } from '@/app/automation/approvals/automation-approvals-workbench'
import approvalsEn from '@/app/automation/approvals/messages.en.json'
import approvalsZh from '@/app/automation/approvals/messages.zh-CN.json'
import { buildHomeWorkspaceScope, HOME_TODO_DESCRIPTORS, resolveFallbackTodoFromHttp } from '@/app/dashboard-summary/home-summary-model'
import { HomeSummaryWorkbench } from '@/app/dashboard-summary/home-summary-workbench'
import summaryEn from '@/app/dashboard-summary/messages.en.json'
import summaryZh from '@/app/dashboard-summary/messages.zh-CN.json'
import { readDailyPageviews, readOverviewFigures } from '@/server/analytics-measurements'

const RAW_UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const TENANT_A = 'c4190001-0000-4000-8000-000000000001'
const TENANT_B = 'c4190001-0000-4000-8000-000000000002'
const OWNER_A = 'c4190002-0000-4000-8000-000000000001'
const ADMIN_A = 'c4190002-0000-4000-8000-000000000002'
const SALES_A = 'c4190002-0000-4000-8000-000000000003'
const OWNER_B = 'c4190002-0000-4000-8000-000000000004'

function setControlValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushUi(cycles = 5) {
  for (let i = 0; i < cycles; i += 1) {
    await act(async () => {
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

describe('UB3 Wave 3 Lane 4 (D-19, D-83, D-59, D-84)', () => {
  let fx: TestDb
  let host: HTMLDivElement
  let root: Root

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://ub3-lane4-test')
    fx = await createTestDb({ files: loadMigrations() })
    ctx.getDb.mockResolvedValue(createEntryDb(fx.appDriver, 'admin'))

    await fx.admin.exec(`
      SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date - 30);
      SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date - 5);
      SELECT analytics_event_create_partition((now() AT TIME ZONE 'UTC')::date);
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${TENANT_A}', 'ub3-lane4-a', 'Acme Lighting', '艾克米照明', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${TENANT_B}', 'ub3-lane4-b', 'Other Co', '其他公司', 'MY', 'lighting', '1.0', 'ACTIVE');
      INSERT INTO user_account (id, email, display_name) VALUES
        ('${OWNER_A}', 'owner@acme.test', 'Olivia Owner'),
        ('${ADMIN_A}', 'admin@acme.test', 'Alex Admin'),
        ('${SALES_A}', 'alice.sales@acme.test', 'Alice Chen'),
        ('${OWNER_B}', 'owner@other.test', 'Bob Foreign');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${TENANT_A}', '${OWNER_A}', 'OWNER', 'ACTIVE'),
        ('${TENANT_A}', '${ADMIN_A}', 'ADMIN', 'ACTIVE'),
        ('${TENANT_A}', '${SALES_A}', 'SALES', 'ACTIVE'),
        ('${TENANT_B}', '${OWNER_B}', 'OWNER', 'ACTIVE');

      -- Rolled-up historical day (5 UTC days ago): 45 pageviews in analytics_daily (raw events already archived)
      INSERT INTO analytics_daily (tenant_id, day, metric, dimension, dimension_value, value) VALUES
        ('${TENANT_A}', (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 5, 'PAGEVIEWS', 'TOTAL', '', 45),
        ('${TENANT_A}', (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 5, 'PAGEVIEWS', 'CHANNEL', 'ORGANIC_SEARCH', 45),
        ('${TENANT_B}', (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 5, 'PAGEVIEWS', 'TOTAL', '', 99);

      -- Boundary UTC day (30 complete UTC days ago at 00:05 UTC, included in TrafficSources 30d window): 12 live events
      INSERT INTO analytics_event (tenant_id, occurred_at, event_type, channel, visitor_hash, page_path)
      SELECT '${TENANT_A}', (((CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date - 30)::timestamp + interval '5 minutes') AT TIME ZONE 'UTC',
             'PAGE_VIEW', 'DIRECT', repeat('a', 64), '/'
        FROM generate_series(1, 12);

      -- Live unrolled today: 8 pageviews
      INSERT INTO analytics_event (tenant_id, occurred_at, event_type, channel, visitor_hash, page_path)
      SELECT '${TENANT_A}', now() - interval '2 minutes', 'PAGE_VIEW', 'DIRECT', repeat('b', 64), '/products'
        FROM generate_series(1, 8);
      RESET ROLE;
    `)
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

  describe('D-19: page views merge rolled-up analytics_daily and live analytics_event across overview, daily series, weekly page, and traffic sources', () => {
    it('counts rolled-up analytics_daily + live analytics_event without double counting or truncating UTC start day', async () => {
      const figures = await readOverviewFigures({ tenantId: TENANT_A, userId: OWNER_A } as never)
      // 7d: 45 (analytics_daily 5d ago) + 8 (live analytics_event today) = 53
      expect(figures['7d'].visits).toBe(53)
      // 30d: 45 (5d ago) + 12 (30d ago at 00:05 UTC) + 8 (today) = 65
      expect(figures['30d'].visits).toBe(65)
      expect(figures['90d'].visits).toBe(65)

      const daily = await readDailyPageviews({ tenantId: TENANT_A, userId: OWNER_A } as never)
      expect(daily).not.toBeNull()
      expect(daily?.map((d) => d.pageviews)).toEqual(['8', '45'])

      const tsRes = await getTrafficSources(new Request('https://admin.example.test/api/analytics/traffic-sources'))
      expect(tsRes.status).toBe(200)
      const tsBody = (await tsRes.json()) as { sources: { channel: string; views: string }[] }
      expect(tsBody.sources).toEqual([
        { channel: 'ORGANIC_SEARCH', views: '45' },
        { channel: 'DIRECT', views: '12' },
      ])

      // /analytics/weekly SSR feeds merged daily pageviews so live + rolled-up visits appear instead of —
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, 'https://admin.example.test')
          if (url.pathname === '/api/analytics/top-products') return Response.json({ products: [] })
          if (url.pathname === '/api/reports/weekly/recipients') return Response.json({ items: [], nextCursor: null })
          if (url.pathname === '/api/reports/weekly/candidates') return getWeeklyCandidates()
          return Response.json({ items: [] })
        }),
      )
      const tree = await WeeklyAnalyticsPage({ searchParams: Promise.resolve({ period: '7d' }) })
      await renderIntl(tree, 'en')
      expect(host.querySelector('[data-weekly-metric="total-pageviews"]')?.textContent?.trim()).toBe('53')
    })
  })

  describe('D-83: weekly report recipients use human-readable team member picker / email without requiring internal UUIDs', () => {
    it('exposes zero UUID prompts in UI copy, allows ADMIN/OWNER candidate lookup, and accepts member selection or email in POST & workbench', async () => {
      for (const copy of [weeklyEn, weeklyZh]) {
        const joined = Object.values(copy.recipients).join(' ')
        expect(joined).not.toMatch(/xxxxxxxx-xxxx|36-character|36 位|UUID/i)
      }

      // ADMIN with member.manage can also load candidates
      ctx.session = { tenantId: TENANT_A, userId: ADMIN_A }
      const candRes = await getWeeklyCandidates()
      expect(candRes.status).toBe(200)
      const candBody = (await candRes.json()) as { items: { userId: string; name: string | null; email: string | null }[] }
      expect(candBody.items.map((c) => c.email)).toEqual(['admin@acme.test', 'alice.sales@acme.test'])

      // POST /api/reports/weekly/recipients accepts human email directly and rejects foreign email with 404
      const makeRecipientPost = (payload: Record<string, unknown>) => {
        const req = new Request('https://admin.example.test/api/reports/weekly/recipients', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        })
        req.headers.set('origin', 'https://admin.example.test')
        return req
      }
      ctx.session = { tenantId: TENANT_A, userId: OWNER_A }
      const foreignPost = await postWeeklyRecipient(makeRecipientPost({ email: 'owner@other.test' }))
      expect(foreignPost.status).toBe(404)

      const emailPost = await postWeeklyRecipient(makeRecipientPost({ email: 'Alice.Sales@acme.test' }))
      expect(emailPost.status).toBe(200)
      expect(await emailPost.json()).toEqual({ changed: true })

      // UI workbench lets merchant add by email/member without exposing raw UUIDs in visible text
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url, 'https://admin.example.test')
          const method = (init?.method ?? 'GET').toUpperCase()
          if (url.pathname === '/api/analytics/pageviews') return Response.json({ items: [] })
          if (url.pathname === '/api/analytics/top-products') return Response.json({ products: [] })
          if (url.pathname === '/api/reports/weekly/candidates') return getWeeklyCandidates()
          if (url.pathname === '/api/reports/weekly/recipients' && method === 'GET') return getWeeklyRecipients(new Request(url.toString()))
          if (url.pathname === '/api/reports/weekly/recipients' && method === 'POST') {
            const req = new Request(url.toString(), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: init?.body,
            })
            req.headers.set('origin', url.origin)
            return postWeeklyRecipient(req)
          }
          throw new Error(`Unexpected ${method} ${url.pathname}`)
        }),
      )

      await renderIntl(
        h(WeeklyAnalyticsWorkbench, {
          locale: 'en',
          initialCandidates: candBody.items,
        }),
        'en',
      )

      const rcModule = host.querySelector<HTMLElement>('[data-weekly-module="weekly-recipients"]')
      expect(rcModule).not.toBeNull()
      expect(rcModule?.textContent).toContain('Alice Chen · alice.sales@acme.test')
      expect(rcModule?.textContent).not.toMatch(RAW_UUID_RE)

      // Add second member by typing their email address directly into the input
      const input = rcModule?.querySelector<HTMLInputElement>('input[data-weekly-field="recipient-user-id"]')
      const form = rcModule?.querySelector<HTMLFormElement>('form[data-weekly-form="add-recipient"]')
      expect(input).not.toBeNull()
      await act(async () => {
        if (input) setControlValue(input, 'admin@acme.test')
        form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })
      await flushUi()

      expect(rcModule?.textContent).toContain('Alex Admin · admin@acme.test')
      expect(rcModule?.textContent).not.toMatch(RAW_UUID_RE)
    })
  })

  describe('D-59: approvals page accurately states what the pause / kill-switch halts without overpromising', () => {
    it('states pause applies only to active autopilot grants and queued automated social tasks, not already-dispatched messages, manual actions, inquiry alerts, or weekly digests', async () => {
      for (const copy of [approvalsEn, approvalsZh]) {
        const text = `${copy.pageSubtitle} ${copy.standbyBanner.description} ${copy.killswitchCallout.badge} ${copy.killswitchCallout.title} ${copy.killswitchCallout.description}`
        expect(text).not.toMatch(/across social posts, inquiry alerts, live-chat bot replies, and weekly digests/i)
        expect(text).not.toMatch(/立即冻结社媒发帖、询盘自动提醒、在线客服机器人与周报推送/)
        expect(text).not.toMatch(/Every external action remains protected by human review and emergency pause/i)
      }
      expect(approvalsEn.killswitchCallout.description).toMatch(/autopilot grants|queued/i)
      expect(approvalsEn.killswitchCallout.description).toMatch(/already-dispatched|manual/i)
      expect(approvalsZh.killswitchCallout.description).toMatch(/不会撤回已发出|手工/)

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify({ approvals: [], runs: [] }), { status: 200 })),
      )
      await renderIntl(h(AutomationApprovalsWorkbench, { locale: 'en' }), 'en')
      const callout = host.querySelector('[data-approvals-killswitch-callout]')
      expect(callout?.textContent).toMatch(/already-dispatched/i)
    })
  })

  describe('D-84: dashboard-summary cards agree with filtered counts and clicking any summary card opens its promised pre-filtered list', () => {
    it('aligns fallback & card labels with due deal follow-ups and opens the matching pre-filtered queue list on card click', async () => {
      // 1. Expiring card label honestly reflects due deal follow-ups rather than grants/certificates/settings
      expect(summaryEn.todos.items.expiring.hint).not.toMatch(/grants, domain certificates, and settings/i)
      expect(summaryZh.todos.items.expiring.hint).not.toMatch(/授权书、域名证书与账户合规设置/)

      // 2. Fallback count parity: factsToConfirm counts pending facts (not all facts), qaFailures counts failed QA releases (not unconnected)
      const getTodoDesc = (key: string) => {
        const found = HOME_TODO_DESCRIPTORS.find((d) => d.key === key)
        if (!found) throw new Error(`Missing descriptor ${key}`)
        return found
      }
      const factsDesc = getTodoDesc('factsToConfirm')
      const qaDesc = getTodoDesc('qaFailures')
      const expiringDesc = getTodoDesc('expiring')

      expect(
        resolveFallbackTodoFromHttp(factsDesc, 200, {
          counts: { pending: 2, confirmed: 9, expired: 1, rejected: 0 },
          items: [
            { id: 'f1', status: 'PENDING', title: 'ISO 9001 Certificate' },
            { id: 'f2', status: 'PENDING', title: 'CE Report 2026' },
            { id: 'f3', status: 'CONFIRMED', title: 'Factory Area' },
          ],
        }),
      ).toMatchObject({ status: 'ready', count: 2 })

      expect(
        resolveFallbackTodoFromHttp(qaDesc, 200, {
          releases: [
            { id: 'r1', status: 'LIVE', qaStatus: 'PASS' },
            { id: 'r2', status: 'QA_FAILED', qaStatus: 'FAIL', summary: 'Broken product CTA link' },
          ],
        }),
      ).toMatchObject({ status: 'ready', count: 1 })

      expect(
        resolveFallbackTodoFromHttp(expiringDesc, 200, [
          { id: 'd1', title: ' Munich LED Project', expectedNextFollowUpOn: '2026-12-20' },
          { id: 'd2', title: 'Jakarta Warehouse Retrofit', expectedNextFollowUpOn: '2026-12-21' },
        ]),
      ).toMatchObject({ status: 'ready', count: 2 })

      // 3. Clicking each summary card opens its promised pre-filtered list with exact count parity and zero UUID leaks
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL) => {
          const url = String(input)
          if (url.includes('/api/merchant/home/summary')) {
            return Response.json({
              todos: {
                unrepliedInquiries: 2,
                factsToConfirm: 1,
                postsToConfirm: 1,
                qaFailures: 1,
                expiring: 1,
              },
              stats: { inquiriesTotal: 2, conversionRate: null, quotesSent: 0, uniqueVisitors: 5 },
            })
          }
          if (url.includes('/api/merchant/inquiries?status=unreplied')) {
            return Response.json({
              items: [
                { id: TENANT_A, status: 'NEW', buyerName: 'Hans Weber', subject: '200W High Bay MOQ', receivedAtIso: '2026-12-26T10:00:00Z' },
                { id: TENANT_B, status: 'NEW', buyerName: 'Siti Rahmah', subject: 'IP66 Floodlight Quote', receivedAtIso: '2026-12-26T11:00:00Z' },
                { id: OWNER_A, status: 'REPLIED', buyerName: 'Already Replied Buyer', subject: 'Old Thread', receivedAtIso: '2026-12-20T10:00:00Z' },
              ],
            })
          }
          if (url.includes('/api/crm/deals/due-followups')) {
            return Response.json([{ id: ADMIN_A, title: 'Munich OEM Deal', expectedNextFollowUpOn: '2026-12-25' }])
          }
          return Response.json({ items: [] })
        }),
      )

      const scope = buildHomeWorkspaceScope({ rawTenantId: TENANT_A, rawUserId: OWNER_A })
      await renderIntl(h(HomeSummaryWorkbench, { locale: 'en', workspaceScope: scope, autoFetch: true }), 'en')

      const unrepliedLink = host.querySelector<HTMLAnchorElement>('a[data-todo-link="unrepliedInquiries"]')
      expect(unrepliedLink).not.toBeNull()
      await act(async () => {
        unrepliedLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
      })
      await flushUi()

      const queueSection = host.querySelector<HTMLElement>('[data-section="filtered-queue"]')
      expect(queueSection).not.toBeNull()
      expect(queueSection?.getAttribute('data-active-queue')).toBe('unrepliedInquiries')
      const queueRows = queueSection?.querySelectorAll('[data-filtered-queue-item]') ?? []
      expect(queueRows.length).toBe(2)
      expect(queueSection?.textContent).toContain('Hans Weber')
      expect(queueSection?.textContent).toContain('Siti Rahmah')
      expect(queueSection?.textContent).not.toContain('Already Replied Buyer')
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)

      // Switch to expiring (due deal follow-ups) card
      const expiringLink = host.querySelector<HTMLAnchorElement>('a[data-todo-link="expiring"]')
      await act(async () => {
        expiringLink?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
      })
      await flushUi()

      expect(host.querySelector('[data-section="filtered-queue"]')?.getAttribute('data-active-queue')).toBe('expiring')
      expect(host.querySelectorAll('[data-filtered-queue-item]').length).toBe(1)
      expect(host.querySelector('[data-section="filtered-queue"]')?.textContent).toContain('Munich OEM Deal')
      expect(host.innerHTML).not.toMatch(RAW_UUID_RE)
    })
  })
})
