// A new shop with nothing in it chooses a template and publishes: every section the template added is on the buyer page,
// in the template's order and with something in it, and none is marked as an example that stays behind.
// Real migrations, template switch and publish; only the storage target is captured.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('@/app/actions', () => ({ setLocale: vi.fn() }))
vi.mock('@/app/login/actions', () => ({ signOut: vi.fn() }))
vi.mock('@/components/app-shell', () => ({ AppShell: ({ children }: { children: unknown }) => children }))

import { type ExampleWord, exampleWord } from '@platform/renderer/example-content'
import { exampleMarks } from '@platform/renderer/unfilled-examples'
import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadTemplateSnapshot, saveSiteTemplate } from '@/server/site-template-switch'
import { FULL_BUILTIN_SITE_TEMPLATES } from '../../renderer/src/builtin-site-templates.ts'

type StoredPage = { id: string; route: string; draft_version: number; doc: PageData }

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

async function publishNewShop(templateId: string, locale: 'en' | 'zh-CN' | 'zh-TW', start: 'nothing' | 'set-up') {
  const slug = `${templateId}-${locale}-${start}`.toLowerCase()
  const shop = { tenantId: randomUUID(), userId: randomUUID() }
  env.session = shop
  await asPlatform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2::text, $2::text, $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [shop.tenantId, slug],
  )
  await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `owner@${slug}.test`])
  await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
  await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  await asPlatform('INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, $2, ARRAY[$2])', [shop.tenantId, locale])
  // the set-up steps leave a home page behind that lists whatever is on sale, which is nothing yet
  if (start === 'set-up')
    await generateOnboardingDraft(db, shop, {
      scheme: 'A',
      theme: 'technical',
      builtinThemeId: 'lighting-industrial',
      locale: locale === 'en' ? 'en' : 'zh-CN',
    })
  const { siteId, updatedAt } = await loadTemplateSnapshot(db, shop)
  await saveSiteTemplate(db, shop, siteId, {
    themeId: FULL_BUILTIN_SITE_TEMPLATES.find((t) => t.id === templateId)?.themeId as string,
    mode: 'switch_template',
    inquiryAccentPreset: 'indigo',
    applyScope: 'draft_only',
    rearrangeBlocks: true,
    publish: false,
    baseUpdatedAt: updatedAt,
  })
  const pages = await asPlatform<StoredPage>(
    "SELECT id, route, draft_version, draft_data -> 'locales' -> $2::text AS doc FROM page WHERE tenant_id = $1 ORDER BY route",
    [shop.tenantId, locale],
  )
  const files = new Map<string, string>()
  const target = {
    siteEngine: {
      validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
      allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
      publishStaticRelease: async (input: { releaseId: string; files: Record<string, { content: unknown }> }) => {
        for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
        return { storagePrefix: `releases/${input.releaseId}` }
      },
    },
  } as unknown as StorefrontPublishTarget
  const home = pages.find((p) => p.route === '/') as StoredPage
  const result = await runPublishRelease(toPuckData(home.doc), locale, {
    target: { siteId, pageId: home.id, expectedDraftVersion: home.draft_version },
    storefrontTarget: target,
  })
  expect(result).toMatchObject({ ok: true })
  return { pages, files }
}

/** What stands between a section's own id and the next section's: a word, a picture, a field or a line. A heading alone is enough only for a section that is a heading. */
const showsSomething = (type: string, html: string) =>
  /<(?:img|input|textarea|hr|svg)\b/.test(html) ||
  html
    .replace(isHeading(type) ? '' : /<(h1|h2)\b[\s\S]*?<\/\1>/g, '')
    .replace(/^[^>]*>/, '')
    .replace(/<[^>]*>|<[^>]*$/g, '')
    .trim() !== ''

/** The words of a section apart from its heading and its lead: a look that draws none of them shows an empty frame or bare buttons */
const words = (value: unknown, key = ''): string[] => {
  if (['id', '_variant', 'title', 'headline', 'intro', 'alt', 'kind', 'type', 'tone', 'action'].includes(key)) return []
  if (typeof value === 'string') return /\p{L}{2,}\P{L}+\p{L}|\p{Script=Han}{2,}/u.test(value) && !/^(https?:|\/|#)/.test(value) ? [value] : []
  return value && typeof value === 'object' ? Object.entries(value).flatMap(([name, child]) => words(child, name)) : []
}
const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** What the drawing itself puts where a figure, a product or a certificate of the merchant's goes */
const STAND_INS: readonly ExampleWord[] = ['product', 'number', 'value', 'certificate']
/** Sections whose heading, lead or page numbers are all there is to them */
const isHeading = (type: string) => type === 'Hero' || type === 'PageHeader'
const turnsPages = (html: string) => /class="page-link"[^>]*>2</.test(html)

const TEMPLATE_ROUTES = ['/', '/products', '/products/flagship', '/factory', '/certifications', '/oem', '/resources', '/contact']

describe('a new shop publishes a template as it is', () => {
  const cases = FULL_BUILTIN_SITE_TEMPLATES.flatMap(({ id }) =>
    (['en', 'zh-CN', 'zh-TW'] as const).flatMap((locale) => (['nothing', 'set-up'] as const).map((start) => [id, locale, start] as const)),
  )
  it.each(cases)(
    '%s in %s, starting from %s: every section is on the buyer page',
    async (templateId, locale, start) => {
      const { pages, files } = await publishNewShop(templateId, locale, start)
      const missing: string[] = []
      const standIns = STAND_INS.map((word) => exampleWord(word, locale))
      for (const route of TEMPLATE_ROUTES) {
        const page = pages.find((p) => p.route === route) as StoredPage
        const html = files.get(route === '/' ? 'index.html' : `${route.slice(1)}/index.html`) ?? ''
        const main = /<main[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? ''
        const marked = new Set(exampleMarks(page.doc, locale).map((mark) => mark.id))
        const found = page.doc.content.map((b) => ({
          type: b.type,
          id: String(b.props.id),
          at: main.indexOf(` id="${b.type === 'InquiryForm' ? 'inquiry' : b.props.id}"`),
        }))
        found.forEach(({ type, id, at }, n) => {
          const next = found.slice(n + 1).find((later) => later.at > at)
          const own = words(page.doc.content[n]?.props)
          const shown = main.slice(at, next?.at)
          const why = [
            ...(at < 0 ? ['not on the page'] : showsSomething(type, shown) ? [] : ['empty']),
            ...(at < 0 ||
            isHeading(type) ||
            turnsPages(shown) ||
            shown.includes('<img') ||
            own.length === 0 ||
            [...own, ...standIns].some((text) => shown.includes(escaped(text)))
              ? []
              : ['shows none of its sample']),
            ...(marked.has(id) ? ['marked as an example'] : []),
          ]
          if (why.length) missing.push(`${route} ${type} ${(page.doc.content[n]?.props as { _variant?: string })._variant ?? ''}: ${why.join(', ')}`)
        })
      }
      expect(missing.join('\n')).toBe('')
      // the example product can be read but not bought, and search engines are not sent to it
      const product = files.get('products/flagship/index.html') ?? ''
      expect(product).toContain('<meta name="robots" content="noindex')
      expect(product).not.toMatch(/data-checkout|\/inquiry-basket\?add=/)
      expect(files.get('sitemap.xml')).not.toContain('/products/flagship')
    },
    120_000,
  )
})
