// C2-06, nothing made up where material is missing: a published page carries no empty factory gallery, testimonial,
// customer logo or certificate section, and the home page to-do card asks the merchant for what is missing.
// Real migrations, `admin` entry, the real draft generator and the real publish; only the storage target is captured.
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
import { loadAdminHomeLiveSnapshot } from '@/server/home-dashboard-pg'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft, saveDraft } from '@/server/pages'

type Shop = { tenantId: string; userId: string; slug: string }
type Block = PageData['content'][number]

describe('missing material', () => {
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

  it('publishes no gallery, testimonial, customer logo or certificate section that has nothing to show', async () => {
    const shop = await openShop('empty-shop')
    await generate(shop)
    const empty = (type: string, id: string, props: Record<string, unknown>) => ({ type, props: { id, _v: 1, title: `Heading ${id}`, ...props } }) as Block
    const blocks = [
      empty('FactoryGallery', 'gallery', { layout: 'grid', items: [] }),
      empty('Testimonials', 'quotes-from-buyers', { items: [] }),
      empty('CustomerLogos', 'logos', { items: [] }),
      empty('CertificateWall', 'certs', { source: { kind: 'all' }, showNumber: true }),
    ]
    // the company page, as a site template stores it (the home editor does not offer all of these blocks)
    await asPlatform(
      `UPDATE page SET draft_data = jsonb_set(draft_data, '{locales,en,content}', $2::jsonb || (draft_data #> '{locales,en,content}'))
        WHERE tenant_id = $1 AND route = '/company'`,
      [shop.tenantId, JSON.stringify(blocks)],
    )
    const html = (await publishHome(shop)).get('company/index.html')

    expect(html).toContain('company-hero')
    for (const id of ['gallery', 'quotes-from-buyers', 'logos', 'certs']) expect(html).not.toContain(`Heading ${id}`)
  }, 60_000)

  it('lists the missing material on the to-do card of its own workspace, and drops each line once supplied', async () => {
    const shop = await openShop('gaps-shop')
    const other = await openShop('gaps-other')
    const gaps = async (who: Shop) => (await loadAdminHomeLiveSnapshot(db, who))?.materialGaps

    expect(await gaps(shop)).toEqual(['factoryPhotos', 'certificates'])

    await asOwner(
      shop,
      `INSERT INTO product (tenant_id, sku, model_no, name_zh, slug, status) VALUES ($1, 'p1', 'P1', 'Panel', 'panel', 'ACTIVE')`,
      [shop.tenantId],
    )
    expect(await gaps(shop)).toEqual(['productPhotos', 'factoryPhotos', 'certificates'])

    await asOwner(
      shop,
      `INSERT INTO certificate (tenant_id, scheme_code, cert_number, standard, issuer, applicable_models, holder_name, holder_is_self, claim_scope, valid_until, created_by)
       VALUES ($1, 'CB', 'CB-1', 'IEC 60598', 'DEKRA', ARRAY['P1'], 'Gaps', true, 'AS_HOLDER', current_date + 90, $2)`,
      [shop.tenantId, shop.userId],
    )
    expect(await gaps(shop)).toEqual(['productPhotos', 'factoryPhotos'])
    // another workspace's product and certificate change nothing here
    expect(await gaps(other)).toEqual(['factoryPhotos', 'certificates'])
    // someone who is not a member of the workspace is told nothing
    expect(await loadAdminHomeLiveSnapshot(db, { ...shop, userId: other.userId })).toBeNull()
  }, 60_000)
})
