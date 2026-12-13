// J4 × C6-04: the same cached admin entry serves both probes and report reads.
// QA outcomes are synthetic SQL inputs, not a running checker, publication or deployment.
import { randomUUID } from 'node:crypto'
import { connectFromEnv } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { afterEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { GET as health } from '../src/app/api/health/route'
import { GET as report } from '../src/app/api/releases/[releaseId]/qa-report/route'

const { currentSession } = vi.hoisted(() => ({ currentSession: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock(import('@platform/db'), async (original) => ({ ...(await original()), connectFromEnv: vi.fn() }))

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  currentSession.mockReset()
  vi.mocked(connectFromEnv).mockReset()
})

async function read(releaseId: string, status = 200) {
  const response = await report(new Request('https://admin.example.test/api/releases/' + releaseId + '/qa-report'), {
    params: Promise.resolve({ releaseId }),
  })
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toMatch(/\bprivate\b/i)
  expect(response.headers.get('cache-control')).toMatch(/\bno-store\b/i)
  return response.json() as Promise<unknown>
}

async function ready() {
  const response = await health()
  expect(response.status).toBe(200)
  expect(await response.json()).toMatchObject({ ok: true, db: 'ok', role: 'app_auth' })
}

async function setup(fixture: TestDb) {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const site = randomUUID()
  const previous = randomUUID()
  const candidate = randomUUID()
  const bound = randomUUID()
  const initial = randomUUID()
  currentSession.mockResolvedValue({ tenantId, userId })

  // Only the fixture writes results. The routes read with the normal admin entry.
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant (id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,'qa-recheck','Lamps','灯具','VN','lighting','1.0','ACTIVE')",
      [tenantId],
    )
    await tx.query("INSERT INTO user_account (id,email,display_name) VALUES ($1,'owner@lamps.example','Owner')", [userId])
    await tx.query("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
    await tx.query('INSERT INTO site (id,tenant_id) VALUES ($1,$2)', [site, tenantId])
    for (const [releaseId, reportId] of [
      [previous, bound],
      [candidate, initial],
    ] as const) {
      await tx.query(
        `INSERT INTO site_release(id,tenant_id,site_id,settings_snapshot,change_summary,published_by) VALUES ($1,$2,$3,'{"schemaVersion":1}','[]',$4)`,
        [releaseId, tenantId, site, userId],
      )
      await tx.query("INSERT INTO qa_report(id,tenant_id,release_id,checker_version,started_at) VALUES ($1,$2,$3,'fixture-1','2026-12-01T09:00:00Z')", [
        reportId,
        tenantId,
        releaseId,
      ])
      await tx.query("UPDATE qa_report SET status='PASSED',finished_at='2026-12-01T09:01:00Z' WHERE id=$1", [reportId])
    }
    await tx.query("UPDATE site_release SET status='READY',qa_report_id=$1 WHERE id=$2", [bound, previous])
  })

  async function start(at: string) {
    const id = randomUUID()
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("INSERT INTO qa_report(id,tenant_id,release_id,checker_version,started_at) VALUES ($1,$2,$3,'fixture-2',$4)", [
        id,
        tenantId,
        candidate,
        at,
      ])
    })
    return id
  }

  return { tenantId, previous, candidate, bound, initial, start }
}

it('数据库恢复后，候选版本重检不复用上次通过的结果；旧版仍对应自己的绑定报告', async () => {
  vi.stubGlobal('__platformDb', undefined)
  vi.stubEnv('DB_ENTRY', 'admin')
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('DATABASE_URL', undefined)
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const connect = vi.mocked(connectFromEnv).mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const { tenantId, previous, candidate, bound, initial, start } = await setup(fixture)
    const previousReport = await read(previous)
    expect(previousReport).toMatchObject({ releaseId: previous, report: { id: bound, source: 'BOUND', status: 'PASSED' } })
    await ready()
    expect(await read(candidate)).toMatchObject({ releaseId: candidate, report: { id: initial, source: 'LATEST', status: 'PASSED' } })

    const recheck = await start('2026-12-01T09:05:00Z')
    // A short outage affects both reads on the same driver. No mocked route, SQL result or cache reset.
    const outage = new Error('synthetic transaction unavailable')
    const transactions = vi.spyOn(fixture.appDriver, 'transaction').mockRejectedValueOnce(outage).mockRejectedValueOnce(outage)
    expect(await read(candidate, 503)).toEqual({ error: 'external_unavailable' })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const down = await health()
    log.mockRestore()
    expect(down.status).toBe(503)
    expect(await down.json()).toEqual({ ok: false, db: 'down' })
    expect(transactions).toHaveBeenCalledTimes(2)

    await ready()
    expect(await read(candidate)).toMatchObject({ releaseId: candidate, report: { id: recheck, source: 'LATEST', status: 'RUNNING' } })
    const finding = { id: randomUUID(), severity: 'BLOCKER', code: 'broken_link', locale: 'en', pointer: '/links/0', message: 'Missing page' }
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('INSERT INTO qa_finding (id,tenant_id,report_id,severity,code,locale,pointer,message) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [
        finding.id,
        tenantId,
        recheck,
        finding.severity,
        finding.code,
        finding.locale,
        finding.pointer,
        finding.message,
      ])
      // No synthetic count: migration 0440 calculates it from the actual finding.
      await tx.query("UPDATE qa_report SET status='FAILED',finished_at='2026-12-01T09:06:00Z' WHERE id=$1", [recheck])
    })
    await ready()
    expect(await read(candidate)).toEqual({
      releaseId: candidate,
      report: { id: recheck, source: 'LATEST', status: 'FAILED', blockingCount: 1, warningCount: 0, findings: [finding], hasMore: false },
    })
    expect(await read(previous)).toEqual(previousReport)

    const retry = await start('2026-12-01T09:10:00Z')
    expect(await read(candidate)).toMatchObject({ releaseId: candidate, report: { id: retry, source: 'LATEST', status: 'RUNNING', findings: [] } })
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query("UPDATE qa_report SET status='PASSED',finished_at='2026-12-01T09:11:00Z' WHERE id=$1", [retry])
      await tx.query("UPDATE site_release SET status='READY',qa_report_id=$1 WHERE id=$2", [retry, candidate])
    })
    expect(await read(candidate)).toEqual({
      releaseId: candidate,
      report: { id: retry, source: 'BOUND', status: 'PASSED', blockingCount: 0, warningCount: 0, findings: [], hasMore: false },
    })
    expect(await read(previous)).toEqual(previousReport)
    expect(connect).toHaveBeenCalledExactlyOnceWith({ entry: 'admin' })
  } finally {
    await fixture.close()
  }
}, 120_000)
