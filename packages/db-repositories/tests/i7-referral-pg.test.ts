// REFERRAL-DB / REFERRAL-SHARE-ACCRUAL 验收测试（所有者 2026-12-18 决定；rulings R-145 ~ R-153；ADR-0009）
// 依据：docs/spec/modules/I7-平台官网与获客.md I7-05、A1-注册与登录.md A1-10、A5-钱包与按量计费.md「推荐返利入账」、I1-平台运营台.md「推荐返利运营界面」。
// PGlite 全迁移隔离库；未在真 PostgreSQL 上验证。
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { createTestDb, type TestDb } from '@platform/db/testing'
import {
  accrueReferralSharesInTx,
  bindReferralAtSignupInTx,
  getMyReferralSummaryInDb,
  listReferralShareConfigInDb,
  listReferralsForOpsInDb,
  normalizeReferralCode,
  payoutReferralCreditsInTx,
  setReferralShareRateInDb,
} from '@platform/db-repositories/referral'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntryDb } from '../../db/src/connect.ts'
import { loadMigrations } from '../../db/src/migrations.ts'

const uid = (n: number) => `0e7e0000-0000-4000-8000-${String(n).padStart(12, '0')}`

// 租户
const T_A = uid(1) // 推荐人，美元钱包
const T_B = uid(2) // A 推荐的，美元钱包
const T_C = uid(3) // 推荐人，马币钱包（币种与被推荐方不同）
const T_D = uid(4) // C 推荐的，美元钱包
const T_E = uid(5) // 无关租户（隔离对照）
const T_OLD = uid(6) // 注册超过 24 小时
const T_SAMECO = uid(7) // 与 A 同一法定名称
const T_SHARED = uid(8) // 与 A 有同一个成员
const T_SUSP = uid(9) // 已停用的推荐人
const T_X = uid(10) // 循环测试：X 推荐 Y
const T_Y = uid(11)
const T_NEW_FOR_SUSP = uid(12)
const T_LEDGER = uid(13) // 已经有流水的新租户
const T_NOCODE = uid(14) // 不填推荐码

// 用户
const U_A = uid(101)
const U_B = uid(102)
const U_C = uid(103)
const U_D = uid(104)
const U_E = uid(105)
const U_A_VIEWER = uid(106)
const U_A_FIN = uid(107)
const STAFF = uid(190)
const NOT_STAFF = uid(191)
const SYSTEM_STAFF = '00000000-0000-4000-8000-000000000000'

const PRICE_LIST = uid(201)
const PRICE_ITEM = uid(202)
const FX_MYR = uid(203)

describe('REFERRAL 开放注册与商户推荐返利（PGlite 全迁移隔离库）', () => {
  let fixture: TestDb
  let admin: Db
  let ops: Db
  let worker: Db

  const asOps = <T>(fn: (tx: Tx) => Promise<T>) => ops.asPlatform({ staffId: STAFF, reason: 'referral acceptance test' }, fn)
  const asWorker = <T>(fn: (tx: Tx) => Promise<T>) => worker.asSystem({ workflowKey: 'referral.test', runId: 'run-1' }, fn)

  async function codeOf(tenantId: string): Promise<string> {
    return asOps(async (tx) => {
      const { rows } = await tx.query<{ code: string }>('SELECT code FROM referral_code WHERE tenant_id = $1', [tenantId])
      return rows[0]?.code as string
    })
  }

  /** 即时扣费一条第三方费用：原价 costMicros（美元），加价三成向上取整 */
  async function usage(tenantId: string, key: string, costMicros: number, holdId: string | null = null): Promise<string> {
    return asOps(async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, price_list_id, price_item_id,
                                   quantity, cost_micros, markup_bps, price_micros, hold_id, fx_rate_id, fx_rate, amount_micros)
         SELECT $1::uuid, w.currency, $2, 'THIRD_PARTY', 'social.post', $4::uuid, $5::uuid, 1, $3::bigint, 3000,
                ($3::bigint * 13000 + 9999) / 10000, $6::uuid,
                CASE WHEN w.currency = 'USD' THEN NULL ELSE f.id END,
                CASE WHEN w.currency = 'USD' THEN NULL ELSE f.rate END,
                CASE WHEN w.currency = 'USD' THEN ($3::bigint * 13000 + 9999) / 10000
                     ELSE ceil((($3::bigint * 13000 + 9999) / 10000) * f.rate)::bigint END
           FROM wallet w LEFT JOIN fx_rate f ON f.quote_currency = w.currency
          WHERE w.tenant_id = $1
         RETURNING id`,
        [tenantId, key, costMicros, PRICE_LIST, PRICE_ITEM, holdId],
      )
      return rows[0]?.id as string
    })
  }

  async function ledgerIdOfUsage(tenantId: string, usageChargeId: string): Promise<string> {
    return asOps(async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM wallet_ledger WHERE tenant_id = $1 AND usage_charge_id = $2', [tenantId, usageChargeId])
      return rows[0]?.id as string
    })
  }

  async function balanceOf(tenantId: string): Promise<bigint> {
    return asOps(async (tx) => {
      const { rows } = await tx.query<{ b: string }>('SELECT balance_micros::text AS b FROM balance_gate WHERE tenant_id = $1', [tenantId])
      return BigInt(rows[0]?.b ?? '0')
    })
  }

  beforeAll(async () => {
    fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
    admin = createEntryDb(fixture.appDriver, 'admin')
    ops = createEntryDb(fixture.appDriver, 'ops')
    worker = createEntryDb(fixture.appDriver, 'worker')

    await fixture.admin.exec(`
      SET ROLE app_platform;
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${T_A}', 'ref-a', 'Alpha Lighting Sdn Bhd', '阿尔法灯饰', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${T_C}', 'ref-c', 'Charlie Fans Sdn Bhd', '查理风扇', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${T_E}', 'ref-e', 'Echo Appliances Ltd', '回声电器', 'MY', 'lighting', '1.0', 'ACTIVE'),
        ('${T_SUSP}', 'ref-susp', 'Suspended Referrer Co', '停用推荐人', 'MY', 'lighting', '1.0', 'SUSPENDED'),
        ('${T_X}', 'ref-x', 'Xray Kettles Co', '艾克斯水壶', 'VN', 'appliance', '1.0', 'ONBOARDING'),
        ('${T_Y}', 'ref-y', 'Yankee Kettles Co', '洋基水壶', 'VN', 'appliance', '1.0', 'ONBOARDING');
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status, created_at) VALUES
        ('${T_OLD}', 'ref-old', 'Old Signup Co', '老注册', 'MY', 'lighting', '1.0', 'ONBOARDING', now() - interval '2 days');
      INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES
        ('${T_B}', 'ref-b', 'Bravo Lamps Co', '布拉沃灯具', 'MY', 'lighting', '1.0', 'ONBOARDING'),
        ('${T_D}', 'ref-d', 'Delta Bulbs Co', '德尔塔灯泡', 'SG', 'lighting', '1.0', 'ONBOARDING'),
        ('${T_SAMECO}', 'ref-sameco', '  alpha   LIGHTING sdn bhd ', '阿尔法分号', 'MY', 'lighting', '1.0', 'ONBOARDING'),
        ('${T_SHARED}', 'ref-shared', 'Shared Member Co', '共用成员', 'MY', 'lighting', '1.0', 'ONBOARDING'),
        ('${T_NEW_FOR_SUSP}', 'ref-nfs', 'New For Suspended Co', '新店甲', 'MY', 'lighting', '1.0', 'ONBOARDING'),
        ('${T_LEDGER}', 'ref-ledger', 'Has Ledger Co', '已有流水', 'MY', 'lighting', '1.0', 'ONBOARDING'),
        ('${T_NOCODE}', 'ref-nocode', 'No Code Co', '不填码', 'MY', 'lighting', '1.0', 'ONBOARDING');

      INSERT INTO user_account (id, email, display_name) VALUES
        ('${U_A}', 'owner@ref-a.test', 'A Owner'),
        ('${U_B}', 'owner@ref-b.test', 'B Owner'),
        ('${U_C}', 'owner@ref-c.test', 'C Owner'),
        ('${U_D}', 'owner@ref-d.test', 'D Owner'),
        ('${U_E}', 'owner@ref-e.test', 'E Owner'),
        ('${U_A_VIEWER}', 'viewer@ref-a.test', 'A Viewer'),
        ('${U_A_FIN}', 'finance@ref-a.test', 'A Finance'),
        ('${STAFF}', 'ops@platform.test', 'Ops Staff'),
        ('${NOT_STAFF}', 'nobody@platform.test', 'Not Staff');
      INSERT INTO membership (tenant_id, user_id, role, status) VALUES
        ('${T_A}', '${U_A}', 'OWNER', 'ACTIVE'),
        ('${T_A}', '${U_A_VIEWER}', 'VIEWER', 'ACTIVE'),
        ('${T_A}', '${U_A_FIN}', 'FINANCE', 'ACTIVE'),
        ('${T_B}', '${U_B}', 'OWNER', 'ACTIVE'),
        ('${T_C}', '${U_C}', 'OWNER', 'ACTIVE'),
        ('${T_D}', '${U_D}', 'OWNER', 'ACTIVE'),
        ('${T_E}', '${U_E}', 'OWNER', 'ACTIVE'),
        ('${T_SHARED}', '${U_A_VIEWER}', 'OWNER', 'ACTIVE');
      INSERT INTO staff_account (user_id, role) VALUES ('${STAFF}', 'PLATFORM_ADMIN');

      INSERT INTO price_list (id, version, effective_from) VALUES ('${PRICE_LIST}', 1, now());
      INSERT INTO price_item (id, price_list_id, markup_bps, kind, code, unit, fee_type, unit_cost_micros, unit_price_micros)
      VALUES ('${PRICE_ITEM}', '${PRICE_LIST}', 3000, 'THIRD_PARTY', 'aggregator_post', 'COUNT', 'AGGREGATOR_POST', 4000, 5200);
      UPDATE price_list SET status = 'PUBLISHED', effective_from = now(), published_by = '${STAFF}' WHERE id = '${PRICE_LIST}';
      INSERT INTO fx_rate (id, effective_date, quote_currency, rate, source) VALUES
        ('${FX_MYR}', (now() AT TIME ZONE 'UTC')::date, 'MYR', 4.45000000, 'test');
      RESET ROLE;
    `)
  }, 180_000)

  afterAll(async () => {
    await fixture?.close()
  })

  it('推荐码规范化：去空白与连字符、转大写；只认 8 位十六进制', () => {
    expect(normalizeReferralCode(' ab12-cd34 ')).toBe('AB12CD34')
    expect(normalizeReferralCode('AB12CD34')).toBe('AB12CD34')
    expect(normalizeReferralCode('AB12CD3')).toBeNull()
    expect(normalizeReferralCode('AB12CD3G')).toBeNull()
    expect(normalizeReferralCode('')).toBeNull()
    expect(normalizeReferralCode(undefined)).toBeNull()
    expect(normalizeReferralCode(12345678)).toBeNull()
  })

  it('每个租户开通时自动得到一个推荐码（8 位大写十六进制、全平台唯一），生成后不可改，调用方也指定不了', async () => {
    const all = await asOps(async (tx) => {
      const { rows } = await tx.query<{ tenant_id: string; code: string }>('SELECT tenant_id, code FROM referral_code')
      return rows
    })
    const tenants = [T_A, T_B, T_C, T_D, T_E, T_OLD, T_SAMECO, T_SHARED, T_SUSP, T_X, T_Y, T_NEW_FOR_SUSP, T_LEDGER, T_NOCODE]
    for (const t of tenants) {
      const row = all.find((r) => r.tenant_id === t)
      expect(row?.code).toMatch(/^[0-9A-F]{8}$/)
    }
    expect(new Set(all.map((r) => r.code)).size).toBe(all.length)

    await expect(asOps((tx) => tx.query(`UPDATE referral_code SET code = 'AAAAAAAA' WHERE tenant_id = $1`, [T_A]))).rejects.toThrow()
    // 指定的码会被数据库生成的码覆盖：给一个还没有码的情况造不出来，改为确认商户角色根本写不进
    await expect(
      admin.asTenant({ tenantId: T_A, userId: U_A, actor: 'MEMBER' }, (tx) =>
        tx.query(`INSERT INTO referral_code (tenant_id, code) VALUES ($1, 'BBBBBBBB')`, [T_A]),
      ),
    ).rejects.toThrow()
  })

  it('注册时绑定推荐码成功；不填码的租户照常开通、没有推荐关系', async () => {
    const codeA = await codeOf(T_A)
    const codeC = await codeOf(T_C)
    const r1 = await asOps((tx) => bindReferralAtSignupInTx(tx, { referredTenantId: T_B, code: codeA.toLowerCase() }))
    expect(r1).toMatchObject({ ok: true, referrerTenantId: T_A })
    const r2 = await asOps((tx) => bindReferralAtSignupInTx(tx, { referredTenantId: T_D, code: `${codeC.slice(0, 4)}-${codeC.slice(4)}` }))
    expect(r2).toMatchObject({ ok: true, referrerTenantId: T_C })
    const none = await asOps(async (tx) => {
      const { rows } = await tx.query('SELECT 1 FROM referral WHERE referred_tenant_id = $1', [T_NOCODE])
      return rows.length
    })
    expect(none).toBe(0)
  })

  it('绑定失败给出明确原因，不抛异常、不留半截数据，同一事务可以继续开通（不带推荐码）', async () => {
    const codeA = await codeOf(T_A)
    const codeSusp = await codeOf(T_SUSP)
    const cases: Array<[string, string, string]> = [
      [T_NOCODE, 'not-a-code', 'invalid_format'],
      [T_NOCODE, 'FFFFFFFF' === codeA ? 'EEEEEEEE' : 'FFFFFFFF', 'unknown_code'],
      [T_A, codeA, 'self_referral'],
      [T_SHARED, codeA, 'shared_member'],
      [T_SAMECO, codeA, 'same_company'],
      [T_NEW_FOR_SUSP, codeSusp, 'referrer_inactive'],
      [T_OLD, codeA, 'window_closed'],
      [T_B, codeA, 'already_bound'],
      [T_B, await codeOf(T_E), 'already_bound'],
    ]
    for (const [referred, code, reason] of cases) {
      const result = await asOps(async (tx) => {
        const r = await bindReferralAtSignupInTx(tx, { referredTenantId: referred, code })
        // 失败之后事务仍可用
        const { rows } = await tx.query<{ n: number }>('SELECT 1 AS n')
        expect(rows[0]?.n).toBe(1)
        return r
      })
      expect(result, `${referred} ${code}`).toEqual({ ok: false, reason })
    }
    // B 已被 A 推荐，换不了推荐人
    const bound = await asOps(async (tx) => {
      const { rows } = await tx.query<{ tenant_id: string }>('SELECT tenant_id FROM referral WHERE referred_tenant_id = $1', [T_B])
      return rows
    })
    expect(bound).toEqual([{ tenant_id: T_A }])
    // 循环：X 推荐 Y 之后，X 不能再填 Y 的码
    expect(await asOps((tx) => bindReferralAtSignupInTx(tx, { referredTenantId: T_Y, code: '' }))).toEqual({ ok: false, reason: 'invalid_format' })
    const codeX = await codeOf(T_X)
    const codeY = await codeOf(T_Y)
    expect(await asOps((tx) => bindReferralAtSignupInTx(tx, { referredTenantId: T_Y, code: codeX }))).toMatchObject({ ok: true, referrerTenantId: T_X })
    expect(await asOps((tx) => bindReferralAtSignupInTx(tx, { referredTenantId: T_X, code: codeY }))).toEqual({ ok: false, reason: 'cycle' })
    // 已经有钱包流水的租户过了绑定窗口
    await asOps(async (tx) => {
      await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [T_LEDGER])
      await tx.query(`INSERT INTO topup (id, tenant_id, currency, method, amount_minor) VALUES ($2, $1, 'USD', 'MANUAL', 100)`, [T_LEDGER, uid(301)])
      await tx.query(`UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-LEDGER-1', credited_by = $2 WHERE id = $1`, [uid(301), STAFF])
    })
    expect(await asOps((tx) => bindReferralAtSignupInTx(tx, { referredTenantId: T_LEDGER, code: codeA }))).toEqual({ ok: false, reason: 'window_closed' })
  })

  it('推荐关系只增不改：平台角色也改不了、删不了', async () => {
    await expect(asOps((tx) => tx.query('UPDATE referral SET tenant_id = $1 WHERE referred_tenant_id = $2', [T_E, T_B]))).rejects.toThrow()
    await expect(asOps((tx) => tx.query('DELETE FROM referral WHERE referred_tenant_id = $1', [T_B]))).rejects.toThrow()
  })

  it('按被推荐方每条实际消耗计提：基数是平台加价部分，金额向下取整；重放幂等；冻结结算也计提', async () => {
    await asOps(async (tx) => {
      await tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD'), ($2, 'MYR'), ($3, 'USD'), ($4, 'USD')`, [T_A, T_C, T_B, T_D])
      await tx.query(
        `INSERT INTO topup (id, tenant_id, currency, method, amount_minor) VALUES ($1, $3, 'USD', 'MANUAL', 100000), ($2, $4, 'USD', 'MANUAL', 100000)`,
        [uid(302), uid(303), T_B, T_D],
      )
      await tx.query(
        `UPDATE topup SET status = 'CREDITED', bank_reference = 'REF-' || left(id::text, 8) || right(id::text, 4), credited_by = $3 WHERE id IN ($1, $2)`,
        [uid(302), uid(303), STAFF],
      )
    })
    // 原价 1,000,003 → 商户价 1,300,004 → 加价 300,001 → 20% = 60,000.2 → 60,000
    const u1 = await usage(T_B, 'b-1', 1_000_003)
    // 原价 10 → 商户价 13 → 加价 3 → 0.6 → 0（仍记一行，标记已处理）
    const u2 = await usage(T_B, 'b-2', 10)
    // 冻结结算：两条明细，加价合计
    const holdId = uid(401)
    await asOps((tx) =>
      tx.query(
        `INSERT INTO hold (id, tenant_id, currency, amount_micros, task_key, idempotency_key) VALUES ($1, $2, 'USD', 5000000, 'social.post', 'hold-b-1')`,
        [holdId, T_B],
      ),
    )
    await usage(T_B, 'b-h1', 1_000_000, holdId) // 加价 300,000
    await usage(T_B, 'b-h2', 2_000_000, holdId) // 加价 600,000
    await asOps((tx) => tx.query(`UPDATE hold SET status = 'SETTLED' WHERE id = $1`, [holdId]))
    // D 是美元钱包，推荐人 C 是马币钱包
    await usage(T_D, 'd-1', 5_000_000) // 加价 1,500,000 → 300,000
    // 无推荐人的租户不计提
    await asOps((tx) => tx.query(`INSERT INTO wallet (tenant_id, currency) VALUES ($1, 'USD')`, [T_E]))

    const first = await asWorker((tx) => accrueReferralSharesInTx(tx))
    expect(first).toEqual({ accrued: 4, reversed: 0 })
    const again = await asWorker((tx) => accrueReferralSharesInTx(tx))
    expect(again).toEqual({ accrued: 0, reversed: 0 })

    const rows = await asOps(async (tx) => {
      const { rows } = await tx.query<{
        tenant_id: string
        referred_tenant_id: string
        kind: string
        markup: string
        amount: string
        share_bps: number
        src: string
      }>(
        `SELECT tenant_id, referred_tenant_id, kind, markup_usd_micros::text AS markup, amount_usd_micros::text AS amount, share_bps,
                source_ledger_entry_id::text AS src
           FROM referral_accrual ORDER BY referred_tenant_id, amount_usd_micros`,
      )
      return rows
    })
    const l1 = await ledgerIdOfUsage(T_B, u1)
    const l2 = await ledgerIdOfUsage(T_B, u2)
    expect(rows.filter((r) => r.referred_tenant_id === T_B)).toEqual(
      expect.arrayContaining([
        { tenant_id: T_A, referred_tenant_id: T_B, kind: 'ACCRUAL', markup: '300001', amount: '60000', share_bps: 2000, src: l1 },
        { tenant_id: T_A, referred_tenant_id: T_B, kind: 'ACCRUAL', markup: '3', amount: '0', share_bps: 2000, src: l2 },
        expect.objectContaining({ tenant_id: T_A, kind: 'ACCRUAL', markup: '900000', amount: '180000' }),
      ]),
    )
    expect(rows.filter((r) => r.referred_tenant_id === T_D)).toEqual([expect.objectContaining({ tenant_id: T_C, markup: '1500000', amount: '300000' })])
    expect(rows.some((r) => r.referred_tenant_id === T_E)).toBe(false)

    // 直接重放同一条来源流水：安静跳过，不重复
    await asOps((tx) => tx.query('INSERT INTO referral_accrual (referred_tenant_id, source_ledger_entry_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [T_B, l1]))
    const count = await asOps(async (tx) => (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM referral_accrual')).rows[0]?.n)
    expect(count).toBe(4)
    // 计算字段由触发器决定，调用方伪造的金额被覆盖
    await expect(
      asOps((tx) =>
        tx.query(
          `INSERT INTO referral_accrual (referred_tenant_id, source_ledger_entry_id) SELECT $1, id FROM wallet_ledger WHERE tenant_id = $1 AND kind = 'TOPUP'`,
          [T_B],
        ),
      ),
    ).rejects.toThrow()
  })

  it('消耗被冲正时记一条正好相反的冲回，幂等', async () => {
    const extra = await usage(T_B, 'b-3', 2_000_000) // 加价 600,000 → 120,000
    await asWorker((tx) => accrueReferralSharesInTx(tx))
    const ledgerId = await ledgerIdOfUsage(T_B, extra)
    await asOps((tx) =>
      tx.query(
        `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
         SELECT tenant_id, currency, 'ADJUSTMENT', -amount_micros, id, '误扣冲正', $2, 'rev:' || id FROM wallet_ledger WHERE id = $1`,
        [ledgerId, STAFF],
      ),
    )
    const r = await asWorker((tx) => accrueReferralSharesInTx(tx))
    expect(r).toEqual({ accrued: 0, reversed: 1 })
    expect(await asWorker((tx) => accrueReferralSharesInTx(tx))).toEqual({ accrued: 0, reversed: 0 })
    const pair = await asOps(async (tx) => {
      const { rows } = await tx.query<{ kind: string; amount: string; markup: string }>(
        `SELECT a.kind, a.amount_usd_micros::text AS amount, a.markup_usd_micros::text AS markup FROM referral_accrual a
          WHERE a.source_ledger_entry_id = $1 OR a.reverses_accrual_id = (SELECT id FROM referral_accrual WHERE source_ledger_entry_id = $1)
          ORDER BY a.kind`,
        [ledgerId],
      )
      return rows
    })
    expect(pair).toEqual([
      { kind: 'ACCRUAL', amount: '120000', markup: '600000' },
      { kind: 'REVERSAL', amount: '-120000', markup: '-600000' },
    ])
  })

  it('返利比例：运营可调、只对之后的消耗生效、不许追溯、写审计日志；非员工与商户改不了', async () => {
    const before = await listReferralShareConfigInDb(ops, { staffId: STAFF, reason: 'view referral config' })
    expect(before).toHaveLength(1)
    expect(before[0]).toMatchObject({ shareBps: 2000, isSeed: true })

    await expect(
      setReferralShareRateInDb(ops, { staffId: STAFF, reason: '追溯调整', shareBps: 3000, effectiveFrom: '2020-01-01T00:00:00.000Z' }),
    ).rejects.toThrow()
    await expect(setReferralShareRateInDb(ops, { staffId: STAFF, reason: '超出范围', shareBps: 10001 })).rejects.toBeInstanceOf(AppError)
    await expect(setReferralShareRateInDb(ops, { staffId: STAFF, reason: 'x', shareBps: 3000 })).rejects.toBeInstanceOf(AppError)
    await expect(setReferralShareRateInDb(ops, { staffId: NOT_STAFF, reason: '冒充员工调整', shareBps: 3000 })).rejects.toThrow()
    await expect(
      admin.asTenant({ tenantId: T_A, userId: U_A, actor: 'MEMBER' }, (tx) =>
        tx.query(`INSERT INTO referral_share_config (share_bps, effective_from, reason, created_by) VALUES (9000, now(), '商户自己改', $1)`, [U_A]),
      ),
    ).rejects.toThrow()

    // 先记一条旧比例下的消耗（还没计提），再把比例调成 50%：旧消耗仍按 20%
    const oldUsage = await usage(T_B, 'b-4', 1_000_000) // 加价 300,000
    const set = await setReferralShareRateInDb(ops, { staffId: STAFF, reason: '活动期提高返利', shareBps: 5000 })
    expect(set.shareBps).toBe(5000)
    const newUsage = await usage(T_B, 'b-5', 1_000_000)
    await asWorker((tx) => accrueReferralSharesInTx(tx))
    const oldLedger = await ledgerIdOfUsage(T_B, oldUsage)
    const newLedger = await ledgerIdOfUsage(T_B, newUsage)
    const amounts = await asOps(async (tx) => {
      const { rows } = await tx.query<{ src: string; amount: string; share_bps: number }>(
        'SELECT source_ledger_entry_id::text AS src, amount_usd_micros::text AS amount, share_bps FROM referral_accrual WHERE source_ledger_entry_id IN ($1, $2)',
        [oldLedger, newLedger],
      )
      return rows
    })
    expect(amounts).toEqual(
      expect.arrayContaining([
        { src: oldLedger, amount: '60000', share_bps: 2000 },
        { src: newLedger, amount: '150000', share_bps: 5000 },
      ]),
    )

    const audit = await asOps(async (tx) => {
      const { rows } = await tx.query<{ action: string; staff_id: string; access_reason: string; bps: number; prev: number }>(
        `SELECT action, staff_id::text, access_reason, (metadata->>'share_bps')::int AS bps, (metadata->>'previous_share_bps')::int AS prev
           FROM audit_log WHERE target_type = 'referral_share_config'`,
      )
      return rows
    })
    expect(audit).toEqual([{ action: 'referral.share_rate.set', staff_id: STAFF, access_reason: '活动期提高返利', bps: 5000, prev: 2000 }])

    const history = await listReferralShareConfigInDb(ops, { staffId: STAFF, reason: 'view referral config' })
    expect(history.map((h) => h.shareBps)).toEqual([5000, 2000])
    await expect(asOps((tx) => tx.query('UPDATE referral_share_config SET share_bps = 1'))).rejects.toThrow()

    // 商户能读比例与生效时间，读不到原因与经手人
    const merchantView = await admin.asTenant({ tenantId: T_A, userId: U_A, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows } = await tx.query<{ share_bps: number }>('SELECT share_bps FROM referral_share_config ORDER BY effective_from DESC')
      return rows.map((r) => r.share_bps)
    })
    expect(merchantView).toEqual([5000, 2000])
    await expect(
      admin.asTenant({ tenantId: T_A, userId: U_A, actor: 'MEMBER', readOnly: true }, (tx) => tx.query('SELECT reason FROM referral_share_config')),
    ).rejects.toThrow()
  })

  it('发放：按推荐人钱包币种入账 REFERRAL_CREDIT；马币按当天参考汇率向下取整；不重复发放；商户写不了返利分录', async () => {
    const balA0 = await balanceOf(T_A)
    const balC0 = await balanceOf(T_C)
    const res = await asWorker((tx) => payoutReferralCreditsInTx(tx, { staffId: SYSTEM_STAFF }))
    // A：60,000 + 0 + 180,000 + 120,000 − 120,000 + 60,000 + 150,000 = 450,000
    // C：300,000 美元 micros × 4.45 = 1,335,000 马币 micros
    expect(res.payouts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tenantId: T_A, currency: 'USD', amountUsdMicros: '450000', amountMicros: '450000' }),
        expect.objectContaining({ tenantId: T_C, currency: 'MYR', amountUsdMicros: '300000', amountMicros: '1335000' }),
      ]),
    )
    expect(res.payouts).toHaveLength(2)
    expect((await balanceOf(T_A)) - balA0).toBe(450000n)
    expect((await balanceOf(T_C)) - balC0).toBe(1335000n)
    const again = await asWorker((tx) => payoutReferralCreditsInTx(tx, { staffId: SYSTEM_STAFF }))
    expect(again.payouts).toEqual([])

    const kinds = await asOps(async (tx) => {
      const { rows } = await tx.query<{ kind: string; amount: string }>(
        `SELECT kind, amount_micros::text AS amount FROM wallet_ledger WHERE tenant_id = $1 AND kind = 'REFERRAL_CREDIT'`,
        [T_A],
      )
      return rows
    })
    expect(kinds).toEqual([{ kind: 'REFERRAL_CREDIT', amount: '450000' }])

    await expect(
      admin.asTenant({ tenantId: T_A, userId: U_A, actor: 'MEMBER' }, (tx) =>
        tx.query(`INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, referral_payout_id, idempotency_key)
                  SELECT tenant_id, currency, 'REFERRAL_CREDIT', amount_micros, id, 'forged' FROM referral_payout LIMIT 1`),
      ),
    ).rejects.toThrow()
  })

  it('冲回让净额为负时结转到下次，不倒扣钱包', async () => {
    const u = await usage(T_B, 'b-6', 1_000_000) // 50% × 300,000 = 150,000
    await asWorker((tx) => accrueReferralSharesInTx(tx))
    await asWorker((tx) => payoutReferralCreditsInTx(tx, { staffId: SYSTEM_STAFF }))
    const l = await ledgerIdOfUsage(T_B, u)
    await asOps((tx) =>
      tx.query(
        `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, reverses_entry_id, reason, staff_id, idempotency_key)
         SELECT tenant_id, currency, 'ADJUSTMENT', -amount_micros, id, '已发放后冲正', $2, 'rev:' || id FROM wallet_ledger WHERE id = $1`,
        [l, STAFF],
      ),
    )
    await asWorker((tx) => accrueReferralSharesInTx(tx))
    const bal0 = await balanceOf(T_A)
    expect((await asWorker((tx) => payoutReferralCreditsInTx(tx, { staffId: SYSTEM_STAFF }))).payouts).toEqual([])
    expect(await balanceOf(T_A)).toBe(bal0)
    // 再来一条 300,000 加价 → 150,000；与 −150,000 抵消后净额 0，仍不发
    await usage(T_B, 'b-7', 1_000_000)
    await asWorker((tx) => accrueReferralSharesInTx(tx))
    expect((await asWorker((tx) => payoutReferralCreditsInTx(tx, { staffId: SYSTEM_STAFF }))).payouts).toEqual([])
    await usage(T_B, 'b-8', 2_000_000) // 300,000
    await asWorker((tx) => accrueReferralSharesInTx(tx))
    const p = await asWorker((tx) => payoutReferralCreditsInTx(tx, { staffId: SYSTEM_STAFF }))
    expect(p.payouts).toEqual([expect.objectContaining({ tenantId: T_A, amountUsdMicros: '300000' })])
  })

  it('返利入账能花但不能退：退款上限只算充值', async () => {
    // A 只有返利入账，没有充值：任何金额的退款审批都被拒
    await expect(
      asOps(async (tx) => {
        await tx.query(`INSERT INTO refund_request (id, tenant_id, currency, requested_micros, requested_by) VALUES ($1, $2, 'USD', 100000, $3)`, [
          uid(501),
          T_A,
          U_A,
        ])
        await tx.query(
          `UPDATE refund_request SET status = 'APPROVED', approved_micros = 100000, payout_minor = 10, fee_minor = 0, decided_by = $2, route = 'ORIGINAL_BANK_ACCOUNT' WHERE id = $1`,
          [uid(501), STAFF],
        )
      }),
    ).rejects.toThrow(/退款超出可退金额/)
  })

  it('跨租户隔离：推荐人只看到自己的推荐关系、计提与发放；被推荐方与无关租户看不到', async () => {
    const seen = async (tenantId: string, userId: string) =>
      admin.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
        const q = async (sql: string) => (await tx.query<{ n: number }>(sql)).rows[0]?.n
        return {
          referral: await q('SELECT count(*)::int AS n FROM referral'),
          accrual: await q('SELECT count(*)::int AS n FROM referral_accrual'),
          payout: await q('SELECT count(*)::int AS n FROM referral_payout'),
          codes: await q('SELECT count(*)::int AS n FROM referral_code'),
        }
      })
    const a = await seen(T_A, U_A)
    expect(a.referral).toBe(1)
    expect(a.accrual).toBeGreaterThan(0)
    expect(a.payout).toBeGreaterThan(0)
    expect(a.codes).toBe(1)
    expect(await seen(T_B, U_B)).toEqual({ referral: 0, accrual: 0, payout: 0, codes: 1 })
    expect(await seen(T_E, U_E)).toEqual({ referral: 0, accrual: 0, payout: 0, codes: 1 })
    const c = await seen(T_C, U_C)
    expect(c.referral).toBe(1)
  })

  it('商户看自己的推荐码、分享链接与收益汇总（被推荐方名称打码）；只读成员无权', async () => {
    const codeA = await codeOf(T_A)
    const s = await getMyReferralSummaryInDb(admin, { tenantId: T_A, userId: U_A_FIN })
    expect(s.code).toBe(codeA)
    expect(s.sharePath).toBe(`/join?ref=${codeA}`)
    expect(s.shareBps).toBe(5000)
    expect(s.referred).toEqual([expect.objectContaining({ maskedName: '布***' })])
    expect(JSON.stringify(s)).not.toContain('布拉沃灯具')
    expect(JSON.stringify(s)).not.toContain(T_B)
    // 计提合计（含冲回）= 已发 + 待发
    expect(BigInt(s.totals.accruedUsdMicros)).toBe(BigInt(s.totals.paidUsdMicros) + BigInt(s.totals.pendingUsdMicros))
    expect(s.totals.paidUsdMicros).toBe('900000')
    expect(s.payouts.length).toBe(3)
    await expect(getMyReferralSummaryInDb(admin, { tenantId: T_A, userId: U_A_VIEWER })).rejects.toBeInstanceOf(AppError)
    await expect(getMyReferralSummaryInDb(admin, { tenantId: T_A, userId: U_E })).rejects.toBeInstanceOf(AppError)

    const e = await getMyReferralSummaryInDb(admin, { tenantId: T_E, userId: U_E })
    expect(e.referred).toEqual([])
    expect(e.totals).toEqual({ accruedUsdMicros: '0', paidUsdMicros: '0', pendingUsdMicros: '0' })
  })

  it('运营台列出推荐关系与收益', async () => {
    const list = await listReferralsForOpsInDb(ops, { staffId: STAFF, reason: 'review referral program' })
    const ab = list.find((r) => r.referredTenantId === T_B)
    expect(ab).toMatchObject({ referrerTenantId: T_A, paidUsdMicros: '900000' })
    expect(list.find((r) => r.referredTenantId === T_D)).toMatchObject({ referrerTenantId: T_C, accruedUsdMicros: '300000', paidUsdMicros: '300000' })
    expect(list.find((r) => r.referredTenantId === T_Y)).toMatchObject({ referrerTenantId: T_X, accruedUsdMicros: '0' })
  })
})
