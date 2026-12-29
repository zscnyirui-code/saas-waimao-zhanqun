// @vitest-environment happy-dom
// B5-09: a page that still names a picture which is gone says so for as long as it does, not only once.
import { MESSAGES } from '@platform/i18n'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { demoHomePage, requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'
import { missingPictures } from '@/server/asset-uses'

vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/actions', () => ({}))

const GONE = 'b4600000-0000-4000-8000-000000000001'
const HERE = 'b4600000-0000-4000-8000-000000000002'
const SAMPLE = '00000000-0000-4000-8000-00000000a101'

it('lists the pictures a page names that the library does not have', async () => {
  const asked: unknown[][] = []
  const tx = {
    query: async (_: string, params: unknown[]) => {
      asked.push(params)
      return { rows: [{ id: HERE }] }
    },
  }
  const doc = { a: { image: { assetId: GONE.toUpperCase() } }, b: [{ assetId: HERE }, { assetId: SAMPLE }] }
  expect(await missingPictures(tx as never, 't', doc)).toEqual([GONE])
  expect(asked[0]?.[1]).toEqual(expect.arrayContaining([GONE, HERE]))
  expect(asked[0]?.[1]).not.toContain(SAMPLE)
})

it.each([
  ['en', 'no longer in your library'],
  ['zh-CN', '已经不在素材库'],
] as const)('keeps saying so on the editor while the page names it (%s)', async (locale, words) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', async () => Response.json({ code: 'not_found' }, { status: 404 }))
  const page = demoHomePage(locale)
  Object.assign(page.content[0]?.props ?? {}, { image: { assetId: HERE, alt: 'x' } })
  for (const [missing, shown] of [
    [[HERE], true],
    [[GONE], false],
  ] as const) {
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const editor = h(EditorClient, { initialPage: page, locale, requiredBlockIds: requiredBlockIdsOf(page), missingPictures: missing })
    await act(async () => root.render(h(NextIntlClientProvider, { locale, messages: MESSAGES[locale], timeZone: 'UTC' } as never, editor)))
    const note = host.querySelector('[data-editor-missing-picture]')
    expect(Boolean(note)).toBe(shown)
    if (shown) expect(note?.textContent).toContain(words)
    await act(async () => root.unmount())
    host.remove()
  }
  vi.unstubAllGlobals()
})
