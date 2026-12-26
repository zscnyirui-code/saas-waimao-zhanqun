// B6-07 / B6-01: a custom attribute is published under the display name the merchant gave it, in the language of the page,
// never under its technical key. Real route handler -> PGlite -> real publish action -> storefront worker.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createExtendedPgRepositories, createPgDatabaseRepositories } from '@platform/db-repositories'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { POST as createAttribute } from '@/app/api/catalog/custom-attributes/route'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { configureStorefrontPublishTarget } from '@/server/editor-publish'
import { createHomeDraft } from '@/server/pages'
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

function home(): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Missing core blocks')
  return {
    root: { props: { title: 'Pendant Lamps' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'hero-1', headline: 'Pendant Lamps' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'inq-1', title: 'Request Quote' } },
    ],
  }
}

/** Spec rows as a buyer reads them: label -> value. */
function specRows(html: string): Record<string, string> {
  const text = (cell: string) =>
    cell
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  const rows: Record<string, string> = {}
  for (const m of html.matchAll(/<(th|dt)\b[^>]*>([\s\S]*?)<\/\1>\s*<(td|dd)\b[^>]*>([\s\S]*?)<\/\3>/g)) rows[text(m[2] ?? '')] = text(m[4] ?? '')
  return rows
}

it('the published product page names a custom attribute as the merchant did, per language, and never shows its x_ key', async () => {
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
    const host = runtime.siteEngine.allocatePlatformSubdomain(tenantId, 'pendant-names')
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [tenant, slug, user] of [
        [tenantId, 'pendant-names', ownerId],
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
    // The same key belongs to another company under another name: it must not leak into this site.
    await define(
      { tenantId: otherTenantId, userId: otherOwnerId },
      { key: 'x_attr_01', names: { en: 'Other company wording', 'zh-CN': '别家的叫法' }, valueType: 'number', unit: 'cm' },
    )
    const owner = { tenantId, userId: ownerId }
    await define(owner, { key: 'x_attr_01', names: { en: 'Maximum pendant drop', 'zh-CN': '最大垂吊长度' }, valueType: 'number', unit: 'cm' })
    await define(owner, { key: 'x_attr_02', names: { en: 'Canopy finish' }, valueType: 'text' })

    const repos = createPgDatabaseRepositories(db)
    const product = await createExtendedPgRepositories(db).upsertProductInDb({
      ...owner,
      sku: 'PD-22',
      modelNo: 'PD-22',
      nameZh: '吊灯',
      slug: 'pd-22',
      status: 'ACTIVE',
    })
    for (const [attributeKey, value] of [
      ['x_attr_01', { t: 'number', n: 80, unit: 'cm' }],
      ['x_attr_02', { t: 'text', text: 'Brushed brass' }],
    ] as const) {
      const fact = await repos.createDraftFactInDb({ ...owner, subjectType: 'PRODUCT', subjectId: product.id, attributeKey, origin: 'OWNER_INPUT', value })
      await repos.confirmFactInDb({ tenantId, actor: { type: 'USER', id: ownerId }, factId: fact.id })
    }

    const document = home()
    await createHomeDraft(db, owner, siteId, 'en', document)
    const published = await publishReleaseAction(toPuckData(document), 'en')
    if (!published.ok) throw new Error(`Expected publish ok, got ${published.code}`)

    const read = async (path: string) => {
      const response = await worker.fetch(new Request(`https://${host}${path}`))
      expect(response.status, path).toBe(200)
      return response.text()
    }
    const english = await read('/products/pd-22')
    expect(specRows(english)).toMatchObject({ 'Maximum pendant drop': '80 cm', 'Canopy finish': 'Brushed brass' })
    const chinese = await read('/zh-CN/products/pd-22')
    // A name the merchant gave in one language only falls back to that name, not to the key.
    expect(specRows(chinese)).toMatchObject({ 最大垂吊长度: '80 cm', 'Canopy finish': 'Brushed brass' })
    for (const html of [english, chinese]) {
      expect(html).not.toMatch(/X Attr 0[12]|x_attr_0[12]/)
      expect(html).not.toMatch(/Other company wording|别家的叫法/)
    }
  } finally {
    await fixture.close()
  }
}, 90_000)
