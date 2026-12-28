// @vitest-environment happy-dom
// Batch 33, lane H: what a new merchant sees on home and on the website overview about the next step.
import { resolve } from 'node:path'
import { act, type ComponentType, createElement as h, isValidElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ ...ctx.session }), requireSession: async () => ({ ...ctx.session }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/' }))
vi.mock('next-intl/server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLocale: async () => 'en',
  getTranslations: async () => (key: string) => key,
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/enforcement-notices', () => ({ EnforcementNotices: () => null }))

import { GET as inbox } from '@/app/api/merchant/inquiries/route'
import { POST as saveMarkets } from '@/app/api/onboarding/markets/route'
import { POST as startSession } from '@/app/api/onboarding/session/route'
import InquiriesPage from '@/app/inquiries/page'
import en from '@/app/onboarding/messages/en.json'
import zh from '@/app/onboarding/messages/zh-CN.json'
import { OnboardingMarketsConfirm } from '@/app/onboarding/onboarding-markets-confirm'
import { OnboardingWizard } from '@/app/onboarding/onboarding-wizard'
import HomePage from '@/app/page'
import SiteOverviewPage from '@/app/site/page'
import { loadMaterialGaps } from '@/server/material-gaps'
import { readWizardState } from '@/server/onboarding-wizard'

const uid = (n: number) => `33000000-0000-4000-8000-${String(n).padStart(12, '0')}`
type Shop = { tenantId: string; userId: string }
const shop = (n: number): Shop => ({ tenantId: uid(n), userId: uid(n + 1) })
const SETUP = shop(10)
const DRAFT = shop(20)
const LIVE = shop(30)
const SALES = uid(40)

describe('batch 33: the next step', () => {
  let tdb: TestDb
  const asPlatform = (sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(sql, params)
    })

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    let n = 0
    for (const { tenantId, userId } of [SETUP, DRAFT, LIVE]) {
      n += 1
      await asPlatform(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ($1, $2, 'A Co', '甲', 'CN')`, [tenantId, `b33-${n}`])
      await asPlatform(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'O')`, [userId, `o${n}@b33.test`])
      await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenantId, userId])
      await asPlatform(`INSERT INTO site (tenant_id) VALUES ($1)`, [tenantId])
      await asPlatform(`INSERT INTO product (tenant_id, name_zh, slug, status) VALUES ($1, '灯', 'lamp', 'ACTIVE')`, [tenantId])
    }
    for (const { tenantId } of [DRAFT, LIVE])
      await asPlatform(`INSERT INTO page (tenant_id, site_id, route, page_type) SELECT $1, id, '/about', 'ABOUT' FROM site WHERE tenant_id = $1`, [tenantId])
  }, 180_000)
  afterAll(() => tdb?.close())

  const render = async (page: () => Promise<unknown>, who: Shop) => {
    ctx.session = who
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup((await page()) as never)
    return host
  }

  it('home shows one next step while the site was never published', async () => {
    const setup = await render(HomePage as never, SETUP)
    expect([...setup.querySelectorAll('[data-next-step] a')].map((a) => a.getAttribute('href'))).toEqual(['/onboarding'])
    const draft = await render(HomePage as never, DRAFT)
    const links = [...draft.querySelectorAll('[data-next-step] a')]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/site/releases'])
    expect(links[0]?.textContent).toMatch(/publish/i)
  }, 60_000)

  it('the website overview has a publish button while never published', async () => {
    const draft = await render(SiteOverviewPage as never, DRAFT)
    expect(draft.querySelector('a[data-site-action="publish"]')?.getAttribute('href')).toBe('/site/releases')
  }, 60_000)

  it('the wizard button says that it publishes', () => {
    expect(en.subroutes.preflight).toMatch(/publish/i)
    expect(zh.subroutes.preflight).toContain('发布')
  })

  it('counts a buyer message after my reply apart from unanswered, and lists it', async () => {
    const mine = uid(50)
    const theirs = uid(51)
    await asPlatform(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 's@b33.test', 'S')`, [SALES])
    await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [LIVE.tenantId, SALES])
    await asPlatform('UPDATE tenant SET sales_sees_own_inquiries_only = true WHERE id = $1', [LIVE.tenantId])
    for (const [id, name, assignee] of [
      [mine, 'Mine Again', SALES],
      [theirs, 'Theirs Again', LIVE.userId],
      [uid(52), 'Silent', SALES],
    ]) {
      await asPlatform(
        `INSERT INTO inquiry (id, tenant_id, channel, message, buyer_name, buyer_email, status, assignee_id, first_replied_at)
         VALUES ($1, $2, 'EMAIL', 'm', $3, 'b@buyer.test', 'IN_PROGRESS', $4, now() - interval '2 days')`,
        [id, LIVE.tenantId, name, assignee],
      )
      if (name !== 'Silent')
        await asPlatform(
          `INSERT INTO inbound_message (tenant_id, inquiry_id, from_email, subject, body_text, provider_email_id, received_at)
           VALUES ($1, $2, 'b@buyer.test', 's', 'second', $3, now() - interval '1 hour')`,
          [LIVE.tenantId, id, `<${name}@b33>`],
        )
    }

    for (const [userId, names] of [
      [LIVE.userId, ['Mine Again', 'Theirs Again']],
      [SALES, ['Mine Again']],
    ] as const) {
      const who = { tenantId: LIVE.tenantId, userId }
      const home = await render(HomePage as never, who)
      const link = home.querySelector('a[data-todo="new-messages"]')
      expect(link?.getAttribute('href')).toBe('/inquiries?status=new-messages')
      expect(link?.textContent).toContain('New buyer messages')
      expect(link?.textContent).toContain(String(names.length))
      const listed = await (await inbox(new Request('http://admin.test/api/merchant/inquiries?newMessages=1'))).json()
      const items = (listed.data ?? listed).items as { buyerName: string }[]
      expect(items.map((i) => i.buyerName).sort()).toEqual([...names])
      const tree = await InquiriesPage({ searchParams: Promise.resolve({ status: 'new-messages' }) })
      const narrowed: unknown[] = []
      const walk = (node: unknown) => {
        if (Array.isArray(node)) return node.forEach(walk)
        if (!isValidElement<{ initialUnanswered?: unknown; children?: unknown }>(node)) return
        if (node.props.initialUnanswered !== undefined) narrowed.push(node.props.initialUnanswered)
        walk(node.props.children)
      }
      walk(tree)
      expect(narrowed).toEqual(['new-messages', 'new-messages'])
    }
    // a member who may not open inquiries gets no line either
    const editor = uid(53)
    await asPlatform(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'e@b33.test', 'E')`, [editor])
    await asPlatform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'EDITOR', 'ACTIVE')`, [LIVE.tenantId, editor])
    const editorHome = await render(HomePage as never, { tenantId: LIVE.tenantId, userId: editor } as never)
    expect(editorHome.querySelector('[data-todo="new-messages"]')).toBeNull()
    // nothing new: no line
    const quiet = await render(HomePage as never, DRAFT)
    expect(quiet.querySelector('[data-todo="new-messages"]')).toBeNull()
    expect((await render(HomePage as never, LIVE)).querySelector('[data-next-step]')).toBeTruthy()
  }, 90_000)

  it('stops asking for certificates once a certificate claim is confirmed with evidence', async () => {
    const who = DRAFT
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await loadMaterialGaps(db, who as never)).toContain('certificates')
    const [file, fact] = [uid(60), uid(61)]
    await asPlatform(
      `INSERT INTO source_file (id, tenant_id, kind, file_name, mime_type, size_bytes, storage_key, sha256, scan_status)
       VALUES ($1, $2, 'DOCUMENT', 'ce.pdf', 'application/pdf', 10, $3, $4, 'CLEAN')`,
      [file, who.tenantId, `t/${who.tenantId}/ce.pdf`, 'a'.repeat(64)],
    )
    await asPlatform(
      `INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin, risk_level)
       VALUES ($1, $2, 'COMPANY', 'x_ce', '{"text":"CE"}', 'OWNER_INPUT', 'HIGH')`,
      [fact, who.tenantId],
    )
    await asPlatform(
      `INSERT INTO fact_evidence (tenant_id, fact_id, kind, source_file_id, check_status, check_result, checked_at) VALUES ($1, $2, 'OTHER', $3, 'PASSED', '{}', now())`,
      [who.tenantId, fact, file],
    )
    // a draft claim is not an answer
    expect(await loadMaterialGaps(db, who as never)).toContain('certificates')
    await db.asTenant({ ...who, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE fact SET status = 'CONFIRMED', confirmed_by = $2, confirmed_at = now() WHERE id = $1`, [fact, who.userId])
    })
    expect(await loadMaterialGaps(db, who as never)).not.toContain('certificates')
  }, 60_000)

  it('the second button on /join says it signs in, beside the one that signs up', async () => {
    // a computed path keeps the website's own "@/" alias out of this app's type check
    const path = resolve(import.meta.dirname, '../../www/src/components/join-funnel.tsx')
    const { JoinFunnel } = (await import(/* @vite-ignore */ path)) as { JoinFunnel: ComponentType<Record<string, unknown>> }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(h(JoinFunnel, { locale: 'en', adminUrl: 'https://admin.example.test', enableLiveSignup: true })))
    for (const [id, value] of [
      ['join-company', 'Sample Lighting Co.'],
      ['join-email', 'owner@example.invalid'],
    ]) {
      const input = host.querySelector<HTMLInputElement>(`#${id}`)
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
        input?.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await act(async () => host.querySelector<HTMLButtonElement>('button[type=submit]')?.click())
    expect(host.querySelector('a[data-action="open-live-signup"]')?.getAttribute('href')).toContain('/signup')
    const other = host.querySelector('a[data-action="continue-to-console"]')
    expect(other?.getAttribute('href')).toContain('/login')
    expect(other?.textContent).toContain('Sign in')
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }, 60_000)

  it('saving markets reads the progress record itself, without the start button first', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    ctx.session = SETUP
    const called: string[] = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      called.push(`${init?.method} ${url}`)
      const headers = { origin: 'http://admin.test', 'content-type': 'application/json' }
      const request = new Request(`http://admin.test${url}`, { method: init?.method, body: init?.body })
      // happy-dom drops Origin from a Request's own headers
      Object.defineProperty(request, 'headers', { value: new Headers(headers) })
      return url === '/api/onboarding/session' ? startSession(request) : saveMarkets(request)
    })
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(h(OnboardingMarketsConfirm, { locale: 'en', onContinue: () => {} })))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-onboarding-markets-action="save"]')?.click())
    // the industry is not confirmed yet: the answer says that, not "press Start first"
    await vi.waitFor(() => expect(host.querySelector('[data-onboarding-markets-alert]')).toBeTruthy(), 10_000)
    expect(called).toEqual(['POST /api/onboarding/session', 'POST /api/onboarding/markets'])
    expect(host.querySelector('[data-onboarding-markets-alert]')?.getAttribute('data-onboarding-markets-alert')).toBe('conflict')
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }, 60_000)

  it('Next on step 1 saves the changed markets first, and stays when they cannot be saved', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const session = { id: uid(70), status: 'IN_PROGRESS', currentStep: 'MARKETS', completedSteps: ['INDUSTRY'] }
    const posted: unknown[] = []
    let works = false
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url !== '/api/onboarding/markets' || init?.method !== 'POST') return Response.json({ code: 'not_found' }, { status: 404 })
      const body = JSON.parse(String(init.body))
      posted.push(body)
      if (!works) return Response.json({ code: 'external_unavailable' }, { status: 503 })
      const { sessionId, ...saved } = body
      return Response.json({
        changed: true,
        session: { ...session, ...saved, id: sessionId, currentStep: 'MATERIALS', completedSteps: ['INDUSTRY', 'MARKETS'] },
      })
    })
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    ctx.session = SETUP
    const saved = { ...(await readWizardState(createEntryDb(tdb.appDriver, 'admin'), SETUP as never)), session, industrySaved: true }
    await act(async () => root.render(h(OnboardingWizard, { locale: 'en', saved: saved as never })))
    const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)?.click())
    await click('[data-onboarding-market-code="VN"]')
    await click('[data-onboarding-action="next"]')
    expect(posted).toHaveLength(1)
    expect(host.querySelector('[data-onboarding-step="industry"]')).toBeTruthy()
    expect(host.querySelector('[data-onboarding-markets-alert]')).toBeTruthy()
    expect(host.querySelector<HTMLInputElement>('[data-onboarding-market-code="VN"]')?.checked).toBe(true)
    works = true
    await click('[data-onboarding-action="next"]')
    await vi.waitFor(() => expect(host.querySelector('[data-onboarding-step="upload"]')).toBeTruthy())
    expect((posted[1] as { targetMarkets: string[] }).targetMarkets).toContain('VN')
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }, 60_000)
})
