// OPS / 与 /login：队列链接指向实际列出那批记录的页面；退出登录后旧 Cookie 立即失效。
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'

const cookieJar = vi.hoisted(() => new Map<string, string>())
const getOpsDbMock = vi.hoisted(() => vi.fn())

vi.mock('@/server/db', () => ({ getOpsDb: getOpsDbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    set: (name: string, value: string) => (value === '' ? cookieJar.delete(name) : cookieJar.set(name, value)),
  }),
  headers: async () => new Headers(),
}))
vi.mock('next/navigation', () => ({
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`)
  },
}))

import { signOutOpsStaffAction } from '@/app/login/actions'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { OpsShell } from '@/components/ops-shell'
import queuesEn from '@/components/queues/messages.en.json'
import { currentOpsCookieSession } from '@/server/ops-api-http'
import { OPS_SESSION_COOKIE, signOpsSession } from '@/server/staff-session'

const STAFF = 'e7000000-0000-4000-8000-000000000001'
const SECRET = 'x'.repeat(40)
let fx: TestDb

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', SECRET)
  fx = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
  getOpsDbMock.mockResolvedValue(createEntryDb(fx.appDriver, 'ops'))
  await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1::uuid, 'staff@platform.example', 'Staff')", [STAFF])
    await tx.query("INSERT INTO staff_account (user_id, role) VALUES ($1::uuid, 'PLATFORM_ADMIN')", [STAFF])
  })
}, 180_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await fx?.close()
})

async function newSession(): Promise<string> {
  const id = await fx.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    const res = await tx.query<{ id: string }>(
      `INSERT INTO session (user_id, app, token_hash, login_method, mfa_verified_at, idle_expires_at, expires_at)
       VALUES ($1::uuid, 'OPS', sha256(gen_random_uuid()::text::bytea), 'EMAIL_CODE', now(), now() + interval '8 hours', now() + interval '8 hours')
       RETURNING id`,
      [STAFF],
    )
    return res.rows[0]?.id as string
  })
  const nowSec = Math.floor(Date.now() / 1000)
  return signOpsSession(
    { staffId: STAFF, email: 'staff@platform.example', role: 'PLATFORM_ADMIN', sessionId: id, mfaVerified: true, iat: nowSec, exp: nowSec + 3600 },
    SECRET,
  )
}

describe('运营台退出登录', () => {
  it('退出后旧 Cookie 失效，另一台设备的会话仍然有效', async () => {
    const other = await newSession()
    const token = await newSession()
    cookieJar.set(OPS_SESSION_COOKIE, token)
    expect((await currentOpsCookieSession())?.staffId).toBe(STAFF)
    await expect(signOutOpsStaffAction(new FormData())).rejects.toThrow('NEXT_REDIRECT:/login')
    cookieJar.set(OPS_SESSION_COOKIE, token)
    expect(await currentOpsCookieSession()).toBeNull()
    cookieJar.set(OPS_SESSION_COOKIE, other)
    expect((await currentOpsCookieSession())?.staffId).toBe(STAFF)
  })

  it('外壳带退出按钮', () => {
    const html = renderToStaticMarkup(h(OpsShell, { current: '/', locale: 'en', title: 'T', skipToContentLabel: 's', languageSwitcher: null }))
    expect(html).toContain(en.signOut)
  })
})

describe('首页队列链接', () => {
  it('争议与 DSAR 指向列出它们的页面，工单不再指向别的模块', () => {
    for (const copy of [en, zhCN]) {
      const q = copy.workbench.overview.queues
      expect([q['billing-dispute'].href, q['high-risk-payout'].href, q['compliance-dsar'].href]).toEqual([
        '#ops-overview-queues',
        '/chargeback-cases',
        '/dsar-workflow',
      ])
    }
    const tabs = queuesEn.fiveQueues.tabs
    expect([tabs.merchant_support.href, tabs.chargeback_dispute.href, tabs.privacy_compliance.href]).toEqual([
      '#ops-overview-queues',
      '/chargeback-cases',
      '/dsar-workflow',
    ])
  })
})
