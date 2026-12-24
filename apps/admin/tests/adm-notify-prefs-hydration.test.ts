// @vitest-environment happy-dom
// Page item #103: the server cannot see the browser, so the first client render must produce the server's markup.
import { act, createElement as h } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { NotifyPrefsWorkbench } from '@/app/settings/notify-preferences/notify-prefs-workbench'

afterEach(() => vi.unstubAllGlobals())

it('hydrates in a browser that has notification permission without a mismatch', async () => {
  const markup = async () => {
    vi.stubGlobal('window', undefined)
    vi.stubGlobal('navigator', undefined)
    const html = renderToString(h(NotifyPrefsWorkbench, { locale: 'en' }))
    vi.unstubAllGlobals()
    return html
  }
  const host = document.createElement('div')
  host.innerHTML = await markup()
  document.body.append(host)

  vi.stubGlobal('Notification', { permission: 'default' })
  Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true })
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }))
  const mismatches: unknown[] = []
  let root: ReturnType<typeof hydrateRoot> | undefined
  await act(async () => {
    root = hydrateRoot(host, h(NotifyPrefsWorkbench, { locale: 'en' }), { onRecoverableError: (error) => mismatches.push(error) })
  })
  expect(mismatches).toEqual([])
  act(() => root?.unmount())
  host.remove()
})
