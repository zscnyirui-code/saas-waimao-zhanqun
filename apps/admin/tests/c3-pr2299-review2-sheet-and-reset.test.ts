// @vitest-environment happy-dom
// PR #2299, review round 2. S8: a colour that cannot be taken back, because the text on it could then not be read, is said in
// plain words. S6: on a tablet the sheet has the title of the tool, and the name of the chosen template stays to be seen.
// happy-dom draws nothing: which headings are hidden is worked out from the class names here, and seen in a browser only.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  asPlatform,
  closeDb,
  MAIN,
  newShop,
  onCanvas,
  openDb,
  openShop,
  painted,
  readable,
  serveRoutes,
  showLooks,
  storedTheme,
} from './c3-pr2299-review1-shop.ts'
import { letGo, pass } from './c3-pr2299-review2-doors.ts'
import { click, closeEditor, loadParts, settle, tool, until } from './c3-pr2299-window.ts'

const env = vi.hoisted(() => ({
  session: { tenantId: '', userId: '' },
  getDb: vi.fn(),
  save: vi.fn(),
  put: null as null | (() => Response),
  realSave: null as null | ((...args: unknown[]) => Promise<unknown>),
}))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', async (original) => {
  const real = await original<typeof import('@/app/editor/actions')>()
  const { pass } = await import('./c3-pr2299-review2-doors.ts')
  env.realSave = real.saveThemeAction as never
  return {
    ...real,
    loadThemeAction: async (...args: []) => {
      await pass('read')
      return real.loadThemeAction(...args)
    },
    themeEditAction: async (...args: [unknown, unknown]) => {
      await pass('check')
      return real.themeEditAction(...args)
    },
    saveThemeAction: async (...args: unknown[]) => {
      await pass('save')
      const result = await env.save(...args)
      await pass('saved')
      return result
    },
  }
})
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
beforeEach(async () => {
  env.save.mockReset().mockImplementation((...args) => env.realSave?.(...args))
  env.put = null
  await serveRoutes()
  const serve = globalThis.fetch
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (init.method !== 'PUT') return serve(path, init)
    await pass('look')
    const answer = env.put ? env.put() : await serve(path, init)
    await pass('look saved')
    return answer
  })
})
afterEach(async () => {
  letGo()
  await closeEditor()
  vi.unstubAllGlobals()
})
afterAll(closeDb)

const LOOK = 'lighting-studio'
/** The merchant's own main colour */
const OWN = '#0f766e'

const shopWith = async (slug: string) => {
  const shop = await newShop(slug)
  env.session = shop.owner
  await asPlatform("UPDATE site SET settings = jsonb_set(settings, '{theme}', $2::jsonb) WHERE id = $1", [
    shop.siteId,
    JSON.stringify({ id: LOOK, overrides: { color: { primary: OWN } } }),
  ])
  return shop
}

describe('a reset that would leave text nobody can read', () => {
  it.each([
    ['en', /\bnot\b/i, /brand|main/i],
    ['zh-CN', /没有|未|没|不能|无法/, /品牌色|主色/],
  ] as const)(
    'is told beside the colours: %s',
    async (locale, not, name) => {
      const shop = await shopWith(`reset-${locale.toLowerCase()}`)
      // black words on a bright colour: the look's own colour is too dark for them
      const own = { id: LOOK, overrides: { color: { primary: '#ffff66', onPrimary: '#000000' } } }
      expect(readable({ color: { onPrimary: '#000000' } }, LOOK)).toBe(false)
      await asPlatform("UPDATE site SET settings = jsonb_set(settings, '{theme}', $2::jsonb) WHERE id = $1", [shop.siteId, JSON.stringify(own)])
      await openShop(shop, { locale, props: { uiLocale: locale } })
      await showLooks()
      await click(document.querySelector('[data-editor-custom-colors] button:not([data-color-swatch-trigger]):not(:disabled)'))
      await settle(1_800)
      const says = [...document.querySelectorAll('[data-editor-custom-colors] [role="status"], [data-editor-custom-colors] [role="alert"]')]
        .map((part) => part.textContent?.trim())
        .join(' ')
      expect(says).toMatch(not)
      expect(says).toMatch(name)
      expect(says).not.toMatch(/onPrimary|[:：]$/)
      expect(await storedTheme(shop)).toEqual(own)
      expect([painted(MAIN), onCanvas()]).toEqual(['#ffff66', '#ffff66'])
    },
    60_000,
  )
})

/** True when the element, or something around it, hides it with a class: its own, or one an ancestor puts on it such as [&_h2]:sr-only */
const hiddenByClass = (element: Element) => {
  for (let at: Element | null = element; at; at = at.parentElement)
    for (const name of at.classList) {
      if (/^(?:max-\w+:)?(?:sr-only|hidden|invisible)$/.test(name)) return true
      const inside = /^(?:max-\w+:)?\[&(.*)\]:(?:sr-only|hidden|invisible)!?$/.exec(name)?.[1]?.replaceAll('_', ' ')
      if (inside && [...at.querySelectorAll(`:scope${inside}`)].some((hit) => hit.contains(element))) return true
    }
  return false
}

describe('the sheet of a tablet', () => {
  it('shows the name of the chosen template, which takes the focus', async () => {
    const shop = await shopWith('sheet-template')
    await openShop(shop, { width: 900 })
    await tool('templates')
    await until(() => document.querySelector('[data-template-id]') !== null, 'showing the templates')
    const card = document.querySelector('[data-template-id]') as HTMLElement
    const name = card.textContent?.trim() ?? ''
    await click(card)
    await until(() => document.querySelector('[data-template-picked] h2') !== null, 'showing the template')
    const heading = document.querySelector('[data-template-picked] h2') as HTMLElement
    expect(document.activeElement).toBe(heading)
    expect(name).toContain(heading.textContent?.trim())
    expect(hiddenByClass(heading)).toBe(false)
  }, 60_000)

  it('does not show the title of the tool twice', async () => {
    const shop = await shopWith('sheet-title')
    await openShop(shop, { width: 900 })
    await showLooks()
    const sheet = document.querySelector('[data-slot="sheet-content"]') as HTMLElement
    const title = sheet.querySelector('[data-slot="sheet-title"]')?.textContent
    const shown = [...sheet.querySelectorAll('h2')].filter((heading) => heading.textContent === title && !hiddenByClass(heading))
    expect(shown).toHaveLength(1)
  }, 60_000)
})
