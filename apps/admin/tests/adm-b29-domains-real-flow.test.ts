// @vitest-environment happy-dom
// Batch 29 walk: the domain page says what is really missing and which record is wrong. Real handlers and migrations;
// only the DNS answers are stubbed.
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' }, txt: [] as string[], cname: [] as string[], locale: 'en' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ ...ctx.session }), requireSession: async () => ({ ...ctx.session }) }))
vi.mock('next-intl/server', () => ({
  getLocale: async () => ctx.locale,
  getRequestConfig: (config: unknown) => config,
  getTranslations: async () => (key: string) => key,
}))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => '/site/domains' }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/role-gate', () => ({ roleGate: async () => null }))
vi.mock('node:dns/promises', () => {
  const missing = () => Promise.reject(Object.assign(new Error('no data'), { code: 'ENODATA' }))
  return {
    resolveTxt: async () => (ctx.txt.length ? ctx.txt.map((v) => [v]) : missing()),
    resolveCname: async () => (ctx.cname.length ? ctx.cname : missing()),
    resolveNs: missing,
    resolveCaa: missing,
  }
})

import { DELETE as remove } from '@/app/api/site/domains/[domainId]/route'
import { POST as verify } from '@/app/api/site/domains/[domainId]/verify/route'
import { POST as bind, GET as list } from '@/app/api/site/domains/route'
import { SiteDomainsWorkbench } from '@/app/site/domains/domains-workbench'
import SiteDomainsPage from '@/app/site/domains/page'
import en from '@/components/ui/notification-drawer-messages.en.json'
import { toNotificationViewItems } from '@/components/ui/notification-drawer-model'

const ORIGIN = 'https://admin.neutral-host.test'
const HOST = 'www.factory-one.com'
const A = { tenantId: '29700000-0000-4000-8000-00000000000a', userId: '29700000-0000-4000-8000-0000000000a1' }
// happy-dom's Request drops the Origin header a browser would add itself, so it is put back
const request = (path: string, method: string, body?: string) => {
  const req = new Request(`${ORIGIN}${path}`, { method, ...(body ? { body } : {}) })
  const headers = new Headers({ origin: ORIGIN, ...(body ? { 'content-type': 'application/json' } : {}) })
  Object.defineProperty(req, 'headers', { value: headers })
  return req
}

describe('custom domain states', () => {
  let tdb: TestDb
  let host: HTMLDivElement
  let root: Root
  const text = () => host.textContent ?? ''
  const row = () => host.querySelector(`[data-domain-row="${HOST}"]`)?.textContent ?? ''
  const settle = async (check: () => void) =>
    vi.waitFor(async () => {
      await act(async () => {})
      check()
    }, 15_000)
  const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)?.click())
  const mount = async (locale: string) => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root.render(createElement(SiteDomainsWorkbench, { locale, viewerIsOwner: false, viewerCanBind: true })))
    await settle(() => expect(host.querySelector(`[data-domain-row="${HOST}"]`)).not.toBeNull())
  }
  const unmount = async () => {
    await act(async () => root.unmount())
    host.remove()
  }

  beforeAll(async () => {
    vi.stubEnv('PLATFORM_SITE_ROOT_DOMAIN', 'merchants.test-root.com')
    vi.stubEnv('SITE_CERT_HELPER', '/nonexistent/waimao-cert')
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    ctx.session = A
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}','a@x.test','a')`)
      await tx.query(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ('${A.tenantId}','alpha','Alpha','甲','CN')`)
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ('${A.tenantId}','${A.userId}','OWNER')`)
      await tx.query(`INSERT INTO site (tenant_id) VALUES ('${A.tenantId}')`)
      await tx.query(
        `INSERT INTO kyb_case (tenant_id, status, registration_country, registration_no, legal_name, legal_representative, registered_address, submitted_at, decided_at, approved_at)
         VALUES ($1, 'APPROVED', 'CN', '914400009999000111', 'Factory', 'Rep', 'Addr', now(), now(), now())`,
        [A.tenantId],
      )
      await tx.query("UPDATE tenant SET trust_level = 'T1', kyc_verified_at = now() WHERE id = $1", [A.tenantId])
    })
    const added = await bind(request('/api/site/domains', 'POST', JSON.stringify({ hostname: HOST })))
    expect(added.status, await added.clone().text()).toBe(201)
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      const id = url.split('/')[4] ?? ''
      const req = request(url, method, init?.body as string | undefined)
      if (url === '/api/site/domains') return list(req)
      if (url.endsWith('/verify')) return verify(req, { params: Promise.resolve({ domainId: id }) })
      if (method === 'DELETE') return remove(req, { params: Promise.resolve({ domainId: id }) })
      return Response.json({ code: 'not_found' }, { status: 404 })
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('follows the real state of the records and names the wrong one', async () => {
    await mount('en')
    expect(row()).toContain('Add the DNS records below')
    expect(row()).not.toMatch(/nothing else to change|within an hour|contact support/i)
    const snapshot = await (await list(request('/api/site/domains', 'GET'))).json()
    const { txtRecordName, txtRecordValue, cnameTarget } = snapshot.domains[0].verification

    ctx.txt = [txtRecordValue]
    ctx.cname = ['old.elsewhere.example']
    await click('[data-action="verify-domain"]')
    await settle(() => expect(row()).toContain('old.elsewhere.example'))
    expect(row()).toContain(`CNAME record ${HOST}: found "old.elsewhere.example", expected "${cnameTarget}"`)
    expect(row()).not.toContain(`TXT record ${txtRecordName}: found`)
    expect(row()).toContain('Fix the record named above')
    expect(row()).not.toMatch(/nothing else to change/i)

    await unmount()
    await mount('en')
    expect(row()).toContain(`found "old.elsewhere.example", expected "${cnameTarget}"`)
    await unmount()
    await mount('zh-CN')
    expect(text()).toContain('DNS 或证书校验未通过')
    expect(text()).not.toContain('实时 TXT / CNAME 探测待完成')
    await unmount()

    await mount('en')
    ctx.cname = [cnameTarget]
    await click('[data-action="verify-domain"]')
    await settle(() => expect(row()).toContain('Both records are correct'))
    expect(text()).toContain('no certificate service is connected')
    expect(text()).not.toMatch(/within an hour|contact support/i)

    await click('[data-action="open-unbind"]')
    const input = host.querySelector<HTMLInputElement>('[data-unbind-dialog] input')
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, HOST)
      input?.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => host.querySelector('[data-unbind-dialog] form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await settle(() => expect(host.querySelector('[data-domain-row]')).toBeNull())
    expect(host.querySelector('[data-verify-notice]')).toBeNull()
    await unmount()
  }, 120_000)

  it('opens the verification page from a verification notice', async () => {
    const item = { id: A.tenantId, eventType: 'kyb.decided', createdAt: '2026-12-15T08:00:00.000Z', readAt: null }
    const [view] = toNotificationViewItems([item], en as never, 'en')
    expect(view).toMatchObject({ targetHref: '/settings/verification', destinationLabel: 'Open business verification' })
  })

  it('speaks of automatic issuing once the certificate helper is installed, and of no service before', async () => {
    ctx.locale = 'en'
    for (const [helper, expected, absent] of [
      ['/nonexistent/waimao-cert', /no certificate service is connected/, /issued automatically after both DNS records/],
      [process.execPath, /issued automatically after both DNS records/, /certificate service is connected|certificate service yet|cannot be issued/],
    ] as const) {
      vi.stubEnv('SITE_CERT_HELPER', helper)
      expect((await bind(request('/api/site/domains', 'POST', JSON.stringify({ hostname: HOST })))).status).toBeLessThan(300)
      const page = renderToStaticMarkup((await SiteDomainsPage()) as never)
      await mount('en')
      await settle(() => expect(text()).toMatch(expected))
      expect(`${page} ${text()}`).not.toMatch(absent)
      expect(page).toMatch(expected)
      await unmount()
    }
  }, 60_000)
})
