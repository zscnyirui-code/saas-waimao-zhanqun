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
  // the company page is closed in the editor: the way to see the draft is a preview
  expect(host.querySelector('a[href="/site/share-preview"]')).not.toBeNull()
  expect(host.querySelector('a[href^="/editor"]')).toBeNull()
  expect(host.querySelector('a[href="/site/releases"]')).not.toBeNull()
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('says an older text is shown, offering only to remove it', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ pageId: 'p1', canEdit: true, locales: [{ locale: 'en', placement: 'older', draftVersion: 3 }] }))
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(StoryPagePanel, { copy: en as typeof zh, revision: 'r1' })))
  expect(host.textContent).toContain(en.storyPage.placement.older)
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual([en.storyPage.remove])
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it.each([
  ['current', false, [{ action: 'remove', locale: 'en', expectedDraftVersion: 3 }]],
  ['edited', true, [{ action: 'remove', locale: 'en', expectedDraftVersion: 3, replaceEdited: true }]],
] as const)('removes the section (%s), asking first when it was edited', async (placement, edited, expected) => {
  const sent: unknown[] = []
  vi.stubGlobal('fetch', async (_: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)))
      return Response.json({ ok: false, code: 'locked', holder: 'Kim' }, { status: 409 })
    }
    return Response.json({ pageId: 'p1', canEdit: true, locales: [{ locale: 'en', placement, draftVersion: 3, edited }] })
  })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  await act(async () => root.render(h(StoryPagePanel, { copy: en as typeof zh, revision: 'r1' })))
  await act(async () => (host.querySelector('[data-action="story-page-remove"]') as HTMLButtonElement).click())
  if (edited) {
    expect(sent).toEqual([])
    await act(async () => (host.querySelector('[data-action="story-page-remove-confirm"]') as HTMLButtonElement).click())
  }
  expect(sent).toEqual(expected)
  expect(host.textContent).toContain('Kim is editing the company page.')
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
