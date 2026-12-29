// @vitest-environment happy-dom
// Batch 47: a link to /help#help-support-tickets from another admin page opened the help page at the top. The form
// section brings itself into view when the address names it.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { HelpChangelogSupportWorkbench } from '@/app/help/help-workbench'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => '/help',
  useSearchParams: () => new URLSearchParams(),
}))

it('scrolls to the ticket form only when the address asks for it', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 500 }))
  const scrolled: string[] = []
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.id)
  }
  for (const hash of ['', '#help-support-tickets']) {
    window.location.hash = hash
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => root.render(h(HelpChangelogSupportWorkbench, { locale: 'en' })))
    expect(scrolled).toEqual(hash ? ['help-support-tickets'] : [])
    act(() => root.unmount())
    host.remove()
  }
})
