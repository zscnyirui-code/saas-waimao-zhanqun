// @vitest-environment happy-dom
import { randomBytes } from 'node:crypto'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import OpsHome from '../src/app/page'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const staff = 'e1000000-0000-4000-8000-000000000201'
const secret = randomBytes(32).toString('hex')
const { dbMock, token, language } = vi.hoisted(() => ({
  dbMock: vi.fn(),
  token: { value: '' },
  language: { value: 'en' },
}))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE ? { value: token.value } : undefined) }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => language.value, getTranslations: async () => (k: string) => k }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let fixture: TestDb
let previousSecret: string | undefined
let previousProfile: string | undefined

beforeAll(async () => {
  previousSecret = process.env.OPS_SESSION_SECRET
  previousProfile = process.env.APP_PROFILE
  process.env.OPS_SESSION_SECRET = secret
  process.env.APP_PROFILE = 'local'
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  dbMock.mockResolvedValue(createEntryDb(fixture.appDriver, 'ops'))
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,'qa-availability@example.test','QA Staff',now())", [staff])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'PLATFORM_ADMIN')", [staff])
    const tenantIds = await tx.query<{ id: string }>(
      "INSERT INTO tenant(slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('qa-site-a','QA Site A','QA Site A','MY','lighting','1.0','ACTIVE'),('qa-site-b','QA Site B','QA Site B','MY','lighting','1.0','ACTIVE') RETURNING id",
    )
    for (const tenant of tenantIds.rows) await tx.query("INSERT INTO site(tenant_id,default_locale,locales) VALUES ($1,'en',ARRAY['en'])", [tenant.id])
  })
  const now = Math.floor(Date.now() / 1000)
  token.value = await signOpsSession(
    { staffId: staff, email: 'qa-availability@example.test', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 },
    secret,
  )
}, 180000)
afterAll(async () => {
  await fixture?.close()
  if (previousSecret === undefined) delete process.env.OPS_SESSION_SECRET
  else process.env.OPS_SESSION_SECRET = previousSecret
  if (previousProfile === undefined) delete process.env.APP_PROFILE
  else process.env.APP_PROFILE = previousProfile
})

describe('Track 3 #14 honest Ops overview availability and alerts', () => {
  it('real database has two sites without releases or probe telemetry; unrelated verified counts stay real', async () => {
    const actual = await fixture.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<{ total: number; released: number }>(
        'SELECT count(*)::int AS total,count(*) FILTER (WHERE current_release_id IS NOT NULL)::int AS released FROM site',
      )
    })
    expect(actual.rows[0]).toEqual({ total: 2, released: 0 })
    const data = await loadOpsLiveSectionData('overview')
    expect(data.connected).toBe(true)
    expect(data.overviewMetrics?.activeTenantsCount).toBe(2)
    expect(data.overviewMetrics?.kpiReadStates?.activeTenants).toBe('verified')
    expect(data.overviewMetrics?.siteAvailabilityText).toBe('Unknown')
    expect(data.overviewMetrics?.kpiReadStates?.siteAvailability).toBe('unmeasured')
    expect(data.overviewMetrics?.sreHealthy).toBeNull()
  }, 60000)
  it.each([
    ['en', 'Unknown', 'Healthy · 0 P0 Alerts', 'Normal'],
    ['zh-CN', '未知', '运行正常 · 0 触发', '监控正常'],
  ])(
    'renders truthful home KPI, alert badge and every rule in %s',
    async (locale, unknown, falseHealthy, falseNormal) => {
      language.value = locale
      const html = renderToStaticMarkup(await OpsHome({}))
      const page = document.createElement('div')
      page.innerHTML = html
      const cards = Array.from(page.querySelectorAll('[data-ops-kpi-card]'))
      expect(cards).toHaveLength(4)
      expect(cards[3]?.textContent).toContain(unknown)
      expect(cards[3]?.textContent).not.toContain('100%')
      const alerts = page.querySelector('section[aria-labelledby="ops-overview-alerts"]')
      expect(alerts?.textContent).toContain(unknown)
      expect(alerts?.textContent).not.toContain(falseHealthy)
      expect(alerts?.textContent).not.toContain(falseNormal)
      const rules = Array.from(alerts?.querySelectorAll('li') ?? [])
      expect(rules.length).toBeGreaterThan(0)
      expect(rules.every((rule) => rule.textContent?.includes(unknown))).toBe(true)
    },
    60000,
  )
})
