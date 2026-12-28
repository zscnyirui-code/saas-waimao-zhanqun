// Batch 30: a stored file that holds the workspace's records is only for someone who is still its owner; a file of the
// member's own records stays theirs.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { downloadPrivacyExport } from '@/server/privacy-requests'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const session = {} as { tenantId: string; userId: string }
const tickets: string[] = []

const sql = async (text: string, params: unknown[] = []) =>
  (
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return tx.query<Record<string, unknown>>(text, params)
    })
  ).rows
const download = (ticketId: string) => downloadPrivacyExport(db, session as never, ticketId)

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  const [t] = await sql(
    "INSERT INTO tenant (slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status) VALUES ('b30-file','b','b','SG','lighting','1.0','ACTIVE') RETURNING id::text AS id",
  )
  const [u] = await sql("INSERT INTO user_account (email,display_name) VALUES ('b30-file@example.test','b') RETURNING id::text AS id")
  Object.assign(session, { tenantId: String(t?.id), userId: String(u?.id) })
  await sql("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [session.tenantId, session.userId])
  for (const holdsWorkspace of [true, false]) {
    const [k] = await sql(
      `INSERT INTO ticket(tenant_id, category, subject, source, opened_by, context)
       VALUES ($1::uuid,'DATA_SUBJECT_REQUEST','d','ADMIN',$2::uuid,'{"kind":"portability"}') RETURNING id::text AS id`,
      [session.tenantId, session.userId],
    )
    tickets.push(String(k?.id))
    await sql(
      `INSERT INTO dsar_export_file(tenant_id,ticket_id,user_id,content,expires_at${holdsWorkspace ? ',holds_workspace' : ''})
       VALUES ($1::uuid,$2::uuid,$3::uuid,'{"n":1}', now()+interval '7 days'${holdsWorkspace ? ',true' : ''})`,
      [session.tenantId, k?.id, session.userId],
    )
  }
}, 120_000)
afterAll(async () => tdb?.close())

it('refuses the workspace file to a former owner, in the handler and in the database', async () => {
  const [workspace, personal] = tickets as [string, string]
  expect(await download(workspace)).toBe('{"n":1}')

  await sql("UPDATE membership SET role='ADMIN' WHERE user_id=$1::uuid", [session.userId])
  await expect(download(workspace)).rejects.toThrow('File not available')
  const seen = await db.asTenant({ ...session, actor: 'MEMBER' }, (tx) => tx.query<{ ticket_id: string }>('SELECT ticket_id::text FROM dsar_export_file'))
  expect(seen.rows.map((r) => r.ticket_id)).toEqual([personal])
  expect(await download(personal)).toBe('{"n":1}')
})
