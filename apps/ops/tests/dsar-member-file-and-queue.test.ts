// I5-04：还没人接手的请求也要出现在合规页的队列里；办结“已完成”后本人限时、凭本人身份读到数据文件，过期即删。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { exportOpsDsarDataFromDb, mutateOpsDsarInDb, readOpsDsarFromDb } from '../src/server/ops-dsar'
import { queryOpsOverviewMetricsFromDb } from '../src/server/ops-workbench-loader'

const id = (n: number) => `12410000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, OTHER, OWNER, COLLEAGUE, STAFF, TICKET] = [id(1), id(2), id(11), id(12), id(21), id(31)] as const
const staff = { staffId: STAFF, email: 'admin@file.test' }

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let admin: ReturnType<typeof createEntryDb>

const member = (userId: string, tenantId: string = TENANT) => ({ tenantId, userId, actor: 'MEMBER' as const })
const files = (userId: string, tenantId?: string) =>
  admin.asTenant(member(userId, tenantId), async (tx) => (await tx.query<{ content: string }>('SELECT content FROM dsar_export_file')).rows)
const openDsar = async () => (await queryOpsOverviewMetricsFromDb(db, STAFF)).queueCounts['compliance-dsar']
const act = (body: Record<string, unknown>) => mutateOpsDsarInDb(db, { ...staff, ticketId: TICKET, body: { reason: 'handling this request', ...body } })

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  admin = createEntryDb(tdb.appDriver, 'admin')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO user_account(id, email, display_name) VALUES ($1,'owner@file.test','Owner'), ($2,'colleague@file.test','Colleague'), ($3,'admin@file.test','Admin')`,
      [OWNER, COLLEAGUE, STAFF],
    )
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1,'PLATFORM_ADMIN')`, [STAFF])
    for (const [tenant, slug] of [
      [TENANT, 'file-a'],
      [OTHER, 'file-b'],
    ]) {
      await tx.query(
        `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
        [tenant, slug],
      )
    }
    await tx.query(`INSERT INTO membership(tenant_id, user_id, role) VALUES ($1,$2,'OWNER'), ($1,$3,'ADMIN'), ($4,$3,'OWNER')`, [
      TENANT,
      OWNER,
      COLLEAGUE,
      OTHER,
    ])
  })
  await admin.asTenant(member(OWNER), (tx) =>
    tx.query(
      `INSERT INTO ticket(id, tenant_id, category, subject, source, opened_by, context)
       VALUES ($1,$2,'DATA_SUBJECT_REQUEST','Data subject request: portability','ADMIN',$3,'{"kind":"portability"}')`,
      [TICKET, TENANT, OWNER],
    ),
  )
})
afterAll(async () => tdb.close())

describe('member data request', () => {
  it('is counted as open before anyone takes it, once while taken, and not after it is closed', async () => {
    expect(await openDsar()).toBe(1)
    await act({ action: 'take' })
    expect(await openDsar()).toBe(1)
    await act({ action: 'verify' })
    await exportOpsDsarDataFromDb(db, { ...staff, ticketId: TICKET, reason: 'handling this request' })
    expect(await files(OWNER)).toEqual([])
    await act({ action: 'close', outcome: 'COMPLETED', reply: 'Your file is ready.' })
    expect(await openDsar()).toBe(0)
  })

  it('gives the file to the requester only, until it expires, then deletes it', async () => {
    const mine = await files(OWNER)
    expect(mine).toHaveLength(1)
    expect(JSON.parse(mine[0]?.content ?? '{}').data.account[0].email).toBe('owner@file.test')
    expect(await files(COLLEAGUE)).toEqual([])
    expect(await files(COLLEAGUE, OTHER)).toEqual([])
    await expect(admin.asTenant(member(OWNER), (tx) => tx.query('DELETE FROM dsar_export_file'))).rejects.toThrow()

    await db.asPlatform({ staffId: STAFF, reason: 'test: age the file' }, (tx) =>
      tx.query(`UPDATE dsar_export_file SET expires_at = now() - interval '1 second'`),
    )
    expect(await files(OWNER)).toEqual([])
    await readOpsDsarFromDb(db, staff)
    expect(await db.asPlatform({ staffId: STAFF, reason: 'test: read back' }, async (tx) => (await tx.query('SELECT 1 FROM dsar_export_file')).rows)).toEqual(
      [],
    )
  })
})
