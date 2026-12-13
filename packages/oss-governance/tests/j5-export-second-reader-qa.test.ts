// J5-09: two service objects in one process, with only a synthetic database and shared in-memory bytes.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createAdapterSuite, type StoredObjectMeta } from '@platform/adapters'
import { createTestDb } from '@platform/db/testing'
import { expect, it, vi } from 'vitest'
import { createPgOssGovernanceService, type ExportAuthorizationContext } from '../src/index.ts'

const managed = {
  logto: 'auth',
  litellm: 'modelGateway',
  lago: 'billing',
  novu: 'notification',
  chatwoot: 'inbox',
  'trigger-dev': 'workflow',
  umami: 'analytics',
  langfuse: 'observability',
  hyperswitch: 'payment',
} as const

const sha256 = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')
// The fixture uses only string records. J5-09 hashes the sorted, JSON-encoded individual records.
const digest = (records: readonly unknown[]) => sha256(JSON.stringify(records.map((record) => JSON.stringify(record)).sort()))

it('an independent authorized reader assembles all nine systems from shared objects and refuses a missing object', async () => {
  const fixture = await createTestDb({ engine: 'pglite' })
  const { db } = fixture
  const tenantId = randomUUID()
  const requestId = randomUUID()
  const requestedBy = randomUUID()
  const actor = { tenantId, actorTenantId: tenantId, requestedBy }
  const staff = { staffId: requestedBy, reason: '合成导出取回验收' }
  const input = { ...actor, requestId }
  const network = vi.fn(() => {
    throw new Error('No network in this fixture')
  })
  const objects = new Map<string, { body: Uint8Array; meta: StoredObjectMeta }>()
  const recordsFor = (system: string) => [system + '-a', system + '-b']
  const localSuite = () => createAdapterSuite({ profile: 'local', signingSecret: randomBytes(32).toString('hex') })
  const allow = (action: ExportAuthorizationContext['action']) =>
    vi.fn((ctx: ExportAuthorizationContext) => {
      expect(ctx).toEqual({ ...actor, action })
    })

  try {
    vi.stubGlobal('fetch', network)
    await fixture.admin.exec(`SET ROLE app_platform;
      INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version) VALUES('${tenantId}','qa-${tenantId.slice(0, 12)}','Fixture','样例','MY','lighting','1.0');
      INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES('${requestedBy}','operator@example.test','Fixture',now());
      INSERT INTO staff_account(user_id,role) VALUES('${requestedBy}','OPERATIONS'); RESET ROLE;`)

    const source = localSuite()
    const exportAuth = allow('EXPORT')
    const writer = createPgOssGovernanceService({ db, suite: source, authorizeExport: exportAuth })
    await writer.seedComponentRegistry(staff)
    const exportsBySystem = Object.entries(managed).map(([system, key]) =>
      vi.spyOn(source[key], 'exportTenantData').mockImplementation(async (id) => {
        expect(id).toBe(tenantId)
        const records = recordsFor(system)
        return { exportId: 'fixture-' + system, exportedCount: records.length, sha256: digest(records), records }
      }),
    )
    const put = vi.spyOn(source.storage, 'putObject').mockImplementation(async ({ tenantId: owner, path, body, contentType }) => {
      expect(owner).toBe(tenantId)
      const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body.slice()
      const meta = { key: path, tenantId: owner, sizeBytes: bytes.length, sha256: sha256(bytes), contentType }
      objects.set(path, { body: bytes, meta })
      return meta
    })
    const written = await writer.exportTenantSystems({ tenantId, workflowKey: 'j5.tenant.export', runId: randomUUID() }, input)
    const systems = Object.keys(managed).sort()
    expect(written.completed).toBe(true)
    expect(written.failedSystems).toEqual([])
    expect(written.exportedSystems.map((item) => item.system).sort()).toEqual(systems)
    expect(exportAuth).toHaveBeenCalledOnce()
    expect(objects.size).toBe(9)
    const steps = await db.asPlatform(staff, (tx) =>
      tx.query("SELECT system, status, requested_by FROM provision_run WHERE tenant_id=$1 AND request_id=$2 AND action='EXPORT' ORDER BY system", [
        tenantId,
        requestId,
      ]),
    )
    expect(steps.rows).toEqual(systems.map((system) => ({ system, status: 'SUCCEEDED', requested_by: requestedBy })))

    // Fresh suite and service: no use of the writer's adapters, object references or per-service fallback.
    const destination = localSuite()
    const fetchAuth = allow('FETCH_EXPORT')
    const get = vi.spyOn(destination.storage, 'getObject').mockImplementation(async ({ tenantId: owner, path }) => {
      expect(owner).toBe(tenantId)
      const object = objects.get(path)
      return object ? { body: object.body.slice(), meta: { ...object.meta } } : null
    })
    const reader = createPgOssGovernanceService({ db, suite: destination, authorizeExport: fetchAuth })
    const read = () => reader.getTenantExportArtifact({ tenantId, workflowKey: 'j5.tenant.export.fetch', runId: randomUUID() }, input)
    const bundle = await read()
    expect(bundle.tenantId).toBe(tenantId)
    expect(bundle.requestId).toBe(requestId)
    expect(bundle.systems.map((item) => item.system).sort()).toEqual(systems)
    expect(get.mock.calls.map(([arg]) => arg.path).sort()).toEqual([...objects.keys()].sort())
    for (const item of bundle.systems) {
      const original = written.exportedSystems.find((row) => row.system === item.system)
      expect(item.records).toEqual(recordsFor(item.system))
      expect(item.exportedCount).toBe(item.records.length)
      expect(item.sha256).toBe(digest(item.records))
      expect(original).toMatchObject({
        exportId: item.exportId,
        artifactPath: item.artifactPath,
        exportedCount: item.exportedCount,
        sha256: item.sha256,
        saltedDigest: item.saltedDigest,
      })
    }
    expect(fetchAuth).toHaveBeenCalledOnce()

    const missing = bundle.systems.find((item) => item.system === 'umami')
    if (!missing) throw new Error('Missing fixture system')
    expect(objects.delete(missing.artifactPath)).toBe(true)
    get.mockClear()
    await expect(read()).rejects.toMatchObject({ code: 'not_found' })
    expect(get).toHaveBeenCalledWith({ tenantId, path: missing.artifactPath })
    expect(fetchAuth).toHaveBeenCalledTimes(2)
    expect(put).toHaveBeenCalledTimes(9)
    for (const call of exportsBySystem) expect(call).toHaveBeenCalledOnce()
    expect(network).not.toHaveBeenCalled()
  } finally {
    objects.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await fixture.close()
  }
}, 120_000)
