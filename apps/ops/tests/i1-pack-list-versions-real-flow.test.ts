// OPS:/feature-flags（I1-06、B6-15）：行业包列表要让员工看到商户会拿到哪一版；页面不承诺后台没有的发布、灰度与回退。
// 真实页面 + 真实会话 + PGlite。
import { randomUUID } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import OpsSectionPage from '../src/app/[section]/page'
import { OPS_SESSION_COOKIE, resolveOpsSessionSecret, signOpsSession } from '../src/server/staff-session'

const { jar, dbMock, lang } = vi.hoisted(() => ({ jar: new Map<string, string>(), dbMock: vi.fn(), lang: { value: 'en' } }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => lang.value, getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

const staffId = randomUUID()
let fx: TestDb

async function page(locale: 'en' | 'zh-CN') {
  lang.value = locale
  return renderToStaticMarkup(await OpsSectionPage({ params: Promise.resolve({ section: 'feature-flags' }), searchParams: Promise.resolve({}) }))
}

/** 某个行业包那一行的各格文字。 */
function packRow(html: string, code: string): string[] {
  const rows = [...html.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/gs)].map((tr) =>
    [...(tr[1] ?? '').matchAll(/<td\b[^>]*>(.*?)<\/td>/gs)].map((td) => (td[1] ?? '').replace(/<[^>]+>/g, ' ').trim()),
  )
  const found = rows.filter((cells) => cells[0] === code)
  expect(found, `one row for ${code}`).toHaveLength(1)
  return found[0] as string[]
}

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  const ops = createEntryDb(fx.appDriver, 'ops')
  dbMock.mockResolvedValue(ops)
  await ops.asPlatform({ staffId: '00000000-0000-4000-8000-000000000000', reason: 'seed pack list' }, async (tx) => {
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1, 'ops@packs.example', 'Ops')`, [staffId])
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [staffId])
    // lighting：1.0（迁移自带）之后发布 2.0，再有 3.0 草稿。
    await tx.query(
      `INSERT INTO pack_version(pack_id, version, status, changelog, published_at)
       SELECT id, v.version, v.status, '{"en":"Change","zh-CN":"变更"}'::jsonb, v.at
         FROM industry_pack, (VALUES ('2.0', 'PUBLISHED', now() + interval '1 minute'), ('3.0', 'DRAFT', NULL::timestamptz)) AS v(version, status, at)
        WHERE code = 'lighting'`,
    )
    // furniture：唯一的版本已退役，商户选不到它，但 enabled 仍为 true。
    await tx.query(`UPDATE pack_version SET status = 'RETIRED' WHERE pack_code = 'furniture'`)
  })
  const now = Math.floor(Date.now() / 1000)
  jar.set(
    OPS_SESSION_COOKIE,
    await signOpsSession(
      { staffId, email: 'ops@packs.example', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now - 5, exp: now + 3600 },
      resolveOpsSessionSecret({ APP_PROFILE: 'local' }) as string,
    ),
  )
}, 180_000)

afterAll(async () => {
  await fx?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/feature-flags industry packs', () => {
  it('shows the published version a new merchant gets, not an older one or a draft', async () => {
    const html = await page('en')
    const lighting = packRow(html, 'lighting')
    expect(lighting).toContain('2.0')
    expect(lighting.join(' ')).not.toContain('3.0')
    expect(packRow(html, 'machinery')).toContain('1.0')
  })

  it('does not call a pack simply enabled when it has no published version merchants can choose', async () => {
    const en = packRow(await page('en'), 'furniture')
    expect(en).toContain('No published version')
    expect(en).not.toContain('Enabled')
    const zh = packRow(await page('zh-CN'), 'furniture')
    expect(zh).toContain('没有已发布的版本')
    expect(zh).not.toContain('已启用')
  })

  it('says packs cannot be published here and promises no check, rollout or rollback that does not exist', async () => {
    const en = await page('en')
    expect(en).toContain('Industry packs cannot be published from this page.')
    expect(en).not.toMatch(/lossless rollback|strict schema|canary|block publication/i)
    const zh = await page('zh-CN')
    expect(zh).toContain('本页不能发布行业包。')
    expect(zh).not.toMatch(/无损回退|强校验|灰度|拒绝发布/)
  })
})
