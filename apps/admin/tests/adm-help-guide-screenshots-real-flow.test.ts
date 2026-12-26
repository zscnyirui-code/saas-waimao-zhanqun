// @vitest-environment happy-dom
// A7-01 "every guide has screenshots": help_article.body_md is Markdown with the screenshots embedded by address (0140).
// A published guide is read through the real route handler, migrations and `admin` database entry, then opened on /help and
// in the page help drawer. Only the session, the cookies and the browser's fetch transport are supplied.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => ({ value: 'en' }) }) }))

import { GET as guides } from '@/app/api/help/guides/route'
import { HelpChangelogSupportWorkbench } from '@/app/help/help-workbench'
import { HelpDrawer } from '@/components/ui/help-drawer'

const uid = (n: number) => `a7640000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, MEMBER, FORMER] = [uid(1), uid(11), uid(12)]
const SHOT = '/help-images/invite-member.png'
const BODY = [
  'Open Settings and choose Team.',
  `![The Team page with the Invite button](${SHOT})`,
  'Never load these:',
  '![outside](//tracker.example/pixel.png)',
  '![script](javascript:alert(1))',
  '<img src="/help-images/raw-html.png" onerror="alert(1)">',
].join('\n\n')

describe('A7-01 guide screenshots', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root

  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, 'acme', 'acme', 'acme', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [TENANT],
      )
      for (const id of [MEMBER, FORMER]) await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
      await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'VIEWER', 'ACTIVE')", [TENANT, MEMBER])
      await tx.query(
        `INSERT INTO help_article (slug, locale, kind, title, body_md, context_keys, status, published_at)
         VALUES ('invite-member', 'en', 'GUIDE', 'Invite a colleague', $1, '{task:account_support}', 'PUBLISHED', now() - interval '1 day')`,
        [BODY],
      )
    })
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  beforeEach(() => {
    ctx.session = { tenantId: TENANT, userId: MEMBER }
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    // The guides request goes to the real handler; the page's other panels are not under test.
    vi.stubGlobal('fetch', async (input: string) =>
      input.startsWith('/api/help/guides')
        ? guides(new Request(`https://admin.neutral-host.test${input}`))
        : Response.json({ code: 'external_unavailable' }, { status: 503 }),
    )
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  })

  const render = (node: ReactNode) =>
    act(async () => root.render(createElement(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }, node)))
  const settle = (check: () => void) => act(async () => vi.waitFor(check, { timeout: 10_000, interval: 20 }))

  function expectOnlyTheScreenshot(guide: HTMLElement) {
    expect(guide.textContent).toContain('Open Settings and choose Team.')
    const images = [...guide.querySelectorAll('img')].map((img) => ({ src: img.getAttribute('src'), alt: img.getAttribute('alt') }))
    expect(images).toEqual([{ src: SHOT, alt: 'The Team page with the Invite button' }])
    expect(guide.textContent).not.toContain(`](${SHOT})`)
    // HTML in a guide stays inert text
    expect(guide.textContent).toContain('<img src="/help-images/raw-html.png"')
  }

  it('shows the screenshot when a guide is opened on /help', async () => {
    await render(createElement(HelpChangelogSupportWorkbench, { locale: 'en' }))
    await settle(() => expect(host.querySelector('[data-guide-toggle="invite-member"]')).not.toBeNull())
    await act(async () => host.querySelector<HTMLButtonElement>('[data-guide-toggle="invite-member"]')?.click())
    const guide = host.querySelector<HTMLElement>('[data-guide-detail="invite-member"]')
    if (!guide) throw new Error('the guide did not open')
    expectOnlyTheScreenshot(guide)
  })

  it('shows the screenshot in the page help drawer', async () => {
    await render(createElement(HelpDrawer, { currentPath: '/settings/tickets', locale: 'en' }))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-help-drawer-trigger]')?.click())
    await settle(() => expect(host.textContent).toContain('Open Settings and choose Team.'))
    const drawer = host.querySelector<HTMLElement>('#adm-help-drawer')
    if (!drawer) throw new Error('the drawer did not open')
    expectOnlyTheScreenshot(drawer)
  })

  it('gives guides to active members only', async () => {
    const read = () => guides(new Request('https://admin.neutral-host.test/api/help/guides?context=task%3Aaccount_support'))
    ctx.session = null
    expect((await read()).status).toBe(401)
    ctx.session = { tenantId: TENANT, userId: FORMER }
    const refused = await read()
    expect([refused.status, await refused.json()]).toEqual([403, { code: 'forbidden' }])
  })
})
