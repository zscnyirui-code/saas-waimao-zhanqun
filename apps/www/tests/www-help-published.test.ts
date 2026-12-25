// Help articles published from Ops appear on the public /help; drafts, withdrawn articles and release notes never do.
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getWwwDb: mocks.getDb, hasConfiguredWwwDatabase: () => true }))

import { PublishedHelpArticleView } from '../src/components/detail-pages/help-article-detail-view'
import { WwwHelpPage } from '../src/components/www-help-page'
import { proxy } from '../src/proxy'
import { readPublicHelpArticles } from '../src/server/help-articles'

let tdb: TestDb
const platform = <T>(sql: string, params: unknown[] = []) =>
  tdb.db.asPlatform({ staffId: randomUUID(), reason: 'help articles test' }, async (tx) => (await tx.query<T & Record<string, unknown>>(sql, params)).rows)

const add = (slug: string, locale: string, status: string, kind = 'GUIDE') =>
  platform(
    `INSERT INTO help_article (slug, locale, kind, title, body_md, status, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 = 'PUBLISHED' THEN now() END)`,
    [slug, locale, kind, `${slug} ${locale}`, '# Steps\n\n<script>alert(1)</script>', status],
  )

const slugs = async (locale: string) => (await readPublicHelpArticles(locale)).map((a) => a.slug).sort()

beforeAll(async () => {
  tdb = await createTestDb()
  mocks.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
  await add('set-up-mail', 'en', 'PUBLISHED')
  await add('set-up-mail', 'zh-CN', 'DRAFT')
  await add('payments', 'en', 'PUBLISHED')
  await add('old-guide', 'en', 'ARCHIVED')
  await add('release-one', 'en', 'PUBLISHED', 'CHANGELOG')
}, 120_000)

afterAll(async () => tdb.close())

describe('public help articles', () => {
  it('returns only published guides of the visitor language', async () => {
    expect(await slugs('en')).toEqual(['payments', 'set-up-mail'])
    expect(await slugs('zh-CN')).toEqual([])
    for (const slug of ['old-guide', 'release-one']) expect(await readPublicHelpArticles('en', slug)).toEqual([])
  })

  it('gives the website role the function and nothing on the table', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    await expect(db.asAuth({}, (tx) => tx.query('SELECT slug FROM help_article'))).rejects.toThrow(/permission denied/)
  })

  it('lists them next to the built-in guides, one with a built-in slug replacing it, and shows markup as text', async () => {
    const articles = await readPublicHelpArticles('en')
    const index = renderToStaticMarkup(
      h(WwwHelpPage, { locale: 'en', adminUrl: 'http://admin.invalid', skipToContentLabel: 'skip', languageSwitcher: null, articles }),
    )
    expect(index).toContain('payments en')
    expect(index.match(/href="\/help\/payments"/g)).toHaveLength(1)
    for (const slug of ['set-up-mail', 'domain-email', 'social-push']) expect(index).toContain(`href="/help/${slug}"`)
    const page = renderToStaticMarkup(
      h(PublishedHelpArticleView, {
        locale: 'en',
        adminUrl: 'http://admin.invalid',
        skipToContentLabel: 'skip',
        languageSwitcher: null,
        article: articles[0] as (typeof articles)[number],
      }),
    )
    expect(page).toContain('&lt;script&gt;')
    expect(page).not.toContain('<script>')
  })

  it('searches the built-in guides and the full text of published ones, and says so when nothing matches', async () => {
    const articles = [{ slug: 'customs', title: 'Export papers', body: `${'intro '.repeat(60)}certificate of origin` }]
    const render = (query: string) =>
      renderToStaticMarkup(
        h(WwwHelpPage, {
          locale: 'en',
          adminUrl: 'http://admin.invalid',
          skipToContentLabel: 'skip',
          languageSwitcher: null,
          articles,
          query,
        }),
      )
    const hit = render('  Certificate ORIGIN ')
    expect(hit).toContain('href="/help/customs"')
    expect(hit).not.toContain('href="/help/domain-email"')
    expect(render('CNAME')).toContain('href="/help/domain-email"')
    expect(render('CNAME')).not.toContain('href="/help/customs"')
    const none = render('<zzz>')
    expect(none).toContain('role="status"')
    expect(none).toContain('&lt;zzz&gt;')
    expect(none).not.toMatch(/href="\/help\/(customs|domain-email|social-push)"/)
    expect(render('')).not.toContain('role="status"')
  })

  it('answers 404 before the page unless the slug is published, and again as soon as it is withdrawn', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured.invalid/x')
    const rewritten = async (slug: string) =>
      (await proxy(new NextRequest(`http://www.example.invalid/help/${slug}`, { headers: { 'accept-language': 'en' } }))).headers.get(
        'x-middleware-rewrite',
      ) !== null
    expect(await rewritten('set-up-mail')).toBe(false)
    expect(await rewritten('old-guide')).toBe(true)
    expect(await rewritten('release-one')).toBe(true)
    await platform("UPDATE help_article SET status = 'DRAFT', published_at = NULL WHERE slug = 'set-up-mail' AND locale = 'en'")
    expect(await rewritten('set-up-mail')).toBe(true)
    expect(await slugs('en')).toEqual(['payments'])
    vi.unstubAllEnvs()
  })

  it('keeps working without the database', async () => {
    mocks.getDb.mockRejectedValueOnce(new Error('unreachable'))
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(await readPublicHelpArticles('en')).toEqual([])
    quiet.mockRestore()
  })
})
