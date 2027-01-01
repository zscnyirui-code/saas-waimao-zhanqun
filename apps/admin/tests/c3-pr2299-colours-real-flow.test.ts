// @vitest-environment happy-dom
// PR #2299, the colours a merchant picks in the easy editor are the colours of the site: stored by the save that the advanced
// panel uses, there again after a reload, and on the pages buyers get. Real editor, real server functions, routes and migrated
// tables; only the signed-in member, the database handle and the place where files go are supplied by the test.
import { MESSAGES } from '@platform/i18n'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import { type PageData, type ThemeOverrides, themeOverridesSchema } from '@platform/sitespec'
import { act } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Member = { tenantId: string; userId: string }
const env = vi.hoisted(() => ({
  session: { tenantId: '', userId: '' },
  getDb: vi.fn(),
  save: vi.fn(),
  publish: vi.fn(),
  realSave: null as null | ((...args: unknown[]) => Promise<unknown>),
}))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/actions', async (original) => {
  const real = await original<typeof import('@/app/editor/actions')>()
  env.realSave = real.saveThemeAction as never
  return { ...real, saveThemeAction: env.save }
})
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: env.publish }))

import motionWords from '@/editor/motion-panel/en.json'
import { themePreview } from '@/editor/theme-edit'

import { runPublishRelease } from '@/server/editor-publish'
import { assembleMerchantSiteSpecFromDb, type StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadSiteTheme, saveThemeOverrides } from '@/server/site-theme'
import { click, closeEditor, editorWindow, loadParts, openEditor, settle, tool, typeInto, until } from './c3-pr2299-window.ts'

const words = MESSAGES.en.editor
const THEME = 'lighting-industrial'
const tokens = (id = THEME) => {
  const theme = getBuiltinThemeById(id)
  if (!theme) throw new Error(`no theme ${id}`)
  return theme.tokens
}
const readable = (overrides: ThemeOverrides) => themePreview(tokens(), overrides).contrast.length === 0
const CANDIDATES = [
  '#ff8800',
  '#00b8a9',
  '#e4572e',
  '#8fd694',
  '#6d28d9',
  '#123c69',
  '#0f766e',
  '#1e3a8a',
  '#7a1f3d',
  '#ffffff',
  '#808080',
  '#000000',
  '#ffff66',
]
const [GOOD, OTHER] = CANDIDATES.filter((primary) => readable({ color: { primary } }) && primary !== tokens().color.primary) as [string, string]
const BAD = CANDIDATES.find((primary) => !readable({ color: { primary } })) as string
const accentBeside = (primary: string) => CANDIDATES.find((accent) => readable({ color: { primary, accent } }) && accent !== tokens().color.accent) as string
const MAIN = 0
const ACCENT = 1

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

const join = async (slug: string, role: string): Promise<Member> => {
  const email = `${slug}-${role.toLowerCase()}@x.test`
  await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
  const [member] = await asPlatform<Member>(
    `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
      WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
    [slug, email, role],
  )
  return member as Member
}
interface Shop {
  owner: Member
  slug: string
  siteId: string
  pageId: string
  version: number
  page: PageData
}
async function newShop(slug: string): Promise<Shop> {
  await asPlatform(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $1 || ' Lighting', $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [slug],
  )
  const owner = await join(slug, 'OWNER')
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [owner.tenantId])
  env.session = owner
  await generateOnboardingDraft(db, owner, { scheme: 'A', theme: 'technical', builtinThemeId: THEME, locale: 'en' })
  const [home] = await asPlatform<{ siteId: string; pageId: string; version: number; page: PageData }>(
    `SELECT site_id AS "siteId", id AS "pageId", draft_version AS version, draft_data -> 'locales' -> 'en' AS page FROM page WHERE tenant_id = $1 AND page_type = 'HOME'`,
    [owner.tenantId],
  )
  if (!home) throw new Error('no home page')
  return { owner, slug, ...home }
}
const storedTheme = async (shop: Shop) => {
  const [row] = await asPlatform<{ theme: { id: string; overrides?: ThemeOverrides } }>("SELECT settings -> 'theme' AS theme FROM site WHERE id = $1", [
    shop.siteId,
  ])
  return row?.theme as { id: string; overrides?: ThemeOverrides }
}
const colours = async (shop: Shop) => (await storedTheme(shop)).overrides?.color ?? {}
const timesSaved = async (shop: Shop) => {
  const [row] = await asPlatform<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'site.theme_overrides_updated'", [
    shop.owner.tenantId,
  ])
  return row?.n
}

let files: Map<string, string>
const target = {
  siteEngine: {
    validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
    allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
    publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
      files = new Map(Object.entries(input.files).map(([path, file]) => [path, String(file.content)]))
      return { storagePrefix: `releases/${input.releaseId}` }
    },
  },
} as unknown as StorefrontPublishTarget
/** The main colour in the pages and style sheets that went live */
const livePrimary = () => {
  const css = [...files.values()].map((text) => /--color-primary:\s*(#[0-9a-fA-F]{6})/.exec(text)?.[1]?.toLowerCase()).filter(Boolean)
  return [...new Set(css)]
}

/** The editor as a reload of the page opens it: with what is stored now */
async function openShop(shop: Shop, options: Partial<Parameters<typeof openEditor>[0]> = {}) {
  const [now] = await asPlatform<{ version: number; page: PageData; theme: string }>(
    `SELECT p.draft_version AS version, p.draft_data -> 'locales' -> 'en' AS page, s.settings -> 'theme' ->> 'id' AS theme FROM page p JOIN site s ON s.id = p.site_id WHERE p.id = $1`,
    [shop.pageId],
  )
  if (!now) throw new Error('no page')
  await openEditor({
    page: now.page,
    ...options,
    props: {
      baseThemeId: now.theme,
      persisted: { siteId: shop.siteId, pageId: shop.pageId, draftVersion: now.version },
      initialPages: [{ pageId: shop.pageId, route: '/', pageType: 'HOME' }] as never,
      ...options.props,
    },
  })
}
const swatches = () => [...document.querySelectorAll<HTMLElement>('[data-editor-custom-colors] [data-color-swatch-trigger]')]
/** The colour a swatch shows: the one it is painted in */
const painted = (at: number) => {
  const swatch = swatches()[at]
  const paint =
    [swatch, ...(swatch?.querySelectorAll<HTMLElement>('*') ?? [])]
      .map((element) => element?.style.backgroundColor || element?.style.background)
      .find(Boolean) ?? ''
  const [r, g, b] = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(paint)?.slice(1).map(Number) ?? []
  return r === undefined ? paint.toLowerCase() : `#${[r, g, b].map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`
}
const showColours = async () => {
  await tool('style')
  await until(() => swatches().length >= 2, 'showing the colours')
  await until(() => document.querySelector('[data-theme-id]') !== null, 'showing the looks')
  await settle(200)
}
const pickerField = () => document.querySelector('.react-colorful')?.closest('[role="dialog"]')?.querySelector<HTMLInputElement>('input')
const openPicker = async (at: number) => {
  if (pickerField() && swatches()[at]?.getAttribute('aria-expanded') === 'true') return pickerField() as HTMLInputElement
  await act(async () => {
    const press = { bubbles: true, cancelable: true, button: 0 }
    swatches()[at]?.dispatchEvent(new PointerEvent('pointerdown', press))
    swatches()[at]?.click()
  })
  await settle()
  const input = pickerField()
  if (!input) throw new Error('the picker has no field for the colour')
  return input
}
const said = (text: string) =>
  [editorWindow(), ...document.querySelectorAll('[role="dialog"], [data-sonner-toast]')].some((part) => part.textContent?.includes(text))
const buttonNamed = (name: RegExp) =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-editor-window] section button, [role="dialog"] button')].find(
    (button) => !button.disabled && name.test((button.getAttribute('aria-label') ?? button.textContent ?? '').trim()),
  )
/** Lets a choice be stored: by itself, or with the button for it when there is one */
const store = async (done: () => boolean | Promise<boolean>, what: string) => {
  const wait = async (ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await settle(50)) if (await done()) return true
    return false
  }
  if (await wait(1_500)) return
  const button = buttonNamed(new RegExp(`^${words.themeSave}`))
  if (button) await click(button)
  if (!(await wait(2_500))) throw new Error(`${what} did not happen`)
}
const pick = async (at: number, colour: string) => typeInto(await openPicker(at), colour)
const pickAndStore = async (shop: Shop, at: number, colour: string) => {
  await pick(at, colour)
  const key = at === MAIN ? 'primary' : 'accent'
  await store(async () => (await colours(shop))[key] === colour, 'storing the colour')
  await settle(100)
}
const publish = async () => {
  await click(editorWindow().querySelector('[data-prominent-cta="publish"]'))
  await until(() => document.querySelector('[data-publish-line]') !== null, 'publishing', 60_000)
  expect(document.querySelector('[data-publish-line]')?.getAttribute('data-publish-line')).toBe('live')
}

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  await loadParts()
}, 120_000)
beforeEach(async () => {
  files = new Map()
  env.save.mockReset().mockImplementation((...args) => env.realSave?.(...args))
  env.publish.mockReset().mockImplementation((data, locale, wanted) => runPublishRelease(data, locale, { target: wanted, storefrontTarget: target }))
  const routes = {
    read: await import('@/app/api/merchant/site/theme/route'),
    save: await import('@/app/api/merchant/sites/[siteId]/theme/route'),
  }
  // the looks are stored through two routes of the admin
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const request = new Request(`https://admin.neutral-host.test${path}`, init)
    // a browser adds these two by itself, and happy-dom lets no script do it
    const headers = new Headers({ ...(init.headers as Record<string, string>), origin: 'https://admin.neutral-host.test', host: 'admin.neutral-host.test' })
    Object.defineProperty(request, 'headers', { value: headers })
    const siteId = /\/sites\/([^/]+)\/theme$/.exec(path)?.[1]
    if (siteId) return routes.save.PUT(request, { params: Promise.resolve({ siteId }) })
    if (path === '/api/merchant/site/theme') return routes.read.GET()
    throw new Error(`the test has no answer for ${path}`)
  })
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})
afterAll(async () => {
  await tdb?.close()
})

it('has colours to test with', () => {
  expect(GOOD).toBeTruthy()
  expect(OTHER).toBeTruthy()
  expect(BAD).toBeTruthy()
  expect(accentBeside(GOOD)).toBeTruthy()
})

describe('what the swatches show', () => {
  it('is the look of this site, and follows another look', async () => {
    const shop = await newShop('colour-shown')
    await openShop(shop)
    await showColours()
    expect([painted(MAIN), painted(ACCENT)]).toEqual([tokens().color.primary, tokens().color.accent].map((hex) => hex.toLowerCase()))

    const next = ALL_BUILTIN_THEMES.find(
      (theme) => theme.tokens.color.primary !== tokens().color.primary && theme.tokens.color.accent !== tokens().color.accent,
    )
    if (!next) throw new Error('no other look')
    await click(document.querySelector(`[data-theme-id="${next.id}"]`))
    await until(() => said(`New look: ${next.name.en}`), 'changing the look')
    await settle(500)
    expect([painted(MAIN), painted(ACCENT)]).toEqual([next.tokens.color.primary, next.tokens.color.accent].map((hex) => hex.toLowerCase()))
  }, 60_000)

  it('is what the merchant stored before', async () => {
    const shop = await newShop('colour-before')
    const before = await loadSiteTheme(db, shop.owner)
    if (!before.ok) throw new Error('no theme')
    await saveThemeOverrides(db, shop.owner, { siteId: shop.siteId, overrides: { color: { primary: GOOD } }, baseUpdatedAt: before.updatedAt })
    await openShop(shop)
    await showColours()
    expect([painted(MAIN), painted(ACCENT)]).toEqual([GOOD, tokens().color.accent.toLowerCase()])
  }, 60_000)
})

describe('a colour picked in the easy editor', () => {
  it('is stored with the stamp of the site that was read, is there after a reload, and goes live', async () => {
    const shop = await newShop('colour-kept')
    const read = await loadSiteTheme(db, shop.owner)
    if (!read.ok) throw new Error('no theme')
    await openShop(shop)
    await showColours()
    await pickAndStore(shop, MAIN, GOOD)
    expect(env.save.mock.calls).toEqual([[shop.siteId, { color: { primary: GOOD } }, read.updatedAt]])
    expect(await storedTheme(shop)).toEqual({ id: THEME, overrides: { color: { primary: GOOD } } })
    expect(painted(MAIN)).toBe(GOOD)
    expect(said(words.themeSaved)).toBe(true)

    await closeEditor()
    await openShop(shop)
    await showColours()
    expect(painted(MAIN)).toBe(GOOD)
    // opening is no change
    expect(env.save).toHaveBeenCalledTimes(1)

    await publish()
    expect(livePrimary()).toEqual([GOOD])
  }, 120_000)

  it('goes live even when Publish is pressed right after', async () => {
    const shop = await newShop('colour-quick')
    await openShop(shop)
    await showColours()
    await pick(MAIN, GOOD)
    await publish()
    expect(await colours(shop)).toEqual({ primary: GOOD })
    expect(livePrimary()).toEqual([GOOD])
  }, 120_000)

  it('leaves the other colours, and the motion and look chosen beside it, alone', async () => {
    const shop = await newShop('colour-beside')
    await openShop(shop)
    await showColours()
    await pickAndStore(shop, MAIN, GOOD)
    const accent = accentBeside(GOOD)
    await pickAndStore(shop, ACCENT, accent)
    expect(await colours(shop)).toEqual({ primary: GOOD, accent })

    // each of these moves the stamp of the site: the next one may not take that for somebody else's change
    await tool('motion')
    await until(() => document.querySelector('[data-motion-theme="lively"]') !== null, 'showing the motion')
    await click(document.querySelector('[data-motion-theme="lively"]'))
    await until(() => said(motionWords.saved), 'saving the motion')
    await tool('style')
    await pickAndStore(shop, MAIN, OTHER)
    expect(said(words.themeConflict)).toBe(false)
    expect(await colours(shop)).toEqual({ primary: OTHER, accent })

    const next = ALL_BUILTIN_THEMES.find((theme) => theme.id !== THEME)
    await click(document.querySelector(`[data-theme-id="${next?.id}"]`))
    await settle()
    await click(buttonNamed(/^Replace mine$/))
    await until(() => said(`New look: ${next?.name.en}`), 'changing the look after the colours')
    expect(await storedTheme(shop)).toEqual({ id: next?.id })
    const { siteSpec } = await assembleMerchantSiteSpecFromDb({ db, session: shop.owner, siteId: shop.siteId, activeLocale: 'en' })
    expect(siteSpec.settings.motion?.theme).toBe('lively')
  }, 120_000)

  it('is stored once however far the picker was dragged', async () => {
    const shop = await newShop('colour-drag')
    await openShop(shop)
    await showColours()
    const input = await openPicker(MAIN)
    for (const colour of [OTHER, '#101010', OTHER, '#202020', GOOD]) await typeInto(input, colour)
    await store(async () => (await colours(shop)).primary === GOOD, 'storing the colour')
    await settle(1_000)
    expect(await colours(shop)).toEqual({ primary: GOOD })
    expect(await timesSaved(shop)).toBe(1)
    expect(painted(MAIN)).toBe(GOOD)
  }, 60_000)

  it('can be typed letter by letter, and only a whole colour counts', async () => {
    const shop = await newShop('colour-typed')
    await openShop(shop)
    await showColours()
    const input = await openPicker(MAIN)
    for (let n = 0; n <= GOOD.length; n++) {
      await typeInto(input, GOOD.slice(0, n))
      expect(input.value).toBe(GOOD.slice(0, n))
      if (n < GOOD.length) expect(painted(MAIN)).toBe(tokens().color.primary.toLowerCase())
    }
    expect(input.isConnected).toBe(true)
    await until(() => painted(MAIN) === GOOD, 'showing the colour')
    await store(async () => (await colours(shop)).primary === GOOD, 'storing the colour')
    expect(env.save.mock.calls.map(([, overrides]) => themeOverridesSchema.safeParse(overrides).success)).not.toContain(false)
    expect(await timesSaved(shop)).toBe(1)
  }, 60_000)

  it('can be taken back to the colour of the look', async () => {
    const shop = await newShop('colour-back')
    await openShop(shop)
    await showColours()
    await pickAndStore(shop, MAIN, GOOD)
    await act(async () =>
      document
        .querySelector('.react-colorful')
        ?.closest('[role="dialog"]')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })),
    )
    await settle()
    const back = buttonNamed(/\b(reset|undo|go back)\b/i)
    expect(back, 'a button that takes the colour back').toBeDefined()
    await click(back)
    await store(async () => (await colours(shop)).primary === undefined, 'taking the colour back')
    expect(await storedTheme(shop)).toEqual({ id: THEME })
    await until(() => painted(MAIN) === tokens().color.primary.toLowerCase(), 'showing the colour of the look')
  }, 60_000)
})

describe('a colour that is not stored', () => {
  it('is refused in a plain sentence when its text could not be read on it', async () => {
    const shop = await newShop('colour-pale')
    await openShop(shop)
    await showColours()
    await pick(MAIN, BAD)
    /** What stands beside the colours */
    const beside = () =>
      [...document.querySelectorAll('[data-editor-custom-colors] :is([role="status"], [role="alert"])')].map((part) => part.textContent?.trim()).join(' ')
    const notSaved = /\bnot\b[^.]*\b(?:saved?|stored?)\b/i
    await until(() => beside() !== '', 'saying something about the colour')
    expect(beside()).toMatch(notSaved)
    // which pair: the colour, and the text on it
    expect(beside()).toMatch(/brand|main/i)
    expect(beside()).toMatch(/text|words|letters/i)
    // not the header of a list that does not follow
    expect(said(words.themeContrastWarn)).toBe(false)
    await settle(1_500)
    const button = buttonNamed(new RegExp(`^${words.themeSave}`))
    if (button) await click(button)
    await settle(300)
    expect(said(words.themeSaved)).toBe(false)
    expect(await storedTheme(shop)).toEqual({ id: THEME })
    expect(await timesSaved(shop)).toBe(0)

    // and a good one after it is stored as usual
    await pickAndStore(shop, MAIN, GOOD)
    await until(() => beside() === words.themeSaved, 'saying only that the good colour was saved')
    expect(await colours(shop)).toEqual({ primary: GOOD })
  }, 60_000)

  it('does not write over a colour that someone else has stored meanwhile, and says so', async () => {
    const shop = await newShop('colour-two')
    await openShop(shop)
    await showColours()
    const colleague = await join(shop.slug, 'ADMIN')
    const theirs = await loadSiteTheme(db, colleague)
    if (!theirs.ok) throw new Error('no theme')
    expect(
      await saveThemeOverrides(db, colleague, { siteId: shop.siteId, overrides: { color: { primary: OTHER } }, baseUpdatedAt: theirs.updatedAt }),
    ).toMatchObject({ ok: true })
    await pick(MAIN, GOOD)
    await store(() => said(words.themeConflict), 'saying that someone else changed the colours')
    expect(said(words.themeSaved)).toBe(false)
    expect(await colours(shop)).toEqual({ primary: OTHER })
  }, 60_000)

  it('is not called stored when the connection is lost', async () => {
    const shop = await newShop('colour-lost')
    env.save.mockReset().mockRejectedValue(new Error('offline'))
    await openShop(shop)
    await showColours()
    await pick(MAIN, GOOD)
    await store(() => said(words.themeSaveFailed), 'saying that nothing was stored')
    expect(env.save).toHaveBeenCalled()
    expect(said(words.themeSaved)).toBe(false)
    expect(await colours(shop)).toEqual({})
  }, 60_000)

  it('cannot be picked by a member who may only look', async () => {
    const shop = await newShop('colour-look')
    env.session = await join(shop.slug, 'FINANCE')
    await openShop(shop, { props: { canEdit: false } })
    await tool('style')
    await until(() => document.querySelector('[data-theme-id]') !== null, 'showing the looks')
    expect(swatches().filter((swatch) => !(swatch as HTMLButtonElement).disabled)).toEqual([])
    const refused = (await env.realSave?.(shop.siteId, { color: { primary: GOOD } }, new Date().toISOString())) as { ok: boolean; issues?: string[] }
    expect(refused).toEqual({ ok: false, issues: [words.themeReadOnly] })
    expect(await storedTheme(shop)).toEqual({ id: THEME })
  }, 60_000)

  it('cannot be put on the site of another company', async () => {
    const shop = await newShop('colour-mine')
    const read = await loadSiteTheme(db, shop.owner)
    if (!read.ok) throw new Error('no theme')
    await newShop('colour-other')
    expect(await env.realSave?.(shop.siteId, { color: { primary: GOOD } }, read.updatedAt)).toEqual({ ok: false, issues: [words.themeUnavailable] })
    expect(await storedTheme(shop)).toEqual({ id: THEME })
  }, 60_000)
})
