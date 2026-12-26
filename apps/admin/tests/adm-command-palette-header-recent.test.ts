// @vitest-environment happy-dom
// #86: the header command palette lists the pages this member visited in this workspace.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DESKTOP_NAV } from '@/components/nav'
import { CommandPalette } from '@/components/ui/command-palette'

const ACME = { memberShortRef: 'MBR-1', workspaceShortRef: 'WS-A' }
const OTHER = { memberShortRef: 'MBR-1', workspaceShortRef: 'WS-B' }

let root: Root
let Reloaded: typeof CommandPalette = CommandPalette
let host: HTMLDivElement

async function visit(current: string, recentScope: typeof ACME) {
  if (root) await act(async () => root.unmount())
  host?.remove()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const intl = { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }
  await act(async () => root.render(h(NextIntlClientProvider, intl, h(Reloaded, { items: DESKTOP_NAV, current, recentScope, onNavigate: () => {} }))))
}

const recent = () => Array.from(host.querySelectorAll('[data-recent-item]'), (el) => el.getAttribute('data-recent-item'))

describe('header command palette recent visits', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    sessionStorage.clear()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    Reloaded = CommandPalette
  })

  it('lists earlier pages of the same workspace, newest first, and none from another', async () => {
    await visit('/products', ACME)
    expect(recent()).toEqual([])
    await visit('/quotes', ACME)
    await visit('/wallet', ACME)
    expect(recent()).toEqual(['/quotes', '/products'])

    await visit('/inquiries', OTHER)
    expect(recent()).toEqual([])
    await visit('/site', OTHER)
    expect(recent()).toEqual(['/inquiries'])

    await visit('/products', ACME)
    expect(recent()).toEqual(['/wallet', '/quotes'])
  })

  it('writes nothing to the browser on opening a page, and keeps the list when the page is left', async () => {
    const workspace = { memberShortRef: 'MBR-2', workspaceShortRef: 'WS-C' }
    await visit('/products', workspace)
    expect(sessionStorage.length).toBe(0)
    expect(localStorage.length).toBe(0)

    window.dispatchEvent(new Event('pagehide'))
    expect(Object.values(sessionStorage).join()).toContain('/products')

    // A full page load starts with an empty module, so the list has to come from the tab's storage
    vi.resetModules()
    Reloaded = (await import('@/components/ui/command-palette')).CommandPalette
    await visit('/quotes', workspace)
    expect(recent()).toEqual(['/products'])
  })

  it('focuses the trigger again when the dialog closes', async () => {
    await visit('/products', ACME)
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')
    const dialog = host.querySelector('dialog')
    await act(async () => trigger?.click())
    expect(dialog?.open).toBe(true)
    await act(async () => dialog?.close())
    expect(document.activeElement).toBe(trigger)
  })
})
