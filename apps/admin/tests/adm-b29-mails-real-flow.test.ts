// Batch 29 walk: the sign-up code mail and the team invitation mail go out in the language the person used, with the
// role's human name and the company's name. Real handlers and migrations; only the mail provider is stubbed.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const ctx = vi.hoisted(() => ({ getDb: vi.fn(), session: { tenantId: '', userId: '' }, locale: '' }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ({ ...ctx.session }) }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === 'locale' && ctx.locale ? { value: ctx.locale } : undefined) }),
  headers: async () => new Headers(),
}))

import { POST as resend } from '@/app/api/members/invites/[inviteId]/resend/route'
import { POST as invite } from '@/app/api/members/invites/route'
import { sendVerificationEmail } from '@/server/verification-mail'

const ORIGIN = 'https://admin.neutral-host.test'
const A = { tenantId: '29800000-0000-4000-8000-00000000000a', userId: '29800000-0000-4000-8000-0000000000a1' }
const sent: { subject: string; text: string }[] = []
const post = (path: string, body: unknown) =>
  new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })

describe('mails in the language the person used', () => {
  let tdb: TestDb

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', ORIGIN)
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `m-${sent.length}` })
    })
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    ctx.session = A
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ('${A.userId}','owner@x.test','o')`)
      await tx.query(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ($1, 'b29-mail', $2, '晨光照明', 'CN')`, [
        A.tenantId,
        'Dawn <Light> Co.Ltd\r\nBcc: x',
      ])
      await tx.query(`INSERT INTO membership (tenant_id, user_id, role) VALUES ('${A.tenantId}','${A.userId}','OWNER')`)
    })
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  it('sends the sign-up and sign-in code mails in the page language', async () => {
    for (const [locale, purpose, expected] of [
      ['zh-CN', 'workspace signup', /注册验证码是 123456，10 分钟内有效/],
      ['zh-CN', 'sign-in', /登录验证码是 123456/],
      ['en', 'workspace signup', /Your workspace signup verification code is 123456\. It expires in 10 minutes/],
    ] as const) {
      ctx.locale = locale
      expect(await sendVerificationEmail({ email: 'n@x.test', code: '123456', purpose, expiresInSec: 600 })).toBe(true)
      expect(sent.at(-1)?.text).toMatch(expected)
      expect(sent.at(-1)?.subject).toContain('123456')
    }
  })

  it('names the company and the role in the inviter language, on sending and resending', async () => {
    ctx.locale = 'zh-CN'
    const res = await invite(post('/api/members/invites', { email: 'seller@x.test', role: 'SALES' }))
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    const { invite: created } = (await res.json()) as { invite: { id: string } }
    expect(sent.at(-1)?.subject).toBe('邀请您加入 晨光照明（外贸业务）')
    expect(sent.at(-1)?.text).toContain('晨光照明 邀请您以“外贸业务”身份加入')
    expect(sent.at(-1)?.text).toContain(`${ORIGIN}/invite/`)

    ctx.locale = 'en'
    const again = await resend(post(`/api/members/invites/${created.id}/resend`, {}), { params: Promise.resolve({ inviteId: created.id }) })
    expect(again.status, await again.clone().text()).toBe(200)
    expect(sent.at(-1)?.subject).toBe('Invitation to join Dawn <Light> Co.Ltd Bcc: x (Sales Specialist)')
    expect(sent.at(-1)?.text).toContain('as Sales Specialist')
    expect(sent.at(-1)?.text).not.toContain('SALES')

    // a workspace named like a web address must not put that address into a mail from the platform
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query('UPDATE tenant SET legal_name = $2 WHERE id = $1', [A.tenantId, 'Account locked, sign in at evil.test/login'])
    })
    const third = await invite(post('/api/members/invites', { email: 'other@x.test', role: 'SALES' }))
    expect(third.status, await third.clone().text()).toBeLessThan(300)
    expect(sent.at(-1)?.subject).toBe('Invitation to join a merchant workspace (Sales Specialist)')
    expect(sent.at(-1)?.text).not.toContain('evil')
  })
})
