// C3-PUCK-D 独立验收测试（J2-03，先锁测后实现）：整站样式覆盖项入库（site.settings.theme.overrides）、刷新恢复、权限、对比度闸门、乐观并发与跨租户隔离。

import { randomBytes, randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadSiteTheme, saveThemeOverrides } from '../src/server/site-theme.ts'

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

function makeSiteSettings(themeId: string, overrides?: Record<string, unknown>) {
  const demo = structuredClone(buildDemoSiteSpec().settings) as Record<string, unknown>
  const theme = { id: themeId, ...(overrides ? { overrides } : {}) }
  return { ...demo, defaultLocale: 'en', locales: ['en', 'zh-CN'], theme }
}

interface Tenant {
  tenantId: string
  ownerId: string
  viewerId: string
  siteId: string
  ownerSession: { tenantId: string; userId: string }
  viewerSession: { tenantId: string; userId: string }
}

async function seedTenant(opts: { themeId?: string; overrides?: Record<string, unknown>; withSettings?: boolean; withSite?: boolean } = {}): Promise<Tenant> {
  const tenantId = randomUUID()
  const ownerId = randomUUID()
  const viewerId = randomUUID()
  const siteId = randomUUID()
  const tag = randomBytes(5).toString('hex')
  const themeId = opts.themeId ?? BUILTIN_THEMES[1]?.id ?? 'lighting-architectural'
  const settings = opts.withSettings === false ? null : makeSiteSettings(themeId, opts.overrides)

  await asPlat(async (q) => {
    await q(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version)
       VALUES ($1, $2, 'Theme Co', '主题测试公司', 'VN', 'lighting', '1.0')`,
      [tenantId, `c3d-${tag}`],
    )
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '老板')`, [ownerId, `owner-${tag}@example.com`])
    await q(`INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, '只读成员')`, [viewerId, `viewer-${tag}@example.com`])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'OWNER')`, [tenantId, ownerId])
    await q(`INSERT INTO membership (tenant_id, user_id, role) VALUES ($1, $2, 'VIEWER')`, [tenantId, viewerId])
    if (opts.withSite !== false) {
      await q(`INSERT INTO site (id, tenant_id, default_locale, locales, settings) VALUES ($1, $2, 'en', ARRAY['en','zh-CN'], $3::jsonb)`, [
        siteId,
        tenantId,
        settings ? JSON.stringify(settings) : null,
      ])
    }
  })

  return {
    tenantId,
    ownerId,
    viewerId,
    siteId,
    ownerSession: { tenantId, userId: ownerId },
    viewerSession: { tenantId, userId: viewerId },
  }
}

describe('C3-PUCK-D: 整站样式覆盖项入库与读取', () => {
  it('保存覆盖项后刷新再次读取（loadSiteTheme）保持一致，且不破坏 site.settings 兄弟字段并记审计日志', async () => {
    const tn = await seedTenant({ themeId: 'lighting-architectural' })
    const loaded1 = await loadSiteTheme(t.db, tn.ownerSession)
    expect(loaded1.ok).toBe(true)
    if (!loaded1.ok) return
    expect(loaded1.siteId).toBe(tn.siteId)
    expect(loaded1.themeId).toBe('lighting-architectural')
    expect(loaded1.overrides).toEqual({})
    expect(loaded1.canEdit).toBe(true)

    const saved = await saveThemeOverrides(t.db, tn.ownerSession, {
      siteId: loaded1.siteId,
      overrides: { color: { primary: '#1e3a8a', accent: '#0f766e' }, font: { heading: 'manrope', body: 'inter' } },
      baseUpdatedAt: loaded1.updatedAt,
      uiLocale: 'zh-CN',
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) return

    // 模拟刷新页面后重新从库读取
    const loaded2 = await loadSiteTheme(t.db, tn.ownerSession)
    expect(loaded2.ok).toBe(true)
    if (!loaded2.ok) return
    expect(loaded2.themeId).toBe('lighting-architectural')
    expect(loaded2.overrides).toEqual({
      color: { primary: '#1e3a8a', accent: '#0f766e' },
      font: { heading: 'manrope', body: 'inter' },
    })
    expect(loaded2.updatedAt).toBe(saved.updatedAt)

    // 兄弟字段（header / footer / seo / locales）原样保留
    const row = (await asPlat((q) => q(`SELECT settings FROM site WHERE id = $1`, [tn.siteId])))[0]
    const settings = row?.settings as Record<string, unknown>
    expect(settings.defaultLocale).toBe('en')
    expect(settings.locales).toEqual(['en', 'zh-CN'])
    expect(settings.header).toBeDefined()
    expect(settings.footer).toBeDefined()

    // 审计日志已记录
    const audits = await asPlat((q) =>
      q(`SELECT action, target_type FROM audit_log WHERE tenant_id = $1 AND action = 'site.theme_overrides_updated'`, [tn.tenantId]),
    )
    expect(audits).toHaveLength(1)
    expect(audits[0]?.target_type).toBe('site_settings')
  })

  it('恢复默认（保存空对象 {}）：清除 overrides 键，刷新后为空覆盖', async () => {
    const tn = await seedTenant({ themeId: 'lighting-studio', overrides: { color: { primary: '#112233' }, font: { heading: 'manrope' } } })
    const loaded1 = await loadSiteTheme(t.db, tn.ownerSession)
    expect(loaded1.ok).toBe(true)
    if (!loaded1.ok) return
    expect(loaded1.overrides).toEqual({ color: { primary: '#112233' }, font: { heading: 'manrope' } })

    const cleared = await saveThemeOverrides(t.db, tn.ownerSession, {
      siteId: loaded1.siteId,
      overrides: {},
      baseUpdatedAt: loaded1.updatedAt,
    })
    expect(cleared.ok).toBe(true)

    const loaded2 = await loadSiteTheme(t.db, tn.ownerSession)
    expect(loaded2.ok).toBe(true)
    if (!loaded2.ok) return
    expect(loaded2.overrides).toEqual({})
  })

  it('对比度不达标（< 4.5:1）时拒绝入库，原样式不变', async () => {
    const tn = await seedTenant({ themeId: 'lighting-studio', overrides: { color: { primary: '#1e3a8a' } } })
    const loaded = await loadSiteTheme(t.db, tn.ownerSession)
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return

    const bad = await saveThemeOverrides(t.db, tn.ownerSession, {
      siteId: loaded.siteId,
      overrides: { color: { text: '#ffffff', background: '#ffffff' } },
      baseUpdatedAt: loaded.updatedAt,
      uiLocale: 'zh-CN',
    })
    expect(bad.ok).toBe(false)
    if (bad.ok || 'conflict' in bad) return
    expect(bad.issues.length).toBeGreaterThan(0)

    const after = await loadSiteTheme(t.db, tn.ownerSession)
    expect(after.ok && after.overrides).toEqual({ color: { primary: '#1e3a8a' } })
  })

  it('乐观并发冲突：旧 baseUpdatedAt 保存被拒并返回 conflict 与最新 currentUpdatedAt，不覆盖新值', async () => {
    const tn = await seedTenant({ themeId: 'lighting-studio' })
    const loaded = await loadSiteTheme(t.db, tn.ownerSession)
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return

    const first = await saveThemeOverrides(t.db, tn.ownerSession, {
      siteId: loaded.siteId,
      overrides: { color: { primary: '#1e3a8a' } },
      baseUpdatedAt: loaded.updatedAt,
    })
    expect(first.ok).toBe(true)
    if (!first.ok) return

    const second = await saveThemeOverrides(t.db, tn.ownerSession, {
      siteId: loaded.siteId,
      overrides: { color: { primary: '#0f766e' } },
      baseUpdatedAt: loaded.updatedAt,
    })
    expect(second).toEqual({ ok: false, conflict: true, currentUpdatedAt: first.updatedAt })

    const after = await loadSiteTheme(t.db, tn.ownerSession)
    expect(after.ok && after.overrides).toEqual({ color: { primary: '#1e3a8a' } })
  })

  it('权限与跨租户隔离：VIEWER 只读不能写入；租户 B 不能读或写租户 A 的站点样式', async () => {
    const a = await seedTenant({ themeId: 'lighting-studio', overrides: { color: { primary: '#1e3a8a' } } })
    const b = await seedTenant({ themeId: 'lighting-architectural' })

    const viewerLoaded = await loadSiteTheme(t.db, a.viewerSession, a.siteId)
    expect(viewerLoaded.ok).toBe(true)
    if (!viewerLoaded.ok) return
    expect(viewerLoaded.canEdit).toBe(false)

    const viewerSave = await saveThemeOverrides(t.db, a.viewerSession, {
      siteId: a.siteId,
      overrides: { color: { primary: '#0f766e' } },
      baseUpdatedAt: viewerLoaded.updatedAt,
    })
    expect(viewerSave.ok).toBe(false)

    // 租户 B 用 A 的 siteId 读写均失败
    const crossRead = await loadSiteTheme(t.db, b.ownerSession, a.siteId)
    expect(crossRead.ok).toBe(false)
    const crossWrite = await saveThemeOverrides(t.db, b.ownerSession, {
      siteId: a.siteId,
      overrides: { color: { primary: '#0f766e' } },
      baseUpdatedAt: viewerLoaded.updatedAt,
    })
    expect(crossWrite.ok).toBe(false)

    const aAfter = await loadSiteTheme(t.db, a.ownerSession)
    expect(aAfter.ok && aAfter.overrides).toEqual({ color: { primary: '#1e3a8a' } })
  })
})
