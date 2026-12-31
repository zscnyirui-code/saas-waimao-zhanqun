// A shop with a site, and its colours in the easy editor, for the tests of review round 1 of PR #2299: real server functions
// and routes on migrated tables. The test file replaces the signed-in member and the database handle.
import { MESSAGES } from '@platform/i18n'
import { ALL_BUILTIN_THEMES, getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import type { PageData, ThemeOverrides } from '@platform/sitespec'
import { act } from 'react'
import { vi } from 'vitest'
import { themePreview } from '@/editor/theme-edit'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadSiteTheme, saveThemeOverrides } from '@/server/site-theme'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { answered } from './c3-pr2299-review1-reads.ts'
import { editorWindow, openEditor, settle, tool, typeInto, until } from './c3-pr2299-window.ts'

export type Member = { tenantId: string; userId: string }
export interface Shop {
  owner: Member
  slug: string
  siteId: string
  pageId: string
}
export const words = MESSAGES.en.editor
export const THEME = 'lighting-industrial'
export const tokensOf = (id: string) => {
  const theme = getBuiltinThemeById(id)
  if (!theme) throw new Error(`no theme ${id}`)
  return theme.tokens
}
export const own = { primary: tokensOf(THEME).color.primary.toLowerCase(), accent: tokensOf(THEME).color.accent.toLowerCase() }
export const readable = (overrides: ThemeOverrides, id = THEME) => themePreview(tokensOf(id), overrides).contrast.length === 0
export const CANDIDATES = ['#6d28d9', '#123c69', '#0f766e', '#1e3a8a', '#7a1f3d', '#ff8800', '#00b8a9', '#8fd694', '#ffff66', '#ffffff', '#808080', '#000000']
export const [GOOD, OTHER, THIRD] = CANDIDATES.filter((primary) => primary !== own.primary && readable({ color: { primary } })) as [string, string, string]
export const BAD = {
  primary: CANDIDATES.find((primary) => !readable({ color: { primary } })) as string,
  accent: CANDIDATES.find((accent) => !readable({ color: { accent } })) as string,
}
/** Another look, with other colours than the first one */
export const NEXT = ALL_BUILTIN_THEMES.find(({ tokens: { color } }) => color.primary.toLowerCase() !== own.primary && color.accent.toLowerCase() !== own.accent)
  ?.id as string

let tdb: TestDb
export let db: ReturnType<typeof createEntryDb>
export const openDb = async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  return db
}
export const closeDb = async () => tdb?.close()
export const asOwnerOfTables = (sql: string) => tdb.admin.query(sql)
export const asPlatform = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

export const join = async (slug: string, role: string): Promise<Member> => {
  const email = `${slug}-${role.toLowerCase()}@x.test`
  await asPlatform('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
  const [member] = await asPlatform<Member>(
    `INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, $3, 'ACTIVE' FROM tenant t, user_account u
      WHERE t.slug = $1 AND u.email = $2 RETURNING tenant_id AS "tenantId", user_id AS "userId"`,
    [slug, email, role],
  )
  return member as Member
}
export async function newShop(slug: string): Promise<Shop> {
  await asPlatform(
    `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $1 || ' Lighting', $1, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [slug],
  )
  const owner = await join(slug, 'OWNER')
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [owner.tenantId])
  await generateOnboardingDraft(db, owner, { scheme: 'A', theme: 'technical', builtinThemeId: THEME, locale: 'en' })
  const [home] = await asPlatform<{ siteId: string; pageId: string }>(
    `SELECT site_id AS "siteId", id AS "pageId" FROM page WHERE tenant_id = $1 AND page_type = 'HOME'`,
    [owner.tenantId],
  )
  if (!home) throw new Error('no home page')
  return { owner, slug, ...home }
}
export const storedTheme = async ({ siteId }: Pick<Shop, 'siteId'>) => {
  const [row] = await asPlatform<{ theme: { id: string; overrides?: ThemeOverrides } }>("SELECT settings -> 'theme' AS theme FROM site WHERE id = $1", [siteId])
  if (!row) throw new Error('no site')
  return row.theme
}
export const storedColours = async (shop: Pick<Shop, 'siteId'>) => (await storedTheme(shop)).overrides?.color ?? {}
/** Stores colours the way another tab or a colleague does */
export const storeElsewhere = async (shop: Shop, color: NonNullable<ThemeOverrides['color']>, member = shop.owner) => {
  const read = await loadSiteTheme(db, member, shop.siteId)
  if (!read.ok) throw new Error('no theme')
  const saved = await saveThemeOverrides(db, member, { siteId: shop.siteId, overrides: { color }, baseUpdatedAt: read.updatedAt })
  if (!saved.ok) throw new Error('the other tab could not save')
}

/** The two routes of the admin that the ready-made looks use, whatever address the read of one site has */
export const serveRoutes = async () => {
  const site = (await import('@/app/api/merchant/site/theme/route')) as { GET: (request: Request) => Promise<Response> }
  const sites = (await import('@/app/api/merchant/sites/[siteId]/theme/route')) as unknown as Record<
    string,
    ((request: Request, context: { params: Promise<{ siteId: string }> }) => Promise<Response>) | undefined
  >
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const request = new Request(`https://admin.neutral-host.test${path}`, init)
    // a browser adds these two by itself, and happy-dom lets no script do it
    const headers = new Headers({ ...(init.headers as Record<string, string>), origin: 'https://admin.neutral-host.test', host: 'admin.neutral-host.test' })
    Object.defineProperty(request, 'headers', { value: headers })
    const { pathname } = new URL(request.url)
    const siteId = /^\/api\/merchant\/sites\/([^/]+)\/theme$/.exec(pathname)?.[1]
    const method = init.method ?? 'GET'
    const answer = siteId ? sites[method]?.(request, { params: Promise.resolve({ siteId }) }) : undefined
    if (method !== 'GET') return answer ?? Response.json({}, { status: 404 })
    if (answer) return answered(() => answer)
    if (pathname === '/api/merchant/site/theme') return answered(() => site.GET(request))
    throw new Error(`the test has no answer for ${path}`)
  })
}

/** The editor as a reload of the page opens it: with what is stored now */
export async function openShop(shop: Shop, options: Partial<Parameters<typeof openEditor>[0]> = {}) {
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
      persisted: { siteId: shop.siteId, pageId: shop.pageId, draftVersion: now.version, openedById: true },
      initialPages: [{ pageId: shop.pageId, route: '/', pageType: 'HOME' }] as never,
      ...options.props,
    },
  })
}

export const swatches = () => [...document.querySelectorAll<HTMLElement>('[data-editor-custom-colors] [data-color-swatch-trigger]')]
export const MAIN = 0
export const ACCENT = 1
const hexOf = (paint: string) => {
  const [r, g, b] = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(paint)?.slice(1).map(Number) ?? []
  return r === undefined ? paint.trim().toLowerCase() : `#${[r, g, b].map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`
}
/** The colour a swatch is painted in */
export const painted = (at: number) => {
  const swatch = swatches()[at]
  const paint = [swatch, ...(swatch?.querySelectorAll<HTMLElement>('*') ?? [])]
    .map((element) => element?.style.backgroundColor || element?.style.background)
    .find(Boolean)
  return hexOf(paint ?? '')
}
/** The main colour of the page on the canvas */
export const onCanvas = () => {
  const roots = [document, ...[...document.querySelectorAll('iframe')].map((frame) => frame.contentDocument)]
  const page = roots.flatMap((root) => [...(root?.querySelectorAll<HTMLElement>('.editor-canvas-root, .ec-page') ?? [])])
  return page
    .map((element) => element.style.getPropertyValue('--color-primary'))
    .find(Boolean)
    ?.toLowerCase()
}
export const showColours = async () => {
  await tool('style')
  await until(() => swatches().length >= 2, 'showing the colours')
}
/** … and the ready-made looks beside them, which come with an answer of the server */
export const showLooks = async () => {
  await showColours()
  await until(() => document.querySelector('[data-theme-id]') !== null, 'showing the looks')
  await settle(200)
}
export const pick = async (at: number, colour: string) => {
  const field = () => document.querySelector('.react-colorful')?.closest('[role="dialog"]')?.querySelector<HTMLInputElement>('input')
  if (!field() || swatches()[at]?.getAttribute('aria-expanded') !== 'true') {
    await act(async () => {
      swatches()[at]?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }))
      swatches()[at]?.click()
    })
    await settle()
  }
  const input = field()
  if (!input) throw new Error('the picker has no field for the colour')
  await typeInto(input, colour)
}
export const eventually = async (done: () => boolean | Promise<boolean>, what: string, ms = 5_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await settle(50)) if (await done()) return
  throw new Error(`${what} did not happen`)
}
/** What the window, its dialogs and its toasts say */
export const said = () =>
  [document.querySelector('[data-editor-window]'), ...document.querySelectorAll('[role="dialog"], [data-sonner-toast]')]
    .map((part) => part?.textContent ?? '')
    .join('\n')
export const press = async (name: 'preview' | 'publish' | 'close' | 'advanced') => {
  const button =
    name === 'preview'
      ? [...editorWindow().querySelectorAll<HTMLElement>('header button')].find((found) => found.textContent?.trim() === 'Preview')
      : editorWindow().querySelector<HTMLElement>(
          { publish: '[data-prominent-cta="publish"]', close: '[data-editor-close]', advanced: '[data-editor-advanced]' }[name],
        )
  if (!button) throw new Error(`no button for ${name}`)
  await act(async () => button.click())
}
/** The page of the preview, and what its dialog and the toasts say beside it */
export const preview = async () => {
  const shown = () => document.querySelector<HTMLIFrameElement>('iframe[sandbox="allow-scripts"][srcdoc]')
  await press('preview')
  await eventually(() => shown() !== null, 'the preview', 8_000)
  const frame = shown() as HTMLIFrameElement
  const primary = /--color-primary:\s*(#[0-9a-fA-F]{6})/.exec(frame.getAttribute('srcdoc') ?? '')?.[1]?.toLowerCase()
  const beside = [frame.closest('[role="dialog"], dialog'), ...document.querySelectorAll('[data-sonner-toast]')]
  return { primary, says: beside.map((part) => part?.textContent ?? '').join('\n') }
}
/** The pause after a pick that waits for the next one never ends: only what is done next can store the colour */
export const withoutPause = () => {
  const real = globalThis.setTimeout
  vi.stubGlobal('setTimeout', ((run: () => void, ms = 0, ...rest: never[]) => (ms >= 400 && ms < 2_000 ? real(() => {}, ms) : real(run, ms, ...rest))) as never)
}
