// The platform's receiving account: only PLATFORM_ADMIN reads and saves it here, each save is audited (real migrations).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { OPS_SESSION_COOKIE, type OpsStaffSession, resolveOpsSessionSecret, signOpsSession } from '@/server/staff-session'
import type { Db } from '../../../packages/db/src/client.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import {
  computeOpsStaffTotpCodeAt,
  enrollOpsStaffTotpFactorInDb,
  generateOpsStaffTotpProvisioningBundle,
} from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'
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
let totpKey = ''
const globalForOpsDb = globalThis as unknown as { __platformOpsDb?: Promise<Db> }

async function as(staffId: string, role: OpsStaffSession['role']) {
  const now = Math.floor(Date.now() / 1000)
  const secret = resolveOpsSessionSecret()
  if (!secret) throw new Error('no secret')
  cookie.value = await signOpsSession({ staffId, email: `${staffId.slice(-1)}@staff.test`, role, mfaVerified: true, iat: now - 5, exp: now + 3600 }, secret)
}
/** A code the server has not seen yet: the replay mark is cleared as if the next 30 seconds had begun. */
async function freshCode(): Promise<string> {
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_auth')
    await tx.query("SELECT set_config('app.user_id', $1, true)", [ADMIN])
    await tx.query("UPDATE auth_factor SET sign_count = 0, last_used_at = NULL WHERE user_id = $1 AND kind = 'TOTP'", [ADMIN])
  })
  return computeOpsStaffTotpCodeAt(totpKey)
}
const post = async (body: Record<string, unknown>) => {
  const res = await POST(
    new Request(`${ORIGIN}/x`, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  )
  return { status: res.status, detail: ((await res.json()) as { detailCode?: string }).detailCode }
}
const current = async () => ((await (await GET()).json()) as { updatedAt: string | null }).updatedAt
/** What the panel sends: the fields, the version it loaded and a fresh authenticator code. */
const save = async (body: Record<string, unknown>) => (await post({ updatedAt: await current(), totpCode: await freshCode(), ...body })).status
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
  totpKey = generateOpsStaffTotpProvisioningBundle('1@staff.test').base32Key
  await enrollOpsStaffTotpFactorInDb(createEntryDb(tdb.appDriver, 'ops'), { staffId: ADMIN, base32Key: totpKey })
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
    expect(await (await GET()).json()).toEqual({ account: null, updatedAt: null })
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

  it('needs an unused authenticator code, and keeps the whole old and new account in the audit', async () => {
    await as(ADMIN, 'PLATFORM_ADMIN')
    const body = { ...ACCOUNT, bankName: 'Third Test Bank', reason: 'moved', updatedAt: await current() }
    expect(await post(body)).toEqual({ status: 400, detail: 'INVALID_TOTP_FORMAT' })
    const code = await freshCode()
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0')
    expect(await post({ ...body, totpCode: wrong })).toEqual({ status: 403, detail: 'TOTP_MISMATCH' })
    expect((await post({ ...body, totpCode: code })).status).toBe(200)
    expect(await post({ ...body, totpCode: code, updatedAt: await current() })).toEqual({ status: 403, detail: 'TOTP_MISMATCH' })

    const [last] = await sql<{ metadata: unknown }>(
      'app_platform',
      "SELECT metadata FROM audit_log WHERE target_type = 'platform_receiving_account' ORDER BY created_at DESC LIMIT 1",
    )
    const saved = { ...ACCOUNT, swiftBic: 'TESTMYKL' }
    expect(last?.metadata).toEqual({ before: { ...saved, bankName: 'Other Test Bank' }, after: { ...saved, bankName: 'Third Test Bank' } })
  })

  it('refuses a save over a change the administrator has not seen', async () => {
    await as(ADMIN, 'PLATFORM_ADMIN')
    const seen = await current()
    expect(await save({ ...ACCOUNT, bankName: 'First Admin Bank', reason: 'first admin' })).toBe(200)
    for (const updatedAt of [seen, null]) {
      expect(await save({ ...ACCOUNT, bankName: 'Second Admin Bank', reason: 'second admin', updatedAt })).toBe(409)
    }
    expect(await (await GET()).json()).toMatchObject({ account: { bankName: 'First Admin Bank' } })
  })

  it('checks an IBAN and takes wallet currencies only', async () => {
    await as(ADMIN, 'PLATFORM_ADMIN')
    const reason = 'format check'
    expect(await save({ ...ACCOUNT, accountNumber: 'GB82 WEST 1234 5698 7654 33', reason })).toBe(400)
    expect(await save({ ...ACCOUNT, currency: 'EUR', reason })).toBe(400)
    expect(await save({ ...ACCOUNT, accountNumber: 'GB82 WEST 1234 5698 7654 32', currency: 'SGD', reason })).toBe(200)
  })

  it('cannot be deleted by the platform role, and a merchant session cannot change it', async () => {
    await expect(sql('app_platform', 'DELETE FROM platform_receiving_account')).rejects.toThrow(/permission denied/)
    await expect(sql('app_user', "UPDATE platform_receiving_account SET bank_name = 'x'")).rejects.toThrow(/permission denied/)
    expect(await sql('app_user', 'SELECT bank_name FROM platform_receiving_account')).toHaveLength(1)
  })
})
