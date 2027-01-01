// @vitest-environment happy-dom
// The motion panel of the page editor on the real server functions and migrated tables: what the merchant clicks here is what
// the built site moves by. Only the signed-in member, the database handle and element.animate are supplied by the test.
import { MESSAGES } from '@platform/i18n'
import { buildThemeCss } from '@platform/renderer/storefront-css'
import type { SiteMotion, ThemeOverrides } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

type Member = { tenantId: string; userId: string }
const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session, requireSession: async () => ctx.session }))

import { ThemePanel } from '@/app/editor/theme-panel'
import { MotionPanel } from '@/editor/motion-panel'
import en from '@/editor/motion-panel/en.json'
import zhCN from '@/editor/motion-panel/zh-CN.json'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadSiteMotion, saveSiteMotion } from '@/server/site-motion'

const words = MESSAGES.en.editor
const QUIET: SiteMotion = { theme: 'quiet', enabled: true, speed: 'normal' }

/** The style and motion panels as the window puts them together, beside a page with one section on the canvas */
function Editor({ siteId, canEdit = true }: { siteId: string | null; canEdit?: boolean }) {
  const [overrides, setOverrides] = useState<ThemeOverrides>({})
  const [siteRevision, setSiteRevision] = useState<{ from: string; to: string } | null>(null)
  return h(
    'div',
    null,
    h(ThemePanel, { overrides, onChange: setOverrides, siteRevision }),
    h(MotionPanel, { uiLocale: 'en', canEdit, siteId, onSiteChange: setSiteRevision }),
    h('div', { 'data-editor-canvas': 'true' }, h('div', { 'data-block-type': 'RichText' }, h('section', { className: 'block-richtext' }, 'Words'))),
  )
}

describe('editor motion panel', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  let host: HTMLDivElement
  let root: Root | null = null
  let played: { el: Element; duration: unknown }[] = []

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
  const workspace = async (slug: string) => {
    await asPlatform(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $1 || ' Lighting', $1, 'MY', 'lighting', '1.0', 'ONBOARDING')`,
      [slug],
    )
    const owner = await join(slug, 'OWNER')
    await generateOnboardingDraft(db, owner, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const [site] = await asPlatform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [owner.tenantId])
    ctx.session = owner
    return { owner, siteId: String(site?.id) }
  }
  type Workspace = Awaited<ReturnType<typeof workspace>>
  const settingsOf = async (w: Workspace) => {
    const [row] = await asPlatform<{ settings: Record<string, unknown>; stamp: string }>('SELECT settings, updated_at::text AS stamp FROM site WHERE id = $1', [
      w.siteId,
    ])
    return row as { settings: Record<string, unknown>; stamp: string }
  }
  /** The settings and stylesheet of the site as publishing builds it */
  const built = async (w: Workspace, released?: { settings: unknown }) => {
    const site = await assembleMerchantSiteSpecFromDb({
      ...{ db, session: w.owner, siteId: w.siteId, activeLocale: 'en' as const },
      ...(released ? { publishedDocs: new Map(), publishedSettings: released.settings } : {}),
    })
    return { motion: site.siteSpec.settings.motion, css: buildThemeCss(site.theme, site.siteSpec.settings) }
  }

  const until = async (done: () => boolean, what: string) => {
    for (let i = 0; i < 400 && !done(); i += 1)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })
    if (!done()) throw new Error(`${what} did not happen: ${host.textContent}`)
  }
  const says = (text: string) => host.textContent?.includes(text) ?? false
  const open = async (props: Parameters<typeof Editor>[0]) => {
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    await act(async () => root?.render(h(NextIntlClientProvider, { locale: 'en', messages: MESSAGES.en } as never, h(Editor, props))))
    await until(() => !says(en.loading), 'loading')
  }
  const find = <T extends HTMLElement>(selector: string): T => {
    const found = host.querySelector<T>(selector)
    if (!found) throw new Error(`missing ${selector}`)
    return found
  }
  const click = async (selector: string) => act(async () => find(selector).click())
  const chosen = () => host.querySelector('[data-motion-theme][aria-pressed="true"]')?.getAttribute('data-motion-theme')

  beforeAll(async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    ctx.getDb.mockResolvedValue(db)
    Element.prototype.animate = function (this: Element, _frames, timing) {
      played.push({ el: this, duration: (timing as KeyframeAnimationOptions).duration })
      return { cancel() {}, onfinish: null } as unknown as Animation
    }
  }, 120_000)
  afterEach(async () => {
    await act(async () => root?.unmount())
    root = null
    document.body.innerHTML = ''
    played = []
  })
  afterAll(async () => {
    await tdb.close()
  })

  it('opens on what a site without a choice moves by, and opening writes nothing', async () => {
    const w = await workspace('motion-open')
    const before = await settingsOf(w)
    expect(await built(w)).toMatchObject({ motion: undefined })
    await open({ siteId: w.siteId })
    expect(chosen()).toBe('quiet')
    expect(find('[role="switch"]').getAttribute('aria-checked')).toBe('true')
    expect(await settingsOf(w)).toEqual(before)
  })

  it('one click saves, plays on the page being edited, and the next build moves that way', async () => {
    const w = await workspace('motion-click')
    await open({ siteId: w.siteId })
    await click('[data-motion-theme="lively"]')
    await until(() => says(en.saved), 'saving')
    const section = find('[data-editor-canvas] .block-richtext')
    expect(played).toContainEqual({ el: section, duration: 520 })
    await click('[data-motion-speed="slow"]')
    await until(() => says(en.saved), 'saving')
    expect(played).toContainEqual({ el: section, duration: 780 })
    const { motion, css } = await built(w)
    expect(motion).toEqual({ theme: 'lively', enabled: true, speed: 'slow' })
    expect(css).toContain('--motion-duration-reveal: 780ms;')
    const { settings } = await settingsOf(w)
    expect(settings).toMatchObject({ theme: { id: 'lighting-industrial' }, motion: { theme: 'lively' } })
    const log = await asPlatform<{ n: number }>("SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'site.motion_updated'", [
      w.owner.tenantId,
    ])
    expect(log[0]?.n).toBe(2)
  })

  it('the switch turns every movement of the built site off and on again, and keeps the theme', async () => {
    const w = await workspace('motion-switch')
    await saveSiteMotion(db, w.owner, w.siteId, { theme: 'premium', enabled: true, speed: 'fast' })
    await open({ siteId: w.siteId })
    expect(chosen()).toBe('premium')
    await click('[role="switch"]')
    await until(() => says(en.saved), 'saving')
    expect(played).toHaveLength(0)
    expect(host.querySelector('[data-motion-theme]')).toBeNull()
    expect((await built(w)).css).not.toContain('prefers-reduced-motion: no-preference')
    await click('[role="switch"]')
    await until(() => says(en.saved), 'saving')
    expect((await built(w)).motion).toEqual({ theme: 'premium', enabled: true, speed: 'fast' })
  })

  it('of several quick clicks the last one stands', async () => {
    const w = await workspace('motion-quick')
    await open({ siteId: w.siteId })
    await act(async () => {
      for (const theme of ['lively', 'premium', 'quiet', 'premium']) find(`[data-motion-theme="${theme}"]`).click()
    })
    await until(() => says(en.saved), 'saving')
    expect(chosen()).toBe('premium')
    expect((await built(w)).motion?.theme).toBe('premium')
  })

  it('a colour can be saved right after, without a conflict', async () => {
    const w = await workspace('motion-colour')
    await open({ siteId: w.siteId })
    const hex = `input[aria-label="${words.themeColorHex.replace('{label}', words.themeColorPrimary)}"]`
    await until(() => !find<HTMLInputElement>(hex).disabled, 'the colours')
    await click('[data-motion-theme="lively"]')
    await until(() => says(en.saved), 'saving')
    await act(async () => {
      const input = find<HTMLInputElement>(hex)
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '#ffcc00')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = () => [...host.querySelectorAll('button')].find((b) => b.textContent === words.themeSave)
    await until(() => save()?.disabled === false, 'the save button')
    await act(async () => save()?.click())
    await until(() => says(words.themeSaved) || says(words.themeConflict), 'the style save')
    expect(says(words.themeConflict)).toBe(false)
    expect((await settingsOf(w)).settings).toMatchObject({ motion: { theme: 'lively' }, theme: { overrides: { color: { primary: '#ffcc00' } } } })
  })

  it('a site built again from what is live keeps the animation it went live with', async () => {
    const w = await workspace('motion-live')
    await saveSiteMotion(db, w.owner, w.siteId, { ...QUIET, theme: 'premium' })
    // live before anyone could choose, and live with another choice
    expect((await built(w, { settings: { theme: { id: 'lighting-industrial' } } })).motion).toBeUndefined()
    expect((await built(w, { settings: { motion: { ...QUIET, theme: 'lively' } } })).motion?.theme).toBe('lively')
    expect((await built(w)).motion?.theme).toBe('premium')
  })

  it('a member without the right sees the choice and cannot change it; another company sees nothing', async () => {
    const w = await workspace('motion-rights')
    const finance = await join('motion-rights', 'FINANCE')
    const before = await settingsOf(w)
    expect(await saveSiteMotion(db, finance, w.siteId, { ...QUIET, theme: 'lively' })).toEqual({ ok: false, reason: 'read_only' })
    const other = await workspace('motion-other')
    expect(await loadSiteMotion(db, other.owner, w.siteId)).toBeNull()
    expect(await saveSiteMotion(db, other.owner, w.siteId, QUIET)).toEqual({ ok: false, reason: 'no_site' })
    expect(await settingsOf(w)).toEqual(before)
    ctx.session = w.owner
    await open({ siteId: w.siteId, canEdit: false })
    expect(says(en.readOnly)).toBe(true)
    expect(find<HTMLButtonElement>('[data-motion-theme="lively"]').disabled).toBe(true)
  })

  it('a save that fails puts the last saved choice back and says so', async () => {
    const w = await workspace('motion-fail')
    await open({ siteId: w.siteId })
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    ctx.getDb.mockRejectedValueOnce(new Error('offline'))
    await click('[data-motion-theme="premium"]')
    await until(() => says(en.errors.failed), 'the message')
    quiet.mockRestore()
    expect(chosen()).toBe('quiet')
  })

  it('says it in plain words in both languages, with the same texts in each', () => {
    const texts = (value: unknown, at = ''): string[] =>
      typeof value === 'string' ? [at] : Object.entries(value as object).flatMap(([key, part]) => texts(part, `${at}.${key}`))
    expect(texts(zhCN)).toEqual(texts(en))
    expect(JSON.stringify(Object.values(en))).not.toMatch(/component|container|variant|block|slot/i)
    expect(JSON.stringify(zhCN)).not.toMatch(/组件|容器|变体|区块|插槽/)
  })
})
