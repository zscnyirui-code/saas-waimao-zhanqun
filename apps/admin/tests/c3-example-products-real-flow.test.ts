// A products section added from the library goes live in a shop with nothing on sale, with its examples standing in. One
// the shop already had stays off the site until there is a product, as before. Real draft, real publish; only the storage
// target is captured.
import { randomUUID } from 'node:crypto'
import { createExtendedPgRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { toPuckData } from '@/editor/puck-data'
import { runPublishRelease } from '@/server/editor-publish'
import type { StorefrontPublishTarget } from '@/server/merchant-site-compile'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft, saveDraft } from '@/server/pages'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const shop = { tenantId: randomUUID(), userId: randomUUID() }

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
  env.session = shop
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'example-shop', 'Example Lighting', 'example', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId],
    )
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@example-shop.test', 'o')", [shop.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  })
  await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

const homeDraft = async () => {
  const draft = await loadHomeDraft(db, shop, 'en')
  if (draft.status !== 'ok' || !draft.page) throw new Error('no home draft')
  return { ...draft, page: draft.page as unknown as PageData }
}

async function published(): Promise<string> {
  const draft = await homeDraft()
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
  const result = await runPublishRelease(toPuckData(draft.page), 'en', {
    target: { siteId: draft.siteId, pageId: draft.pageId, expectedDraftVersion: draft.draftVersion },
    storefrontTarget,
  })
  expect(result).toMatchObject({ ok: true, status: 'LIVE' })
  return files.get('index.html') ?? ''
}

it('publishes the added section and leaves out the one that was there, until a product is on sale', async () => {
  const draft = await homeDraft()
  const had = draft.page.content.find((block) => block.type === 'ProductGrid')
  expect(had?.props).toMatchObject({ id: 'home-products', source: { kind: 'all' } })
  // the same section as the shop's own but for the mark the library puts on it
  const added = { ...had, props: { ...had?.props, id: 'added-products', title: 'Our products', examples: true } }
  const data = toPuckData({ ...draft.page, content: [...draft.page.content, added] } as unknown as PageData)
  expect(await saveDraft(db, shop, { pageId: draft.pageId, locale: 'en', baseVersion: draft.draftVersion, data, requiredBlockIds: [] })).toMatchObject({
    ok: true,
  })

  const empty = await published()
  expect(empty).toContain('id="added-products"')
  expect(empty).toContain('<h2>Our products</h2>')
  expect(empty).not.toContain('home-products')
  // nothing that could be ordered, opened or asked about
  expect(empty).not.toMatch(/data-product-(?:id|detail-link|inquiry-link)/)

  await createExtendedPgRepositories(db).upsertProductInDb({
    ...shop,
    ...{ sku: 'lamp', modelNo: 'Lamp One', nameZh: 'Lamp One', slug: 'lamp', status: 'ACTIVE' },
  })
  const stocked = await published()
  expect(stocked).toContain('home-products')
  expect(stocked).toContain('added-products')
  expect(stocked.match(/<article class="card" data-product-id=/g)).toHaveLength(2)
}, 120_000)
