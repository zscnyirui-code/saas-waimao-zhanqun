// FRZ-04 验收：每张租户表都有“用甲租户身份读写乙租户数据被拒”的断言（任务验收标准第二条）。
// 按 table_registry 逐表生成，不手写表名：以后新加的租户表自动纳入。
//
// 做法（每张表一个最后回滚的事务，库所有者身份）：
//   1. 关掉这张表上的用户触发器，去掉 CHECK、非空（主键列除外）与除 tenant_id → tenant 以外的外键——
//      这样能在不知道业务规则的情况下，给甲、乙各造一行“只填了租户”的数据；
//   2. 恢复强制行级安全，再以商户角色（甲的在任所有者、甲的程序会话、甲的空用户会话）和买家端角色（只对 public_read 的表）探测：
//      读乙的行、改乙的行、删乙的行、插一行写着乙的、把甲的行改成乙的。
//   判定：读、改、删只能看到 0 行或被拒绝权限（42501）；插入与“改成乙”只能以 42501（没有权限，或违反行级安全的 WITH CHECK）失败。
//   触发器已关、约束已去掉，所以 42501 以外的结果（成功，或 23xxx 约束错误——它们在行级安全检查之后才查）都说明隔离漏了。
// 期望值来自 DATABASE.md §3 第 1、2、5 条、方案 §4.5 与原则五，不取自实现。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null

const A = 'f0420000-0000-4000-8000-00000000000a'
const B = 'f0420000-0000-4000-8000-00000000000b'
const UA = 'f0420000-1111-4000-8000-00000000000a'
const UB = 'f0420000-1111-4000-8000-00000000000b'

/** 统稿新增的租户表：这些表建好之后也必须在逐表探测的名单里（R-095、R-098、R-126、R-128） */
const NEW_TENANT_TABLES = ['product_setting', 'fact_derivation_source', 'payment_limit', 'quote_comment'] as const

let t: TestDb
const q = <R>(sql: string, params: unknown[] = []) => t.admin.query<R>(sql, params).then((r) => r.rows)
const ident = (s: string): string => `"${s.replace(/"/g, '""')}"`

class Rollback extends Error {}
async function rolledBack<T>(fn: (tx: Queryable) => Promise<T>): Promise<T> {
  let out: T | undefined
  try {
    await t.admin.transaction(async (tx) => {
      out = await fn(tx)
      throw new Rollback()
    })
  } catch (e) {
    if (!(e instanceof Rollback)) throw e
  }
  return out as T
}

let sp = 0
type Outcome = { ok: true; rowCount: number; rows: Record<string, unknown>[] } | { ok: false; code: string; message: string }
async function attempt(tx: Queryable, sql: string, params: unknown[] = []): Promise<Outcome> {
  const name = `iso_${++sp}`
  await tx.query(`SAVEPOINT ${name}`)
  try {
    const r = await tx.query<Record<string, unknown>>(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${name}`)
    return { ok: true, rowCount: r.rowCount, rows: r.rows }
  } catch (e) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`)
    return { ok: false, code: (e as { code?: string }).code ?? '?', message: (e as Error).message }
  }
}

interface Reg {
  table_name: string
  public_read: boolean
}
interface ColInfo {
  name: string
  type: string
  notnull: boolean
  has_default: boolean
  identity: boolean
  generated: boolean
  is_pk: boolean
}

/** 给不能留空的列造一个合类型的值（只用于主键里没有默认值的列与分区键） */
function valueFor(col: ColInfo, partitionValue: string | null): string {
  if (partitionValue !== null) return `'${partitionValue}'::timestamptz`
  const ty = col.type
  if (ty === 'uuid') return 'gen_random_uuid()'
  if (ty === 'text' || ty.startsWith('character varying')) return `('p' || replace(gen_random_uuid()::text, '-', ''))`
  const ch = /^character\((\d+)\)$/.exec(ty)
  if (ch) return `left(upper(replace(gen_random_uuid()::text, '-', '')), ${Number(ch[1])})`
  if (['integer', 'smallint', 'bigint'].includes(ty)) return `(floor(random() * 30000) + 1)::${ty}`
  if (ty === 'date') return 'current_date'
  if (ty.startsWith('timestamp')) return 'now()'
  if (ty === 'boolean') return 'false'
  if (ty === 'jsonb' || ty === 'json') return `'{}'::${ty}`
  if (ty === 'bytea') return `'\\x00'::bytea`
  if (ty.startsWith('numeric')) return '0'
  if (ty.endsWith('[]')) return `'{}'::${ty}`
  throw new Error(`不会给类型 ${ty} 的必填列 ${col.name} 造值`)
}

interface Probe {
  violations: string[]
  setupError: string | null
  ownVisible: boolean | null
}

const SESSIONS = [
  { key: '成员', user: UA, initiator: 'MEMBER' },
  { key: '程序', user: '', initiator: 'SYSTEM' },
  { key: '空用户', user: '', initiator: '' },
] as const

async function probeTable(reg: Reg): Promise<Probe> {
  const table = reg.table_name
  const T = ident(table)
  return rolledBack(async (tx) => {
    const violations: string[] = []
    // ---------- 1. 造数（库所有者，回滚即复原） ----------
    const cols = (
      await tx.query<ColInfo>(
        `SELECT a.attname::text AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS notnull, a.atthasdef AS has_default,
                a.attidentity <> '' AS identity, a.attgenerated <> '' AS generated,
                EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisprimary AND a.attnum = ANY (i.indkey)) AS is_pk
           FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
        [table],
      )
    ).rows
    const partKey = (
      await tx.query<{ col: string; lower: string }>(
        `SELECT a.attname::text AS col,
                (SELECT substring(pg_get_expr(ch.relpartbound, ch.oid) FROM 'FROM \\(''([^'']+)''\\)') FROM pg_inherits i JOIN pg_class ch ON ch.oid = i.inhrelid
                  WHERE i.inhparent = p.partrelid ORDER BY ch.relname LIMIT 1) AS lower
           FROM pg_partitioned_table p JOIN pg_attribute a ON a.attrelid = p.partrelid AND a.attnum = p.partattrs[0]
          WHERE p.partrelid = $1::regclass`,
        [table],
      )
    ).rows[0]
    const setup = async (): Promise<string | null> => {
      const steps: string[] = [`ALTER TABLE ${T} DISABLE TRIGGER USER`, `ALTER TABLE ${T} NO FORCE ROW LEVEL SECURITY`]
      const cons = (
        await tx.query<{ conname: string; contype: string; tenant_only_fk: boolean }>(
          `SELECT con.conname::text AS conname, con.contype::text AS contype,
                  (con.contype = 'f' AND con.confrelid = 'tenant'::regclass AND cardinality(con.conkey) = 1
                   AND (SELECT a.attname FROM pg_attribute a WHERE a.attrelid = con.conrelid AND a.attnum = con.conkey[1]) = 'tenant_id') AS tenant_only_fk
             FROM pg_constraint con WHERE con.conrelid = $1::regclass AND con.contype IN ('c', 'f', 'x') AND con.conparentid = 0`,
          [table],
        )
      ).rows
      for (const c of cons) if (!c.tenant_only_fk) steps.push(`ALTER TABLE ${T} DROP CONSTRAINT ${ident(c.conname)}`)
      for (const c of cols) {
        // 生成列（例如由 url 推出的 url_host）也去掉非空：造数时源列为空，生成值也为空
        if (c.notnull && !c.is_pk && c.name !== 'tenant_id' && !c.identity && c.name !== partKey?.col) {
          steps.push(`ALTER TABLE ${T} ALTER COLUMN ${ident(c.name)} DROP NOT NULL`)
        }
      }
      for (const s of steps) {
        const r = await attempt(tx, s)
        if (!r.ok) return `${s} → ${r.code} ${r.message}`
      }
      return null
    }
    const setupError = await setup()
    if (setupError) return { violations, setupError, ownVisible: null }

    const required = cols.filter((c) => (c.is_pk && !c.has_default && !c.identity && c.name !== 'tenant_id') || c.name === partKey?.col)
    const insertSql = (tenantParam: string): string => {
      const names = ['tenant_id', ...required.map((c) => c.name)]
      const values = [tenantParam, ...required.map((c) => valueFor(c, c.name === partKey?.col ? (partKey?.lower ?? null) : null))]
      return `INSERT INTO ${T} (${names.map(ident).join(', ')}) VALUES (${values.join(', ')})`
    }
    for (const tenant of [A, B]) {
      // 甲、乙两行只差租户：不含 tenant_id 的唯一约束（NULLS NOT DISTINCT）会让第二行撞上第一行，撞上哪条就去掉哪条再试
      let r = await attempt(tx, insertSql('$1::uuid'), [tenant])
      for (let i = 0; i < 5 && !r.ok && r.code === '23505'; i++) {
        const name = /unique constraint "([^"]+)"/.exec(r.message)?.[1]
        if (!name) break
        const asConstraint = await attempt(tx, `ALTER TABLE ${T} DROP CONSTRAINT ${ident(name)} CASCADE`)
        if (!asConstraint.ok) await attempt(tx, `DROP INDEX ${ident(name)} CASCADE`)
        r = await attempt(tx, insertSql('$1::uuid'), [tenant])
      }
      if (!r.ok) return { violations, setupError: `造数失败：${r.code} ${r.message}`, ownVisible: null }
    }
    const restore = await attempt(tx, `ALTER TABLE ${T} FORCE ROW LEVEL SECURITY`)
    if (!restore.ok) return { violations, setupError: `恢复强制行级安全失败：${restore.message}`, ownVisible: null }

    const updatable = (
      await tx.query<{ c: string }>(
        `SELECT a.attname::text AS c FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
            AND a.attgenerated = '' AND a.attidentity = '' AND a.attname <> 'tenant_id' AND has_column_privilege('app_user', $1::regclass, a.attnum, 'UPDATE')
          ORDER BY a.attnum LIMIT 1`,
        [table],
      )
    ).rows[0]?.c
    const setCol = ident(updatable ?? 'tenant_id')

    const denied = (o: Outcome): boolean => !o.ok && o.code === '42501'
    const zeroOrDenied = (o: Outcome, what: string, who: string): void => {
      if (o.ok) {
        const n = o.rows.length > 0 && 'n' in (o.rows[0] ?? {}) ? Number(o.rows[0]?.n) : o.rowCount
        if (n !== 0) violations.push(`${table}［${who}］${what}：碰到了乙租户的 ${n} 行`)
      } else if (o.code !== '42501') {
        violations.push(`${table}［${who}］${what}：报错 ${o.code}（${o.message}），应当是 0 行或 42501`)
      }
    }
    const mustDeny = (o: Outcome, what: string, who: string): void => {
      if (!denied(o))
        violations.push(`${table}［${who}］${what}：${o.ok ? `执行成功（影响 ${o.rowCount} 行）` : `报错 ${o.code}（${o.message}）`}，应当以 42501 被拒`)
    }
    const setCtx = async (role: string, user: string, initiator: string): Promise<void> => {
      await tx.query(`SET LOCAL ROLE ${role}`)
      await tx.query(
        `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', $3, true),
                set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
        [A, user, initiator],
      )
    }

    // ---------- 2. 商户角色：甲的三种会话 ----------
    let ownVisible: boolean | null = null
    for (const s of SESSIONS) {
      await setCtx('app_user', s.user, s.initiator)
      zeroOrDenied(await attempt(tx, `SELECT count(*)::int AS n FROM ${T} WHERE tenant_id = $1`, [B]), '读', s.key)
      zeroOrDenied(await attempt(tx, `UPDATE ${T} SET ${setCol} = ${setCol} WHERE tenant_id = $1`, [B]), '改', s.key)
      zeroOrDenied(await attempt(tx, `DELETE FROM ${T} WHERE tenant_id = $1`, [B]), '删', s.key)
      mustDeny(await attempt(tx, insertSql('$1::uuid'), [B]), '插入一行写着乙租户', s.key)
      const moved = await attempt(tx, `UPDATE ${T} SET tenant_id = $1 WHERE tenant_id = $2`, [B, A])
      if (!(denied(moved) || (moved.ok && moved.rowCount === 0))) mustDeny(moved, '把甲的行改成乙的', s.key)
      if (s.key === '成员') {
        const own = await attempt(tx, `SELECT count(*)::int AS n FROM ${T} WHERE tenant_id = $1`, [A])
        ownVisible = own.ok ? Number(own.rows[0]?.n) > 0 : null
      }
      await tx.query('RESET ROLE')
    }

    // ---------- 3. 买家端：只对登记了 public_read 的表 ----------
    if (reg.public_read) {
      await setCtx('app_public', '', '')
      zeroOrDenied(await attempt(tx, `SELECT count(*)::int AS n FROM ${T} WHERE tenant_id = $1`, [B]), '读', '买家端')
      zeroOrDenied(await attempt(tx, `UPDATE ${T} SET ${setCol} = ${setCol} WHERE tenant_id = $1`, [B]), '改', '买家端')
      mustDeny(await attempt(tx, `DELETE FROM ${T} WHERE tenant_id = $1`, [B]), '删（买家端不给 DELETE）', '买家端')
      mustDeny(await attempt(tx, insertSql('$1::uuid'), [B]), '插入一行写着乙租户', '买家端')
      await tx.query('RESET ROLE')
    }
    return { violations, setupError: null, ownVisible }
  })
}

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${A}', 'frz04-iso-a', 'Iso A Co', '隔离甲', 'VN', 'lighting', '1.0'),
      ('${B}', 'frz04-iso-b', 'Iso B Co', '隔离乙', 'MY', 'lighting', '1.0');
    INSERT INTO user_account (id, email, display_name) VALUES ('${UA}', 'iso-a@example.com', '甲老板'), ('${UB}', 'iso-b@example.com', '乙老板');
    INSERT INTO membership (tenant_id, user_id, role) VALUES ('${A}', '${UA}', 'OWNER'), ('${B}', '${UB}', 'OWNER');
    RESET ROLE;`)
}, 180_000)
afterAll(async () => {
  await t.close()
})

describe.skipIf(!FULL)('每张租户表：用甲租户的身份读写乙租户的数据被拒（逐表生成）', () => {
  it('统稿新增的租户表（product_setting、fact_derivation_source、payment_limit、quote_comment）登记为 TENANT，纳入逐表探测', async () => {
    const names = (await q<Reg>(`SELECT table_name, public_read FROM table_registry WHERE kind = 'TENANT'`)).map((r) => r.table_name)
    expect(NEW_TENANT_TABLES.filter((n) => !names.includes(n))).toEqual([])
  })

  it('登记为 TENANT 的表逐一探测：读、改、删乙的行一行也碰不到，插入或改成乙的行以 42501 被拒', async () => {
    const regs = await q<Reg>(`SELECT table_name, public_read FROM table_registry WHERE kind = 'TENANT' AND table_name <> 'tenant' ORDER BY table_name`)
    expect(regs.length, '租户表的数量（审计时 153 张，含 tenant）').toBeGreaterThan(140)

    const violations: string[] = []
    const setupErrors: string[] = []
    let withOwnSelect = 0
    let ownSeen = 0
    for (const reg of regs) {
      const r = await probeTable(reg)
      violations.push(...r.violations)
      if (r.setupError) setupErrors.push(`${reg.table_name}：${r.setupError}`)
      if (r.ownVisible !== null) {
        withOwnSelect++
        if (r.ownVisible) ownSeen++
      }
    }
    expect(setupErrors, '这些表没法造出探测用的数据（测试方法本身的问题，需要测试方处理）').toEqual([])
    expect(violations, '跨租户读写没有被拒').toEqual([])
    // 探测不是空转：甲的成员会话至少在大多数表上看得见甲自己那一行（同样的写法，换成乙就看不见）
    expect(ownSeen, `甲的成员会话在 ${withOwnSelect} 张可读的表里只看见了 ${ownSeen} 张的本租户行`).toBeGreaterThan(withOwnSelect * 0.5)
  }, 600_000)

  it('tenant 表自身：甲读不到、改不了、删不了乙这一行，也不能新建租户', async () => {
    const v = await rolledBack(async (tx) => {
      const out: string[] = []
      for (const s of SESSIONS) {
        await tx.query('SET LOCAL ROLE app_user')
        await tx.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', $3, true)`, [
          A,
          s.user,
          s.initiator,
        ])
        const read = await attempt(tx, 'SELECT count(*)::int AS n FROM tenant WHERE id = $1', [B])
        if (read.ok && Number(read.rows[0]?.n) !== 0) out.push(`［${s.key}］读到了乙租户`)
        const upd = await attempt(tx, 'UPDATE tenant SET display_name_zh = display_name_zh WHERE id = $1', [B])
        if (upd.ok && upd.rowCount !== 0) out.push(`［${s.key}］改到了乙租户`)
        if (!upd.ok && upd.code !== '42501') out.push(`［${s.key}］改乙租户报 ${upd.code}`)
        const del = await attempt(tx, 'DELETE FROM tenant WHERE id = $1', [B])
        if (del.ok && del.rowCount !== 0) out.push(`［${s.key}］删到了乙租户`)
        if (!del.ok && del.code !== '42501') out.push(`［${s.key}］删乙租户报 ${del.code}`)
        const ins = await attempt(
          tx,
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ('frz04-iso-x', 'X', '冒建', 'VN', 'lighting', '1.0')`,
        )
        if (!(!ins.ok && ins.code === '42501')) out.push(`［${s.key}］新建租户没有以 42501 被拒：${ins.ok ? '成功' : ins.code}`)
        await tx.query('RESET ROLE')
      }
      return out
    })
    expect(v).toEqual([])
  })
})
