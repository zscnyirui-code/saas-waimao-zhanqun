// B3-05 / C3-11: surface, secondary text and border follow the background and text, whichever page changes them; values left
// behind from an earlier pair are put right by the next save of either page.

import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast, type Theme } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: mocks.session, requireSession: mocks.session }))
vi.mock('@/server/db', () => ({ getDb: mocks.getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { saveThemeAction, themeEditAction } from '@/app/editor/actions'
import { brandArchiveSchema, loadCompanyProfileForms, saveBrandArchive } from '@/server/company-profile-settings'
import { loadSiteTheme } from '@/server/site-theme'

describe('the colours that follow the background and the text', () => {
  let tdb: TestDb
  let a: Awaited<ReturnType<typeof workspace>>

  const sql = <T>(text: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const one = async (text: string, params: unknown[] = []) => String((await sql<{ id: string }>(text, params))[0]?.id)
  const member = async (tenantId: string, email: string, role: string) => {
    const userId = await one('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [email])
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, userId, role])
    return { tenantId, userId }
  }

  async function workspace(slug: string) {
    const tenantId = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
      [slug],
    )
    const owner = await member(tenantId, `owner@${slug}.test`, 'OWNER')
    const siteId = await one(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en']) RETURNING id`, [tenantId])
    const home = {
      root: { props: { title: 'Home' } },
      content: [{ type: 'Hero', props: { id: 'hero', _v: 1, headline: 'Published headline', align: 'start', media: { kind: 'none' } } }],
    }
    const pageId = await one(
      `INSERT INTO page (tenant_id, site_id, route, page_type, status, draft_version, draft_data)
       VALUES ($1, $2, '/', 'HOME', 'DRAFT', 1, $3::jsonb) RETURNING id`,
      [tenantId, siteId, JSON.stringify({ schemaVersion: 1, locales: { en: home } })],
    )
    return { ...owner, siteId, pageId, home }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    a = await workspace('acme')
    mocks.session.mockResolvedValue({ tenantId: a.tenantId, userId: a.userId })
  })
  afterAll(async () => {
    await tdb?.close()
  })

  type Overrides = { color?: Record<string, string>; font?: Record<string, string> }
  const stored = async () =>
    ((await sql<{ o: Overrides | null }>("SELECT settings->'theme'->'overrides' AS o FROM site WHERE tenant_id = $1", [a.tenantId]))[0]?.o ?? {}) as Overrides
  const setTheme = (id: string, overrides: Overrides = {}) =>
    sql(
      "UPDATE site SET settings = jsonb_build_object('schemaVersion', 1, 'defaultLocale', 'en', 'locales', to_jsonb(locales), 'theme', $2::jsonb), updated_at = now() WHERE tenant_id = $1",
      [a.tenantId, JSON.stringify({ id, overrides })],
    )
  async function brandSave(colors: { backgroundColor?: string; textColor?: string } = {}) {
    const archive = (await loadCompanyProfileForms(await mocks.getDb(), a))?.archive
    if (!archive) throw new Error('no forms')
    const was = {
      colors: {
        primaryColor: archive.primaryColor ?? '#1d4ed8',
        onPrimaryColor: archive.onPrimaryColor ?? '#ffffff',
        backgroundColor: archive.backgroundColor ?? '#ffffff',
        textColor: archive.textColor ?? '#0f172a',
      },
      fonts: { heading: archive.headingFont ?? 'inter', body: archive.bodyFont ?? 'inter' },
    }
    const input = brandArchiveSchema.parse({ ...was, colors: { ...was.colors, ...colors }, was, bannedTerms: [], uploadedFonts: [] })
    return saveBrandArchive(await mocks.getDb(), a, input)
  }
  /** the theme panel: each edit builds on what the last one returned, then one save */
  async function editorSave(...edits: object[]) {
    const loaded = await loadSiteTheme(await mocks.getDb(), a)
    if (!loaded.ok) throw new Error('no theme')
    let overrides: unknown = loaded.overrides
    let contrast: unknown[] = []
    for (const edit of edits) {
      const out = await themeEditAction(overrides, edit)
      if (!out.ok) throw new Error(out.issues.join())
      overrides = out.overrides
      contrast = out.contrast
    }
    const saved = await saveThemeAction(loaded.siteId, overrides, loaded.updatedAt)
    return { saved, contrast, overrides }
  }
  const DERIVED = ['surface', 'textMuted', 'border']
  const readable = (theme: Theme, o: Overrides) => checkContrast(applyOverrides(theme.tokens, o))
  const themes = ALL_BUILTIN_THEMES.map((t) => [t.id, t] as const)
  const flipped = (theme: Theme) =>
    theme.tokens.color.background.toLowerCase() >= '#888888'
      ? { backgroundColor: '#0b1220', textColor: '#ffffff' }
      : { backgroundColor: '#fdf6e3', textColor: '#141a21' }

  it.each(themes)('%s: resetting background and text in the editor takes the three with them', async (id, theme) => {
    await setTheme(id, { color: { primary: '#7a1f5c', onPrimary: '#ffffff' }, font: { heading: 'manrope' } })
    await brandSave(flipped(theme))
    expect(Object.keys((await stored()).color ?? {})).toEqual(expect.arrayContaining(DERIVED))
    const out = await editorSave({ color: { background: null } }, { color: { text: null } })
    expect(out.contrast).toEqual([])
    expect(out.saved, JSON.stringify(out.saved)).toMatchObject({ ok: true })
    // the merchant's primary and font stay
    expect(await stored()).toEqual({ color: { primary: '#7a1f5c', onPrimary: '#ffffff' }, font: { heading: 'manrope' } })
  })

  it.each(themes)('%s: a pair typed in the editor brings its own three, in the preview too', async (id, theme) => {
    await setTheme(id)
    const pair = flipped(theme)
    await brandSave({ backgroundColor: theme.tokens.color.background, textColor: theme.tokens.color.text })
    const out = await editorSave({ color: { background: pair.backgroundColor } }, { color: { text: pair.textColor } })
    expect(out.contrast).toEqual([])
    expect(out.saved, JSON.stringify(out.saved)).toMatchObject({ ok: true })
    const now = await stored()
    expect(Object.keys(now.color ?? {}).sort()).toEqual(['background', 'border', 'surface', 'text', 'textMuted'])
    expect(readable(theme, now)).toEqual([])
    // both pages give the same pair the same three
    await setTheme(id)
    await brandSave(pair)
    expect(await stored()).toEqual(now)
  })

  const left = { surface: '#0f1525', textMuted: '#b3b6bc', border: '#32384a' }

  it.each(themes)('%s: values left from an earlier pair are put right by the next save of either page', async (id, theme) => {
    for (const color of [left, { ...left, background: '#fdf6e3', text: '#141a21' }]) {
      await setTheme(id, { color, font: { body: 'inter' } })
      await brandSave()
      const afterBrand = await stored()
      expect(readable(theme, afterBrand)).toEqual([])
      expect(afterBrand.font).toEqual({ body: 'inter' })
      expect(afterBrand.color?.surface).not.toBe(left.surface)
      await setTheme(id, { color, font: { body: 'inter' } })
      const out = await editorSave({ font: { heading: 'manrope' } })
      expect(out.contrast).toEqual([])
      expect(out.saved, JSON.stringify(out.saved)).toMatchObject({ ok: true })
      expect(await stored()).toEqual({ ...(afterBrand.color ? { color: afterBrand.color } : {}), font: { heading: 'manrope', body: 'inter' } })
    }
  })

  it('a draft that still holds left values is saved without them and returned as stored', async () => {
    await setTheme('lighting-studio', { color: left })
    const loaded = await loadSiteTheme(await mocks.getDb(), a)
    if (!loaded.ok) throw new Error('no theme')
    const saved = await saveThemeAction(loaded.siteId, loaded.overrides, loaded.updatedAt)
    expect(saved).toMatchObject({ ok: true, overrides: {} })
    expect(await stored()).toEqual({})
  })

  it('leaves a site alone whose background or text was chosen without them', async () => {
    await setTheme('lighting-studio', { color: { background: '#fdf6e3' } })
    await brandSave()
    expect((await editorSave({ font: { heading: 'manrope' } })).saved).toMatchObject({ ok: true })
    expect(await stored()).toEqual({ color: { background: '#fdf6e3' }, font: { heading: 'manrope' } })
  })
})
