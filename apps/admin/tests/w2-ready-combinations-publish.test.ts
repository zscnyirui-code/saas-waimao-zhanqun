// The ready-made combinations as buyers get them: compiled in every built-in theme and really published, exactly as the
// library adds them, and drawn alike in the library. Contrast and overflow need a browser and are not covered here.
import { randomUUID } from 'node:crypto'
import { createStaticSiteRenderer } from '@platform/renderer'
import { BUILTIN_COMBINATIONS } from '@platform/renderer/builtin-combinations'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { exampleMarks, withoutUnfilledExamples } from '@platform/renderer/unfilled-examples'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { fromPuckData, toPuckData } from '@/editor/puck-data'
import { sampleProps } from '@/editor/section-catalog'
import { thumbnailHtml } from '@/editor/section-thumbnail'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { saveDraft } from '@/server/pages'

type Locale = 'en' | 'zh-CN'
type Block = { type: string; props: Record<string, unknown> }
const LOCALES = ['en', 'zh-CN'] as const
const FORMS = ['InquiryForm', 'ContactForm']

const withIds = (block: Block, id: string): Block => ({
  type: block.type,
  props: {
    ...Object.fromEntries(
      Object.entries(block.props).map(([key, value]) => [
        key,
        Array.isArray(value) ? value.map((v, n) => (v?.props ? withIds(v, `${id}-${key}-${n}`) : v)) : value,
      ]),
    ),
    id,
  },
})
/** The version a section is saved with, which a release asks for */
const versioned = ({ type, props }: Block): Block => {
  const inner = Object.entries(props).map(([key, value]) => [key, Array.isArray(value) ? value.map((v) => (v?.type && v.props ? versioned(v) : v)) : value])
  return { type, props: { ...Object.fromEntries(inner), _v: FULL_BLOCK_REGISTRY.get(type)?.version } }
}
/** The sections of a combination as the library puts them on a page */
const added = ({ id, blocks }: (typeof BUILTIN_COMBINATIONS)[number], locale: Locale): Block[] =>
  blocks.map(({ type, variant, props }, n) => {
    const def = FULL_BLOCK_REGISTRY.get(type)
    if (!def) throw new Error(type)
    return withIds({ type, props: { ...sampleProps(def, locale), ...props, ...(variant ? { _variant: variant } : {}) } }, `cmb-${id}-${n}`)
  })
/** All of them on one page, which holds one form */
const everything = (locale: Locale): Block[] => {
  let form = false
  return BUILTIN_COMBINATIONS.flatMap((combination) => added(combination, locale)).filter(({ type }) => {
    if (!FORMS.includes(type)) return true
    if (form) return false
    form = true
    return true
  })
}
const page = (content: Block[]) => ({ root: { props: { title: 'Home' } }, content }) as unknown as PageData
const escaped = (text: string) => text.replaceAll('&', '&amp;').replaceAll("'", '&#39;')
const firstWords = ({ props }: Block) =>
  ['headline', 'title', 'text', 'label', 'message'].map((key) => props[key]).find((value): value is string => typeof value === 'string' && value !== '')
/** Each section is on the page, by its first words */
const expectAll = (html: string, blocks: Block[], where: string) => {
  for (const block of blocks) {
    const words = firstWords(block)
    if (words) expect(html, `${where}: ${String(block.props.id)} ${block.type}`).toContain(escaped(words))
  }
}

describe.each(LOCALES)('in %s', (locale) => {
  it('nothing in them is held back as an example nobody has touched', () => {
    for (const combination of BUILTIN_COMBINATIONS) {
      const data = page(added(combination, locale))
      expect(fromPuckData(toPuckData(data), FULL_BLOCK_REGISTRY).ok, combination.id).toBe(true)
      expect(withoutUnfilledExamples(data, locale).content, combination.id).toEqual(data.content)
      expect(exampleMarks(data, locale), combination.id).toEqual([])
    }
  })

  it('no section is drawn empty in the library, in any of the 14 themes', () => {
    expect(ALL_BUILTIN_THEMES).toHaveLength(14)
    for (const theme of ALL_BUILTIN_THEMES) {
      for (const combination of BUILTIN_COMBINATIONS) {
        for (const block of added(combination, locale)) {
          const html = thumbnailHtml([block], locale, { theme })
          const shows = html.replace(/<[^>]*>/g, '').trim() !== '' || /<(img|svg|hr|input|textarea)\b|block-spacer/.test(html)
          expect(shows, `${theme.id} ${String(block.props.id)} ${block.type}`).toBe(true)
        }
      }
    }
  }, 60_000)

  it.each(ALL_BUILTIN_THEMES.map((theme) => [theme.id, theme] as const))('all compile for buyers in the theme %s', (id, theme) => {
    const demo = buildDemoCompileInput()
    const blocks = everything(locale)
    const pages = demo.site.pages.map((entry) => {
      if (entry.type !== 'HOME') return entry
      const document = entry.document as { locales: Record<string, { content: unknown[] }> }
      const locales = Object.fromEntries(
        Object.entries(document.locales).map(([key, data]) => [key, key === locale ? { ...data, content: blocks.map(versioned) } : data]),
      )
      return { ...entry, document: { ...document, locales } }
    })
    const settings = { ...demo.site.settings, theme: { ...demo.site.settings.theme, id } }
    const { files } = createStaticSiteRenderer().compileStaticSiteRelease({ ...demo, theme, site: { ...demo.site, settings, pages } } as typeof demo)
    const html = String(files[locale === 'en' ? 'index.html' : 'zh-CN/index.html']?.content)
    expectAll(html, blocks, id)
    expect(html.match(/ id="inquiry"/g)).toHaveLength(1)
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1])
    expect(ids.filter((value, n) => ids.indexOf(value) !== n)).toEqual([])
  })
})

describe('a real publish', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it.each(LOCALES)(
    'puts every combination on the %s home page as it was added',
    async (locale) => {
      const shop = { tenantId: randomUUID(), userId: randomUUID() }
      const slug = `ready-${shop.tenantId.slice(0, 8)}`
      await asPlatform(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, 'Ready Lighting', 'ready', 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [shop.tenantId, slug],
      )
      await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'o')", [shop.userId, `owner@${slug}.test`])
      await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
      await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
      await asPlatform('INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, $2, ARRAY[$2]) ON CONFLICT (tenant_id) DO NOTHING', [
        shop.tenantId,
        locale,
      ])
      env.session = shop
      await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale })
      const [home] = await asPlatform<{ id: string; site_id: string; draft_version: number }>(
        "SELECT id, site_id, draft_version FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
        [shop.tenantId],
      )
      if (!home) throw new Error('no home page')
      const files = new Map<string, string>()
      const storefrontTarget = {
        siteEngine: {
          validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
          allocatePlatformSubdomain: (_t: string, label: string) => `${label}.sites.neutral-host.test`,
          publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
            for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
            return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
          },
        },
      } as unknown as StorefrontPublishTarget
      const blocks = everything(locale)
      const data = toPuckData(page(blocks))
      const saved = await saveDraft(db, shop, { pageId: home.id, locale, baseVersion: home.draft_version, data, requiredBlockIds: [] })
      expect(saved).toEqual({ ok: true, draftVersion: expect.any(Number) })
      const result = await runPublishRelease(data, locale, {
        target: { siteId: home.site_id, pageId: home.id, expectedDraftVersion: (saved as { draftVersion: number }).draftVersion },
        storefrontTarget,
      })
      expect(result).toMatchObject({ ok: true })
      expectAll(files.get('index.html') ?? '', blocks, 'published')
    },
    120_000,
  )
})
