// FIX-C6-PUBLISH-LOCAL-SEED（P0-1）：全量迁移的 PostgreSQL 上，成员发起的站点发布按 0440 状态机走完
// BUILDING → qa_report RUNNING → PASSED → READY → LIVE，不写 site.status（R-108），不放宽 0400/0440。
// 默认 PGlite；TEST_DB=real（tools/dev/with-db-env.mjs --real）时连真实 PostgreSQL，同一份断言。
import { AppError } from '@platform/core'
import { SYSTEM_STAFF_ID } from '@platform/db'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMigrations } from '../../db/src/migrations.ts'
import { createPgDatabaseRepositories, type PgDatabaseRepositories } from '../src/index.ts'

const ENGINE: TestEngine = testEngine() === 'real' ? 'real' : 'pglite'

const TENANT_A = 'c6f10000-0000-4000-8000-000000000001'
const TENANT_B = 'c6f20000-0000-4000-8000-000000000002'
const OWNER_A = 'c6f10000-0000-4000-8000-0000000000a1'
const SALES_A = 'c6f10000-0000-4000-8000-0000000000a2'
const OWNER_B = 'c6f20000-0000-4000-8000-0000000000b1'

type Row = Record<string, unknown>

async function expectAppError(promise: Promise<unknown>, code: string): Promise<AppError> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(code)
    return err as AppError
  }
  throw new Error(`应当以 AppError(${code}) 失败，实际成功`)
}

describe(`C6 成员发布在全量迁移上走 0440 状态机（${ENGINE}）`, () => {
  let t: TestDb
  let repos: PgDatabaseRepositories
  let confirmedFactId = ''
  let draftFactId = ''

  const sys = <T>(fn: (tx: { query: <R extends Row>(sql: string, params?: unknown[]) => Promise<{ rows: R[] }> }) => Promise<T>) =>
    t.db.asSystem({ workflowKey: 'c6.publish_fixture', runId: 'full-schema' }, fn)
  const releasesOf = (tenantId: string) =>
    sys((tx) =>
      tx.query<{ id: string; status: string; storage_prefix: string | null; qa_report_id: string | null; published_at: Date | null }>(
        'SELECT id, status, storage_prefix, qa_report_id, published_at FROM site_release WHERE tenant_id = $1 ORDER BY created_at, id',
        [tenantId],
      ),
    ).then((r) => r.rows)

  beforeAll(async () => {
    t = await createTestDb({ engine: ENGINE, files: loadMigrations(), cache: false })
    repos = createPgDatabaseRepositories(t.db)
    for (const [tenantId, slug, owner, email] of [
      [TENANT_A, 'c6-full-alpha', OWNER_A, 'owner-a@c6-full.example'],
      [TENANT_B, 'c6-full-beta', OWNER_B, 'owner-b@c6-full.example'],
    ] as const) {
      await repos.provisionTenantInDb({
        tenantId,
        slug,
        legalName: `${slug} Sdn Bhd`,
        displayNameZh: '发布测试',
        country: 'MY',
        industryPack: 'lighting',
        industryPackVersion: '1.0',
        ownerUserId: owner,
        ownerEmail: email,
        ownerDisplayName: '发布负责人',
        staffId: SYSTEM_STAFF_ID,
        reason: 'FIX-C6-PUBLISH-LOCAL-SEED 全量迁移发布夹具',
      })
    }
    await sys(async (tx) => {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'sales-a@c6-full.example', '业务员')`, [SALES_A])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'SALES')`, [TENANT_A, SALES_A])
      return null
    })
    const draft = await repos.createDraftFactInDb({
      tenantId: TENANT_A,
      userId: OWNER_A,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'export_experience_years',
      value: { t: 'number', n: 12, unit: 'years' },
      origin: 'OWNER_INPUT',
    })
    confirmedFactId = (await repos.confirmFactInDb({ tenantId: TENANT_A, actor: { type: 'USER', id: OWNER_A }, factId: draft.id })).confirmed.id
    draftFactId = (
      await repos.createDraftFactInDb({
        tenantId: TENANT_A,
        userId: OWNER_A,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'annual_capacity_units',
        value: { t: 'number', n: 50000, unit: 'units' },
        origin: 'OWNER_INPUT',
      })
    ).id
  }, 180_000)

  afterAll(async () => {
    await t?.close()
  }, 30_000)

  const input = (over: Partial<Parameters<PgDatabaseRepositories['publishSiteReleaseInDb']>[0]> = {}) => ({
    tenantId: TENANT_A,
    userId: OWNER_A,
    defaultLocale: 'en',
    locales: ['en', 'zh-CN'],
    specJson: { schemaVersion: '1.0', pages: [{ slug: '/', hero: { years: { $fact: confirmedFactId } } }] },
    factCheckJson: { ok: true },
    storagePrefix: `releases/${TENANT_A}/v1`,
    ...over,
  })

  it('1. 第一次发布：候选 → 质检通过 → LIVE，前缀补成以 / 结尾，站点指针切到新版本，site.status 不动', async () => {
    const v1 = await repos.publishSiteReleaseInDb(input())
    expect(v1.status).toBe('LIVE')
    expect(v1.storagePrefix).toBe(`releases/${TENANT_A}/v1/`)

    const state = await sys(async (tx) => {
      const rel = await tx.query<{ status: string; qa_report_id: string; published_by: string; published_at: Date | null; spec_version_id: string }>(
        'SELECT status, qa_report_id, published_by, published_at, spec_version_id FROM site_release WHERE id = $1',
        [v1.releaseId],
      )
      const qa = await tx.query<{ status: string; release_id: string; blocking_count: number; finished_at: Date | null }>(
        'SELECT status, release_id, blocking_count, finished_at FROM qa_report WHERE id = $1',
        [rel.rows[0]?.qa_report_id],
      )
      const site = await tx.query<{ current_release_id: string; status: string }>('SELECT current_release_id, status FROM site WHERE id = $1', [v1.siteId])
      const spec = await tx.query<{ status: string }>('SELECT status FROM site_spec_version WHERE id = $1', [v1.specVersionId])
      const audit = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'release.publish' AND target_id = $2`,
        [TENANT_A, v1.releaseId],
      )
      return { rel: rel.rows[0], qa: qa.rows[0], site: site.rows[0], spec: spec.rows[0], audit: audit.rows[0]?.n }
    })
    expect(state.rel).toMatchObject({ status: 'LIVE', published_by: OWNER_A, spec_version_id: v1.specVersionId })
    expect(state.rel?.published_at).not.toBeNull()
    expect(state.qa).toMatchObject({ status: 'PASSED', release_id: v1.releaseId, blocking_count: 0 })
    expect(state.qa?.finished_at).not.toBeNull()
    expect(state.site).toEqual({ current_release_id: v1.releaseId, status: 'DRAFT' })
    expect(state.spec?.status).toBe('APPROVED')
    expect(state.audit).toBe(1)
  })

  it('2. 第二次发布：旧版本 SUPERSEDED、新版本唯一 LIVE，站点指针与边缘路由同事务切到新版本', async () => {
    const [v1] = (await releasesOf(TENANT_A)).filter((r) => r.status === 'LIVE')
    expect(v1).toBeDefined()
    const siteId = await sys((tx) => tx.query<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [TENANT_A])).then((r) => r.rows[0]?.id)
    await sys((tx) =>
      tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status) VALUES ('c6-full-alpha.sites.example', $1, $2, $3, 'SUBDOMAIN_ONLY')`,
        [TENANT_A, siteId, v1?.id],
      ),
    )

    const v2 = await repos.publishSiteReleaseInDb(input({ storagePrefix: `releases/${TENANT_A}/v2/` }))
    expect(v2.status).toBe('LIVE')
    expect(v2.siteId).toBe(siteId)
    expect(v2.storagePrefix).toBe(`releases/${TENANT_A}/v2/`)

    const rows = await releasesOf(TENANT_A)
    expect(rows.find((r) => r.id === v1?.id)?.status).toBe('SUPERSEDED')
    expect(rows.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([v2.releaseId])
    const pointers = await sys(async (tx) => ({
      site: (await tx.query<{ current_release_id: string }>('SELECT current_release_id FROM site WHERE id = $1', [siteId])).rows[0]?.current_release_id,
      route: (await tx.query<{ release_id: string }>(`SELECT release_id FROM edge_route WHERE hostname = 'c6-full-alpha.sites.example'`)).rows[0]?.release_id,
    }))
    expect(pointers).toEqual({ site: v2.releaseId, route: v2.releaseId })
  })

  it('3. 旧入口 publishApprovedSiteReleaseInDb 在全量迁移上走同一条受控路径（不再被 0400/0440 拒绝）', async () => {
    const v3 = await repos.publishApprovedSiteReleaseInDb(input({ storagePrefix: `releases/${TENANT_A}/v3` }))
    expect(v3.status).toBe('LIVE')
    expect(v3.storagePrefix).toBe(`releases/${TENANT_A}/v3/`)
    expect((await releasesOf(TENANT_A)).filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([v3.releaseId])
  })

  it('4. 引用未确认事实：质检报告 FAILED 并记阻断项，版本 FAILED，线上版本与指针不动', async () => {
    const before = await releasesOf(TENANT_A)
    const live = before.find((r) => r.status === 'LIVE')
    const err = await expectAppError(
      repos.publishSiteReleaseInDb(
        input({ storagePrefix: `releases/${TENANT_A}/v4`, specJson: { schemaVersion: '1.0', pages: [{ slug: '/', a: { $fact: draftFactId }, b: { $fact: confirmedFactId } }] } }),
      ),
      'validation_failed',
    )
    const details = err.details as { releaseId: string; qaReportId: string; blockingCount: number }
    expect(details.blockingCount).toBe(1)

    const after = await releasesOf(TENANT_A)
    expect(after).toHaveLength(before.length + 1)
    expect(after.find((r) => r.id === details.releaseId)).toMatchObject({ status: 'FAILED', qa_report_id: details.qaReportId })
    expect(after.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([live?.id])
    const qa = await sys(async (tx) => ({
      report: (await tx.query<{ status: string; blocking_count: number }>('SELECT status, blocking_count FROM qa_report WHERE id = $1', [details.qaReportId])).rows[0],
      findings: (
        await tx.query<{ severity: string; code: string; fact_id: string | null; fix_url: string }>(
          'SELECT severity, code, fact_id, fix_url FROM qa_finding WHERE report_id = $1',
          [details.qaReportId],
        )
      ).rows,
      site: (await tx.query<{ current_release_id: string }>('SELECT current_release_id FROM site WHERE tenant_id = $1', [TENANT_A])).rows[0]?.current_release_id,
    }))
    expect(qa.report).toEqual({ status: 'FAILED', blocking_count: 1 })
    expect(qa.findings).toEqual([{ severity: 'BLOCKER', code: 'unconfirmed_fact', fact_id: draftFactId, fix_url: '/facts' }])
    expect(qa.site).toBe(live?.id)
  })

  it('5. 引用不存在或别的租户的事实同样被阻断', async () => {
    const otherTenantFact = await repos.createDraftFactInDb({
      tenantId: TENANT_B,
      userId: OWNER_B,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'export_experience_years',
      value: { t: 'number', n: 3, unit: 'years' },
      origin: 'OWNER_INPUT',
    })
    await repos.confirmFactInDb({ tenantId: TENANT_B, actor: { type: 'USER', id: OWNER_B }, factId: otherTenantFact.id })
    const err = await expectAppError(
      repos.publishSiteReleaseInDb(
        input({
          storagePrefix: `releases/${TENANT_A}/v5`,
          specJson: { pages: [{ x: { $fact: otherTenantFact.id } }, { y: { $fact: 'c6f10000-0000-4000-8000-00000000dead' } }] },
        }),
      ),
      'validation_failed',
    )
    expect((err.details as { blockingCount: number }).blockingCount).toBe(2)
  })

  it('6. 没有 site.publish 权限的成员（SALES）被拒绝，且一行都不写', async () => {
    const before = await releasesOf(TENANT_A)
    await expectAppError(repos.publishSiteReleaseInDb(input({ userId: SALES_A, storagePrefix: `releases/${TENANT_A}/sales` })), 'forbidden')
    expect(await releasesOf(TENANT_A)).toEqual(before)
  })

  it('7. 快照前缀只能在本租户 releases/<租户>/<目录>/ 下：别的租户或旧格式一律拒绝，不写库', async () => {
    const before = await releasesOf(TENANT_A)
    for (const storagePrefix of [`releases/${TENANT_B}/v9`, 'tenants/alpha/releases/r1', `releases/${TENANT_A}/../v9/`, `releases/${TENANT_A}/a/b/`]) {
      await expectAppError(repos.publishSiteReleaseInDb(input({ storagePrefix })), 'invalid_input')
    }
    expect(await releasesOf(TENANT_A)).toEqual(before)
  })

  it('8. 租户隔离：B 的发布不影响 A；A 的成员不能推进 B 的候选', async () => {
    const vb = await repos.publishSiteReleaseInDb(
      input({ tenantId: TENANT_B, userId: OWNER_B, storagePrefix: `releases/${TENANT_B}/b1`, specJson: { pages: [{ slug: '/' }] } }),
    )
    expect(vb.status).toBe('LIVE')
    const bCandidate = await t.db.asTenant({ tenantId: TENANT_B, userId: OWNER_B, actor: 'MEMBER' }, async (tx) => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, storage_prefix, published_by)
         VALUES ($1, $2, $3, 'BUILDING', $4, $5) RETURNING id`,
        [TENANT_B, vb.siteId, vb.specVersionId, `releases/${TENANT_B}/b2/`, OWNER_B],
      )
      return r.rows[0]?.id
    })
    await expect(
      t.db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, (tx) =>
        tx.query(`SELECT * FROM c6_member_publish_release($1, 'probe')`, [bCandidate]),
      ),
    ).rejects.toThrow(/没有这个发布版本/)
    expect((await releasesOf(TENANT_B)).find((r) => r.id === bCandidate)?.status).toBe('BUILDING')
  })

  it('9. 0400/0440 没有放宽：商户角色仍不能直接写 site.status、质检报告或推进版本状态；函数只授 app_user、属主 app_platform', async () => {
    const member = <T>(fn: (tx: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<T>) =>
      t.db.asTenant({ tenantId: TENANT_A, userId: OWNER_A, actor: 'MEMBER' }, fn)
    await expect(member((tx) => tx.query(`UPDATE site SET status = 'LIVE' WHERE tenant_id = $1`, [TENANT_A]))).rejects.toThrow(/permission denied/i)
    await expect(member((tx) => tx.query(`UPDATE site SET current_release_id = NULL WHERE tenant_id = $1`, [TENANT_A]))).rejects.toThrow(/permission denied/i)
    await expect(member((tx) => tx.query(`UPDATE site_release SET status = 'FAILED' WHERE tenant_id = $1`, [TENANT_A]))).rejects.toThrow(/permission denied/i)
    const anyRelease = (await releasesOf(TENANT_A))[0]?.id
    await expect(
      member((tx) => tx.query(`INSERT INTO qa_report (tenant_id, release_id, checker_version) VALUES ($1, $2, 'forged')`, [TENANT_A, anyRelease])),
    ).rejects.toThrow(/permission denied/i)

    const acl = await sys((tx) =>
      tx.query<{ owner: string; definer: boolean; user_exec: boolean; public_exec: boolean; config: string[] | null }>(
        `SELECT pg_get_userbyid(p.proowner)::text AS owner, p.prosecdef AS definer, p.proconfig AS config,
                has_function_privilege('app_user', p.oid, 'EXECUTE') AS user_exec,
                has_function_privilege('app_public', p.oid, 'EXECUTE') AS public_exec
           FROM pg_proc p WHERE p.oid = 'public.c6_member_publish_release(uuid, text)'::regprocedure`,
      ),
    ).then((r) => r.rows[0])
    expect(acl).toMatchObject({ owner: 'app_platform', definer: true, user_exec: true, public_exec: false })
    expect(acl?.config).toContain('search_path=public, pg_temp')
  })

  it('10. 程序会话（SYSTEM，没有成员）不能借函数发布', async () => {
    const candidate = (await releasesOf(TENANT_B)).find((r) => r.status === 'BUILDING')?.id
    await expect(
      t.db.asTenant({ tenantId: TENANT_B, actor: 'SYSTEM' }, (tx) => tx.query(`SELECT * FROM c6_member_publish_release($1, 'probe')`, [candidate])),
    ).rejects.toThrow(/只有成员会话/)
  })
})
