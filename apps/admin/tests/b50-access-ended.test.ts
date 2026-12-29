// A removed member is told so after signing in, and can still open a workspace of their own. Nothing is said before the right code.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const browser = vi.hoisted(() => ({ jar: new Map<string, string>(), getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: browser.getDb }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`)
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (key: string) => (browser.jar.has(key) ? { value: browser.jar.get(key) } : undefined),
    set: (key: string, value: string) => browser.jar.set(key, value),
    delete: (key: string) => browser.jar.delete(key),
  }),
}))

import { requestCode, verifyCode } from '@/app/login/actions'
import type { LoginState } from '@/app/login/state'
import { configureAdminAuthBackend, SESSION_COOKIE } from '@/server/auth'

describe('a removed member signing in', () => {
  let tdb: TestDb

  const signIn = async (email: string, code?: string): Promise<LoginState | string> => {
    const form = new FormData()
    form.set('email', email)
    const sent = await requestCode({ step: 'email' }, form)
    const entry = new FormData()
    entry.set('code', code ?? (sent.devCode as string))
    return verifyCode(sent, entry).catch((e: Error) => e.message)
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ('acme', 'Acme Lighting Co., Ltd.', '艾可照明', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      )
      for (const [email, role] of [
        ['owner@acme.test', 'OWNER'],
        ['gone@acme.test', 'SALES'],
      ]) {
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          `INSERT INTO membership (tenant_id, user_id, role, status, suspended_at)
           SELECT t.id, u.id, $2, CASE WHEN $2 = 'OWNER' THEN 'ACTIVE' ELSE 'SUSPENDED' END, CASE WHEN $2 = 'OWNER' THEN NULL ELSE now() END
             FROM tenant t, user_account u WHERE u.email = $1`,
          [email, role],
        )
      }
    })
  }, 180_000)
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  }, 60_000)

  it('is told their access was ended, only after the right code', async () => {
    expect(await signIn('gone@acme.test', '000000')).toMatchObject({ error: 'invalidCode' })
    const answer = await signIn('gone@acme.test')
    expect(answer).toMatchObject({ error: 'accessEnded' })
    expect(browser.jar.has(SESSION_COOKIE)).toBe(false)
    expect(await signIn('nobody@acme.test')).toMatchObject({ error: 'noAccount' })
  })

  it('still lets them open a workspace of their own, and then signs them into it', async () => {
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_auth')
      await tx.query("SELECT * FROM a1_self_service_provision_workspace('gone@acme.test', 'Own Co', NULL, 'lighting', 'en', NULL)")
    })
    expect(await signIn('gone@acme.test')).toBe('redirect:/')
  })
})
