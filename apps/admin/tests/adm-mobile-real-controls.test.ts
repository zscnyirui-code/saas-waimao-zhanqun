// @vitest-environment happy-dom
// Mobile pages: the stop switch is read from and written to the server, a forbidden section says so, and /more names the signed-in member.
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { MobileApprovalWorkbench } from '@/components/mobile/mobile-approval-workbench'
import { MoreGroupedCards } from '@/components/mobile/more-grouped-cards'

vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
const network = vi.fn<typeof fetch>()
let host: HTMLDivElement
let root: Root
let paused = false
let canManage = true
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  paused = false
  canManage = true
  network.mockReset().mockImplementation(async (input, init) => {
    const url = String(input)
    if (url.startsWith('/api/automation/')) {
      if (init?.method === 'POST') paused = url.endsWith('/pause')
      return Response.json({ paused, platformPaused: false, canManage })
    }
    if (url === '/api/merchant/facts') return Response.json({}, { status: 403 })
    if (url === '/api/releases') return Response.json({ site: null, releases: [] })
    return Response.json({ quotes: [] })
  })
  vi.stubGlobal('fetch', network)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

async function render(node: Parameters<Root['render']>[0]) {
  await act(async () => root.render(node))
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
}
const click = async (selector: string) => {
  const el = host.querySelector<HTMLButtonElement>(selector) ?? document.querySelector<HTMLButtonElement>(selector)
  if (!el) throw new Error(`missing ${selector}`)
  await act(async () => el.click())
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
}
const posts = () => network.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => String(url))
const state = () => host.querySelector('[data-approval-section=site]')?.getAttribute('data-site-automation-state')
const workbench = () => h(MobileApprovalWorkbench, { locale: 'en', autoLoad: true, persistAutomation: true })

it('pause and resume write the stored switch, and a reload shows it', async () => {
  await render(workbench())
  expect(state()).toBe('running')
  await click('[data-site-action=pause-automation]')
  await click('[data-automation-action=confirm-pause]')
  expect(state()).toBe('paused')
  await act(async () => root.unmount())
  root = createRoot(host)
  await render(workbench())
  expect(state()).toBe('paused')
  await click('[data-site-action=resume-automation]')
  expect(state()).toBe('running')
  expect(posts()).toEqual(['/api/automation/pause', '/api/automation/resume'])
})

it('a role without the right gets no switch and is told a section is closed to it', async () => {
  canManage = false
  await render(workbench())
  expect(host.querySelector('[data-site-action=pause-automation]')).toBeNull()
  expect(host.querySelector('[data-automation-readonly]')).not.toBeNull()
  expect(host.querySelector('[data-section-forbidden=facts]')?.textContent).toMatch(/cannot view/i)
  expect(host.querySelector('[data-retry-section=facts]')).toBeNull()
})

it('the identity card names the member, role and workspace', async () => {
  await render(h(MoreGroupedCards, { locale: 'en', current: '/more', identity: { name: 'Sam Sales', role: 'SALES', workspace: 'Pay One Ltd' } }))
  const card = host.querySelector('[data-m06-card=identity]')?.textContent
  expect(card).toContain('Sam Sales · Sales')
  expect(card).toContain('Pay One Ltd')
  expect(card).not.toMatch(/identity sync/i)
})
