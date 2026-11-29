// FRZ-04 验收：0100–0940 按段修正中“三类旧写法”的收敛（FRZ04-AUDIT 第二节、整合顺序第 3 步）。期望值只取自规格：
//   R-035：`app_user_id() IS NULL` 不能再当“程序会话”放行——改调 app_is_program_session() 或显式拒绝空用户；
//          空用户会话（app_user、设了租户、没有用户、发起者不是 SYSTEM/BUYER）读写不到任何“本人或程序”专属的数据；
//          商户后台登录身份（app_login_admin）即使漏传用户、自称 SYSTEM 也不算程序。
//   R-038：内联角色（ARRAY['OWNER', …]、m.role = 'OWNER'）改调 app_member_can()；可授权格（业务的 quote.send）没授权不能发报价，
//          授权撤销后再发被拒（4.3“各裁定的新增断言”）；通知只能发给本租户 ACTIVE 成员。
//   R-041：租户级通知设置（notification_pref.user_id 为空）只许 member.manage 或程序会话写。
//   站点语言：硬编码的 15 种语言列表改为引用 app_site_locales()；原来受约束的列一个也不能丢了校验（不许删校验换通过）。
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SITE_LOCALES } from '../../core/src/index.ts'
import type { Queryable } from '../src/driver.ts'
import { createTestDb, type TestDb, testRange } from '../src/testing.ts'

const FULL = testRange() === null
const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations')

let t: TestDb
const q = <R>(sql: string, params: unknown[] = []) => t.admin.query<R>(sql, params).then((r) => r.rows)

const A = 'f0410000-0000-4000-8000-00000000000a'
const B = 'f0410000-0000-4000-8000-00000000000b'
const U_OWNER = 'f0410000-1111-4000-8000-000000000001'
const U_ADMIN = 'f0410000-1111-4000-8000-000000000002'
const U_SALES = 'f0410000-1111-4000-8000-000000000003'
const U_VIEWER = 'f0410000-1111-4000-8000-000000000004'
const U_SUSPENDED = 'f0410000-1111-4000-8000-000000000005'
const U_B = 'f0410000-1111-4000-8000-00000000000b'
const M_SALES = 'f0410000-6666-4000-8000-000000000003'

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
async function expectRejected(tx: Queryable, sql: string, params: unknown[], codes: readonly string[], label: string): Promise<void> {
  const name = `sp_${++sp}`
  await tx.query(`SAVEPOINT ${name}`)
  let code: string | undefined
  let message = ''
  try {
    await tx.query(sql, params)
  } catch (e) {
    code = (e as { code?: string }).code
    message = (e as Error).message
  }
  await tx.query(`ROLLBACK TO SAVEPOINT ${name}`)
  expect(code, `${label}：应当被拒绝（期望 SQLSTATE ${codes.join(' 或 ')}）${message ? `，实际报错：${message}` : '，实际执行成功'}`).toBeDefined()
  expect(codes, `${label}：SQLSTATE ${code}（${message}）`).toContain(code)
}
async function expectOk(tx: Queryable, sql: string, params: unknown[], label: string): Promise<number> {
  const name = `sp_${++sp}`
  await tx.query(`SAVEPOINT ${name}`)
  try {
    const r = await tx.query(sql, params)
    await tx.query(`RELEASE SAVEPOINT ${name}`)
    return r.rowCount
  } catch (e) {
    await tx.query(`ROLLBACK TO SAVEPOINT ${name}`)
    throw new Error(`${label}：应当成功，实际报错 ${(e as { code?: string }).code}：${(e as Error).message}`)
  }
}

/** 在当前事务里切成商户角色并设好上下文：user 为空串 = 没有用户；initiator 为空串 = 没设发起者 */
async function asTenantSession(tx: Queryable, tenant: string, user: string, initiator: string): Promise<void> {
  await tx.query('SET LOCAL ROLE app_user')
  await tx.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.initiator', $3, true),
            set_config('app.staff_id', '', true), set_config('app.access_reason', '', true)`,
    [tenant, user, initiator],
  )
}
const count = async (tx: Queryable, sql: string, params: unknown[] = []): Promise<number> => (await tx.query<{ n: number }>(sql, params)).rows[0]?.n ?? -1

beforeAll(async () => {
  t = await createTestDb()
  if (!FULL) return
  await t.admin.exec(`
    SET ROLE app_platform;
    INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES
      ('${A}', 'frz04-legacy-a', 'Legacy A Co', '遗留甲', 'MY', 'lighting', '1.0'),
      ('${B}', 'frz04-legacy-b', 'Legacy B Co', '遗留乙', 'SG', 'lighting', '1.0');
    INSERT INTO user_account (id, email, display_name) VALUES
      ('${U_OWNER}', 'legacy-owner@example.com', '甲老板'), ('${U_ADMIN}', 'legacy-admin@example.com', '甲管理员'),
      ('${U_SALES}', 'legacy-sales@example.com', '甲业务'), ('${U_VIEWER}', 'legacy-viewer@example.com', '甲只读'),
      ('${U_SUSPENDED}', 'legacy-suspended@example.com', '甲停用'), ('${U_B}', 'legacy-b@example.com', '乙老板');
    INSERT INTO membership (id, tenant_id, user_id, role) VALUES
      ('f0410000-6666-4000-8000-000000000001', '${A}', '${U_OWNER}', 'OWNER'),
      ('f0410000-6666-4000-8000-000000000002', '${A}', '${U_ADMIN}', 'ADMIN'),
      ('${M_SALES}', '${A}', '${U_SALES}', 'SALES'),
      ('f0410000-6666-4000-8000-000000000004', '${A}', '${U_VIEWER}', 'VIEWER'),
      ('f0410000-6666-4000-8000-000000000005', '${A}', '${U_SUSPENDED}', 'EDITOR'),
      ('f0410000-6666-4000-8000-00000000000b', '${B}', '${U_B}', 'OWNER');
    UPDATE membership SET status = 'SUSPENDED', suspended_at = now() WHERE user_id = '${U_SUSPENDED}';
    INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key, event_type) VALUES
      ('${A}', '${U_OWNER}', 'inquiry.received', '{}', 'legacy-owner-1', 'inquiry.received'),
      ('${A}', '${U_ADMIN}', 'inquiry.received', '{}', 'legacy-admin-1', 'inquiry.received'),
      ('${B}', '${U_B}', 'inquiry.received', '{}', 'legacy-b-1', 'inquiry.received');
    INSERT INTO notification_binding (tenant_id, user_id, channel, address) VALUES
      ('${A}', '${U_OWNER}', 'EMAIL', 'legacy-owner@example.com'), ('${A}', '${U_ADMIN}', 'EMAIL', 'legacy-admin@example.com');
    INSERT INTO push_subscription (tenant_id, user_id, endpoint_hash, subscription_enc) VALUES
      ('${A}', '${U_OWNER}', sha256('legacy-ep-owner'::bytea), '\\x01'), ('${A}', '${U_ADMIN}', sha256('legacy-ep-admin'::bytea), '\\x01');
    INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES
      ('${A}', NULL, '*', ARRAY['EMAIL']), ('${A}', '${U_OWNER}', '*', ARRAY['WEB_PUSH']), ('${A}', '${U_ADMIN}', '*', ARRAY['EMAIL']);
    RESET ROLE;`)
})
afterAll(async () => {
  await t.close()
})

// ---------------------------------------------------------------- R-035：空用户会话不能越权

describe.skipIf(!FULL)('R-035：`app_user_id() IS NULL` 不再等于“程序会话”，空用户会话读写不到本人或程序专属的数据', () => {
  it('库里没有一条行级安全策略把 `app_user_id() IS NULL` 当作放行条件', async () => {
    const pols = await q<{ t: string; p: string; qual: string | null; wc: string | null }>(
      `SELECT tablename::text AS t, policyname::text AS p, qual, with_check AS wc FROM pg_policies WHERE schemaname = 'public'`,
    )
    const permissive = /app_user_id\(\) IS NULL\)\s+OR\b|\bOR\s+\(app_user_id\(\) IS NULL\)/i
    const bad = pols.filter((r) => permissive.test(r.qual ?? '') || permissive.test(r.wc ?? '')).map((r) => `${r.t}.${r.p}`)
    expect(bad, '这些策略在没有用户时放行（失败即放开），应改调 app_is_program_session()').toEqual([])
  })

  it('0154 的迁移正文里不再出现 `app_user_id() IS NULL`（own_or_system 一类策略改调 app_is_program_session()）', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '0154_a6_notification.sql'), 'utf8').replace(/--[^\n\r]*/g, '')
    expect(sql.match(/app_user_id\s*\(\s*\)\s+IS\s+NULL/gi) ?? []).toEqual([])
    expect(sql).toMatch(/app_is_program_session\s*\(\s*\)/)
  })

  for (const [label, initiator] of [
    ['没设发起者', ''],
    ['自称 MEMBER 却没有用户', 'MEMBER'],
  ] as const) {
    it(`空用户会话（${label}）：看不到别人的通知、渠道绑定、推送订阅、个人偏好，也改不了、删不了`, async () => {
      const r = await rolledBack(async (tx) => {
        await asTenantSession(tx, A, '', initiator)
        return {
          notifications: await count(tx, 'SELECT count(*)::int AS n FROM notification'),
          bindings: await count(tx, 'SELECT count(*)::int AS n FROM notification_binding'),
          subscriptions: await count(tx, 'SELECT count(*)::int AS n FROM push_subscription'),
          personalPrefs: await count(tx, 'SELECT count(*)::int AS n FROM notification_pref WHERE user_id IS NOT NULL'),
          markedRead: (await tx.query('UPDATE notification SET read_at = now()')).rowCount,
          deletedBindings: (await tx.query('DELETE FROM notification_binding')).rowCount,
          deletedSubscriptions: (await tx.query('DELETE FROM push_subscription')).rowCount,
        }
      })
      expect(r).toEqual({ notifications: 0, bindings: 0, subscriptions: 0, personalPrefs: 0, markedRead: 0, deletedBindings: 0, deletedSubscriptions: 0 })
    })
  }

  it('空用户会话不能把渠道挂到所有者名下，也不能写租户级通知设置（R-041）', async () => {
    await rolledBack(async (tx) => {
      await asTenantSession(tx, A, '', '')
      await expectRejected(
        tx,
        `INSERT INTO notification_binding (tenant_id, user_id, channel, address) VALUES ($1, $2, 'TELEGRAM', '100200300')`,
        [A, U_OWNER],
        ['42501'],
        '空用户会话给所有者绑渠道',
      )
      await expectRejected(
        tx,
        `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, NULL, 'inquiry.received', ARRAY['EMAIL'])`,
        [A],
        ['42501'],
        '空用户会话写租户级通知设置',
      )
      await expectRejected(
        tx,
        `UPDATE notification_pref SET channels = ARRAY['WHATSAPP'] WHERE user_id IS NULL`,
        [],
        ['42501'],
        '空用户会话改租户级通知设置',
      ).catch(async () => {
        // 也可以由行级安全把行挡在可见范围外：此时改不到任何一行
        const n = await count(
          tx,
          `WITH u AS (UPDATE notification_pref SET channels = ARRAY['WHATSAPP'] WHERE user_id IS NULL RETURNING 1) SELECT count(*)::int AS n FROM u`,
        )
        expect(n, '空用户会话改租户级通知设置').toBe(0)
      })
    })
  })

  it('程序会话（app_user、无用户、SYSTEM）照常按租户分发：看得见本租户所有人的通知，仍然看不到别的租户', async () => {
    const r = await rolledBack(async (tx) => {
      await asTenantSession(tx, A, '', 'SYSTEM')
      return {
        program: (await tx.query<{ p: boolean }>('SELECT app_is_program_session() AS p')).rows[0]?.p,
        mine: await count(tx, 'SELECT count(*)::int AS n FROM notification'),
        other: await count(tx, 'SELECT count(*)::int AS n FROM notification WHERE tenant_id = $1', [B]),
        prefs: await count(tx, 'SELECT count(*)::int AS n FROM notification_pref'),
      }
    })
    expect(r).toEqual({ program: true, mine: 2, other: 0, prefs: 3 })
  })

  it('成员会话只看得见、改得了自己的通知（管理员也不例外）', async () => {
    const r = await rolledBack(async (tx) => {
      await asTenantSession(tx, A, U_ADMIN, 'MEMBER')
      return {
        visible: (await tx.query<{ user_id: string }>('SELECT user_id::text FROM notification')).rows.map((x) => x.user_id),
        touchedOwner: (await tx.query('UPDATE notification SET read_at = now() WHERE user_id = $1', [U_OWNER])).rowCount,
      }
    })
    expect(r).toEqual({ visible: [U_ADMIN], touchedOwner: 0 })
  })

  it('R-038 第 3 款：通知只能发给本租户 ACTIVE 成员——停用成员、别的租户的人都发不进去', async () => {
    await rolledBack(async (tx) => {
      await asTenantSession(tx, A, '', 'SYSTEM')
      await expectOk(
        tx,
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key, event_type) VALUES ($1, $2, 'inquiry.received', '{}', 'legacy-ok', 'inquiry.received')`,
        [A, U_OWNER],
        '程序会话给在任成员发通知',
      )
      await expectRejected(
        tx,
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key, event_type) VALUES ($1, $2, 'inquiry.received', '{}', 'legacy-susp', 'inquiry.received')`,
        [A, U_SUSPENDED],
        ['23514', '42501', '23503'],
        '给停用成员发通知',
      )
      await expectRejected(
        tx,
        `INSERT INTO notification (tenant_id, user_id, template_key, payload, dedupe_key, event_type) VALUES ($1, $2, 'inquiry.received', '{}', 'legacy-cross', 'inquiry.received')`,
        [A, U_B],
        ['23514', '42501', '23503'],
        '给别的租户的人发通知',
      )
    })
  })

  it('R-041：租户级通知设置只许 member.manage（所有者、管理员）或程序会话写；只读成员不行', async () => {
    await rolledBack(async (tx) => {
      await asTenantSession(tx, A, U_VIEWER, 'MEMBER')
      await expectRejected(
        tx,
        `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, NULL, 'inquiry.received', ARRAY['EMAIL'])`,
        [A],
        ['42501'],
        '只读成员写租户级通知设置',
      )
      await tx.query('RESET ROLE')
      await asTenantSession(tx, A, U_ADMIN, 'MEMBER')
      await expectOk(
        tx,
        `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, NULL, 'quote.viewed', ARRAY['EMAIL'])`,
        [A],
        '管理员写租户级通知设置',
      )
      await tx.query('RESET ROLE')
      await asTenantSession(tx, A, '', 'SYSTEM')
      await expectOk(
        tx,
        `INSERT INTO notification_pref (tenant_id, user_id, event_type, channels) VALUES ($1, NULL, 'quote.accepted', ARRAY['EMAIL'])`,
        [A],
        '程序会话写租户级通知设置',
      )
    })
  })

  it('“谁确认的”这类列（b_require_session_user）：空用户会话与程序会话都填不进成员编号（0300 的显式拒绝保持不变）', async () => {
    await rolledBack(async (tx) => {
      for (const initiator of ['', 'SYSTEM']) {
        await asTenantSession(tx, A, '', initiator)
        await expectRejected(
          tx,
          `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
           VALUES ($1, 'PDF', 'catalog.pdf', 'application/pdf', 10, repeat('a', 64), 'k/catalog.pdf', $2)`,
          [A, U_OWNER],
          ['42501'],
          `发起者为 ${JSON.stringify(initiator)} 的无用户会话替所有者填上传人`,
        )
        await tx.query('RESET ROLE')
      }
    })
  })
})

describe.skipIf(!FULL)('R-035：商户后台的登录身份即使漏传用户、自称 SYSTEM 也不算程序会话', () => {
  it('session_user = app_login_admin 时 app_is_program_session() 为假，通知一条也看不到', async (ctx) => {
    // 切换会话身份要求最初登录的是超级用户：PGlite 与内存桥（同一个 PGlite）可以，真实库上的测试连接做不到
    if (t.engine === 'real') ctx.skip()
    const r = await rolledBack(async (tx) => {
      await tx.query('SET LOCAL SESSION AUTHORIZATION app_login_admin')
      await asTenantSession(tx, A, '', 'SYSTEM')
      return {
        who: (await tx.query<{ s: string; c: string }>('SELECT session_user::text AS s, current_user::text AS c')).rows[0],
        program: (await tx.query<{ p: boolean }>('SELECT app_is_program_session() AS p')).rows[0]?.p,
        notifications: await count(tx, 'SELECT count(*)::int AS n FROM notification'),
      }
    })
    expect(r.who).toEqual({ s: 'app_login_admin', c: 'app_user' })
    expect(r.program).toBe(false)
    expect(r.notifications).toBe(0)
  })

  it('同样的上下文换成工作进程登录身份（app_login_worker）就是程序会话', async (ctx) => {
    if (t.engine === 'real') ctx.skip()
    const r = await rolledBack(async (tx) => {
      await tx.query('SET LOCAL SESSION AUTHORIZATION app_login_worker')
      await asTenantSession(tx, A, '', 'SYSTEM')
      return {
        program: (await tx.query<{ p: boolean }>('SELECT app_is_program_session() AS p')).rows[0]?.p,
        notifications: await count(tx, 'SELECT count(*)::int AS n FROM notification'),
      }
    })
    expect(r).toEqual({ program: true, notifications: 2 })
  })
})

// ---------------------------------------------------------------- R-038：内联角色改调 app_member_can()

const ROLE_ARRAY = /ARRAY\s*\[\s*'(OWNER|ADMIN|EDITOR|SALES|FINANCE|VIEWER)'(\s*,\s*'(OWNER|ADMIN|EDITOR|SALES|FINANCE|VIEWER)')*\s*\]/i
/** 0007 的镜像与判定函数本身就要写角色；它们之外不该再出现角色清单 */
const MIRROR_FUNCS = new Set(['app_roles', 'app_staff_roles', 'app_permission_marks', 'app_member_role', 'app_member_can'])

describe.skipIf(!FULL)('R-038：权限判断统一经 app_member_can()，不再内联角色清单', () => {
  it("除 0007 的镜像与判定函数外，没有函数正文把角色清单写死（ARRAY['OWNER', …]）", async () => {
    const fns = await q<{ name: string; f: string; src: string }>(
      `SELECT p.proname::text AS name, p.oid::regprocedure::text AS f, p.prosrc AS src FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'`,
    )
    const bad = fns.filter((f) => !MIRROR_FUNCS.has(f.name) && ROLE_ARRAY.test(f.src)).map((f) => f.f)
    expect(bad, '这些函数还在内联角色清单，应改调 app_member_can(tenant, perm)').toEqual([])
  })

  it("没有行级安全策略按 role = 'OWNER' 之类的字面量判断当前成员（0130 的 owner_only 改调 app_member_can(…, 'kyb.manage')）", async () => {
    const pols = await q<{ t: string; p: string; qual: string | null; wc: string | null }>(
      `SELECT tablename::text AS t, policyname::text AS p, qual, with_check AS wc FROM pg_policies WHERE schemaname = 'public'`,
    )
    const inline = /\brole\s*=\s*'(OWNER|ADMIN|EDITOR|SALES|FINANCE|VIEWER)'|\brole\s*=\s*ANY\s*\(\s*(ARRAY\[\s*)?'(OWNER|ADMIN|EDITOR|SALES|FINANCE|VIEWER)'/i
    const bad = pols.filter((r) => inline.test(r.qual ?? '') || inline.test(r.wc ?? '')).map((r) => `${r.t}.${r.p}`)
    expect(bad).toEqual([])
    const kyb = pols.filter((r) => ['kyb_case', 'kyb_document', 'beneficial_owner'].includes(r.t) && /app_member_can/.test(`${r.qual} ${r.wc}`))
    expect(new Set(kyb.map((r) => r.t)), '企业验证三张表的商户策略应经 app_member_can 判断 kyb.manage').toEqual(
      new Set(['kyb_case', 'kyb_document', 'beneficial_owner']),
    )
  })

  it('b_member_has_role（0300）与 e_require_member（0600）若保留，正文转调 app_member_can', async () => {
    const fns = await q<{ name: string; src: string }>(
      `SELECT p.proname::text AS name, p.prosrc AS src FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('b_member_has_role', 'e_require_member')`,
    )
    for (const f of fns) expect(f.src, `${f.name} 应转调 app_member_can`).toMatch(/app_member_can\s*\(/)
  })

  it('可授权格：业务（SALES）没有 quote.send 授权不能批准并发送报价；授权后可以；撤销后再发被拒', async () => {
    await rolledBack(async (tx) => {
      const newQuote = async (id: string) => {
        await asTenantSession(tx, A, U_SALES, 'MEMBER')
        await expectOk(
          tx,
          `INSERT INTO quote (id, tenant_id, kind, currency, created_by) VALUES ($1, $2, 'QUOTE', 'USD', $3)`,
          [id, A, U_SALES],
          '业务建报价草稿（quote.create 为 W）',
        )
        await expectOk(
          tx,
          `INSERT INTO quote_line (tenant_id, quote_id, description, quantity, unit_price_minor, price_source) VALUES ($1, $2, 'LED panel 600x600', 10, 1500, 'MANUAL')`,
          [A, id],
          '业务加报价行',
        )
        await tx.query('RESET ROLE')
      }
      const send = `UPDATE quote SET status = 'SENT', approved_by = $2, valid_until = now() + interval '14 days', public_token_hash = sha256($3::bytea) WHERE id = $1`
      const q1 = 'f0410000-e100-4000-8000-000000000001'
      const q2 = 'f0410000-e100-4000-8000-000000000002'
      const q3 = 'f0410000-e100-4000-8000-000000000003'
      await newQuote(q1)
      await newQuote(q2)
      await newQuote(q3)

      await asTenantSession(tx, A, U_SALES, 'MEMBER')
      await expectRejected(tx, send, [q1, U_SALES, Buffer.from('legacy-q1')], ['42501'], '没有 quote.send 授权的业务发报价')
      await tx.query('RESET ROLE')

      // 所有者把 quote.send 单独授给这位业务（role_grant，granted_by = 本人）
      await asTenantSession(tx, A, U_OWNER, 'MEMBER')
      await expectOk(
        tx,
        `INSERT INTO role_grant (id, tenant_id, membership_id, permission, granted_by) VALUES ('f0410000-7777-4000-8000-000000000001', $1, $2, 'quote.send', $3)`,
        [A, M_SALES, U_OWNER],
        '所有者给业务授 quote.send',
      )
      await tx.query('RESET ROLE')

      await asTenantSession(tx, A, U_SALES, 'MEMBER')
      await expectOk(tx, send, [q2, U_SALES, Buffer.from('legacy-q2')], '有授权的业务发报价')
      await tx.query('RESET ROLE')

      await asTenantSession(tx, A, U_OWNER, 'MEMBER')
      await expectOk(
        tx,
        `UPDATE role_grant SET revoked_at = now(), revoked_by = $1 WHERE id = 'f0410000-7777-4000-8000-000000000001'`,
        [U_OWNER],
        '所有者撤销授权',
      )
      await tx.query('RESET ROLE')

      await asTenantSession(tx, A, U_SALES, 'MEMBER')
      await expectRejected(tx, send, [q3, U_SALES, Buffer.from('legacy-q3')], ['42501'], '授权撤销后业务再发报价')
      await tx.query('RESET ROLE')
    })
  })

  it('权限点不认识或成员已停用时 app_member_can 为假（失败即关闭）', async () => {
    const r = await rolledBack(async (tx) => {
      await asTenantSession(tx, A, U_SUSPENDED, 'MEMBER')
      const suspended = (await tx.query<{ ok: boolean | null }>(`SELECT app_member_can($1, 'page.edit') AS ok`, [A])).rows[0]?.ok
      await tx.query('RESET ROLE')
      await asTenantSession(tx, A, U_OWNER, 'MEMBER')
      const unknown = (await tx.query<{ ok: boolean | null }>(`SELECT app_member_can($1, 'tenant.do_anything') AS ok`, [A])).rows[0]?.ok
      const owner = (await tx.query<{ ok: boolean | null }>(`SELECT app_member_can($1, 'kyb.manage') AS ok`, [A])).rows[0]?.ok
      const otherTenant = (await tx.query<{ ok: boolean | null }>(`SELECT app_member_can($1, 'page.edit') AS ok`, [B])).rows[0]?.ok
      return { suspended: suspended ?? false, unknown: unknown ?? false, owner, otherTenant: otherTenant ?? false }
    })
    expect(r).toEqual({ suspended: false, unknown: false, owner: true, otherTenant: false })
  })
})

// ---------------------------------------------------------------- 站点语言：硬编码的 15 种语言列表改为 app_site_locales()

const LOCALE_LITERAL = new RegExp(`'(${SITE_LOCALES.map((l) => l.replace('-', '\\-')).join('|')})'`, 'g')
const distinctLocales = (text: string): number => new Set([...text.matchAll(LOCALE_LITERAL)].map((m) => m[1])).size
/** 一处出现 8 种以上的站点语言字面量，就算一份写死的语言清单 */
const LIST_THRESHOLD = 8

/** 审计时（FRZ-04 整合前）带着写死清单的约束：表、约束覆盖的列。整合后这些列必须仍受语言校验，且经 app_site_locales() */
const LOCALE_CONSTRAINED: readonly (readonly [string, string])[] = [
  ['analytics_daily', 'dimension,dimension_value'],
  ['analytics_event', 'locale'],
  ['asset', 'alt_text'],
  ['asset_rendition', 'locale'],
  ['attribute_def', 'names'],
  ['cert_matrix', 'notes'],
  ['claim_rule', 'message'],
  ['company_profile', 'legal_names'],
  ['company_profile', 'short_names'],
  ['company_profile', 'story'],
  ['custom_attribute_def', 'names'],
  ['glossary_term', 'locale'],
  ['glossary_term', 'source_locale'],
  ['industry_pack', 'names'],
  ['onboarding_session', 'site_locales'],
  ['pack_category', 'names'],
  ['pack_term', 'locale'],
  ['pack_term', 'source_locale'],
  ['pack_version', 'changelog'],
  ['page', 'draft_data'],
  ['page_version', 'data'],
  ['product_category', 'names'],
  ['product_copy', 'locale'],
  ['qa_finding', 'locale'],
  ['release_artifact', 'locale'],
  ['site', 'locales'],
  ['translation_memory', 'source_locale'],
  ['translation_memory', 'target_locale'],
  ['translation_status', 'locale'],
  ['translation_status', 'source_locale'],
]
/** 审计时正文里写死清单的两个函数（被约束调用：brand_voice 的禁用词表、页面与发布页的路由） */
const LOCALE_FUNCS = ['b_term_lists_ok', 'c_page_route_ok'] as const

describe.skipIf(!FULL)('站点语言：15 种语言只在 0007 的 app_site_locales() 里写一次', () => {
  it('业务迁移正文（0100 起）不再有写死的语言清单', () => {
    // 基线段（0001–0099）是导入的首期脚本，排在 0007 之前、引用不到 app_site_locales()；
    // 它们留下的约束是否已被后面的迁移换掉，由下一条“库里的约束与函数正文”核对
    const offenders: string[] = []
    for (const name of readdirSync(MIGRATIONS_DIR)
      .filter((n) => n.endsWith('.sql'))
      .sort()) {
      if (Number(name.slice(0, 4)) < 100) continue
      const lines = readFileSync(join(MIGRATIONS_DIR, name), 'utf8').split(/\r?\n/)
      lines.forEach((line, i) => {
        const code = line.replace(/--.*$/, '')
        if (distinctLocales(code) >= LIST_THRESHOLD) offenders.push(`${name}:${i + 1}`)
      })
    }
    expect(offenders, '这些行还写着 15 种语言的字面量清单，应改为 app_site_locales()').toEqual([])
  })

  it('库里的约束与函数正文（app_site_locales 自己除外）都不含写死的语言清单', async () => {
    const cons = await q<{ t: string; c: string; def: string }>(
      `SELECT cl.relname::text AS t, con.conname::text AS c, pg_get_constraintdef(con.oid) AS def FROM pg_constraint con JOIN pg_class cl ON cl.oid = con.conrelid
        WHERE con.contype = 'c' AND cl.relnamespace = 'public'::regnamespace`,
    )
    const fns = await q<{ f: string; name: string; src: string }>(
      `SELECT p.oid::regprocedure::text AS f, p.proname::text AS name, p.prosrc AS src FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace`,
    )
    expect(cons.filter((c) => distinctLocales(c.def) >= LIST_THRESHOLD).map((c) => `${c.t}.${c.c}`)).toEqual([])
    expect(fns.filter((f) => f.name !== 'app_site_locales' && distinctLocales(f.src) >= LIST_THRESHOLD).map((f) => f.f)).toEqual([])
  })

  it('原来受语言约束的列一个不少，且都经 app_site_locales()（直接引用，或经调用的函数、列的域约束）', async () => {
    const cons = await q<{ t: string; cols: string; def: string }>(
      `SELECT cl.relname::text AS t, pg_get_constraintdef(con.oid) AS def,
              (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname) FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k) AS cols
         FROM pg_constraint con JOIN pg_class cl ON cl.oid = con.conrelid
        WHERE con.contype = 'c' AND cl.relnamespace = 'public'::regnamespace AND NOT cl.relispartition`,
    )
    const fns = await q<{ name: string; src: string }>(
      `SELECT p.proname::text AS name, p.prosrc AS src FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace`,
    )
    const usesLocales = new Set(fns.filter((f) => /app_site_locales\s*\(/.test(f.src)).map((f) => f.name))
    const viaFunction = (def: string): boolean =>
      /app_site_locales\s*\(/.test(def) || [...def.matchAll(/([a-z_][a-z0-9_]*)\s*\(/gi)].some((m) => m[1] && usesLocales.has(m[1]))
    const domains = await q<{ t: string; col: string; def: string }>(
      `SELECT c.table_name::text AS t, c.column_name::text AS col, pg_get_constraintdef(dc.oid) AS def
         FROM information_schema.columns c JOIN pg_type ty ON ty.typname = c.domain_name JOIN pg_constraint dc ON dc.contypid = ty.oid
        WHERE c.table_schema = 'public' AND c.domain_name IS NOT NULL`,
    )
    const missing: string[] = []
    for (const [table, cols] of LOCALE_CONSTRAINED) {
      const want = cols.split(',')
      const onTable = cons.filter((c) => c.t === table && want.every((w) => (c.cols ?? '').split(',').includes(w)))
      const ok = onTable.some((c) => viaFunction(c.def)) || domains.some((d) => d.t === table && want.includes(d.col) && viaFunction(d.def))
      if (!ok) missing.push(`${table}(${cols})`)
    }
    expect(missing, '这些列丢了语言校验，或校验没有经 app_site_locales()').toEqual([])
    for (const name of LOCALE_FUNCS) {
      const f = fns.find((x) => x.name === name)
      if (f) expect(f.src, `${name} 应引用 app_site_locales()`).toMatch(/app_site_locales\s*\(/)
    }
    const routeChecks = cons.filter((c) => ['page', 'release_page'].includes(c.t) && /route/.test(c.cols ?? ''))
    expect(
      routeChecks
        .filter((c) => viaFunction(c.def))
        .map((c) => c.t)
        .sort(),
      'page、release_page 的路由约束仍按站点语言校验',
    ).toEqual(['page', 'release_page'])
  })

  it('行为不变：站点语言只能取 15 种之内，全部 15 种可以同时开', async () => {
    await rolledBack(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      await tx.query(
        `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version) VALUES ('f0410000-0000-4000-8000-0000000000c1', 'frz04-locale-c', 'Locale C', '语言丙', 'VN', 'lighting', '1.0')`,
      )
      await expectRejected(
        tx,
        `INSERT INTO site (tenant_id, default_locale, locales) VALUES ('f0410000-0000-4000-8000-0000000000c1', 'en', ARRAY['en', 'xx'])`,
        [],
        ['23514'],
        '站点语言里有 xx',
      )
      await expectOk(
        tx,
        `INSERT INTO site (tenant_id, default_locale, locales) VALUES ('f0410000-0000-4000-8000-0000000000c1', 'en', $1::text[])`,
        [[...SITE_LOCALES]],
        '站点同时开 15 种语言',
      )
    })
  })
})
