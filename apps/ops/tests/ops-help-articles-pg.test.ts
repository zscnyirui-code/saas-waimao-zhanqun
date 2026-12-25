// A7-01：运营台建稿、发布、撤回帮助文章；商户只在发布期间读得到，无权角色与商户身份都写不了。
import { randomBytes, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST } from '../src/app/api/ops/help-articles/route'
import { OPS_SESSION_COOKIE, signOpsSession } from '../src/server/staff-session'

const { dbMock, cookieRef } = vi.hoisted(() => ({ dbMock: vi.fn(), cookieRef: { value: '' } }))
vi.mock('@/server/db', () => ({ getOpsDb: dbMock, hasConfiguredOpsDatabase: () => true }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE ? { name, value: cookieRef.value } : undefined) }),
}))

const ORIGIN = 'https://ops.example.test'
const TENANT = randomUUID()
const USER = randomUUID()
const signingHex = randomBytes(32).toString('hex')
let tdb: TestDb

async function asStaff(role: 'OPERATIONS' | 'SUPPORT') {
  const staffId = randomUUID()
  const email = `${role.toLowerCase()}-${staffId.slice(0, 8)}@ops.example.test`
  await platform(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${staffId}', '${email}', 'Staff', now())`)
  await platform(`INSERT INTO staff_account (user_id, role) VALUES ('${staffId}', '${role}')`)
  const now = Math.floor(Date.now() / 1000)
  cookieRef.value = await signOpsSession({ staffId, email, role, mfaVerified: true, iat: now - 10, exp: now + 600 }, signingHex)
}

const post = (body: Record<string, string>) =>
  POST(
    new Request(`${ORIGIN}/api/ops/help-articles`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  ).then((res) => res.status)

/** 造数据与核对：表都强制行级安全，要用平台角色 */
const platform = <T>(sql: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql)).rows
  })

/** 商户帮助页用的同一种身份读 */
const merchantSees = () =>
  createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: USER, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const { rows } = await tx.query<{ title: string }>(`SELECT title FROM help_article WHERE slug = 'bind-domain'`)
    return rows.map((r) => r.title)
  })

beforeAll(async () => {
  vi.stubEnv('OPS_SESSION_SECRET', signingHex)
  tdb = await createTestDb(await loadMigrations())
  dbMock.mockResolvedValue(createEntryDb(tdb.appDriver, 'ops'))
  await platform(`INSERT INTO tenant (id, slug, legal_name, display_name_zh, country) VALUES ('${TENANT}', 'help-co', 'Help Co', '帮助公司', 'MY')`)
  await platform(`INSERT INTO user_account (id, email, display_name, email_verified_at) VALUES ('${USER}', 'owner@help.example.test', 'Owner', now())`)
  await platform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ('${TENANT}', '${USER}', 'OWNER', 'ACTIVE')`)
}, 120_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('ops help articles', () => {
  const article = { slug: 'bind-domain', locale: 'en', context: 'task:bind_domain', title: 'Connect a domain', bodyMd: 'Step one.' }
  const key = { slug: 'bind-domain', locale: 'en' }

  it('is visible to merchants only while published, and every write is audited', async () => {
    await asStaff('OPERATIONS')
    expect(await post({ action: 'create', ...article })).toBe(201)
    expect(await merchantSees()).toEqual([])
    expect(await post({ action: 'create', ...article })).toBe(409)
    expect(await post({ action: 'update', ...article, title: 'Connect your domain' })).toBe(200)
    expect(await post({ action: 'publish', ...key })).toBe(200)
    expect(await merchantSees()).toEqual(['Connect your domain'])
    expect(await post({ action: 'unpublish', ...key })).toBe(200)
    expect(await merchantSees()).toEqual([])
    const audit = await platform<{ action: string }>(`SELECT action FROM audit_log WHERE target_type = 'help_article' ORDER BY action`)
    expect(audit.map((r) => r.action)).toEqual(['help_article.create', 'help_article.publish', 'help_article.unpublish', 'help_article.update'])
  })

  it('refuses a role without the right, and the merchant database role cannot write', async () => {
    await asStaff('SUPPORT')
    expect(await post({ action: 'publish', ...key })).toBe(403)
    const read = await GET()
    expect((await read.json()).canWrite).toBe(false)
    await expect(
      createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: TENANT, userId: USER, actor: 'MEMBER' }, (tx) =>
        tx.query(`UPDATE help_article SET title = 'x'`),
      ),
    ).rejects.toThrow()
    expect(await merchantSees()).toEqual([])
  })
})
