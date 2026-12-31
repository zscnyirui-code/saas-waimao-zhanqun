// @vitest-environment happy-dom
// PR #2299, review round 1, R4: the colours belong to the site of the page that is open. What is read, checked and stored for it
// is this site's, and the colours of the company's first site are on no swatch and no page of the second.
// Today's schema gives a company one site (UNIQUE on site.tenant_id, see track5-blocked-fixes.test.ts). These tests lift that
// rule in their own database, so that the code is right by itself and not only because of it.
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadSiteTheme } from '@/server/site-theme'
import { resetReads } from './c3-pr2299-review1-reads.ts'
import {
  ACCENT,
  asOwnerOfTables,
  asPlatform,
  closeDb,
  db,
  eventually,
  GOOD,
  MAIN,
  newShop,
  OTHER,
  onCanvas,
  openDb,
  openShop,
  painted,
  pick,
  press,
  preview,
  readable,
  type Shop,
  said,
  serveRoutes,
  showLooks,
  storedTheme,
  storeElsewhere,
  THEME,
  tokensOf,
  words,
} from './c3-pr2299-review1-shop.ts'
import { click, closeEditor, loadParts, settle } from './c3-pr2299-window.ts'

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

const colourOf = (id: string) => ({ primary: tokensOf(id).color.primary.toLowerCase(), accent: tokensOf(id).color.accent.toLowerCase() })
/** A main colour that can be read in the look of the second site and not in that of the first, and the look it is for */
const [SECOND, PICKED] = ALL_BUILTIN_THEMES.flatMap(({ id }) =>
  ['#6d28d9', '#123c69', '#0f766e', '#1e3a8a', '#7a1f3d']
    .filter((primary) => id !== THEME && colourOf(id).primary !== primary && readable({ color: { primary } }, id) && !readable({ color: { primary } }, THEME))
    .map((primary) => [id, primary] as const),
)[0] as readonly [string, string]

/** A company whose first site has a colour of its own, and its second site in another look */
const twoSites = async (slug: string) => {
  const first = await newShop(slug)
  env.session = first.owner
  await storeElsewhere(first, { primary: GOOD })
  await asOwnerOfTables('ALTER TABLE site DROP CONSTRAINT IF EXISTS site_tenant_id_key')
  const [site] = await asPlatform<{ id: string }>(
    `INSERT INTO site (tenant_id, default_locale, locales, settings, created_at)
     SELECT tenant_id, default_locale, locales, jsonb_set(settings, '{theme}', jsonb_build_object('id', $2::text)), created_at + interval '1 day' FROM site WHERE id = $1
     RETURNING id`,
    [first.siteId, SECOND],
  )
  const [page] = await asPlatform<{ id: string }>(
    `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_data, draft_version)
     SELECT tenant_id, $2, route, page_type, status, draft_data, draft_version FROM page WHERE id = $1 RETURNING id`,
    [first.pageId, site?.id],
  )
  if (!site || !page) throw new Error('no second site')
  return { first, other: { ...first, siteId: site.id, pageId: page.id } satisfies Shop }
}
/** newShop needs the rule again: the start of a site relies on it */
const oneSiteEach = async () => {
  await asPlatform('DELETE FROM site s USING site older WHERE older.tenant_id = s.tenant_id AND older.created_at < s.created_at')
  await asOwnerOfTables('ALTER TABLE site DROP CONSTRAINT IF EXISTS site_tenant_id_key')
  await asOwnerOfTables('ALTER TABLE site ADD CONSTRAINT site_tenant_id_key UNIQUE (tenant_id)')
}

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
  await oneSiteEach()
})
afterAll(closeDb)

describe('the second site of a company', () => {
  it('shows its own colours, on the swatches, on the page and in the preview', async () => {
    const { other } = await twoSites('site-shown')
    await openShop(other)
    await showLooks()
    await settle(300)
    expect([painted(MAIN), painted(ACCENT)]).toEqual([colourOf(SECOND).primary, colourOf(SECOND).accent])
    expect(onCanvas()).toBe(colourOf(SECOND).primary)
    expect((await preview()).primary).toBe(colourOf(SECOND).primary)
  }, 60_000)

  it('keeps a colour picked for it, checked against its own look, and leaves the first site as it was', async () => {
    const { first, other } = await twoSites('site-picked')
    const before = await storedTheme(first)
    await openShop(other)
    await showLooks()
    await pick(MAIN, PICKED)
    await eventually(async () => (await storedTheme(other)).overrides?.color?.primary === PICKED, 'storing the colour on the second site')
    await settle(300)
    expect(await storedTheme(other)).toEqual({ id: SECOND, overrides: { color: { primary: PICKED } } })
    expect(await storedTheme(first)).toEqual(before)
    expect([painted(MAIN), onCanvas()]).toEqual([PICKED, PICKED])
    expect(said()).toContain(words.themeSaved)

    await closeEditor()
    await openShop(other)
    await showLooks()
    expect([painted(MAIN), onCanvas()]).toEqual([PICKED, PICKED])
  }, 60_000)

  it('gets the ready-made look that is chosen for it', async () => {
    const { first, other } = await twoSites('site-look')
    const before = await storedTheme(first)
    const next = ALL_BUILTIN_THEMES.find(({ id }) => id !== THEME && id !== SECOND)?.id
    await openShop(other)
    await showLooks()
    await click(document.querySelector(`[data-theme-id="${next}"]`))
    await eventually(async () => (await storedTheme(other)).id === next, 'changing the look of the second site')
    expect(await storedTheme(first)).toEqual(before)
  }, 60_000)

  it('shows its own colours in the advanced editor too', async () => {
    const { other } = await twoSites('site-advanced')
    await openShop(other)
    await press('advanced')
    const field = () => document.querySelector<HTMLInputElement>('#theme-color-primary:not(:disabled)')?.value.toLowerCase()
    await eventually(() => field() !== undefined, 'showing the advanced colours')
    expect(field()).toBe(colourOf(SECOND).primary)
  }, 60_000)
})

describe('the first site of a company with two', () => {
  it('shows and keeps its own colours', async () => {
    const { first, other } = await twoSites('site-first')
    await openShop(first)
    await showLooks()
    expect([painted(MAIN), onCanvas()]).toEqual([GOOD, GOOD])
    await pick(MAIN, OTHER)
    await eventually(async () => (await storedTheme(first)).overrides?.color?.primary === OTHER, 'storing the colour on the first site')
    expect(await storedTheme(other)).toEqual({ id: SECOND })
  }, 60_000)
})

describe('the site of another company', () => {
  it('is neither read nor changed by its number, and no site of our own stands in for it', async () => {
    const theirs = await newShop('site-theirs')
    await storeElsewhere(theirs, { primary: OTHER })
    const ours = await newShop('site-ours')
    env.session = ours.owner
    await storeElsewhere(ours, { primary: GOOD })
    const stamp = await loadSiteTheme(db, theirs.owner, theirs.siteId)
    if (!stamp.ok) throw new Error('no theme')

    const { loadThemeAction } = await import('@/app/editor/actions')
    const read = await (loadThemeAction as (siteId: string) => Promise<object>)(theirs.siteId)
    // `persisted` stands for a site that was found
    expect(read).not.toMatchObject({ persisted: true })
    for (const secret of [theirs.siteId, ours.siteId, OTHER, GOOD, stamp.updatedAt]) expect(JSON.stringify(read)).not.toContain(secret)

    expect(await env.realSave?.(theirs.siteId, { color: { primary: GOOD } }, stamp.updatedAt)).toEqual({ ok: false, issues: [words.themeUnavailable] })
    expect(await storedTheme(theirs)).toEqual({ id: THEME, overrides: { color: { primary: OTHER } } })
  }, 60_000)
})
