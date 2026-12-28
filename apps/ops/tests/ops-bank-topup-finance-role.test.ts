// R-046: manual top-ups belong to FINANCE_OPS (or PLATFORM_ADMIN). A finance colleague can open the slip and confirm (real migrations).
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { POST } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/confirm/route'
import { GET as SLIP } from '../src/app/api/ops/wallet-metering/topups/[topupRef]/slip/route'
import { GET } from '../src/app/api/ops/wallet-metering/topups/route'
import { merchantNoteText } from '../src/app/wallet-metering/wallet-metering-model'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const FINANCE = '0f600000-0000-4000-8000-000000000001'
const REVIEWER = '0f600000-0000-4000-8000-000000000002'
const TENANT = '0f600000-0000-4000-8000-0000000000aa'
const ORIGIN = 'http://ops.test'
const BYTES = Buffer.from('%PDF-1.4 slip')

let tdb: TestDb
let root = ''
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role']) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}

const list = async () => (await (await GET()).json()) as { canWrite: boolean; topups: { topupRef: string; hasSlip: boolean }[] }
const slip = (topupRef: string) => SLIP(new Request(`${ORIGIN}/x`), { params: Promise.resolve({ topupRef }) })
const confirm = (topupRef: string) =>
  POST(
    new Request(`${ORIGIN}/x`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantId: TENANT, bankReference: 'MBB-0001', amountMinor: '50000', reason: 'matched bank statement' }),
    }),
    { params: Promise.resolve({ topupRef }) },
  )

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  root = await mkdtemp(path.join(tmpdir(), 'ops-slip-'))
  vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
  const key = `wallets/${TENANT}/transfer-slips/${createHash('sha256').update(BYTES).digest('hex')}.pdf`
  await mkdir(path.dirname(path.join(root, 'objects', key)), { recursive: true })
  await writeFile(path.join(root, 'objects', key), BYTES)
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'finance-topup', 'A Co', 'A Co', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [TENANT],
    )
    await tx.query(`INSERT INTO user_account (id, email, display_name) VALUES ($1, '1@staff.test', 'finance'), ($2, '2@staff.test', 'reviewer')`, [
      FINANCE,
      REVIEWER,
    ])
    await tx.query(`INSERT INTO staff_account (user_id, role) VALUES ($1, 'FINANCE_OPS'), ($2, 'REVIEWER')`, [FINANCE, REVIEWER])
    await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [TENANT])
    await tx.query(`INSERT INTO topup (tenant_id, currency, method, amount_minor, note, slip_storage_key) VALUES ($1, 'USD', 'MANUAL', 50000, 'REF-1', $2)`, [
      TENANT,
      key,
    ])
  })
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
  await rm(root, { recursive: true, force: true })
})

describe('bank transfer confirmation by finance', () => {
  it('lets FINANCE_OPS open the slip and confirm, and still refuses REVIEWER', async () => {
    await as(REVIEWER, 'REVIEWER')
    const seen = await list()
    const ref = seen.topups[0]?.topupRef ?? ''
    expect(seen.canWrite).toBe(false)
    expect((await slip(ref)).status).toBe(403)
    expect((await confirm(ref)).status).toBe(403)

    await as(FINANCE, 'FINANCE_OPS')
    const mine = await list()
    expect(mine.canWrite).toBe(true)
    expect(mine.topups[0]?.hasSlip).toBe(true)
    expect((await slip(ref)).status).toBe(200)
    expect((await confirm(ref)).status).toBe(200)
    expect((await list()).topups).toEqual([])
  })

  it('shows the payer name without the internal marker', () => {
    expect(merchantNoteText('MBB-1 | payer:v1:Acme Ltd', 'Paid by')).toBe('MBB-1 | Paid by: Acme Ltd')
    expect(merchantNoteText('MBB-1 | note:v1:deposit', 'Paid by')).toBe('MBB-1 | deposit')
    expect(merchantNoteText('REF-1', 'Paid by')).toBe('REF-1')
  })
})
