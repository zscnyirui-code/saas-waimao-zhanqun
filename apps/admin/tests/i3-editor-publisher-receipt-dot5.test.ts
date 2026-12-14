// I3-01/02/05/06 × C3-07/08 × C6-04/05/07. A saved revision and a published
// version have distinct authors and numbering. Only synthetic sessions, locale
// and a local PGlite connection are supplied. No browser, assets or edge route.
import { randomUUID } from 'node:crypto'
import { createTestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterEach, expect, it, vi } from 'vitest'
import { GET as qaReport } from '@/app/api/releases/[releaseId]/qa-report/route'
import { publishAction, saveDraftAction } from '@/app/editor/actions'
import { acquireLockAction, releaseLockAction } from '@/app/editor/lifecycle-actions'
import { publishReleaseAction } from '@/app/editor/publish-action'
import { applyInlineTextEdit } from '@/editor/inline-edit'
import { toPuckData } from '@/editor/puck-data'
import { createHomeDraft, loadHomeDraft, type PageSession } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { session, getDb } = vi.hoisted(() => ({ session: vi.fn(), getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession: session, currentSession: session }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
afterEach(() => {
  vi.unstubAllGlobals()
})

function home(): PageData {
  const hero = coreRegistry.get('Hero')
  const form = coreRegistry.get('InquiryForm')
  if (!hero || !form) throw new Error('Required blocks unavailable')
  return {
    root: { props: { title: 'Lighting studio' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'banner', headline: 'Studio lighting' } },
      { type: 'InquiryForm', props: { ...structuredClone(form.defaults), id: 'contact', title: 'Request details' } },
    ],
  }
}

it('编辑交稿后店主逐版发布：后续保存不改已发快照，草稿作者与发布审计各归其人', async () => {
  const fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  try {
    const network = vi.fn(() => {
      throw new Error('Only in-process handlers expected')
    })
    vi.stubGlobal('fetch', network)
    const db = createEntryDb(fixture.appDriver, 'admin')
    const ops = createEntryDb(fixture.appDriver, 'ops')
    getDb.mockResolvedValue(db)
    const tenantId = randomUUID()
    const siteId = randomUUID()
    const owner = { tenantId, userId: randomUUID() }
    const editor = { tenantId, userId: randomUUID() }
    const staffId = randomUUID()
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO user_account(id,email,display_name) VALUES
        ($1,'author@example.test','Editor'),($2,'publisher@example.test','Owner'),($3,'reviewer@example.test','Operations')`,
        [editor.userId, owner.userId, staffId],
      )
      await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'OPERATIONS')", [staffId])
      await tx.query(
        `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
        VALUES ($1,'editor-studio','Lighting Studio','灯具样例','MY','lighting','1.0','ACTIVE')`,
        [tenantId],
      )
      await tx.query("INSERT INTO membership(tenant_id,user_id,role) VALUES ($1,$2,'OWNER'),($1,$3,'EDITOR')", [tenantId, owner.userId, editor.userId])
      await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en'])", [siteId, tenantId])
    })
    const { pageId } = await createHomeDraft(db, owner, siteId, 'en', home())
    const repo = createPgDatabaseRepositories(db)
    async function reopen(member: PageSession, revision: number) {
      session.mockResolvedValue({ ...member })
      const draft = await loadHomeDraft(db, member, 'en')
      if (draft.status !== 'ok' || !draft.page) throw new Error('Missing home draft')
      expect(draft).toMatchObject({ siteId, pageId, draftVersion: revision })
      return draft.page
    }

    async function handoff(base: number, headline: string) {
      const before = await reopen(editor, base)
      expect(await acquireLockAction(pageId)).toMatchObject({ ok: true, acquired: true, holderUserId: editor.userId })
      const changed = applyInlineTextEdit(before, 'banner', 'headline', headline)
      expect(await saveDraftAction(pageId, 'en', base, toPuckData(changed))).toStrictEqual({ ok: true, draftVersion: base + 1 })
      expect(await releaseLockAction(pageId)).toStrictEqual({ ok: true, released: true })
      const saved = await reopen(owner, base + 1)
      expect(saved).toStrictEqual(changed)
      expect(await publishAction(toPuckData(saved), 'en')).toStrictEqual({ ok: true })
      return saved
    }
    async function publish(saved: PageData, version: number) {
      const result = await publishReleaseAction(toPuckData(saved), 'en')
      if (!result.ok) throw new Error('Owner publication failed: ' + result.code)
      expect(result).toMatchObject({ siteId, status: 'LIVE', version })
      const req = new Request('https://merchant.example.test/api/releases/' + result.releaseId + '/qa-report')
      const response = await qaReport(req, { params: Promise.resolve({ releaseId: result.releaseId }) })
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body).toMatchObject({ releaseId: result.releaseId, report: { id: expect.any(String), source: 'BOUND', status: 'PASSED', blockingCount: 0 } })
      const qaReportId: string = body.report.id
      return { ...result, qaReportId, saved }
    }
    // Validate the caller-visible audit IDs against independent operator reads.
    // Read the draft log separately: publishing must not create a phantom edit.
    async function check(drafts: PageData[], published: Awaited<ReturnType<typeof publish>>[]) {
      const snapshot = await ops.asPlatform({ staffId, tenantId, reason: '核对合成草稿交接记录与发布人' }, async (tx) => {
        const versions = await tx.query(
          `SELECT version,author_id,data->'locales'->'en' AS document FROM page_version
          WHERE tenant_id=$1 AND page_id=$2 ORDER BY version`,
          [tenantId, pageId],
        )
        expect(versions.rows).toStrictEqual(drafts.map((document, i) => ({ version: i + 1, author_id: i === 0 ? owner.userId : editor.userId, document })))
        const site = await tx.query('SELECT current_release_id FROM site WHERE id=$1', [siteId])
        expect(site.rows).toStrictEqual([{ current_release_id: published.at(-1)?.releaseId ?? null }])
        const specs = await tx.query("SELECT id,version,spec->'pages' AS pages,xmin::text FROM site_spec_version WHERE site_id=$1 ORDER BY version", [siteId])
        const releases = await tx.query('SELECT id,status,published_by,spec_version_id,qa_report_id FROM site_release WHERE site_id=$1', [siteId])
        const reports = await tx.query('SELECT id,release_id,status,xmin::text FROM qa_report WHERE tenant_id=$1 ORDER BY id', [tenantId])
        const audit = await tx.query<{ id: string; target_id: string; metadata: unknown }>(
          `SELECT id,actor_id,actor_type,target_type,target_id,metadata,xmin::text FROM audit_log
           WHERE tenant_id=$1 AND action='release.publish' ORDER BY created_at DESC,id ASC`,
          [tenantId],
        )
        for (const rows of [specs.rows, releases.rows, reports.rows, audit.rows]) expect(rows).toHaveLength(published.length)
        for (const [i, receipt] of published.entries()) {
          const { releaseId, specVersionId, version, storagePrefix, qaReportId, saved } = receipt
          expect(specs.rows[i]).toMatchObject({ id: specVersionId, version, pages: [{ id: pageId, route: '/', locale: 'en', document: saved }] })
          expect(releases.rows).toContainEqual({
            id: releaseId,
            status: i === published.length - 1 ? 'LIVE' : 'SUPERSEDED',
            published_by: owner.userId,
            spec_version_id: specVersionId,
            qa_report_id: qaReportId,
          })
          expect(reports.rows).toContainEqual(expect.objectContaining({ id: qaReportId, release_id: releaseId, status: 'PASSED' }))
          const row = audit.rows.find((x) => x.target_id === releaseId)
          expect(row).toMatchObject({ actor_type: 'USER', actor_id: owner.userId, target_type: 'SITE_RELEASE' })
          expect(row?.metadata).toStrictEqual({
            siteId,
            specVersionId,
            version,
            storagePrefix,
            qaReportId,
            supersededReleaseId: published[i - 1]?.releaseId ?? null,
          })
        }
        return { specs: specs.rows, reports: reports.rows, audit: audit.rows }
      })
      const logs = await repo.listTenantAuditLogsFromDb(tenantId, owner.userId)
      expect(logs.filter((row) => row.action === 'release.publish')).toStrictEqual(
        snapshot.audit.map((row) => ({ id: row.id, action: 'release.publish', actorType: 'USER' })),
      )
      return snapshot
    }
    const original = await reopen(owner, 1)
    const first = await handoff(1, 'Desk lamps for hotels')
    await check([original, first], [])
    const v1 = await publish(first, 1)
    const released = await check([original, first], [v1])
    const next = await handoff(2, 'Desk lamps for studios')
    const drafts = [original, first, next]
    expect(await check(drafts, [v1])).toStrictEqual(released)
    const v2 = await publish(next, 2)
    expect(v2.qaReportId).not.toBe(v1.qaReportId)
    const final = await check(drafts, [v1, v2])
    expect(final.specs[0]).toStrictEqual(released.specs[0])
    expect(final.reports).toContainEqual(released.reports[0])
    expect(final.audit).toContainEqual(released.audit[0])
    expect(network).not.toHaveBeenCalled()
  } finally {
    await fixture.close()
  }
}, 120_000)
