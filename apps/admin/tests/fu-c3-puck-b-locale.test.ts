// FU-C3-PUCK-B-LOCALE 验收：新语言首次保存必须带询盘入口；保存与建首页都核对 site.locales；
// 编辑锁等待超时（55P03）与首页唯一约束（23505）两个分支。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据与断言库状态用库所有者连接切到 app_platform（业务表强制行级安全）；被测函数只拿 t.db 或包装它的假 Db。
//
// 假设（规格没写死的地方）：
// - “询盘入口”= coreRegistry 里 inquiryEntry 为 true 的区块类型（InquiryForm、InquiryBar）；插槽里的也算；props.hidden === true 的不算。
// - 新语言首次保存缺询盘入口时，requiredBlockIds 传空数组也要被拒（约束来自区块类型，不依赖调用方传的 id）。
// - 被拒一律是 { ok: false, issues: 非空字符串数组 }，不带 conflict。
// - 55P03 的问题文本取编辑器文案 pageLocked（uiLocale 指定时用该语言）。
// - createHomeDraft 的 locale 不在 site.locales：AppError('validation_failed')；首页已存在：AppError('conflict')。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHomeDraft, loadHomeDraft, saveDraft, type SaveDraftResult } from '../src/server/pages.ts'

let t: TestDb

beforeAll(async () => {
  t = await createTestDb()
}, 120_000)

afterAll(async () => {
  await t?.close()
})

// ---------------------------------------------------------------- 造数据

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
  session: { tenantId: string; userId: string }
  siteId: string
}

async function seedTenant(locales: string[] = ['en', 'zh-CN']): Promise<Tenant> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Test Co', '测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `fuloc-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [userId, `boss-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    await q(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, $3, $4::text[])`, [siteId, tenantId, locales[0], locales])
  })
  return { tenantId, userId, session: { tenantId, userId }, siteId }
}

async function pageRow(pageId: string): Promise<Record<string, unknown> | undefined> {
  return asPlat(async (q) => (await q(`SELECT * FROM page WHERE id = $1`, [pageId]))[0])
}
async function pageVersions(pageId: string): Promise<Record<string, unknown>[]> {
  return asPlat((q) => q(`SELECT * FROM page_version WHERE page_id = $1 ORDER BY version`, [pageId]))
}
async function pagesOfTenant(tenantId: string): Promise<Record<string, unknown>[]> {
  return asPlat((q) => q(`SELECT * FROM page WHERE tenant_id = $1`, [tenantId]))
}
async function versionsOfTenant(tenantId: string): Promise<Record<string, unknown>[]> {
  return asPlat((q) => q(`SELECT * FROM page_version WHERE tenant_id = $1`, [tenantId]))
}

// ---------------------------------------------------------------- 页面数据

const defaults = (type: string): Record<string, unknown> => structuredClone(coreRegistry.get(type)!.defaults as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })
const pageOf = (...content: unknown[]): PageData => ({ root: { props: { title: 'Home' } }, content }) as unknown as PageData

const withForm = (headline = 'Hello') => pageOf(block('Hero', 'hero-1', { headline }), block('InquiryForm', 'form-1'))
const noInquiry = (headline = 'No inquiry') => pageOf(block('Hero', 'hero-1', { headline }), block('CtaBanner', 'cta-1'))

async function expectAppError(p: Promise<unknown>, code: string): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
}

function expectIssues(r: SaveDraftResult): string[] {
  const x = r as { ok: boolean; issues?: unknown; conflict?: unknown }
  expect(x.ok).toBe(false)
  expect(x.conflict).toBeUndefined()
  expect(Array.isArray(x.issues)).toBe(true)
  const issues = x.issues as unknown[]
  expect(issues.length).toBeGreaterThan(0)
  for (const i of issues) {
    expect(typeof i).toBe('string')
    expect((i as string).trim().length).toBeGreaterThan(0)
  }
  return issues as string[]
}

/** 建一个只有英文的首页，返回快照，便于断言“没写入” */
async function enHome(tn: Tenant, page: PageData = withForm('English')) {
  const { pageId } = await createHomeDraft(t.db, tn.session, tn.siteId, 'en', page)
  return { pageId, page }
}

async function expectUnchanged(pageId: string, doc: unknown, version = 1): Promise<void> {
  const row = await pageRow(pageId)
  expect(row!.draft_version).toBe(version)
  expect(row!.draft_data).toEqual(doc)
  expect(await pageVersions(pageId)).toHaveLength(version)
}

// ---------------------------------------------------------------- 1. saveDraft 核对 site.locales

describe('L1 saveDraft：语言必须在站点的 locales 里', () => {
  it('不在 site.locales 的语言（es）被拒：issues 非空，不写 page、不写 page_version、版本不变', async () => {
    const a = await seedTenant(['en', 'zh-CN'])
    const { pageId, page } = await enHome(a)
    // 内容合法且带询盘入口，只因语言不在站点里被拒
    const r = await saveDraft(t.db, a.session, { pageId, locale: 'es', baseVersion: 1, data: withForm('Hola'), requiredBlockIds: ['form-1'] })
    expectIssues(r)
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
    expect((await pageRow(pageId))!.draft_data).not.toHaveProperty('locales.es')
  })

  it('重放多次同一个越界语言的保存：每次都被拒，版本始终是 1', async () => {
    const a = await seedTenant(['en', 'zh-CN'])
    const { pageId, page } = await enHome(a)
    for (let i = 0; i < 3; i++) {
      expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'de', baseVersion: 1, data: withForm('Hallo'), requiredBlockIds: [] }))
    }
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('按“该页所属站点”的 locales 判断：站点为 [en, de] 时 de 可存、zh-CN 被拒', async () => {
    const a = await seedTenant(['en', 'de'])
    const { pageId, page } = await enHome(a)

    expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: withForm('中文'), requiredBlockIds: [] }))
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })

    const de = withForm('Hallo')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'de', baseVersion: 1, data: de, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: page, de } })
    expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1, 2])
  })

  it('在 locales 里的语言照常保存（已有语言 en 与新语言 zh-CN）', async () => {
    const a = await seedTenant(['en', 'zh-CN'])
    const { pageId } = await enHome(a)
    const en2 = withForm('English v2')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: en2, requiredBlockIds: ['form-1'] })).toEqual({ ok: true, draftVersion: 2 })
    const zh = withForm('中文')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 2, data: zh, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 3 })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: en2, 'zh-CN': zh } })
  })
})

// ---------------------------------------------------------------- 2. 新语言首次保存必须带询盘入口

describe('L2 saveDraft：新语言首次保存至少要有一个询盘入口', () => {
  it('新语言首次保存没有任何询盘入口区块：被拒（requiredBlockIds 为空也拒），不写入', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    for (const requiredBlockIds of [[], ['hero-1']]) {
      const r = await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: noInquiry('没有询盘'), requiredBlockIds })
      expectIssues(r)
    }
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
    const loaded = await loadHomeDraft(t.db, a.session, 'zh-CN')
    expect(loaded.status === 'ok' && loaded.page).toBeNull()
  })

  it('新语言首次保存只有隐藏的询盘入口（hidden: true）：被拒，不写入', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    const hidden = pageOf(block('Hero', 'hero-1'), block('InquiryForm', 'form-1', { hidden: true }), block('InquiryBar', 'bar-1', { hidden: true }))
    expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: hidden, requiredBlockIds: [] }))
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('新语言首次保存内容为空：被拒，不写入', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: pageOf(), requiredBlockIds: [] }))
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('新语言首次保存带 InquiryForm：成功', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    const zh = pageOf(block('Hero', 'hero-1', { headline: '中文' }), block('InquiryForm', 'zh-form'))
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: page, 'zh-CN': zh } })
    expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1, 2])
  })

  it('新语言首次保存只有 InquiryBar（另一种询盘入口类型）：成功', async () => {
    const a = await seedTenant()
    const { pageId } = await enHome(a)
    const zh = pageOf(block('Hero', 'hero-1'), block('InquiryBar', 'bar-1'))
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
  })

  it('询盘入口嵌在 Section 插槽里也算：成功', async () => {
    const a = await seedTenant()
    const { pageId } = await enHome(a)
    const zh = pageOf(block('Hero', 'hero-1'), block('Section', 'sec-1', { children: [block('InquiryForm', 'nested-form')] }))
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
    expect(((await pageRow(pageId))!.draft_data as { locales: Record<string, unknown> }).locales['zh-CN']).toEqual(zh)
  })

  it('插槽里的询盘入口被隐藏、外面也没有：被拒', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    const zh = pageOf(block('Hero', 'hero-1'), block('Section', 'sec-1', { children: [block('InquiryForm', 'nested-form', { hidden: true })] }))
    expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] }))
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('被拒后改正再存：成功，且只多一个版本；之后该语言按原有规则保存（必需区块不许删）', async () => {
    const a = await seedTenant()
    const { pageId } = await enHome(a)
    expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: noInquiry(), requiredBlockIds: [] }))
    const zh = withForm('中文 v2')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
    // 已有语言：删掉必需的询盘表单被拒
    expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 2, data: noInquiry(), requiredBlockIds: ['form-1'] }))
    // 已有语言：保留必需区块只改标题，照常保存
    const zh3 = withForm('中文 v3')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 2, data: zh3, requiredBlockIds: ['form-1'] })).toEqual({ ok: true, draftVersion: 3 })
    expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1, 2, 3])
  })
})

// ---------------------------------------------------------------- 3. createHomeDraft：locales 与唯一约束

describe('L3 createHomeDraft', () => {
  it('locale 不在 site.locales：抛 validation_failed，不写 page、不写 page_version', async () => {
    const a = await seedTenant(['en', 'zh-CN'])
    await expectAppError(createHomeDraft(t.db, a.session, a.siteId, 'es', withForm('Hola')), 'validation_failed')
    const b = await seedTenant(['en', 'de'])
    await expectAppError(createHomeDraft(t.db, b.session, b.siteId, 'zh-CN', withForm('中文')), 'validation_failed')
    expect(await pagesOfTenant(a.tenantId)).toHaveLength(0)
    expect(await versionsOfTenant(a.tenantId)).toHaveLength(0)
    expect(await pagesOfTenant(b.tenantId)).toHaveLength(0)
    expect(await versionsOfTenant(b.tenantId)).toHaveLength(0)
  })

  it('locale 在 site.locales（非默认语言 de）：可以建首页', async () => {
    const a = await seedTenant(['en', 'de'])
    const page = withForm('Hallo')
    const r = await createHomeDraft(t.db, a.session, a.siteId, 'de', page)
    expect(r).toEqual({ pageId: expect.any(String), draftVersion: 1 })
    expect((await pageRow(r.pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { de: page } })
  })

  it('同一站点已有首页（23505）：抛 AppError(conflict)，不新增行，原首页与版本不变', async () => {
    const a = await seedTenant()
    const first = withForm('First')
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', first)
    await expectAppError(createHomeDraft(t.db, a.session, a.siteId, 'en', withForm('Second')), 'conflict')
    await expectAppError(createHomeDraft(t.db, a.session, a.siteId, 'zh-CN', withForm('第二个')), 'conflict')
    const pages = await pagesOfTenant(a.tenantId)
    expect(pages).toHaveLength(1)
    expect(pages[0]!.id).toBe(pageId)
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: first } })
    expect(await versionsOfTenant(a.tenantId)).toHaveLength(1)
  })

  it('“用示例内容创建首页”重放多次只生效一次：第一次成功，其余都是 conflict', async () => {
    const a = await seedTenant()
    const page = withForm('Demo')
    const results: unknown[] = []
    for (let i = 0; i < 3; i++) {
      results.push(
        await createHomeDraft(t.db, a.session, a.siteId, 'en', page).then(
          (v) => v,
          (e: unknown) => e,
        ),
      )
    }
    expect(results[0]).toEqual({ pageId: expect.any(String), draftVersion: 1 })
    for (const e of results.slice(1)) {
      expect(e).toBeInstanceOf(AppError)
      expect((e as AppError).code).toBe('conflict')
    }
    expect(await pagesOfTenant(a.tenantId)).toHaveLength(1)
    expect(await versionsOfTenant(a.tenantId)).toHaveLength(1)
  })

  it('同时发出的两个建首页：恰好一个成功、一个 conflict', async () => {
    const a = await seedTenant()
    const settled = await Promise.allSettled([
      createHomeDraft(t.db, a.session, a.siteId, 'en', withForm('A')),
      createHomeDraft(t.db, a.session, a.siteId, 'en', withForm('B')),
    ])
    const ok = settled.filter((s) => s.status === 'fulfilled')
    const bad = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected')
    expect(ok).toHaveLength(1)
    expect(bad).toHaveLength(1)
    expect(bad[0]!.reason).toBeInstanceOf(AppError)
    expect((bad[0]!.reason as AppError).code).toBe('conflict')
    expect(await pagesOfTenant(a.tenantId)).toHaveLength(1)
    expect(await versionsOfTenant(a.tenantId)).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- 4. saveDraft 遇到 55P03

/** 包装真实 t.db：asTenant 内第 n 个（或首个匹配 match 的）query 抛出给定错误，其余照常转发给真实事务 */
function faultyDb(err: unknown, pick: { nth?: number; match?: RegExp } = { nth: 1 }): Db {
  const real = t.db
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop !== 'asTenant') {
        const v = Reflect.get(target, prop, receiver)
        return typeof v === 'function' ? v.bind(target) : v
      }
      return <T>(ctx: Parameters<Db['asTenant']>[0], fn: (tx: Tx) => Promise<T>) =>
        target.asTenant(ctx, (tx) => {
          let n = 0
          let fired = false
          const wrapped = new Proxy(tx, {
            get(tt, p, rr) {
              if (p === 'query') {
                return async (...args: unknown[]) => {
                  n++
                  const sql = String(args[0])
                  const hit = !fired && (pick.match ? pick.match.test(sql) : n === pick.nth)
                  if (hit) {
                    fired = true
                    throw err
                  }
                  return (tt.query as (...a: unknown[]) => unknown).apply(tt, args)
                }
              }
              const v = Reflect.get(tt, p, rr)
              return typeof v === 'function' ? v.bind(tt) : v
            },
          })
          return fn(wrapped)
        })
    },
  }) as Db
}

const lockErr = () => Object.assign(new Error('lock'), { code: '55P03' })

describe('L4 saveDraft：锁等待超时（55P03）', () => {
  it('读当前行时锁等待超时：返回 issues（编辑锁文案）而不是抛出，不写入', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    const r = await saveDraft(faultyDb(lockErr()), a.session, { pageId, locale: 'en', baseVersion: 1, data: withForm('Locked'), requiredBlockIds: ['form-1'] })
    const issues = expectIssues(r)
    expect(issues).toContain(MESSAGES['zh-CN'].editor.pageLocked)
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('uiLocale 为 en 时问题文本用英文文案', async () => {
    const a = await seedTenant()
    const { pageId } = await enHome(a)
    const r = await saveDraft(faultyDb(lockErr()), a.session, {
      pageId,
      locale: 'en',
      baseVersion: 1,
      data: withForm('Locked'),
      requiredBlockIds: ['form-1'],
      uiLocale: 'en',
    })
    expect(expectIssues(r)).toContain(MESSAGES.en.editor.pageLocked)
  })

  it('写版本记录时才锁等待超时：返回 issues，整笔回滚（page 的版本与内容都不变）', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    const r = await saveDraft(faultyDb(lockErr(), { match: /INSERT\s+INTO\s+page_version/i }), a.session, {
      pageId,
      locale: 'en',
      baseVersion: 1,
      data: withForm('Half written'),
      requiredBlockIds: ['form-1'],
    })
    expectIssues(r)
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
    // 锁释放后同一次保存可以成功
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: withForm('Half written'), requiredBlockIds: ['form-1'] })).toEqual({
      ok: true,
      draftVersion: 2,
    })
  })

  it('其他未知数据库错误仍然抛出（不被吞成 issues）', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    for (const code of ['XX000', '40P01', '23505']) {
      const err = Object.assign(new Error(`boom ${code}`), { code })
      await expect(
        saveDraft(faultyDb(err), a.session, { pageId, locale: 'en', baseVersion: 1, data: withForm('X'), requiredBlockIds: ['form-1'] }),
      ).rejects.toMatchObject({ code })
    }
    await expect(
      saveDraft(faultyDb(new Error('no code')), a.session, { pageId, locale: 'en', baseVersion: 1, data: withForm('X'), requiredBlockIds: ['form-1'] }),
    ).rejects.toThrow('no code')
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })
})

// ---------------------------------------------------------------- 5. 跨租户

describe('L5 跨租户', () => {
  it('租户 B 用 A 的 pageId 首次保存 A 站点里的新语言：not_found，A 的页面不变，B 下无行', async () => {
    const a = await seedTenant(['en', 'zh-CN'])
    const b = await seedTenant(['en', 'zh-CN'])
    const { pageId, page } = await enHome(a)
    await expectAppError(
      saveDraft(t.db, b.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: withForm('劫持'), requiredBlockIds: [] }),
      'not_found',
    )
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
    expect(await pagesOfTenant(b.tenantId)).toHaveLength(0)
    expect(await versionsOfTenant(b.tenantId)).toHaveLength(0)
  })

  it('B 的站点 locales 含 de、A 的不含：B 用 A 的 pageId 存 de 也写不进 A（不能借别的租户的站点语言绕过）', async () => {
    const a = await seedTenant(['en', 'zh-CN'])
    const b = await seedTenant(['en', 'de'])
    const { pageId, page } = await enHome(a)
    const r = await saveDraft(t.db, b.session, { pageId, locale: 'de', baseVersion: 1, data: withForm('Hallo'), requiredBlockIds: [] }).then(
      (v) => v,
      (e: unknown) => e,
    )
    expect((r as { ok?: unknown }).ok).not.toBe(true)
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('A 已有首页时 B 用 A 的 siteId 建首页：失败，两边都不多出页面；B 在自己站点建首页不受 A 影响', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const { pageId, page } = await enHome(a)
    await expect(createHomeDraft(t.db, b.session, a.siteId, 'en', withForm('Hijack'))).rejects.toThrow()
    expect(await pagesOfTenant(a.tenantId)).toHaveLength(1)
    expect(await pagesOfTenant(b.tenantId)).toHaveLength(0)
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })

    const own = await createHomeDraft(t.db, b.session, b.siteId, 'en', withForm('B home'))
    expect(own).toEqual({ pageId: expect.any(String), draftVersion: 1 })
    expect((await pageRow(own.pageId))!.tenant_id).toBe(b.tenantId)
  })
})
