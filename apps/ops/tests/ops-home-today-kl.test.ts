import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { loadOpsLiveSectionData } from '../src/server/ops-workbench-loader'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const staff = 'e1000000-0000-4000-8000-000000000301'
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
    await tx.query("INSERT INTO user_account(id,email,display_name,email_verified_at) VALUES ($1,'kl-day@example.test','QA Staff',now())", [staff])
    await tx.query("INSERT INTO staff_account(user_id,role) VALUES ($1,'PLATFORM_ADMIN')", [staff])
  })
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const tenant = await tx.query<{ id: string }>(
      "INSERT INTO tenant(slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('kl-day','KL Day','KL Day','MY','lighting','1.0','ACTIVE') RETURNING id",
    )
    // 吉隆坡当日 01:00 算今天，前一日 23:00 不算
    for (const offset of ['1 hour', '-1 hour'])
      await tx.query(
        "INSERT INTO inquiry(tenant_id,channel,message,created_at) VALUES ($1,'WEB_FORM','hello',(date_trunc('day', now() AT TIME ZONE 'Asia/Kuala_Lumpur') + $2::interval) AT TIME ZONE 'Asia/Kuala_Lumpur')",
        [tenant.rows[0]?.id, offset],
      )
  })
  const now = Math.floor(Date.now() / 1000)
  token.value = await signOpsSession(
    { staffId: staff, email: 'kl-day@example.test', role: 'OPS_SUPER_ADMIN', mfaVerified: true, iat: now, exp: now + 3600 },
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

describe('Ops home today figures', () => {
  it('counts today from Kuala Lumpur midnight, as the page states', async () => {
    const data = await loadOpsLiveSectionData('overview')
    expect(data.overviewMetrics?.inquiriesTodayCount).toBe(1)
    expect(data.overviewMetrics?.kpiReadStates?.inquiriesToday).toBe('verified')
    expect(data.overviewMetrics?.kpiReadStates?.modelCostToday).toBe('verified')
  }, 60000)
})
