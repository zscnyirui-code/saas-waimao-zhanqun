// @vitest-environment happy-dom
// C8-06: without a configured domain target, the setup guide and the event line on /site/domains must not ask for a CNAME record.
import { type EnabledAdminLocale, MESSAGES } from '@platform/i18n'
import { createTranslator, NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({
  session: null as { tenantId: string; userId: string } | null,
  locale: 'en' as 'en' | 'zh-CN',
  getDb: vi.fn(),
}))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
// NS lookup goes to the public network; every domain gets the same provider so the steps are on the page.
vi.mock('@/app/site/domains/dns-provider', () => ({ findDnsProvider: async () => ({ id: null, nameserver: 'ns1.dns.test' }) }))
vi.mock('@/server/session', () => ({
  currentSession: async () => ctx.session,
  requireSession: async () => {
    if (!ctx.session) throw new Error('not signed in')
    return ctx.session
  },
}))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getTranslations: async (namespace?: keyof (typeof MESSAGES)[EnabledAdminLocale]) =>
    createTranslator({ locale: ctx.locale, messages: MESSAGES[ctx.locale], namespace }),
}))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))

import { GET as kybStatus } from '@/app/api/merchant/kyb/status/route'
import { POST as bindDomain, GET as listDomains } from '@/app/api/site/domains/route'

const ORIGIN = 'https://admin.neutral-host.test'
const TARGET = 'shops.residential-agent.com'
const id = (n: number) => `c8060000-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: id(1), userId: id(11) }

let tdb: TestDb
let close: (() => Promise<void>) | null = null

async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
}

/** Happy DOM drops the browser-controlled Origin header, so the incoming server headers are put back. */
function incoming(path: string, body: unknown): Request {
  const headers = new Headers({ 'content-type': 'application/json' })
  headers.set('origin', ORIGIN)
  const request = new Request(ORIGIN + path, { method: 'POST', headers, body: JSON.stringify(body) })
  Object.defineProperty(request, 'headers', { value: headers })
  return request
}

async function show(page: ReactNode): Promise<HTMLElement> {
  await close?.()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  close = async () => {
    await act(async () => root.unmount())
    host.remove()
    close = null
  }
  // biome-ignore lint/correctness/noChildrenProp: the provider's types require children in props
  await act(async () => root.render(h(NextIntlClientProvider, { locale: ctx.locale, messages: MESSAGES[ctx.locale], timeZone: 'UTC', children: page })))
  return host
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

/** Adds a domain through the form, after the business check has been read. */
async function addOnPage(page: HTMLElement, hostname: string): Promise<string> {
  const input = page.querySelector<HTMLInputElement>('input[name="hostname"]') as HTMLInputElement
  const form = input.form as HTMLFormElement
  await vi.waitFor(async () => {
    await settle()
    expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false)
  })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, hostname)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => form.querySelector<HTMLInputElement>('input[name="identityConfirmed"]')?.click())
  await act(async () => form.requestSubmit())
  return vi.waitFor(async () => {
    await settle()
    const notice = page.querySelector('[data-verify-notice="BIND_CREATED"]')
    if (!notice) throw new Error('no notice')
    return notice.textContent ?? ''
  })
}

async function openDomains(): Promise<HTMLElement> {
  const { default: Page } = await import('@/app/site/domains/page')
  return show(await Page())
}

const guide = (page: HTMLElement) => page.querySelector('[aria-labelledby="dns-guide-heading"]')?.textContent ?? ''

beforeAll(async () => {
  tdb = await createTestDb()
  await rows(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'texts-a', 'Texts A', 'Texts A', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [owner.tenantId],
  )
  await rows(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@texts-a.test', 'Owner A')`, [owner.userId])
  await rows(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [owner.tenantId, owner.userId])
  await rows(
    `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
     VALUES ($1, 'APPROVED', 'MY', 'A-1', 'Texts A', 'Rep A', 'Penang', now(), now(), now())`,
    [owner.tenantId],
  )
  await rows(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL', free_limit_custom_domains = 20 WHERE id = $1`, [
    owner.tenantId,
  ])
  await rows(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])`, [id(21), owner.tenantId])
}, 180_000)

beforeEach(() => {
  ctx.session = owner
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  vi.stubEnv('PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET', undefined)
  vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', undefined)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const path = new URL(input, ORIGIN).pathname
    if (path === '/api/site/domains' && init?.method === 'POST') return bindDomain(incoming(path, JSON.parse(String(init.body))))
    if (path === '/api/site/domains') return listDomains(new Request(ORIGIN + path))
    if (path === '/api/merchant/kyb/status') return kybStatus(new Request(ORIGIN + path))
    throw new Error(`unexpected request ${path}`)
  })
})

afterEach(async () => {
  await close?.()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

afterAll(async () => {
  await tdb?.close()
})

describe('C8-06 /site/domains texts and the domain target', () => {
  const TEXTS = {
    en: { guide: 'Add a www CNAME record', noGuide: 'Do not add or change a www record', event: 'awaiting the TXT record', both: 'awaiting TXT and CNAME' },
    'zh-CN': { guide: '添加 www CNAME 记录', noGuide: '请不要添加或修改 www 记录', event: '等待添加 TXT 记录', both: '等待配置 TXT 与 CNAME' },
  }

  it.each(['en', 'zh-CN'] as const)('asks for no CNAME record while there is no target (%s)', async (locale) => {
    ctx.locale = locale
    const page = await openDomains()
    expect(guide(page)).toContain(TEXTS[locale].noGuide)
    expect(guide(page)).not.toContain(TEXTS[locale].guide)

    await addOnPage(page, locale === 'en' ? 'www.texts-en.com' : 'www.texts-zh.com')
    expect(page.textContent).toContain(TEXTS[locale].event)
    expect(page.textContent).not.toContain(TEXTS[locale].both)
  })

  it.each(['en', 'zh-CN'] as const)('keeps both texts with a configured target (%s)', async (locale) => {
    ctx.locale = locale
    vi.stubEnv('PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET', TARGET)
    const page = await openDomains()
    expect(guide(page)).toContain(TEXTS[locale].guide)
    expect(guide(page)).not.toContain(TEXTS[locale].noGuide)

    await addOnPage(page, locale === 'en' ? 'www.texts-set-en.com' : 'www.texts-set-zh.com')
    expect(page.textContent).toContain(TEXTS[locale].both)
  })

  it('shows no placeholder target in the rows the server renders before the list request answers', async () => {
    ctx.locale = 'en'
    const res = await bindDomain(incoming('/api/site/domains', { hostname: 'www.texts-ssr.com' }))
    expect(res.status).toBe(201)
    vi.stubGlobal('fetch', () => new Promise<Response>(() => {}))
    const page = await openDomains()
    expect(page.querySelector('[data-domain-row="www.texts-ssr.com"]')?.textContent).toContain('Not set up yet')
    expect(page.innerHTML).not.toContain('edge.trade-platform.example')
  })

  it.each(['OWNER', 'ADMIN', 'VIEWER'] as const)('asks for the verification status only as the owner (%s)', async (role) => {
    const userId = role === 'OWNER' ? owner.userId : id(role === 'ADMIN' ? 12 : 13)
    if (role !== 'OWNER') {
      await rows(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Member A')`, [userId, `${role.toLowerCase()}@texts-a.test`])
      await rows(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')`, [owner.tenantId, userId, role])
    }
    ctx.locale = 'en'
    ctx.session = { tenantId: owner.tenantId, userId }
    const asked: string[] = []
    const real = globalThis.fetch
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
      asked.push(input)
      return real(input, init)
    })
    const page = await openDomains()
    await vi.waitFor(async () => {
      await settle()
      expect(page.querySelector('[data-action="refresh-domains"]')?.hasAttribute('disabled')).toBe(false)
    })
    expect(asked).toContain('/api/site/domains')
    expect(asked.includes('/api/merchant/kyb/status')).toBe(role === 'OWNER')
    expect(page.textContent?.includes('The workspace owner sees the verification status')).toBe(role !== 'OWNER')
    expect(page.querySelector('[data-kyb-gate]')).toBeNull()
    // Read-only for a viewer: the list is there, with nothing to verify or unbind
    expect(page.querySelector('[data-domain-row]')).not.toBeNull()
    expect(page.querySelector('[data-action="verify-domain"]') === null).toBe(role === 'VIEWER')
    expect(page.querySelector('[data-action="open-unbind"]') === null).toBe(role === 'VIEWER')
    // The button matches what the server would do: it accepts an owner or an admin, and refuses a viewer
    expect(page.querySelector<HTMLButtonElement>('[data-action="bind-domain"]')?.disabled).toBe(role === 'VIEWER')
    expect(page.textContent?.includes('You cannot add a domain here')).toBe(role === 'VIEWER')
    const res = await bindDomain(incoming('/api/site/domains', { hostname: `www.texts-${role.toLowerCase()}.com` }))
    expect(res.status).toBe(role === 'VIEWER' ? 403 : 201)
  })
})
