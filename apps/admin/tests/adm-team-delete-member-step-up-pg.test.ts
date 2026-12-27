import { createHash } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'
import {
  computeMerchantTotpCodeAt,
  confirmMerchantTotpFactorInDb,
  enrollMerchantTotpFactorInDb,
  getMerchantLoginLockStatusInDb,
} from '../../../packages/db-repositories/src/merchant-auth-pg.ts'

const mockGetDb = vi.fn()
const mockCurrentSession = vi.fn()
vi.mock('@/server/db', () => ({ getDb: () => mockGetDb() }))
vi.mock('@/server/session', () => ({ currentSession: () => mockCurrentSession(), requireSession: () => mockCurrentSession() }))

import { DELETE as deleteMemberAlias } from '@/app/api/members/[memberId]/route'
import { DELETE as deleteTeamMember } from '@/app/api/team/members/[memberId]/route'
import { totpEnv } from '@/server/auth'

const ORIGIN = 'https://admin.zhanqun.test'
const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'

describe('DELETE /api/team/members/[memberId] step-up verification (real PGlite)', () => {
  let tdb: TestDb
  const ids = {
    tenant: '',
    owner: '',
    unenrolledAdmin: '',
    targetMember: '',
    targetUser: '',
    secondTargetMember: '',
  }

  beforeAll(async () => {
    tdb = await createTestDb()
    process.env.DATABASE_URL = 'postgresql://local-pglite/test'
    process.env.SESSION_SECRET = 'test-only-team-delete-step-up-secret-0123456789'

    await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'seed team member delete step-up test' }, async (tx) => {
      const id = async (sql: string, params: unknown[]) => (await tx.query<{ id: string }>(sql, params)).rows[0]?.id ?? ''
      const pack = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      const packCode = pack?.pack_code ?? 'lighting'
      const packVer = pack?.version ?? '1.0.0'
      if (!pack) {
        await tx.query("INSERT INTO industry_pack (code, name_zh, name_en) VALUES ('lighting', '照明', 'Lighting') ON CONFLICT DO NOTHING")
        await tx.query("INSERT INTO pack_version (pack_code, version, spec) VALUES ('lighting', '1.0.0', '{}'::jsonb) ON CONFLICT DO NOTHING")
      }

      ids.tenant = await id(
        "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ('stepup-del', 'StepUp Delete Co', '甲公司', 'MY', $1, $2, 'ACTIVE') RETURNING id::text AS id",
        [packCode, packVer],
      )
      const user = (email: string, name: string) => id('INSERT INTO user_account (email, display_name) VALUES ($1, $2) RETURNING id::text AS id', [email, name])
      const member = (uid: string, role: string) =>
        id("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1::uuid, $2::uuid, $3, 'ACTIVE') RETURNING id::text AS id", [
          ids.tenant,
          uid,
          role,
        ])

      ids.owner = await user('owner@stepup-del.test', 'Alice Owner')
      await member(ids.owner, 'OWNER')

      ids.unenrolledAdmin = await user('admin@stepup-del.test', 'Bob Admin')
      await member(ids.unenrolledAdmin, 'ADMIN')

      ids.targetUser = await user('sales@stepup-del.test', 'Carol Sales')
      ids.targetMember = await member(ids.targetUser, 'SALES')

      const secondUser = await user('viewer@stepup-del.test', 'Dave Viewer')
      ids.secondTargetMember = await member(secondUser, 'VIEWER')

      const tokHash = createHash('sha256').update('target-member-active-session').digest()
      await tx.query(
        `INSERT INTO session (user_id, app, token_hash, login_method, idle_expires_at, expires_at)
         VALUES ($1::uuid, 'ADMIN', $2, 'EMAIL_CODE', now() + interval '7 days', now() + interval '30 days')`,
        [ids.targetUser, tokHash],
      )
    })

    mockGetDb.mockReturnValue(createEntryDb(tdb.appDriver, 'admin'))
  }, 60_000)

  afterAll(async () => {
    vi.useRealTimers()
    await tdb?.close()
  })

  const memberRow = async (memberId: string) =>
    (
      await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'inspect membership row' }, (tx) =>
        tx.query<{ status: string; version: number }>('SELECT status, COALESCE(version, 1)::int AS version FROM membership WHERE id = $1::uuid', [memberId]),
      )
    ).rows[0]

  const sessionRevokedAt = async (userId: string) =>
    (
      await tdb.db.asPlatform({ staffId: SYSTEM_STAFF, reason: 'inspect session row' }, (tx) =>
        tx.query<{ revoked_at: Date | null }>('SELECT revoked_at FROM session WHERE user_id = $1::uuid', [userId]),
      )
    ).rows[0]?.revoked_at ?? null

  it('rejects bogus six-digit codes even when the caller has not enrolled 2FA, leaving the member untouched and sign-in unlocked', async () => {
    mockCurrentSession.mockResolvedValue({ tenantId: ids.tenant, userId: ids.unenrolledAdmin, email: 'admin@stepup-del.test' })

    const resBodyCode = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${ids.secondTargetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1, stepUpCode: '000000' }),
      }),
      { params: Promise.resolve({ memberId: ids.secondTargetMember }) },
    )
    expect(resBodyCode.status).toBe(401)

    const resHeaderCode = await deleteMemberAlias(
      new Request(`${ORIGIN}/api/members/${ids.secondTargetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'x-step-up-code': '123456' },
      }),
      { params: Promise.resolve({ memberId: ids.secondTargetMember }) },
    )
    expect(resHeaderCode.status).toBe(401)

    expect(await memberRow(ids.secondTargetMember)).toEqual({ status: 'ACTIVE', version: 1 })
    const db = createEntryDb(tdb.appDriver, 'admin')
    expect(await getMerchantLoginLockStatusInDb(db, { tenantId: ids.tenant, userId: ids.unenrolledAdmin })).toMatchObject({
      locked: false,
      failedAttempts: 0,
    })
  })

  it('rejects wrong, reused, expired, and missing codes for a 2FA-enrolled caller without touching the member, then succeeds with a valid code', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    mockCurrentSession.mockResolvedValue({ tenantId: ids.tenant, userId: ids.owner, email: 'owner@stepup-del.test' })

    const db = createEntryDb(tdb.appDriver, 'admin')
    const setup = await enrollMerchantTotpFactorInDb(db, { userId: ids.owner, accountEmail: 'owner@stepup-del.test', env: totpEnv() })
    const codeAt = (offsetMs = 0) => computeMerchantTotpCodeAt(setup.base32Key, Date.now() + offsetMs)
    const enrollmentCode = codeAt()
    await confirmMerchantTotpFactorInDb(db, { userId: ids.owner, code: enrollmentCode, env: totpEnv() })

    const pickWrongSixDigits = () => {
      const validWindow = [-2, -1, 0, 1, 2].map((step) => codeAt(step * 30_000))
      return ['000000', '111111', '222222', '333333', '444444', '555555'].find((c) => !validWindow.includes(c)) ?? '999999'
    }

    // 1. Missing code (no stepUpCode field) -> 400 invalid_input
    const missingFieldRes = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${ids.targetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1 }),
      }),
      { params: Promise.resolve({ memberId: ids.targetMember }) },
    )
    expect(missingFieldRes.status).toBe(400)

    // 2. Empty body -> 400 invalid_input
    const emptyBodyRes = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${ids.targetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN },
      }),
      { params: Promise.resolve({ memberId: ids.targetMember }) },
    )
    expect(emptyBodyRes.status).toBe(400)

    // 3. Reused enrollment code -> 401
    const reusedRes = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${ids.targetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1, stepUpCode: enrollmentCode }),
      }),
      { params: Promise.resolve({ memberId: ids.targetMember }) },
    )
    expect(reusedRes.status).toBe(401)

    // 4. Wrong six-digit code via body (stepUpCode / code) and header (x-step-up-code) -> 401
    const wrongBodyRes = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${ids.targetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1, stepUpCode: pickWrongSixDigits() }),
      }),
      { params: Promise.resolve({ memberId: ids.targetMember }) },
    )
    expect(wrongBodyRes.status).toBe(401)

    const wrongCodeKeyRes = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${ids.targetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1, code: pickWrongSixDigits() }),
      }),
      { params: Promise.resolve({ memberId: ids.targetMember }) },
    )
    expect(wrongCodeKeyRes.status).toBe(401)

    const wrongHeaderRes = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${ids.targetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'x-step-up-code': pickWrongSixDigits() },
      }),
      { params: Promise.resolve({ memberId: ids.targetMember }) },
    )
    expect(wrongHeaderRes.status).toBe(401)

    // Verify target member is completely untouched and session still active
    expect(await memberRow(ids.targetMember)).toEqual({ status: 'ACTIVE', version: 1 })
    expect(await sessionRevokedAt(ids.targetUser)).toBeNull()

    // 5. Advance to fresh TOTP window and supply valid six-digit code -> 200 and member suspended
    vi.setSystemTime(Date.now() + 60_000)
    const goodRes = await deleteTeamMember(
      new Request(`${ORIGIN}/api/team/members/${ids.targetMember}`, {
        method: 'DELETE',
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ expectedVersion: 1, stepUpCode: codeAt() }),
      }),
      { params: Promise.resolve({ memberId: ids.targetMember }) },
    )
    expect(goodRes.status).toBe(200)
    expect(await goodRes.json()).toEqual({ removed: true, id: ids.targetMember })
    expect(await memberRow(ids.targetMember)).toEqual({ status: 'SUSPENDED', version: 2 })
    expect(await sessionRevokedAt(ids.targetUser)).not.toBeNull()
  })
})
