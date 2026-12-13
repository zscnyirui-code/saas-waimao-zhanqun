// B1-15 / B3-03. A confirmed wizard contact is not permission to publish it.
// The caller saves the merchant's choices and explicitly publishes the SQL
// projection, never the merchant draft. All contacts and hosts are fixtures.
import { randomUUID } from 'node:crypto'
import { createPlatformBackendRuntime } from '@platform/orchestration'
import { createStaticSiteRenderer } from '@platform/renderer'
import { buildDemoCompileInput } from '@platform/renderer/demo-site'
import { afterEach, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb } from '../../../packages/db/src/testing.ts'
import { createCompanyContactsRepository } from '../../../packages/db-repositories/src/company-contacts-repo.ts'
import { createStorefrontWorker } from '../src/index.ts'

const email = 'fixture@example.test'
const phone = '+12025550142' // Fictional 555-01xx block; no dial or delivery.
const file = 'fixture-contact.csv'
const now = () => new Date('2026-12-13T14:30:00Z')
const routes = ['/', '/contact', '/zh-CN', '/zh-CN/contact']

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('keeps the confirmed phone on file while only the middle of three explicit releases shows it beside the seller email', async () => {
  const files = loadMigrations()
  const fixture = await createTestDb({ engine: 'pglite', files, cache: false })
  try {
    const applied = await fixture.admin.query<{ name: string }>('SELECT name FROM schema_migration ORDER BY name')
    expect(applied.rows.map((row) => row.name)).toEqual(files.map((file) => file.name))
    vi.stubEnv('APP_PROFILE', 'local')
    vi.stubEnv('PLATFORM_SIGNING_SECRET', undefined)
    vi.stubEnv('ADAPTER_MODE', undefined)
    const outbound = vi.fn(() => {
      throw new Error('In-process contacts only')
    })
    vi.stubGlobal('fetch', outbound)
    const runtime = createPlatformBackendRuntime({ now })
    const { adapters, tenancy, orchestration, catalogFacts, siteEngine } = runtime
    expect(adapters.profile).toBe('local')
    expect(adapters.mail.sandbox).toBe(true)
    const model = vi.spyOn(runtime.modelGateway, 'invoke')
    const ip = '192.0.2.55'
    const userId = randomUUID()
    const otp = await tenancy.requestLoginOtp({ ip, email: 'owner@example.test' })
    const {
      tenant: { id: tenantId },
    } = await tenancy.registerWithOtp({
      ip,
      userId,
      challengeId: otp.challengeId,
      code: otp.codeForLocalDevOnly ?? '',
      tenantSlug: 'fixture-disclosure',
      tenantName: 'Fixture Lighting',
      idempotencyKey: 'fixture-phone-visibility',
    })
    const owner = tenancy.switchTenantContext({ userId, targetTenantId: tenantId, requestId: 'fixture-import' })
    const result = await orchestration.importExternalMaterialsInWizard(owner, {
      tenantId,
      sourceKind: 'SPREADSHEET_EXPORT',
      sourceUrlOrRef: file,
      ownershipAttested: true,
      rawEntries: [{ subjectType: 'COMPANY', subjectId: null, attributeKey: 'contact_phone', rawValue: '  ' + phone + '  ' }],
    })
    expect(result.importedCandidateCount).toBe(1)
    const reader = catalogFacts.readerForTenant(tenantId)
    const lines = catalogFacts.exportFactsCsv(tenantId).trimEnd().split(/\r?\n/).slice(1)
    expect(lines).toHaveLength(1)
    const factId = lines[0]?.split(',')[0]
    if (!factId) throw new Error('Missing candidate ID')
    expect((await reader.getMany([factId])).get(factId)).toMatchObject({ status: 'DRAFT', attributeKey: 'contact_phone', value: { t: 'text', text: phone } })
    expect((await orchestration.checkMinimumReadiness(tenantId)).hasConfirmedContact).toBe(false)
    const receipt = await catalogFacts.confirmFact({ tenantId, actor: { type: 'USER', id: userId }, factId, confirmedAtIso: now().toISOString() })
    expect(receipt.confirmed).toMatchObject({ id: factId, status: 'CONFIRMED', sourceKind: 'FILE_EXTRACTED', sourceFileId: file })
    expect((await orchestration.checkMinimumReadiness(tenantId)).hasConfirmedContact).toBe(true)
    const [confirmed] = await reader.confirmedFor('COMPANY', null)
    if (!confirmed || confirmed.id !== factId || confirmed.value.t !== 'text') throw new Error('Expected the reviewed phone text')
    const reviewed = confirmed.value.text
    expect(reviewed).toBe(phone)

    // The wizard and SQL fixture share a synthetic company identity, not storage.
    const member = { tenantId, userId }
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'fixture-disclosure','Fixture Lighting','示例照明','MY','lighting','1.0','ACTIVE')",
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
    })
    const contacts = () => createCompanyContactsRepository(fixture.db)
    const hostname = siteEngine.allocatePlatformSubdomain(tenantId, 'fixture-disclosure')
    expect(hostname).toMatch(/\.test$/)
    const baseUrl = 'https://' + hostname
    const worker = createStorefrontWorker({ runtime, nowMs: () => now().getTime() })
    const renderer = createStaticSiteRenderer()
    const draft = (visible: boolean) => ({ email: { value: email, public: true }, phone: { value: reviewed, public: visible } })
    async function prepare(releaseId: string, visible: boolean) {
      await contacts().replace(member, draft(visible))
      expect(await contacts().get(member)).toEqual(draft(visible))
      const contact = await contacts().forPublication(member)
      expect(contact).toEqual(visible ? { email, phone } : { email })
      const demo = buildDemoCompileInput()
      const site = { ...demo.site, settings: { ...demo.site.settings, contact } }
      const compiled = renderer.compileStaticSiteRelease({ ...demo, site, tenantId, releaseId, baseUrl, today: now().toISOString().slice(0, 10) })
      return { tenantId, releaseId, trustLevel: demo.trustLevel, files: compiled.files }
    }
    async function read(releaseId: string, visible: boolean) {
      expect(await adapters.edgeKv.resolveHost(hostname)).toMatchObject({ tenantId, releaseId })
      const snapshots = new Map<string, string>()
      for (const route of routes) {
        const response = await worker.fetch(new Request(baseUrl + route))
        expect(response.status, route).toBe(200)
        expect(response.headers.get('content-type')).toContain('text/html')
        const html = await response.text()
        const lang = route.startsWith('/zh-CN') ? 'zh-CN' : 'en'
        expect(html).toContain('<html lang="' + lang + '"')
        const footer = html.match(/<footer\b[^>]*>([\s\S]*?)<\/footer>/)?.[1] ?? ''
        const contact = footer.match(/<div class="footer-contact">([\s\S]*?)<\/div>/)?.[1] ?? ''
        const fields = [...contact.matchAll(/<span>([^<]+)<\/span>/g)].map((item) => item[1])
        expect(fields, route).toEqual(visible ? [email, phone] : [email])
        expect(html.includes(phone), route).toBe(visible)
        snapshots.set(route, html)
      }
      expect(snapshots.size).toBe(4)
      return snapshots
    }

    const hidden = await prepare('contacts-hidden', false)
    await siteEngine.publishStaticRelease(hidden)
    const first = await read(hidden.releaseId, false)
    const shared = await prepare('contacts-visible', true)
    expect(await read(hidden.releaseId, false)).toEqual(first)
    await siteEngine.publishStaticRelease(shared)
    const middle = await read(shared.releaseId, true)
    const withdrawn = await prepare('contacts-withdrawn', false)
    expect(await read(shared.releaseId, true)).toEqual(middle)
    await siteEngine.publishStaticRelease(withdrawn)
    await read(withdrawn.releaseId, false)
    expect(await contacts().get(member)).toEqual(draft(false))
    expect(await contacts().forPublication(member)).toEqual({ email })
    expect(await reader.confirmedFor('COMPANY', null)).toEqual([confirmed])
    expect(model).not.toHaveBeenCalled()
    expect(outbound).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
