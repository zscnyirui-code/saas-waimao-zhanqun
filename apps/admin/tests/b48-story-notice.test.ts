// Batch 48: saving the brand profile points to the confirm step only while a story meant for buyers waits for it.
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { BrandProfileWorkbench } from '@/app/content/brand/brand-profile-workbench'
import { resolveBrandReviewFromPatch } from '@/app/content/brand/brand-visibility-model'
import companyEn from '@/app/content/company/messages.en.json'
import { StoryBaselineSection } from '@/app/content/company/story-baseline-section'
import { saveBrandProfile } from '@/server/company-profile-settings'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('next/link', () => ({ default: (props: Record<string, unknown>) => h('a', props) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {}, push() {} }), usePathname: () => '/content/brand' }))

describe('batch 48: the company story notice', () => {
  let tdb: TestDb
  const who: Record<string, { tenantId: string; userId: string }> = {}
  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
    })

  beforeAll(async () => {
    tdb = await createTestDb()
    for (const slug of ['acme', 'other']) {
      const [t] = await asPlatform<{ id: string }>(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const [u] = await asPlatform<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
      who[slug] = { tenantId: String(t?.id), userId: String(u?.id) }
    }
  }, 120_000)

  afterAll(async () => {
    await tdb?.close()
  })

  const save = async (tenant: string, companyStory: string, story: 'public' | 'private' = 'public') => {
    const session = who[tenant] as never
    const [row] = await asPlatform<{ revision: string }>('SELECT story_revision AS revision FROM company_profile WHERE tenant_id = $1', [who[tenant]?.tenantId])
    return saveBrandProfile(createEntryDb(tdb.appDriver, 'admin'), session, {
      locale: 'en',
      profile: {
        legalName: tenant,
        displayName: tenant,
        companyStory,
        contactPhone: '',
        contactEmail: '',
        factoryAddress: '',
        primaryColor: '#1d4ed8',
        onPrimaryColor: '#ffffff',
        fonts: { heading: 'inter', body: 'inter' },
      },
      visibility: { companyStory: story },
      expectedStoryRevision: row?.revision ?? null,
    })
  }

  it('is raised for an unconfirmed story only, and by this workspace only', async () => {
    expect(await save('acme', '')).not.toHaveProperty('storyWaiting')
    expect(await save('acme', 'Lamps since 2009.')).toMatchObject({ storyWaiting: true })
    // still waiting when a later save leaves it alone
    expect(await save('acme', 'Lamps since 2009.')).toMatchObject({ storyWaiting: true })
    expect(await save('other', '')).not.toHaveProperty('storyWaiting')
    expect(await save('acme', 'Lamps since 2009.', 'private')).not.toHaveProperty('storyWaiting')
    await asPlatform('UPDATE company_profile SET story_confirmed_by = $2, story_confirmed_at = now() WHERE tenant_id = $1', [
      who.acme?.tenantId,
      who.acme?.userId,
    ])
    expect(await save('acme', 'Lamps since 2009.')).not.toHaveProperty('storyWaiting')
  })

  it.each([
    ['en', 'waiting for confirmation'],
    ['zh-CN', '正在等待确认'],
  ] as const)('%s: the notice links to the story section', (locale, words) => {
    const page = (payload: object) =>
      renderToStaticMarkup(h(BrandProfileWorkbench, { locale, initialReviewState: resolveBrandReviewFromPatch(200, { status: 'brand_saved', ...payload }) }))
    expect(page({ storyWaiting: true })).toContain(words)
    // confirming alone does not publish it: the merchant also adds it to the company page
    expect(page({ storyWaiting: true })).toContain(locale === 'en' ? 'add it to your company page' : '添加到公司页面')
    expect(page({})).not.toContain(locale === 'en' ? 'publish puts it on the website' : '下次发布时会显示')
    expect(page({ storyWaiting: true })).toContain('href="/content/company#company-story"')
    expect(page({})).not.toContain(words)
    expect(page({})).not.toContain('#company-story')
    expect(page({})).not.toContain(locale === 'en' ? 'Your choice is saved' : '选择会保存')
  })

  it('has the section the link points to', () => {
    const noop = () => {}
    const html = renderToStaticMarkup(
      h(StoryBaselineSection, {
        locale: 'en',
        copy: companyEn as never,
        loadState: { status: 'loading' } as never,
        saveState: { status: 'idle' } as never,
        editableLocales: ['en'],
        activeStoryLocale: 'en',
        expectedStory: {},
        draftStory: {},
        isDirty: false,
        onSelectStoryLocale: noop,
        onChangeStoryText: noop,
        onResetToBaseline: noop,
        onConfirmStory: noop,
        onConflictMerge: noop,
        onConflictReload: noop,
        onRetryLoad: noop,
      }),
    )
    expect(html).toContain('id="company-story"')
  })
})
