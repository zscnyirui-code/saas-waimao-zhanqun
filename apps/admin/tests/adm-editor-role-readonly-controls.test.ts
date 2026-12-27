// @vitest-environment happy-dom
// A role without page.edit sees the editor read-only: save, publish and every field are off, and no AI edit is offered.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: false, message: 'forbidden' }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => h('div', { 'data-ai-panel': true }) }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

import { demoHomePage, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'

it.each([true, false])('canEdit=%s decides whether write controls work', async (canEdit) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as unknown as { happyDOM: { setViewport(size: { width: number; height: number }): void } }).happyDOM.setViewport({
    width: 390,
    height: 844,
  })
  const page = demoHomePage('en')
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const children = h(EditorClient, {
    locale: 'en',
    initialPage: page,
    requiredBlockIds: requiredBlockIdsOf(page),
    persisted: { siteId: 'site', pageId: 'aabbccdd-1010-4020-8030-abcdef012345', draftVersion: 1 },
    canEdit,
  })
  await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC', children })))
  await act(async () => host.querySelector<HTMLButtonElement>('[data-editor-props-toggle]')?.click())
  const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  for (const label of [MESSAGES.en.editor.saveDraft, MESSAGES.en.editor.publish]) expect(button(label)?.disabled, label).toBe(!canEdit)
  // Controls inside a disabled fieldset are disabled by the browser.
  const off = (el: Element | null | undefined) => el?.closest('fieldset')?.disabled === true
  expect(off(host.querySelector('[data-field-input="headline"]'))).toBe(!canEdit)
  expect(off(button(MESSAGES.en.editor.editText))).toBe(!canEdit)
  expect(host.querySelector('[data-ai-panel]') !== null).toBe(canEdit)
  expect(host.querySelector('[data-editor-role-readonly]') !== null).toBe(!canEdit)
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
