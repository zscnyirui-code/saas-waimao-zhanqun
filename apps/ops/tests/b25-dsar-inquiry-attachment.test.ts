// Batch 25: a buyer's inquiry file is kept in the database (db/<id>), so the buyer's export carries its bytes and erasure,
// which removes them with the row, does not report it as a file left in outside storage.
import { createHash } from 'node:crypto'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { buildBuyerExport, eraseBuyer } from '../src/server/dsar-buyer-data'

const id = (n: number) => `b2500000-4444-4000-8000-${String(n).padStart(12, '0')}`
const [TENANT, CONTACT, INQUIRY, FILE, STAFF] = [id(1), id(2), id(3), id(4), id(5)] as const
const BYTES = Buffer.from('%PDF-1.4 drawing')

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
const platform = <T>(fn: Parameters<typeof db.asPlatform<T>>[1]) => db.asPlatform({ staffId: STAFF, reason: 'test: seed and read back' }, fn)

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'ops')
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(`INSERT INTO user_account(id, email, display_name) VALUES ($1,'staff@b25.test','Staff')`, [STAFF])
    await tx.query(`INSERT INTO staff_account(user_id, role) VALUES ($1,'PLATFORM_ADMIN')`, [STAFF])
    await tx.query(
      `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'b25-dsar', 'b25', 'b25', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await tx.query(`INSERT INTO contact(id, tenant_id, name, email) VALUES ($1,$2,'Ana','ana@b25.test')`, [CONTACT, TENANT])
    await tx.query(`INSERT INTO inquiry(id, tenant_id, contact_id, channel, buyer_email, message) VALUES ($1,$2,$3,'MANUAL','ana@b25.test','See file')`, [
      INQUIRY,
      TENANT,
      CONTACT,
    ])
    await tx.query(
      `INSERT INTO inquiry_attachment(id, tenant_id, inquiry_id, file_name, mime_type, size_bytes, sha256, storage_key)
       VALUES ($1,$2,$3,'bay.pdf','application/pdf',$4,$5,$6)`,
      [FILE, TENANT, INQUIRY, BYTES.length, createHash('sha256').update(BYTES).digest('hex'), `db/${FILE}`],
    )
    await tx.query(`INSERT INTO inquiry_attachment_file(attachment_id, tenant_id, content) VALUES ($1,$2,$3)`, [FILE, TENANT, BYTES])
  })
})

afterAll(async () => {
  await tdb?.close()
})

it("puts the file's bytes into the buyer's export and counts nothing as left behind on erasure", async () => {
  const exported = await platform((tx) => buildBuyerExport(tx, { tenantId: TENANT, buyer: { contactId: CONTACT }, requestRef: 'CSR-1' }))
  expect(JSON.parse(exported.file).data.attachments).toMatchObject([{ file_name: 'bay.pdf', file_base64: BYTES.toString('base64') }])

  const erased = await platform((tx) => eraseBuyer(tx, TENANT, { contactId: CONTACT }))
  expect(erased).toMatchObject({ filesLeft: 0, objectKeys: [] })
  const left = await platform(async (tx) => (await tx.query('SELECT 1 FROM inquiry_attachment_file')).rows)
  expect(left).toEqual([])
})
