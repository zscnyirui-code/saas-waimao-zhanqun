// C3-PUCK-D 第一批验收（规格 docs/engineering/C3-PUCK-D-SPEC.md 第 B 节）：整站样式覆盖项入库。
// 由非实现方编写并锁定，实现者不得修改。
//
// 数据库：@platform/db/testing 的 createTestDb（进程内 PGlite，已跑全量迁移）。只在 PGlite 上跑，未在真实 PostgreSQL 上验证。
// 造数据与断言库状态用库所有者连接切到 app_platform（业务表强制行级安全）；被测函数只拿 t.db 或包装它的假 Db。
//
// 假设（规格没写死的地方）：
// - 被拒（非冲突）一律是 { ok: false, issues: 非空字符串数组 }，不带 conflict；冲突是 { ok: false, conflict: true, currentUpdatedAt }。
// - updatedAt / currentUpdatedAt 按时间点比较（new Date(x).getTime() 与库里 updated_at 相同），并且是 ISO 8601 字符串。
// - 对比度不达标时 issues 条数 = checkContrast(applyOverrides(主题 tokens, 覆盖项)).length。
// - themeNeedsSiteSettings、pageLocked 的问题文本取编辑器文案（uiLocale 指定时用该语言，默认中文）。
// - effectivePreviewTheme 在 no_site 且没有会话覆盖项时 overrides 为 {}；sessionOverrides 为 {} 时用 {}（不退回库里的）。
// - 主题 id 用 apps/renderer 的 BUILTIN_THEMES 里的真实 id；“不在内置主题里”用一个符合格式但不存在的 id。

import { randomBytes, randomUUID } from 'node:crypto'
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { applyOverrides, checkContrast, SITESPEC_SCHEMA_VERSION, type SiteSettings, siteSettingsSchema, type ThemeOverrides } from '@platform/sitespec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { effectivePreviewTheme, loadSiteTheme, saveThemeOverrides } from '../src/server/site-theme.ts'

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

const THEME = BUILTIN_THEMES[0]!
const OTHER_THEME = BUILTIN_THEMES[1]!
const LOCALES = ['en', 'zh-CN'] as const

function fullSettings(themeId: string = THEME.id, overrides?: ThemeOverrides): SiteSettings {
  const s = {
    schemaVersion: SITESPEC_SCHEMA_VERSION,
    theme: overrides ? { id: themeId, overrides } : { id: themeId },
    defaultLocale: 'en',
    locales: [...LOCALES],
    header: {
      logo: null,
      nav: [{ label: { en: 'Home', 'zh-CN': '首页' }, link: { kind: 'page', pageId: '33333333-3333-4333-8333-333333333333' } }],
      languageSwitcher: true,
      inquiryButton: { enabled: true, label: { en: 'Inquire now', 'zh-CN': '立即询盘' } },
    },
    footer: {
      columns: [],
      legal: { privacyPageId: '44444444-4444-4444-8444-444444444444', termsPageId: '55555555-5555-4555-8555-555555555555' },
      copyright: { en: 'All rights reserved.', 'zh-CN': '保留所有权利。' },
      social: [],
      aiNotice: false,
    },
    contact: { email: 'sales@example.com' },
    seo: {
      titleTemplate: { en: '%s · Test Co', 'zh-CN': '%s · 测试公司' },
      defaultDescription: { en: 'Test storefront.', 'zh-CN': '测试站点。' },
    },
    analytics: {},
  }
  return siteSettingsSchema.parse(s)
}

interface Tenant {
  tenantId: string
  userId: string
  session: { tenantId: string; userId: string }
  siteId: string | null
}

/** settings: 'none' 表示不建站点；null 表示站点 settings 为空 */
async function seedTenant(settings: SiteSettings | Record<string, unknown> | null | 'none' = fullSettings()): Promise<Tenant> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = settings === 'none' ? null : randomUUID()
  const tag = randomBytes(5).toString('hex')
  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Test Co', '测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `puckd-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [userId, `boss-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, userId])
    if (siteId) {
      await q(`INSERT INTO site (id, tenant_id, default_locale, locales, settings) VALUES ($1, $2, 'en', $3::text[], $4::jsonb)`, [
        siteId,
        tenantId,
        [...LOCALES],
        settings === null ? null : JSON.stringify(settings),
      ])
    }
  })
  return { tenantId, userId, session: { tenantId, userId }, siteId }
}

async function siteRow(siteId: string): Promise<{ settings: unknown; updated_at: Date }> {
  const row = await asPlat(async (q) => (await q(`SELECT settings, updated_at FROM site WHERE id = $1`, [siteId]))[0])
  if (!row) throw new Error('site row missing')
  return { settings: row.settings, updated_at: new Date(row.updated_at as string | Date) }
}

const sameInstant = (iso: unknown, d: Date) => {
  expect(typeof iso).toBe('string')
  expect(iso as string).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/)
  expect(new Date(iso as string).getTime()).toBe(d.getTime())
}

type R = Awaited<ReturnType<typeof saveThemeOverrides>>

function expectIssues(r: R): string[] {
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

async function expectAppError(p: Promise<unknown>, code: string): Promise<void> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(err, `应当抛出 AppError(${code})`).toBeInstanceOf(AppError)
  expect((err as AppError).code).toBe(code)
}

/** 断言站点没被写过：settings 与 updated_at 都和快照一致 */
async function expectUnchanged(siteId: string, snap: { settings: unknown; updated_at: Date }): Promise<void> {
  const now = await siteRow(siteId)
  expect(now.settings).toEqual(snap.settings)
  expect(now.updated_at.getTime()).toBe(snap.updated_at.getTime())
}

async function baseline(tn: Tenant): Promise<string> {
  const l = await loadSiteTheme(t.db, tn.session)
  expect(l.status).toBe('ok')
  return (l as { updatedAt: string }).updatedAt
}

const editorMsg = (loc: 'zh-CN' | 'en', key: string) => (MESSAGES[loc].editor as unknown as Record<string, string>)[key]

// 与主题背景几乎同色的文字色：对比度必然不达标
const LOW_CONTRAST: ThemeOverrides = { color: { text: THEME.tokens.color.background } }
const GOOD: ThemeOverrides = { color: { primary: '#0a3d62', onPrimary: '#ffffff' }, font: { heading: 'manrope' } }

// ---------------------------------------------------------------- 0. 测试数据自检

describe('T0 测试数据自检', () => {
  it('内置主题够用、覆盖项的对比度预期成立', () => {
    expect(BUILTIN_THEMES.length).toBeGreaterThanOrEqual(2)
    expect(BUILTIN_THEMES.some((x) => x.id === 'no-such-theme')).toBe(false)
    expect(checkContrast(applyOverrides(THEME.tokens, GOOD))).toEqual([])
    expect(checkContrast(applyOverrides(THEME.tokens, LOW_CONTRAST)).length).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------- 1. loadSiteTheme

describe('T1 loadSiteTheme', () => {
  it('本租户没有站点：no_site', async () => {
    const a = await seedTenant('none')
    expect(await loadSiteTheme(t.db, a.session)).toEqual({ status: 'no_site' })
  })

  it('别的租户有站点也看不到：仍是 no_site', async () => {
    await seedTenant(fullSettings(THEME.id, GOOD))
    const b = await seedTenant('none')
    expect(await loadSiteTheme(t.db, b.session)).toEqual({ status: 'no_site' })
  })

  it('settings 为空：themeId 为 null、overrides 为 {}', async () => {
    const a = await seedTenant(null)
    const r = await loadSiteTheme(t.db, a.session)
    const row = await siteRow(a.siteId!)
    expect(r).toMatchObject({ status: 'ok', siteId: a.siteId, themeId: null, overrides: {} })
    sameInstant((r as { updatedAt: unknown }).updatedAt, row.updated_at)
  })

  it('有设置、无覆盖项：themeId 取 settings.theme.id，overrides 为 {}', async () => {
    const a = await seedTenant(fullSettings(OTHER_THEME.id))
    const r = await loadSiteTheme(t.db, a.session)
    expect(r).toMatchObject({ status: 'ok', siteId: a.siteId, themeId: OTHER_THEME.id, overrides: {} })
  })

  it('有覆盖项：原样读出', async () => {
    const a = await seedTenant(fullSettings(THEME.id, GOOD))
    const r = await loadSiteTheme(t.db, a.session)
    const row = await siteRow(a.siteId!)
    expect(r).toMatchObject({ status: 'ok', siteId: a.siteId, themeId: THEME.id, overrides: GOOD })
    expect(Object.keys(r).sort()).toEqual(['overrides', 'siteId', 'status', 'themeId', 'updatedAt'])
    sameInstant((r as { updatedAt: unknown }).updatedAt, row.updated_at)
  })
})

// ---------------------------------------------------------------- 2. saveThemeOverrides 的分支

describe('T2 saveThemeOverrides：拒绝分支（都不写）', () => {
  it('① 覆盖项不过 themeOverridesSchema（颜色格式错、多余键、改不许改的 token）', async () => {
    const a = await seedTenant(fullSettings(THEME.id, GOOD))
    const snap = await siteRow(a.siteId!)
    const base = await baseline(a)
    const bad: unknown[] = [
      { color: { primary: 'red' } },
      { color: { primary: '#12345' } },
      { layout: { header: 'centered' } },
      { font: { baseSize: 18 } },
      { color: { notAColor: '#000000' } },
      null,
      'x',
    ]
    for (const overrides of bad) {
      expectIssues(await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: overrides as ThemeOverrides, baseUpdatedAt: base }))
    }
    await expectUnchanged(a.siteId!, snap)
  })

  it('② 站点不属于本租户：not_found（含随机不存在的 siteId）', async () => {
    const a = await seedTenant()
    await expectAppError(saveThemeOverrides(t.db, a.session, { siteId: randomUUID(), overrides: GOOD, baseUpdatedAt: await baseline(a) }), 'not_found')
  })

  it('③ settings 为空：themeNeedsSiteSettings（默认中文、uiLocale=en 用英文）', async () => {
    const a = await seedTenant(null)
    const snap = await siteRow(a.siteId!)
    const base = await baseline(a)
    const zh = editorMsg('zh-CN', 'themeNeedsSiteSettings')
    const en = editorMsg('en', 'themeNeedsSiteSettings')
    expect(typeof zh).toBe('string')
    expect(zh!.trim().length).toBeGreaterThan(0)
    expect(typeof en).toBe('string')
    expect(en!.trim().length).toBeGreaterThan(0)
    expect(expectIssues(await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: base }))).toEqual([zh])
    expect(expectIssues(await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: base, uiLocale: 'en' }))).toEqual([en])
    await expectUnchanged(a.siteId!, snap)
  })

  it('④ settings.theme.id 不在内置主题里', async () => {
    const a = await seedTenant(fullSettings('no-such-theme'))
    const snap = await siteRow(a.siteId!)
    expectIssues(await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: await baseline(a) }))
    await expectUnchanged(a.siteId!, snap)
  })

  it('⑤ 对比度不达标：每个问题一条', async () => {
    const a = await seedTenant()
    const snap = await siteRow(a.siteId!)
    const issues = expectIssues(await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: LOW_CONTRAST, baseUpdatedAt: await baseline(a) }))
    expect(issues).toHaveLength(checkContrast(applyOverrides(THEME.tokens, LOW_CONTRAST)).length)
    await expectUnchanged(a.siteId!, snap)
  })

  it('⑤ 对比度按站点实际主题算：同一覆盖项在另一主题上不达标也要拒', async () => {
    const lowForOther: ThemeOverrides = { color: { onPrimary: OTHER_THEME.tokens.color.primary } }
    expect(checkContrast(applyOverrides(OTHER_THEME.tokens, lowForOther)).length).toBeGreaterThan(0)
    const a = await seedTenant(fullSettings(OTHER_THEME.id))
    const snap = await siteRow(a.siteId!)
    expectIssues(await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: lowForOther, baseUpdatedAt: await baseline(a) }))
    await expectUnchanged(a.siteId!, snap)
  })

  it('⑥ baseUpdatedAt 与当前不一致：conflict，带 currentUpdatedAt，不写', async () => {
    const a = await seedTenant()
    const snap = await siteRow(a.siteId!)
    const stale = new Date(snap.updated_at.getTime() - 60_000).toISOString()
    const r = await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: stale })
    expect(r).toMatchObject({ ok: false, conflict: true })
    sameInstant((r as { currentUpdatedAt: unknown }).currentUpdatedAt, snap.updated_at)
    await expectUnchanged(a.siteId!, snap)
  })

  it('⑦ 合并后整份设置不过 siteSettingsSchema：issues，不写', async () => {
    // 数据库 CHECK 只管语言、主题 id 与 schemaVersion；这里造一份 CHECK 放行但 schema 不收的设置
    const broken = { ...fullSettings(), analytics: { ga4MeasurementId: 'not-a-ga4-id' } }
    expect(siteSettingsSchema.safeParse(broken).success).toBe(false)
    const a = await seedTenant(broken)
    const snap = await siteRow(a.siteId!)
    expectIssues(await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: await baseline(a) }))
    await expectUnchanged(a.siteId!, snap)
  })
})

describe('T3 saveThemeOverrides：通过', () => {
  it('⑦ 只改 settings.theme.overrides，其余设置原样；返回新的 updatedAt', async () => {
    const original = fullSettings(THEME.id)
    const a = await seedTenant(original)
    const snap = await siteRow(a.siteId!)
    const base = await baseline(a)
    const r = await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: base })
    expect(r).toMatchObject({ ok: true })
    const row = await siteRow(a.siteId!)
    expect(row.settings).toEqual({ ...original, theme: { id: THEME.id, overrides: GOOD } })
    expect(row.updated_at.getTime()).toBeGreaterThan(snap.updated_at.getTime())
    sameInstant((r as { updatedAt: unknown }).updatedAt, row.updated_at)
  })

  it('⑦ 覆盖已有的覆盖项（整体替换，不深合并）', async () => {
    const a = await seedTenant(fullSettings(THEME.id, GOOD))
    const next: ThemeOverrides = { font: { body: 'inter' } }
    expect((await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: next, baseUpdatedAt: await baseline(a) })).ok).toBe(true)
    expect(((await siteRow(a.siteId!)).settings as SiteSettings).theme).toEqual({ id: THEME.id, overrides: next })
  })

  it('⑦ 覆盖项为空对象：删掉 overrides 键，其余不变', async () => {
    const original = fullSettings(THEME.id, GOOD)
    const a = await seedTenant(original)
    const r = await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: {}, baseUpdatedAt: await baseline(a) })
    expect(r.ok).toBe(true)
    const settings = (await siteRow(a.siteId!)).settings as SiteSettings
    expect(Object.hasOwn(settings.theme, 'overrides')).toBe(false)
    expect(settings).toEqual({ ...original, theme: { id: THEME.id } })
  })

  it('⑧ 保存后 loadSiteTheme 读到刚保存的覆盖项，updatedAt 与保存结果一致', async () => {
    const a = await seedTenant()
    const r = await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: await baseline(a) })
    expect(r.ok).toBe(true)
    const l = await loadSiteTheme(t.db, a.session)
    expect(l).toMatchObject({ status: 'ok', siteId: a.siteId, themeId: THEME.id, overrides: GOOD })
    expect(new Date((l as { updatedAt: string }).updatedAt).getTime()).toBe(new Date((r as { updatedAt: string }).updatedAt).getTime())
  })

  it('用返回的 updatedAt 作新基线可以连续保存', async () => {
    const a = await seedTenant()
    const r1 = await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: await baseline(a) })
    expect(r1.ok).toBe(true)
    const next: ThemeOverrides = { color: { accent: '#7a2e00' } }
    const r2 = await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: next, baseUpdatedAt: (r1 as { updatedAt: string }).updatedAt })
    expect(r2.ok).toBe(true)
    expect((await loadSiteTheme(t.db, a.session)) as unknown).toMatchObject({ overrides: next })
  })
})

// ---------------------------------------------------------------- 3. 并发与重放

describe('T4 乐观并发与重放', () => {
  it('两个人基于同一基线各自保存：先到的成功，后到的 conflict，库里是先到的那份', async () => {
    const a = await seedTenant()
    const base = await baseline(a)
    const first: ThemeOverrides = { color: { primary: '#0a3d62' } }
    const second: ThemeOverrides = { color: { primary: '#1b5e20' } }
    const r1 = await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: first, baseUpdatedAt: base })
    expect(r1.ok).toBe(true)
    const r2 = await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: second, baseUpdatedAt: base })
    expect(r2).toMatchObject({ ok: false, conflict: true })
    const row = await siteRow(a.siteId!)
    sameInstant((r2 as { currentUpdatedAt: unknown }).currentUpdatedAt, row.updated_at)
    expect((row.settings as SiteSettings).theme.overrides).toEqual(first)
  })

  it('真正并发（Promise.all）：恰好一个成功，另一个 conflict', async () => {
    const a = await seedTenant()
    const base = await baseline(a)
    const rs = await Promise.all([
      saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: { color: { primary: '#0a3d62' } }, baseUpdatedAt: base }),
      saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: { color: { primary: '#1b5e20' } }, baseUpdatedAt: base }),
    ])
    expect(rs.filter((r) => r.ok)).toHaveLength(1)
    expect(rs.filter((r) => (r as { conflict?: boolean }).conflict === true)).toHaveLength(1)
  })

  it('重放同一请求（同一 baseUpdatedAt）多次：只生效一次，之后都是 conflict，库不再变', async () => {
    const a = await seedTenant()
    const input = { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: await baseline(a) }
    const r1 = await saveThemeOverrides(t.db, a.session, input)
    expect(r1.ok).toBe(true)
    const after = await siteRow(a.siteId!)
    for (let i = 0; i < 3; i++) {
      expect(await saveThemeOverrides(t.db, a.session, input)).toMatchObject({ ok: false, conflict: true })
    }
    await expectUnchanged(a.siteId!, after)
  })
})

// ---------------------------------------------------------------- 4. 跨租户

describe('T5 跨租户', () => {
  it('B 拿 A 的 siteId 保存：not_found，A 的设置与 updated_at 不变', async () => {
    const a = await seedTenant(fullSettings(THEME.id, GOOD))
    const b = await seedTenant()
    const snapA = await siteRow(a.siteId!)
    const baseA = await baseline(a)
    await expectAppError(
      saveThemeOverrides(t.db, b.session, { siteId: a.siteId!, overrides: { color: { primary: '#1b5e20' } }, baseUpdatedAt: baseA }),
      'not_found',
    )
    await expectAppError(saveThemeOverrides(t.db, b.session, { siteId: a.siteId!, overrides: {}, baseUpdatedAt: baseA }), 'not_found')
    await expectUnchanged(a.siteId!, snapA)
  })

  it('没有站点的 B 拿 A 的 siteId：同样 not_found', async () => {
    const a = await seedTenant()
    const b = await seedTenant('none')
    const snapA = await siteRow(a.siteId!)
    await expectAppError(saveThemeOverrides(t.db, b.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: await baseline(a) }), 'not_found')
    await expectUnchanged(a.siteId!, snapA)
  })

  it('A 保存只影响 A：B 的站点不变', async () => {
    const a = await seedTenant()
    const b = await seedTenant()
    const snapB = await siteRow(b.siteId!)
    expect((await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: await baseline(a) })).ok).toBe(true)
    await expectUnchanged(b.siteId!, snapB)
    expect(await loadSiteTheme(t.db, b.session)).toMatchObject({ siteId: b.siteId, overrides: {} })
  })
})

// ---------------------------------------------------------------- 5. 55P03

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

describe('T6 编辑锁等待超时（55P03）', () => {
  it('读站点行时 55P03：返回 pageLocked 文案，不写', async () => {
    const a = await seedTenant()
    const snap = await siteRow(a.siteId!)
    const base = await baseline(a)
    const r = await saveThemeOverrides(faultyDb(lockErr()), a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: base })
    expect(expectIssues(r)).toEqual([editorMsg('zh-CN', 'pageLocked')])
    const rEn = await saveThemeOverrides(faultyDb(lockErr()), a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: base, uiLocale: 'en' })
    expect(expectIssues(rEn)).toEqual([editorMsg('en', 'pageLocked')])
    await expectUnchanged(a.siteId!, snap)
  })

  it('读取用 FOR UPDATE（锁住站点行再比较基线）', async () => {
    const a = await seedTenant()
    const snap = await siteRow(a.siteId!)
    const r = await saveThemeOverrides(faultyDb(lockErr(), { match: /FOR\s+UPDATE/i }), a.session, {
      siteId: a.siteId!,
      overrides: GOOD,
      baseUpdatedAt: await baseline(a),
    })
    expect(expectIssues(r)).toEqual([editorMsg('zh-CN', 'pageLocked')])
    await expectUnchanged(a.siteId!, snap)
  })

  it('写回时 55P03：返回 pageLocked，整笔不写；之后同一基线能保存成功', async () => {
    const a = await seedTenant()
    const snap = await siteRow(a.siteId!)
    const base = await baseline(a)
    const r = await saveThemeOverrides(faultyDb(lockErr(), { match: /UPDATE\s+site\b/i }), a.session, {
      siteId: a.siteId!,
      overrides: GOOD,
      baseUpdatedAt: base,
    })
    expect(expectIssues(r)).toEqual([editorMsg('zh-CN', 'pageLocked')])
    await expectUnchanged(a.siteId!, snap)
    expect((await saveThemeOverrides(t.db, a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: base })).ok).toBe(true)
  })

  it('其他数据库错误照常抛出', async () => {
    const a = await seedTenant()
    const snap = await siteRow(a.siteId!)
    const base = await baseline(a)
    for (const code of ['XX000', '40P01', '23505']) {
      const err = Object.assign(new Error(`boom ${code}`), { code })
      await expect(saveThemeOverrides(faultyDb(err), a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: base })).rejects.toMatchObject({ code })
    }
    await expect(saveThemeOverrides(faultyDb(new Error('no code')), a.session, { siteId: a.siteId!, overrides: GOOD, baseUpdatedAt: base })).rejects.toThrow(
      'no code',
    )
    await expectUnchanged(a.siteId!, snap)
  })
})

// ---------------------------------------------------------------- 6. effectivePreviewTheme

type Loaded = Awaited<ReturnType<typeof loadSiteTheme>>

function deepFreeze<T>(o: T): T {
  if (o !== null && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v)
    Object.freeze(o)
  }
  return o
}

describe('T7 effectivePreviewTheme（纯函数）', () => {
  const okLoaded = (): Loaded =>
    ({
      status: 'ok',
      siteId: randomUUID(),
      themeId: OTHER_THEME.id,
      overrides: { color: { primary: '#0a3d62' } },
      updatedAt: new Date().toISOString(),
    }) as Loaded

  it('没有会话覆盖项：用库里的 themeId 与 overrides', () => {
    const l = okLoaded()
    expect(effectivePreviewTheme(l, undefined, THEME.id)).toEqual({ themeId: OTHER_THEME.id, overrides: { color: { primary: '#0a3d62' } } })
  })

  it('有会话覆盖项：用会话的（编辑中尚未保存）', () => {
    const session: ThemeOverrides = { font: { heading: 'manrope' } }
    expect(effectivePreviewTheme(okLoaded(), session, THEME.id)).toEqual({ themeId: OTHER_THEME.id, overrides: session })
  })

  it('会话覆盖项为 {}：用 {}，不退回库里的', () => {
    expect(effectivePreviewTheme(okLoaded(), {}, THEME.id)).toEqual({ themeId: OTHER_THEME.id, overrides: {} })
  })

  it('no_site：themeId 用 fallback；没有会话覆盖项时 overrides 为 {}', () => {
    expect(effectivePreviewTheme({ status: 'no_site' } as Loaded, undefined, THEME.id)).toEqual({ themeId: THEME.id, overrides: {} })
    expect(effectivePreviewTheme({ status: 'no_site' } as Loaded, GOOD, THEME.id)).toEqual({ themeId: THEME.id, overrides: GOOD })
  })

  it('themeId 为 null：用 fallback', () => {
    const l = { ...okLoaded(), themeId: null, overrides: {} } as Loaded
    expect(effectivePreviewTheme(l, undefined, THEME.id)).toEqual({ themeId: THEME.id, overrides: {} })
    expect(effectivePreviewTheme(l, GOOD, OTHER_THEME.id)).toEqual({ themeId: OTHER_THEME.id, overrides: GOOD })
  })

  it('不改入参（冻结的入参也能用），结果与入参快照一致', () => {
    const l = okLoaded()
    const session: ThemeOverrides = { color: { accent: '#7a2e00' } }
    const lSnap = structuredClone(l)
    const sSnap = structuredClone(session)
    deepFreeze(l)
    deepFreeze(session)
    effectivePreviewTheme(l, session, THEME.id)
    effectivePreviewTheme(l, undefined, THEME.id)
    expect(l).toEqual(lSnap)
    expect(session).toEqual(sSnap)
  })
})
