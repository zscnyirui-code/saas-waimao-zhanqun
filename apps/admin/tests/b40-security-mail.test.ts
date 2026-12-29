// Batch 40: the security notice mail says which event happened, when (workspace time), and what to do if it was not the
// reader. Real migrations, triggers' own function and the real sweep; only the provider is stubbed.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import { sendDueNotificationMails } from '../src/server/notification-sweep.ts'

describe('batch 40 security notice mail', () => {
  let tdb: TestDb
  let tenant = ''
  let user = ''
  const sent: { subject: string; text: string }[] = []
  const sql = <R = Record<string, unknown>>(text: string, values: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<R>(text, values)).rows
    })
  const one = async (text: string, values: unknown[]) => (await sql<{ id: string }>(`${text} RETURNING id::text AS id`, values))[0]?.id ?? ''
  const sweep = () => sendDueNotificationMails(createEntryDb(tdb.appDriver, 'worker'))
  beforeAll(async () => {
    tdb = await createTestDb()
    tenant = await one(
      `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ('mailco', 'm', 'm', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [],
    )
    user = await one("INSERT INTO user_account (email, display_name) VALUES ('m@x.test', 'm')", [])
    await sql("UPDATE tenant SET time_zone = 'Asia/Kuala_Lumpur' WHERE id = $1::uuid", [tenant])
    await sql("UPDATE user_account SET preferred_locale = 'zh-CN' WHERE id = $1::uuid", [user])
    await tdb.admin.query(`CREATE OR REPLACE FUNCTION a6_activated_at() RETURNS timestamptz LANGUAGE sql AS 'SELECT now() - interval ''1 day'''`)
    await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, 'OWNER', 'ACTIVE')", [tenant, user])
    vi.stubEnv('RESEND_API_KEY', 'x'.repeat(8))
    vi.stubEnv('ADMIN_PUBLIC_ORIGIN', 'https://admin.neutral-host.test')
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body))
      return Response.json({ id: `m-${Math.random()}` })
    })
  }, 120_000)

  beforeEach(() => {
    sent.length = 0
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    await tdb?.close()
  })

  const emit = async (key: string, payload: Record<string, string>) => {
    await sql("SELECT a6_emit($1::uuid, 'security.alert', $2, $3::jsonb, ARRAY[]::text[], $4::uuid)", [tenant, key, JSON.stringify(payload), user])
    await sql("UPDATE notification_delivery SET not_before = now() WHERE status = 'QUEUED'")
    sent.length = 0
    await sweep()
    return sent[0]
  }

  it.each([
    ['sign_in_method', 'added', '新增了一种登录验证方式', '/settings/devices'],
    ['sign_in_method', 'removed', '移除了一种登录验证方式', '/settings/devices'],
    ['ownership_transfer', 'PENDING', '发起了工作区所有权转让', '/settings/ownership'],
    ['ownership_transfer', 'COMPLETED', '工作区所有权转让已完成', '/settings/ownership'],
  ])('says %s %s, when, and what to do', async (kind, event, what, path) => {
    const mail = await emit(`${kind}.${event}`, { kind, event })
    expect(mail?.subject).toContain(what)
    expect(mail?.text).toContain(what)
    expect(mail?.text).toMatch(/时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}（Asia\/Kuala_Lumpur）/)
    expect(mail?.text).toContain('如果不是你本人')
    expect(mail?.text).toContain(`https://admin.neutral-host.test${path}`)
    expect(mail?.text).not.toMatch(/IP|\d+\.\d+\.\d+\.\d+/)
  })
})
