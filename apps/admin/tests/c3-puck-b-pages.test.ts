// C3-PUCK-B 验收（规格 docs/engineering/c3-puck-b-spec.md 第 A 节）：页面草稿入库、事实绑定扫描与事实值、乐观并发、跨租户。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据与断言库状态用库所有者连接切到 app_platform（业务表强制行级安全，库所有者看不到行）；被测函数只拿 t.db。
//
// 假设（规格没写死的地方）：
// - factValues 是 Record<factId, string>（与 C3-PUCK 的 buildPuckConfig({ factValues }) 一致）。
// - 库里的事实值是带类型标签的形状（0340 迁移：{t:'number',n,unit}、{t:'range',min,max,unit}、{t:'list',items}）；
//   规格写的 value.list 在库里是 value.items。展示文字：text 原样；number 为 n 加可选空格加 unit；range 为 min、连字符或短横、max；
//   list 用逗号连接各项。这几种都不应输出 JSON（不含花括号）。
// - factBindings 只断言内容区顶层区块（不在插槽里）上的引用；按 { blockId, propKey, factId } 的集合比较，不要求顺序。
// - 事实 id 一律用小写 uuid。
// - saveDraft 的 issues 是非空字符串数组；冲突返回 { ok: false, conflict: true, currentVersion }。
// - 新语言（库里原来没有这门语言）第一次保存：旧数据为空，没有绑定可比，应当成功。
// - createHomeDraft 用别的租户的 siteId：规格未定错误码，只断言失败且不写入。
// - “捕获触发器的版本冲突错误转成 conflict”无法在单连接 PGlite 上不改实现地制造，这里只覆盖顺序与 Promise.all 并发两种情形。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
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

// ---------------------------------------------------------------- 造数据

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>

/** 以 app_platform 身份在一个事务里执行 */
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
  siteId: string | null
}

async function seedTenant(opts: { site?: boolean } = {}): Promise<Tenant> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = opts.site === false ? null : randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Test Co', '测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `c3b-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [userId, `boss-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    if (siteId) await q(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'])`, [siteId, tenantId])
  })
  return { tenantId, userId, session: { tenantId, userId }, siteId }
}

let attrSeq = 0
async function seedFact(tn: Tenant, value: Record<string, unknown>, status: 'CONFIRMED' | 'DRAFT' = 'CONFIRMED'): Promise<string> {
  const id = randomUUID()
  const key = `c3b_attr_${++attrSeq}`
  // 只有人能确认事实（0340 触发器）：以该租户所有者本人的成员会话写入，确认人就是他自己
  await t.db.asTenant({ tenantId: tn.tenantId, userId: tn.userId, actor: 'MEMBER' }, async (tx) => {
    if (status === 'CONFIRMED') {
      await tx.query(
        `INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin, status, confirmed_by, confirmed_at)
         VALUES ($1, $2, 'COMPANY', $3, $4::jsonb, 'OWNER_INPUT', 'CONFIRMED', $5, now())`,
        [id, tn.tenantId, key, JSON.stringify(value), tn.userId],
      )
    } else {
      await tx.query(
        `INSERT INTO fact (id, tenant_id, subject_type, attribute_key, value, origin) VALUES ($1, $2, 'COMPANY', $3, $4::jsonb, 'OWNER_INPUT')`,
        [id, tn.tenantId, key, JSON.stringify(value)],
      )
    }
  })
  return id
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

// ---------------------------------------------------------------- 页面数据

const defaults = (type: string): Record<string, unknown> => structuredClone(coreRegistry.get(type)!.defaults as Record<string, unknown>)
const block = (type: string, id: string, extra: Record<string, unknown> = {}) => ({ type, props: { ...defaults(type), ...extra, id } })

/**
 * 主视觉 + 工厂数字（事实引用嵌在 items 数组的对象里）+ 卖点条（事实引用在 items[1].text）+ 询价表单（必需区块）。
 * stats 里的事实按顺序放进 FactoryStats，strip 的放进 FeatureStrip。
 */
function factPage(stats: string[], strip?: string): PageData {
  return {
    root: { props: { title: 'Home' } },
    content: [
      block('Hero', 'hero-1', { headline: 'Pumps made in Vietnam' }),
      block('FactoryStats', 'stats-1', {
        title: 'Factory in numbers',
        items: stats.map((f, i) => ({ label: `Item ${i + 1}`, value: { $fact: f } })),
      }),
      block('FeatureStrip', 'strip-1', {
        items: [
          { icon: 'factory', title: 'Own factory' },
          strip ? { icon: 'truck', title: 'Delivery', text: { $fact: strip } } : { icon: 'truck', title: 'Delivery', text: 'Fast' },
        ],
      }),
      block('InquiryForm', 'form-1'),
    ],
  } as unknown as PageData
}

function plainPage(headline = 'Hello'): PageData {
  return {
    root: { props: { title: 'Home' } },
    content: [block('Hero', 'hero-1', { headline }), block('InquiryForm', 'form-1')],
  } as unknown as PageData
}

const REQUIRED = ['form-1']

async function expectAppError(p: Promise<unknown>, code: string): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
}

const sortBindings = (b: { blockId: string; propKey: string; factId: string }[]) =>
  [...b].sort((x, y) => `${x.blockId}|${x.propKey}|${x.factId}`.localeCompare(`${y.blockId}|${y.propKey}|${y.factId}`))

// ---------------------------------------------------------------- 1. loadHomeDraft

describe('A1 loadHomeDraft', () => {
  it('租户没有站点：no_site', async () => {
    const a = await seedTenant({ site: false })
    expect(await loadHomeDraft(t.db, a.session, 'en')).toEqual({ status: 'no_site' })
  })

  it('有站点没有首页：no_page，带本租户的 siteId', async () => {
    const a = await seedTenant()
    expect(await loadHomeDraft(t.db, a.session, 'en')).toEqual({ status: 'no_page', siteId: a.siteId })
  })

  it('有首页：ok，返回 pageId、siteId、路由 /、版本号与该语言的页面', async () => {
    const a = await seedTenant()
    const page = plainPage('Welcome')
    const created = await createHomeDraft(t.db, a.session, a.siteId!, 'en', page)
    const r = await loadHomeDraft(t.db, a.session, 'en')
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    expect(r.pageId).toBe(created.pageId)
    expect(r.siteId).toBe(a.siteId)
    expect(r.route).toBe('/')
    expect(r.draftVersion).toBe(1)
    expect(r.page).toEqual(page)
    expect(r.factBindings).toEqual([])
    expect(r.factValues).toEqual({})
  })

  it('有首页但没有这门语言：ok，page 为 null，绑定与事实值为空', async () => {
    const a = await seedTenant()
    const f = await seedFact(a, { t: 'text', text: 'ISO 9001' })
    const created = await createHomeDraft(t.db, a.session, a.siteId!, 'en', factPage([f]))
    const r = await loadHomeDraft(t.db, a.session, 'zh-CN')
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    expect(r.pageId).toBe(created.pageId)
    expect(r.draftVersion).toBe(1)
    expect(r.page).toBeNull()
    expect(r.factBindings).toEqual([])
    expect(r.factValues).toEqual({})
  })

  it('factBindings：收集嵌在数组和对象里的引用，propKey 是区块的顶层属性名', async () => {
    const a = await seedTenant()
    const f1 = await seedFact(a, { t: 'number', n: 5000, unit: 'pcs' })
    const f2 = await seedFact(a, { t: 'text', text: 'Since 2008' })
    const f3 = await seedFact(a, { t: 'text', text: '7 days delivery' })
    await createHomeDraft(t.db, a.session, a.siteId!, 'en', factPage([f1, f2], f3))
    const r = await loadHomeDraft(t.db, a.session, 'en')
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    expect(sortBindings(r.factBindings)).toEqual(
      sortBindings([
        { blockId: 'stats-1', propKey: 'items', factId: f1 },
        { blockId: 'stats-1', propKey: 'items', factId: f2 },
        { blockId: 'strip-1', propKey: 'items', factId: f3 },
      ]),
    )
  })

  it('factValues：只含本租户已确认的事实；各种值形状转成展示文字；草稿、别的租户、不存在的事实不出现', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const fText = await seedFact(a, { t: 'text', text: 'Own factory since 2008' })
    const fNum = await seedFact(a, { t: 'number', n: 5000, unit: 'pcs' })
    const fNumBare = await seedFact(a, { t: 'number', n: 120 })
    const fRange = await seedFact(a, { t: 'range', min: 7, max: 15, unit: 'days' })
    const fList = await seedFact(a, { t: 'list', items: ['EU', 'US'] })
    const fDraft = await seedFact(a, { t: 'text', text: 'not confirmed yet' }, 'DRAFT')
    const fOther = await seedFact(b, { t: 'text', text: 'tenant B secret' })
    const fMissing = randomUUID()
    await createHomeDraft(t.db, a.session, a.siteId!, 'en', factPage([fText, fNum, fNumBare, fRange, fList, fDraft], fOther))
    // FactoryStats 最多 6 项：不存在的事实放到第二个区块里，用另一个页面单独验证
    const r = await loadHomeDraft(t.db, a.session, 'en')
    expect(r.status).toBe('ok')
    if (r.status !== 'ok') return
    expect(Object.keys(r.factValues).sort()).toEqual([fText, fNum, fNumBare, fRange, fList].sort())
    expect(r.factValues[fText]).toBe('Own factory since 2008')
    expect(r.factValues[fNum]).toMatch(/^5000 ?pcs$/)
    expect(r.factValues[fNumBare]).toBe('120')
    expect(r.factValues[fRange]).toMatch(/7\s*[–-]\s*15/)
    expect(r.factValues[fRange]).not.toContain('{')
    expect(r.factValues[fList]).toMatch(/EU\s*,\s*US/)
    expect(r.factValues[fList]).not.toContain('{')
    expect(JSON.stringify(r.factValues)).not.toContain('tenant B secret')
    expect(JSON.stringify(r.factValues)).not.toContain('not confirmed yet')
    // 绑定仍然要列出（绑定来自页面本身，与事实是否确认无关）
    expect(r.factBindings.map((x) => x.factId).sort()).toEqual([fText, fNum, fNumBare, fRange, fList, fDraft, fOther].sort())

    // 不存在的事实
    const c = await seedTenant()
    const fc = await seedFact(c, { t: 'text', text: 'present' })
    await createHomeDraft(t.db, c.session, c.siteId!, 'en', factPage([fc, fMissing]))
    const rc = await loadHomeDraft(t.db, c.session, 'en')
    expect(rc.status).toBe('ok')
    if (rc.status !== 'ok') return
    expect(rc.factValues).toEqual({ [fc]: 'present' })
  })
})

// ---------------------------------------------------------------- 2. createHomeDraft

describe('A2 createHomeDraft', () => {
  it('插入首页（路由 /、版本 1、文档骨架）和第 1 版 page_version（USER、作者是当前用户）', async () => {
    const a = await seedTenant()
    const page = plainPage('First')
    const r = await createHomeDraft(t.db, a.session, a.siteId!, 'en', page)
    expect(r).toEqual({ pageId: expect.any(String), draftVersion: 1 })

    const row = await pageRow(r.pageId)
    expect(row).toBeDefined()
    expect(row!.tenant_id).toBe(a.tenantId)
    expect(row!.site_id).toBe(a.siteId)
    expect(row!.route).toBe('/')
    expect(row!.page_type).toBe('HOME')
    expect(row!.draft_version).toBe(1)
    expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: page } })

    const versions = await pageVersions(r.pageId)
    expect(versions).toHaveLength(1)
    expect(versions[0]!.version).toBe(1)
    expect(versions[0]!.author_type).toBe('USER')
    expect(versions[0]!.author_id).toBe(a.userId)
    expect(versions[0]!.tenant_id).toBe(a.tenantId)
    expect(versions[0]!.data).toEqual({ schemaVersion: 1, locales: { en: page } })
  })

  it('页面数据不合法：抛 validation_failed，不写 page 也不写 page_version', async () => {
    const a = await seedTenant()
    const bad = { root: { props: { title: 'Home' } }, content: [{ type: 'NoSuchBlock', props: { id: 'x-1' } }] } as unknown as PageData
    await expectAppError(createHomeDraft(t.db, a.session, a.siteId!, 'en', bad), 'validation_failed')
    const tooLong = plainPage('x'.repeat(500))
    await expectAppError(createHomeDraft(t.db, a.session, a.siteId!, 'en', tooLong), 'validation_failed')
    expect(await pagesOfTenant(a.tenantId)).toHaveLength(0)
    expect(await asPlat((q) => q(`SELECT 1 FROM page_version WHERE tenant_id = $1`, [a.tenantId]))).toHaveLength(0)
  })

  it('用别的租户的 siteId 建首页：失败，两边都不多出页面', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    await expect(createHomeDraft(t.db, b.session, a.siteId!, 'en', plainPage())).rejects.toThrow()
    expect(await pagesOfTenant(a.tenantId)).toHaveLength(0)
    expect(await pagesOfTenant(b.tenantId)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- 3. saveDraft

describe('A3 saveDraft', () => {
  async function homeWith(page: PageData, locale: 'en' | 'zh-CN' = 'en') {
    const a = await seedTenant()
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId!, locale, page)
    return { a, pageId }
  }

  it('成功：版本加一、写入该语言、page_version 增一行（整份文档、USER、作者）', async () => {
    const { a, pageId } = await homeWith(plainPage('Old'))
    const next = plainPage('New headline')
    const r = await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: next, requiredBlockIds: REQUIRED })
    expect(r).toEqual({ ok: true, draftVersion: 2 })

    const row = await pageRow(pageId)
    expect(row!.draft_version).toBe(2)
    expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: next } })

    const versions = await pageVersions(pageId)
    expect(versions.map((v) => v.version)).toEqual([1, 2])
    expect(versions[1]!.author_type).toBe('USER')
    expect(versions[1]!.author_id).toBe(a.userId)
    expect(versions[1]!.data).toEqual({ schemaVersion: 1, locales: { en: next } })

    const loaded = await loadHomeDraft(t.db, a.session, 'en')
    expect(loaded.status === 'ok' && loaded.draftVersion).toBe(2)
    expect(loaded.status === 'ok' && loaded.page).toEqual(next)
  })

  it('保存另一门语言：保留已有语言，page_version 存的是含两门语言的整份文档', async () => {
    const enPage = plainPage('English')
    const { a, pageId } = await homeWith(enPage)
    const zh = plainPage('中文标题')
    const r = await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: REQUIRED })
    expect(r).toEqual({ ok: true, draftVersion: 2 })
    const doc = { schemaVersion: 1, locales: { en: enPage, 'zh-CN': zh } }
    expect((await pageRow(pageId))!.draft_data).toEqual(doc)
    const versions = await pageVersions(pageId)
    expect(versions).toHaveLength(2)
    expect(versions[1]!.data).toEqual(doc)

    // 再改英文，中文还在
    const en2 = plainPage('English v3')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 2, data: en2, requiredBlockIds: REQUIRED })).toEqual({
      ok: true,
      draftVersion: 3,
    })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: en2, 'zh-CN': zh } })
  })

  it('baseVersion 与库里不符：返回 conflict 与当前版本，不写入', async () => {
    const original = plainPage('Original')
    const { a, pageId } = await homeWith(original)
    for (const baseVersion of [0, 2, 7]) {
      const r = await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion, data: plainPage('Stale'), requiredBlockIds: REQUIRED })
      expect(r).toEqual({ ok: false, conflict: true, currentVersion: 1 })
    }
    const row = await pageRow(pageId)
    expect(row!.draft_version).toBe(1)
    expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: original } })
    expect(await pageVersions(pageId)).toHaveLength(1)
  })

  it('数据不合法：返回 issues，不写入', async () => {
    const original = plainPage('Original')
    const { a, pageId } = await homeWith(original)
    const bads: unknown[] = [
      null,
      'not an object',
      { root: { props: { title: 'Home' } }, content: [{ type: 'NoSuchBlock', props: { id: 'x-1' } }, block('InquiryForm', 'form-1')] },
      plainPage('x'.repeat(500)),
    ]
    for (const data of bads) {
      const r = (await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data, requiredBlockIds: REQUIRED })) as {
        ok: boolean
        issues?: unknown
        conflict?: unknown
      }
      expect(r.ok).toBe(false)
      expect(r.conflict).toBeUndefined()
      expect(Array.isArray(r.issues)).toBe(true)
      expect((r.issues as unknown[]).length).toBeGreaterThan(0)
      for (const i of r.issues as unknown[]) expect(typeof i).toBe('string')
    }
    const row = await pageRow(pageId)
    expect(row!.draft_version).toBe(1)
    expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: original } })
    expect(await pageVersions(pageId)).toHaveLength(1)
  })

  it('改事实绑定被拒（换成另一条事实、或换成手写文字），按库里的旧数据判断，不写入', async () => {
    const a = await seedTenant()
    const f1 = await seedFact(a, { t: 'number', n: 5000, unit: 'pcs' })
    const f2 = await seedFact(a, { t: 'text', text: 'Since 2008' })
    const fOther = await seedFact(a, { t: 'number', n: 1, unit: 'pcs' })
    const original = factPage([f1], f2)
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId!, 'en', original)

    const swapped = factPage([fOther], f2)
    const handWritten = factPage([f1]) // strip-1 的 items[1].text 从事实换成了手写的 'Fast'
    for (const data of [swapped, handWritten]) {
      const r = (await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data, requiredBlockIds: REQUIRED })) as {
        ok: boolean
        issues?: string[]
      }
      expect(r.ok).toBe(false)
      expect(r.issues?.length).toBeGreaterThan(0)
      expect(r.issues!.join('\n')).toMatch(/fact/i)
    }
    const row = await pageRow(pageId)
    expect(row!.draft_version).toBe(1)
    expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: original } })
    expect(await pageVersions(pageId)).toHaveLength(1)

    // 绑定不变、只改别的字段：可以保存
    const ok = factPage([f1], f2) as unknown as { content: { props: Record<string, unknown> }[] }
    ok.content[0]!.props.headline = 'Changed headline'
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: ok, requiredBlockIds: REQUIRED })).toEqual({
      ok: true,
      draftVersion: 2,
    })
  })

  it('删除或隐藏必需区块被拒，不写入', async () => {
    const original = plainPage('Original')
    const { a, pageId } = await homeWith(original)
    const removed = { root: { props: { title: 'Home' } }, content: [block('Hero', 'hero-1', { headline: 'No form' })] }
    const hidden = { root: { props: { title: 'Home' } }, content: [block('Hero', 'hero-1'), block('InquiryForm', 'form-1', { hidden: true })] }
    for (const data of [removed, hidden]) {
      const r = (await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data, requiredBlockIds: REQUIRED })) as {
        ok: boolean
        issues?: string[]
      }
      expect(r.ok).toBe(false)
      expect(r.issues?.length).toBeGreaterThan(0)
      expect(r.issues!.join('\n')).toContain('form-1')
    }
    const row = await pageRow(pageId)
    expect(row!.draft_version).toBe(1)
    expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: original } })
    expect(await pageVersions(pageId)).toHaveLength(1)
  })

  it('两个请求基于同一版先后保存：先到的成功，后到的 conflict，库里是先到的内容', async () => {
    const { a, pageId } = await homeWith(plainPage('Base'))
    const first = plainPage('From tab one')
    const second = plainPage('From tab two')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: first, requiredBlockIds: REQUIRED })).toEqual({
      ok: true,
      draftVersion: 2,
    })
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: second, requiredBlockIds: REQUIRED })).toEqual({
      ok: false,
      conflict: true,
      currentVersion: 2,
    })
    const row = await pageRow(pageId)
    expect(row!.draft_version).toBe(2)
    expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: first } })
    expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1, 2])
  })

  it('同一次保存重放多次只生效一次；同时发出的两个保存只有一个成功', async () => {
    const { a, pageId } = await homeWith(plainPage('Base'))
    const input = { pageId, locale: 'en' as const, baseVersion: 1, data: plainPage('Replayed'), requiredBlockIds: REQUIRED }
    const results = [] as unknown[]
    for (let i = 0; i < 3; i++) results.push(await saveDraft(t.db, a.session, input))
    expect(results[0]).toEqual({ ok: true, draftVersion: 2 })
    expect(results[1]).toEqual({ ok: false, conflict: true, currentVersion: 2 })
    expect(results[2]).toEqual({ ok: false, conflict: true, currentVersion: 2 })
    expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1, 2])

    const both = await Promise.all([
      saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 2, data: plainPage('Parallel A'), requiredBlockIds: REQUIRED }),
      saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 2, data: plainPage('Parallel B'), requiredBlockIds: REQUIRED }),
    ])
    const oks = both.filter((r) => (r as { ok: boolean }).ok)
    const conflicts = both.filter((r) => (r as { conflict?: boolean }).conflict === true)
    expect(oks).toEqual([{ ok: true, draftVersion: 3 }])
    expect(conflicts).toEqual([{ ok: false, conflict: true, currentVersion: 3 }])
    expect((await pageRow(pageId))!.draft_version).toBe(3)
    expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1, 2, 3])
  })
})

// ---------------------------------------------------------------- 4. 跨租户

describe('A4 跨租户', () => {
  it('租户 B 用 A 的 pageId 保存：not_found，A 的页面与版本不变', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const original = plainPage('A only')
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId!, 'en', original)
    for (const baseVersion of [1, 2]) {
      await expectAppError(
        saveDraft(t.db, b.session, { pageId, locale: 'en', baseVersion, data: plainPage('Hijacked'), requiredBlockIds: REQUIRED }),
        'not_found',
      )
    }
    const row = await pageRow(pageId)
    expect(row!.tenant_id).toBe(a.tenantId)
    expect(row!.draft_version).toBe(1)
    expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: original } })
    expect(await pageVersions(pageId)).toHaveLength(1)
    expect(await asPlat((q) => q(`SELECT 1 FROM page_version WHERE tenant_id = $1`, [b.tenantId]))).toHaveLength(0)
  })

  it('不存在的 pageId：not_found', async () => {
    const a = await seedTenant()
    await expectAppError(
      saveDraft(t.db, a.session, { pageId: randomUUID(), locale: 'en', baseVersion: 1, data: plainPage(), requiredBlockIds: REQUIRED }),
      'not_found',
    )
  })

  it('loadHomeDraft 只看到自己租户的站点与页面', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const noSite = await seedTenant({ site: false })
    const fa = await seedFact(a, { t: 'text', text: 'A fact' })
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId!, 'en', factPage([fa]))

    expect(await loadHomeDraft(t.db, b.session, 'en')).toEqual({ status: 'no_page', siteId: b.siteId })
    expect(await loadHomeDraft(t.db, noSite.session, 'en')).toEqual({ status: 'no_site' })

    // B 建自己的首页后，看到的是自己的，不是 A 的；B 的页面里引用 A 的事实也拿不到值
    const { pageId: pageB } = await createHomeDraft(t.db, b.session, b.siteId!, 'en', factPage([fa]))
    const rb = await loadHomeDraft(t.db, b.session, 'en')
    expect(rb.status).toBe('ok')
    if (rb.status !== 'ok') return
    expect(rb.pageId).toBe(pageB)
    expect(rb.pageId).not.toBe(pageId)
    expect(rb.siteId).toBe(b.siteId)
    expect(rb.factValues).toEqual({})

    const ra = await loadHomeDraft(t.db, a.session, 'en')
    expect(ra.status === 'ok' && ra.pageId).toBe(pageId)
    expect(ra.status === 'ok' && ra.factValues).toEqual({ [fa]: 'A fact' })
  })
})
