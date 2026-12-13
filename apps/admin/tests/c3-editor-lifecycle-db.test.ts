// C3-EDITOR-LIFECYCLE 独立验收测试（J2-03，先锁测后实现）：
// 在真实 PGlite 数据库（全量迁移 + RLS + 触发器）上验收 C3-07 编辑锁、C3-08 版本差异与回滚、C3-10 多页管理与自动 301 重定向。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  acquireEditLock,
  createSitePage,
  deleteSitePage,
  describeVersionDiff,
  duplicateSitePage,
  getEditLockStatus,
  listSitePages,
  releaseEditLock,
  renameSitePageRoute,
  renewEditLock,
  restorePageVersion,
} from '../src/server/editor-lifecycle.ts'
import { createHomeDraft, saveDraft } from '../src/server/pages.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

async function asPlat<T>(fn: (q: Q) => Promise<T>): Promise<T> {
  let out: T | undefined
  await t.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    out = await fn(async (sql, params = []) => (await tx.query<Record<string, unknown>>(sql, params)).rows)
  })
  return out as T
}

interface Tenant {
  tenantId: string
  ownerId: string
  editorId: string
  viewerId: string
  siteId: string
  ownerSession: { tenantId: string; userId: string }
  editorSession: { tenantId: string; userId: string }
  viewerSession: { tenantId: string; userId: string }
}

async function seedTenant(locales: string[] = ['en', 'zh-CN']): Promise<Tenant> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const editorId = randomUUID()
  const viewerId = randomUUID()
  const siteId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Lifecycle Co', '生命周期测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `c3lc-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '张总')`, [ownerId, `owner-${tag}@example.com`])
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '李编辑')`, [editorId, `editor-${tag}@example.com`])
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '王只读')`, [viewerId, `viewer-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, ownerId])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'EDITOR')`, [tenantId, editorId])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'VIEWER')`, [tenantId, viewerId])
    await q(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, $3, $4::text[])`, [siteId, tenantId, locales[0] ?? 'en', locales])
  })
  return {
    tenantId,
    ownerId,
    editorId,
    viewerId,
    siteId,
    ownerSession: { tenantId, userId: ownerId },
    editorSession: { tenantId, userId: editorId },
    viewerSession: { tenantId, userId: viewerId },
  }
}

const defaults = (type: string): Record<string, unknown> => structuredClone((coreRegistry.get(type)?.defaults ?? {}) as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })
const makePage = (headline: string, extra: unknown[] = []): PageData =>
  ({
    root: { props: { title: headline } },
    content: [block('Hero', 'hero-1', { headline }), ...extra, block('InquiryForm', 'form-1')],
  }) as unknown as PageData

async function expectAppError(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

describe('C3-07: 编辑锁（acquire / renew / release / 过期接手 / 跨租户与只读拦截）', () => {
  it('同一页面同时只允许一人持锁，其他人看到持锁人姓名并只读；续期、释放与过期接手均正常', async () => {
    const tn = await seedTenant()
    const { pageId } = await createHomeDraft(t.db, tn.ownerSession, tn.siteId, 'en', makePage('Home v1'))

    // 张总拿到锁
    const lockA = await acquireEditLock(t.db, tn.ownerSession, pageId, 120)
    expect(lockA.acquired).toBe(true)
    expect(lockA.holderUserId).toBe(tn.ownerId)
    expect(lockA.holderName).toBe('张总')

    // 李编辑尝试拿锁：被拒且看到张总在编辑
    const lockB = await acquireEditLock(t.db, tn.editorSession, pageId, 120)
    expect(lockB.acquired).toBe(false)
    expect(lockB.holderUserId).toBe(tn.ownerId)
    expect(lockB.holderName).toBe('张总')

    // 状态查询区分本人与他人
    const statusForA = await getEditLockStatus(t.db, tn.ownerSession, pageId)
    expect(statusForA.locked && statusForA.heldByMe).toBe(true)
    const statusForB = await getEditLockStatus(t.db, tn.editorSession, pageId)
    expect(statusForB.locked && !statusForB.heldByMe && statusForB.holderName === '张总').toBe(true)

    // 心跳续期：仅持锁人成功
    expect((await renewEditLock(t.db, tn.ownerSession, pageId, 180)).renewed).toBe(true)
    expect((await renewEditLock(t.db, tn.editorSession, pageId, 180)).renewed).toBe(false)

    // VIEWER 不能拿编辑锁
    await expectAppError(acquireEditLock(t.db, tn.viewerSession, pageId, 120), 'forbidden')

    // 锁过期后，李编辑可原子接手
    await asPlat(async (q) => {
      await q(`UPDATE edit_lock SET acquired_at = now() - interval '10 minutes', expires_at = now() - interval '1 minute' WHERE page_id = $1`, [pageId])
    })
    const takeover = await acquireEditLock(t.db, tn.editorSession, pageId, 120)
    expect(takeover.acquired).toBe(true)
    expect(takeover.holderUserId).toBe(tn.editorId)

    // 释放锁后状态回到未锁
    await releaseEditLock(t.db, tn.editorSession, pageId)
    expect(await getEditLockStatus(t.db, tn.ownerSession, pageId)).toEqual({ locked: false })
  })

  it('跨租户无法查询或获取他人页面的编辑锁', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const { pageId } = await createHomeDraft(t.db, a.ownerSession, a.siteId, 'en', makePage('Tenant A'))
    await expectAppError(acquireEditLock(t.db, b.ownerSession, pageId, 120), 'not_found')
  })
})

describe('C3-08: 保存版本历史的人类可读差异与不可变回滚', () => {
  it('describeVersionDiff 用人话描述新增/删除/修改区块，restorePageVersion 另存为新版本并校验乐观锁与编辑锁', async () => {
    const tn = await seedTenant()
    const v1 = makePage('Original Title')
    const { pageId } = await createHomeDraft(t.db, tn.ownerSession, tn.siteId, 'en', v1)

    const v2 = makePage('Updated Title', [block('FeatureStrip', 'strip-new')])
    const saved = await saveDraft(t.db, tn.ownerSession, { pageId, locale: 'en', baseVersion: 1, data: v2, requiredBlockIds: ['form-1'] })
    expect(saved).toEqual({ ok: true, draftVersion: 2 })

    const diffZh = await describeVersionDiff(t.db, tn.ownerSession, pageId, 1, 2, 'en', 'zh-CN')
    expect(diffZh.addedBlocks).toContain('strip-new')
    expect(diffZh.changedBlocks).toContain('hero-1')
    expect(diffZh.summaryLines.length).toBeGreaterThanOrEqual(2)

    // 旧 baseVersion 回滚返回冲突，不写入
    const conflict = await restorePageVersion(t.db, tn.ownerSession, { pageId, targetVersion: 1, baseVersion: 1, uiLocale: 'zh-CN' })
    expect(conflict).toEqual({ ok: false, conflict: true, currentVersion: 2 })

    // 正常回滚 v1 -> 另存为第 3 版（不篡改 v1/v2），并写审计日志
    const restored = await restorePageVersion(t.db, tn.ownerSession, { pageId, targetVersion: 1, baseVersion: 2, uiLocale: 'zh-CN' })
    expect(restored).toEqual({ ok: true, draftVersion: 3, restoredFrom: 1 })

    const versions = await asPlat((q) => q(`SELECT version, data FROM page_version WHERE page_id = $1 ORDER BY version`, [pageId]))
    expect(versions.map((v) => v.version)).toEqual([1, 2, 3])
    expect(versions[2]?.data).toEqual(versions[0]?.data)

    const audits = await asPlat((q) => q(`SELECT action FROM audit_log WHERE tenant_id = $1 AND action = 'page.version_restored'`, [tn.tenantId]))
    expect(audits).toHaveLength(1)

    // 他人持锁时回滚被 55P03 拦下
    await acquireEditLock(t.db, tn.editorSession, pageId, 120)
    const locked = await restorePageVersion(t.db, tn.ownerSession, { pageId, targetVersion: 2, baseVersion: 3, uiLocale: 'zh-CN' })
    expect(locked.ok).toBe(false)
    if (!locked.ok && !('conflict' in locked)) {
      expect(locked.issues.length).toBeGreaterThan(0)
    }
  })
})

describe('C3-10: 多页管理（列表、新建、复制、改路由自动加 301、删除与首页保护）', () => {
  it('创建/列出/复制/改路由自动写入多语言 301 重定向并保护首页不被改路由或删除', async () => {
    const tn = await seedTenant(['en', 'zh-CN'])
    const { pageId: homeId } = await createHomeDraft(t.db, tn.ownerSession, tn.siteId, 'en', makePage('Home'))

    const about = await createSitePage(t.db, tn.ownerSession, {
      route: '/about',
      pageType: 'ABOUT',
      locale: 'en',
      title: 'About Us',
    })
    expect(about.route).toBe('/about')
    expect(about.draftVersion).toBe(1)

    const custom = await createSitePage(t.db, tn.ownerSession, {
      route: '/oem-solutions',
      pageType: 'CUSTOM',
      locale: 'en',
      title: 'OEM Solutions',
    })

    // 重复路由或保留前缀路由被拒
    await expectAppError(createSitePage(t.db, tn.ownerSession, { route: '/about', pageType: 'CUSTOM', locale: 'en', title: 'Dup' }), 'conflict')
    await expectAppError(createSitePage(t.db, tn.ownerSession, { route: '/cdn-cgi/evil', pageType: 'CUSTOM', locale: 'en', title: 'Bad' }), 'validation_failed')

    // 复制页面到新自定义路由
    const copy = await duplicateSitePage(t.db, tn.ownerSession, {
      sourcePageId: custom.pageId,
      newRoute: '/oem-copy',
      title: 'OEM Copy',
    })
    expect(copy.route).toBe('/oem-copy')

    // 列表：HOME 排第一，其余按路由排序
    const list = await listSitePages(t.db, tn.ownerSession)
    expect(list.map((p) => p.route)).toEqual(['/', '/about', '/oem-copy', '/oem-solutions'])

    // 改路由：/oem-solutions -> /factory-oem，自动给所有站点语言写入 301 redirect
    const renamed = await renameSitePageRoute(t.db, tn.ownerSession, {
      pageId: custom.pageId,
      newRoute: '/factory-oem',
      baseVersion: 1,
    })
    expect(renamed).toEqual({ ok: true, route: '/factory-oem', redirectsCreated: ['/en/oem-solutions', '/zh-CN/oem-solutions'] })

    const redirects = await asPlat((q) => q(`SELECT from_path, to_path, source, page_id FROM redirect WHERE site_id = $1 ORDER BY from_path`, [tn.siteId]))
    expect(redirects).toEqual([
      { from_path: '/en/oem-solutions', to_path: '/en/factory-oem', source: 'ROUTE_CHANGE', page_id: custom.pageId },
      { from_path: '/zh-CN/oem-solutions', to_path: '/zh-CN/factory-oem', source: 'ROUTE_CHANGE', page_id: custom.pageId },
    ])

    // 首页不能改路由、不能删除
    await expectAppError(renameSitePageRoute(t.db, tn.ownerSession, { pageId: homeId, newRoute: '/home-2', baseVersion: 1 }), 'validation_failed')
    await expectAppError(deleteSitePage(t.db, tn.ownerSession, { pageId: homeId }), 'validation_failed')

    // 删除复制页成功
    await deleteSitePage(t.db, tn.ownerSession, { pageId: copy.pageId })
    const listAfter = await listSitePages(t.db, tn.ownerSession)
    expect(listAfter.map((p) => p.route)).toEqual(['/', '/about', '/factory-oem'])
  })
})
