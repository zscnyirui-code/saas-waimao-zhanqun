// @vitest-environment happy-dom
// Sign-up asks for the industry: ten choices, none made for the visitor unless the link named one, and nothing is sent
// before one is chosen. An earlier visit chooses nothing: the proxy forgets it before the page is asked.
// The real page component with the real form.
import { INDUSTRY_NAMES, SIGNUP_INDUSTRIES } from '@platform/core/industries'
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { onPlatform, SAYS, TEN } from './w2-industry-kit'

const ctx = vi.hoisted(() => ({ locale: 'en' as 'en' | 'zh-CN', cookies: {} as Record<string, string> }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => ctx.locale }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (Object.hasOwn(ctx.cookies, name) ? { name, value: ctx.cookies[name] } : undefined),
    has: (name: string) => Object.hasOwn(ctx.cookies, name),
  }),
  headers: async () => new Headers(),
}))
vi.mock('@/server/session', () => ({ currentSession: async () => null }))
vi.mock('@/server/signup-pg', () => ({ loadEffectiveLegalDocsViaRpc: async () => null }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('@/server/verification-mail', () => ({ isVerificationMailConfigured: () => false }))

import SignupPage from '@/app/signup/page'
import { SignupWorkbench } from '@/app/signup/signup-workbench'

let host: HTMLDivElement
let root: Root
const fetcher = vi.fn<typeof fetch>()
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(() => {
  ctx.locale = 'en'
  ctx.cookies = {}
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fetcher
    .mockReset()
    .mockImplementation(async (url) =>
      String(url).endsWith('/email-code')
        ? json({ challengeId: 'chg_trade_1', devCode: '135790', mailSent: true, expiresInSec: 600, cooldownSec: 60 })
        : json({ code: 'slug_conflict' }, 409),
    )
  vi.stubGlobal('fetch', fetcher)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

const show = (node: ReactElement) => act(async () => root.render(h('div', null, node)))
const open = async (params: Record<string, string> = {}) => show((await SignupPage({ searchParams: Promise.resolve(params) })) as ReactElement)
const group = () => {
  const el = host.querySelector<HTMLFieldSetElement>('fieldset[data-signup-industry]')
  if (!el) throw new Error('the form has no industry question')
  return el
}
const radios = () => [...group().querySelectorAll<HTMLInputElement>('input[type="radio"][name="industry"]')]
const radio = (code: string) => {
  const el = radios().find((r) => r.value === code)
  if (!el) throw new Error(`no choice for ${code}`)
  return el
}
const nameOf = (r: HTMLInputElement) => (r.labels?.[0] ?? r.closest('label'))?.textContent?.trim() ?? ''
const chosen = () =>
  radios()
    .filter((r) => r.checked)
    .map((r) => r.value)
const type = (name: string, value: string) => {
  const input = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)
  if (!input) throw new Error(`no ${name} field`)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const click = async (action: string) => act(async () => host.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)?.click())
/** Everything but the industry */
async function fillRest() {
  await act(async () => type('email', 'owner@oak-chairs.test'))
  await click('send-email-code')
  await act(async () => {
    type('code', '135790')
    type('workspaceName', 'Oak Chairs')
    type('workspaceSlug', 'oak-chairs')
    for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) if (!box.checked) box.click()
  })
}
const sent = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith('/api/signup/complete')).map(([, init]) => JSON.parse(String(init?.body)))

describe('the industry question on /signup', () => {
  it.each([
    ['en', 0],
    ['zh-CN', 1],
  ] as const)('offers the ten trades by name and picture in %s, with none chosen', async (locale, at) => {
    ctx.locale = locale
    await open()
    expect(
      radios()
        .map((r) => r.value)
        .sort(),
    ).toEqual(TEN)
    for (const code of TEN) expect(nameOf(radio(code)), code).toMatch(SAYS[code]?.[at] as RegExp)
    // ten different drawings, none of them read out
    const drawings = radios().map((r) => (r.labels?.[0] ?? r.closest('label'))?.querySelector('svg'))
    expect(new Set(drawings.map((svg) => svg?.innerHTML)).size).toBe(10)
    for (const svg of drawings) expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(chosen()).toEqual([])
  })

  it.each(['en', 'zh-CN'] as const)('names them as the shared list does and in its order (%s)', async (locale) => {
    ctx.locale = locale
    await open()
    expect(radios().map((r) => [r.value, nameOf(r)])).toEqual(SIGNUP_INDUSTRIES.map((code) => [code, INDUSTRY_NAMES[code][locale]]))
  })

  it.each([
    ['en', /industry/i, /closest/i, /chang/i],
    ['zh-CN', /行业/, /接近/, /更改|修改|更换/],
  ] as const)('says in %s what is asked, what to do without an exact match, and that it can be changed', async (locale, question, closest, later) => {
    ctx.locale = locale
    await open()
    expect(group().querySelector('legend')?.textContent).toMatch(question)
    expect(group().textContent).toMatch(closest)
    expect(group().textContent).toMatch(later)
  })

  it.each<[string, string]>([...TEN.map((code): [string, string] => [code, code]), ['appliances', 'small_appliance']])(
    'has %s chosen when the link names it',
    async (named, code) => {
      await open({ industry: named })
      expect(chosen()).toEqual([code])
    },
  )

  it.each(['textiles', 'appliances'])('has nothing chosen for the trade of an earlier visit (%s); a link still chooses', async (stored) => {
    ctx.cookies = { join_industry: stored }
    await open()
    expect(chosen()).toEqual([])
    await show(h('p'))
    await open({ industry: 'machinery' })
    expect(chosen()).toEqual(['machinery'])
  })

  it.each(['chemicals', 'constructor', '__proto__', '"><script>'])('has nothing chosen for the unknown value %s, from a link or a cookie', async (value) => {
    await open({ industry: value })
    expect(chosen()).toEqual([])
    await show(h('p'))
    ctx.cookies = { join_industry: value }
    await open()
    expect(chosen()).toEqual([])
    expect(host.querySelector('script')).toBeNull()
  })

  it.each(['en', 'zh-CN'] as const)('sends nothing without a choice, says so at the question and goes there (%s)', async (locale) => {
    ctx.locale = locale
    await open()
    await fillRest()
    expect(group().getAttribute('aria-invalid') ?? radios()[0]?.getAttribute('aria-invalid') ?? 'false').toBe('false')
    await click('complete-signup')
    expect(sent()).toEqual([])
    expect(document.activeElement).toBe(radios()[0])
    const invalid = [group(), ...radios()].filter((el) => el.getAttribute('aria-invalid') === 'true')
    expect(invalid.length).toBeGreaterThan(0)
    const described = [group(), ...radios()].flatMap((el) => (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean))
    const alert = [...host.querySelectorAll<HTMLElement>('[role="alert"]')].find((el) => el.id && described.includes(el.id))
    expect(alert?.textContent).toMatch(locale === 'en' ? /industry/i : /行业/)
    // above the first choice, which has the focus: on a phone the ten choices are taller than the screen
    expect(group().contains(alert ?? null)).toBe(true)
    for (const r of radios()) expect(alert?.compareDocumentPosition(r), r.value).toBe(Node.DOCUMENT_POSITION_FOLLOWING)

    // choosing one is enough: the message goes and the same form is sent
    await act(async () => radio('furniture').click())
    expect(alert?.isConnected && alert.textContent ? alert.textContent : '').toBe('')
    expect([group(), ...radios()].filter((el) => el.getAttribute('aria-invalid') === 'true')).toEqual([])
    await click('complete-signup')
    expect(sent()).toMatchObject([{ workspaceSlug: 'oak-chairs', industry: 'furniture' }])
  })

  it('sends the trade chosen last, not the one from the link', async () => {
    await open({ industry: 'lighting' })
    await fillRest()
    await act(async () => radio('packaging').click())
    expect(chosen()).toEqual(['packaging'])
    await click('complete-signup')
    expect(sent()).toMatchObject([{ industry: 'packaging' }])
  })

  it('sends a trade that came with an old website link (guard)', async () => {
    await open({ industry: 'appliances' })
    await fillRest()
    await click('complete-signup')
    expect(sent()).toHaveLength(1)
    // the server takes both for the same trade
    expect(['small_appliance', 'appliances']).toContain(sent()[0]?.industry)
  })
})

describe('the sign-up form mounted without a list of trades', () => {
  it('asks nothing and sends no industry, as before (guard)', async () => {
    await show(h(SignupWorkbench, { locale: 'en', mailTransportMode: 'local_dev' }))
    expect(host.querySelector('[data-signup-industry], input[name="industry"]')).toBeNull()
    await fillRest()
    await click('complete-signup')
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).not.toHaveProperty('industry')
  })
})

describe('the names', () => {
  let tdb: TestDb
  const { sql } = onPlatform(() => tdb)
  beforeAll(async () => {
    tdb = await createTestDb()
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it.each(['en', 'zh-CN'] as const)('of the six trades new in the database are the ones the form shows (%s)', async (locale) => {
    ctx.locale = locale
    await open()
    const stored = await sql<{ code: string; name: string }>(
      `SELECT code, names ->> $1 AS name FROM industry_pack WHERE code = ANY($2::text[]) ORDER BY code`,
      [locale, TEN.filter((c) => !['lighting', 'small_appliance', 'machinery', 'furniture'].includes(c))],
    )
    expect(stored).toHaveLength(6)
    for (const { code, name } of stored) expect(nameOf(radio(code)), code).toContain(name)
  })
})
