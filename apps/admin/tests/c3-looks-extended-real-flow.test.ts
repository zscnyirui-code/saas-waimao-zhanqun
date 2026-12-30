// @vitest-environment happy-dom
// The looks of the 21 blocks that had only one: the editor offers them, and buyers get the look that was chosen.
import { randomUUID } from 'node:crypto'
import { LOOKS_BY_TYPE, lookClass } from '@platform/renderer/block-looks'
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { EXTENDED_BLOCKS, FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { LOOKS_EXTENDED_CSS } from '@platform/renderer/looks-extended'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))

import { fieldsForBlock } from '@/editor/puck-config'
import { fromPuckData, toPuckData } from '@/editor/puck-data'
import { sampleProps } from '@/editor/section-catalog'
import { looksOf, ownSpace } from '@/editor/section-choices'
import { thumbnailBlock, thumbnailHtml } from '@/editor/section-thumbnail'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { saveDraft } from '@/server/pages'

const TYPES = EXTENDED_BLOCKS.map((def) => def.type).filter((type) => LOOKS_BY_TYPE.has(type))
const looks = (type: string) => LOOKS_BY_TYPE.get(type) as readonly string[]
const sample = (type: string, locale: 'en' | 'zh-CN' | 'zh-TW' = 'en'): Record<string, unknown> => {
  const def = FULL_BLOCK_REGISTRY.get(type)
  if (!def) throw new Error(type)
  const props = sampleProps(def, locale) as Record<string, unknown>
  // a grid is what stands in it
  return type === 'Grid'
    ? { ...props, items: ['one', 'two', 'three'].map((id) => ({ type: 'AboutStory', props: { ...sample('AboutStory', locale), id: `in-${id}` } })) }
    : props
}
/** The selectors of a list; commas inside :is() do not part them */
const selectorsOf = (list: string): string[] => {
  let depth = 0
  const parts = ['']
  for (const c of list) {
    if (c === '(') depth++
    if (c === ')') depth--
    if (c === ',' && depth === 0) parts.push('')
    else parts[parts.length - 1] += c
  }
  return parts.map((part) => part.trim()).filter(Boolean)
}
const PICTURE = { assetId: '00000000-0000-4000-8000-0000000e0002', alt: 'A lamp' }
/** Everything a block can show, so that no rule is left without the part it is for */
const full = (type: string): Record<string, unknown> => ({
  ...sample(type),
  ...(type === 'Divider' ? { label: 'More about us' } : {}),
  ...(type === 'UtilityMessage' ? { kind: 'search-results' } : {}),
  ...(type === 'Breadcrumb' ? { items: [{ label: 'Lamps', link: { kind: 'inquiry' } }, { label: 'Desk lamps' }] } : {}),
  ...(type === 'AboutStory' ? { image: PICTURE } : {}),
  ...(type === 'ArticleBody' ? { coverImage: PICTURE } : {}),
})
const draw = (type: string, props: Record<string, unknown>) => {
  const box = document.createElement('div')
  box.innerHTML = `<div class="site-main">${thumbnailHtml([{ type, props: { id: 'x', ...props } }], 'en')}</div>`
  return box
}

describe('in the editor', () => {
  it('21 blocks have looks', () => {
    expect(TYPES).toHaveLength(21)
  })

  it.each(TYPES)('%s: each look is offered in every theme, today’s first, and none leaves out a word', (type) => {
    for (const theme of ALL_BUILTIN_THEMES) {
      const own = { ...sample(type), id: 'x' }
      const choices = looksOf(type, own, 'en', { theme })
      expect(
        choices?.options.map((o) => o.id),
        theme.id,
      ).toEqual([...looks(type)])
      expect(choices?.current, theme.id).toBe(looks(type)[0])
      expect(
        choices?.options.some((o) => o.hidesText),
        theme.id,
      ).toBe(false)
      const last = looks(type).at(-1) as string
      expect(choices?.options.at(-1)?.apply(own), theme.id).toEqual({ ...own, look: last })
    }
  })

  it.each(TYPES)('%s: the settings show the looks as pictures, under the same plain name as the named styles', (type) => {
    for (const locale of ['en', 'zh-CN'] as const) {
      const def = FULL_BLOCK_REGISTRY.get(type)
      const hero = FULL_BLOCK_REGISTRY.get('Hero')
      if (!def || !hero) throw new Error(type)
      const field = fieldsForBlock(def, locale).look as { type: string; label: string; metadata: unknown }
      expect(field).toMatchObject({ type: 'select', metadata: { variantPicker: true, blockType: type } })
      expect(field.label).toBe(fieldsForBlock(hero, locale)._variant?.label)
    }
  })

  it('draws the same words in the same order in every look, and only the root tag differs', () => {
    for (const locale of ['en', 'zh-CN', 'zh-TW'] as const) {
      for (const type of TYPES) {
        const [first, ...others] = looks(type)
        const plain = thumbnailHtml([{ type, props: { ...sample(type, locale), id: 'x' } }], 'en')
        expect(thumbnailHtml([{ type, props: { ...sample(type, locale), id: 'x', look: first } }], 'en'), type).toBe(plain)
        for (const look of others) {
          const html = thumbnailHtml([{ type, props: { ...sample(type, locale), id: 'x', look } }], 'en')
          expect(html, `${type} ${look}`).not.toBe(plain)
          expect(html.replace(` ${lookClass(type, look)}"`, '"'), `${type} ${look}`).toBe(plain)
        }
      }
    }
  })

  it('has no rule that finds nothing to draw on', () => {
    // states that come and go, and what only one of several forms of a block has
    const steady = (selector: string) => selector.replace(/::(?:before|after)|:(?:hover|focus-visible)/g, '').replace(/:has\(\)/g, '')
    const boxes = new Map(
      TYPES.flatMap((type) =>
        looks(type)
          .slice(1)
          .map((look) => {
            const some = full(type)
            const drawn = [some]
            // without a picture, with one, with two
            if (type === 'AboutStory') drawn.push({ ...some, image: undefined })
            if (type === 'ProductGallery') for (const n of [1, 2]) drawn.push({ ...some, images: (some.images as unknown[]).slice(0, n) })
            if (type === 'Accordion') drawn.push({ ...some, items: (some.items as object[]).map((item) => ({ ...item, defaultOpen: true })) })
            const box = document.createElement('div')
            for (const props of drawn) {
              const html = draw(type, { ...props, look }).innerHTML
              box.innerHTML += html + html.replace('<div class="site-main">', '<div class="block-section bg-primary">')
            }
            return [lookClass(type, look), box] as const
          }),
      ),
    )
    const lost: string[] = []
    for (const rule of LOOKS_EXTENDED_CSS.slice(1)) {
      const flat = rule.replace(/@media[^{]+\{([\s\S]*)\}$/, '$1')
      for (const list of flat.replace(/\{[^}]*\}/g, '\n').split('\n')) {
        for (const selector of selectorsOf(list)) {
          if (!selector) continue
          for (const name of new Set(selector.match(/[a-z]+-look-[a-z]+/g))) {
            const one = steady(selector)
            if (!boxes.get(name)?.querySelector(one)) lost.push(`${name}: ${one}`)
          }
        }
      }
    }
    expect(lost).toEqual([])
  })

  it('keeps the space above and below a section, so the buttons for space stay right', () => {
    for (const rule of LOOKS_EXTENDED_CSS) {
      for (const [, selector, body] of rule.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const root = selectorsOf(selector as string).some((s) => /^\s*(?::is\([^)]*\)|\.[a-z]+-look-[a-z]+)\s*$/.test(s))
        if (!root || !/(?:^|[;\s])padding(?:-block)?:/.test(body as string)) continue
        // the cookie note stands at the edge of the window, where there is no space to set
        expect(selector).toContain('.cookienotice-look-')
      }
    }
    for (const type of TYPES) for (const look of looks(type)) expect(ownSpace(type, { look }, false)).toBe(ownSpace(type, {}, false))
  })

  it('draws a thumbnail for each', () => {
    for (const type of TYPES)
      for (const look of looks(type)) expect(thumbnailBlock(type, 'zh-CN', { content: { ...sample(type), look } })?.props.look).toBe(look)
  })
})

describe('on the site', () => {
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

  it('every look is saved, published and styled; a section without one is what it was', async () => {
    const shop = { tenantId: randomUUID(), userId: randomUUID() }
    env.session = shop
    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'looks-shop', 'Looks Lighting', 'looks', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId],
    )
    await asPlatform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@looks.test', 'o')", [shop.userId])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
    await asPlatform("INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en'])", [shop.tenantId])
    await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
    const [home] = await asPlatform<{ id: string; site_id: string; draft_version: number; page: PageData }>(
      "SELECT id, site_id, draft_version, draft_data -> 'locales' -> 'en' AS page FROM page WHERE tenant_id = $1 AND page_type = 'HOME'",
      [shop.tenantId],
    )
    if (!home) throw new Error('no home page')
    const id = (type: string, look: string) => `${type.toLowerCase()}-${look}`
    const block = (type: string, look?: string) => {
      const props = sample(type)
      if (type === 'Grid') for (const item of props.items as { props: { id: string } }[]) item.props.id += `-${look ?? 'none'}`
      return { type, props: { ...props, id: id(type, look ?? 'none'), _v: 1, ...(look ? { look } : {}) } }
    }
    const content = [...TYPES.flatMap((type) => [block(type), ...looks(type).map((look) => block(type, look))]), ...home.page.content]
    const read = fromPuckData(toPuckData({ ...home.page, content } as unknown as PageData), FULL_BLOCK_REGISTRY)
    if (!read.ok) throw new Error(read.issues.join('\n'))
    const saved = await saveDraft(db, shop, {
      pageId: home.id,
      locale: 'en',
      baseVersion: home.draft_version,
      data: toPuckData(read.page),
      requiredBlockIds: [],
    })
    expect(saved).toEqual({ ok: true, draftVersion: expect.any(Number) })
    const files = new Map<string, string>()
    const result = await runPublishRelease(toPuckData(read.page), 'en', {
      target: { siteId: home.site_id, pageId: home.id, expectedDraftVersion: (saved as { draftVersion: number }).draftVersion },
      storefrontTarget: {
        siteEngine: {
          validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
          allocatePlatformSubdomain: (_t: string, label: string) => `${label}.sites.neutral-host.test`,
          publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
            for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
            return { storagePrefix: `releases/${input.releaseId}` }
          },
        },
      } as unknown as StorefrontPublishTarget,
    })
    expect(result).toMatchObject({ ok: true })

    const html = files.get('index.html') as string
    // the stylesheet is read on its own below
    const page = new DOMParser().parseFromString(html.replace(/<link[^>]*stylesheet[^>]*>/g, ''), 'text/html')
    const words = (element: Element | null) => (element?.textContent ?? '').replace(/\s+/g, ' ').trim()
    for (const type of TYPES) {
      const [first, ...others] = looks(type)
      const plain = page.getElementById(id(type, 'none'))
      expect(plain, type).not.toBeNull()
      expect(plain?.className, type).not.toContain('-look-')
      expect(page.getElementById(id(type, first as string))?.className, type).toBe(plain?.className)
      for (const look of others) {
        const section = page.getElementById(id(type, look))
        expect(section?.className, `${type} ${look}`).toBe(`${plain?.className} ${lookClass(type, look)}`)
        expect(words(section), `${type} ${look}`).toBe(words(plain))
      }
    }
    const css = [...files].flatMap(([path, text]) => (path.endsWith('.css') ? [text] : [])).join('\n') + html
    for (const type of TYPES) for (const look of looks(type).slice(1)) expect(css, `${type} ${look}`).toContain(`.${lookClass(type, look)}`)
  }, 120_000)
})
