// @vitest-environment happy-dom
// The brand page sends what it showed along with what is saved, and says plainly that uploaded fonts are not used.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ProfileBrandWorkbench } from '@/app/settings/profile-brand/profile-brand-workbench'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/settings/profile-brand' }))

it.each([
  ['en', 'the website does not use', 'button text on the accent colour'],
  ['zh-CN', '网站不会使用它', '强调色按钮上的文字'],
] as const)('%s', async (locale, words, refused) => {
  const sent: { fonts: unknown; was?: { fonts: unknown } }[] = []
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push(JSON.parse(String(init.body)))
    return Response.json(init?.method === 'POST' ? { saved: true, colorsNotSaved: ['onAccent/accent'] } : { saved: true })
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
  expect(host.textContent).toContain(words)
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
  expect(host.querySelector('[data-colors-not-saved]')?.textContent).toContain(refused)
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
