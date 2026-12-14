// J4 × C6-05/07 × C7-03. Upgrade a populated store, not an empty schema.
// The pre-upgrade release and its warning are fixtures. The new publication goes
// through the editor. The public read here is database metadata, not KV or HTTP.
import { randomUUID } from 'node:crypto'
import { connectFromEnv, type Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { GET as health } from '@/app/api/health/route'
import { GET as report } from '@/app/api/releases/[releaseId]/qa-report/route'
import { publishAction } from '@/app/editor/actions'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { toPuckData } from '@/editor/puck-data'
import { register } from '@/instrumentation'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations, migrateUp, migrationStatus } from '../../../packages/db/src/migrations.ts'

const { session } = vi.hoisted(() => ({ session: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: session, currentSession: session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock(import('@platform/db'), async (original) => ({ ...(await original()), connectFromEnv: vi.fn() }))

afterEach(() => {
  session.mockReset()
  vi.mocked(connectFromEnv).mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function seed(fixture: TestDb, slug: string) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = randomUUID()
  const releaseId = randomUUID()
  const qaId = randomUUID()
  const hostname = slug + '.sites.test'
  const prefix = 'releases/' + tenantId + '/' + releaseId + '/'
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,'Workshop','示例','MY','lighting','1.0','ACTIVE')`,
      [tenantId, slug],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Owner')", [userId, slug + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en'])", [siteId, tenantId])
    await tx.query(
      `INSERT INTO site_release(id,tenant_id,site_id,settings_snapshot,change_summary,published_by)
       VALUES ($1,$2,$3,'{"schemaVersion":1}','[]',$4)`,
      [releaseId, tenantId, siteId, userId],
    )
    await tx.query("INSERT INTO qa_report(id,tenant_id,release_id,checker_version) VALUES ($1,$2,$3,'prior')", [qaId, tenantId, releaseId])
    await tx.query(
      `INSERT INTO qa_finding(tenant_id,report_id,severity,code,message)
       VALUES ($1,$2,'WARNING','prior_note',$3)`,
      [tenantId, qaId, slug],
    )
    await tx.query("UPDATE qa_report SET status='PASSED',finished_at=now() WHERE id=$1", [qaId])
    await tx.query("UPDATE site_release SET qa_report_id=$2,status='READY',storage_prefix=$3,content_hash=repeat('a',64) WHERE id=$1", [
      releaseId,
      qaId,
      prefix,
    ])
    await tx.query("UPDATE site_release SET status='LIVE',published_at=now() WHERE id=$1", [releaseId])
    await tx.query('UPDATE site SET current_release_id=$2 WHERE id=$1', [siteId, releaseId])
    await tx.query("INSERT INTO edge_route(hostname,tenant_id,site_id,release_id,site_status) VALUES ($1,$2,$3,$4,'SUBDOMAIN_ONLY')", [
      hostname,
      tenantId,
      siteId,
      releaseId,
    ])
  })
  return { owner: { tenantId, userId }, siteId, hostname, slug, releaseId, qaId, prefix }
}

type Store = Awaited<ReturnType<typeof seed>>

async function checkRoute(admin: Db, edge: Db, store: Store, live: { releaseId: string; prefix: string; qaId: string }) {
  const { owner, siteId, hostname } = store
  await admin.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const site = await tx.query('SELECT current_release_id FROM site WHERE id=$1', [siteId])
    expect(site.rows).toStrictEqual([{ current_release_id: live.releaseId }])
    const rows = await tx.query('SELECT id,status,qa_report_id FROM site_release WHERE site_id=$1 ORDER BY status', [siteId])
    const expected = [{ id: live.releaseId, status: 'LIVE', qa_report_id: live.qaId }]
    if (live.releaseId !== store.releaseId) expected.push({ id: store.releaseId, status: 'SUPERSEDED', qa_report_id: store.qaId })
    expect(rows.rows).toStrictEqual(expected)
  })
  await edge.asPublic({ tenantId: owner.tenantId }, async (tx) => {
    const current = await tx.query(
      `SELECT r.hostname,r.site_status,r.tenant_id,r.site_id,r.release_id,v.storage_prefix,v.status
       FROM edge_route r JOIN site_release v ON v.id=r.release_id AND v.site_id=r.site_id AND v.tenant_id=r.tenant_id
       WHERE r.hostname=$1`,
      [hostname],
    )
    expect(current.rows).toStrictEqual([
      {
        hostname,
        site_status: 'SUBDOMAIN_ONLY',
        tenant_id: owner.tenantId,
        site_id: siteId,
        release_id: live.releaseId,
        storage_prefix: live.prefix,
        status: 'LIVE',
      },
    ])
  })
}

async function read(store: Store, releaseId: string) {
  session.mockResolvedValue(store.owner)
  const url = 'https://merchant.example.test/api/releases/' + releaseId + '/qa-report'
  const response = await report(new Request(url), { params: Promise.resolve({ releaseId }) })
  expect(response.status).toBe(200)
  const body = await response.json()
  expect(body).toMatchObject({ releaseId, report: { source: 'BOUND', status: 'PASSED', id: expect.any(String), blockingCount: 0 } })
  if (releaseId === store.releaseId) {
    expect(body.report).toMatchObject({ id: store.qaId, warningCount: 1, findings: [{ severity: 'WARNING', code: 'prior_note', message: store.slug }] })
  }
  return body.report
}

async function healthy() {
  const response = await health()
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ ok: true, db: 'ok', role: 'app_auth', profile: 'local' })
}

it('升级 1012 后从旧 LIVE 首次切换：两店路由可读，首发店保留历史质检并只切本店', async () => {
  vi.stubGlobal('__platformDb', undefined)
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('NEXT_RUNTIME', 'nodejs')
  vi.stubEnv('ADAPTER_MODE', 'sandbox')
  vi.stubEnv('DB_ENTRY', 'admin')
  vi.stubEnv('DATABASE_URL', undefined)
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new Error('Unexpected boot exit')
  })
  const files = loadMigrations()
  const old = files.filter((f) => f.name.slice(0, 4) <= '1011')
  const fixture = await createTestDb({ engine: 'pglite', files: old, cache: false })
  try {
    const network = vi.fn(() => {
      throw new Error('Only in-process handlers expected')
    })
    vi.stubGlobal('fetch', network)
    const admin = createEntryDb(fixture.appDriver, 'admin')
    const edge = createEntryDb(fixture.appDriver, 'edge')
    const a = await seed(fixture, 'workshop-alpha')
    const b = await seed(fixture, 'workshop-bravo')
    const form = coreRegistry.get('InquiryForm')
    if (!form) throw new Error('Inquiry form missing')
    const page: PageData = {
      root: { props: { title: 'Lighting studio' } },
      content: [{ type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact', title: 'May we help?' } }],
    }
    const { pageId } = await createHomeDraft(admin, a.owner, a.siteId, 'en', page)
    for (const store of [a, b]) await checkRoute(admin, edge, store, store)
    const before = await migrationStatus(fixture.admin, files)
    expect(before.latest).toBe('1011_b3_story_revision.sql')
    expect(before.pending[0]).toBe('1012_c6_member_publish_release.sql')
    const latest = files.at(-1)?.name
    expect(await migrateUp(fixture.admin, { files })).toStrictEqual({ applied: before.pending, latest })
    const after = await migrationStatus(fixture.admin, files)
    expect(after).toMatchObject({ latest, pending: [], modified: [], missing: [] })
    expect(after.applied.slice(0, old.length)).toStrictEqual(before.applied)

    const connect = vi.mocked(connectFromEnv).mockResolvedValue(admin)
    await register()
    expect(exit).not.toHaveBeenCalled()
    await healthy()
    const originalB = await read(b, b.releaseId)
    const originalA = await read(a, a.releaseId)
    const draft = await loadHomeDraft(admin, a.owner, 'en')
    if (draft.status !== 'ok' || !draft.page) throw new Error('Pre-upgrade draft missing')
    expect(draft).toMatchObject({ siteId: a.siteId, pageId, draftVersion: 1, page })
    const data = toPuckData(draft.page)
    expect(await publishAction(data, 'en')).toStrictEqual({ ok: true })
    for (const store of [a, b]) await checkRoute(admin, edge, store, store)
    const result = await publishReleaseAction(data, 'en')
    if (!result.ok) throw new Error('Publication failed: ' + result.code)
    expect(result).toMatchObject({ siteId: a.siteId, status: 'LIVE' })
    expect(result.releaseId).not.toBe(a.releaseId)
    if (!result.storagePrefix) throw new Error('Missing release prefix')
    expect(result.storagePrefix).not.toBe(a.prefix)
    const current = await read(a, result.releaseId)
    expect(current.id).not.toBe(a.qaId)
    expect(current).toMatchObject({ warningCount: 0, findings: [] })
    await checkRoute(admin, edge, a, { releaseId: result.releaseId, prefix: result.storagePrefix, qaId: current.id })
    await checkRoute(admin, edge, b, b)
    expect(await read(a, a.releaseId)).toStrictEqual(originalA)
    expect(await read(b, b.releaseId)).toStrictEqual(originalB)
    expect(await migrateUp(fixture.admin, { files })).toStrictEqual({ applied: [], latest })
    expect(await migrationStatus(fixture.admin, files)).toStrictEqual(after)
    await healthy()
    expect(connect).toHaveBeenCalledExactlyOnceWith({ entry: 'admin' })
    expect(network).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
