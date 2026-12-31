// @vitest-environment happy-dom
// PR #2299, review round 2, S2: the other orders of choices made quickly after each other (see
// c3-pr2299-review2-look-after-colour.test.ts), the way back from a look, a panel that closes meanwhile, and a refusal, which
// is told and stays told. Real functions, routes and tables.
// No fixed waits: the pause before a save ends when the test says so, and the test goes on once no call is on its way.
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import looks from '@/app/editor/one-click-theme/en.json'
import {
  asPlatform,
  closeDb,
  join,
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
  showColours,
  storedTheme,
  storeElsewhere,
  swatches,
  tokensOf,
  words,
} from './c3-pr2299-review1-shop.ts'
import { type Call, calls, counted, endPauses, hold, isHeld, letGo, pass, stoppedPauses } from './c3-pr2299-review2-doors.ts'
import { click, closeEditor, loadParts, settle, until } from './c3-pr2299-window.ts'

const env = vi.hoisted(() => ({
  session: { tenantId: '', userId: '' },
  getDb: vi.fn(),
  save: vi.fn(),
  put: null as null | (() => Response),
  realSave: null as null | ((...args: unknown[]) => Promise<unknown>),
}))
// the list of sections to add is most of what the window draws, and has nothing to do with a colour or a look
vi.mock('@/editor/section-library', async (original) => ({ ...(await original<object>()), SectionAddPanel: () => null }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', async (original) => {
  const real = await original<typeof import('@/app/editor/actions')>()
  const { counted, pass } = await import('./c3-pr2299-review2-doors.ts')
  env.realSave = real.saveThemeAction as never
  return {
    ...real,
    loadThemeAction: (...args: []) =>
      counted(async () => {
        await pass('read')
        return real.loadThemeAction(...args)
      }),
    themeEditAction: (...args: [unknown, unknown]) =>
      counted(async () => {
        await pass('check')
        return real.themeEditAction(...args)
      }),
    saveThemeAction: (...args: unknown[]) =>
      counted(async () => {
        await pass('save')
        const result = await env.save(...args)
        await pass('saved')
        return result
      }),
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
  vi.stubGlobal('fetch', (path: string, init: RequestInit = {}) =>
    counted(async () => {
      if (init.method !== 'PUT') return serve(path, init)
      await pass('look')
      const answer = env.put ? env.put() : await serve(path, init)
      await pass('look saved')
      return answer
    }),
  )
  const pauses = stoppedPauses()
  vi.stubGlobal('setTimeout', pauses.setTimeout)
  vi.stubGlobal('clearTimeout', pauses.clearTimeout)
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
/** No pause is left, and no call but the one that is held; and it stays like that while the window draws what came of it */
const quiet = async () => {
  const end = Date.now() + 20_000
  for (let still = 0, seen = -1; still < 5; await settle(10)) {
    if (Date.now() > end) throw new Error('the window never came to rest')
    let paused = false
    await act(async () => {
      paused = endPauses()
    })
    const busy = calls.open > (isHeld() ? 1 : 0)
    still = paused || busy || calls.moves !== seen ? 0 : still + 1
    seen = calls.moves
  }
}
/** The call `at` is on its way, and stopped there */
const heldAt = async (at: Call) => {
  await act(async () => void endPauses())
  await until(isHeld, `the call "${at}"`, 15_000)
}
const showLooks = async () => {
  await showColours()
  await until(() => document.querySelector('[data-theme-id]') !== null, 'showing the looks', 15_000)
  await quiet()
}
const resetButton = () =>
  document.querySelector<HTMLButtonElement>(`[data-editor-custom-colors] [aria-label="${words.themeResetColor.replace('{label}', words.themeColorPrimary)}"]`)
const lookButton = (id: string) => document.querySelector<HTMLButtonElement>(`[data-theme-id="${id}"]`)
const backButton = () => [...document.querySelectorAll<HTMLButtonElement>('[data-one-click-theme] button')].find((button) => button.textContent === looks.back)
/** A choice the window does not take yet is made as soon as it does: waiting is an answer too, as long as it says so */
const ready = async (button: () => HTMLButtonElement | null | undefined) => {
  if (!button() || button()?.disabled) {
    letGo()
    await until(() => Boolean(button()) && !button()?.disabled, 'taking the next choice', 15_000)
  }
  return button()
}
const yes = async () => {
  await quiet()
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
  await quiet()
  // a question that waited for the call before it
  if (document.querySelector('[data-look-question]')) {
    await yes()
    await quiet()
  }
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
  if (at) await heldAt(at)
  for (const [n, next] of others.entries()) {
    // the choice before it is on its way, as far as it gets
    if (n > 0) await quiet()
    await choose[next]()
  }
  await quiet()
  letGo()
  await agrees(shop, wanted(choices))
}
const COLOUR_CALLS = [null, 'read', 'check', 'save', 'saved'] as const
const LOOK_CALLS = ['look', 'look saved'] as const
let shops = 0
const openNew = async (options?: Parameters<typeof openShop>[1]) => {
  shops += 1
  const shop = await shopWith(`order-choices-${shops}`)
  await openShop(shop, options)
  await showLooks()
  return shop
}

describe('a colour and its reset', () => {
  it.each(COLOUR_CALLS.flatMap((at) => [[['colour', 'reset'], at] as const, [['reset', 'colour'], at] as const]))(
    'in the order %j: the last one stays, with the call held: %s',
    async (choices, at) => {
      await inOrder(await openNew(), choices, at)
    },
    60_000,
  )
})

describe('a colour, its reset and a look', () => {
  it.each([
    [['colour', 'reset', 'look'], 'save'],
    [['reset', 'colour', 'look'], 'save'],
    [['colour', 'look', 'reset'], 'save'],
    [['reset', 'look', 'colour'], 'save'],
    [['look', 'colour', 'reset'], 'look'],
    [['look', 'reset', 'colour'], 'look'],
  ] as const)(
    'in the order %j: the last one stays',
    async (choices, at) => {
      await inOrder(await openNew(), choices, at)
    },
    60_000,
  )
})

describe('the way back from a look', () => {
  const afterLook = async () => {
    const shop = await openNew()
    await choose.look()
    await until(() => Boolean(backButton()), 'offering the way back', 15_000)
    await quiet()
    return shop
  }
  it.each(['read', 'check', 'save', 'saved'] as const)(
    'chosen after a colour is what stays, with the call held: %s',
    async (at) => {
      const shop = await afterLook()
      hold(at)
      await choose.colour()
      await heldAt(at)
      // once a colour was picked there may be no way back any more: then the colour is the last choice
      const offered = Boolean(backButton())
      if (offered) await choose['look back']()
      await quiet()
      letGo()
      await agrees(shop, wanted(offered ? ['look', 'look back'] : ['look', 'colour']))
    },
    60_000,
  )

  it.each(LOOK_CALLS)(
    'gives way to a colour picked after it, with the call held: %s',
    async (at) => {
      const shop = await afterLook()
      hold(at)
      await choose['look back']()
      await heldAt(at)
      await choose.colour()
      await quiet()
      letGo()
      await agrees(shop, { id: LOOK, overrides: { color: { primary: PICKED } } })
    },
    60_000,
  )
})

describe('a sheet that is closed while a choice is on its way', () => {
  it.each([
    [['look'], 'look'],
    [['look'], 'look saved'],
    [['colour', 'look'], 'save'],
    [['look', 'colour'], 'look'],
  ] as const)(
    'changes nothing about it: %j, held at %s',
    async (choices, at) => {
      const shop = await openNew({ width: 900 })
      hold(at)
      for (const [n, choice] of choices.entries()) {
        if (n > 0) await heldAt(at)
        await choose[choice]()
      }
      await heldAt(at)
      await click([...document.querySelectorAll('[data-slot="sheet-content"] > button')].at(-1))
      await quiet()
      letGo()
      await quiet()
      expect(onCanvas()).toBe(primaryOf(wanted(choices)))
      await showLooks()
      await agrees(shop, wanted(choices))
    },
    60_000,
  )
})

describe('a refusal', () => {
  /** Told now, and still told when every answer is there; the window shows what the site has */
  const staysTold = async (shop: Shop, message: string, expected: ReturnType<typeof wanted>) => {
    await until(() => said().includes(message), 'telling the merchant', 15_000)
    letGo()
    await quiet()
    expect(said()).toContain(message)
    expect({ stored: await storedTheme(shop), swatch: painted(MAIN), canvas: onCanvas() }).toEqual({
      stored: expected,
      swatch: primaryOf(expected),
      canvas: primaryOf(expected),
    })
  }

  it('of a look, because a colleague changed the site, is not wiped by the answer for a colour', async () => {
    const shop = await openNew()
    const colleague = await join(shop.slug, 'ADMIN')
    hold('saved')
    await choose.colour()
    await heldAt('saved')
    await storeElsewhere(shop, { primary: '#1e3a8a' }, colleague)
    await choose.look()
    await quiet()
    letGo()
    await staysTold(shop, looks.conflict, { id: LOOK, overrides: { color: { primary: '#1e3a8a' } } })
  }, 60_000)

  it('of a look that could not be stored is not wiped by the answer for a colour', async () => {
    const shop = await openNew()
    env.put = () => Response.json({ code: 'internal' }, { status: 500 })
    hold('saved')
    await choose.colour()
    await heldAt('saved')
    await choose.look()
    await quiet()
    letGo()
    await staysTold(shop, looks.failed, { id: LOOK, overrides: { color: { primary: PICKED } } })
  }, 60_000)

  it('of a colour is not wiped by the answer for the look chosen before it', async () => {
    const shop = await openNew()
    env.save.mockReset().mockRejectedValue(new Error('offline'))
    hold('look saved')
    await choose.look()
    await heldAt('look saved')
    await choose.colour()
    await quiet()
    letGo()
    await staysTold(shop, words.themeSaveFailed, { id: OTHER_LOOK })
  }, 60_000)
})
