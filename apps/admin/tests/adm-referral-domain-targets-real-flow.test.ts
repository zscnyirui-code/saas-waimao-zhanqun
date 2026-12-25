// @vitest-environment happy-dom
// #109 /settings/referral and #117 /site/domains: the addresses a merchant is told to share or to enter at the DNS provider
// must be real ones. Real pages, real route handlers, real rows on the `admin` database entry.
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
import { POST as verifyDomain } from '@/app/api/site/domains/[domainId]/verify/route'
import { POST as bindDomain, GET as listDomains } from '@/app/api/site/domains/route'
import { configureSiteApiRuntimeDeps } from '@/app/api/site/runtime-config'

const ORIGIN = 'https://admin.neutral-host.test'
const PLACEHOLDER = 'edge.trade-platform.example'
const TARGET = 'shops.residential-agent.com'
const NOT_SET_UP = { en: /not set up yet/i, 'zh-CN': /尚未设置/ }

const id = (n: number) => `a1090000-0000-4000-8000-${String(n).padStart(12, '0')}`
const owner = { tenantId: id(1), userId: id(11) }
const other = { tenantId: id(2), userId: id(12) }
const sales = { tenantId: id(1), userId: id(13) }

interface DomainRow {
  id: string
  hostname: string
  status: string
  verification: { txtRecordValue: string }
}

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

async function bind(hostname: string) {
  const res = await bindDomain(incoming('/api/site/domains', { hostname }))
  return { status: res.status, text: await res.text() }
}

async function listed(hostname: string): Promise<DomainRow> {
  const res = await listDomains(new Request(`${ORIGIN}/api/site/domains`))
  expect(res.status).toBe(200)
  const row = ((await res.json()) as { domains: DomainRow[] }).domains.find((d) => d.hostname === hostname)
  if (!row) throw new Error(`${hostname} is not listed`)
  return row
}

/** Presses "verify" while public DNS holds the right ownership record and these CNAME values. */
async function check(domain: DomainRow, cnameRecords: string[]): Promise<Record<string, unknown>> {
  configureSiteApiRuntimeDeps({
    systemDb: createEntryDb(tdb.appDriver, 'worker'),
    staticRootDir: null,
    dnsResolver: async () => ({ probeAvailable: true, txtRecords: [domain.verification.txtRecordValue], cnameRecords, certificateStatus: 'ACTIVE' }),
  })
  const res = await verifyDomain(incoming(`/api/site/domains/${domain.id}/verify`, {}), { params: Promise.resolve({ domainId: domain.id }) })
  expect(res.status).toBe(200)
  return (await res.json()) as Record<string, unknown>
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

/** Loaded again each time, like a server started with the current settings. */
async function openReferral(serverNodeEnv = 'test'): Promise<HTMLElement> {
  vi.resetModules()
  const { default: Page } = await import('@/app/settings/referral/page')
  // The page reads its settings while rendering; React itself stays the test build.
  vi.stubEnv('NODE_ENV', serverNodeEnv)
  const tree = await Page()
  vi.stubEnv('NODE_ENV', 'test')
  return show(tree)
}

async function openDomains(hostname: string): Promise<{ page: HTMLElement; row: HTMLElement }> {
  const { default: Page } = await import('@/app/site/domains/page')
  const page = await show(await Page())
  const row = await vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
      const found = page.querySelector<HTMLElement>(`[data-domain-row="${hostname}"]`)
      if (!found) throw new Error(`${hostname} is not on the page`)
      return found
    },
    { timeout: 10_000 },
  )
  return { page, row }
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

const shareLink = (page: HTMLElement) => page.querySelector<HTMLInputElement>('#referral-share-link')?.value

beforeAll(async () => {
  tdb = await createTestDb()
  await rows(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, 'targets-a', 'Targets A', 'Targets A', 'MY', 'lighting', '1.0', 'ACTIVE'),
            ($2, 'targets-b', 'Targets B', 'Targets B', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [owner.tenantId, other.tenantId],
  )
  await rows(
    `INSERT INTO user_account (id, email, display_name)
     VALUES ($1, 'owner@targets-a.test', 'Owner A'), ($2, 'owner@targets-b.test', 'Owner B'), ($3, 'sales@targets-a.test', 'Sales A')`,
    [owner.userId, other.userId, sales.userId],
  )
  await rows(
    `INSERT INTO membership (tenant_id, user_id, role, status)
     VALUES ($1, $2, 'OWNER', 'ACTIVE'), ($3, $4, 'OWNER', 'ACTIVE'), ($1, $5, 'SALES', 'ACTIVE')`,
    [owner.tenantId, owner.userId, other.tenantId, other.userId, sales.userId],
  )
  await rows(
    `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
     VALUES ($1, 'APPROVED', 'MY', 'A-1', 'Targets A', 'Rep A', 'Penang', now(), now(), now())`,
    [owner.tenantId],
  )
  await rows(`UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now(), site_status = 'NORMAL', free_limit_custom_domains = 20 WHERE id = $1`, [
    owner.tenantId,
  ])
  await rows(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])`, [id(21), owner.tenantId])
}, 180_000)

beforeEach(() => {
  ctx.session = owner
  ctx.locale = 'en'
  ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  vi.stubEnv('WWW_URL', undefined)
  vi.stubEnv('WWW_PUBLIC_URL', undefined)
  vi.stubEnv('PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET', undefined)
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
  configureSiteApiRuntimeDeps(null)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

afterAll(async () => {
  await tdb?.close()
})

describe('#109 /settings/referral share link', () => {
  const codeOf = async (tenantId: string) => (await rows<{ code: string }>('SELECT code FROM referral_code WHERE tenant_id = $1', [tenantId]))[0]?.code

  it('points to the public website when no address is configured, with the code stored for this workspace', async () => {
    const [mine, theirs] = [await codeOf(owner.tenantId), await codeOf(other.tenantId)]
    expect(mine).toMatch(/^[0-9A-F]{8}$/)
    expect(theirs).not.toBe(mine)

    const page = await openReferral('production') // as the deployed server runs it
    expect(shareLink(page)).toBe(`https://residential-agent.com/join?ref=${mine}`)
    expect(page.innerHTML).not.toContain('localhost')
    expect(page.innerHTML).not.toContain(String(theirs))

    ctx.session = other
    expect(shareLink(await openReferral('production'))).toBe(`https://residential-agent.com/join?ref=${theirs}`)
  })

  it('uses the configured public website address', async () => {
    vi.stubEnv('WWW_PUBLIC_URL', 'https://www.example.com/')
    expect(shareLink(await openReferral())).toBe(`https://www.example.com/join?ref=${await codeOf(owner.tenantId)}`)
  })

  it('shows no link to a member who may not see referral earnings', async () => {
    ctx.session = sales
    const page = await openReferral()
    expect(shareLink(page)).toBeUndefined()
    expect(page.innerHTML).not.toContain(String(await codeOf(owner.tenantId)))
  })
})

describe('#117 /site/domains CNAME target', () => {
  it.each(['en', 'zh-CN'] as const)('says the target is not set up yet and offers no value while it is not configured (%s)', async (locale) => {
    ctx.locale = locale
    const hostname = locale === 'en' ? 'www.targets-en.com' : 'www.targets-zh.com'
    const bound = await bind(hostname)
    expect(bound.status).toBe(201)

    const { page, row } = await openDomains(hostname)
    expect(row.textContent).toContain('CNAME')
    expect(row.textContent).toMatch(NOT_SET_UP[locale])
    expect(page.innerHTML).not.toContain(PLACEHOLDER)
    // The ownership record is real and stays available.
    expect(row.textContent).toContain(`_platform-verify.${hostname}`)
  })

  it('shows the configured target for a domain added afterwards and accepts it when DNS is checked', async () => {
    vi.stubEnv('PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET', TARGET)
    const hostname = 'www.targets-ready.com'
    expect((await bind(hostname)).status).toBe(201)
    const { page, row } = await openDomains(hostname)
    expect(row.textContent).toContain(TARGET)
    expect(row.textContent).not.toMatch(NOT_SET_UP.en)
    expect(page.innerHTML).not.toContain(PLACEHOLDER)

    // The merchant enters exactly what the page shows.
    const domain = await listed(hostname)
    expect(await check(domain, [TARGET])).toMatchObject({ verificationState: 'ACTIVE', domain: { status: 'ACTIVE', failureReason: null } })
    expect(await rows('SELECT status FROM site_domain WHERE id = $1', [domain.id])).toEqual([{ status: 'ACTIVE' }])
  })

  const ADD_CNAME = { en: 'Add a CNAME record', 'zh-CN': '添加一条 CNAME 记录' }

  it.each(['en', 'zh-CN'] as const)('asks only for the TXT record while there is no target (%s)', async (locale) => {
    ctx.locale = locale
    const first = locale === 'en' ? 'www.targets-steps-en.com' : 'www.targets-steps-zh.com'
    expect((await bind(first)).status).toBe(201)
    const { page, row } = await openDomains(first)
    const steps = row.querySelector('[data-dns-provider] ol')?.textContent ?? ''
    expect(steps).toContain('TXT')
    expect(steps).not.toContain(ADD_CNAME[locale])

    const notice = await addOnPage(page, locale === 'en' ? 'www.targets-added-en.com' : 'www.targets-added-zh.com')
    expect(notice).toContain('TXT')
    expect(notice).not.toContain('CNAME')
  })

  it('asks for both records when a target is configured', async () => {
    vi.stubEnv('PLATFORM_CUSTOM_DOMAIN_CNAME_TARGET', TARGET)
    const first = 'www.targets-steps-ready.com'
    expect((await bind(first)).status).toBe(201)
    const { page, row } = await openDomains(first)
    expect(row.querySelector('[data-dns-provider] ol')?.textContent).toContain(ADD_CNAME.en)
    expect(await addOnPage(page, 'www.targets-added-ready.com')).toContain('TXT and CNAME')
  })
})
