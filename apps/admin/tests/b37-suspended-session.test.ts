// A member whose workspace was suspended while signed in is told why on /login; nobody else learns anything (real migrations).
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { createMerchantSessionInDb } from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const browser = vi.hoisted(() => ({ getDb: vi.fn(), token: undefined as string | undefined }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: (name: string) => (name === 'admin_session' && browser.token ? { value: browser.token } : undefined) }),
}))
vi.mock('next/navigation', () => ({ redirect: vi.fn(), useRouter: () => ({ refresh() {}, push() {}, replace() {} }) }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en', getTranslations: async () => (key: string) => key }))
vi.mock('next-intl', () => ({ useLocale: () => 'en', useTranslations: () => (key: string) => key }))
vi.mock('@/components/language-switcher', () => ({ LanguageSwitcher: () => null }))
vi.mock('@/app/login/passkey-sign-in', () => ({ PasskeySignIn: () => null }))

import LoginPage from '@/app/login/page'

const uid = (n: number) => `f1438000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OWNER, STAFF] = [uid(1), uid(2), uid(3)]

describe('sign-in page for a session of a suspended workspace', () => {
  let tdb: TestDb
  let token: string
  const page = async () => renderToStaticMarkup((await LoginPage()) as never)

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('ADMIN_AUTH_BACKEND', 'pg')
    tdb = await createTestDb()
    browser.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'a signed-in member of a workspace about to be suspended' }, async (tx) => {
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, 'o@example.test', 'o'), ($2, 's@example.test', 's')`, [OWNER, STAFF])
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         SELECT $1, 'halted', 'halted', 'halted', 'MY', pack_code, version, 'ACTIVE' FROM pack_version LIMIT 1`,
        [TENANT],
      )
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')`, [TENANT, OWNER])
    })
    token = (await createMerchantSessionInDb(createEntryDb(tdb.appDriver, 'admin'), { userId: OWNER, email: 'o@example.test', loginMethod: 'EMAIL_CODE' }))
      .token
    await tdb.db.asPlatform({ staffId: STAFF, reason: 'suspend the workspace' }, async (tx) => {
      // the recorded staff action a real suspension hangs on is not under test here
      await tx.query('SET LOCAL SESSION AUTHORIZATION postgres')
      await tx.query('SET LOCAL session_replication_role = replica')
      await tx.query(`UPDATE tenant SET status = 'SUSPENDED' WHERE id = $1`, [TENANT])
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('says why at once to the holder of that session, and to nobody else', async () => {
    for (const stranger of [undefined, 'not-a-session-token']) {
      browser.token = stranger
      expect(await page()).not.toContain('data-login-reason="suspended"')
    }
    browser.token = token
    const html = await page()
    expect(html).toContain('data-login-reason="suspended"')
    expect(html).toContain('suspended')
  })
})
