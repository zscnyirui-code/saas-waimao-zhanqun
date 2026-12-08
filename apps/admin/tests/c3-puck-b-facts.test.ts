// C3-PUCK-B 补充验收（规格 docs/engineering/c3-puck-b-spec.md 第 C.1 节）：
// saveDraft 写入前，新数据里每个 { $fact } 引用都必须是本租户 CONFIRMED 的事实，否则不写入，返回 { ok: false, issues }
// （issues 里含该事实 id）。createHomeDraft 按规格不做此检查，这里只用它造初始页面。
// 由非实现方编写并锁定，实现者不得修改。夹具写法复制自 c3-puck-b-pages.test.ts（未改原文件）。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite）。未在真实 PostgreSQL 上验证。
//
// 假设：
// - “改区块 id 绕过绑定比对”：旧数据里 stats-1 绑定了事实，新数据把 stats-1 改名（其他内容不动），
//   这样旧绑定在新数据里找不到对应区块，C.1 之前的比对会直接跳过。
// - “旧数据里已引用 DRAFT 事实”用 SQL 直接写入（不依赖 createHomeDraft 是否检查）。
// - issues 是字符串数组，“含该事实 id”按 issues.join('\n') 包含该 uuid（小写）判断。

import { randomBytes, randomUUID } from 'node:crypto'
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

async function seedTenant(): Promise<Tenant> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Test Co', '测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `c3f-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [userId, `boss-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    await q(`INSERT INTO site (id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'])`, [siteId, tenantId])
  })
  return { tenantId, userId, session: { tenantId, userId }, siteId }
}

let attrSeq = 0
async function seedFact(tn: Tenant, value: Record<string, unknown>, status: 'CONFIRMED' | 'DRAFT' = 'CONFIRMED'): Promise<string> {
  const id = randomUUID()
  const key = `c3f_attr_${++attrSeq}`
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

/** 绕过 createHomeDraft，直接写一份旧首页（历史遗留数据），用于构造“旧数据里已引用 DRAFT 事实” */
async function seedLegacyHome(tn: Tenant, page: PageData): Promise<string> {
  const doc = { schemaVersion: 1, locales: { en: page } }
  let pageId = ''
  await t.db.asTenant({ tenantId: tn.tenantId, userId: tn.userId, actor: 'MEMBER' }, async (tx) => {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO page (tenant_id, site_id, route, page_type, draft_data, draft_version) VALUES ($1, $2, '/', 'HOME', $3::jsonb, 1) RETURNING id`,
      [tn.tenantId, tn.siteId, JSON.stringify(doc)],
    )
    pageId = (r.rows[0] as { id: string }).id
    await tx.query(
      `INSERT INTO page_version (tenant_id, page_id, version, data, author_type, author_id) VALUES ($1, $2, 1, $3::jsonb, 'USER', $4)`,
      [tn.tenantId, pageId, JSON.stringify(doc), tn.userId],
    )
  })
  return pageId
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

/** 主视觉 + 工厂数字（stats 里每个事实一项，区块 id 可改）+ 询价表单 */
function factPage(stats: string[], statsId = 'stats-1', extra: unknown[] = []): PageData {
  return {
    root: { props: { title: 'Home' } },
    content: [
      block('Hero', 'hero-1', { headline: 'Pumps made in Vietnam' }),
      block('FactoryStats', statsId, {
        title: 'Factory in numbers',
        items: stats.map((f, i) => ({ label: `Item ${i + 1}`, value: { $fact: f } })),
      }),
      ...extra,
      block('InquiryForm', 'form-1'),
    ],
  } as unknown as PageData
}

/** 卖点条，items[1].text 引用事实（用作“新增区块”） */
const stripWith = (factId: string, id = 'strip-new') =>
  block('FeatureStrip', id, {
    items: [
      { icon: 'factory', title: 'Own factory' },
      { icon: 'truck', title: 'Delivery', text: { $fact: factId } },
    ],
  })

const REQUIRED = ['form-1']

type SaveR = { ok: boolean; issues?: string[]; conflict?: boolean; draftVersion?: number }

/** saveDraft 被拒：ok:false、不是冲突、issues 含 factId；库里页面与版本不变 */
async function expectRejectedUnchanged(r: SaveR, factId: string, pageId: string, original: PageData): Promise<void> {
  expect(r.ok).toBe(false)
  expect(r.conflict).toBeUndefined()
  expect(Array.isArray(r.issues)).toBe(true)
  expect(r.issues!.join('\n')).toContain(factId)
  const row = await pageRow(pageId)
  expect(row!.draft_version).toBe(1)
  expect(row!.draft_data).toEqual({ schemaVersion: 1, locales: { en: original } })
  expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1])
}

// ---------------------------------------------------------------- C1 saveDraft

describe('C1 saveDraft：新数据里的事实引用必须是本租户已确认的事实', () => {
  it('旧数据已引用本租户 DRAFT 事实：只改区块 id、内容不变，仍被拒，issues 含该事实 id，库不变', async () => {
    const a = await seedTenant()
    const fDraft = await seedFact(a, { t: 'text', text: 'draft value' }, 'DRAFT')
    const original = factPage([fDraft])
    const pageId = await seedLegacyHome(a, original)
    const renamed = factPage([fDraft], 'stats-renamed')
    const r = (await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: renamed, requiredBlockIds: REQUIRED })) as SaveR
    await expectRejectedUnchanged(r, fDraft, pageId, original)
  })

  it('改掉已绑定区块的 id 并把引用换成本租户 DRAFT 事实：被拒，issues 含该事实 id，库不变', async () => {
    const a = await seedTenant()
    const fOk = await seedFact(a, { t: 'number', n: 5000, unit: 'pcs' })
    const fDraft = await seedFact(a, { t: 'number', n: 9999, unit: 'pcs' }, 'DRAFT')
    const original = factPage([fOk])
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', original)
    const renamed = factPage([fDraft], 'stats-renamed')
    const r = (await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: renamed, requiredBlockIds: REQUIRED })) as SaveR
    await expectRejectedUnchanged(r, fDraft, pageId, original)
  })

  it('新增区块引用别的租户的 CONFIRMED 事实：被拒，issues 含该事实 id，库不变；也拿不到对方的值', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const fA = await seedFact(a, { t: 'text', text: 'A own' })
    const fB = await seedFact(b, { t: 'text', text: 'tenant B secret' })
    const original = factPage([fA])
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', original)
    const next = factPage([fA], 'stats-1', [stripWith(fB)])
    const r = (await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: next, requiredBlockIds: REQUIRED })) as SaveR
    await expectRejectedUnchanged(r, fB, pageId, original)
    expect(JSON.stringify(r)).not.toContain('tenant B secret')
    // B 的数据未被波及
    expect(await pagesOfTenant(b.tenantId)).toHaveLength(0)
    expect(await versionsOfTenant(b.tenantId)).toHaveLength(0)
  })

  it('新增区块引用不存在的事实 uuid：被拒，issues 含该 id，库不变', async () => {
    const a = await seedTenant()
    const fA = await seedFact(a, { t: 'text', text: 'A own' })
    const missing = randomUUID()
    const original = factPage([fA])
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', original)
    const next = factPage([fA], 'stats-1', [stripWith(missing)])
    const r = (await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: next, requiredBlockIds: REQUIRED })) as SaveR
    await expectRejectedUnchanged(r, missing, pageId, original)
  })

  it('同一份数据里混有合法与非法引用：整体被拒（不部分写入），issues 含每个非法 id', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const fA = await seedFact(a, { t: 'text', text: 'A own' })
    const fDraft = await seedFact(a, { t: 'text', text: 'draft' }, 'DRAFT')
    const fB = await seedFact(b, { t: 'text', text: 'B' })
    const original = factPage([fA])
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', original)
    const next = factPage([fA], 'stats-1', [stripWith(fDraft, 'strip-a'), stripWith(fB, 'strip-b')])
    const r = (await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: next, requiredBlockIds: REQUIRED })) as SaveR
    await expectRejectedUnchanged(r, fDraft, pageId, original)
    expect(r.issues!.join('\n')).toContain(fB)
    expect(r.issues!.join('\n')).not.toContain(fA)
  })

  it('被拒的保存重放多次都被拒，库里始终只有第 1 版', async () => {
    const a = await seedTenant()
    const fA = await seedFact(a, { t: 'text', text: 'A own' })
    const fDraft = await seedFact(a, { t: 'text', text: 'draft' }, 'DRAFT')
    const original = factPage([fA])
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', original)
    const input = { pageId, locale: 'en' as const, baseVersion: 1, data: factPage([fDraft], 'stats-x'), requiredBlockIds: REQUIRED }
    for (let i = 0; i < 3; i++) {
      const r = (await saveDraft(t.db, a.session, input)) as SaveR
      await expectRejectedUnchanged(r, fDraft, pageId, original)
    }
  })

  it('新增区块引用本租户 CONFIRMED 事实：可以保存，版本加一', async () => {
    const a = await seedTenant()
    const fA = await seedFact(a, { t: 'text', text: 'A own' })
    const fA2 = await seedFact(a, { t: 'text', text: '7 days delivery' })
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', factPage([fA]))
    const next = factPage([fA], 'stats-1', [stripWith(fA2)])
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: next, requiredBlockIds: REQUIRED })).toEqual({
      ok: true,
      draftVersion: 2,
    })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: next } })
    expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1, 2])
    const loaded = await loadHomeDraft(t.db, a.session, 'en')
    expect(loaded.status === 'ok' && loaded.factValues).toEqual({ [fA]: 'A own', [fA2]: '7 days delivery' })
  })

  it('改区块 id 但仍引用原来的 CONFIRMED 事实：允许，版本加一', async () => {
    const a = await seedTenant()
    const fA = await seedFact(a, { t: 'number', n: 5000, unit: 'pcs' })
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', factPage([fA]))
    const renamed = factPage([fA], 'stats-renamed')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: renamed, requiredBlockIds: REQUIRED })).toEqual({
      ok: true,
      draftVersion: 2,
    })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: renamed } })
  })
})
