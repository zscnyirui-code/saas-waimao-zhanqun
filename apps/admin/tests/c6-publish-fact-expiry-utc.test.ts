// C6-PUBLISH-FACT-EXPIRY-UTC（C6-02）：核对数据库受控发布函数 c6_member_publish_release 与编辑器使用同一 UTC 事实到期规则
// （UTC 的 valid_until 当天起不可用），保留未设置到期日、事实状态、租户隔离、候选推进与权限边界。
import { AppError, isFactUsable } from '@platform/core'
import { SYSTEM_STAFF_ID, type Tx } from '@platform/db'
import { createTestDb, type TestDb, type TestEngine, testEngine } from '@platform/db/testing'
import { createPgDatabaseRepositories, type PgDatabaseRepositories } from '@platform/db-repositories'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { publishAction } from '../src/app/editor/actions.ts'
import { createHomeDraft, loadHomeDraft, missingFactIssues } from '../src/server/pages.ts'

const { getDb, requireSession } = vi.hoisted(() => ({ getDb: vi.fn(), requireSession: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ requireSession }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

const ENGINE: TestEngine = testEngine() === 'real' ? 'real' : 'pglite'

const uuidOf = (group: number, seq: number) => `c6e0000${group}-0000-4000-8000-${String(seq).padStart(12, '0')}`
const editorFactIssue = (id: string) => MESSAGES.en.editor.factNotConfirmed.replace('{id}', id)

function buildHomePage(factIds: readonly string[], title = 'UTC Expiry Home'): PageData {
  return {
    root: { props: { title } },
    content: [
      {
        type: 'FactoryStats',
        props: {
          id: 'stats-utc-1',
          title: 'Verified Metrics',
          items: factIds.map((id, idx) => ({ label: `Metric ${idx}`, value: { $fact: id } })),
        },
      },
    ],
  }
}

async function expectAppError(promise: Promise<unknown>, code: string): Promise<AppError> {
  try {
    await promise
  } catch (err) {
    expect(err).toBeInstanceOf(AppError)
    expect((err as AppError).code).toBe(code)
    return err as AppError
  }
  throw new Error(`Expected AppError(${code}), but operation succeeded`)
}

type TenantFixture = {
  tenantId: string
  ownerId: string
  salesId: string
  admin2Id: string
  siteId: string
  hostname: string
  baseLiveReleaseId: string
  baseSpecVersionId: string
  facts: {
    past: string
    today: string
    future: string
    never: string
    draft: string
    missing: string
  }
  utcToday: string
}

describe(`C6-PUBLISH-FACT-EXPIRY-UTC 数据库发布质检与编辑器共用 UTC 事实到期规则（${ENGINE}）`, () => {
  let t: TestDb
  let repos: PgDatabaseRepositories
  let honolulu: TenantFixture
  let kiritimati: TenantFixture
  let releaseSeq = 0

  const sys = <T>(fn: (tx: Tx) => Promise<T>) => t.db.asSystem({ workflowKey: 'c6.publish_utc_fixture', runId: 'c6-utc' }, fn)

  async function createTenantFixture(index: number, timeZone: string, country: 'US' | 'MY'): Promise<TenantFixture> {
    const tenantId = uuidOf(1, index)
    const ownerId = uuidOf(2, index * 10 + 1)
    const salesId = uuidOf(2, index * 10 + 2)
    const admin2Id = uuidOf(2, index * 10 + 3)
    const hostname = `c6-utc-${index}.sites.example`

    await repos.provisionTenantInDb({
      tenantId,
      slug: `c6-utc-tenant-${index}`,
      legalName: `C6 UTC Tenant ${index} Co`,
      displayNameZh: `UTC 到期测试租户 ${index}`,
      country,
      industryPack: 'lighting',
      industryPackVersion: '1.0',
      ownerUserId: ownerId,
      ownerEmail: `owner-${index}@c6-utc.example`,
      ownerDisplayName: `Owner ${index}`,
      staffId: SYSTEM_STAFF_ID,
      reason: 'C6-PUBLISH-FACT-EXPIRY-UTC 隔离合成夹具',
    })

    await sys(async (tx) => {
      await tx.query(`UPDATE tenant SET time_zone = $2 WHERE id = $1`, [tenantId, timeZone])
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Sales Member')`, [salesId, `sales-${index}@c6-utc.example`])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'SALES', 'ACTIVE')`, [tenantId, salesId])
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Second Admin')`, [admin2Id, `admin2-${index}@c6-utc.example`])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'ADMIN', 'ACTIVE')`, [tenantId, admin2Id])
      return null
    })

    const makeConfirmedFact = async (slot: number, label: string): Promise<string> => {
      const draft = await repos.createDraftFactInDb({
        tenantId,
        userId: ownerId,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: `utc_expiry_attr_${slot}`,
        value: { t: 'text', text: `fact-${index}-${label}` },
        origin: 'OWNER_INPUT',
      })
      const confirmed = await repos.confirmFactInDb({
        tenantId,
        actor: { type: 'USER', id: ownerId },
        factId: draft.id,
      })
      return confirmed.confirmed.id
    }

    const past = await makeConfirmedFact(1, 'past')
    const today = await makeConfirmedFact(2, 'today')
    const future = await makeConfirmedFact(3, 'future')
    const never = await makeConfirmedFact(4, 'never')
    const draft = (
      await repos.createDraftFactInDb({
        tenantId,
        userId: ownerId,
        subjectType: 'COMPANY',
        subjectId: null,
        attributeKey: 'utc_expiry_attr_draft',
        value: { t: 'text', text: `fact-${index}-draft` },
        origin: 'OWNER_INPUT',
      })
    ).id
    const missing = uuidOf(9, index * 100 + 99)

    // 先以无到期事实建立基线 LIVE 版本、站点首页草稿与边缘路由，随后将已确认事实的 valid_until 收紧到 UTC 昨日/当天/明日（不改 status）。
    const basePub = await repos.publishSiteReleaseInDb({
      tenantId,
      userId: ownerId,
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      specJson: { schemaVersion: '1.0', pages: [buildHomePage([never], 'Baseline Live')] },
      factCheckJson: { ok: true },
      storagePrefix: `releases/${tenantId}/base/`,
    })

    await createHomeDraft(t.db, { tenantId, userId: ownerId }, basePub.siteId, 'en', buildHomePage([past, today, future, never]))

    await sys(async (tx) => {
      await tx.query(
        `INSERT INTO edge_route (hostname, tenant_id, site_id, release_id, site_status)
         VALUES ($1, $2, $3, $4, 'SUBDOMAIN_ONLY')`,
        [hostname, tenantId, basePub.siteId, basePub.releaseId],
      )
      return null
    })

    const utcToday = await t.db.asTenant({ tenantId, userId: ownerId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(`UPDATE fact SET valid_until = app_utc_date(now()) - 1 WHERE id = $1`, [past])
      await tx.query(`UPDATE fact SET valid_until = app_utc_date(now()) WHERE id = $1`, [today])
      await tx.query(`UPDATE fact SET valid_until = app_utc_date(now()) + 1 WHERE id = $1`, [future])
      const res = await tx.query<{ utc_today: string }>(`SELECT app_utc_date(now())::text AS utc_today`)
      return res.rows[0]?.utc_today ?? ''
    })

    return {
      tenantId,
      ownerId,
      salesId,
      admin2Id,
      siteId: basePub.siteId,
      hostname,
      baseLiveReleaseId: basePub.releaseId,
      baseSpecVersionId: basePub.specVersionId,
      facts: { past, today, future, never, draft, missing },
      utcToday,
    }
  }

  async function readSitePointers(fx: TenantFixture) {
    return sys(async (tx) => {
      const site = (
        await tx.query<{ current_release_id: string | null; status: string }>(`SELECT current_release_id, status FROM site WHERE id = $1`, [fx.siteId])
      ).rows[0]
      const route = (await tx.query<{ release_id: string }>(`SELECT release_id FROM edge_route WHERE hostname = $1`, [fx.hostname])).rows[0]
      const liveIds = (
        await tx.query<{ id: string }>(`SELECT id FROM site_release WHERE tenant_id = $1 AND status = 'LIVE' ORDER BY created_at, id`, [fx.tenantId])
      ).rows.map((r) => r.id)
      const audits = (
        await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE tenant_id = $1 AND action = 'release.publish'`, [fx.tenantId])
      ).rows[0]?.n
      const statuses = (await tx.query<{ id: string; status: string }>(`SELECT id, status FROM fact WHERE tenant_id = $1 ORDER BY id`, [fx.tenantId])).rows
      return {
        currentReleaseId: site?.current_release_id ?? null,
        siteStatus: site?.status ?? null,
        routeReleaseId: route?.release_id ?? null,
        liveIds,
        audits: audits ?? 0,
        factStatuses: statuses,
      }
    })
  }

  beforeAll(async () => {
    t = await createTestDb({ engine: ENGINE, files: loadMigrations(), cache: false })
    repos = createPgDatabaseRepositories(t.db)
    // Pacific/Honolulu (UTC-10) 常落后 UTC 一天；Pacific/Kiritimati (UTC+14) 常超前 UTC 一天。
    honolulu = await createTenantFixture(1, 'Pacific/Honolulu', 'US')
    kiritimati = await createTenantFixture(2, 'Pacific/Kiritimati', 'MY')
  }, 180_000)

  afterAll(async () => {
    await t?.close()
  }, 30_000)

  beforeEach(() => {
    getDb.mockReset().mockResolvedValue(t.db)
    requireSession.mockReset()
  })

  it('1. 编辑器与 @platform/core isFactUsable、数据库发布对昨日、UTC 当天、明日、无到期日结论完全一致', async () => {
    const fx = honolulu
    requireSession.mockResolvedValue({ tenantId: fx.tenantId, userId: fx.ownerId })

    const loaded = await loadHomeDraft(t.db, { tenantId: fx.tenantId, userId: fx.ownerId }, 'en')
    expect(loaded.status).toBe('ok')
    if (loaded.status !== 'ok') throw new Error('expected home draft')
    expect(loaded.factValues).toEqual({
      [fx.facts.future]: 'fact-1-future',
      [fx.facts.never]: 'fact-1-never',
    })

    const rows = await sys((tx) =>
      tx.query<{ id: string; status: 'CONFIRMED' | 'DRAFT'; valid_until: string | null }>(
        `SELECT id, status, valid_until::text AS valid_until FROM fact WHERE tenant_id = $1`,
        [fx.tenantId],
      ),
    ).then((r) => new Map(r.rows.map((row) => [row.id, row])))

    for (const [kind, factId, expectedUsable] of [
      ['past', fx.facts.past, false],
      ['today', fx.facts.today, false],
      ['future', fx.facts.future, true],
      ['never', fx.facts.never, true],
    ] as const) {
      const factRow = rows.get(factId)
      expect(factRow?.status, kind).toBe('CONFIRMED')
      expect(isFactUsable({ status: 'CONFIRMED', valid_until: factRow?.valid_until ?? null }, fx.utcToday), kind).toBe(expectedUsable)

      const page = buildHomePage([factId], `Check ${kind}`)
      const editorIssues = await t.db.asTenant({ tenantId: fx.tenantId, userId: fx.ownerId, actor: 'MEMBER', readOnly: true }, (tx) =>
        missingFactIssues(tx, fx.tenantId, page, 'en'),
      )
      expect(editorIssues, `editor missingFactIssues for ${kind}`).toEqual(expectedUsable ? [] : [editorFactIssue(factId)])

      // 首页草稿包含四个事实绑定，因此 publishAction 对带过期绑定的整页同样拒绝
      if (!expectedUsable) {
        const precheck = await publishAction(buildHomePage([fx.facts.past, fx.facts.today, fx.facts.future, fx.facts.never]), 'en')
        expect(precheck.ok).toBe(false)
      }
    }
  })

  it.each([
    ['past', 'UTC 昨日到期'],
    ['today', 'UTC 当天到期（租户时区 Pacific/Honolulu 可能仍处前一日）'],
  ] as const)('2. 数据库发布拦截 %s（%s）的 CONFIRMED 事实：保留 FAILED 版本与阻断质检，原 LIVE 版本、边缘路由与事实状态不变', async (kind, _note) => {
    const fx = honolulu
    const targetFactId = fx.facts[kind]
    const before = await readSitePointers(fx)
    const otherBefore = await readSitePointers(kiritimati)

    const err = await expectAppError(
      repos.publishSiteReleaseInDb({
        tenantId: fx.tenantId,
        userId: fx.ownerId,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
        specJson: { schemaVersion: '1.0', pages: [buildHomePage([targetFactId, fx.facts.never], `Blocked ${kind}`)] },
        factCheckJson: { ok: true },
        storagePrefix: `releases/${fx.tenantId}/blocked-${kind}-${++releaseSeq}/`,
      }),
      'validation_failed',
    )
    const details = err.details as { releaseId: string; qaReportId: string; blockingCount: number }
    expect(details.blockingCount).toBe(1)

    const qa = await sys(async (tx) => {
      const rel = (
        await tx.query<{ status: string; qa_report_id: string | null; published_at: Date | null }>(
          `SELECT status, qa_report_id, published_at FROM site_release WHERE id = $1`,
          [details.releaseId],
        )
      ).rows[0]
      const report = (
        await tx.query<{ status: string; blocking_count: number; finished_at: Date | null }>(
          `SELECT status, blocking_count, finished_at FROM qa_report WHERE id = $1`,
          [details.qaReportId],
        )
      ).rows[0]
      const findings = (
        await tx.query<{ severity: string; code: string; fact_id: string | null; fix_url: string }>(
          `SELECT severity, code, fact_id, fix_url FROM qa_finding WHERE report_id = $1`,
          [details.qaReportId],
        )
      ).rows
      return { rel, report, findings }
    })

    expect(qa.rel).toEqual({ status: 'FAILED', qa_report_id: details.qaReportId, published_at: null })
    expect(qa.report).toMatchObject({ status: 'FAILED', blocking_count: 1 })
    expect(qa.report?.finished_at).not.toBeNull()
    expect(qa.findings).toEqual([{ severity: 'BLOCKER', code: 'unconfirmed_fact', fact_id: targetFactId, fix_url: '/facts' }])

    // 原 LIVE 版本、站点 current_release_id、site.status、edge_route、审计条数与事实 CONFIRMED 状态全部不变；跨租户零影响
    const after = await readSitePointers(fx)
    expect(after).toEqual(before)
    expect(await readSitePointers(kiritimati)).toEqual(otherBefore)
  })

  it('3. UTC 明日到期与无到期日的已确认事实在超前时区（Pacific/Kiritimati，UTC+14）租户下仍正常发布上线并切换路由', async () => {
    const fx = kiritimati
    const before = await readSitePointers(fx)
    expect(before.liveIds).toEqual([fx.baseLiveReleaseId])

    const promoted = await repos.publishSiteReleaseInDb({
      tenantId: fx.tenantId,
      userId: fx.ownerId,
      defaultLocale: 'en',
      locales: ['en', 'zh-CN'],
      specJson: { schemaVersion: '1.0', pages: [buildHomePage([fx.facts.future, fx.facts.never], 'Tomorrow UTC Valid')] },
      factCheckJson: { ok: true },
      storagePrefix: `releases/${fx.tenantId}/valid-${++releaseSeq}`,
    })

    expect(promoted.status).toBe('LIVE')
    expect(promoted.siteId).toBe(fx.siteId)
    expect(promoted.storagePrefix).toBe(`releases/${fx.tenantId}/valid-${releaseSeq}/`)

    const after = await readSitePointers(fx)
    expect(after.currentReleaseId).toBe(promoted.releaseId)
    expect(after.routeReleaseId).toBe(promoted.releaseId)
    expect(after.siteStatus).toBe('DRAFT')
    expect(after.liveIds).toEqual([promoted.releaseId])
    expect(after.audits).toBe(before.audits + 1)

    const prevStatus = await sys((tx) => tx.query<{ status: string }>(`SELECT status FROM site_release WHERE id = $1`, [fx.baseLiveReleaseId])).then(
      (r) => r.rows[0]?.status,
    )
    expect(prevStatus).toBe('SUPERSEDED')
  })

  it('4. 不同数据库会话 TimeZone（Etc/GMT+12、Pacific/Honolulu、UTC、Asia/Ho_Chi_Minh、Pacific/Kiritimati）下受控发布函数与编辑器判定一致', async () => {
    const sessionTimeZones = ['Etc/GMT+12', 'Pacific/Honolulu', 'UTC', 'Asia/Ho_Chi_Minh', 'Pacific/Kiritimati'] as const

    for (const fx of [honolulu, kiritimati]) {
      for (const tz of sessionTimeZones) {
        const before = await readSitePointers(fx)

        // (a) UTC 当天到期：任何会话 TimeZone 下编辑器与受控函数均阻断
        const blockedOutcome = await t.db.asTenant({ tenantId: fx.tenantId, userId: fx.ownerId, actor: 'MEMBER' }, async (tx) => {
          await tx.query(`SELECT set_config('TimeZone', $1, true)`, [tz])
          const editorIssues = await missingFactIssues(tx, fx.tenantId, buildHomePage([fx.facts.today]), 'en')

          const ver =
            (await tx.query<{ v: number }>(`SELECT (coalesce(max(version), 0) + 1)::int AS v FROM site_spec_version WHERE site_id = $1`, [fx.siteId])).rows[0]
              ?.v ?? 1
          const specId = (
            await tx.query<{ id: string }>(
              `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
               VALUES ($1, $2, $3, '1.0', $4::jsonb, 'OWNER', $5, 'APPROVED') RETURNING id`,
              [fx.tenantId, fx.siteId, ver, JSON.stringify({ pages: [buildHomePage([fx.facts.today])] }), fx.ownerId],
            )
          ).rows[0]?.id
          const relId = (
            await tx.query<{ id: string }>(
              `INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, storage_prefix, published_by)
               VALUES ($1, $2, $3, 'BUILDING', $4, $5) RETURNING id`,
              [fx.tenantId, fx.siteId, specId, `releases/${fx.tenantId}/tz-today-${++releaseSeq}/`, fx.ownerId],
            )
          ).rows[0]?.id
          const promoted = (
            await tx.query<{ release_status: string; qa_status: string; blocking_count: number }>(
              `SELECT release_status, qa_status, blocking_count FROM public.c6_member_publish_release($1::uuid, 'tz-check-1')`,
              [relId],
            )
          ).rows[0]
          return { editorIssues, promoted }
        })

        expect(blockedOutcome.editorIssues, `${fx.hostname} @ ${tz} editor today`).toEqual([editorFactIssue(fx.facts.today)])
        expect(blockedOutcome.promoted, `${fx.hostname} @ ${tz} db today`).toEqual({
          release_status: 'FAILED',
          qa_status: 'FAILED',
          blocking_count: 1,
        })
        expect(await readSitePointers(fx)).toEqual(before)

        // (b) UTC 明日到期 + 无到期日：任何会话 TimeZone 下编辑器与受控函数均放行
        const passedOutcome = await t.db.asTenant({ tenantId: fx.tenantId, userId: fx.ownerId, actor: 'MEMBER' }, async (tx) => {
          await tx.query(`SELECT set_config('TimeZone', $1, true)`, [tz])
          const editorIssues = await missingFactIssues(tx, fx.tenantId, buildHomePage([fx.facts.future, fx.facts.never]), 'en')

          const ver =
            (await tx.query<{ v: number }>(`SELECT (coalesce(max(version), 0) + 1)::int AS v FROM site_spec_version WHERE site_id = $1`, [fx.siteId])).rows[0]
              ?.v ?? 1
          const specId = (
            await tx.query<{ id: string }>(
              `INSERT INTO site_spec_version (tenant_id, site_id, version, schema_version, spec, author_type, author_id, status)
               VALUES ($1, $2, $3, '1.0', $4::jsonb, 'OWNER', $5, 'APPROVED') RETURNING id`,
              [fx.tenantId, fx.siteId, ver, JSON.stringify({ pages: [buildHomePage([fx.facts.future, fx.facts.never])] }), fx.ownerId],
            )
          ).rows[0]?.id
          const relId = (
            await tx.query<{ id: string }>(
              `INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, storage_prefix, published_by)
               VALUES ($1, $2, $3, 'BUILDING', $4, $5) RETURNING id`,
              [fx.tenantId, fx.siteId, specId, `releases/${fx.tenantId}/tz-future-${++releaseSeq}/`, fx.ownerId],
            )
          ).rows[0]?.id
          const promoted = (
            await tx.query<{ release_status: string; qa_status: string; blocking_count: number; superseded_release_id: string | null }>(
              `SELECT release_status, qa_status, blocking_count, superseded_release_id FROM public.c6_member_publish_release($1::uuid, 'tz-check-1')`,
              [relId],
            )
          ).rows[0]
          return { editorIssues, relId, promoted }
        })

        expect(passedOutcome.editorIssues, `${fx.hostname} @ ${tz} editor future`).toEqual([])
        expect(passedOutcome.promoted, `${fx.hostname} @ ${tz} db future`).toEqual({
          release_status: 'LIVE',
          qa_status: 'PASSED',
          blocking_count: 0,
          superseded_release_id: before.currentReleaseId,
        })
        const afterPass = await readSitePointers(fx)
        expect(afterPass.currentReleaseId).toBe(passedOutcome.relId)
        expect(afterPass.routeReleaseId).toBe(passedOutcome.relId)
        expect(afterPass.liveIds).toEqual([passedOutcome.relId])
      }
    }
  })

  it('5. 未确认事实、缺失事实、跨租户未来有效事实均保持阻断，且跨租户候选推进被拒绝', async () => {
    const beforeA = await readSitePointers(honolulu)
    const beforeB = await readSitePointers(kiritimati)

    const err = await expectAppError(
      repos.publishSiteReleaseInDb({
        tenantId: honolulu.tenantId,
        userId: honolulu.ownerId,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
        specJson: {
          schemaVersion: '1.0',
          pages: [buildHomePage([honolulu.facts.draft, honolulu.facts.missing, kiritimati.facts.future], 'Status & Isolation')],
        },
        factCheckJson: { ok: true },
        storagePrefix: `releases/${honolulu.tenantId}/isolation-${++releaseSeq}/`,
      }),
      'validation_failed',
    )
    expect((err.details as { blockingCount: number }).blockingCount).toBe(3)
    expect(await readSitePointers(honolulu)).toEqual(beforeA)
    expect(await readSitePointers(kiritimati)).toEqual(beforeB)

    // 租户 B 的候选不能由租户 A 的成员推进，也不能由租户 B 的另一位管理员越过本人候选规则推进
    const bCandidateId = await t.db.asTenant({ tenantId: kiritimati.tenantId, userId: kiritimati.ownerId, actor: 'MEMBER' }, async (tx) => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO site_release (tenant_id, site_id, spec_version_id, status, storage_prefix, published_by)
         VALUES ($1, $2, $3, 'BUILDING', $4, $5) RETURNING id`,
        [kiritimati.tenantId, kiritimati.siteId, kiritimati.baseSpecVersionId, `releases/${kiritimati.tenantId}/cand-${++releaseSeq}/`, kiritimati.ownerId],
      )
      return r.rows[0]?.id ?? ''
    })

    await expect(
      t.db.asTenant({ tenantId: honolulu.tenantId, userId: honolulu.ownerId, actor: 'MEMBER' }, (tx) =>
        tx.query(`SELECT * FROM public.c6_member_publish_release($1::uuid, 'probe')`, [bCandidateId]),
      ),
    ).rejects.toThrow(/没有这个发布版本/)

    await expect(
      t.db.asTenant({ tenantId: kiritimati.tenantId, userId: kiritimati.admin2Id, actor: 'MEMBER' }, (tx) =>
        tx.query(`SELECT * FROM public.c6_member_publish_release($1::uuid, 'probe')`, [bCandidateId]),
      ),
    ).rejects.toThrow(/自己人工发起/)
  })

  it('6. 权限、角色、search_path 与 0400/0440 约束零放宽', async () => {
    const before = await readSitePointers(honolulu)

    // SALES 无 site.publish 权限
    await expectAppError(
      repos.publishSiteReleaseInDb({
        tenantId: honolulu.tenantId,
        userId: honolulu.salesId,
        defaultLocale: 'en',
        locales: ['en', 'zh-CN'],
        specJson: { pages: [buildHomePage([honolulu.facts.never])] },
        factCheckJson: { ok: true },
        storagePrefix: `releases/${honolulu.tenantId}/sales-denied-${++releaseSeq}/`,
      }),
      'forbidden',
    )
    expect(await readSitePointers(honolulu)).toEqual(before)

    // SYSTEM 程序会话不能调用成员发布函数
    await expect(
      t.db.asTenant({ tenantId: honolulu.tenantId, actor: 'SYSTEM' }, (tx) =>
        tx.query(`SELECT * FROM public.c6_member_publish_release($1::uuid, 'probe')`, [before.currentReleaseId]),
      ),
    ).rejects.toThrow(/只有成员会话/)

    // 已处于 LIVE 的版本不能再次推进
    await expect(
      t.db.asTenant({ tenantId: honolulu.tenantId, userId: honolulu.ownerId, actor: 'MEMBER' }, (tx) =>
        tx.query(`SELECT * FROM public.c6_member_publish_release($1::uuid, 'probe')`, [before.currentReleaseId]),
      ),
    ).rejects.toThrow(/只能推进候选/)

    // app_user 直接篡改 site / site_release / qa_report 仍被拒绝
    const asOwner = <T>(fn: (tx: Tx) => Promise<T>) => t.db.asTenant({ tenantId: honolulu.tenantId, userId: honolulu.ownerId, actor: 'MEMBER' }, fn)
    await expect(asOwner((tx) => tx.query(`UPDATE site SET current_release_id = NULL WHERE id = $1`, [honolulu.siteId]))).rejects.toThrow(/permission denied/i)
    await expect(asOwner((tx) => tx.query(`UPDATE site_release SET status = 'READY' WHERE id = $1`, [before.currentReleaseId]))).rejects.toThrow(
      /permission denied/i,
    )

    // 函数属主、SECURITY DEFINER、search_path、EXECUTE 授权与 public 模式 CREATE 权限严格保持最小化
    const meta = await sys((tx) =>
      tx.query<{
        owner: string
        definer: boolean
        config: string[] | null
        user_exec: boolean
        public_exec: boolean
        auth_exec: boolean
        retention_exec: boolean
        login_exec: boolean
        platform_schema_create: boolean
      }>(
        `SELECT pg_get_userbyid(p.proowner)::text AS owner,
                p.prosecdef AS definer,
                p.proconfig AS config,
                has_function_privilege('app_user', p.oid, 'EXECUTE') AS user_exec,
                has_function_privilege('app_public', p.oid, 'EXECUTE') AS public_exec,
                has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth_exec,
                has_function_privilege('app_retention', p.oid, 'EXECUTE') AS retention_exec,
                has_function_privilege('app_login', p.oid, 'EXECUTE') AS login_exec,
                has_schema_privilege('app_platform', 'public', 'CREATE') AS platform_schema_create
           FROM pg_proc p
          WHERE p.oid = 'public.c6_member_publish_release(uuid, text)'::regprocedure`,
      ),
    ).then((r) => r.rows[0])

    expect(meta).toEqual({
      owner: 'app_platform',
      definer: true,
      config: ['search_path=public, pg_temp'],
      user_exec: true,
      public_exec: false,
      auth_exec: false,
      retention_exec: false,
      login_exec: false,
      platform_schema_create: false,
    })
  })
})
