// C3-11 / #1060：只替换会话、数据库入口和界面语言。隔离库与内存中的预览 HTML 不发布、不加载资源。
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { buildDemoSiteSpec } from '@platform/renderer/demo-site'
import type { ThemeOverrides } from '@platform/sitespec'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { loadThemeAction, previewAction, saveThemeAction } from '../src/app/editor/actions'
import { demoHomePage, type EditorLocale } from '../src/app/editor/demo-page'

const { getDb, requireSession } = vi.hoisted(() => ({ getDb: vi.fn(), requireSession: vi.fn() }))
vi.mock('@/server/session', () => ({ requireSession }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

let db: TestDb
const fetchSpy = vi.fn(async () => {
  throw Error('Offline preview')
})
beforeAll(async () => {
  db = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
}, 120_000)
beforeEach(() => {
  requireSession.mockReset()
  getDb.mockReset().mockResolvedValue(createEntryDb(db.appDriver, 'admin'))
  vi.stubGlobal('fetch', fetchSpy.mockClear())
})
afterEach(() => {
  vi.unstubAllGlobals()
  expect(fetchSpy).not.toHaveBeenCalled()
})
afterAll(async () => {
  await db?.close()
})

// 每例独立店主、单站点，复用真实站点主题读取；不改变多站选择规则。
async function setup(themeId: string | null) {
  const tenantId = randomUUID(),
    userId = randomUUID(),
    siteId = randomUUID()
  const settings = themeId ? { ...buildDemoSiteSpec().settings, theme: { id: themeId } } : null
  await db.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      "INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ($1,$2,'Fixture','样例','VN','lighting','1.0','ACTIVE')",
      [tenantId, 'preview-' + tenantId.slice(0, 8)],
    )
    await tx.query("INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Synthetic owner')", [userId, userId + '@example.test'])
    await tx.query("INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')", [tenantId, userId])
    await tx.query("INSERT INTO site(id,tenant_id,default_locale,locales,settings) VALUES ($1,$2,'en',ARRAY['en','zh-CN'],$3::jsonb)", [
      siteId,
      tenantId,
      settings ? JSON.stringify(settings) : null,
    ])
  })
  requireSession.mockResolvedValue({ tenantId, userId })
  const read = await loadThemeAction()
  if (!read.ok) throw Error('Missing site theme snapshot')
  if (themeId) expect(read).toMatchObject({ persisted: true, siteId, themeId, overrides: {} })
  else expect(read.persisted).toBe(false)
  return { siteId, updatedAt: read.updatedAt }
}

// 锁实际内联 CSS 变量和 footer 元素，不能用 HTML 任何位置出现过某颜色代替。
async function rendered(lang: EditorLocale, overrides?: ThemeOverrides) {
  const page = demoHomePage(lang)
  const heading = lang === 'en' ? 'Independent preview' : '独立预览'
  const hero = page.content.find((block) => block.type === 'Hero')
  if (!hero) throw Error('Missing fixture hero')
  hero.props.headline = heading
  const result = await previewAction(page, lang, overrides)
  if (!result.ok) throw Error(result.message)
  const html = result.html
  expect(html).toContain(heading)
  const css = Array.from(html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi), (match) => match[1]).join('\n')
  const root = css.match(/:root\s*\{([^}]*--color-primary\s*:[^}]*)\}/)?.[1]
  if (!root) throw Error('Missing compiled root properties')
  const palette = {
    primary: root
      .match(/--color-primary\s*:\s*([^;]+);/)?.[1]
      ?.trim()
      .toLowerCase(),
    background: root
      .match(/--color-bg\s*:\s*([^;]+);/)?.[1]
      ?.trim()
      .toLowerCase(),
    footer: html.match(/<footer\b[^>]*\bdata-layout="([^"]+)"/i)?.[1],
  }
  return { palette, headingFont: root.match(/--font-heading\s*:\s*([^;]+);/)?.[1] }
}
const studio = { primary: '#0b4f8a', background: '#ffffff', footer: 'columns' }
const machinery = { primary: '#38bdf8', background: '#0b1120', footer: 'centered' }
const furniture = { primary: '#9a3412', background: '#faf7f2', footer: 'columns' }
for (const [id, base] of [
  ['machinery-midnight', machinery],
  ['furniture-warm', furniture],
  ['lighting-architectural', { primary: '#1f2937', background: '#fafaf9', footer: 'compact' }],
  ['lighting-studio', studio],
] as const) {
  it(id + '：不带覆盖时保留原色板和页脚布局', async () => {
    await setup(id)
    expect((await rendered('en')).palette).toEqual(base)
  })
}
it('机械主题仅预览未保存的标题字体，不得换底色、页脚或改库', async () => {
  await setup('machinery-midnight')
  const local = await rendered('zh-CN', { font: { heading: 'manrope' } })
  expect(local.headingFont).toMatch(/Manrope/i)
  expect(await loadThemeAction()).toMatchObject({ ok: true, themeId: 'machinery-midnight', overrides: {} })
  expect(local.palette).toEqual(machinery)
})
it('家具主题：已保存主色、临时替代、显式空覆盖和持久恢复都以原站点为底', async () => {
  const { siteId, updatedAt } = await setup('furniture-warm')
  const stored = { color: { primary: '#1e3a8a' } }
  const saved = await saveThemeAction(siteId, stored, updatedAt)
  expect(saved.ok).toBe(true)
  if (!saved.ok) return
  expect(await loadThemeAction()).toMatchObject({ ok: true, themeId: 'furniture-warm', overrides: stored })
  expect.soft((await rendered('en')).palette).toEqual({ ...furniture, primary: stored.color.primary })
  const temporary = { color: { primary: '#0f766e' } }
  expect.soft((await rendered('en', temporary)).palette).toEqual({ ...furniture, primary: temporary.color.primary })
  expect.soft((await rendered('zh-CN', {})).palette).toEqual(furniture)
  expect(await loadThemeAction()).toMatchObject({ ok: true, overrides: stored, updatedAt: saved.updatedAt })
  expect(await saveThemeAction(siteId, {}, saved.updatedAt)).toMatchObject({ ok: true, overrides: {} })
  expect(await loadThemeAction()).toMatchObject({ ok: true, themeId: 'furniture-warm', overrides: {} })
  expect.soft((await rendered('en')).palette).toEqual(furniture)
})
it('站点未配置主题时保留原演示回退', async () => {
  await setup(null)
  expect((await rendered('en')).palette).toEqual(studio)
})
it('无库时仍可离线预览，当前合法覆盖优先、非法覆盖拒绝', async () => {
  requireSession.mockResolvedValue({ tenantId: randomUUID(), userId: randomUUID() })
  getDb.mockRejectedValue(Error('No fixture DB'))
  expect((await rendered('zh-CN')).palette).toEqual(studio)
  expect((await rendered('en', { color: { primary: '#1e3a8a' } })).palette).toEqual({ ...studio, primary: '#1e3a8a' })
  expect(await previewAction(demoHomePage('en'), 'en', { color: { primary: 'invalid' } })).toMatchObject({ ok: false })
})
