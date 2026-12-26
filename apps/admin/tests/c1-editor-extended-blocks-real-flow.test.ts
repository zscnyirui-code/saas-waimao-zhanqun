// C1-02: the home editor saves every block type a published page can contain. Real migrations, `admin` entry, the real
// draft generator, save and publish; only the storage target is captured. Also C1-03: a founding year has no separator.
import { randomUUID } from 'node:crypto'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft, saveDraft } from '@/server/pages'

type Shop = { tenantId: string; userId: string; slug: string }
type Block = PageData['content'][number]

describe('editor blocks', () => {
  let tdb: TestDb
  let db: ReturnType<typeof createEntryDb>

  const asPlatform = <T>(sql: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, params)).rows
    })
  const asOwner = <T>(shop: Shop, sql: string, params: unknown[] = []) =>
    db.asTenant({ tenantId: shop.tenantId, userId: shop.userId, actor: 'MEMBER' }, async (tx) => (await tx.query<T>(sql, params)).rows)

  const openShop = async (slug: string): Promise<Shop> => {
    const shop = { tenantId: randomUUID(), userId: randomUUID(), slug }
    await asPlatform(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2::text, $2::text || ' Lighting', $2::text, 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId, slug],
    )
    await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [shop.userId, `owner@${slug}.test`])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await asPlatform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
    return shop
  }
  const generate = (shop: Shop) => generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })

  /** Puts the blocks above the generated home page's content, saves the draft and publishes it, as the editor does. */
  const publishHome = async (shop: Shop, blocks: readonly Block[] = []) => {
    env.session = shop
    const draft = await loadHomeDraft(db, shop, 'en')
    if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
    let page = draft.page
    let version = draft.draftVersion
    if (blocks.length > 0) {
      const ids = new Set(blocks.map((b) => b.props.id))
      page = { ...page, content: [...blocks, ...page.content.filter((b) => !ids.has(b.props.id))] }
      const saved = await saveDraft(db, shop, {
        pageId: draft.pageId,
        baseVersion: version,
        locale: 'en',
        uiLocale: 'en',
        data: page,
        requiredBlockIds: requiredBlockIdsOf(draft.page),
      })
      if (!saved.ok) throw new Error(`draft not saved: ${JSON.stringify(saved)}`)
      version = saved.draftVersion
    }
    const files = new Map<string, string>()
    const storefrontTarget = {
      siteEngine: {
        validatePlatformSubdomain: (label: string) => ({ allowed: true, normalizedLabel: label }),
        allocatePlatformSubdomain: (_tenantId: string, label: string) => `${label}.sites.neutral-host.test`,
        publishStaticRelease: async (input: { tenantId: string; releaseId: string; files: Record<string, { content: unknown }> }) => {
          for (const [path, file] of Object.entries(input.files)) files.set(path, String(file.content))
          return { storagePrefix: `releases/${input.tenantId}/${input.releaseId}` }
        },
      },
    } as unknown as StorefrontPublishTarget
    const result = await runPublishRelease(page, 'en', {
      target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: version },
      storefrontTarget,
    })
    expect(result).toMatchObject({ ok: true, status: 'LIVE' })
    return files
  }

  const section = (html: string | undefined, id: string) => new RegExp(`<section id="${id}"[\\s\\S]*?</section>`).exec(html ?? '')?.[0] ?? ''

  beforeAll(async () => {
    tdb = await createTestDb()
    db = createEntryDb(tdb.appDriver, 'admin')
    env.getDb.mockResolvedValue(db)
  }, 120_000)
  afterAll(async () => {
    await tdb?.close()
  })

  const blocks = [
    {
      type: 'FactoryGallery',
      props: { id: 'gallery', _v: 1, title: 'Our factory', layout: 'grid', items: [{ image: { assetId: randomUUID(), alt: 'Workshop' }, caption: 'Line one' }] },
    },
    {
      type: 'Testimonials',
      props: { id: 'buyers', _v: 1, title: 'What buyers say', items: [{ quote: 'On time', authorName: 'Ana', company: 'Luz SA', evidenceRef: 'mail-7' }] },
    },
    {
      type: 'CustomerLogos',
      props: { id: 'logos', _v: 1, title: 'Clients', items: [{ partnerName: 'Luz SA', logo: { assetId: randomUUID(), alt: 'Workshop' }, consentRef: 'consent-7' }] },
    },
  ] as unknown as Block[]

  it('saves a home page with gallery, testimonial and logo blocks and publishes what was saved', async () => {
    const shop = await openShop('blocks-shop')
    await asOwner(
      shop,
      `INSERT INTO fact (tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
       VALUES ($1, 'COMPANY', 'founded_year', '{"t":"number","n":1987}', 'OWNER_INPUT', 'CONFIRMED', $2, now()),
              ($1, 'COMPANY', 'employee_count', '{"t":"number","n":12500}', 'OWNER_INPUT', 'CONFIRMED', $2, now())`,
      [shop.tenantId, shop.userId],
    )
    await generate(shop)
    const html = (await publishHome(shop, blocks)).get('index.html')

    for (const text of ['Our factory', 'Line one', 'On time', 'Luz SA']) expect(html).toContain(text)
    expect(html).toContain('<td>1987</td>')
    expect(html).toContain('<td>12,500</td>')
    const saved = await loadHomeDraft(db, shop, 'en')
    expect(saved.status === 'ok' && saved.page?.content.slice(0, 3).map((b) => b.type)).toEqual(['FactoryGallery', 'Testimonials', 'CustomerLogos'])
  }, 60_000)

  it('refuses the same save from a role without page editing and from another workspace', async () => {
    const shop = await openShop('guard-shop')
    const other = await openShop('guard-other')
    await generate(shop)
    const draft = await loadHomeDraft(db, shop, 'en')
    if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
    const sales = randomUUID()
    await asPlatform('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [sales, 'sales@guard-shop.test'])
    await asPlatform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')", [shop.tenantId, sales])
    const input = {
      pageId: draft.pageId,
      baseVersion: draft.draftVersion,
      locale: 'en' as const,
      uiLocale: 'en' as const,
      data: { ...draft.page, content: [...blocks, ...draft.page.content] },
      requiredBlockIds: requiredBlockIdsOf(draft.page),
    }

    await expect(saveDraft(db, { ...shop, userId: sales }, input)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(saveDraft(db, other, input)).rejects.toMatchObject({ code: 'not_found' })
    const after = await loadHomeDraft(db, shop, 'en')
    expect(after.status === 'ok' && after.draftVersion).toBe(draft.draftVersion)
  }, 60_000)
})
