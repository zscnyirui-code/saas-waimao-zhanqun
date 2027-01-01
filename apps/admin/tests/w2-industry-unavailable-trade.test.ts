// @vitest-environment happy-dom
// Operations staff can switch a trade off, or hold it without a published version. Whoever names it at sign-up is told to
// pick another one; no workspace comes of it, and the same e-mail code and referral code then open one in another trade.
// The real form talks to the real route handlers on migrated PGlite.
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { LEGAL, onPlatform } from './w2-industry-kit'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), locale: 'en' as 'en' | 'zh-CN' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/profile', () => ({ isLocalProfile: () => true }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('@/server/session', () => ({ currentSession: async () => null }))
vi.mock('next/headers', () => ({ cookies: async () => ({ set: () => {}, get: () => undefined, has: () => false }), headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), redirect: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))

import { POST as complete } from '@/app/api/signup/complete/route'
import { POST as emailCode } from '@/app/api/signup/email-code/route'
import SignupPage from '@/app/signup/page'

const ORIGIN = 'https://admin.neutral-host.test'

describe('a trade that is not available', () => {
  let tdb: TestDb
  const { sql, legalDocs } = onPlatform(() => tdb)
  beforeAll(async () => {
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await legalDocs()
    await sql("UPDATE industry_pack SET enabled = false WHERE code = 'furniture'")
    await sql("UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = 'textiles'")
    // two states the tables do not let anybody go back to
    await tdb.admin.exec('ALTER TABLE pack_version DISABLE TRIGGER pack_version_guard')
    await sql("DELETE FROM pack_version WHERE pack_code IN ('electronics', 'packaging')")
    await tdb.admin.exec('ALTER TABLE pack_version ENABLE TRIGGER pack_version_guard')
    await sql(
      `INSERT INTO pack_version (pack_id, version, status, changelog) SELECT id, '1.0', 'DRAFT', '{"en":"Not yet","zh-CN":"草稿"}' FROM industry_pack WHERE code = 'electronics'`,
    )
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  function send(handler: (r: Request) => Promise<Response>, body: unknown) {
    const request = new Request(`${ORIGIN}/api/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    request.headers.set('origin', ORIGIN)
    return handler(request)
  }
  async function ready(slug: string, more: object = {}) {
    const email = `owner@${slug}.test`
    const { challengeId, devCode } = (await (await send(emailCode, { email })).json()) as { challengeId: string; devCode: string }
    const form = { email, challengeId, code: devCode, workspaceName: `${slug} Works`, workspaceSlug: slug, acceptedLegalVersions: LEGAL, ...more }
    return (extra: object = {}) => send(complete, { ...form, ...extra })
  }
  const shop = async (slug: string) =>
    (await sql<{ pack: string; version: string }>('SELECT industry_pack AS pack, industry_pack_version AS version FROM tenant WHERE slug = $1', [slug]))[0]
  /** Anything a sign-up may leave behind */
  const traces = async (slug: string) =>
    (
      await sql<{ n: number }>(
        `SELECT ((SELECT count(*) FROM tenant WHERE slug = $1) + (SELECT count(*) FROM user_account WHERE email = 'owner@' || $1 || '.test')
               + (SELECT count(*) FROM audit_log WHERE metadata ->> 'slug' = $1))::int AS n`,
        [slug],
      )
    )[0]?.n

  const UNAVAILABLE = [
    ['furniture', 'switched off'],
    ['textiles', 'its only version retired'],
    ['electronics', 'its only version a draft'],
    ['packaging', 'no version'],
  ] as const

  it.each(UNAVAILABLE)('%s (%s) is refused, nothing is written, and the same code opens a workspace in another trade', async (trade) => {
    const slug = `first-${trade}`
    const submit = await ready(slug)
    // more often than a wrong code may be tried
    for (let n = 0; n < 6; n++) {
      const res = await submit({ industry: trade })
      expect(res.status, await res.clone().text()).toBeGreaterThanOrEqual(400)
      expect(res.status).toBeLessThan(500)
      expect(await res.json()).toMatchObject({ code: 'industry_unavailable' })
      expect(res.headers.get('set-cookie') ?? '').toBe('')
    }
    expect(await traces(slug)).toBe(0)

    expect((await submit({ industry: 'machinery' })).status).toBe(200)
    expect(await shop(slug)).toEqual({ pack: 'machinery', version: '1.0' })
    // the code opened one workspace and is used up
    expect((await submit({ industry: 'machinery', workspaceSlug: `${slug}-2` })).status).toBe(401)
    expect(await shop(`${slug}-2`)).toBeUndefined()
  })

  it('a referral code sent with it is not used up either', async () => {
    expect((await (await ready('referrer'))({ industry: 'machinery' })).status).toBe(200)
    const code = (await sql<{ code: string }>("SELECT code FROM referral_code r JOIN tenant t ON t.id = r.tenant_id WHERE t.slug = 'referrer'"))[0]?.code
    const bound = () => sql('SELECT 1 FROM referral WHERE code = $1', [code])
    const submit = await ready('referred', { referralCode: code })
    expect(await (await submit({ industry: 'furniture' })).json()).toMatchObject({ code: 'industry_unavailable' })
    expect(await bound()).toHaveLength(0)
    const res = await submit({ industry: 'lighting' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ referralOutcome: { bound: true } })
    expect(await bound()).toHaveLength(1)
  })

  it('a request that names no trade still opens a lighting workspace, while naming lighting is refused', async () => {
    await sql("UPDATE industry_pack SET enabled = false WHERE code = 'lighting'")
    try {
      expect((await (await ready('unnamed'))()).status).toBe(200)
      expect(await shop('unnamed')).toEqual({ pack: 'lighting', version: '1.0' })
      expect(await (await (await ready('named'))({ industry: 'lighting' })).json()).toMatchObject({ code: 'industry_unavailable' })
      expect(await traces('named')).toBe(0)
    } finally {
      await sql("UPDATE industry_pack SET enabled = true WHERE code = 'lighting'")
    }
  })

  it('opens the workspace once staff switch the trade on again', async () => {
    const submit = await ready('patient')
    await submit({ industry: 'furniture' })
    await sql("UPDATE industry_pack SET enabled = true WHERE code = 'furniture'")
    try {
      expect((await submit({ industry: 'furniture' })).status).toBe(200)
      expect(await shop('patient')).toEqual({ pack: 'furniture', version: '1.0' })
    } finally {
      await sql("UPDATE industry_pack SET enabled = false WHERE code = 'furniture'")
    }
  })

  describe('on the form', () => {
    let host: HTMLDivElement
    let root: Root
    let mailed = ''
    beforeEach(() => {
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body))
        if (!String(input).endsWith('/email-code')) return send(complete, body)
        const res = await send(emailCode, body)
        mailed = (await res.clone().json()).devCode
        return res
      })
      host = document.body.appendChild(document.createElement('div'))
      root = createRoot(host)
    })
    afterEach(async () => {
      await act(async () => root.unmount())
      host.remove()
      vi.unstubAllGlobals()
    })

    const input = (name: string) => {
      const el = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)
      if (!el) throw new Error(`no ${name} field`)
      return el
    }
    const type = (name: string, value: string) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input(name), value)
      input(name).dispatchEvent(new Event('input', { bubbles: true }))
    }
    const settle = () => act(async () => new Promise((done) => setTimeout(done, 60)))
    const press = async (action: string) => {
      await act(async () => host.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)?.click())
      await settle()
    }
    const pick = (trade: string) => act(async () => host.querySelector<HTMLInputElement>(`input[name="industry"][value="${trade}"]`)?.click())
    const alerts = () => [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent?.trim() ?? '').filter(Boolean)

    it.each([
      ['en', /industry|trade/i, /another|different/i],
      ['zh-CN', /行业/, /其他|其它|另/],
    ] as const)('says to pick another one, keeps what was typed, and then goes through (%s)', async (locale, what, other) => {
      ctx.locale = locale
      const slug = `form-${locale.toLowerCase()}`
      // switched off while the visitor fills in the form, so that it was there to choose
      await sql("UPDATE industry_pack SET enabled = true WHERE code = 'furniture'")
      const page = (await SignupPage({ searchParams: Promise.resolve({}) })) as ReactElement
      await act(async () => root.render(h('div', null, page)))
      await act(async () => type('email', `owner@${slug}.test`))
      await press('send-email-code')
      const code = mailed
      expect(code).toMatch(/^\d{6}$/)
      await act(async () => {
        type('code', code)
        type('workspaceName', 'Oak Chairs')
        type('workspaceSlug', slug)
        for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) if (!box.checked) box.click()
      })
      await pick('furniture')
      await sql("UPDATE industry_pack SET enabled = false WHERE code = 'furniture'")
      await press('complete-signup')

      expect(alerts()).toHaveLength(1)
      expect(alerts()[0]).toMatch(what)
      expect(alerts()[0]).toMatch(other)
      // said at the question itself, for those who do not see the page
      const group = host.querySelector('fieldset[data-signup-industry]')
      expect(group?.querySelector('[role="alert"]')).not.toBeNull()
      expect(group?.getAttribute('aria-invalid')).toBe('true')
      expect([input('code').value, input('workspaceName').value, input('workspaceSlug').value]).toEqual([code, 'Oak Chairs', slug])
      expect(await traces(slug)).toBe(0)

      await pick('machinery')
      expect(alerts()).toEqual([])
      await press('complete-signup')
      expect(await shop(slug)).toEqual({ pack: 'machinery', version: '1.0' })
    })
  })

  // last: a retired version cannot be published again
  it('a request that names no trade is refused the same way once lighting has no published version', async () => {
    const submit = await ready('unnamed-closed')
    await sql("UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = 'lighting'")
    const res = await submit()
    expect([res.status, (await res.json()).code]).toEqual([409, 'industry_unavailable'])
    expect(await traces('unnamed-closed')).toBe(0)
    expect((await submit({ industry: 'machinery' })).status).toBe(200)
  })
})
