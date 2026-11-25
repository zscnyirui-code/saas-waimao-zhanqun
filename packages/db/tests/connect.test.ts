// 应用启动时的连接身份核对，以及口令摘要的算法。
// 这里要换着身份连同一个库，只有进程内的 PGlite 能做到（它的初始身份是超级用户，可以任意切会话身份）；
// 真实库上这段核对由各应用启动时实际走到。
import { PGlite } from '@electric-sql/pglite'
import { vector } from '@electric-sql/pglite-pgvector'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertAppIdentity, DB_ENTRIES, type DbEntry } from '../src/connect.ts'
import { pgliteDriver, pgliteTypeOptions } from '../src/driver.ts'
import { loadMigrations, migrateUp } from '../src/migrations.ts'
import { alterRolePasswordSql, scramMatches, scramVerifier } from '../src/scram.ts'

let pg: PGlite
const as = async (role: string): Promise<{ query: (sql: string) => Promise<{ rows: unknown[] }> }> => {
  await pg.exec(`SET SESSION AUTHORIZATION ${role}`)
  return { query: (sql: string) => pg.query(sql) }
}

beforeAll(async () => {
  pg = new PGlite({ extensions: { vector }, ...pgliteTypeOptions })
  await pg.waitReady
  await pg.exec('CREATE ROLE app_owner LOGIN CREATEROLE CREATEDB; CREATE EXTENSION IF NOT EXISTS vector; ALTER SCHEMA public OWNER TO app_owner; SET SESSION AUTHORIZATION app_owner;')
  await migrateUp(pgliteDriver(pg), { files: loadMigrations() })
})
afterAll(async () => {
  await pg.close()
})

describe('应用启动时核对连接身份', () => {
  it('每类进程用自己的登录角色时通过', async () => {
    for (const [entry, def] of Object.entries(DB_ENTRIES)) {
      await expect(assertAppIdentity(await as(def.login), entry as DbEntry), entry).resolves.toBeUndefined()
    }
  })

  it('拿库所有者的连接串启动应用被拒绝', async () => {
    await expect(assertAppIdentity(await as('app_owner'), 'admin')).rejects.toThrow(/app_owner.*(拥有|建角色)/s)
  })

  it('拿超级用户的连接串启动应用被拒绝', async () => {
    await expect(assertAppIdentity(await as('postgres'), 'all')).rejects.toThrow(/超级用户/)
  })

  it('登录角色与进程类型对不上时被拒绝：买家端进程不能用能切到别的角色的连接', async () => {
    await expect(assertAppIdentity(await as('app_login'), 'edge')).rejects.toThrow(/可切换的角色/)
    await expect(assertAppIdentity(await as('app_login_worker'), 'edge')).rejects.toThrow(/可切换的角色/)
    await expect(assertAppIdentity(await as('app_login_edge'), 'admin')).rejects.toThrow(/可切换的角色/)
    await expect(assertAppIdentity(await as('app_login_ops'), 'worker')).rejects.toThrow(/可切换的角色/)
  })

  it('被直接授予了表权限的登录角色被拒绝', async () => {
    await pg.exec('SET SESSION AUTHORIZATION app_owner; CREATE TABLE identity_probe (id int); GRANT SELECT ON identity_probe TO app_login_ops;')
    try {
      await expect(assertAppIdentity(await as('app_login_ops'), 'ops')).rejects.toThrow(/直接授予/)
    } finally {
      await pg.exec('SET SESSION AUTHORIZATION app_owner; DROP TABLE identity_probe;')
    }
  })
})

describe('口令摘要（SCRAM-SHA-256）', () => {
  it('和 PostgreSQL 自己算出来的一致：取它存的盐和轮数重算，逐字节相同', async () => {
    await pg.exec("SET SESSION AUTHORIZATION postgres; SET password_encryption = 'scram-sha-256'; CREATE ROLE scram_probe LOGIN PASSWORD 'correct horse 电池';")
    const stored = await pg.query<{ rolpassword: string }>("SELECT rolpassword FROM pg_authid WHERE rolname = 'scram_probe'")
    const verifier = stored.rows[0]?.rolpassword ?? ''
    expect(verifier).toMatch(/^SCRAM-SHA-256\$\d+:/)
    expect(scramMatches(verifier, 'correct horse 电池')).toBe(true)
    expect(scramMatches(verifier, 'correct horse')).toBe(false)
  })

  it('发给服务器的是摘要，服务器原样存下，不含明文', async () => {
    const sql = alterRolePasswordSql('scram_probe', 's3cret-pass')
    expect(sql).not.toContain('s3cret-pass')
    await pg.exec(`SET SESSION AUTHORIZATION postgres; ${sql}`)
    const stored = await pg.query<{ rolpassword: string }>("SELECT rolpassword FROM pg_authid WHERE rolname = 'scram_probe'")
    expect(sql).toContain(stored.rows[0]?.rolpassword)
    expect(scramMatches(stored.rows[0]?.rolpassword, 's3cret-pass')).toBe(true)
  })

  it('每次生成的盐不同；角色名不合法或口令为空时拒绝', () => {
    expect(scramVerifier('x')).not.toBe(scramVerifier('x'))
    expect(() => alterRolePasswordSql("app_login'; DROP ROLE x; --", 'p')).toThrow(/角色名/)
    expect(() => scramVerifier('')).toThrow(/不能为空/)
  })
})
