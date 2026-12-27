// I5-04：客户抽屉读回执、下载数据文件。只有提交请求的本人、凭新的动态码、在有效期内拿得到文件；
// 同事、别的工作区、过期之后都拿不到。真实路由、迁移和 admin 数据库入口，只替换会话。
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const ctx = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: ctx.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => ctx.session }))

import { GET as drawerList } from '@/app/api/crm/contacts/[contactId]/privacy-requests/route'
import { POST as download } from '@/app/api/privacy/requests/[requestId]/download/route'
import { totpEnv } from '@/server/auth'
import { sendDueWeeklyReports } from '@/server/weekly-report-send'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a1240000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, OWNER, COLLEAGUE, OUTSIDER, NOFACTOR] = [uid(1), uid(2), uid(11), uid(12), uid(13), uid(14)] as const
const [CONTACT, TICKET, STAFF] = [uid(31), uid(41), uid(51)] as const
const FILE = '{"data":{"contact":[{"email":"ana@buyer.test"}]}}'
const keys = new Map<string, string>()

const as = (userId: string, tenantId: string = A) => {
  ctx.session = { tenantId, userId }
}
let clock = Date.now()
/** 每个动态码只能用一次：时钟往后走一步再算 */
const code = (userId: string) => {
  clock += 60_000
  vi.setSystemTime(clock)
  return computeMerchantTotpCodeAt(keys.get(userId) as string, clock)
}
const get = (stepUpCode: string, origin = ORIGIN) =>
  download(
    new Request(`${ORIGIN}/api/privacy/requests/${TICKET}/download`, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ stepUpCode }),
    }),
    { params: Promise.resolve({ requestId: TICKET }) },
  )
const drawer = () => drawerList(new Request(`${ORIGIN}/x`), { params: Promise.resolve({ contactId: CONTACT }) })

let tdb: TestDb
const platform = <T>(run: Parameters<TestDb['admin']['transaction']>[0] extends (tx: infer X) => unknown ? (tx: X) => Promise<T> : never) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return run(tx)
  })

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: clock })
  vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
  vi.stubEnv('DATABASE_URL', 'postgres://fixture.invalid/dsar')
  tdb = await createTestDb()
  const db = createEntryDb(tdb.appDriver, 'admin')
  ctx.getDb.mockResolvedValue(db)
  await platform(async (tx) => {
    for (const [id, slug] of [
      [A, 'dl-a'],
      [B, 'dl-b'],
    ]) {
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [id, slug],
      )
    }
    for (const [id, tenant, role] of [
      [OWNER, A, 'OWNER'],
      [COLLEAGUE, A, 'ADMIN'],
      [NOFACTOR, A, 'ADMIN'],
      [OUTSIDER, B, 'OWNER'],
      [STAFF, null, null],
    ]) {
      await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $2)', [id, `${id}@t.test`])
      if (tenant) await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
    }
    await tx.query("INSERT INTO contact (id, tenant_id, name, email, source) VALUES ($1, $2, 'Ana', 'ana@buyer.test', 'MANUAL')", [CONTACT, A])
    await tx.query(
      `INSERT INTO ticket (id, tenant_id, category, subject, source, opened_by, context)
       VALUES ($1, $2, 'DATA_SUBJECT_REQUEST', 'Buyer data export request', 'ADMIN', $3, $4::jsonb)`,
      [TICKET, A, OWNER, JSON.stringify({ privacyContactId: CONTACT, action: 'export' })],
    )
    await tx.query("INSERT INTO ticket_message (tenant_id, ticket_id, author_type, author_id, body) VALUES ($1, $2, 'STAFF', $3, 'Receipt: ready.')", [
      A,
      TICKET,
      STAFF,
    ])
    await tx.query(`INSERT INTO dsar_export_file (tenant_id, ticket_id, user_id, content, expires_at) VALUES ($1, $2, $3, $4, now() + interval '7 days')`, [
      A,
      TICKET,
      OWNER,
      FILE,
    ])
  })
  for (const userId of [OWNER, COLLEAGUE, OUTSIDER]) {
    const { base32Key } = await enrollMerchantTotpFactorInDb(db, { userId, accountEmail: `${userId}@t.test`, env: totpEnv() })
    await confirmMerchantTotpFactorInDb(db, { userId, code: computeMerchantTotpCodeAt(base32Key, clock - 30_000), env: totpEnv() })
    keys.set(userId, base32Key)
  }
}, 120_000)

afterAll(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('buyer request receipt and data file', () => {
  it('shows the requester the receipt and hands over the file with a fresh code, once per code', async () => {
    as(OWNER)
    const listed = (await (await drawer()).json()) as { requests: { replies: string[]; exportFileUntil: string | null }[] }
    expect(listed.requests[0]?.replies).toEqual(['Receipt: ready.'])
    expect(listed.requests[0]?.exportFileUntil).not.toBeNull()
    const used = code(OWNER)
    const res = await get(used)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment')
    expect(res.headers.get('cache-control')).toContain('no-store')
    expect(await res.text()).toBe(FILE)
    expect((await get(used)).status).toBe(401)
    expect((await get(code(OWNER), 'https://elsewhere.test')).status).toBe(403)
    const log = await platform(async (tx) => (await tx.query("SELECT actor_id FROM audit_log WHERE action = 'privacy.request.download'")).rows)
    expect(log).toEqual([{ actor_id: OWNER }])
  })

  it('refuses a colleague, another workspace, a member without an authenticator and a signed-out caller', async () => {
    as(COLLEAGUE)
    const listed = (await (await drawer()).json()) as { requests: { exportFileUntil: string | null }[] }
    expect(listed.requests[0]?.exportFileUntil).toBeNull()
    expect((await get(code(COLLEAGUE))).status).toBe(404)
    as(OUTSIDER, B)
    expect((await drawer()).status).toBe(404)
    expect((await get(code(OUTSIDER))).status).toBe(404)
    as(NOFACTOR)
    expect((await get('123456')).status).toBe(409)
    ctx.session = null
    expect((await get('123456')).status).toBe(401)
  })

  it('refuses the file once its time is over and no longer offers it', async () => {
    await platform((tx) => tx.query("UPDATE dsar_export_file SET expires_at = now() - interval '1 second'"))
    as(OWNER)
    expect((await get(code(OWNER))).status).toBe(404)
    const listed = (await (await drawer()).json()) as { requests: { replies: string[]; exportFileUntil: string | null }[] }
    expect(listed.requests[0]).toMatchObject({ replies: ['Receipt: ready.'], exportFileUntil: null })
  })

  it('deletes the bytes of an expired file from the hourly job; no merchant role may run the cleanup', async () => {
    const left = () => platform(async (tx) => (await tx.query('SELECT 1 FROM dsar_export_file')).rows.length)
    const expired = () =>
      platform(async (tx) => {
        await tx.query('DELETE FROM dsar_export_file')
        await tx.query(
          `INSERT INTO dsar_export_file (tenant_id, ticket_id, user_id, content, expires_at) VALUES ($1, $2, $3, $4, now() - interval '1 second')`,
          [A, TICKET, OWNER, FILE],
        )
      })
    await expired()
    // the database baseline (0960 retention channel): cleanup functions are for platform jobs only
    await expect(
      createEntryDb(tdb.appDriver, 'admin').asTenant({ tenantId: A, userId: COLLEAGUE, actor: 'MEMBER' }, (tx) =>
        tx.query('SELECT app_purge_dsar_export_files()'),
      ),
    ).rejects.toThrow()
    await sendDueWeeklyReports(createEntryDb(tdb.appDriver, 'worker'))
    expect(await left()).toBe(0)
  })
})
