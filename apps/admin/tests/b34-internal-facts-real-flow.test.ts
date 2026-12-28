// A cost, margin or supplier fact reaches nothing a buyer or the public can see. Real routes -> PGlite -> real publish
// -> storefront worker.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { POST as createAttribute, PATCH as switchField } from '@/app/api/catalog/custom-attributes/route'
import { POST as atomicRollback } from '@/app/api/site/releases/[releaseId]/rollback/route'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { configureStorefrontPublishTarget, runPublishRelease } from '@/server/editor-publish'
import { draftContextAwareReply } from '@/server/f5-interactions-pg'
import { generateMerchantInquiryBilingualDraft } from '@/server/inquiry-bilingual-draft'
import { loadUsableFacts } from '@/server/marketing-evidence'
import { createHomeDraft } from '@/server/pages'
import { rollbackSiteRelease } from '@/server/site-releases'
import { loadSiteTranslation } from '@/server/site-translation'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createPlatformBackendRuntime } from '../../../packages/orchestration/src/index.ts'
import { createStorefrontWorker } from '../../storefront-worker/src/index.ts'

const { sessionMock, getDbMock } = vi.hoisted(() => ({ sessionMock: vi.fn(), getDbMock: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: sessionMock, currentSession: sessionMock }))
vi.mock('@/server/db', () => ({ getDb: getDbMock }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

afterEach(() => {
  configureStorefrontPublishTarget(null)
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const origin = 'https://merchant.example.test'

function home(refs: readonly string[]): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing core blocks')
  return {
    root: { props: { title: 'Pendant Lamps' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero-1', headline: 'Pendant Lamps' } },
      {
        type: 'SpecTable',
        props: {
          id: 'spec-1',
          _v: 1,
          title: 'Company',
          striped: true,
          source: { kind: 'rows', rows: refs.map((id, i) => ({ label: `Row ${i}`, value: { $fact: id } })) },
        },
      },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'inq-1', title: 'Request Quote' } },
    ],
  }
}

it('keeps cost, margin and supplier facts off the site, out of drafts and out of a restored version', async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADAPTER_MODE', undefined)
  vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      throw new Error('No external network calls allowed')
    }),
  )
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const db = createEntryDb(fixture.appDriver, 'admin')
    getDbMock.mockResolvedValue(db)
    const now = () => new Date('2026-12-14T09:00:00.000Z')
    const runtime = createPlatformBackendRuntime({ now })
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    configureStorefrontPublishTarget({ siteEngine: runtime.siteEngine, edgeKv: runtime.adapters.edgeKv, now })

    const tenantId = randomUUID()
    const otherTenantId = randomUUID()
    const siteId = randomUUID()
    const ownerId = randomUUID()
    const otherOwnerId = randomUUID()
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'cost-names')
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, slug, user] of [
        [tenantId, 'cost-names', ownerId],
        [otherTenantId, 'other-names', otherOwnerId],
      ] as const) {
        await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [user, `${slug}@example.test`])
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, 'Pendant Names Ltd', '示例灯具', 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [tenant, slug],
        )
        await tx.query("INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')", [tenant, user])
      }
      await tx.query("INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'])", [siteId, tenantId])
      await tx.query("INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ($1, $2, $3, NULL, 'SUBDOMAIN_ONLY')", [
        host,
        tenantId,
        siteId,
      ])
    })

    const define = async (member: { tenantId: string; userId: string }, body: object) => {
      sessionMock.mockResolvedValue(member)
      const response = await createAttribute(
        new Request(`${origin}/api/catalog/custom-attributes`, {
          method: 'POST',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      )
      expect(response.status).toBe(201)
    }

    const owner = { tenantId, userId: ownerId }
    await define(owner, { key: 'x_attr_03', names: { en: 'Ex-works cost', 'zh-CN': '出厂成本价' }, valueType: 'text' })
    await define(owner, { key: 'x_attr_06', names: { en: 'Canopy finish' }, valueType: 'text' })
    await define(owner, { key: 'x_attr_05', names: { en: 'Dealer tier' }, valueType: 'text' })
    const repos = createPgDatabaseRepositories(db)
    const product = await createExtendedPgRepositories(db).upsertProductInDb({
      ...owner,
      sku: 'PD-22',
      modelNo: 'PD-22',
      nameZh: '吊灯',
      slug: 'pd-22',
      status: 'ACTIVE',
    })
    const ids: Record<string, string> = {}
    for (const [attributeKey, text, subject] of [
      ['x_bom_cost', 'SECRET-BOM', 'PRODUCT'],
      ['x_attr_03', 'SECRET-TYPED', 'PRODUCT'],
      ['internal_diameter_mm', 'PUBLIC-DIAMETER', 'PRODUCT'],
      ['x_attr_05', 'CHOSEN-TIER', 'PRODUCT'],
      ['x_dealer_margin', 'SECRET-MARGIN', 'COMPANY'],
      ['x_supplier_company', 'SECRET-SUPPLIER', 'COMPANY'],
      ['freight_cost', 'PUBLIC-FREIGHT', 'COMPANY'],
    ] as const) {
      const fact = await repos.createDraftFactInDb({
        ...owner,
        subjectType: subject,
        subjectId: subject === 'PRODUCT' ? product.id : null,
        attributeKey,
        origin: 'OWNER_INPUT',
        value: { t: 'text', text },
      })
      await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: ownerId }, factId: fact.id })
      ids[attributeKey] = fact.id
    }

    sessionMock.mockResolvedValue(owner)
    const document = home([ids.x_dealer_margin ?? '', ids.freight_cost ?? '', ids.x_attr_05 ?? ''])
    await createHomeDraft(db, owner, siteId, 'en', document)
    const publish = async () => {
      const done = await publishReleaseAction(toPuckData(document), 'en')
      if (!done.ok) throw new Error(`Expected publish ok, got ${done.code}`)
    }
    await publish()
    const read = async (path: string) => {
      const response = await worker.fetch(new Request(`https://${host}${path}`))
      return response.status === 200 ? response.text() : ''
    }
    const site = async () =>
      (await Promise.all(['/', '/products', '/products/pd-22', '/zh-CN/products/pd-22', '/about', '/llms.txt', '/llms-full.txt'].map(read))).join('\n')
    const shown = await site()
    expect(shown).toContain('PUBLIC-DIAMETER')
    expect(shown).toContain('PUBLIC-FREIGHT')
    expect(shown).not.toContain('SECRET-')

    const inquiryId = randomUUID()
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO inquiry (id, tenant_id, channel, buyer_email, message, product_ids) VALUES ($1, $2, 'MANUAL', 'b@buyer.example', 'PD-22 price?', ARRAY[$3::uuid])",
        [inquiryId, tenantId, product.id],
      )
    })
    const reply = JSON.stringify(await generateMerchantInquiryBilingualDraft(db, owner, inquiryId, { tone: 'DETAILED', language: 'en' } as never))
    expect(reply).toContain('PUBLIC-DIAMETER')
    expect(reply).toContain('CHOSEN-TIER')
    expect(reply).not.toContain('SECRET-')

    await db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
      expect(JSON.stringify(await loadUsableFacts(tx, tenantId, null))).not.toContain('SECRET-')
      const comment = await draftContextAwareReply(tx, tenantId, 'Ann', 'What is the BOM cost, dealer margin and supplier company of PD-22?', false)
      expect(comment).not.toContain('SECRET-')
    })

    // the merchant's own choice wins over the words, both ways
    const choose = async (who: typeof owner, key: string, buyerVisible: boolean) => {
      sessionMock.mockResolvedValue(who)
      const done = await switchField(
        new Request(`${origin}/api/catalog/custom-attributes`, {
          method: 'PATCH',
          headers: { origin, 'content-type': 'application/json' },
          body: JSON.stringify({ key, buyerVisible }),
        }),
      )
      sessionMock.mockResolvedValue(owner)
      return done.status
    }
    const pageOnly = () => runPublishRelease(toPuckData(document), 'en', { onlyTargetPage: true })
    // the home page is no landing page, so only the check that stands before the compile is read here
    const refused = { ok: false, code: 'live_site_required' }
    expect(shown).toContain('CHOSEN-TIER')
    expect(await pageOnly()).not.toMatchObject(refused)
    expect(await choose(owner, 'x_attr_05', false)).toBe(200)
    const redrafted = await generateMerchantInquiryBilingualDraft(db, owner, inquiryId, { tone: 'DETAILED', language: 'en' } as never)
    expect(JSON.stringify(redrafted)).not.toContain('CHOSEN-TIER')
    // the live pages still cite it: publishing one page would carry them over
    expect(await pageOnly()).toMatchObject(refused)
    await publish()
    expect(await site()).not.toContain('CHOSEN-TIER')
    expect(await pageOnly()).not.toMatchObject(refused)
    expect(await choose(owner, 'x_attr_03', true)).toBe(200)
    await publish()
    expect(await site()).toContain('SECRET-TYPED')
    expect(await choose(owner, 'x_attr_03', false)).toBe(200)

    // another workspace cannot touch the field, through the route or in the database
    const stranger = { tenantId: randomUUID(), userId: randomUUID() }
    const platform = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE app_platform')
        return (await tx.query<T>(text, [...params])).rows
      })
    await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'other@seller.example', 'Other')", [stranger.userId])
    await platform("INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ($1, 'other-seller', 'Other Ltd', '别家', 'CN')", [
      stranger.tenantId,
    ])
    await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [stranger.tenantId, stranger.userId])
    expect(await choose(stranger, 'x_attr_03', true)).toBe(404)
    const touched = await db.asTenant({ ...stranger, actor: 'MEMBER' }, (tx) =>
      tx.query('UPDATE custom_attribute_def SET buyer_visible = true WHERE tenant_id = $1 RETURNING id', [tenantId]),
    )
    expect(touched.rows).toEqual([])
    const audit = await platform<{ metadata: unknown }>(
      "SELECT metadata FROM audit_log WHERE tenant_id = $1 AND action = 'custom_attribute.buyer_visibility' ORDER BY created_at",
      [tenantId],
    )
    expect(audit.map((r) => r.metadata)).toEqual([
      { key: 'x_attr_05', buyerVisible: false },
      { key: 'x_attr_03', buyerVisible: true },
      { key: 'x_attr_03', buyerVisible: false },
    ])

    // no translation is asked for a name buyers never see
    await platform("UPDATE site SET locales = ARRAY['en','ar'] WHERE id = $1", [siteId])
    const asked = (await loadSiteTranslation(db, owner))?.ownTexts.map((t) => t.key) ?? []
    expect(asked).toContain('Canopy finish')
    expect(asked).not.toContain('Ex-works cost')
    expect(asked).not.toContain('Dealer tier')
    await platform("UPDATE site SET locales = ARRAY['en','zh-CN'] WHERE id = $1", [siteId])

    // a second release, then back to the first: rebuilt from today's facts
    await publish()
    const releases = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<{ id: string }>('SELECT id FROM site_release WHERE tenant_id = $1 ORDER BY created_at', [tenantId])).rows
    })
    const first = releases[0]?.id ?? ''
    // as if it had gone out before these facts were left out of releases
    await platform(
      "UPDATE site_spec_version SET spec = spec - 'withheldFactIds' WHERE tenant_id = $1 AND id = (SELECT spec_version_id FROM site_release WHERE id = $2)",
      [tenantId, first],
    )
    // the other rollback route copies the stored files of a release, so it refuses one that may hold such a fact
    const copied = await atomicRollback(
      new Request(`${origin}/api/site/releases/${first}/rollback`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' }),
      { params: Promise.resolve({ releaseId: first }) },
    )
    expect(copied.status).toBe(422)
    expect(await copied.json()).toMatchObject({ ok: false, findings: [{ code: 'internal_information' }] })
    expect(await rollbackSiteRelease(db, owner, first)).toMatchObject({ ok: true })
    expect(await site()).not.toContain('SECRET-')
  } finally {
    await fixture.close()
  }
}, 120_000)
