// @vitest-environment happy-dom
// A colour this page cannot change is refused with the way to change it, and no line claims every pair passes.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ProfileBrandWorkbench } from '@/app/settings/profile-brand/profile-brand-workbench'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/settings/profile-brand' }))

it.each([
  ['en', 'onAccent/accent', true],
  ['zh-CN', 'textMuted/surface', true],
  ['en', 'onPrimary/primary', false],
] as const)('%s: %s refused', async (locale, pair, elsewhere) => {
  const sent: { fonts: unknown; was?: { fonts: unknown } }[] = []
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push(JSON.parse(String(init.body)))
    return Response.json(init?.method === 'POST' ? { saved: true, colorsNotSaved: [pair] } : { saved: true })
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () =>
    root.render(
      h(ProfileBrandWorkbench, {
        locale,
        autoFetch: false,
        workspaceSummary: { workspaceShortRef: 'ORG-1', memberShortRef: 'MBR-1', role: 'OWNER', scopeKey: 's' } as never,
        initialBrandDraft: {
          primaryColor: '#1d4ed8',
          onPrimaryColor: '#ffffff',
          backgroundColor: '#ffffff',
          textColor: '#0f172a',
          headingFont: 'inter',
          bodyFont: 'inter',
        },
      }),
    ),
  )
  const passed = () => host.querySelector('[data-contrast-gate="pass"]')
  // the passing line speaks of the colours checked here, never of every pair on the site
  expect(passed()?.textContent).not.toMatch(/All brand color pairs|全部品牌色/)
  const heading = host.querySelector<HTMLSelectElement>('select[name="headingFont"]')
  expect(heading).not.toBeNull()
  await act(async () => {
    if (!heading) return
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(heading, 'manrope')
    heading.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const save = [...host.querySelectorAll('[data-section="brand-archive"] button')].at(-1) as HTMLButtonElement
  await act(async () => save.click())
  expect(sent[0]).toMatchObject({ fonts: { heading: 'manrope', body: 'inter' }, was: { fonts: { heading: 'inter', body: 'inter' } } })
  const refusal = host.querySelector('[data-colors-not-saved]')
  expect(refusal?.querySelector('a[href="/site/theme"]') !== null).toBe(elsewhere)
  expect(passed()).toBeNull()
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
