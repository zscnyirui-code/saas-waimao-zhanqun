// OPS:/notice-authority：员工登记侵权通知与官方来函，列表能读到，1957 的处置动作接得上；REVIEWER 被拒。
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST as intake } from '../src/app/api/ops/notice-authority/intake/route'
import { POST as mutate } from '../src/app/api/ops/notice-authority/mutations/route'
import { GET as snapshot } from '../src/app/api/ops/notice-authority/snapshot/route'
import NoticePage from '../src/app/notice-authority/page'
import { OPS_SESSION_COOKIE, type OpsStaffRole, signOpsSession } from '../src/server/staff-session'

const SECRET = 'ops-notice-intake-test-secret-00000001'
const ORIGIN = 'https://ops.example.test'
const uid = (n: number) => `0f340000-0000-4000-8000-${String(n).padStart(12, '0')}`
const TENANT = uid(1)
const ADMIN = uid(21)
const REVIEWER = uid(22)
const NOTICE = uid(101)
const LETTER = uid(201)

const { getOpsDbMock, jar } = vi.hoisted(() => ({ getOpsDbMock: vi.fn(), jar: new Map<string, string>() }))
vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined) }),
}))
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  usePathname: () => '/',
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT:${to}`)
  },
}))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => () => 'Skip to content' }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))

let tdb: TestDb

const rows = async <T>(sql: string): Promise<T[]> =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows as T[]
  })

async function signIn(staffId: string, email: string, role: OpsStaffRole) {
  const now = Math.floor(Date.now() / 1000)
  jar.set(OPS_SESSION_COOKIE, await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now, exp: now + 3600 }, SECRET))
}
const asAdmin = () => signIn(ADMIN, 'admin@platform.test', 'PLATFORM_ADMIN')
const post = (route: typeof intake, body: unknown) =>
  route(
    new Request(`${ORIGIN}/api/ops/notice-authority`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: JSON.stringify(body),
    }),
  )
const html = async () => renderToStaticMarkup(await NoticePage({}))

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
    VALUES ('${TENANT}', 'lamp', 'Real Lamp Co.', 'Real Lamp', 'MY', 'lighting', '1.0', 'ACTIVE');
    INSERT INTO user_account(id, email, display_name) VALUES
      ('${ADMIN}', 'admin@platform.test', 'Admin One'), ('${REVIEWER}', 'reviewer@platform.test', 'Rev Two');
    INSERT INTO staff_account(user_id, role) VALUES ('${ADMIN}', 'PLATFORM_ADMIN'), ('${REVIEWER}', 'REVIEWER');
    RESET ROLE;
  `)
}, 180_000)

beforeEach(() => jar.clear())
afterAll(async () => {
  await tdb?.close()
  vi.unstubAllEnvs()
})

const notice = {
  kind: 'notice',
  id: NOTICE,
  tenantId: TENANT,
  category: 'TRADEMARK',
  targetUrl: 'https://lamp.example/p/1',
  description: 'Our registered mark is on this lamp page',
  reporterEmail: 'legal@brand.example',
  reason: 'Received by post',
}
const letter = {
  kind: 'letter',
  id: LETTER,
  tenantId: TENANT,
  authority: 'Cyber Police Unit',
  jurisdiction: 'my',
  requestType: 'DATA_PRESERVATION',
  receivedVia: 'POST',
  referenceNo: 'CPU-7',
  summary: 'Preserve the order records',
  notificationProhibited: 'on',
  reason: 'Letter arrived today',
}

describe('ops notice and letter intake', () => {
  it('stores a notice and a letter once, audited off the merchant log, and the existing actions work on them', async () => {
    await asAdmin()
    expect(await html()).toContain('data-notice-intake')
    for (const body of [notice, notice, letter, letter]) expect((await post(intake, body)).status).toBe(200)

    const [report] = await rows<{ id: string }>('SELECT id FROM abuse_report')
    const listed = (await (await snapshot()).json()) as { notices: { noticeId: string }[]; authorityLetters: { letterId: string }[] }
    expect(listed.notices.map((n) => n.noticeId)).toEqual([report?.id])
    expect(listed.authorityLetters.map((l) => l.letterId)).toEqual([LETTER])
    expect(await rows("SELECT tenant_id, actor_id, action FROM audit_log WHERE action LIKE '%.register' ORDER BY action")).toEqual([
      { tenant_id: null, actor_id: ADMIN, action: 'abuse_report.register' },
      { tenant_id: null, actor_id: ADMIN, action: 'official_request.register' },
    ])

    const takedown = {
      actionType: 'INFRINGEMENT_TAKEDOWN',
      noticeId: report?.id,
      takedownSummary: 'Mark ownership checked',
      reason: 'Verified register',
    }
    expect((await post(mutate, takedown)).status).toBe(200)
    const verify = {
      actionType: 'AUTHORITY_VERIFICATION',
      letterId: LETTER,
      sourceAuthentic: true,
      jurisdictionValid: true,
      approvedMinimalScopes: ['ACCOUNT_BASIC'],
      verificationNote: 'Called the unit back',
    }
    expect((await post(mutate, verify)).status).toBe(200)
  })

  it('refuses a reviewer and shows no intake form to them', async () => {
    await signIn(REVIEWER, 'reviewer@platform.test', 'REVIEWER')
    expect(await html()).not.toContain('data-notice-intake')
    expect((await post(intake, { ...notice, id: uid(102) })).status).toBe(403)
    expect(await rows('SELECT id FROM abuse_report')).toHaveLength(1)
  })
})
