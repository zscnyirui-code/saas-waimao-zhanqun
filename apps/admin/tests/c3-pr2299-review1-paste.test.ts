// @vitest-environment happy-dom
// PR #2299, review round 1, R6: what is pasted into the box for formatted text. A table keeps its figures apart, a broken link
// breaks nothing, and a link the site does not take is left out with a word to the merchant.
import { richTextSchema } from '@platform/sitespec'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { boxText, element, enter, hero, linesOf, pageOf, paste, reopen, section, stored, text } from './c3-pr2299-review1-box.ts'
import { closeEditor, loadParts, openEditor, select, settle } from './c3-pr2299-window.ts'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ saveDraftAction: async () => ({ ok: true, draftVersion: 8 }), previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

const TEXT = 1
const open = async (locale: 'en' | 'zh-CN' = 'en') => {
  await openEditor({ page: pageOf(hero, section('RichText', 'text', text('Before'))), locale, props: { uiLocale: locale } })
  await select(TEXT)
  await enter()
}
/** What is said beside the box or in a toast */
const said = () =>
  [
    ...(element().closest('[data-tiptap-editor]')?.parentElement?.querySelectorAll('[role="alert"], [role="status"]') ?? []),
    ...document.querySelectorAll('[data-sonner-toast]'),
  ]
    .map((part) => part.textContent ?? '')
    .join('\n')
const storedLinks = () => [...JSON.stringify(stored(TEXT)).matchAll(/"href":"([^"]*)"/g)].map(([, href]) => href)

beforeAll(loadParts, 60_000)
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

describe('a pasted table', () => {
  const ROWS = [
    ['Model', 'Power', 'Price'],
    ['A1', '10', '25'],
    ['B2', '20', '40'],
  ]
  const table = (cell: (words: string, row: number) => string) =>
    `<table><tbody>${ROWS.map((row, n) => `<tr>${row.map((words) => cell(words, n)).join('')}</tr>`).join('')}</tbody></table>`
  it.each([
    ['of a web page', table((words, row) => (row ? `<td>${words}</td>` : `<th>${words}</th>`))],
    ['of Word, with a paragraph in every cell', table((words) => `<td><p>${words}</p></td>`)],
    ['with line breaks between its tags', table((words) => `\n  <td>${words}</td>\n`)],
  ])('%s keeps its rows on lines of their own and its cells apart', async (_name, html) => {
    await open()
    await paste(`<p>Above</p>${html}<p>Below</p>`)
    const lines = linesOf(stored(TEXT)).filter((line) => line.trim())
    // something to see between two cells, and not only a word of the next one
    const row = (cells: string[]) => new RegExp(`^${cells.join('(?:\\s*[|,;:/·•–—-]\\s*|\\t+|\\s{2,})')}$`)
    expect(ROWS.map((cells) => lines.filter((line) => row(cells).test(line.trim())).length)).toEqual([1, 1, 1])
    expect(lines.filter((line) => /Above|Below/.test(line))).toEqual([expect.stringMatching(/Above$/), 'Below'])
    expect(richTextSchema.safeParse(stored(TEXT)).success).toBe(true)
    const shown = boxText()
    await reopen(TEXT)
    expect(boxText()).toBe(shown)
  })
})

describe('a pasted link', () => {
  it.each([
    ['no JSON', '{oops'],
    ['empty', ''],
    ['of another kind', '{"kind":"nowhere"}'],
    ['a number', '5'],
    ['a page without a number', '{"kind":"page","pageId":"x"}'],
    ['a script', '{"kind":"url","href":"javascript:alert(1)"}'],
  ])('with a broken note of where it goes (%s) keeps its words', async (_name, note) => {
    await open()
    await paste(`<p>Our <a href="https://example.com/x" data-site-link="${note.replaceAll('"', '&quot;')}">catalogue</a> here</p>`)
    expect(boxText()).toContain('Our catalogue here')
    expect(linesOf(stored(TEXT)).join('\n')).toContain('Our catalogue here')
    expect(richTextSchema.safeParse(stored(TEXT)).success).toBe(true)
    expect(storedLinks()).toEqual(['https://example.com/x'])
  })

  it.each([
    ['http', 'http://example.com/x'],
    ['a path', '/products'],
    ['a file beside the page', 'price.html'],
  ])('that the site does not take (%s) leaves its words and says so', async (_name, href) => {
    await open()
    await paste(`<p>Our <a href="${href}">catalogue</a> here</p>`)
    expect(linesOf(stored(TEXT)).join('\n')).toContain('Our catalogue here')
    expect(storedLinks()).toEqual([])
    expect(element().querySelector('a')).toBeNull()
    expect(said()).toMatch(/\blinks?\b/i)
  })

  it('that was left out is said in Chinese too', async () => {
    await open('zh-CN')
    await paste('<p>Our <a href="http://example.com/x">catalogue</a> here</p>')
    expect(said()).toMatch(/链接/)
  })

  it('that is safe is kept without a word', async () => {
    await open()
    await paste('<p>Our <a href="https://example.com/x">catalogue</a> and <a href="mailto:a@example.com">mail</a></p>')
    await settle(200)
    expect(storedLinks()).toEqual(['https://example.com/x', 'mailto:a@example.com'])
    expect(said()).toBe('')
  })
})
