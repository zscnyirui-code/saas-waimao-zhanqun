// OPS:/dev-status：已登录员工在 OpsShell 顶部显示真实身份（无「员工独立登录待接入」），且检查时间按马来西亚 UTC+8 展示。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import OpsDevStatusPage from '../src/app/dev-status/page'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-dev-status-header-test-secret-01'
const STAFF_ID = 'e7400000-0000-4000-8000-000000000001'

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  vi.stubEnv('ADMIN_HEALTH_URL', 'http://127.0.0.1:1/api/health')
  vi.stubEnv('OPS_HEALTH_URL', 'http://127.0.0.1:1/api/health')
  vi.stubEnv('STOREFRONT_HEALTH_URL', 'http://127.0.0.1:1/_api/health')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))

  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ($1, 'ops@devstatus.example', 'Ops Engineer', now())`, [
      STAFF_ID,
    ])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [STAFF_ID])
  })
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

describe('OPS:/dev-status signed-in header and Malaysia UTC+8 live state', () => {
  it('renders signed-in staff email and role without pending sign-in placeholder and shows UTC+8 checked timestamp', async () => {
    const now = Math.floor(Date.now() / 1000)
    jar.set(
      OPS_SESSION_COOKIE,
      await signOpsSession(
        { staffId: STAFF_ID, email: 'ops@devstatus.example', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 },
        SECRET,
      ),
    )

    const html = renderToStaticMarkup(await OpsDevStatusPage())
    expect(html).toContain('ops@devstatus.example · OPS_SUPER_ADMIN')
    expect(html).not.toContain('Staff sign-in pending connection')
    expect(html).toContain('UTC+8')
    expect(html).toContain('Connected')
  })
})
