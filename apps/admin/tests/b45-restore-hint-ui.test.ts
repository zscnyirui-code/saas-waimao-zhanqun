// @vitest-environment happy-dom
// The editor reloads after a version restore: the warning about a deleted picture must still be there.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const HINT = 'This picture was deleted. Choose another picture, then save.'
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: vi.fn(), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'me', expiresAt: '2030-01-01T00:00:00.000Z' }),
  renewLockAction: async () => ({ ok: true, renewed: true }),
  releaseLockAction: async () => ({ ok: true, released: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  versionHistoryAction: async () => ({
    ok: true,
    currentDraftVersion: 10,
    versions: [
      { version: 10, authorType: 'USER', createdAt: '2026-12-13T09:30:00.000Z' },
      { version: 9, authorType: 'USER', createdAt: '2026-12-13T09:10:00.000Z' },
    ],
    nextBefore: null,
  }),
  versionDiffAction: vi.fn(),
  restoreVersionAction: async () => ({ ok: true, draftVersion: 11, restoredFrom: 9, hint: 'This picture was deleted. Choose another picture, then save.' }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  createPageAction: vi.fn(),
  duplicatePageAction: vi.fn(),
  renamePageRouteAction: vi.fn(),
  deletePageAction: vi.fn(),
}))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))

import { EditorClient } from '@/app/editor/editor-client'

it('shows the hint on the reloaded editor, once', async () => {
  vi.spyOn(window.location, 'assign').mockImplementation(() => {})
  const host = document.body.appendChild(document.createElement('div'))
  const mount = async () => {
    const root = createRoot(host)
    const editor = h(EditorClient, {
      initialPage: { root: { props: { title: 'A' } }, content: [] },
      locale: 'en',
      requiredBlockIds: [],
      persisted: { pageId: 'b4500000-0000-4000-8000-000000000001', draftVersion: 10 },
    })
    await act(async () => root.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never, editor)))
    await act(async () => {})
    return root
  }
  const first = await mount()
  const restore = [...host.querySelectorAll('button')].find((b) => /restore/i.test(b.textContent ?? ''))
  expect(restore).toBeTruthy()
  await act(async () => restore?.click())
  await act(async () => first.unmount())
  const second = await mount()
  expect(host.textContent).toContain(HINT)
  await act(async () => second.unmount())
  const third = await mount()
  expect(host.textContent).not.toContain(HINT)
  await act(async () => third.unmount())
})
