// @vitest-environment happy-dom
// #86: opening a result loads a new page, so recent visits have to outlive the component.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, type ComponentProps, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSearchWorkspaceSummary } from '@/app/search/command-palette/command-palette-model'
import { CommandPaletteWorkbench } from '@/app/search/command-palette/command-palette-workbench'

const summary = (tenant: string, user: string) => buildSearchWorkspaceSummary({ rawTenantId: tenant, rawUserId: user, role: 'OWNER', locale: 'en' })
const ACME = summary('aaaa1111-0000-4000-8000-00000000aaaa', 'cccc1111-0000-4000-8000-00000000cccc')
const OTHER_WORKSPACE = summary('bbbb1111-0000-4000-8000-00000000bbbb', 'cccc1111-0000-4000-8000-00000000cccc')
const OTHER_USER = summary('aaaa1111-0000-4000-8000-00000000aaaa', 'dddd1111-0000-4000-8000-00000000dddd')

let root: Root
let host: HTMLDivElement

async function load(workspaceSummary: ComponentProps<typeof CommandPaletteWorkbench>['workspaceSummary']) {
  // a fresh root each time: nothing survives in React state, like a full page load
  if (root) await act(async () => root.unmount())
  host?.remove()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const intl = { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' }
  await act(async () => root.render(h(NextIntlClientProvider, intl, h(CommandPaletteWorkbench, { locale: 'en', workspaceSummary, onNavigate: () => {} }))))
}

const recent = () =>
  Array.from(host.querySelectorAll('[data-testid="workbench-recent-section"] [data-recent-item]'), (el) => el.getAttribute('data-recent-item'))
const click = (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)?.click())

describe('command palette recent visits', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    sessionStorage.clear()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('are listed after a reload, only for the same member and workspace, until cleared', async () => {
    await load(ACME)
    await click('[data-directory-item]')
    const opened = recent()
    expect(opened).toHaveLength(1)

    await load(ACME)
    expect(recent()).toEqual(opened)

    await load(OTHER_WORKSPACE)
    expect(recent()).toEqual([])
    await load(ACME)
    expect(recent()).toEqual(opened)

    await load(OTHER_USER)
    expect(recent()).toEqual([])
    expect(sessionStorage.length).toBe(0)

    await load(ACME)
    await click('[data-directory-item]')
    await click('[data-testid="workbench-recent-section"] [data-command-action="clear-recent"]')
    await load(ACME)
    expect(recent()).toEqual([])
  })
})
