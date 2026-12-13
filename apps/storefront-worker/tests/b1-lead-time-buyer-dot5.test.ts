// B1-04/08/09, B2-02/03, B4-07: the file name, SKU and cell do not change.
// The caller explicitly passes the registered source ID to the parser and binds
// the resulting confirmed fact to a fixed product page. No automatic sync.
import { createHash, randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer, type SearchIndexDocument } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb } from '../../../packages/db/src/testing.ts'
import { createPgDatabaseRepositories } from '../../../packages/db-repositories/src/index.ts'
import { GLOBAL_ATTRIBUTES } from '../../../packages/industry-packs/src/global-attributes.ts'
import { createStorefrontWorker } from '../src/index.ts'

const model = 'LP-25'
const fileName = 'shipment.csv'
const attributeKey = 'lead_time_days'
const labels = {
  en: { title: 'Lamp LP-25', lead: 'Standard Lead Time', path: '/lamp' },
  'zh-CN': { title: 'LP-25 灯具', lead: '标准交期', path: '/zh-CN/lamp' },
}
const locales = ['en', 'zh-CN'] as const
const now = () => new Date('2026-12-13T14:00:00Z')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('links a header-only weeks-to-days correction to distinct CSV evidence and changes both buyer pages and indexes only on publication', async () => {
  const migrations = loadMigrations()
  const fixture = await createTestDb({ engine: 'pglite', files: migrations, cache: false })
  const tenantId = randomUUID(),
    userId = randomUUID(),
    productId = randomUUID(),
    pageId = randomUUID()
  try {
    const applied = await fixture.admin.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')
    expect(applied.rows.map((row) => row.name)).toEqual(migrations.map((file) => file.name))
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'lamp-delivery','Sample Lighting','示例照明','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'dispatch@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
      await tx.query("INSERT INTO product(id,tenant_id,model_no,name_zh,slug) VALUES ($1,$2,$3,'灯具','lamp')", [productId, tenantId, model])
    })
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubEnv('ADAPTER_MODE', undefined)
    const outbound = vi.fn(() => {
      throw new Error('Only local CSV, database and Worker calls')
    })
    vi.stubGlobal('fetch', outbound)
    const runtime = createPlatformBackendRuntime({ now })
    const { siteEngine, adapters, parser, industryRegistry } = runtime
    expect(adapters.profile).toBe('local')
    const invoke = vi.spyOn(runtime.modelGateway, 'invoke')
    const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'lamp-delivery')
    expect(hostname).toMatch(/\.test$/)
    const baseUrl = 'https://' + hostname
    const renderer = createStaticSiteRenderer()
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const db = createPgDatabaseRepositories(fixture.db)
    const session = { tenantId, userId, actor: 'MEMBER', readOnly: true } as const
    const current = () => createPgDatabaseRepositories(fixture.db).factReaderForTenant(tenantId, userId).confirmedFor('PRODUCT', productId)
    const confirm = (factId: string) => db.confirmFactInDb({ tenantId, factId, actor: { type: 'USER', id: userId } })

    async function importSheet(unit: 'weeks' | 'days') {
      const header = 'Lead Time (' + unit + ')'
      const bytes = new TextEncoder().encode('Model,' + header + '\r\n' + model + ',2-3\r\n')
      const digest = createHash('sha256').update(bytes).digest('hex')
      async function register() {
        const file = parser.inspectAndRegisterUpload({
          tenantId,
          fileName,
          declaredMime: 'text/csv',
          categoryHint: 'PRODUCT_CATALOG',
          sizeBytes: bytes.length,
          headerBytes: bytes,
          bodyTextOrBytes: bytes,
        })
        expect(file).toMatchObject({ detectedFormat: 'csv', sha256: digest, fileName })
        const { sourceFileId } = await db.registerSourceFileInDb({
          tenantId,
          userId,
          fileName: file.fileName,
          mimeType: 'text/csv',
          sizeBytes: bytes.length,
          sha256: file.sha256,
          storageKey: 'fixture/' + file.sha256,
        })
        return { file, sourceFileId }
      }
      const { file, sourceFileId } = await register()
      expect(file.deduplicatedOfFileId).toBeNull()
      // Upload inspections have independent receipt IDs. The DB source row is canonical.
      expect(await register()).toMatchObject({ file: { deduplicatedOfFileId: file.id }, sourceFileId })
      const sheet = { registry: industryRegistry, packCode: 'lighting', subcategoryCode: 'commercial_lighting', csvText: new TextDecoder().decode(bytes) }
      const mapping = parser.suggestTableColumnMappings(sheet).find((item) => item.headerName === header)
      expect(mapping).toMatchObject({ suggestedAttributeKey: attributeKey, detectedUnit: unit, targetStandardUnit: 'days' })
      const parsed = parser.importProductTable({ ...sheet, tenantId, fileId: sourceFileId, modelColumn: 'Model', confirmedMapping: { [header]: attributeKey } })
      const screened = parser.filterValidCandidateFacts(parsed.modelGroups.flatMap((group) => group.facts))
      expect(screened.discardedCount).toBe(0)
      expect(screened.accepted).toHaveLength(1)
      const [candidate] = screened.accepted
      if (!candidate) throw new Error('No delivery term found')
      const expected = { t: 'range', min: unit === 'weeks' ? 14 : 2, max: unit === 'weeks' ? 21 : 3, unit: 'days' }
      expect(candidate).toMatchObject({
        tenantId,
        subjectType: 'PRODUCT',
        subjectRef: model,
        attributeKey,
        value: expected,
        provenance: { sourceKind: 'UPLOADED_FILE', sourceFileId, rowOrRegion: 'row:2:' + header },
      })
      const products = await fixture.db.asTenant(
        session,
        async (tx) => (await tx.query<{ id: string }>('SELECT id FROM product WHERE tenant_id=$1 AND model_no=$2', [tenantId, candidate.subjectRef])).rows,
      )
      expect(products).toEqual([{ id: productId }])
      const [product] = products
      if (!product || !candidate.provenance.sourceFileId) throw new Error('Expected one model and a source')
      const draft = await db.createDraftFactInDb({
        tenantId,
        userId,
        subjectId: product.id,
        subjectType: candidate.subjectType,
        attributeKey: candidate.attributeKey,
        value: candidate.value,
        origin: 'EXTRACTED',
        sourceFileId: candidate.provenance.sourceFileId,
      })
      expect(draft).toMatchObject({ status: 'DRAFT', origin: 'EXTRACTED', sourceFileId, value: expected })
      return { digest, sourceFileId, id: draft.id, expected }
    }

    async function compile(releaseId: string) {
      const facts = await current()
      expect(facts).toHaveLength(1)
      const term = facts.find((fact) => fact.attributeKey === attributeKey)
      const definition = GLOBAL_ATTRIBUTES.find((attr) => attr.key === attributeKey)
      if (!term || !definition) throw new Error('Missing confirmed lead time or label')
      const page = (locale: (typeof locales)[number]) => {
        const rows = [{ label: definition.labels[locale], value: { $fact: term.id } }]
        return {
          root: { props: { title: labels[locale].title } },
          content: [{ type: 'SpecTable', props: { id: 'dispatch', _v: 1, striped: true, source: { kind: 'rows', rows } } }],
        }
      }
      const demo = buildDemoCompileInput()
      const pages = [...demo.site.pages]
      pages.push({ id: pageId, type: 'CUSTOM', route: '/lamp', document: { schemaVersion: 1, locales: { en: page('en'), 'zh-CN': page('zh-CN') } } })
      const trustLevel = 'T1' as const // Local test fixture for search indexing.
      const result = renderer.compileStaticSiteRelease({
        ...demo,
        tenantId,
        baseUrl,
        releaseId,
        trustLevel,
        confirmedFacts: new Map([[term.id, term]]),
        site: { ...demo.site, pages },
        today: now().toISOString().slice(0, 10),
      })
      return { tenantId, releaseId, trustLevel, files: result.files }
    }

    async function read(releaseId: string, term: string) {
      expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
      const snapshots = new Map<string, string>()
      async function get(path: string, type: string) {
        const res = await worker.fetch(new Request(baseUrl + path))
        expect(res.status, path).toBe(200)
        expect(res.headers.get('content-type'), path).toContain(type)
        const body = await res.text()
        snapshots.set(path, body)
        return body
      }
      for (const locale of locales) {
        const { path, title, lead } = labels[locale]
        const html = await get(path, 'text/html')
        expect(html).toContain('<html lang="' + locale + '"')
        const cells = [...html.matchAll(/<th scope="row">([^<]+)<\/th><td>([^<]+)<\/td>/g)]
        expect(cells.map(([, label, value]) => [label, value])).toEqual([[lead, term]])
        const docs = JSON.parse(await get('/search-index.' + locale + '.json', 'application/json')) as SearchIndexDocument[]
        const id = locale + ':' + pageId
        expect(docs.filter((doc) => doc.id === id || doc.route === path)).toMatchObject([{ id, route: path, title, locale, excerpt: lead + ' ' + term }])
      }
      expect(snapshots.size).toBe(4)
      return snapshots
    }

    const first = await importSheet('weeks')
    expect(await current()).toEqual([])
    expect(await confirm(first.id)).toMatchObject({
      confirmed: { id: first.id, sourceFileId: first.sourceFileId, value: first.expected, confirmedBy: userId },
      supersededFactId: null,
    })
    const original = await compile('schedule-v1')
    await siteEngine.publishStaticRelease(original)
    const live = await read(original.releaseId, '14–21 days')
    const revision = await importSheet('days')
    expect(revision.digest).not.toBe(first.digest)
    expect(revision.sourceFileId).not.toBe(first.sourceFileId)
    expect(await current()).toMatchObject([{ id: first.id, value: first.expected }])
    expect(await read(original.releaseId, '14–21 days')).toEqual(live)
    expect(await confirm(revision.id)).toMatchObject({
      confirmed: { id: revision.id, sourceFileId: revision.sourceFileId, value: revision.expected, confirmedBy: userId },
      supersededFactId: first.id,
    })
    const history = await fixture.db.asTenant(session, async (tx) => {
      const sources = await tx.query('SELECT id FROM source_file WHERE tenant_id=$1 AND file_name=$2', [tenantId, fileName])
      expect(sources.rows).toHaveLength(2)
      return (
        await tx.query(
          'SELECT f.id,f.status,f.supersedes_id,s.id AS source,s.sha256 FROM fact f JOIN source_file s ON (f.tenant_id,f.source_file_id)=(s.tenant_id,s.id) WHERE f.tenant_id=$1 AND f.product_id=$2 AND f.attribute_key=$3 ORDER BY f.status',
          [tenantId, productId, attributeKey],
        )
      ).rows
    })
    expect(history).toEqual([
      { id: revision.id, status: 'CONFIRMED', supersedes_id: first.id, source: revision.sourceFileId, sha256: revision.digest },
      { id: first.id, status: 'SUPERSEDED', supersedes_id: null, source: first.sourceFileId, sha256: first.digest },
    ])
    const replacement = await compile('schedule-v2')
    expect(await read(original.releaseId, '14–21 days')).toEqual(live)
    await siteEngine.publishStaticRelease(replacement)
    const published = await read(replacement.releaseId, '2–3 days')
    for (const [path, body] of published) expect(body, path).not.toContain('14–21 days')
    expect(invoke).not.toHaveBeenCalled()
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
