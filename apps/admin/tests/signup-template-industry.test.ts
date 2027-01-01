// A template picked on the public site (/templates/appliances) must be the one the new workspace starts with (I7 sign-up
// handoff, A3-01 industry pack). Real www link builders, login page, sign-up route handlers, migrations and compile step.
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { buildTemplateJoinHref } from '../../www/src/components/detail-pages/detail-pages-model'
import { buildSignupHandoffUrl, parseMarketingJoinHandoff } from '../../www/src/components/join-handoff'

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

import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { POST as complete } from '@/app/api/signup/complete/route'
import { POST as emailCode } from '@/app/api/signup/email-code/route'
import LoginPage from '@/app/login/page'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const post = (handler: (r: Request) => Promise<Response>, body: unknown) =>
  handler(new Request(`${ORIGIN}/api/signup`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }))

/** The sign-up link a visitor sees on the login page after following a template's button on the public site. */
async function signupLinkFor(slug: string) {
  const { industry } = parseMarketingJoinHandoff(buildTemplateJoinHref(slug).split('?')[1])
  const login = new URL(buildSignupHandoffUrl(ORIGIN, { industry, locale: 'en' }) ?? '')
  const page = (await LoginPage({ searchParams: Promise.resolve(Object.fromEntries(login.searchParams)) })) as ReactElement
  const href = /href="(\/signup[^"]*)"/.exec(renderToStaticMarkup(h('div', null, page)))?.[1]?.replaceAll('&amp;', '&') ?? ''
  return new URL(href, ORIGIN)
}

describe('template picked on the public site', () => {
  let tdb: TestDb
  const sql = async <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(text, params)).rows
    })
  const packOf = async (slug: string) => (await sql<{ industry_pack: string }>('SELECT industry_pack FROM tenant WHERE slug = $1', [slug]))[0]?.industry_pack

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await sql(`INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary)
      SELECT d, 'v2.0', now() - interval '1 minute', true, d FROM unnest(ARRAY['TERMS','PRIVACY','DPA','AUP']) d`)
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  async function request(slug: string, extra: Record<string, unknown>) {
    const email = `owner@${slug}.test`
    const challenge = (await (await post(emailCode, { email })).json()) as { challengeId: string; devCode: string }
    const body = {
      email,
      challengeId: challenge.challengeId,
      code: challenge.devCode,
      workspaceName: slug,
      workspaceSlug: slug,
      acceptedLegalVersions: ['TERMS', 'PRIVACY', 'DPA', 'ACCEPTABLE_USE'].map((kind) => ({ kind, version: 'v2.0' })),
      ...extra,
    }
    return { body, res: await post(complete, body) }
  }
  async function signUp(slug: string, extra: Record<string, unknown>) {
    const { body, res } = await request(slug, extra)
    expect(res.status, await res.clone().text()).toBe(200)
    return { body, tenantId: ((await res.json()) as { tenantId: string }).tenantId }
  }

  it.each(['lighting', 'appliances'])('the login page keeps the %s template on its sign-up link', async (slug) => {
    const link = await signupLinkFor(slug)
    expect(link.pathname).toBe('/signup')
    expect(link.searchParams.get('industry')).toBe(slug)
  })

  it('the login page drops an unknown industry instead of passing it on', async () => {
    const page = (await LoginPage({ searchParams: Promise.resolve({ industry: '"><script>' }) })) as ReactElement
    expect(renderToStaticMarkup(h('div', null, page))).toContain('href="/signup"')
  })

  it('a sign-up from the small-appliance template gets the small-appliance pack; replay changes nothing', async () => {
    await signUp('oak-lights', { industry: 'lighting' })
    const { body } = await signUp('oak-kettles', { industry: 'appliances' })
    expect(await packOf('oak-kettles')).toBe('small_appliance')
    expect(await packOf('oak-lights')).toBe('lighting')

    const replay = await post(complete, { ...body, industry: 'lighting' })
    expect(replay.status).toBe(401)
    expect(await replay.json()).toEqual({ code: 'invalid_code' })
    expect(await packOf('oak-kettles')).toBe('small_appliance')
    expect(await sql("SELECT 1 FROM tenant WHERE slug LIKE 'oak-%'")).toHaveLength(2)
  })

  it('a request without an industry still signs up with the lighting pack', async () => {
    await signUp('elm-plain', {})
    expect(await packOf('elm-plain')).toBe('lighting')
  })

  it('an unknown industry is refused, opens no workspace and leaves the e-mail code usable', async () => {
    const { body, res } = await request('elm-odd', { industry: 'chemicals' })
    expect([res.status, (await res.json()).code]).toEqual([400, 'invalid_input'])
    expect(await sql("SELECT 1 FROM tenant WHERE slug = 'elm-odd'")).toEqual([])
    expect((await post(complete, { ...body, industry: 'furniture' })).status).toBe(200)
    expect(await packOf('elm-odd')).toBe('furniture')
  })

  it('the new small-appliance site is built with a small-appliance theme before any style is saved', async () => {
    const { tenantId } = await signUp('ash-kettles', { industry: 'appliances' })
    const [row] = await sql<{ user_id: string; site_id: string }>(
      'SELECT m.user_id, s.id AS site_id FROM membership m JOIN site s ON s.tenant_id = m.tenant_id WHERE m.tenant_id = $1',
      [tenantId],
    )
    const built = await assembleMerchantSiteSpecFromDb({
      db: await mocks.getDb(),
      session: { tenantId, userId: String(row?.user_id) },
      siteId: String(row?.site_id),
      activeLocale: 'en',
    })
    expect(getBuiltinThemeById(built.theme.id)?.industry).toBe('small_appliance')
  })
})
