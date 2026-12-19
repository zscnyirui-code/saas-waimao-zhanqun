// REFERRAL-DB / REFERRAL-SHARE-ACCRUAL（I7-05、A1-10、A5「推荐返利入账」、I1「推荐返利运营界面」；所有者 2026-12-18 决定，R-145 ~ R-153）
// 推荐码、注册时绑定推荐关系、按被推荐方实际消耗计提返利（基数是平台加价部分）、发放到推荐人钱包（REFERRAL_CREDIT，能花不能退）。
// 计算字段一律由迁移 1015 的触发器按来源单据算出；这里只负责挑选待处理的单据、映射错误和组织读模型。
import { AppError } from '@platform/core'
import type { Db, Tx } from '@platform/db'
import { assertUuidInput } from './helpers.ts'

export const REFERRAL_CODE_PATTERN = /^[0-9A-F]{8}$/

/** 去掉空白与连字符、转大写；不是 8 位十六进制时返回 null */
export function normalizeReferralCode(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const code = input.replace(/[\s-]/g, '').toUpperCase()
  return REFERRAL_CODE_PATTERN.test(code) ? code : null
}

export type ReferralBindFailure =
  | 'invalid_format'
  | 'unknown_code'
  | 'self_referral'
  | 'shared_member'
  | 'same_company'
  | 'referrer_inactive'
  | 'cycle'
  | 'window_closed'
  | 'already_bound'

export type ReferralBindResult =
  | { readonly ok: true; readonly referralId: string; readonly referrerTenantId: string }
  | { readonly ok: false; readonly reason: ReferralBindFailure }

const BIND_SQLSTATE: Readonly<Record<string, ReferralBindFailure>> = {
  RF001: 'unknown_code',
  RF002: 'self_referral',
  RF003: 'shared_member',
  RF004: 'same_company',
  RF005: 'referrer_inactive',
  RF006: 'cycle',
  RF007: 'window_closed',
  '23505': 'already_bound',
}

function sqlStateOf(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

/**
 * 注册开通时绑定推荐码（在开通租户的同一个平台事务里调用）。
 * 失败不抛异常：回滚到保存点，返回原因，开通流程可以不带推荐码继续（A1-10：推荐码选填，填错不挡注册）。
 */
export async function bindReferralAtSignupInTx(tx: Tx, input: { readonly referredTenantId: string; readonly code: unknown }): Promise<ReferralBindResult> {
  const referredTenantId = assertUuidInput(input?.referredTenantId, 'referredTenantId')
  const code = normalizeReferralCode(input?.code)
  if (code === null) return { ok: false, reason: 'invalid_format' }
  await tx.query('SAVEPOINT referral_bind')
  try {
    const { rows } = await tx.query<{ id: string; tenant_id: string }>(
      'INSERT INTO referral (referred_tenant_id, code) VALUES ($1, $2) RETURNING id, tenant_id',
      [referredTenantId, code],
    )
    await tx.query('RELEASE SAVEPOINT referral_bind')
    const row = rows[0]
    if (!row) throw new AppError('internal', 'referral insert returned no row')
    return { ok: true, referralId: row.id, referrerTenantId: row.tenant_id }
  } catch (err) {
    await tx.query('ROLLBACK TO SAVEPOINT referral_bind')
    await tx.query('RELEASE SAVEPOINT referral_bind')
    const reason = BIND_SQLSTATE[sqlStateOf(err) ?? '']
    if (reason) return { ok: false, reason }
    throw err
  }
}

/**
 * 后台任务：为被推荐租户尚未计提的消耗流水计提返利，再为冲正了已计提消耗的流水记冲回。
 * 幂等：每条来源流水最多一行（唯一键 + ON CONFLICT DO NOTHING），重复运行只处理新增的。
 */
export async function accrueReferralSharesInTx(tx: Tx, opts: { readonly limit?: number } = {}): Promise<{ accrued: number; reversed: number }> {
  const limit = Number.isInteger(opts.limit) && (opts.limit as number) > 0 ? (opts.limit as number) : 5000
  const accrued = await tx.query<{ id: string }>(
    `INSERT INTO referral_accrual (referred_tenant_id, source_ledger_entry_id)
     SELECT l.tenant_id, l.id
       FROM referral r
       JOIN wallet_ledger l ON l.tenant_id = r.referred_tenant_id AND l.kind = 'USAGE' AND l.created_at >= r.created_at
      WHERE NOT EXISTS (SELECT 1 FROM referral_accrual a WHERE a.referred_tenant_id = l.tenant_id AND a.source_ledger_entry_id = l.id)
      ORDER BY l.created_at, l.id
      LIMIT $1
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [limit],
  )
  const reversed = await tx.query<{ id: string }>(
    `INSERT INTO referral_accrual (referred_tenant_id, source_ledger_entry_id)
     SELECT l.tenant_id, l.id
       FROM wallet_ledger l
       JOIN referral_accrual a ON a.referred_tenant_id = l.tenant_id AND a.source_ledger_entry_id = l.reverses_entry_id AND a.kind = 'ACCRUAL'
      WHERE l.kind = 'ADJUSTMENT'
        AND NOT EXISTS (SELECT 1 FROM referral_accrual x WHERE x.referred_tenant_id = l.tenant_id AND x.source_ledger_entry_id = l.id)
      ORDER BY l.created_at, l.id
      LIMIT $1
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [limit],
  )
  return { accrued: accrued.rows.length, reversed: reversed.rows.length }
}

export interface ReferralPayoutRecord {
  readonly tenantId: string
  readonly payoutId: string
  readonly currency: string
  readonly amountUsdMicros: string
  readonly amountMicros: string
}

/**
 * 后台任务：把每个推荐人尚未发放、合计为正的计提一次入到它的钱包（REFERRAL_CREDIT）。
 * 合计为负或为零时结转到下次（不倒扣钱包）；推荐人停用、没开钱包、缺当天汇率、折算后不足 1 micro 时跳过，下次再发。
 */
export async function payoutReferralCreditsInTx(
  tx: Tx,
  input: { readonly staffId: string; readonly limit?: number },
): Promise<{ payouts: ReferralPayoutRecord[]; skippedTenantIds: string[] }> {
  const staffId = assertUuidInput(input?.staffId, 'staffId')
  const limit = Number.isInteger(input.limit) && (input.limit as number) > 0 ? (input.limit as number) : 500
  const { rows: candidates } = await tx.query<{ tenant_id: string }>(
    `SELECT a.tenant_id
       FROM referral_accrual a
       JOIN tenant t ON t.id = a.tenant_id AND t.status IN ('ONBOARDING', 'ACTIVE')
       JOIN wallet w ON w.tenant_id = a.tenant_id
      WHERE NOT EXISTS (SELECT 1 FROM referral_payout_item i WHERE i.tenant_id = a.tenant_id AND i.accrual_id = a.id)
      GROUP BY a.tenant_id
     HAVING sum(a.amount_usd_micros) > 0
      ORDER BY a.tenant_id
      LIMIT $1`,
    [limit],
  )
  const payouts: ReferralPayoutRecord[] = []
  const skippedTenantIds: string[] = []
  for (const { tenant_id: tenantId } of candidates) {
    await tx.query('SAVEPOINT referral_payout')
    try {
      // 同一推荐人的发放在它的余额闸上排队（计提表只增不改，不能 FOR UPDATE）；并发时第二笔会撞上计提的“最多发放一次”主键
      await tx.query('SELECT 1 FROM balance_gate WHERE tenant_id = $1 FOR UPDATE', [tenantId])
      const { rows: pending } = await tx.query<{ id: string; amount: string }>(
        `SELECT a.id, a.amount_usd_micros::text AS amount
           FROM referral_accrual a
          WHERE a.tenant_id = $1
            AND NOT EXISTS (SELECT 1 FROM referral_payout_item i WHERE i.tenant_id = a.tenant_id AND i.accrual_id = a.id)
          ORDER BY a.created_at, a.id`,
        [tenantId],
      )
      const net = pending.reduce((sum, r) => sum + BigInt(r.amount), 0n)
      if (net <= 0n) {
        await tx.query('RELEASE SAVEPOINT referral_payout')
        continue
      }
      const { rows: created } = await tx.query<{ id: string; currency: string; amount_micros: string }>(
        `INSERT INTO referral_payout (tenant_id, currency, amount_usd_micros, amount_micros, idempotency_key, created_by)
         VALUES ($1::uuid, 'USD', $2::bigint, 1, 'referral_payout:' || $1::text || ':' || md5($3::text), $4::uuid)
         RETURNING id, currency, amount_micros::text AS amount_micros`,
        [tenantId, net.toString(), pending.map((p) => p.id).join(','), staffId],
      )
      const payout = created[0]
      if (!payout) throw new AppError('internal', 'referral payout insert returned no row')
      await tx.query(
        `INSERT INTO referral_payout_item (tenant_id, payout_id, accrual_id)
         SELECT $1, $2, unnest($3::uuid[])`,
        [tenantId, payout.id, pending.map((p) => p.id)],
      )
      await tx.query(
        `INSERT INTO wallet_ledger (tenant_id, currency, kind, amount_micros, referral_payout_id, idempotency_key)
         SELECT p.tenant_id, p.currency, 'REFERRAL_CREDIT', p.amount_micros, p.id, 'referral_payout:' || p.id
           FROM referral_payout p WHERE p.tenant_id = $1 AND p.id = $2`,
        [tenantId, payout.id],
      )
      await tx.query('RELEASE SAVEPOINT referral_payout')
      payouts.push({ tenantId, payoutId: payout.id, currency: payout.currency, amountUsdMicros: net.toString(), amountMicros: payout.amount_micros })
    } catch (err) {
      await tx.query('ROLLBACK TO SAVEPOINT referral_payout')
      await tx.query('RELEASE SAVEPOINT referral_payout')
      // 推荐人停用、没开钱包、缺汇率、折算后为 0：这一位先累计，其余照常发放
      if (err instanceof AppError) throw err
      skippedTenantIds.push(tenantId)
    }
  }
  return { payouts, skippedTenantIds }
}

export interface MyReferralSummary {
  readonly code: string | null
  readonly sharePath: string | null
  readonly shareBps: number | null
  readonly referred: ReadonlyArray<{ readonly referralId: string; readonly maskedName: string; readonly boundAtIso: string; readonly accruedUsdMicros: string }>
  readonly totals: { readonly accruedUsdMicros: string; readonly paidUsdMicros: string; readonly pendingUsdMicros: string }
  readonly payouts: ReadonlyArray<{
    readonly id: string
    readonly currency: string
    readonly amountMicros: string
    readonly amountUsdMicros: string
    readonly createdAtIso: string
  }>
}

const iso = (v: Date | string): string => new Date(v).toISOString()

/** 商户后台：本店的推荐码、分享链接、当前比例、推荐了谁（打码）与收益。需要 wallet.manage 读权限（所有者、管理员、财务） */
export async function getMyReferralSummaryInDb(db: Db, member: { readonly tenantId: string; readonly userId: string }): Promise<MyReferralSummary> {
  const tenantId = assertUuidInput(member?.tenantId, 'tenantId')
  const userId = assertUuidInput(member?.userId, 'userId')
  try {
    return await db.asTenant({ tenantId, userId, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const { rows: gate } = await tx.query<{ code: string | null }>(
        `SELECT c.code
           FROM tenant t
           JOIN membership m ON m.tenant_id = t.id AND m.user_id = $2 AND m.status = 'ACTIVE'
           LEFT JOIN referral_code c ON c.tenant_id = t.id
          WHERE t.id = $1 AND t.status IN ('ONBOARDING', 'ACTIVE') AND app_member_can(t.id, 'wallet.manage', 'read')`,
        [tenantId, userId],
      )
      if (gate.length === 0) throw new AppError('forbidden', 'wallet.manage read access required')
      const code = gate[0]?.code ?? null
      const { rows: rate } = await tx.query<{ share_bps: number }>(
        'SELECT share_bps FROM referral_share_config WHERE effective_from <= now() ORDER BY effective_from DESC, created_at DESC LIMIT 1',
      )
      const { rows: referred } = await tx.query<{ id: string; referred_label: string; created_at: Date | string; accrued: string }>(
        `SELECT r.id, r.referred_label, r.created_at,
                COALESCE((SELECT sum(a.amount_usd_micros) FROM referral_accrual a WHERE a.tenant_id = r.tenant_id AND a.referral_id = r.id), 0)::text AS accrued
           FROM referral r WHERE r.tenant_id = $1 ORDER BY r.created_at DESC, r.id`,
        [tenantId],
      )
      const { rows: totals } = await tx.query<{ accrued: string; paid: string }>(
        `SELECT COALESCE((SELECT sum(amount_usd_micros) FROM referral_accrual WHERE tenant_id = $1), 0)::text AS accrued,
                COALESCE((SELECT sum(amount_usd_micros) FROM referral_payout WHERE tenant_id = $1), 0)::text AS paid`,
        [tenantId],
      )
      const { rows: payouts } = await tx.query<{ id: string; currency: string; amount_micros: string; amount_usd_micros: string; created_at: Date | string }>(
        `SELECT id, currency, amount_micros::text AS amount_micros, amount_usd_micros::text AS amount_usd_micros, created_at
           FROM referral_payout WHERE tenant_id = $1 ORDER BY created_at DESC, id LIMIT 100`,
        [tenantId],
      )
      const accrued = BigInt(totals[0]?.accrued ?? '0')
      const paid = BigInt(totals[0]?.paid ?? '0')
      return {
        code,
        sharePath: code ? `/join?ref=${code}` : null,
        shareBps: rate[0]?.share_bps ?? null,
        referred: referred.map((r) => ({ referralId: r.id, maskedName: r.referred_label, boundAtIso: iso(r.created_at), accruedUsdMicros: r.accrued })),
        totals: { accruedUsdMicros: accrued.toString(), paidUsdMicros: paid.toString(), pendingUsdMicros: (accrued - paid).toString() },
        payouts: payouts.map((p) => ({
          id: p.id,
          currency: p.currency,
          amountMicros: p.amount_micros,
          amountUsdMicros: p.amount_usd_micros,
          createdAtIso: iso(p.created_at),
        })),
      }
    })
  } catch (error) {
    if (error instanceof Error && error.message === '该用户不是此租户的 ACTIVE 成员') {
      throw new AppError('forbidden', 'wallet.manage read access required')
    }
    throw error
  }
}

interface StaffCtx {
  readonly staffId: string
  readonly reason: string
}

function assertReason(reason: unknown): string {
  const text = typeof reason === 'string' ? reason.trim() : ''
  if (text.length < 4 || text.length > 500) throw new AppError('invalid_input', 'reason must be 4-500 characters')
  return text
}

export interface ReferralShareConfigItem {
  readonly id: string
  readonly shareBps: number
  readonly effectiveFromIso: string
  readonly reason: string
  readonly createdBy: string | null
  readonly isSeed: boolean
  readonly createdAtIso: string
}

/** 运营台：调整平台级返利比例（万分比，基数是平台加价部分）。不许追溯；写审计日志由触发器完成 */
export async function setReferralShareRateInDb(
  db: Db,
  input: StaffCtx & { readonly shareBps: number; readonly effectiveFrom?: string | null },
): Promise<{ id: string; shareBps: number; effectiveFromIso: string }> {
  const staffId = assertUuidInput(input?.staffId, 'staffId')
  const reason = assertReason(input.reason)
  const shareBps = input.shareBps
  if (!Number.isInteger(shareBps) || shareBps < 0 || shareBps > 10000) throw new AppError('invalid_input', 'shareBps must be an integer between 0 and 10000')
  let effectiveFrom: string | null = null
  if (input.effectiveFrom !== undefined && input.effectiveFrom !== null && input.effectiveFrom !== '') {
    const t = new Date(input.effectiveFrom)
    if (Number.isNaN(t.getTime())) throw new AppError('invalid_input', 'effectiveFrom must be an ISO timestamp')
    effectiveFrom = t.toISOString()
  }
  return db.asPlatform({ staffId, reason }, async (tx) => {
    const { rows } = await tx.query<{ id: string; share_bps: number; effective_from: Date | string }>(
      `INSERT INTO referral_share_config (share_bps, effective_from, reason, created_by)
       VALUES ($1, COALESCE($2::timestamptz, now()), $3, $4)
       RETURNING id, share_bps, effective_from`,
      [shareBps, effectiveFrom, reason, staffId],
    )
    const row = rows[0]
    if (!row) throw new AppError('internal', 'referral share config insert returned no row')
    return { id: row.id, shareBps: row.share_bps, effectiveFromIso: iso(row.effective_from) }
  })
}

/** 运营台：返利比例历史（新的在前） */
export async function listReferralShareConfigInDb(db: Db, ctx: StaffCtx): Promise<ReferralShareConfigItem[]> {
  const staffId = assertUuidInput(ctx?.staffId, 'staffId')
  const reason = assertReason(ctx.reason)
  return db.asPlatform({ staffId, reason }, async (tx) => {
    const { rows } = await tx.query<{
      id: string
      share_bps: number
      effective_from: Date | string
      reason: string
      created_by: string | null
      is_seed: boolean
      created_at: Date | string
    }>('SELECT id, share_bps, effective_from, reason, created_by, is_seed, created_at FROM referral_share_config ORDER BY effective_from DESC, created_at DESC')
    return rows.map((r) => ({
      id: r.id,
      shareBps: r.share_bps,
      effectiveFromIso: iso(r.effective_from),
      reason: r.reason,
      createdBy: r.created_by,
      isSeed: r.is_seed,
      createdAtIso: iso(r.created_at),
    }))
  })
}

export interface OpsReferralItem {
  readonly referralId: string
  readonly referrerTenantId: string
  readonly referrerName: string
  readonly referredTenantId: string
  readonly referredName: string
  readonly code: string
  readonly boundAtIso: string
  readonly accruedUsdMicros: string
  readonly paidUsdMicros: string
}

/** 运营台：推荐关系与每条关系的计提、已发放金额（美元 micros） */
export async function listReferralsForOpsInDb(db: Db, ctx: StaffCtx & { readonly limit?: number }): Promise<OpsReferralItem[]> {
  const staffId = assertUuidInput(ctx?.staffId, 'staffId')
  const reason = assertReason(ctx.reason)
  const limit = Number.isInteger(ctx.limit) && (ctx.limit as number) > 0 ? Math.min(ctx.limit as number, 1000) : 200
  return db.asPlatform({ staffId, reason }, async (tx) => {
    const { rows } = await tx.query<{
      id: string
      tenant_id: string
      referrer_name: string
      referred_tenant_id: string
      referred_name: string
      code: string
      created_at: Date | string
      accrued: string
      paid: string
    }>(
      `SELECT r.id, r.tenant_id, rt.display_name_zh AS referrer_name, r.referred_tenant_id, dt.display_name_zh AS referred_name, r.code, r.created_at,
              COALESCE((SELECT sum(a.amount_usd_micros) FROM referral_accrual a WHERE a.tenant_id = r.tenant_id AND a.referral_id = r.id), 0)::text AS accrued,
              COALESCE((SELECT sum(a.amount_usd_micros) FROM referral_accrual a
                          JOIN referral_payout_item i ON i.tenant_id = a.tenant_id AND i.accrual_id = a.id
                         WHERE a.tenant_id = r.tenant_id AND a.referral_id = r.id), 0)::text AS paid
         FROM referral r
         JOIN tenant rt ON rt.id = r.tenant_id
         JOIN tenant dt ON dt.id = r.referred_tenant_id
        ORDER BY r.created_at DESC, r.id
        LIMIT $1`,
      [limit],
    )
    return rows.map((r) => ({
      referralId: r.id,
      referrerTenantId: r.tenant_id,
      referrerName: r.referrer_name,
      referredTenantId: r.referred_tenant_id,
      referredName: r.referred_name,
      code: r.code,
      boundAtIso: iso(r.created_at),
      accruedUsdMicros: r.accrued,
      paidUsdMicros: r.paid,
    }))
  })
}
