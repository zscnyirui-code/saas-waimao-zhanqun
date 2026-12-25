// 服务器上的员工验证器绑定脚本：绑定后在生产构建环境下用生成的动态码经真实登录函数登录，其他员工不受影响。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import type { Db } from '../../../packages/db/src/index.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing.ts'
import { enrollOpsStaffFromCli } from '../../../packages/db-repositories/scripts/enroll-ops-staff-totp.ts'
import { authenticateOpsStaffWithTotpInDb, computeOpsStaffTotpCodeAt } from '../../../packages/db-repositories/src/ops-staff-auth-factor-repo.ts'

const ADMIN = '7e000000-0000-4000-8000-000000000001'
const OTHER = '7e000000-0000-4000-8000-000000000002'
const ENV = { NODE_ENV: 'production', APP_PROFILE: 'local' }

let tdb: TestDb
let db: Db

const enrol = async (...argv: string[]) => {
  const lines: string[] = []
  const code = await enrollOpsStaffFromCli(db, argv, (line) => lines.push(line), ENV)
  const out = lines.join('\n')
  return { code, out, key: /Setup key: ([A-Z2-7]+)/.exec(out)?.[1] ?? '' }
}
const signIn = (email: string, totpCode: string, now = Date.now()) => authenticateOpsStaffWithTotpInDb(db, { email, totpCode, now, env: ENV })
const rows = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
  })
const authRows = <T>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_auth')
    await tx.query("SELECT set_config('app.user_id', $1, true)", [ADMIN])
    return (await tx.query<T & Record<string, unknown>>(sql, params)).rows
  })
const factorCount = async (userId: string) =>
  (await db.asAuth({ userId }, (tx) => tx.query("SELECT 1 FROM auth_factor WHERE kind = 'TOTP' AND user_id = $1", [userId]))).rows.length
const storedSeed = async () => (await authRows('SELECT secret_enc FROM auth_factor WHERE user_id = $1', [ADMIN]))[0]

beforeAll(async () => {
  tdb = await createTestDb({ engine: 'pglite', cache: false })
  db = createEntryDb(tdb.appDriver, 'ops')
  await rows(`INSERT INTO user_account (id, email, display_name) VALUES
    ('${ADMIN}', 'admin@enrol.test', 'Admin'), ('${OTHER}', 'other@enrol.test', 'Other')`)
  await rows(`INSERT INTO staff_account (user_id, role) VALUES ('${ADMIN}', 'PLATFORM_ADMIN'), ('${OTHER}', 'SUPPORT')`)
}, 120_000)

afterAll(async () => {
  await tdb?.close()
})

describe('enroll-ops-staff-totp script', () => {
  it('enrols one named staff member who can then sign in, and leaves others alone', async () => {
    const first = await enrol('admin@enrol.test')
    expect(first.code).toBe(0)
    expect(first.out).toContain('otpauth://totp/')
    expect([await factorCount(ADMIN), await factorCount(OTHER)]).toEqual([1, 0])

    const good = computeOpsStaffTotpCodeAt(first.key)
    const wrong = good === '000000' ? '111111' : '000000'
    expect(await signIn('admin@enrol.test', wrong)).toMatchObject({ ok: false, errorCode: 'totp_mismatch' })
    expect(await signIn('admin@enrol.test', good)).toMatchObject({ ok: true, factorSource: 'auth_factor' })
    expect(await signIn('other@enrol.test', good)).toMatchObject({ ok: false })
    const audit = await rows("SELECT 1 FROM login_event WHERE user_id = $1 AND event = 'FACTOR_ADDED' AND app = 'OPS'", [ADMIN])
    expect(audit).toHaveLength(1)
  })

  it('keeps an existing factor unless --replace is given, and only takes existing staff', async () => {
    const before = await storedSeed()
    const again = await enrol('admin@enrol.test')
    expect(again.code).toBe(1)
    expect(again.key).toBe('')
    expect(await storedSeed()).toEqual(before)

    const replaced = await enrol('admin@enrol.test', '--replace')
    expect(replaced.code).toBe(0)
    const later = Date.now() + 60_000
    expect(await signIn('admin@enrol.test', computeOpsStaffTotpCodeAt(replaced.key, later), later)).toMatchObject({ ok: true })

    expect((await enrol('nobody@enrol.test')).code).toBe(1)
    expect([await factorCount(ADMIN), await factorCount(OTHER)]).toEqual([1, 0])
  })
})
