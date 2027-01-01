// @vitest-environment happy-dom
// The industry on /signup?industry= (carried from a template on the public site) is sent when the workspace is created.
import { act, createElement as h, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('@/server/session', () => ({ currentSession: async () => null }))
vi.mock('@/server/signup-pg', () => ({ loadEffectiveLegalDocsViaRpc: async () => null }))
vi.mock('@/server/on-page-code', () => ({ mayShowCodeOnPage: async () => true }))
vi.mock('@/server/verification-mail', () => ({ isVerificationMailConfigured: () => false }))

import SignupPage from '@/app/signup/page'

let host: HTMLDivElement
let root: Root
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const fetcher = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fetcher.mockReset()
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

const type = (name: string, value: string) => {
  const input = host.querySelector<HTMLInputElement>(`input[name="${name}"]`)
  if (!input) throw new Error(`no ${name} field`)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
const click = async (action: string) => act(async () => host.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`)?.click())

const radios = () => [...host.querySelectorAll<HTMLInputElement>('[data-signup-industry] input[type="radio"][name="industry"]')]
const chosen = () =>
  radios()
    .filter((r) => r.checked)
    .map((r) => r.value)
const requests = () => fetcher.mock.calls.map(([url]) => url)

/** Fills in everything but the industry and presses the button */
async function submit(params: Record<string, string>) {
  fetcher.mockResolvedValueOnce(json({ challengeId: 'chg_template_1', devCode: '135790', mailSent: true, expiresInSec: 600, cooldownSec: 60 }))
  fetcher.mockResolvedValueOnce(json({ code: 'slug_conflict' }, 409))
  const page = (await SignupPage({ searchParams: Promise.resolve(params) })) as ReactElement
  await act(async () => root.render(h('div', null, page)))
  await act(async () => type('email', 'owner@oak-kettles.test'))
  await click('send-email-code')
  await act(async () => {
    type('code', '135790')
    type('workspaceName', 'Oak Kettles')
    type('workspaceSlug', 'oak-kettles')
    for (const box of host.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-legal-checkbox]')) if (!box.checked) box.click()
  })
  await click('complete-signup')
}
function sentBody() {
  expect(requests()).toEqual(['/api/signup/email-code', '/api/signup/complete'])
  return JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body)) as Record<string, unknown>
}

it.each([
  ['lighting', 'lighting'],
  ['appliances', 'small_appliance'],
])('sends the %s template the visitor picked, shown as the chosen industry', async (industry, code) => {
  await submit({ industry })
  expect(chosen()).toEqual([code])
  expect(sentBody()).toMatchObject({ workspaceSlug: 'oak-kettles', industry: code })
})

it.each([{ industry: 'chemicals' }, {}])('chooses nothing for %j and sends nothing until the visitor has chosen', async (params) => {
  await submit(params as Record<string, string>)
  expect(radios()).toHaveLength(10)
  expect(chosen()).toEqual([])
  expect(requests()).toEqual(['/api/signup/email-code'])
  await act(async () =>
    radios()
      .find((r) => r.value === 'textiles')
      ?.click(),
  )
  await click('complete-signup')
  expect(sentBody()).toMatchObject({ workspaceSlug: 'oak-kettles', industry: 'textiles' })
})
