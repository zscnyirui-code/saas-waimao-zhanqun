// @vitest-environment happy-dom
// An agreement published while the sign-up form is open has to be shown for a new confirmation (A1-09),
// not reported as a subdomain that somebody else took.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), cookie: vi.fn(), locale: { current: 'en' } }))
vi.mock('@/server/session', () => ({ currentSession: async () => null }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('@/server/profile', () => ({ isLocalProfile: () => true }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ set: mocks.cookie }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => mocks.locale.current }))

import { POST as complete } from '@/app/api/signup/complete/route'
import { POST as emailCode } from '@/app/api/signup/email-code/route'
import en from '@/app/signup/messages.en.json'
import zh from '@/app/signup/messages.zh-CN.json'
import SignupPage from '@/app/signup/page'

const ORIGIN = 'https://admin.neutral-host.test'
let tdb: TestDb
let host: HTMLDivElement
let root: Root

const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })
const publish = (type: string, version: string, age: string) =>
  asPlatform(
    `INSERT INTO legal_document_version (doc_type, version, effective_at, requires_reacceptance, summary) VALUES ($1, $2, now() - $3::interval, true, 'test')`,
    [type, version, age],
  )

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  for (const type of ['TERMS', 'PRIVACY', 'DPA', 'AUP']) await publish(type, 'v2.0', '1 day')
}, 120_000)
afterAll(async () => tdb.close())

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM.setURL(`${ORIGIN}/signup`)
  vi.stubGlobal('fetch', (path: string, init: RequestInit) =>
    (path === '/api/signup/complete' ? complete : emailCode)(new Request(new URL(path, ORIGIN), init)),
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

async function type(name: string, value: string) {
  const el = host.querySelector(`input[name="${name}"]`) as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const press = (action: string) => act(async () => (host.querySelector(`button[data-action="${action}"]`) as HTMLButtonElement).click())
const settled = (check: () => void) =>
  vi.waitFor(
    async () => {
      await act(async () => {})
      check()
    },
    { timeout: 20_000 },
  )
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('input[data-legal-checkbox]')]
const acceptAll = () =>
  act(async () => {
    for (const box of boxes()) if (!box.checked) box.click()
  })
const chooseIndustry = (code: string) =>
  act(async () => {
    const radio = host.querySelector<HTMLInputElement>(`[data-signup-industry] input[type="radio"][name="industry"][value="${code}"]`)
    if (!radio) throw new Error(`no industry choice for ${code}`)
    radio.click()
  })
const packOf = async (slug: string) => (await asPlatform<{ pack: string }>('SELECT industry_pack AS pack FROM tenant WHERE slug = $1', [slug]))[0]?.pack
const accepted = (slug: string) =>
  asPlatform<{ doc_type: string; doc_version: string }>(
    'SELECT a.doc_type, a.doc_version FROM legal_acceptance a JOIN tenant t ON t.id = a.tenant_id WHERE t.slug = $1 ORDER BY a.doc_type',
    [slug],
  )

it.each([
  ['en', 'v2.1', en, /versions have updated/],
  ['zh-CN', 'v2.2', zh, /协议版本已更新/],
] as const)('asks to confirm the new version and then finishes the sign-up (%s)', async (locale, version, copy, notice) => {
  mocks.locale.current = locale
  const slug = `reconfirm-${locale.toLowerCase()}`
  const page = await SignupPage({})
  await act(async () => root.render(page))
  await type('email', `owner@${slug}.test`)
  await press('send-email-code')
  await settled(() => expect(host.querySelector('[data-mail-status="local-dev-code"]')).not.toBeNull())
  await type('code', host.querySelector('[data-mail-status="local-dev-code"]')?.textContent?.match(/\d{6}$/)?.[0] ?? '')
  await type('workspaceName', 'Reconfirm Lighting')
  await type('workspaceSlug', slug)
  await chooseIndustry('furniture')
  await acceptAll()

  await publish('TERMS', version, '0 seconds')
  await press('complete-signup')
  await settled(() => expect(host.querySelector('[data-signup-progress]')).toBeNull())

  expect(host.textContent).not.toContain(copy.workspaceStep.slugConflictError)
  expect(host.textContent).toMatch(notice)
  expect(host.querySelector('[data-legal-label="TERMS"]')?.textContent).toContain(`(${version})`)
  expect(boxes().map((box) => box.checked)).toEqual([false, false, false, false])
  // Nothing was created on agreements the merchant had not seen
  expect(await accepted(slug)).toEqual([])
  expect(await asPlatform('SELECT 1 FROM tenant WHERE slug = $1', [slug])).toEqual([])

  await acceptAll()
  await press('complete-signup')
  await settled(() => expect(host.querySelector('[data-signup-state="completed"]')).not.toBeNull())
  expect((await accepted(slug)).find((row) => row.doc_type === 'TERMS')?.doc_version).toBe(version)
  // the industry chosen before the agreements changed is still the one used
  expect(await packOf(slug)).toBe('furniture')
})

const mailedCode = () => host.querySelector('[data-mail-status="local-dev-code"]')?.textContent?.match(/\d{6}$/)?.[0]
const ticked = () => boxes().map((box) => [box.getAttribute('data-legal-checkbox'), box.checked])
const label = (kind: string) => host.querySelector(`[data-legal-label="${kind}"]`)?.textContent
const completeButton = () => host.querySelector('button[data-action="complete-signup"]') as HTMLButtonElement

/** Same routes, without the wait before "resend", and with a count of the sign-up requests that were sent. */
function withoutResendWait() {
  const sent = { complete: 0 }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const request = new Request(new URL(path, ORIGIN), init)
    if (path === '/api/signup/complete') {
      sent.complete += 1
      return complete(request)
    }
    const res = await emailCode(request)
    return Response.json({ ...(await res.json()), cooldownSec: 0 }, { status: res.status })
  })
  return sent
}

it.each([
  ['send-email-code', 'en', 'TERMS', 'v3.1', /versions have updated/],
  ['resend-email-code', 'zh-CN', 'PRIVACY', 'v3.2', /协议版本已更新/],
] as const)('a version that arrives with the code needs a new tick (%s, %s, %s)', async (action, locale, doc, version, notice) => {
  mocks.locale.current = locale
  const sent = withoutResendWait()
  const slug = `ticked-before-${doc.toLowerCase()}`
  const page = await SignupPage({})
  await act(async () => root.render(page))
  await type('email', `owner@${slug}.test`)
  await type('workspaceName', 'Reconfirm Lighting')
  await type('workspaceSlug', slug)
  await chooseIndustry('furniture')
  if (action === 'resend-email-code') {
    await press('send-email-code')
    await settled(() => expect(mailedCode()).toBeDefined())
  }
  await acceptAll()
  expect(boxes().map((box) => box.checked)).toEqual([true, true, true, true])
  expect(label(doc)).not.toContain(`(${version})`)

  await publish(doc, version, '0 seconds')
  await press(action)
  await settled(() => expect(label(doc)).toContain(`(${version})`))
  await type('code', mailedCode() ?? '')

  // Only the document that changed loses its tick
  expect(Object.fromEntries(ticked())).toEqual({ TERMS: true, PRIVACY: true, DPA: true, ACCEPTABLE_USE: true, [doc]: false })
  expect(host.textContent).toMatch(notice)
  expect(completeButton().disabled).toBe(true)
  await act(async () => {
    completeButton()
      .closest('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  expect(sent.complete).toBe(0)

  await acceptAll()
  expect(host.textContent).not.toMatch(notice)
  await press('complete-signup')
  await settled(() => expect(host.querySelector('[data-signup-state="completed"]')).not.toBeNull())
  expect((await accepted(slug)).find((row) => row.doc_type === doc)?.doc_version).toBe(version)
  // the industry chosen before the agreements changed is still the one used
  expect(await packOf(slug)).toBe('furniture')
})

it('keeps the ticks when the code arrives with the versions already shown', async () => {
  mocks.locale.current = 'en'
  withoutResendWait()
  const page = await SignupPage({})
  await act(async () => root.render(page))
  await type('email', 'owner@unchanged.test')
  await acceptAll()
  let previous: string | undefined
  for (const action of ['send-email-code', 'resend-email-code']) {
    await press(action)
    await settled(() => {
      expect(mailedCode()).toBeDefined()
      expect(mailedCode()).not.toBe(previous)
    })
    previous = mailedCode()
    expect(boxes().map((box) => box.checked)).toEqual([true, true, true, true])
    expect(host.textContent).not.toMatch(/versions have updated/)
    expect(completeButton().disabled).toBe(false)
  }
})
