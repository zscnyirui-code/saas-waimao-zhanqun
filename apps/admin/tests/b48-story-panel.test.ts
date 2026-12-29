// @vitest-environment happy-dom
// What /content/company says about the story on the company page, and what one press does.
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import en from '@/app/content/company/messages.en.json'
import zh from '@/app/content/company/messages.zh-CN.json'
import { StoryPagePanel } from '@/app/content/company/story-page-panel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it.each([
  [zh, 'add', '添加到公司页', false],
  [en, 'edited', 'Replace with the confirmed story', true],
] as const)('%#: %s', async (copy, placement, action, replaceEdited) => {
  const sent: unknown[] = []
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true, pageId: 'p1' })
    }
    return Response.json({ pageId: 'p1', canEdit: true, locales: [{ locale: 'en', placement, draftVersion: 3 }] })
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(StoryPagePanel, { copy: copy as typeof zh, revision: 'r1' })))
  const button = host.querySelector('button') as HTMLButtonElement
  expect(button.textContent).toBe(action)
  await act(async () => button.click())
  expect(sent).toEqual([{ locale: 'en', expectedDraftVersion: 3, ...(replaceEdited ? { replaceEdited } : {}) }])
  expect(host.querySelector('[role="status"]')?.textContent).toContain(copy.storyPage.added)
  expect(host.querySelector('a[href="/editor?pageId=p1&locale=en"]')).not.toBeNull()
  expect(host.querySelector('a[href="/site/releases"]')).not.toBeNull()
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('says an older text is shown, with no button', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ pageId: 'p1', canEdit: true, locales: [{ locale: 'en', placement: 'older', draftVersion: 3 }] }))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(StoryPagePanel, { copy: en as typeof zh, revision: 'r1' })))
  expect(host.textContent).toContain(en.storyPage.placement.older)
  expect(host.querySelector('button')).toBeNull()
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
