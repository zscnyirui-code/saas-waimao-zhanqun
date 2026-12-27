// A suspended workspace is not "no workspace": after the right code the member is told it is suspended, the reason
// category and how to appeal. Real sign-in actions, migrations and `admin` database entry.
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
import en from '@/app/login/messages/en.json'
import zh from '@/app/login/messages/zh-CN.json'
import type { LoginState } from '@/app/login/state'
import { configureAdminAuthBackend, SESSION_COOKIE } from '@/server/auth'

describe('sign-in to a suspended workspace', () => {
  let tdb: TestDb

  const ask = async (email: string): Promise<LoginState> => {
    const form = new FormData()
    form.set('email', email)
    return requestCode({ step: 'email' }, form)
  }
  const enter = async (prev: LoginState, code: string): Promise<LoginState | string> => {
    const form = new FormData()
    form.set('code', code)
    return verifyCode(prev, form).catch((e: Error) => e.message)
  }

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    tdb = await createTestDb()
    const db = createEntryDb(tdb.appDriver, 'admin')
    browser.getDb.mockResolvedValue(db)
    configureAdminAuthBackend({ db })
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [slug, email, status] of [
        ['halted', 'owner@halted.test', 'SUSPENDED'],
        ['running', 'owner@running.test', 'ACTIVE'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', $2)`,
          [slug, status],
        )
        await tx.query('INSERT INTO user_account (email, display_name) VALUES ($1, $1)', [email])
        await tx.query(
          "INSERT INTO membership (tenant_id, user_id, role, status) SELECT t.id, u.id, 'OWNER', 'ACTIVE' FROM tenant t, user_account u WHERE t.slug = $1 AND u.email = $2",
          [slug, email],
        )
      }
    })
  }, 120_000)

  beforeEach(() => {
    browser.jar = new Map()
  })

  afterAll(async () => {
    configureAdminAuthBackend(null)
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('says the workspace is suspended only after the right code, and opens no session', async () => {
    const first = await ask('owner@halted.test')
    const wrong = first.devCode === '000000' ? '111111' : '000000'
    const rejected = await enter(first, wrong)
    expect(rejected).toMatchObject({ error: 'invalidCode' })
    expect(rejected).not.toHaveProperty('suspendedCategory')
    const answer = await enter(first, first.devCode ?? '')
    expect(answer).toMatchObject({ step: 'code', error: 'suspended', suspendedCategory: 'UNSPECIFIED' })
    expect(browser.jar.has(SESSION_COOKIE)).toBe(false)
    for (const copy of [en, zh]) {
      expect(copy.suspended).toContain('{reason}')
      expect(copy.suspended).toContain('privacy@residential-agent.com')
      expect(copy.suspendedReasons.UNSPECIFIED).toBeTruthy()
    }
  })

  it('still lets the other workspace in', async () => {
    const sent = await ask('owner@running.test')
    expect(await enter(sent, sent.devCode ?? '')).toBe('redirect:/')
  })
})
