// B4-07 / B2-03 / B6-02. Explicitly bind a fixed panel page to the current DB
// facts. No live merchant, automatic republishing, or PRODUCT template expansion.
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer, type SearchIndexDocument } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb } from '../../../packages/db/src/testing.ts'
import { createPgDatabaseRepositories } from '../../../packages/db-repositories/src/index.ts'
import { LIGHTING_PACK } from '../../../packages/industry-packs/src/lighting-pack.ts'
import { createStorefrontWorker } from '../src/index.ts'

const tenantId = 'b4000000-0000-4000-8000-000000000701'
const userId = 'b4000000-0000-4000-8000-000000000702'
const productId = 'b4000000-0000-4000-8000-000000000703'
const pageId = 'b4000000-0000-4000-8000-000000000704'
const locales = ['en', 'zh-CN'] as const
const labels = {
  en: { title: 'Panel PL-47', factor: 'Power Factor (PF)', temp: 'Operating Temperature', route: '/panel' },
  'zh-CN': { title: 'PL-47 面板灯', factor: '功率因数 (PF)', temp: '工作温度', route: '/zh-CN/panel' },
}
const keys = ['power_factor', 'operating_temperature'] as const
const initial = { t: 'number', n: 0.98765 } as const
const corrected = { t: 'number', n: 0.98766 } as const
const temperature = { t: 'range', min: -20.25, max: 55.75, unit: '°C' } as const

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('preserves a fifth-place power factor revision and signed temperature range in both buyer tables and search excerpts only on republish', async () => {
  const files = loadMigrations()
  const fixture = await createTestDb({ engine: 'pglite', files, cache: false })
  try {
    const migrations = await fixture.admin.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')
    expect(migrations.rows.map((row) => row.name)).toEqual(files.map((file) => file.name))
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'panel-spec','Sample Lighting','示例照明','MY',$2,$3,'ACTIVE')",
        [tenantId, LIGHTING_PACK.code, '1.0'], // 0310 SQL fixture; TS pack below supplies localized labels.
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'panel-owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO product(id,tenant_id,model_no,name_zh,slug) VALUES ($1,$2,'PL-47','面板灯','panel-47')", [productId, tenantId])
    })
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubEnv('ADAPTER_MODE', undefined)
    const outbound = vi.fn(() => {
      throw new Error('Local product releases only')
    })
    vi.stubGlobal('fetch', outbound)
    const now = () => new Date('2026-12-13T13:00:00Z')
    const runtime = createPlatformBackendRuntime({ now })
    const { siteEngine, adapters } = runtime
    expect(adapters.profile).toBe('local')
    const model = vi.spyOn(runtime.modelGateway, 'invoke')
    const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'panel-spec')
    expect(hostname).toMatch(/\.test$/)
    const baseUrl = 'https://' + hostname
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const renderer = createStaticSiteRenderer()
    const db = createPgDatabaseRepositories(fixture.db)
    const source = { tenantId, userId, subjectType: 'PRODUCT', subjectId: productId, origin: 'OWNER_INPUT' } as const
    const confirm = (factId: string) => db.confirmFactInDb({ tenantId, factId, actor: { type: 'USER', id: userId } })
    const reader = () => createPgDatabaseRepositories(fixture.db).factReaderForTenant(tenantId, userId)
    const current = () => reader().confirmedFor('PRODUCT', productId)

    async function compile(releaseId: string) {
      const facts = await current()
      expect(facts).toHaveLength(2)
      const confirmedFacts = new Map(facts.map((fact) => [fact.id, fact]))
      function page(locale: (typeof locales)[number]) {
        // Derive labels from the pack and both bindings from a fresh confirmedFor read.
        const rows = keys.map((key) => {
          const field = LIGHTING_PACK.attributes.find((item) => item.key === key)
          const fact = facts.find((item) => item.attributeKey === key)
          if (!field || !fact) throw new Error('Missing specification: ' + key)
          expect(fact).toMatchObject({ subjectId: productId, status: 'CONFIRMED', value: { t: field.valueType } })
          return { label: field.labels[locale], value: { $fact: fact.id } }
        })
        return {
          root: { props: { title: labels[locale].title } },
          content: [{ type: 'SpecTable', props: { id: 'precision', _v: 1, striped: true, source: { kind: 'rows', rows } } }],
        }
      }
      const demo = buildDemoCompileInput()
      const pages = [...demo.site.pages]
      pages.push({ id: pageId, type: 'CUSTOM', route: '/panel', document: { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } } })
      const trustLevel = 'T1' as const // Synthetic indexable fixture.
      const result = renderer.compileStaticSiteRelease({
        ...demo,
        tenantId,
        baseUrl,
        releaseId,
        trustLevel,
        confirmedFacts,
        site: { ...demo.site, pages },
        today: now().toISOString().slice(0, 10),
      })
      return { tenantId, releaseId, trustLevel, files: result.files }
    }

    async function read(releaseId: string, factor: string) {
      expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
      const snapshots = new Map<string, string>()
      async function get(route: string, contentType: string) {
        const response = await worker.fetch(new Request(baseUrl + route))
        expect(response.status, route).toBe(200)
        expect(response.headers.get('content-type'), route).toContain(contentType)
        const body = await response.text()
        snapshots.set(route, body)
        return body
      }
      for (const locale of locales) {
        const copy = labels[locale]
        const temp = '-20.25–55.75 °C'
        const html = await get(copy.route, 'text/html')
        expect(html).toContain('<html lang="' + locale + '"')
        const cells = [...html.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td>/g)]
        expect(cells.map(([, label, text]) => [label, text])).toEqual([
          [copy.factor, factor],
          [copy.temp, temp],
        ])
        const index = await get('/search-index.' + locale + '.json', 'application/json')
        const docs = JSON.parse(index) as SearchIndexDocument[]
        const id = locale + ':' + pageId
        expect(docs.filter((doc) => doc.id === id || doc.route === copy.route)).toMatchObject([
          { id, locale, route: copy.route, title: copy.title, excerpt: [copy.factor, factor, copy.temp, temp].join(' ') },
        ])
      }
      expect(snapshots.size).toBe(4)
      return snapshots
    }

    const original = await db.createDraftFactInDb({ ...source, attributeKey: 'power_factor', value: initial })
    const range = await db.createDraftFactInDb({ ...source, attributeKey: 'operating_temperature', value: temperature })
    expect(await current()).toEqual([])
    for (const fact of [original, range]) {
      expect(await confirm(fact.id)).toMatchObject({
        confirmed: { id: fact.id, confirmedBy: userId, status: 'CONFIRMED', value: fact.value },
        supersededFactId: null,
      })
    }
    const before = await current()
    expect(before).toHaveLength(2)
    expect(before.find((f) => f.id === original.id)?.value).toEqual(initial)
    expect(before.find((f) => f.id === range.id)?.value).toEqual(temperature)
    const first = await compile('panel-v1')
    await siteEngine.publishStaticRelease(first)
    const live = await read(first.releaseId, '0.98765')

    const revision = await db.createDraftFactInDb({ ...source, attributeKey: 'power_factor', value: corrected })
    expect(revision).toMatchObject({ status: 'DRAFT', value: corrected })
    expect(await current()).toEqual(before)
    expect(await read(first.releaseId, '0.98765')).toEqual(live)
    expect(await confirm(revision.id)).toMatchObject({
      confirmed: { id: revision.id, confirmedBy: userId, status: 'CONFIRMED', value: corrected },
      supersededFactId: original.id,
    })
    const history = await reader().getMany([original.id, revision.id, range.id])
    expect(history.get(original.id)).toMatchObject({ status: 'SUPERSEDED', value: initial })
    expect(history.get(revision.id)).toMatchObject({ status: 'CONFIRMED', value: corrected })
    expect(history.get(range.id)).toEqual(before.find((f) => f.id === range.id))
    const second = await compile('panel-v2')
    expect(await read(first.releaseId, '0.98765')).toEqual(live)
    await siteEngine.publishStaticRelease(second)
    const updated = await read(second.releaseId, '0.98766')
    for (const [path, body] of updated) {
      expect(body, path).not.toContain('0.98765')
      expect(body, path).toContain('0.98766')
    }
    expect(model).not.toHaveBeenCalled()
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
