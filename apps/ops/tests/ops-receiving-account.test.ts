// The platform's receiving account: only PLATFORM_ADMIN reads and saves it here, each save is audited (real migrations).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { GET, POST } from '../src/app/api/ops/wallet-metering/receiving-account/route'

const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === OPS_SESSION_COOKIE && cookie.value ? { name, value: cookie.value } : undefined) }),
}))

const ADMIN = '14050000-0000-4000-8000-000000000001'
const OPS = '14050000-0000-4000-8000-000000000002'
const ORIGIN = 'http://ops.test'
const ACCOUNT = { accountName: 'Example Test Company', bankName: 'Test Bank', accountNumber: 'TEST0000123456', swiftBic: 'testmykl', currency: 'USD' }

let tdb: TestDb
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role']) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}
const save = async (body: Record<string, unknown>) =>
  (await POST(new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })))
    .status
const sql = <R = Record<string, unknown>>(role: string, text: string) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query(`SET LOCAL ROLE ${role}`)
    return (await tx.query<R>(text)).rows
  })

beforeAll(async () => {
  vi.stubEnv('APP_PROFILE', 'local')
  tdb = await createTestDb()
  globalForOpsDb.__platformOpsDb = Promise.resolve(createEntryDb(tdb.appDriver, 'ops'))
  await sql(
    'app_platform',
    `INSERT INTO user_account (id, email, display_name) VALUES ('${ADMIN}', '1@staff.test', 'admin'), ('${OPS}', '2@staff.test', 'ops')`,
  )
  await sql('app_platform', `INSERT INTO staff_account (user_id, role) VALUES ('${ADMIN}', 'PLATFORM_ADMIN'), ('${OPS}', 'OPERATIONS')`)
}, 120_000)

afterAll(async () => {
  globalForOpsDb.__platformOpsDb = undefined
  vi.unstubAllEnvs()
  await tdb?.close()
})

describe('platform receiving account', () => {
  it('is saved and read by a platform administrator only, with an audit row per save', async () => {
    await as(OPS, 'OPERATIONS')
    expect((await GET()).status).toBe(403)
    expect(await save({ ...ACCOUNT, reason: 'first account' })).toBe(403)

    await as(ADMIN, 'PLATFORM_ADMIN')
    expect(await (await GET()).json()).toEqual({ account: null })
    expect(await save({ ...ACCOUNT, accountNumber: '', reason: 'first account' })).toBe(400)
    expect(await save({ ...ACCOUNT })).toBe(400)
    expect(await save({ ...ACCOUNT, reason: 'first account' })).toBe(200)
    expect(await save({ ...ACCOUNT, bankName: 'Other Test Bank', reason: 'bank changed' })).toBe(200)
    expect(await (await GET()).json()).toMatchObject({ account: { ...ACCOUNT, swiftBic: 'TESTMYKL', bankName: 'Other Test Bank' } })

    const audit = await sql<{ action: string; reason: string }>(
      'app_platform',
      "SELECT action, access_reason AS reason FROM audit_log WHERE target_type = 'platform_receiving_account' ORDER BY created_at",
    )
    expect(audit.map((r) => r.action)).toEqual(['wallet.receiving_account_saved', 'wallet.receiving_account_saved'])
  })

  it('cannot be deleted by the platform role, and a merchant session cannot change it', async () => {
    await expect(sql('app_platform', 'DELETE FROM platform_receiving_account')).rejects.toThrow(/permission denied/)
    await expect(sql('app_user', "UPDATE platform_receiving_account SET bank_name = 'x'")).rejects.toThrow(/permission denied/)
    expect(await sql('app_user', 'SELECT bank_name FROM platform_receiving_account')).toHaveLength(1)
  })
})
