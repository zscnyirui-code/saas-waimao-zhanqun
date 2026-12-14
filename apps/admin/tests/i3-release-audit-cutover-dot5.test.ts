// I3-01/02/05 × C6-05/07: database cutover only. Synthetic session, local PGlite and two
// pre-existing route rows, not an object upload, KV update, deployment or public request.
import { randomUUID } from 'node:crypto'
import type { Tx } from '@platform/db'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories, type PgSiteReleaseSummary } from '@platform/db-repositories'
import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/releases/[releaseId]/qa-report/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))

const hosts = ['catalog.example.test', 'shop.example.test']

// Read each table independently: a join could hide an orphaned candidate. Include row versions
// so that rewriting an old pointer to the same value is also visible.
async function snapshot(tx: Tx, tenant: string) {
  const sites = await tx.query('SELECT id,current_release_id,xmin::text FROM site WHERE tenant_id=$1', [tenant])
  const routes = await tx.query('SELECT hostname,site_id,release_id,xmin::text FROM edge_route WHERE tenant_id=$1 ORDER BY hostname', [tenant])
  const specs = await tx.query('SELECT id,version,status,spec,xmin::text FROM site_spec_version WHERE tenant_id=$1 ORDER BY version', [tenant])
  const releases = await tx.query(
    'SELECT id,status,published_by,spec_version_id,storage_prefix,qa_report_id,xmin::text FROM site_release WHERE tenant_id=$1 ORDER BY storage_prefix',
    [tenant],
  )
  const reports = await tx.query<{ id: string; release_id: string }>('SELECT id,release_id,status,xmin::text FROM qa_report WHERE tenant_id=$1 ORDER BY id', [
    tenant,
  ])
  const audit = await tx.query<{ id: string; target_id: string; action: string; actor_type: string }>(
    `SELECT id,action,actor_type,actor_id,target_type,target_id,metadata,xmin::text FROM audit_log
     WHERE tenant_id=$1 AND action='release.publish' ORDER BY created_at DESC,id ASC`,
    [tenant],
  )
  return { sites: sites.rows, routes: routes.rows, specs: specs.rows, releases: releases.rows, reports: reports.rows, audit: audit.rows }
}

async function checkReport(releaseId: string, id: string) {
  const req = new Request(`https://merchant.example.test/api/releases/${releaseId}/qa-report`)
  const response = await GET(req, { params: Promise.resolve({ releaseId }) })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(await response.json()).toStrictEqual({
    releaseId,
    report: { id, source: 'BOUND', status: 'PASSED', blockingCount: 0, warningCount: 0, findings: [], hasMore: false },
  })
}

it('第二版发布审计写入中断时仍沿用原站点、路由和报告；恢复后重试仅切换一次，商户与运营各自读回两版记录', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const tenantId = randomUUID()
    const userId = randomUUID()
    const staffId = randomUUID()
    const admin = createEntryDb(fixture.appDriver, 'admin')
    const ops = createEntryDb(fixture.appDriver, 'ops')
    const repo = createPgDatabaseRepositories(admin)
    currentSession.mockResolvedValue({ tenantId, userId })
    getDb.mockResolvedValue(admin)

    await ops.asPlatform({ staffId, reason: '准备合成的发布验收账号' }, async (tx) => {
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'ops@example.test','Operations'),($2,'owner@example.test','Owner')", [
        staffId,
        userId,
      ])
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staffId])
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ($1,'cutover-demo','Demo','示例','MY','lighting','1.0','ACTIVE')`,
        [tenantId],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
    })

    const spec = (version: number) => ({ schemaVersion: '1.0', pages: [{ slug: '/', title: version === 1 ? 'Light fixtures' : 'Lighting catalog' }] })
    const prefix = (version: number) => `releases/${tenantId}/v${version}/`
    const publish = (version: number) =>
      repo.publishSiteReleaseInDb({
        tenantId,
        userId,
        defaultLocale: 'en',
        locales: ['en'],
        specJson: spec(version),
        factCheckJson: {},
        storagePrefix: prefix(version),
      })
    const first = await publish(1)
    expect(first.status).toBe('LIVE')
    const { siteId } = first
    await ops.asPlatform({ staffId, tenantId, reason: '为首版设置合成路由' }, async (tx) => {
      for (const host of hosts) {
        await tx.query("INSERT INTO edge_route(hostname,tenant_id,site_id,release_id,site_status) VALUES ($1,$2,$3,$4,'SUBDOMAIN_ONLY')", [
          host,
          tenantId,
          siteId,
          first.releaseId,
        ])
      }
    })

    const read = () => ops.asPlatform({ staffId, tenantId, reason: '复核发布人和有效版本' }, (tx) => snapshot(tx, tenantId))
    async function checkCommitted(live: PgSiteReleaseSummary) {
      const expected = live.releaseId === first.releaseId ? [first] : [first, live]
      const state = await read()
      expect(state.sites).toMatchObject([{ id: siteId, current_release_id: live.releaseId }])
      expect(state.routes).toMatchObject(hosts.map((hostname) => ({ hostname, site_id: siteId, release_id: live.releaseId })))
      for (const rows of [state.specs, state.releases, state.reports, state.audit]) expect(rows).toHaveLength(expected.length)
      for (const [i, { releaseId, specVersionId }] of expected.entries()) {
        const version = i + 1
        const report = state.reports.find((row) => row.release_id === releaseId)
        if (!report) throw new Error('Missing release report')
        expect(report).toMatchObject({ status: 'PASSED' })
        expect(state.specs[i]).toMatchObject({ id: specVersionId, version, status: 'APPROVED', spec: spec(version) })
        expect(state.releases[i]).toMatchObject({
          id: releaseId,
          status: releaseId === live.releaseId ? 'LIVE' : 'SUPERSEDED',
          published_by: userId,
          spec_version_id: specVersionId,
          storage_prefix: prefix(version),
          qa_report_id: report.id,
        })
        const receipt = state.audit.find((row) => row.target_id === releaseId)
        expect(receipt).toMatchObject({
          actor_type: 'USER',
          actor_id: userId,
          target_type: 'SITE_RELEASE',
          metadata: {
            siteId,
            specVersionId,
            version,
            storagePrefix: prefix(version),
            qaReportId: report.id,
            supersededReleaseId: i === 0 ? null : first.releaseId,
          },
        })
        await checkReport(releaseId, report.id)
      }
      const logs = await repo.listTenantAuditLogsFromDb(tenantId, userId)
      expect(logs.filter((row) => row.action === 'release.publish')).toStrictEqual(
        state.audit.map((row) => ({ id: row.id, action: row.action, actorType: row.actor_type })),
      )
      expect(await read()).toStrictEqual(state)
      return state
    }

    const before = await checkCommitted(first)
    // Only add a transient write failure in this private fixture, after the real 1012 promotion.
    // This is an explicit transaction rejection, not a lost COMMIT response.
    await fixture.admin.exec(`ALTER TABLE audit_log ADD CONSTRAINT fixture_i3_release_receipt
      CHECK (action <> 'release.publish' OR metadata->>'version' IS DISTINCT FROM '2')`)
    try {
      await expect(publish(2)).rejects.toMatchObject({ code: '23514', constraint: 'fixture_i3_release_receipt' })
      expect(await checkCommitted(first)).toStrictEqual(before)
    } finally {
      await fixture.admin.exec('ALTER TABLE audit_log DROP CONSTRAINT fixture_i3_release_receipt')
    }

    const second = await publish(2)
    expect(second).toMatchObject({ siteId, status: 'LIVE', storagePrefix: prefix(2) })
    expect(second.releaseId).not.toBe(first.releaseId)
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const after = await checkCommitted(second)
    expect(after.specs[0]).toStrictEqual(before.specs[0])
    expect(after.reports).toContainEqual(before.reports[0])
    expect(after.audit).toContainEqual(before.audit[0])
  } finally {
    await fixture.close()
  }
}, 120_000)
