// FU-C3-PUCK-B-LOCALE 审查补充（变异测试）：插槽里的询盘入口随父区块隐藏而失效；已有语言不能保存成没有可见询盘入口；
// createHomeDraft 的 uiLocale 文案。由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据辅助函数抄自已锁定的 fu-c3-puck-b-locale.test.ts。
//
// 假设：
// - “可见询盘入口”= coreRegistry 中 inquiryEntry 为 true 的区块，且它自己和所有祖先区块都不是 props.hidden === true。
// - 已有语言的新规则只在“旧版本有可见询盘入口”时生效；旧版本本来就没有的（直接写库的旧数据）不受影响。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHomeDraft, saveDraft, type SaveDraftResult } from '../src/server/pages.ts'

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
      [tenantId, `fulocr-${tag}`],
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


// ---------------------------------------------------------------- 前提：注册表里的询盘入口类型

it('前提：InquiryForm、InquiryBar 是询盘入口，Section、Hero、CtaBanner 不是；Section 有插槽', () => {
  expect(coreRegistry.get('InquiryForm')!.inquiryEntry).toBe(true)
  expect(coreRegistry.get('InquiryBar')!.inquiryEntry).toBe(true)
  for (const k of ['Section', 'Hero', 'CtaBanner']) expect(coreRegistry.get(k)!.inquiryEntry ?? false).toBe(false)
  expect((coreRegistry.get('Section')!.slots ?? []).length).toBeGreaterThan(0)
})

const slotOf = (): string => (coreRegistry.get('Section')!.slots as readonly string[])[0]!
const section = (id: string, children: unknown[], extra: Record<string, unknown> = {}) => block('Section', id, { ...extra, [slotOf()]: children })
const inquiryMsg = (l: 'zh-CN' | 'en' = 'zh-CN') => MESSAGES[l].editor.inquiryEntryRequired

// ---------------------------------------------------------------- R1 新语言：隐藏父区块里的询盘入口不算

describe('R1 新语言首次保存：隐藏父区块插槽里的询盘入口不算数', () => {
  for (const type of ['InquiryForm', 'InquiryBar']) {
    it(`${type} 位于 hidden:true 的 Section 插槽里、外面没有：被拒（issues 含询盘入口文案），不写入`, async () => {
      const a = await seedTenant()
      const { pageId, page } = await enHome(a)
      const zh = pageOf(block('Hero', 'hero-1'), section('sec-1', [block(type, 'nested-1')], { hidden: true }))
      const issues = expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] }))
      expect(issues).toContain(inquiryMsg())
      await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
    })
  }

  it('两层嵌套：外层 Section 隐藏、内层 Section 可见、最里面是询盘表单：被拒', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    const zh = pageOf(section('outer', [section('inner', [block('InquiryForm', 'deep-form')])], { hidden: true }))
    expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] }))
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('uiLocale 为 en 时拒绝文案为英文', async () => {
    const a = await seedTenant()
    const { pageId } = await enHome(a)
    const zh = pageOf(section('sec-1', [block('InquiryForm', 'nested-1')], { hidden: true }))
    const issues = expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [], uiLocale: 'en' }))
    expect(issues).toContain(inquiryMsg('en'))
  })

  it('重放三次同样的保存：每次都被拒，版本始终是 1', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    const zh = pageOf(section('sec-1', [block('InquiryBar', 'nested-1')], { hidden: true }))
    for (let i = 0; i < 3; i++) expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] }))
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('父区块 hidden:false（显式）或未设：成功并写入', async () => {
    const a = await seedTenant(['en', 'zh-CN', 'de'])
    const { pageId, page } = await enHome(a)
    const zh = pageOf(section('sec-1', [block('InquiryForm', 'nested-1')], { hidden: false }))
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
    const de = pageOf(section('sec-1', [block('InquiryBar', 'nested-2')]))
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'de', baseVersion: 2, data: de, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 3 })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: page, 'zh-CN': zh, de } })
    expect((await pageVersions(pageId)).map((v) => v.version)).toEqual([1, 2, 3])
  })

  it('隐藏 Section 里有一个、外面还有一个可见的：成功', async () => {
    const a = await seedTenant()
    const { pageId } = await enHome(a)
    const zh = pageOf(section('sec-1', [block('InquiryForm', 'nested-1')], { hidden: true }), block('InquiryBar', 'bar-1'))
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
  })
})

// ---------------------------------------------------------------- R2 已有语言：不能保存成没有可见询盘入口

describe('R2 已有语言再次保存：原来有可见询盘入口，就不能存成没有（requiredBlockIds 为空也拒）', () => {
  const nestedHome = () => pageOf(block('Hero', 'hero-1'), section('sec-1', [block('InquiryForm', 'nested-form')]))

  const cases: Array<[string, () => PageData, () => PageData]> = [
    ['顶层表单被删掉', () => withForm('English'), () => noInquiry('removed')],
    ['顶层表单被设为 hidden:true', () => withForm('English'), () => pageOf(block('Hero', 'hero-1'), block('InquiryForm', 'form-1', { hidden: true }))],
    ['顶层表单被挪进隐藏的 Section', () => withForm('English'), () => pageOf(block('Hero', 'hero-1'), section('sec-1', [block('InquiryForm', 'form-1')], { hidden: true }))],
    ['插槽里的表单被删掉（Section 留着）', nestedHome, () => pageOf(block('Hero', 'hero-1'), section('sec-1', []))],
    ['插槽里的表单被设为 hidden:true', nestedHome, () => pageOf(block('Hero', 'hero-1'), section('sec-1', [block('InquiryForm', 'nested-form', { hidden: true })]))],
    ['插槽里表单的父 Section 被设为 hidden:true', nestedHome, () => pageOf(block('Hero', 'hero-1'), section('sec-1', [block('InquiryForm', 'nested-form')], { hidden: true }))],
    ['整个 Section 被删掉', nestedHome, () => pageOf(block('Hero', 'hero-1'))],
  ]

  for (const [name, before, after] of cases) {
    it(`${name}：被拒（含询盘入口文案），不写入`, async () => {
      const a = await seedTenant()
      const first = before()
      const { pageId } = await enHome(a, first)
      const issues = expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: after(), requiredBlockIds: [] }))
      expect(issues).toContain(inquiryMsg())
      await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: first } })
    })
  }

  it('uiLocale 为 en 时拒绝文案为英文；重放三次都被拒、版本不变', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a, nestedHome())
    const bad = pageOf(block('Hero', 'hero-1'), section('sec-1', [block('InquiryForm', 'nested-form')], { hidden: true }))
    for (let i = 0; i < 3; i++) {
      const issues = expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: bad, requiredBlockIds: [], uiLocale: 'en' }))
      expect(issues).toContain(inquiryMsg('en'))
    }
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
  })

  it('只在别的语言里有询盘入口不算：en 原有插槽表单，存成无入口被拒，即使 zh-CN 有可见表单', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a, nestedHome())
    const zh = withForm('中文')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 1, data: zh, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
    expectIssues(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 2, data: noInquiry(), requiredBlockIds: [] }))
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page, 'zh-CN': zh } }, 2)
  })

  it('换一种可见入口（插槽表单换成顶层 InquiryBar）：可以保存', async () => {
    const a = await seedTenant()
    const { pageId } = await enHome(a, nestedHome())
    const next = pageOf(block('Hero', 'hero-1'), section('sec-1', []), block('InquiryBar', 'bar-1'))
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: next, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
    expect(((await pageRow(pageId))!.draft_data as { locales: Record<string, unknown> }).locales.en).toEqual(next)
  })

  it('旧数据（createHomeDraft 建的、本来就没有询盘入口的 en）：仍可保存成没有入口的页面', async () => {
    const a = await seedTenant()
    const legacy = noInquiry('legacy')
    const { pageId } = await createHomeDraft(t.db, a.session, a.siteId, 'en', legacy)
    const next = noInquiry('legacy v2')
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'en', baseVersion: 1, data: next, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 2 })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: next } })
  })

  it('旧数据（直接写库、只有隐藏 Section 里的表单的 zh-CN）：仍可保存成没有入口的页面', async () => {
    const a = await seedTenant()
    const { pageId, page } = await enHome(a)
    const legacyZh = pageOf(block('Hero', 'hero-1'), section('sec-1', [block('InquiryForm', 'nested-form')], { hidden: true }))
    await asPlat((q) => q(`UPDATE page SET draft_data = $1::jsonb, draft_version = 2 WHERE id = $2`, [JSON.stringify({ schemaVersion: 1, locales: { en: page, 'zh-CN': legacyZh } }), pageId]))
    const next = noInquiry('中文旧数据')
    // 库触发器要求版本恰好加一，所以直接写库时版本号记为 2
    expect(await saveDraft(t.db, a.session, { pageId, locale: 'zh-CN', baseVersion: 2, data: next, requiredBlockIds: [] })).toEqual({ ok: true, draftVersion: 3 })
    expect((await pageRow(pageId))!.draft_data).toEqual({ schemaVersion: 1, locales: { en: page, 'zh-CN': next } })
  })

  it('跨租户：B 用 A 的 pageId 把 A 的 en 存成无入口：not_found，A 不变', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const { pageId, page } = await enHome(a, nestedHome())
    await expectAppError(saveDraft(t.db, b.session, { pageId, locale: 'en', baseVersion: 1, data: noInquiry(), requiredBlockIds: [] }), 'not_found')
    await expectUnchanged(pageId, { schemaVersion: 1, locales: { en: page } })
    expect(await versionsOfTenant(b.tenantId)).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- R3 createHomeDraft 的 uiLocale 文案

describe('R3 createHomeDraft 第 6 个参数 uiLocale', () => {
  async function caught(p: Promise<unknown>): Promise<AppError> {
    const e = await p.then(
      () => null,
      (x: unknown) => x,
    )
    expect(e).toBeInstanceOf(AppError)
    return e as AppError
  }
  const notEnabled = (l: 'zh-CN' | 'en', locale: string) => MESSAGES[l].editor.localeNotEnabled.replace('{locale}', locale)

  it('前提：两种语言的文案不同、localeNotEnabled 含 {locale} 占位', () => {
    expect(MESSAGES.en.editor.localeNotEnabled).toContain('{locale}')
    expect(MESSAGES['zh-CN'].editor.localeNotEnabled).toContain('{locale}')
    expect(MESSAGES.en.editor.localeNotEnabled).not.toBe(MESSAGES['zh-CN'].editor.localeNotEnabled)
    expect(MESSAGES.en.editor.homeExists).not.toBe(MESSAGES['zh-CN'].editor.homeExists)
  })

  for (const ui of ['zh-CN', 'en'] as const) {
    it(`uiLocale=${ui}：locale 不在 site.locales 抛 validation_failed，message 含替换后的文案，不写入`, async () => {
      const a = await seedTenant(['en', 'zh-CN'])
      const e = await caught(createHomeDraft(t.db, a.session, a.siteId, 'es', withForm('Hola'), ui))
      expect(e.code).toBe('validation_failed')
      expect(e.message).toContain(notEnabled(ui, 'es'))
      expect(e.message).not.toContain('{locale}')
      expect(await pagesOfTenant(a.tenantId)).toHaveLength(0)
    })

    it(`uiLocale=${ui}：首页已存在抛 conflict，message 等于 homeExists；重放多次只有一页一版`, async () => {
      const a = await seedTenant()
      await createHomeDraft(t.db, a.session, a.siteId, 'en', withForm('First'), ui)
      for (let i = 0; i < 3; i++) {
        const e = await caught(createHomeDraft(t.db, a.session, a.siteId, 'en', withForm('Again'), ui))
        expect(e.code).toBe('conflict')
        expect(e.message).toBe(MESSAGES[ui].editor.homeExists)
      }
      expect(await pagesOfTenant(a.tenantId)).toHaveLength(1)
      expect(await versionsOfTenant(a.tenantId)).toHaveLength(1)
    })
  }

  it('不传 uiLocale：两种错误都用 zh-CN 文案', async () => {
    const a = await seedTenant(['en', 'zh-CN'])
    const e1 = await caught(createHomeDraft(t.db, a.session, a.siteId, 'de', withForm('Hallo')))
    expect(e1.code).toBe('validation_failed')
    expect(e1.message).toContain(notEnabled('zh-CN', 'de'))
    await createHomeDraft(t.db, a.session, a.siteId, 'en', withForm('First'))
    const e2 = await caught(createHomeDraft(t.db, a.session, a.siteId, 'en', withForm('Again')))
    expect(e2.code).toBe('conflict')
    expect(e2.message).toBe(MESSAGES['zh-CN'].editor.homeExists)
  })
})
