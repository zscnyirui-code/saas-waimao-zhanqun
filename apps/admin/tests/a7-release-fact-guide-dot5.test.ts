// A7-01 × C6-02/05 × B2-03. Local DB release states only. The fixture seeds the
// guides and the caller explicitly uses the finding code; no UI navigation, upload or public deployment.
import { randomUUID } from 'node:crypto'
import { isAppError } from '@platform/core'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { expect, it, vi } from 'vitest'
import { GET as guides } from '@/app/api/help/guides/route'
import { GET as report } from '@/app/api/releases/[releaseId]/qa-report/route'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { currentSession, getDb, cookies } = vi.hoisted(() => ({ currentSession: vi.fn(), getDb: vi.fn(), cookies: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({ cookies, headers: async () => new Headers() }))

const origin = 'https://merchant.example.test'
const publishedAt = '2026-01-09T08:00:00.000Z'
const articles = [
  { locale: 'zh-CN', title: '核对待确认事实', bodyMd: '请先核对原始资料，确认事实后重新发布。' },
  { locale: 'en', title: 'Check the pending fact', bodyMd: 'Review the original source, confirm the fact, then publish again.' },
]

async function read(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  return response.json()
}

async function readReport(releaseId: string) {
  const req = new Request(`${origin}/api/releases/${releaseId}/qa-report`)
  const body = await read(await report(req, { params: Promise.resolve({ releaseId }) }))
  expect(body).toMatchObject({ releaseId, report: { id: expect.any(String), source: 'BOUND', hasMore: false } })
  return body.report as { id: string; findings: { severity: string; code: string }[] }
}

it('按真实发布报告的事实阻断码查询中英文指引，确认同一事实再发后可复查两个版本的独立结论', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const tenantId = randomUUID()
  const userId = randomUUID()
  try {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
         VALUES ($1,'guide-recheck','Fixture','示例','MY','lighting','1.0','ACTIVE')`,
        [tenantId],
      )
      await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,'owner@example.test','Owner')", [userId])
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER')", [tenantId, userId])
      for (const { locale, title, bodyMd } of articles) {
        await tx.query(
          `INSERT INTO help_article(slug,locale,title,body_md,context_keys,status,published_at) VALUES
          ('confirm-fact',$1,$2,$3,ARRAY['blocker:unconfirmed_fact'],'PUBLISHED',$4),
          ('check-link',$1,'Links','Check links',ARRAY['blocker:broken_link'],'PUBLISHED',$4)`,
          [locale, title, bodyMd, publishedAt],
        )
      }
    })

    const admin = createEntryDb(fixture.appDriver, 'admin')
    getDb.mockResolvedValue(admin)
    currentSession.mockResolvedValue({ tenantId, userId })
    const repo = createPgDatabaseRepositories(admin)
    const fact = await repo.createDraftFactInDb({
      tenantId,
      userId,
      subjectType: 'COMPANY',
      subjectId: null,
      attributeKey: 'annual_capacity_units',
      value: { t: 'number', n: 50000, unit: 'units' },
      origin: 'OWNER_INPUT',
    })
    const publish = (version: string) =>
      repo.publishSiteReleaseInDb({
        tenantId,
        userId,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
        specJson: { schemaVersion: '1.0', pages: [{ slug: '/', capacity: { $fact: fact.id } }] },
        factCheckJson: {},
        storagePrefix: `releases/${tenantId}/${version}/`,
      })
    // No stored QA outcome is seeded. Read each version from the report bound by the database publish path.
    const blocked = await publish('v1').then(
      () => {
        throw new Error('A draft fact must block the candidate')
      },
      (err: unknown) => {
        if (!isAppError(err) || err.code !== 'validation_failed') throw err
        expect(err.details).toMatchObject({ releaseId: expect.any(String), qaReportId: expect.any(String), blockingCount: 1 })
        return err.details as { releaseId: string; qaReportId: string }
      },
    )
    const checkpoint = () =>
      fixture.admin.transaction(async (tx) => {
        await tx.query('SET TRANSACTION READ ONLY')
        await tx.query('SET LOCAL ROLE app_platform')
        const sites = await tx.query('SELECT current_release_id,xmin::text AS stamp FROM site WHERE tenant_id=$1', [tenantId])
        const releases = await tx.query('SELECT id,status,qa_report_id,xmin::text AS stamp FROM site_release WHERE tenant_id=$1 ORDER BY status,id', [tenantId])
        const facts = await tx.query('SELECT status,confirmed_by,xmin::text AS stamp FROM fact WHERE tenant_id=$1 AND id=$2', [tenantId, fact.id])
        return { sites: sites.rows, releases: releases.rows, facts: facts.rows }
      })
    const failed = { id: blocked.releaseId, status: 'FAILED', qa_report_id: blocked.qaReportId }
    const before = await checkpoint()
    expect(before).toMatchObject({ sites: [{ current_release_id: null }], releases: [failed], facts: [{ status: 'DRAFT', confirmed_by: null }] })
    const original = await readReport(blocked.releaseId)
    expect(original).toMatchObject({
      id: blocked.qaReportId,
      status: 'FAILED',
      blockingCount: 1,
      warningCount: 0,
      findings: [{ severity: 'BLOCKER', code: 'unconfirmed_fact' }],
    })
    const blocker = original.findings[0]
    if (!blocker) throw new Error('Missing blocker')
    const url = new URL('/api/help/guides', origin)
    url.searchParams.set('context', `blocker:${blocker.code}`)
    for (const { locale, title, bodyMd } of articles) {
      cookies.mockResolvedValue({ get: (key: string) => (key === 'locale' ? { value: locale } : undefined) })
      expect(await read(await guides(new Request(url)))).toStrictEqual({ locale, items: [{ slug: 'confirm-fact', title, bodyMd, publishedAt }] })
    }
    expect(await checkpoint()).toStrictEqual(before)

    // Confirmation is a separate, explicit synthetic owner action, not a side effect of reading help.
    const result = await repo.confirmFactInDb({ tenantId, actor: { type: 'USER', id: userId }, factId: fact.id })
    expect(result.confirmed.id).toBe(fact.id)
    expect(await checkpoint()).toMatchObject({
      sites: [{ current_release_id: null }],
      releases: [failed],
      facts: [{ status: 'CONFIRMED', confirmed_by: userId }],
    })
    const live = await publish('v2')
    expect(live.status).toBe('LIVE')
    expect(live.releaseId).not.toBe(blocked.releaseId)
    const after = await checkpoint()
    getDb.mockResolvedValue(createEntryDb(fixture.appDriver, 'admin'))
    const passed = await readReport(live.releaseId)
    expect(passed.id).not.toBe(original.id)
    expect(passed).toMatchObject({ status: 'PASSED', blockingCount: 0, warningCount: 0, findings: [] })
    expect(after).toMatchObject({
      sites: [{ current_release_id: live.releaseId }],
      releases: [before.releases[0], { id: live.releaseId, status: 'LIVE', qa_report_id: passed.id }],
    })
    expect(await readReport(blocked.releaseId)).toStrictEqual(original)
    expect(await checkpoint()).toStrictEqual(after)
  } finally {
    await fixture.close()
  }
}, 120_000)
