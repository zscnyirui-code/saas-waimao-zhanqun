// FU-C3-PUCK-B-LOCALE 独立验收测试（J2-03，先锁测后实现）：
// 1. 新语言首次保存必须包含至少一个可见的询盘入口（含嵌套插槽；隐藏区块或被隐藏容器包裹的询盘入口不算）；
// 2. saveDraft 与 createHomeDraft 均核对 site.locales，未启用的语言被拒且不写入；
// 3. 55P03（他人持有未过期 edit_lock）与 23505（重复创建 HOME 首页）分支有 PGlite 真实约束/触发器验收。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHomeDraft, loadHomeDraft, saveDraft } from '../src/server/pages.ts'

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
  userId: string
  secondUserId: string
  session: { tenantId: string; userId: string }
  secondSession: { tenantId: string; userId: string }
  siteId: string
}

async function seedTenant(locales: string[] = ['en', 'zh-CN']): Promise<Tenant> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const secondUserId = randomUUID()
  const siteId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Locale Co', '多语测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `c3l-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [userId, `boss-${tag}@example.com`])
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '同事')`, [secondUserId, `editor-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'EDITOR')`, [tenantId, secondUserId])
    await q(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, $3, $4::text[])`, [siteId, tenantId, locales[0] ?? 'en', locales])
  })
  return {
    tenantId,
    userId,
    secondUserId,
    session: { tenantId, userId },
    secondSession: { tenantId, userId: secondUserId },
    siteId,
  }
}

async function pageRow(pageId: string): Promise<Record<string, unknown> | undefined> {
  return asPlat(async (q) => (await q(`SELECT * FROM page WHERE id = $1`, [pageId]))[0])
}

async function pageVersions(pageId: string): Promise<Record<string, unknown>[]> {
  return asPlat((q) => q(`SELECT * FROM page_version WHERE page_id = $1 ORDER BY version`, [pageId]))
}

const defaults = (type: string): Record<string, unknown> => structuredClone((coreRegistry.get(type)?.defaults ?? {}) as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

const pageWithBlocks = (content: unknown[]): PageData => ({ root: { props: { title: 'Home' } }, content }) as unknown as PageData
const pageWithForm = (headline = 'Hello'): PageData => pageWithBlocks([block('Hero', 'hero-1', { headline }), block('InquiryForm', 'form-1')])
const pageWithBar = (headline = 'Hello'): PageData => pageWithBlocks([block('Hero', 'hero-1', { headline }), block('InquiryBar', 'bar-1')])
const pageWithoutInquiry = (headline = 'No inquiry'): PageData => pageWithBlocks([block('Hero', 'hero-1', { headline })])

async function expectAppError(p: Promise<unknown>, code: string): Promise<AppError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
  return err as AppError
}

describe('FU-C3-PUCK-B-LOCALE: 新语言首次保存必须包含可见询盘入口', () => {
  it('新语言首次保存缺少询盘入口：被拒且库不变', async () => {
    const tn = await seedTenant(['en', 'zh-CN'])
    const enPage = pageWithForm('English home')
    const { pageId } = await createHomeDraft(t.db, tn.session, tn.siteId, 'en', enPage)

    const res = await saveDraft(t.db, tn.session, {
      pageId,
      locale: 'zh-CN',
      baseVersion: 1,
      data: pageWithoutInquiry('中文首页无询盘'),
      requiredBlockIds: [],
      uiLocale: 'zh-CN',
    })
    expect(res.ok).toBe(false)
    if (res.ok || 'conflict' in res) return
    expect(res.issues.length).toBeGreaterThan(0)
    expect((await pageRow(pageId))?.draft_version).toBe(1)
    expect((await pageRow(pageId))?.draft_data).toEqual({ schemaVersion: 1, locales: { en: enPage } })
    expect(await pageVersions(pageId)).toHaveLength(1)
  })

  it('新语言首次保存只有被隐藏的询盘表单或藏在隐藏区段内的询盘条：均被拒且库不变', async () => {
    const tn = await seedTenant(['en', 'zh-CN'])
    const enPage = pageWithForm('English home')
    const { pageId } = await createHomeDraft(t.db, tn.session, tn.siteId, 'en', enPage)

    const hiddenForm = pageWithBlocks([block('Hero', 'hero-1'), block('InquiryForm', 'form-1', { hidden: true })])
    const hiddenSectionWithBar = pageWithBlocks([
      block('Hero', 'hero-1'),
      block('Section', 'sec-1', { hidden: true, children: [block('InquiryBar', 'bar-1')] }),
    ])

    for (const data of [hiddenForm, hiddenSectionWithBar]) {
      const res = await saveDraft(t.db, tn.session, {
        pageId,
        locale: 'zh-CN',
        baseVersion: 1,
        data,
        requiredBlockIds: [],
        uiLocale: 'en',
      })
      expect(res.ok).toBe(false)
      if (!res.ok && !('conflict' in res)) {
        expect(res.issues.length).toBeGreaterThan(0)
      }
    }
    expect((await pageRow(pageId))?.draft_version).toBe(1)
    expect(await pageVersions(pageId)).toHaveLength(1)
  })

  it('新语言首次保存带可见 InquiryBar 或可见 Section 内嵌套的 InquiryForm：保存成功并保留原有语言', async () => {
    const tn = await seedTenant(['en', 'zh-CN', 'es'])
    const enPage = pageWithForm('English home')
    const { pageId } = await createHomeDraft(t.db, tn.session, tn.siteId, 'en', enPage)

    const zhBar = pageWithBar('中文询盘条')
    const r1 = await saveDraft(t.db, tn.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zhBar, requiredBlockIds: [] })
    expect(r1).toEqual({ ok: true, draftVersion: 2 })

    const esNested = pageWithBlocks([
      block('Hero', 'hero-es', { headline: 'Inicio' }),
      block('Section', 'sec-es', { children: [block('InquiryForm', 'form-es')] }),
    ])
    const r2 = await saveDraft(t.db, tn.session, { pageId, locale: 'es', baseVersion: 2, data: esNested, requiredBlockIds: [] })
    expect(r2).toEqual({ ok: true, draftVersion: 3 })

    const loaded = await loadHomeDraft(t.db, tn.session, 'es')
    expect(loaded.status).toBe('ok')
    if (loaded.status === 'ok') {
      expect(loaded.draftVersion).toBe(3)
      expect(loaded.page).toEqual(esNested)
    }
  })

  it('已有语言原来有可见询盘入口：即使 requiredBlockIds 传空，删掉全部询盘入口也会被拒', async () => {
    const tn = await seedTenant(['en', 'zh-CN'])
    const enPage = pageWithForm('English home')
    const { pageId } = await createHomeDraft(t.db, tn.session, tn.siteId, 'en', enPage)

    const res = await saveDraft(t.db, tn.session, {
      pageId,
      locale: 'en',
      baseVersion: 1,
      data: pageWithoutInquiry('Removed inquiry'),
      requiredBlockIds: [],
    })
    expect(res.ok).toBe(false)
    expect((await pageRow(pageId))?.draft_version).toBe(1)
  })
})

describe('FU-C3-PUCK-B-LOCALE: 核对 site.locales', () => {
  it('saveDraft 保存不在 site.locales 的语言：被拒、issues 含该语言码且不写入', async () => {
    const tn = await seedTenant(['en', 'zh-CN'])
    const enPage = pageWithForm('English home')
    const { pageId } = await createHomeDraft(t.db, tn.session, tn.siteId, 'en', enPage)

    const res = await saveDraft(t.db, tn.session, {
      pageId,
      locale: 'fr',
      baseVersion: 1,
      data: pageWithForm('Bonjour'),
      requiredBlockIds: [],
      uiLocale: 'zh-CN',
    })
    expect(res.ok).toBe(false)
    if (res.ok || 'conflict' in res) return
    expect(res.issues.join('\n')).toContain('fr')
    expect((await pageRow(pageId))?.draft_version).toBe(1)
    expect((await pageRow(pageId))?.draft_data).toEqual({ schemaVersion: 1, locales: { en: enPage } })
  })

  it('createHomeDraft 使用不在 site.locales 的语言：抛 validation_failed 且不创建页面', async () => {
    const tn = await seedTenant(['en'])
    const err = await expectAppError(createHomeDraft(t.db, tn.session, tn.siteId, 'zh-CN', pageWithForm('中文')), 'validation_failed')
    expect(err.message).toContain('zh-CN')
    expect(await asPlat((q) => q(`SELECT 1 FROM page WHERE tenant_id = $1`, [tn.tenantId]))).toHaveLength(0)
  })
})

describe('FU-C3-PUCK-B-LOCALE: 55P03 编辑锁与 23505 唯一约束分支', () => {
  it('55P03：他人持有未过期 edit_lock 时保存被拒并返回锁提示，持锁本人或锁过期后可正常保存', async () => {
    const tn = await seedTenant(['en', 'zh-CN'])
    const enPage = pageWithForm('Locked test')
    const { pageId } = await createHomeDraft(t.db, tn.session, tn.siteId, 'en', enPage)

    // 同租户另一位成员（secondSession）拿到未过期编辑锁
    await t.db.asTenant({ tenantId: tn.tenantId, userId: tn.secondUserId, actor: 'MEMBER' }, async (tx) => {
      await tx.query(
        `INSERT INTO edit_lock (tenant_id, page_id, holder_user_id, expires_at)
         VALUES ($1, $2, $3, now() + interval '10 minutes')`,
        [tn.tenantId, pageId, tn.secondUserId],
      )
    })

    // 老板尝试保存：触发 trg_page_guard 的 55P03，转为友好 issues 且库不变
    const blocked = await saveDraft(t.db, tn.session, {
      pageId,
      locale: 'en',
      baseVersion: 1,
      data: pageWithForm('Blocked edit'),
      requiredBlockIds: ['form-1'],
      uiLocale: 'zh-CN',
    })
    expect(blocked).toEqual({ ok: false, issues: [MESSAGES['zh-CN'].editor.pageLocked] })
    expect((await pageRow(pageId))?.draft_version).toBe(1)
    expect(await pageVersions(pageId)).toHaveLength(1)

    // 持锁人自己保存：允许
    const byHolder = await saveDraft(t.db, tn.secondSession, {
      pageId,
      locale: 'en',
      baseVersion: 1,
      data: pageWithForm('Holder edit'),
      requiredBlockIds: ['form-1'],
    })
    expect(byHolder).toEqual({ ok: true, draftVersion: 2 })

    // 锁过期后，原用户再次保存：允许
    await asPlat(async (q) => {
      await q(`UPDATE edit_lock SET acquired_at = now() - interval '20 minutes', expires_at = now() - interval '1 minute' WHERE page_id = $1`, [pageId])
    })
    const afterExpiry = await saveDraft(t.db, tn.session, {
      pageId,
      locale: 'en',
      baseVersion: 2,
      data: pageWithForm('After expiry'),
      requiredBlockIds: ['form-1'],
    })
    expect(afterExpiry).toEqual({ ok: true, draftVersion: 3 })
  })

  it('23505：同一站点重复调用 createHomeDraft 触发唯一约束并映射为 AppError(conflict)，原首页不变', async () => {
    const tn = await seedTenant(['en', 'zh-CN'])
    const first = await createHomeDraft(t.db, tn.session, tn.siteId, 'en', pageWithForm('Original'))

    const err = await expectAppError(createHomeDraft(t.db, tn.session, tn.siteId, 'en', pageWithForm('Duplicate')), 'conflict')
    expect(err.message).toContain(MESSAGES['zh-CN'].editor.homeExists)

    const row = await pageRow(first.pageId)
    expect(row?.draft_version).toBe(1)
    expect(await pageVersions(first.pageId)).toHaveLength(1)
  })
})
