// Ledger #17 /customers/directory and #58 /mobile/lists: hand a customer to a colleague, file a buyer privacy request,
// and read the failed rows of a real contact import. Real route handlers, migrations and `admin` database entry;
// only the signed-in session is supplied. Requests are the ones the two pages send.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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

import { GET as contactDetail } from '@/app/api/crm/contacts/[contactId]/route'
import { POST as importContacts } from '@/app/api/crm/contacts/import/route'
import { GET as listContacts } from '@/app/api/crm/contacts/route'
import { CRM_DIRECTORY_ENDPOINTS, normalizeImportFailuresPayload } from '@/app/customers/directory/contacts-directory-model'
import { parseContactsPayload } from '@/app/mobile/lists/mobile-lists-model'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.neutral-host.test'
const uid = (n: number) => `a1750000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B] = [uid(1), uid(2)]
const [OWNER, SALES, VIEWER, ADMIN, OUTSIDER] = [uid(11), uid(12), uid(13), uid(14), uid(15)]
const [HANDED, REFUSED, BUYER] = [uid(21), uid(22), uid(23)]
const as = (userId: string, tenantId = A) => {
  ctx.session = { tenantId, userId }
}

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
/** A route that does not exist answers 404, exactly as the running app does. */
async function call(file: string, method: 'GET' | 'POST', path: string, params: Record<string, string>, body?: unknown): Promise<Response> {
  const source = `../src/app/api/crm/contacts/${file}/route.ts`
  if (!existsSync(fileURLToPath(new URL(source, import.meta.url)))) return new Response('no such route', { status: 404 })
  const handler = ((await import(/* @vite-ignore */ source)) as Partial<Record<string, Handler>>)[method]
  if (!handler) return new Response('no such method', { status: 405 })
  const init = body === undefined ? { method } : { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }
  return handler(new Request(`${ORIGIN}${path}`, init), { params: Promise.resolve(params) })
}
const handover = (contactId: string, body: unknown) => call('[contactId]/handover', 'POST', `/api/crm/contacts/${contactId}/handover`, { contactId }, body)
const privacy = (contactId: string, body: unknown) =>
  call('[contactId]/privacy-requests', 'POST', CRM_DIRECTORY_ENDPOINTS.privacyRequest(contactId), { contactId }, body)
const privacyList = (contactId: string) => call('[contactId]/privacy-requests', 'GET', CRM_DIRECTORY_ENDPOINTS.privacyRequest(contactId), { contactId })
const failures = (jobId: string, page = 1, pageSize = 10) =>
  call('import/[jobId]/failures', 'GET', CRM_DIRECTORY_ENDPOINTS.importFailures(jobId, page, pageSize), { jobId })
const importCsv = (csv: string) =>
  importContacts(
    new Request(`${ORIGIN}/api/crm/contacts/import`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ csv, dataSource: 'Trade fair list' }),
    }),
  )
const contacts = async () => {
  const res = await listContacts(new Request(`${ORIGIN}/api/crm/contacts?pageSize=100`))
  expect(res.status).toBe(200)
  return (await res.json()) as { items: { id: string; ownerId: string | null }[]; activeImportJobId?: string | null }
}
const ownerOf = async (contactId: string) => {
  as(OWNER)
  const listed = (await contacts()).items.find((c) => c.id === contactId)?.ownerId
  const read = await contactDetail(new Request(`${ORIGIN}/api/crm/contacts/${contactId}`), { params: Promise.resolve({ contactId }) })
  expect((await read.json()).contact.ownerId).toBe(listed)
  return listed
}
const refused = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status)
  expect(await res.json()).toMatchObject({ code })
}

describe('#17 / #58 customer handover, buyer privacy requests and import failures', () => {
  let tdb: TestDb
  const rows = <T extends Record<string, unknown>>(text: string, params: unknown[]) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(text, params)).rows
    })
  const handoffs = (contactId: string) =>
    rows<{ actor_id: string; metadata: unknown }>("SELECT actor_id, metadata FROM audit_log WHERE action = 'contact.handoff' AND target_id = $1", [contactId])

  /** Turns on the authenticator for a member and returns a code that is valid now. */
  async function authenticator(userId: string) {
    const db = createEntryDb(tdb.appDriver, 'admin')
    const { base32Key } = await enrollMerchantTotpFactorInDb(db, { userId, accountEmail: `${userId}@t.test`, env: totpEnv() })
    await confirmMerchantTotpFactorInDb(db, { userId, code: computeMerchantTotpCodeAt(base32Key, Date.now() - 30_000), env: totpEnv() })
    return computeMerchantTotpCodeAt(base32Key)
  }

  beforeAll(async () => {
    vi.stubEnv('SESSION_SECRET', 'test-only-session-material-0123456789')
    vi.stubEnv('DATABASE_URL', 'postgres://fixture.invalid/crm')
    tdb = await createTestDb()
    ctx.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    await tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      for (const [id, slug] of [
        [A, 'acme-crm'],
        [B, 'other-crm'],
      ]) {
        await tx.query(
          `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
          [id, slug],
        )
      }
      for (const [id, tenant, role] of [
        [OWNER, A, 'OWNER'],
        [SALES, A, 'SALES'],
        [VIEWER, A, 'VIEWER'],
        [ADMIN, A, 'ADMIN'],
        [OUTSIDER, B, 'OWNER'],
      ]) {
        await tx.query('INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, $3)', [id, `${id}@t.test`, `${role} ${tenant === A ? 'A' : 'B'}`])
        await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenant, id, role])
      }
      for (const [id, email] of [
        [HANDED, 'handed@buyer.test'],
        [REFUSED, 'refused@buyer.test'],
        [BUYER, 'buyer@buyer.test'],
      ]) {
        await tx.query("INSERT INTO contact (id, tenant_id, name, email, source, created_by) VALUES ($1, $2, 'Buyer', $3, 'MANUAL', $4)", [id, A, email, OWNER])
      }
    })
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
  })

  describe('handover (POST /api/crm/contacts/[contactId]/handover)', () => {
    it('the mobile dialog offers the real colleagues of this workspace', async () => {
      as(OWNER)
      const members = parseContactsPayload(await contacts(), 'Contact')?.members ?? []
      expect(members.map((m) => m.rawId).sort()).toEqual([OWNER, SALES, ADMIN].sort())
    })

    it('changes the owner after a re-read and records who handed over, to whom and why', async () => {
      expect(await ownerOf(HANDED)).toBe(OWNER)
      const res = await handover(HANDED, { targetAssigneeId: SALES, note: 'Call the buyer on Thursday' })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ toMemberId: SALES, toMemberName: 'SALES A', note: 'Call the buyer on Thursday' })
      expect(await ownerOf(HANDED)).toBe(SALES)
      expect(await handoffs(HANDED)).toMatchObject([{ actor_id: OWNER, metadata: { toMemberId: SALES, note: 'Call the buyer on Thursday' } }])
    })

    it('refuses a viewer, another workspace, a colleague who cannot take it and incomplete input, and changes nothing', async () => {
      const valid = { targetAssigneeId: SALES, note: 'Please follow up' }
      as(VIEWER)
      await refused(await handover(REFUSED, valid), 403, 'forbidden')
      as(OUTSIDER, B)
      await refused(await handover(REFUSED, { ...valid, targetAssigneeId: OUTSIDER }), 404, 'not_found')
      as(OWNER)
      for (const body of [
        { ...valid, targetAssigneeId: OUTSIDER },
        { ...valid, targetAssigneeId: VIEWER },
        { ...valid, targetAssigneeId: 'role:sales-lead' },
        { ...valid, note: '   ' },
        { note: valid.note },
      ]) {
        await refused(await handover(REFUSED, body), 400, 'invalid_input')
      }
      expect(await ownerOf(REFUSED)).toBe(OWNER)
      expect(await handoffs(REFUSED)).toEqual([])
    })
  })

  describe('buyer privacy requests (/api/crm/contacts/[contactId]/privacy-requests)', () => {
    type Listed = { requests: { receiptId: string; action: string; status: string; requestedAtIso: string }[] }
    const listed = async () => {
      as(OWNER)
      const res = await privacyList(BUYER)
      expect(res.status).toBe(200)
      return ((await res.json()) as Listed).requests
    }

    it('asks for an authenticator first, and refuses a viewer, another workspace and invalid input without storing anything', async () => {
      const erase = { action: 'erase', verificationCode: '123456' }
      as(ADMIN)
      await refused(await privacy(BUYER, erase), 409, 'two_factor_required')
      as(VIEWER)
      await refused(await privacy(BUYER, erase), 403, 'forbidden')
      as(OUTSIDER, B)
      await refused(await privacy(BUYER, erase), 404, 'not_found')
      as(ADMIN)
      for (const body of [{ ...erase, action: 'archive' }, { ...erase, verificationCode: '12ab56' }, { action: 'erase' }]) {
        await refused(await privacy(BUYER, body), 400, 'invalid_input')
      }
      expect(await listed()).toEqual([])
    })

    it('stores an export and an erasure request as submitted; a wrong or already used code stores nothing', async () => {
      const code = await authenticator(OWNER)
      as(OWNER)
      await refused(await privacy(BUYER, { action: 'export', verificationCode: code === '000000' ? '111111' : '000000' }), 401, 'unauthenticated')
      expect(await listed()).toEqual([])

      const exported = await privacy(BUYER, { action: 'export', verificationCode: code })
      expect(exported.ok).toBe(true)
      const receipt = await exported.json()
      // No data package is produced here, so the receipt must not claim one is ready.
      expect(receipt).toMatchObject({ receiptId: expect.stringMatching(/\S/), action: 'export', status: 'SUBMITTED' })
      expect(Number.isNaN(Date.parse(receipt.requestedAtIso))).toBe(false)

      await refused(await privacy(BUYER, { action: 'export', verificationCode: code }), 401, 'unauthenticated')
      expect(await listed()).toMatchObject([{ receiptId: receipt.receiptId, action: 'export', status: 'SUBMITTED' }])

      const salesCode = await authenticator(SALES)
      as(SALES)
      const erased = await privacy(BUYER, { action: 'erase', verificationCode: salesCode })
      expect(erased.ok).toBe(true)
      const erasure = await erased.json()
      expect(erasure).toMatchObject({ action: 'erase', status: 'SUBMITTED' })
      // The merchant answers for buyer data, so the owner sees what a colleague filed; newest first.
      expect((await listed()).map((r) => [r.receiptId, r.action])).toEqual([
        [erasure.receiptId, 'erase'],
        [receipt.receiptId, 'export'],
      ])

      as(OUTSIDER, B)
      await refused(await privacyList(BUYER), 404, 'not_found')
    })
  })

  describe('import failures (GET /api/crm/contacts/import/[jobId]/failures)', () => {
    let skippedJob = ''

    it('the directory points at the import just made and its skipped rows can be read page by page', async () => {
      as(OWNER)
      const res = await importCsv('email,name\nfresh@buyer.test,Fresh\nbuyer@buyer.test,Known\nfresh@buyer.test,Again')
      expect(await res.json()).toEqual({ imported: 1, skipped: 2 })
      skippedJob = (await contacts()).activeImportJobId ?? ''
      expect(skippedJob).not.toBe('')

      const read = await failures(skippedJob)
      expect(read.status).toBe(200)
      const page = normalizeImportFailuresPayload(await read.json())
      // Row numbers count data rows from 1, as on the import preview page.
      expect(page).toMatchObject({ page: 1, pageSize: 10, total: 2 })
      expect(page?.items.map((r) => [r.rowNumber, r.field])).toEqual([
        [2, 'email'],
        [3, 'email'],
      ])
      for (const item of page?.items ?? []) expect(item.reason).not.toBe('')

      const second = await (await failures(skippedJob, 2, 1)).json()
      expect(second).toMatchObject({ jobId: skippedJob, page: 2, pageSize: 1, total: 2, items: [{ rowNumber: 3 }] })
    })

    it('an import refused for a bad row stores no contact but says which row was wrong', async () => {
      as(OWNER)
      const before = (await contacts()).items.length
      const res = await importCsv('email,name\ngood@buyer.test,Good\nnot-an-address,Bad')
      await refused(res, 400, 'invalid_input')
      const after = await contacts()
      expect(after.items).toHaveLength(before)
      const jobId = after.activeImportJobId ?? ''
      expect(jobId).not.toBe('')
      expect(jobId).not.toBe(skippedJob)
      const page = normalizeImportFailuresPayload(await (await failures(jobId)).json())
      expect(page?.items.map((r) => [r.rowNumber, r.field])).toEqual([[2, 'email']])
      // D4-06: the append-only audit log never holds a CSV cell.
      expect(await rows('SELECT id FROM audit_log WHERE tenant_id = $1 AND metadata::text LIKE $2', [A, '%not-an-address%'])).toEqual([])
    })

    it('is closed to a viewer and unknown to another workspace', async () => {
      expect(skippedJob).not.toBe('')
      as(VIEWER)
      await refused(await failures(skippedJob), 403, 'forbidden')
      expect((await contacts()).activeImportJobId ?? null).toBeNull()
      as(OUTSIDER, B)
      expect((await contacts()).activeImportJobId ?? null).toBeNull()
      await refused(await failures(skippedJob), 404, 'not_found')
      await refused(await failures('not-a-batch'), 404, 'not_found')
    })
  })
})
