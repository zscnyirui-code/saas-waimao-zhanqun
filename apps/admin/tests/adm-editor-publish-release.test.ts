// P0-1 / ADM-EDITOR-PUBLISH-RELEASE：后台编辑器发布按钮真实落库验收测试。
// 覆盖：1) publishAction 预检仅校验、不落库（保持既有返回结构）；2) publishReleaseAction 校验通过后调用
// publishSiteReleaseInDb 落库并推进 LIVE、二次发布切换版本并将旧版本标为 SUPERSEDED；3) 质检/校验失败阻断发布，
// 不切换线上版本指针；4) 无站点/无库返回 no_site；5) 无 site.publish 权限返回 forbidden。
import { randomUUID } from 'node:crypto'
import type { Db } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { createPgDatabaseRepositories } from '@platform/db-repositories'
import type { PageData } from '@platform/sitespec'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { publishAction, publishReleaseAction } from '../src/app/editor/actions'
import { demoHomePage } from '../src/app/editor/demo-page'
import { completeEmailLogin, endSession, SESSION_COOKIE, startEmailLogin } from '../src/server/auth'
import { createHomeDraft } from '../src/server/pages'
import { type AdminSession, currentSession } from '../src/server/session'

const { jar, getDb } = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

let fixture: TestDb
let db: Db

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
}, 120_000)

afterAll(async () => {
  await endSession(jar.get(SESSION_COOKIE))
  jar.clear()
  vi.unstubAllEnvs()
  await fixture?.close()
})

async function loginAs(email: string): Promise<AdminSession> {
  const challenge = await startEmailLogin(email)
  const signed = await completeEmailLogin(challenge.challengeId, challenge.devCode ?? '')
  if (!signed) throw new Error('Failed to create synthetic session')
  jar.set(SESSION_COOKIE, signed.token)
  const session = await currentSession()
  if (!session) throw new Error('Missing authenticated session')
  return session
}

async function seedTenantSite(session: AdminSession, role: 'OWNER' | 'SALES' = 'OWNER') {
  const { tenantId, userId } = session
  const siteId = randomUUID()
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, $2, 'Publish Fixture Ltd', '发布测试厂', 'CN', 'lighting', '1.0', 'ACTIVE')`,
      [tenantId, `pub-${siteId.slice(0, 8)}`],
    )
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'Member')`, [userId, `${userId}@example.test`])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1, $2, $3)`, [tenantId, userId, role])
    await tx.query(`INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en', 'zh-CN'])`, [siteId, tenantId])
  })

  const repo = createPgDatabaseRepositories(db)
  const ownerId = role === 'OWNER' ? userId : randomUUID()
  if (role !== 'OWNER') {
    await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'Owner')`, [ownerId, `${ownerId}@example.test`])
      await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, ownerId])
    })
  }
  const ownerSession: AdminSession = { tenantId, userId: ownerId }
  const draft = await repo.createDraftFactInDb({
    tenantId,
    userId: ownerId,
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'employee_count',
    origin: 'OWNER_INPUT',
    value: { t: 'number', n: 120 },
  })
  await repo.confirmFactInDb({ tenantId, actor: { type: 'USER', id: ownerId }, factId: draft.id })

  const page: PageData = {
    root: { props: { title: 'Home · Publish Fixture' } },
    content: [
      {
        type: 'FactoryStats',
        props: { id: 'stats-1', title: 'Factory Scale', items: [{ label: 'Staff', value: { $fact: draft.id } }] },
      },
      {
        type: 'InquiryForm',
        props: {
          id: 'inq-1',
          title: 'Request Quote',
          extraFields: ['phone'],
          submitLabel: 'Send Inquiry',
          consentText: 'We will reply shortly.',
          successMessage: 'Received.',
        },
      },
    ],
  }
  const { pageId } = await createHomeDraft(db, ownerSession, siteId, 'en', page)
  return { siteId, pageId, factId: draft.id, page, repo, ownerSession }
}

async function queryReleaseState(siteId: string) {
  return fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const site = (await tx.query<{ current_release_id: string | null }>(`SELECT current_release_id FROM site WHERE id = $1`, [siteId])).rows[0]
    const releases = (
      await tx.query<{ id: string; status: string; qa_report_id: string | null; spec_version_id: string }>(
        `SELECT id, status, qa_report_id, spec_version_id FROM site_release WHERE site_id = $1 ORDER BY created_at ASC`,
        [siteId],
      )
    ).rows
    const specs = (
      await tx.query<{ id: string; version: number; status: string }>(
        `SELECT id, version, status FROM site_spec_version WHERE site_id = $1 ORDER BY version ASC`,
        [siteId],
      )
    ).rows
    return { currentReleaseId: site?.current_release_id ?? null, releases, specs }
  })
}

let sharedSiteId = ''
let sharedValidPage: PageData | null = null
let sharedCurrentReleaseId = ''

it('1. 预检 publishAction 仅校验不落库，正式发布 publishReleaseAction 真实落库并支持二次发布切换版本', async () => {
  const session = await loginAs('p0-publish-owner@example.test')
  const { siteId, pageId, factId, page, repo } = await seedTenantSite(session, 'OWNER')
  sharedSiteId = siteId

  // 预检：保持 { ok: true } 返回值，且不产生任何 release / spec_version 记录
  expect(await publishAction(page, 'en')).toEqual({ ok: true })
  const afterPreflight = await queryReleaseState(siteId)
  expect(afterPreflight.currentReleaseId).toBeNull()
  expect(afterPreflight.releases).toHaveLength(0)
  expect(afterPreflight.specs).toHaveLength(0)

  // 第一次正式发布：落库、质检通过、推进 LIVE、site.current_release_id 指向 v1
  const v1 = await publishReleaseAction(page, 'en')
  expect(v1.ok).toBe(true)
  if (!v1.ok) throw new Error('expected v1 publish to succeed')
  expect(v1.siteId).toBe(siteId)
  expect(v1.status).toBe('LIVE')
  expect(v1.version).toBe(1)
  expect(v1.storagePrefix).toMatch(new RegExp(`^releases/${session.tenantId}/`))

  const afterV1 = await queryReleaseState(siteId)
  expect(afterV1.currentReleaseId).toBe(v1.releaseId)
  expect(afterV1.releases).toHaveLength(1)
  expect(afterV1.releases[0]).toMatchObject({ id: v1.releaseId, status: 'LIVE', spec_version_id: v1.specVersionId })
  expect(afterV1.releases[0]?.qa_report_id).toBeTruthy()
  expect(afterV1.specs).toEqual([{ id: v1.specVersionId, version: 1, status: 'APPROVED' }])

  // 第二次正式发布：生成 v2，旧版本 v1 变 SUPERSEDED，站点指针切到 v2
  const updatedPage: PageData = {
    ...page,
    root: { props: { title: 'Home · Updated v2' } },
  }
  const v2 = await publishReleaseAction(updatedPage, 'en')
  expect(v2.ok).toBe(true)
  if (!v2.ok) throw new Error('expected v2 publish to succeed')
  expect(v2.version).toBe(2)
  expect(v2.status).toBe('LIVE')
  expect(v2.releaseId).not.toBe(v1.releaseId)

  const afterV2 = await queryReleaseState(siteId)
  expect(afterV2.currentReleaseId).toBe(v2.releaseId)
  expect(afterV2.releases.find((r) => r.id === v1.releaseId)?.status).toBe('SUPERSEDED')
  expect(afterV2.releases.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([v2.releaseId])
  expect(afterV2.specs.map((s) => s.version)).toEqual([1, 2])
  sharedCurrentReleaseId = v2.releaseId

  // 质检/校验失败阻断：1) 删除必需询盘区块 -> validation_failed 且线上指针不变
  const missingInquiryPage: PageData = {
    root: page.root,
    content: page.content.slice(0, 1),
  }
  const blockedRequired = await publishReleaseAction(missingInquiryPage, 'en')
  expect(blockedRequired.ok).toBe(false)
  if (blockedRequired.ok || blockedRequired.code !== 'validation_failed') throw new Error('expected missing inquiry block to be blocked')
  expect(blockedRequired.issues.length).toBeGreaterThan(0)
  expect((await queryReleaseState(siteId)).currentReleaseId).toBe(v2.releaseId)

  // 质检/校验失败阻断：2) 引用的事实被替换失效 -> validation_failed 且线上指针不变
  const nextFact = await repo.createDraftFactInDb({
    tenantId: session.tenantId,
    userId: session.userId,
    subjectType: 'COMPANY',
    subjectId: null,
    attributeKey: 'employee_count',
    origin: 'OWNER_INPUT',
    value: { t: 'number', n: 260 },
  })
  await repo.confirmFactInDb({ tenantId: session.tenantId, actor: { type: 'USER', id: session.userId }, factId: nextFact.id })
  const blockedFact = await publishReleaseAction(page, 'en')
  expect(blockedFact.ok).toBe(false)
  if (blockedFact.ok || blockedFact.code !== 'validation_failed') throw new Error('expected superseded fact to block publish')
  expect(blockedFact.issues.some((m) => m.includes(factId))).toBe(true)

  const afterBlocked = await queryReleaseState(siteId)
  expect(afterBlocked.currentReleaseId).toBe(v2.releaseId)
  expect(afterBlocked.releases.filter((r) => r.status === 'LIVE').map((r) => r.id)).toEqual([v2.releaseId])

  // 为用例 2 准备一份绑定最新已确认事实的合法首页草稿
  const refreshedPage: PageData = {
    root: page.root,
    content: [
      {
        type: 'FactoryStats',
        props: { id: 'stats-1', title: 'Factory Scale', items: [{ label: 'Staff', value: { $fact: nextFact.id } }] },
      },
      ...page.content.slice(1),
    ],
  }
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`UPDATE page SET draft_data = $1::jsonb, draft_version = draft_version + 1 WHERE id = $2`, [
      JSON.stringify({ schemaVersion: 1, locales: { en: refreshedPage } }),
      pageId,
    ])
  })
  sharedValidPage = refreshedPage
}, 60_000)

it('2. 无 site.publish 权限的成员（SALES）调用 publishReleaseAction 返回 forbidden 且不动线上版本', async () => {
  const salesSession = await loginAs('p0-publish-sales@example.test')
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, 'Sales') ON CONFLICT (id) DO NOTHING`, [
      salesSession.userId,
      `${salesSession.userId}@example.test`,
    ])
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1, $2, 'SALES') ON CONFLICT (tenant_id, user_id) DO NOTHING`, [
      salesSession.tenantId,
      salesSession.userId,
    ])
  })

  if (!sharedValidPage) throw new Error('expected sharedValidPage from test 1')
  const res = await publishReleaseAction(sharedValidPage, 'en')
  expect(res.ok).toBe(false)
  if (res.ok) throw new Error('expected SALES publish to be forbidden')
  expect(res.code).toBe('forbidden')

  const state = await queryReleaseState(sharedSiteId)
  expect(state.currentReleaseId).toBe(sharedCurrentReleaseId)
}, 30_000)

it('3. 无站点或数据库不可用时，publishReleaseAction 返回 no_site 结构化结果', async () => {
  await loginAs('p0-publish-owner@example.test')
  getDb.mockRejectedValueOnce(new Error('db unavailable in offline demo'))
  const res = await publishReleaseAction(demoHomePage('en'), 'en')
  expect(res.ok).toBe(false)
  if (res.ok || res.code !== 'no_site') throw new Error('expected no_site result')
  expect(res.message.length).toBeGreaterThan(0)
}, 30_000)
