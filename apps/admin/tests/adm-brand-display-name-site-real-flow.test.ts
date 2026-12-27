// B3-01 /content/brand: the saved "Public Brand Display Name" is "the brand name shown in buyer headers". The published site uses it.
import { compileStaticSiteRelease } from '@platform/renderer/compiler'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' } }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => browser.session, requireSession: async () => browser.session }))

import { PATCH as saveBrand } from '@/app/api/company/profile/route'
import { assembleMerchantSiteSpecFromDb } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'

describe('published site carries the saved brand display name', () => {
  let tdb: TestDb
  const who = {} as Record<'a' | 'b', { tenantId: string; userId: string; siteId: string }>

  const save = async (member: 'a' | 'b', displayName: string, companyName: 'public' | 'private' = 'public') => {
    browser.session = who[member]
    const revision = await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ r: string }>('SELECT story_revision AS r FROM company_profile WHERE tenant_id = $1', [who[member].tenantId])).rows[0]?.r
    })
    const res = await saveBrand(
      new Request(`${ORIGIN}/api/company/profile`, {
        method: 'PATCH',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({
          locale: 'en',
          profile: {
            legalName: `Registered Maker ${member} Ltd`,
            displayName,
            companyStory: '',
            contactPhone: '',
            contactEmail: '',
            factoryAddress: '',
            primaryColor: '#0b4f8a',
            onPrimaryColor: '#ffffff',
            fonts: { heading: 'manrope', body: 'inter' },
          },
          visibility: { companyName },
          expectedStoryRevision: revision ?? null,
        }),
      }),
    )
    expect(res.status).toBe(200)
  }

  const publish = async (member: 'a' | 'b') => {
    const session = who[member]
    const site = await assembleMerchantSiteSpecFromDb({ db: await browser.getDb(), session, siteId: session.siteId, activeLocale: 'en' })
    const artifact = compileStaticSiteRelease(
      {
        tenantId: session.tenantId,
        releaseId: 'rel-display-name',
        baseUrl: 'https://maker.neutral-host.test',
        trustLevel: 'T1',
        today: '2026-12-25',
        site: site.siteSpec,
        theme: site.theme,
        confirmedFacts: new Map(),
        assets: site.assets,
        buyerPages: site.buyerPages,
      },
      FULL_BLOCK_REGISTRY,
    )
    const pages = Object.entries(artifact.files)
      .filter(([path]) => path.endsWith('.html'))
      .map(([, file]) => String(file.content))
    const all = pages.join('\n')
    const headers = all.match(/<header[\s\S]*?<\/header>/g) ?? []
    expect(headers.length).toBeGreaterThan(0)
    /** Headers and titles of the pages in one language only. */
    const shownIn = (lang: string) => {
      const own = pages.filter((page) => new RegExp(`<html[^>]*\\blang="${lang}"`).test(page)).join('\n')
      const found = { headers: own.match(/<header[\s\S]*?<\/header>/g) ?? [], titles: own.match(/<title>[\s\S]*?<\/title>/g) ?? [] }
      expect(found.headers.length).toBeGreaterThan(0)
      expect(found.titles.length).toBeGreaterThan(0)
      return { headers: found.headers.join('\n'), titles: found.titles.join('\n') }
    }
    return { all, shownIn, headers: headers.join('\n'), titles: (all.match(/<title>[\s\S]*?<\/title>/g) ?? []).join('\n') }
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    for (const key of ['a', 'b'] as const) {
      who[key] = await tdb.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        const id = async (text: string, params: unknown[]) => (await tx.query<{ id: string }>(`${text} RETURNING id`, params)).rows[0]?.id ?? ''
        const tenantId = await id(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, '注册制造商', 'CN', 'lighting', '1.0', 'ACTIVE')`,
          [`display-${key}`, `Registered Maker ${key} Ltd`],
        )
        const userId = await id('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [`display-${key}@neutral-host.test`])
        await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [tenantId, userId])
        await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [tenantId])
        const siteId = await id(`INSERT INTO site (tenant_id, default_locale, locales) VALUES ($1, 'en', ARRAY['en','zh-CN']::text[])`, [tenantId])
        return { tenantId, userId, siteId }
      })
    }
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  it('without a display name the header keeps the registered name', async () => {
    const { headers } = await publish('b')
    expect(headers).toContain('Registered Maker b Ltd')
  })

  it('shows the saved name in the header and page titles of both languages, for this merchant only', async () => {
    await save('a', 'Northbeam Lighting')
    const a = await publish('a')
    expect(a.headers).toContain('Northbeam Lighting')
    expect(a.headers).not.toContain('Registered Maker a Ltd')
    expect(a.headers).not.toContain('注册制造商')
    expect(a.titles).toContain('Northbeam Lighting')
    // Legal pages still name the registered entity.
    expect(a.all).toContain('Registered Maker a Ltd')

    expect((await publish('b')).all).not.toContain('Northbeam Lighting')
  })

  it('a renamed brand replaces the old name, and a private name stays off the site', async () => {
    await save('a', 'Northbeam Lighting')
    await save('a', 'Southbeam Lighting')
    const renamed = await publish('a')
    expect(renamed.headers).toContain('Southbeam Lighting')
    expect(renamed.all).not.toContain('Northbeam Lighting')

    await save('a', 'Southbeam Lighting', 'private')
    expect((await publish('a')).all).not.toContain('Southbeam Lighting')
  })

  it.each([
    ['angle brackets', 'Acme <Lighting>'],
    ['invisible direction marks', '\u202AAcme Lighting\u202C'],
  ])('a name with %s still publishes and shows the cleaned name in both languages', async (_what, typed) => {
    await save('a', typed)
    const site = await publish('a')
    for (const lang of ['en', 'zh-CN']) {
      const { headers, titles } = site.shownIn(lang)
      expect(headers).toContain('Acme Lighting')
      expect(titles).toContain('Acme Lighting')
    }
    expect(site.all).not.toMatch(/&lt;Lighting|[\u202A-\u202E\u2066-\u2069]/)
  })

  it('a name made only of invisible marks still publishes, under the registered name', async () => {
    await save('a', '\u202A\u2066\u2069\u202C')
    const site = await publish('a')
    expect(site.shownIn('en').headers).toContain('Registered Maker a Ltd')
    expect(site.shownIn('en').titles).toContain('Registered Maker a Ltd')
    expect(site.shownIn('zh-CN').headers).toContain('注册制造商')
    expect(site.all).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/)
  })

  it.each([
    ['replacing an English name', 'Northbeam Lighting'],
    ['as the first name', ''],
  ])('a Chinese-only name (%s) shows on Chinese pages, English pages keep the registered name', async (_how, before) => {
    await save('a', before)
    await save('a', '北辰照明')
    const site = await publish('a')
    const [en, zh] = [site.shownIn('en'), site.shownIn('zh-CN')]
    expect(en.headers).toContain('Registered Maker a Ltd')
    expect(en.titles).toContain('Registered Maker a Ltd')
    expect(en.headers + en.titles).not.toContain('北辰照明')
    expect(zh.headers).toContain('北辰照明')
    expect(zh.titles).toContain('北辰照明')
  })
})
