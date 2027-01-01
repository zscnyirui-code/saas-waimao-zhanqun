// @vitest-environment happy-dom
// PR #2299, review round 2, S2: a colour, a colour taken back and a ready-made look, chosen quickly after each other. Whatever
// call to the server is still on its way, the last choice is stored, shown, and there after a reload. This file has a colour
// and a look beside each other; c3-pr2299-review2-choices.test.ts has the rest. Real functions, routes and tables.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import looks from '@/app/editor/one-click-theme/en.json'
import {
  asPlatform,
  closeDb,
  MAIN,
  newShop,
  onCanvas,
  openDb,
  openShop,
  painted,
  pick,
  type Shop,
  said,
  serveRoutes,
  showLooks,
  storedTheme,
  swatches,
  tokensOf,
  words,
} from './c3-pr2299-review1-shop.ts'
import { type Call, hold, isHeld, letGo, pass } from './c3-pr2299-review2-doors.ts'
import { click, closeEditor, loadParts, settle, until } from './c3-pr2299-window.ts'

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
const OTHER_LOOK = 'furniture-warm'
/** The merchant's own main colour to begin with, and the one that is picked */
const OWN = '#0f766e'
const PICKED = '#7a1f3d'
const main = (id: string) => tokensOf(id).color.primary.toLowerCase()

const shopWith = async (slug: string) => {
  const shop = await newShop(slug)
  env.session = shop.owner
  await asPlatform("UPDATE site SET settings = jsonb_set(settings, '{theme}', $2::jsonb) WHERE id = $1", [
    shop.siteId,
    JSON.stringify({ id: LOOK, overrides: { color: { primary: OWN } } }),
  ])
  return shop
}
const resetButton = () =>
  document.querySelector<HTMLButtonElement>(`[data-editor-custom-colors] [aria-label="${words.themeResetColor.replace('{label}', words.themeColorPrimary)}"]`)
const lookButton = (id: string) => document.querySelector<HTMLButtonElement>(`[data-theme-id="${id}"]`)
const backButton = () => [...document.querySelectorAll<HTMLButtonElement>('[data-one-click-theme] button')].find((button) => button.textContent === looks.back)
/** A choice the window does not take yet is made as soon as it does: waiting is an answer too, as long as it says so */
const ready = async (button: () => HTMLButtonElement | null | undefined) => {
  if (!button() || button()?.disabled) {
    letGo()
    await until(() => Boolean(button()) && !button()?.disabled, 'taking the next choice')
  }
  return button()
}
const yes = async () => {
  await settle(100)
  await click(document.querySelector('[data-look-question] button') ?? document.body)
}
type Choice = 'colour' | 'reset' | 'look' | 'look back'
const choose: Record<Choice, () => Promise<unknown>> = {
  colour: async () => {
    await ready(() => swatches()[MAIN] as HTMLButtonElement)
    await pick(MAIN, PICKED)
  },
  reset: async () => {
    // a look that has just been stored has no colour to take back
    if (resetButton()?.disabled) return
    await click(resetButton())
  },
  look: async () => {
    await click(await ready(() => lookButton(OTHER_LOOK)))
    await yes()
  },
  'look back': async () => click(await ready(backButton)),
}
/** What the site has when each choice only touches what it is about: a look replaces the colours, a colour stays in the look */
const wanted = (choices: readonly Choice[]) => {
  let theme: { id: string; overrides?: object } = { id: LOOK, overrides: { color: { primary: OWN } } }
  let before = theme
  for (const choice of choices) {
    if (choice === 'look') [before, theme] = [theme, { id: OTHER_LOOK }]
    else if (choice === 'look back') theme = before
    else theme = choice === 'reset' ? { id: theme.id } : { id: theme.id, overrides: { color: { primary: PICKED } } }
  }
  return theme
}
const primaryOf = ({ id, overrides }: { id: string; overrides?: { color?: { primary?: string } } }) => overrides?.color?.primary ?? main(id)
/** Stored, shown and there after a reload: one and the same */
const agrees = async (shop: Shop, expected: ReturnType<typeof wanted>) => {
  for (const end = Date.now() + 5_000; Date.now() < end; await settle(100)) {
    // a question that waited for the call before it
    if (document.querySelector('[data-look-question]')) await yes()
    if (JSON.stringify(await storedTheme(shop)) === JSON.stringify(expected)) break
  }
  await settle(1_200)
  const primary = primaryOf(expected)
  expect({ stored: await storedTheme(shop), swatch: painted(MAIN), canvas: onCanvas() }).toEqual({ stored: expected, swatch: primary, canvas: primary })
  // nobody else changed anything and nothing went wrong
  for (const wrong of [words.themeConflict, words.themeSaveFailed, looks.conflict, looks.failed]) expect(said()).not.toContain(wrong)
  await closeEditor()
  await openShop(shop)
  await showLooks()
  expect({ stored: await storedTheme(shop), swatch: painted(MAIN), canvas: onCanvas() }).toEqual({ stored: expected, swatch: primary, canvas: primary })
}
/** Makes the first choice, waits until its call `at` is on its way (null: it has not started), makes the others, lets the call go */
const inOrder = async (shop: Shop, choices: readonly Choice[], at: Call | null) => {
  if (at) hold(at)
  const [first, ...others] = choices
  await choose[first as Choice]()
  if (at) await until(isHeld, `the call "${at}"`)
  for (const [n, next] of others.entries()) {
    // long enough for the choice before it to be on its way
    if (n > 0) await settle(1_000)
    await choose[next]()
  }
  await settle(1_000)
  letGo()
  await agrees(shop, wanted(choices))
}
const COLOUR_CALLS = [null, 'read', 'check', 'save', 'saved'] as const
const LOOK_CALLS = ['look', 'look saved'] as const
let shops = 0
const openNew = async (options?: Parameters<typeof openShop>[1]) => {
  shops += 1
  const shop = await shopWith(`order-look-after-colour-${shops}`)
  await openShop(shop, options)
  await showLooks()
  return shop
}

describe.each(['colour', 'reset'] as const)('a look chosen after a %s', (first) => {
  it.each(COLOUR_CALLS)(
    'is the one that stays, with the call held: %s',
    async (at) => {
      await inOrder(await openNew(), [first, 'look'], at)
    },
    60_000,
  )
})

describe.each(['colour', 'reset'] as const)('a %s chosen after a look', (second) => {
  it.each(LOOK_CALLS)(
    'is the one that stays, with the call held: %s',
    async (at) => {
      await inOrder(await openNew(), ['look', second], at)
    },
    60_000,
  )
})
