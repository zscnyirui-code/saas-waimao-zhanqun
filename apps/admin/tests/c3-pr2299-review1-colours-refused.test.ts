// @vitest-environment happy-dom
// PR #2299, review round 1, R5 and R7: a colour that was refused is on no preview, and the merchant is told in plain words that
// it was not saved, what could not be read, and which way to go. Real editor, server functions, routes and tables.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetReads } from './c3-pr2299-review1-reads.ts'
import {
  ACCENT,
  BAD,
  closeDb,
  eventually,
  GOOD,
  MAIN,
  newShop,
  OTHER,
  onCanvas,
  openDb,
  openShop,
  own,
  painted,
  pick,
  preview,
  readable,
  serveRoutes,
  showLooks,
  storedColours,
  storeElsewhere,
  THEME,
  tokensOf,
} from './c3-pr2299-review1-shop.ts'
import { closeEditor, loadParts, settle } from './c3-pr2299-window.ts'

const env = vi.hoisted(() => ({
  session: { tenantId: '', userId: '' },
  getDb: vi.fn(),
  save: vi.fn(),
  realSave: null as null | ((...args: unknown[]) => Promise<unknown>),
}))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', async (original) => {
  const real = await original<typeof import('@/app/editor/actions')>()
  const { answered } = await import('./c3-pr2299-review1-reads.ts')
  env.realSave = real.saveThemeAction as never
  return { ...real, saveThemeAction: env.save, loadThemeAction: (...args: []) => answered(() => real.loadThemeAction(...args)) }
})
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))

beforeAll(async () => {
  env.getDb.mockResolvedValue(await openDb())
  await loadParts()
}, 120_000)
beforeEach(async () => {
  env.save.mockReset().mockImplementation((...args) => env.realSave?.(...args))
  await serveRoutes()
})
afterEach(async () => {
  resetReads()
  await closeEditor()
  vi.unstubAllGlobals()
})
afterAll(closeDb)

const NOT_SAVED = { en: /\b(?:not|never)\b[^.]*\b(?:saved?|stored?|accepted|used|kept)\b/i, 'zh-CN': /(?:没有|未|没|不能|无法)[^。]*(?:保存|接受|采用|使用)/ }
/** What stands beside the colours */
const beside = () =>
  [...document.querySelectorAll('[data-editor-custom-colors] [role="status"], [data-editor-custom-colors] [role="alert"]')]
    .map((part) => part.textContent?.trim())
    .join(' ')
const shopWith = async (slug: string, primary?: string) => {
  const shop = await newShop(slug)
  env.session = shop.owner
  if (primary) await storeElsewhere(shop, { primary })
  return shop
}

it('has colours to test with', () => {
  expect(readable({ color: { primary: BAD.primary } })).toBe(false)
  expect(readable({ color: { accent: BAD.accent } })).toBe(false)
  expect(OTHER).toBeTruthy()
})

describe('the preview after a refused colour', () => {
  it('shows the stored colour, and says that the other was not taken', async () => {
    const shop = await shopWith('preview-pale', OTHER)
    await openShop(shop)
    await showLooks()
    await pick(MAIN, BAD.primary)
    const { primary, says } = await preview()
    expect(primary).toBe(OTHER)
    expect(says).toMatch(NOT_SAVED.en)
    expect(says).toMatch(/colou?r/i)
  }, 60_000)

  it.each([
    ['refuses it', async () => ({ ok: false, issues: ['no'] })],
    ['cannot be reached', async () => Promise.reject(new Error('offline'))],
  ])(
    'is the same when only the site %s, on the way to the preview',
    async (_name, answer) => {
      const shop = await shopWith(`preview-${_name.replaceAll(' ', '-')}`, OTHER)
      await openShop(shop)
      await showLooks()
      env.save.mockReset().mockImplementation(answer)
      await pick(MAIN, GOOD)
      const { primary, says } = await preview()
      expect(env.save).toHaveBeenCalled()
      expect(await storedColours(shop)).toEqual({ primary: OTHER })
      expect(primary).toBe(OTHER)
      expect(says).toMatch(NOT_SAVED.en)
      expect([painted(MAIN), onCanvas()]).toEqual([OTHER, OTHER])
    },
    60_000,
  )

  it('says nothing of the kind when nothing was refused', async () => {
    const shop = await shopWith('preview-plain', OTHER)
    await openShop(shop)
    await showLooks()
    const { primary, says } = await preview()
    expect(primary).toBe(OTHER)
    expect(says).not.toMatch(NOT_SAVED.en)
  }, 60_000)
})

describe('the words for a colour that is hard to read', () => {
  const light = (hex: string) => [1, 3, 5].reduce((sum, at) => sum + Number.parseInt(hex.slice(at, at + 2), 16), 0)
  const tokens = tokensOf(THEME).color
  const names = { en: { primary: /brand|main/i, accent: /accent/i }, 'zh-CN': { primary: /品牌色|主色/, accent: /强调色/ } }
  it.each([
    ['en', 'primary'],
    ['en', 'accent'],
    ['zh-CN', 'primary'],
    ['zh-CN', 'accent'],
  ] as const)(
    'say that it was not saved, which one, and what helps: %s, %s',
    async (locale, key) => {
      const shop = await shopWith(`words-${locale.toLowerCase()}-${key}`)
      await openShop(shop, { locale, props: { uiLocale: locale } })
      await showLooks()
      await pick(key === 'primary' ? MAIN : ACCENT, BAD[key])
      await eventually(() => beside() !== '', 'saying something')
      await settle(1_200)
      const words = beside()
      expect(words).toMatch(NOT_SAVED[locale])
      expect(words).toMatch(names[locale][key])
      // the text on the colour stays as it is, so the colour has to move away from it
      const darker = light(key === 'primary' ? tokens.onPrimary : tokens.onAccent) > light(BAD[key])
      const [right, wrong] = locale === 'en' ? ([/darker/i, /lighter/i] as const) : ([/深|暗/, /浅|亮/] as const)
      expect(words).toMatch(darker ? right : wrong)
      // no beginning of a list that does not follow, and no names out of the code
      expect(words).not.toMatch(/[:：]$/)
      expect(words).not.toMatch(/onPrimary|onAccent|\w\/\w/)
      expect(await storedColours(shop)).toEqual({})
      expect(own[key]).toBe(painted(key === 'primary' ? MAIN : ACCENT))
    },
    60_000,
  )
})
