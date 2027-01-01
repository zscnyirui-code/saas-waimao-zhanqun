// The industry of a sign-up request decides the industry of the new workspace. Real route handlers, proxy, login page,
// migrations and database roles on PGlite.
import { NextRequest } from 'next/server'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { buildJoinWizardHref, buildSignupHandoffUrl, parseMarketingJoinHandoff } from '../../www/src/components/join-handoff'
import { LEGAL, onPlatform, TEN } from './w2-industry-kit'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), cookie: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/profile', () => ({ isLocalProfile: () => true }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('@/server/session', () => ({ currentSession: async () => null }))
vi.mock('@/server/auth', async (original) => ({ ...(await original<object>()), isLoginAvailable: () => false }))
vi.mock('next/headers', () => ({ cookies: async () => ({ set: mocks.cookie, get: () => undefined }), headers: async () => new Headers() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))
vi.mock('@/app/login/login-form', () => ({ LoginForm: () => null }))
vi.mock('@/app/login/passkey-sign-in', () => ({ PasskeySignIn: () => null }))

import { POST as complete } from '@/app/api/signup/complete/route'
import { POST as emailCode } from '@/app/api/signup/email-code/route'
import LoginPage from '@/app/login/page'
import { proxy } from '../src/proxy'

const ORIGIN = 'https://admin.neutral-host.test'
const send = (handler: (r: Request) => Promise<Response>, body: string, cookie = '') =>
  handler(new Request(`${ORIGIN}/api/signup`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json', cookie }, body }))

describe('the industry of a sign-up', () => {
  let tdb: TestDb
  const { sql, legalDocs } = onPlatform(() => tdb)
  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await legalDocs()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  /** A confirmed e-mail code and the rest of the form, ready to be sent with any industry */
  async function ready(slug: string) {
    const email = `owner@${slug}.test`
    const challenge = (await (await send(emailCode, JSON.stringify({ email }))).json()) as { challengeId: string; devCode: string }
    const form = { email, challengeId: challenge.challengeId, code: challenge.devCode, workspaceName: slug, workspaceSlug: slug, acceptedLegalVersions: LEGAL }
    return (extra: Record<string, unknown> = {}, cookie = '') => send(complete, JSON.stringify({ ...form, ...extra }), cookie)
  }
  const shop = async (slug: string) =>
    (
      await sql<{ pack: string; status: string | null; sites: number }>(
        `SELECT t.industry_pack AS pack, v.status, (SELECT count(*)::int FROM site s WHERE s.tenant_id = t.id) AS sites
           FROM tenant t LEFT JOIN pack_version v ON v.pack_code = t.industry_pack AND v.version = t.industry_pack_version WHERE t.slug = $1`,
        [slug],
      )
    )[0]
  const slugOf = (prefix: string, code: string) => `${prefix}-${code.replaceAll('_', '-')}`
  const cookieOf = async (query: string) => ((await proxy(new NextRequest(`${ORIGIN}/signup${query}`))).headers.get('set-cookie') ?? '').split(';')[0] ?? ''

  it.each<[string, string]>([...TEN.map((code): [string, string] => [code, code]), ['appliances', 'small_appliance']])(
    '%s opens a workspace of that trade',
    async (sentCode, code) => {
      const slug = slugOf('body', sentCode)
      const res = await (await ready(slug))({ industry: sentCode })
      expect(res.status, await res.clone().text()).toBe(200)
      expect(await shop(slug)).toEqual({ pack: code, status: 'PUBLISHED', sites: 1 })
    },
  )

  it('an unknown industry is refused before the e-mail code is used and before anything is written', async () => {
    const submit = await ready('elm-chairs')
    const wrong = [
      'chemicals',
      'appliance',
      'LIGHTING',
      'constructor',
      '__proto__',
      'toString',
      "furniture'; --",
      7,
      true,
      ['furniture'],
      { code: 'furniture' },
    ]
    for (const industry of wrong) {
      const res = await submit({ industry })
      expect(res.status, JSON.stringify(industry)).toBe(400)
      expect(await res.json(), JSON.stringify(industry)).toMatchObject({ code: 'invalid_input' })
    }
    // a good cookie does not make up for it
    expect((await submit({ industry: 'chemicals' }, 'join_industry=furniture')).status).toBe(400)
    expect(await shop('elm-chairs')).toBeUndefined()
    expect(await sql("SELECT 1 FROM user_account WHERE email = 'owner@elm-chairs.test'")).toEqual([])
    expect(await sql("SELECT 1 FROM audit_log WHERE metadata ->> 'slug' = 'elm-chairs'")).toEqual([])

    // the same code still opens the workspace, once
    expect((await submit({ industry: 'furniture' })).status).toBe(200)
    expect(await shop('elm-chairs')).toMatchObject({ pack: 'furniture' })
    const again = await submit({ industry: 'textiles' })
    expect([again.status, await again.json()]).toEqual([401, { code: 'invalid_code' }])
    expect(await shop('elm-chairs')).toMatchObject({ pack: 'furniture' })
    expect(await sql("SELECT 1 FROM tenant WHERE slug = 'elm-chairs'")).toHaveLength(1)
  })

  it('a key called __proto__ in the request names no industry (guard)', async () => {
    const submit = await ready('elm-proto')
    const res = await submit(JSON.parse('{"__proto__":{"industry":"furniture"}}'))
    expect(res.status).toBe(200)
    expect(await shop('elm-proto')).toMatchObject({ pack: 'lighting' })
  })

  it('without an industry the cookie decides, then lighting, as today (guard)', async () => {
    expect((await (await ready('ash-none'))()).status).toBe(200)
    expect(await shop('ash-none')).toMatchObject({ pack: 'lighting' })
    expect((await (await ready('ash-old'))({}, 'locale=en; join_industry=appliances')).status).toBe(200)
    expect(await shop('ash-old')).toMatchObject({ pack: 'small_appliance' })
  })

  it.each([
    ['weapons', 1],
    ['constructor', 2],
    ['__proto__', 3],
    ['lighting2', 4],
    ['%00', 5],
    ['', 6],
  ])('the bad cookie "%s" is ignored (guard)', async (value, n) => {
    const slug = `bad-cookie-${n}`
    expect((await (await ready(slug))({}, `join_industry=${value}`)).status).toBe(200)
    expect(await shop(slug)).toMatchObject({ pack: 'lighting' })
  })

  it.each(TEN)('a link that names %s is kept for the sign-up that follows, and its choice wins over the cookie', async (code) => {
    const cookie = await cookieOf(`?industry=${code}`)
    expect(cookie).toMatch(/^join_industry=/)
    const [kept, changed] = [slugOf('kept', code), slugOf('over', code)]
    expect((await (await ready(kept))({}, `locale=en; ${cookie}`)).status).toBe(200)
    expect(await shop(kept)).toMatchObject({ pack: code })
    const other = code === 'machinery' ? 'furniture' : 'machinery'
    expect((await (await ready(changed))({ industry: other }, cookie)).status).toBe(200)
    expect(await shop(changed)).toMatchObject({ pack: other })
  })

  it.each(['constructor', '__proto__', 'weapons'])('a link that names %s leaves no cookie (guard)', async (value) => {
    expect(await cookieOf(`?industry=${value}`)).toBe('')
  })

  it.each(TEN)('the website hands %s over through /join and the login page to /signup', async (code) => {
    const { industry } = parseMarketingJoinHandoff(buildJoinWizardHref({ industry: code as never }).split('?')[1])
    const login = new URL(buildSignupHandoffUrl(ORIGIN, { industry, locale: 'en' }) ?? '')
    const page = (await LoginPage({ searchParams: Promise.resolve(Object.fromEntries(login.searchParams)) })) as ReactElement
    const href = /href="(\/signup[^"]*)"/.exec(renderToStaticMarkup(h('div', null, page)))?.[1]?.replaceAll('&amp;', '&') ?? ''
    const named = new URL(href, ORIGIN).searchParams.get('industry')
    expect(named === 'appliances' ? 'small_appliance' : named).toBe(code)
  })
})
