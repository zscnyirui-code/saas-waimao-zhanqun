// @vitest-environment happy-dom
// The company name typed on the website's /join page must be filled in on merchant sign-up. The email is not
// carried over: /join promises that it is never added to the URL.
import { resolve } from 'node:path'
import { act, type ComponentType, createElement as h, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), locale: { current: 'en' } }))
vi.mock('@/server/session', () => ({ currentSession: async () => null }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale.current }))

import SignupPage from '@/app/signup/page'

const ADMIN = 'https://admin.neutral-host.test'
const COMPANY = 'Müller & 明辉 Lighting #1'
const EMAIL = 'owner+export@join-carry.test'
const browser = window as unknown as { happyDOM: { setURL(url: string): void } }

let tdb: TestDb
let host: HTMLDivElement
let root: Root
let JoinFunnel: ComponentType<Record<string, unknown>>

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  // A computed path keeps the website's own "@/" alias out of this app's type check
  const joinPath = resolve(import.meta.dirname, '../../www/src/components/join-funnel.tsx')
  JoinFunnel = ((await import(/* @vite-ignore */ joinPath)) as { JoinFunnel: typeof JoinFunnel }).JoinFunnel
}, 120_000)
afterAll(async () => tdb.close())

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function open(url: string, node: ReactNode) {
  if (root) await act(async () => root.unmount())
  host?.remove()
  browser.happyDOM.setURL(url)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(node))
}

const field = (selector: string) => host.querySelector(selector) as HTMLInputElement
async function type(selector: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field(selector), value)
    field(selector).dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** Fills in /join, presses the given button there and returns the address the browser goes to. */
async function leaveJoin(action: string, details = { company: COMPANY, email: EMAIL }): Promise<URL> {
  await open('https://www.neutral-host.test/join', h(JoinFunnel, { locale: 'en', adminUrl: ADMIN, enableLiveSignup: true }))
  await type('#join-company', details.company)
  await type('#join-email', details.email)
  await act(async () => (host.querySelector('button[type=submit]') as HTMLButtonElement).click())
  const link = host.querySelector(`a[data-action="${action}"]`) as HTMLAnchorElement
  const stay = (event: Event) => event.preventDefault()
  document.addEventListener('click', stay)
  await act(async () => link.click())
  document.removeEventListener('click', stay)
  return new URL(link.href)
}

async function openSignup(url: URL) {
  await open(url.href, await SignupPage({ searchParams: Promise.resolve(Object.fromEntries(url.searchParams)) }))
}

const filledIn = () => ({ company: field('input[name="workspaceName"]').value, email: field('input[name="email"]').value })

/** /join promises "your email is never added to the URL": not plain, not percent-encoded, not base64 or hex. */
function expectNoEmail(url: string, email = EMAIL) {
  const forms = [url, decodeURIComponent(url), decodeURIComponent(decodeURIComponent(url))].map((text) => text.toLowerCase())
  const hidden = (['base64', 'base64url', 'hex'] as const).map((encoding) => Buffer.from(email).toString(encoding).replace(/=+$/, '').toLowerCase())
  for (const text of forms) for (const part of [...email.split('@'), ...hidden]) expect(text).not.toContain(part)
}

it.each(['en', 'zh-CN'])('fills in the company typed on /join and keeps the email out of the address (%s)', async (locale) => {
  mocks.locale.current = locale
  const url = await leaveJoin('open-live-signup')
  expect(url.pathname).toBe('/signup')
  expectNoEmail(url.href)
  // What the server and its access log see
  expect(decodeURIComponent(url.pathname + url.search)).not.toContain('明辉')

  await openSignup(url)
  expect(filledIn()).toEqual({ company: COMPANY, email: '' })
  // The company does not stay in the address bar, and the rest of the address is kept
  expect(window.location.href).toBe(`${ADMIN}${url.pathname}${url.search}`)
})

it('carries the corrected company name and lets the merchant change it', async () => {
  await leaveJoin('open-live-signup', { company: 'First Name Co', email: EMAIL })
  await openSignup(await leaveJoin('open-live-signup', { company: 'Second Name Co', email: EMAIL }))
  expect(filledIn()).toEqual({ company: 'Second Name Co', email: '' })

  await type('input[name="workspaceName"]', 'Third Name Co')
  expect(filledIn().company).toBe('Third Name Co')
})

it('opens empty without /join, and the sign-in link carries no details', async () => {
  const login = await leaveJoin('continue-to-console')
  expect(login.pathname).toBe('/login')
  expectNoEmail(login.href)
  expect(decodeURIComponent(login.href)).not.toContain('明辉')
  await openSignup(new URL(`${ADMIN}/signup`))
  expect(filledIn()).toEqual({ company: '', email: '' })
})
