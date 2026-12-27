// Wave 2 Worker 2 shared PostgreSQL helpers for Wallet MEDIUM defects:
// - D-50: Per-scope AI task budget enforcement (LiteLLM per-scope spend ceiling + Lago prepaid wallet single-batch overrun grants)
// - D-48: Persistent PostgreSQL cost-cap policies (wallet.estimate_confirm_threshold_micros + DAILY INQUIRY/SITE_CHAT budgets) & hold queue
// - D-49: Verified binary transfer-slip upload with SHA-256 content addressing & object storage persistence

import { createHash } from 'node:crypto'
import type { ObjectStorageAdapter } from '@platform/adapters'
import { AppError } from '@platform/core'
import type { Tx } from '@platform/db'
import {
  canWriteWalletFinance,
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
} from '@/app/api/wallet/_shared'
import type { CostCapJobInput, CostCapJobStatus } from '@/app/wallet/cost-cap/wallet-cost-cap-model'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'
import type { AdminSession } from '@/server/session'

export type MeteredTaskKey =
  | 'inquiry.ai_reply_draft'
  | 'catalog.multilingual_translate'
  | 'weekly_report.ai_summary'
  | 'social.aggregator_publish'
  | 'kyb.entity_check'
  | 'site_chat.ai_reply'

export type EnforcedBudgetScope = 'SOCIAL' | 'INQUIRY' | 'SITE_CHAT' | 'WEEKLY_REPORT'

export interface GovernedChargeOutcome {
  readonly ok?: boolean
  readonly code?: string
  readonly deduplicated?: boolean
  readonly usageChargeId?: string
  readonly ledgerEntryId?: string
  readonly taskKey?: string
  readonly chargeKind?: string
  readonly currency?: string
  readonly costMicros?: string
  readonly priceMicros?: string
  readonly amountMicros?: string
  readonly availableMicros?: string
  readonly requiredMicros?: string
  readonly monthlySpendMicros?: string
  readonly monthlyCapMicros?: string
  readonly monthlySpentMicros?: string
  readonly dailyCapMicros?: string
  readonly dailySpentMicros?: string
  readonly thresholdMicros?: string
  readonly shortfallMicros?: string
  readonly budgetScope?: string | null
  readonly period?: 'MONTHLY' | 'DAILY'
  readonly consumedOverrunGrantId?: string | null
}

export function mapTaskKeyToBudgetScope(taskKey: MeteredTaskKey): EnforcedBudgetScope | null {
  switch (taskKey) {
    case 'inquiry.ai_reply_draft':
      return 'INQUIRY'
    case 'weekly_report.ai_summary':
      return 'WEEKLY_REPORT'
    case 'social.aggregator_publish':
      return 'SOCIAL'
    case 'site_chat.ai_reply':
      return 'SITE_CHAT'
    case 'catalog.multilingual_translate':
    case 'kyb.entity_check':
      return null
  }
}

async function executeSiteChatMeteredChargeInTx(tx: Tx, session: AdminSession, idempotencyKey: string, units: number): Promise<GovernedChargeOutcome> {
  const walletRes = await tx.query<{ currency: string }>('SELECT currency FROM wallet WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])
  const currency = walletRes.rows[0]?.currency
  if (!currency) {
    return { ok: false, code: 'wallet_not_opened' }
  }

  const gateRes = await tx.query<{ balance_micros: string; held_micros: string }>(
    'SELECT balance_micros::text AS balance_micros, held_micros::text AS held_micros FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE',
    [session.tenantId],
  )
  const balance = toBigIntSafe(gateRes.rows[0]?.balance_micros)
  const held = toBigIntSafe(gateRes.rows[0]?.held_micros)

  const existingRes = await tx.query<{
    id: string
    charge_kind: string
    cost_micros: string
    price_micros: string
    amount_micros: string
  }>(
    `SELECT id::text AS id, charge_kind, cost_micros::text AS cost_micros, price_micros::text AS price_micros, amount_micros::text AS amount_micros
       FROM usage_charge
      WHERE tenant_id = $1::uuid
        AND idempotency_key = $2
      LIMIT 1`,
    [session.tenantId, idempotencyKey],
  )
  const existing = existingRes.rows[0]
  if (existing) {
    const ledgerRes = await tx.query<{ id: string }>(
      'SELECT id::text AS id FROM wallet_ledger WHERE tenant_id = $1::uuid AND usage_charge_id = $2::uuid LIMIT 1',
      [session.tenantId, existing.id],
    )
    const monthRes = await tx.query<{ spent: string }>(
      `SELECT COALESCE(sum(u.amount_micros), 0)::text AS spent
         FROM usage_charge u
         LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
        WHERE u.tenant_id = $1::uuid
          AND u.occurred_at >= date_trunc('month', now())
          AND u.task_key <> 'sandbox.test_charge'
          AND (u.hold_id IS NULL OR h.status = 'SETTLED')`,
      [session.tenantId],
    )
    return {
      ok: true,
      deduplicated: true,
      usageChargeId: existing.id,
      ledgerEntryId: ledgerRes.rows[0]?.id,
      taskKey: 'site_chat.ai_reply',
      chargeKind: existing.charge_kind,
      currency,
      costMicros: existing.cost_micros,
      priceMicros: existing.price_micros,
      amountMicros: existing.amount_micros,
      availableMicros: String(balance - held),
      monthlySpendMicros: monthRes.rows[0]?.spent ?? '0',
    }
  }

  const listRes = await tx.query<{ id: string | null; markup_bps: number }>(
    `SELECT l.id::text AS id, l.markup_bps
       FROM price_list l
      WHERE l.id = a5_price_list_in_effect(now())
      LIMIT 1`,
  )
  const priceList = listRes.rows[0]
  if (!priceList?.id) {
    return { ok: false, code: 'price_list_unavailable' }
  }

  const itemRes = await tx.query<{
    id: string
    kind: string
    unit: string
    input_cost_per_mtok_micros: string | null
    output_cost_per_mtok_micros: string | null
    unit_cost_micros: string | null
  }>(
    `SELECT i.id::text AS id, i.kind, i.unit,
            i.input_cost_per_mtok_micros::text AS input_cost_per_mtok_micros,
            i.output_cost_per_mtok_micros::text AS output_cost_per_mtok_micros,
            i.unit_cost_micros::text AS unit_cost_micros
       FROM price_item i
      WHERE i.price_list_id = $1::uuid
      ORDER BY (i.kind = 'MODEL' AND i.unit = 'TOKEN' AND i.code = 'platform-text-v1') DESC,
               (i.kind = 'MODEL' AND i.unit = 'TOKEN') DESC,
               i.created_at ASC
      LIMIT 1`,
    [priceList.id],
  )
  const item = itemRes.rows[0]
  if (!item) {
    return { ok: false, code: 'tariff_unavailable' }
  }

  const bigUnits = BigInt(units)
  const inTokens = item.unit === 'TOKEN' ? 3000n * bigUnits : 0n
  const outTokens = item.unit === 'TOKEN' ? 1500n * bigUnits : 0n
  const qty = item.unit === 'TOKEN' ? 0 : units

  let costMicros: bigint
  if (item.unit === 'TOKEN') {
    const inCost = item.input_cost_per_mtok_micros !== null ? toBigIntSafe(item.input_cost_per_mtok_micros) : 1_000_000n
    const outCost = item.output_cost_per_mtok_micros !== null ? toBigIntSafe(item.output_cost_per_mtok_micros) : 2_000_000n
    const computed = (inTokens * inCost + outTokens * outCost + 999_999n) / 1_000_000n
    costMicros = computed > 1n ? computed : 1n
  } else {
    const unitCost = item.unit_cost_micros !== null ? toBigIntSafe(item.unit_cost_micros) : 100_000n
    const computed = bigUnits * unitCost
    costMicros = computed > 1n ? computed : 1n
  }

  const priceMicros = (costMicros * BigInt(10_000 + priceList.markup_bps) + 9_999n) / 10_000n
  let fxRateId: string | null = null
  let fxRate: string | null = null
  let amountMicros = priceMicros

  if (currency !== 'USD') {
    const fxRes = await tx.query<{ id: string; rate: string; converted: string }>(
      `SELECT f.id::text AS id, f.rate::text AS rate, ceil($2::numeric * f.rate)::bigint::text AS converted
         FROM fx_rate f
        WHERE f.quote_currency = $1
          AND f.effective_date <= current_date
        ORDER BY f.effective_date DESC
        LIMIT 1`,
      [currency, priceMicros.toString()],
    )
    const fx = fxRes.rows[0]
    if (!fx) {
      return { ok: false, code: 'fx_rate_unavailable', currency }
    }
    fxRateId = fx.id
    fxRate = fx.rate
    amountMicros = toBigIntSafe(fx.converted)
  }

  if (balance - held < amountMicros) {
    return {
      ok: false,
      code: 'insufficient_balance',
      currency,
      availableMicros: String(balance - held),
      requiredMicros: String(amountMicros),
    }
  }

  const totalSpentRes = await tx.query<{ spent: string }>(
    `SELECT COALESCE(sum(u.amount_micros), 0)::text AS spent
       FROM usage_charge u
       LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
      WHERE u.tenant_id = $1::uuid
        AND u.occurred_at >= date_trunc('month', now())
        AND u.task_key <> 'sandbox.test_charge'
        AND (u.hold_id IS NULL OR h.status = 'SETTLED')`,
    [session.tenantId],
  )
  const totalMonthSpent = toBigIntSafe(totalSpentRes.rows[0]?.spent)

  const totalBudgetRes = await tx.query<{ limit_micros: string; freeze_100_enabled: boolean | null }>(
    `SELECT limit_micros::text AS limit_micros, freeze_100_enabled
       FROM budget
      WHERE tenant_id = $1::uuid
        AND scope = 'TOTAL'
        AND period = 'MONTHLY'
      LIMIT 1`,
    [session.tenantId],
  )
  const totalBudget = totalBudgetRes.rows[0]
  const totalLimit = toBigIntSafe(totalBudget?.limit_micros)
  let consumedOverrunGrantId: string | null = null

  if (totalBudget && totalLimit > 0n && (totalBudget.freeze_100_enabled ?? true) && totalMonthSpent + amountMicros > totalLimit) {
    const shortfall = totalMonthSpent + amountMicros - totalLimit
    const grantRes = await tx.query<{ id: string }>(
      `SELECT id::text AS id
         FROM wallet_overrun_grant
        WHERE tenant_id = $1::uuid
          AND status = 'ACTIVE'
          AND overrun_limit_micros >= $2::bigint
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE`,
      [session.tenantId, shortfall.toString()],
    )
    consumedOverrunGrantId = grantRes.rows[0]?.id ?? null
    if (!consumedOverrunGrantId) {
      return {
        ok: false,
        code: 'budget_frozen',
        budgetScope: 'TOTAL',
        period: 'MONTHLY',
        currency,
        monthlyCapMicros: String(totalLimit),
        monthlySpentMicros: String(totalMonthSpent),
        requiredMicros: String(amountMicros),
        shortfallMicros: String(shortfall),
      }
    }
  }

  const insRes = await tx.query<{ id: string }>(
    `INSERT INTO usage_charge (
       tenant_id, currency, idempotency_key, occurred_at,
       charge_kind, task_key, budget_scope, user_id,
       price_list_id, price_item_id,
       input_tokens, output_tokens, cached_tokens, quantity,
       cost_micros, markup_bps, price_micros,
       fx_rate_id, fx_rate, amount_micros
     ) VALUES (
       $1::uuid, $2, $3, now(),
       $4, 'site_chat.ai_reply', 'SITE_CHAT', $5::uuid,
       $6::uuid, $7::uuid,
       $8::bigint, $9::bigint, 0, $10::int,
       $11::bigint, $12::int, $13::bigint,
       $14::uuid, $15::numeric, $16::bigint
     )
     RETURNING id::text AS id`,
    [
      session.tenantId,
      currency,
      idempotencyKey,
      item.kind,
      session.userId,
      priceList.id,
      item.id,
      inTokens.toString(),
      outTokens.toString(),
      qty,
      costMicros.toString(),
      priceList.markup_bps,
      priceMicros.toString(),
      fxRateId,
      fxRate,
      amountMicros.toString(),
    ],
  )
  const chargeId = insRes.rows[0]?.id
  if (!chargeId) {
    return { ok: false, code: 'tariff_unavailable' }
  }

  await tx.query(
    `INSERT INTO usage_event_outbox (tenant_id, transaction_id, event_code, occurred_at, payload, usage_charge_id)
     VALUES ($1::uuid, $2, 'site_chat_ai_reply', now(), $3::jsonb, $4::uuid)`,
    [
      session.tenantId,
      `usage:${chargeId}`,
      JSON.stringify({
        taskKey: 'site_chat.ai_reply',
        chargeKind: item.kind,
        units,
        amountMicros: Number(amountMicros),
      }),
      chargeId,
    ],
  )

  if (consumedOverrunGrantId) {
    await tx.query(
      `UPDATE wallet_overrun_grant
          SET status = 'CONSUMED',
              consumed_usage_charge_id = $2::uuid,
              consumed_at = now()
        WHERE tenant_id = $1::uuid
          AND id = $3::uuid`,
      [session.tenantId, chargeId, consumedOverrunGrantId],
    )
  }

  const ledgerRes = await tx.query<{ id: string }>(
    'SELECT id::text AS id FROM wallet_ledger WHERE tenant_id = $1::uuid AND usage_charge_id = $2::uuid LIMIT 1',
    [session.tenantId, chargeId],
  )
  const newGateRes = await tx.query<{ avail: string }>('SELECT (balance_micros - held_micros)::text AS avail FROM balance_gate WHERE tenant_id = $1::uuid', [
    session.tenantId,
  ])

  return {
    ok: true,
    deduplicated: false,
    usageChargeId: chargeId,
    ledgerEntryId: ledgerRes.rows[0]?.id,
    taskKey: 'site_chat.ai_reply',
    chargeKind: item.kind,
    currency,
    costMicros: String(costMicros),
    priceMicros: String(priceMicros),
    amountMicros: String(amountMicros),
    availableMicros: newGateRes.rows[0]?.avail ?? '0',
    monthlySpendMicros: String(totalMonthSpent + amountMicros),
    consumedOverrunGrantId,
  }
}

async function ensureOverrunGrantCoversShortfallInTx(
  tx: Tx,
  tenantId: string,
  chargeId: string,
  shortfallMicros: bigint,
  alreadyConsumedGrantId: string | null | undefined,
): Promise<string | null> {
  if (alreadyConsumedGrantId) {
    const existingGrantRes = await tx.query<{ overrun_limit_micros: string }>(
      `SELECT overrun_limit_micros::text AS overrun_limit_micros
         FROM wallet_overrun_grant
        WHERE tenant_id = $1::uuid
          AND id = $2::uuid
        LIMIT 1`,
      [tenantId, alreadyConsumedGrantId],
    )
    const limit = toBigIntSafe(existingGrantRes.rows[0]?.overrun_limit_micros)
    if (limit >= shortfallMicros) {
      return alreadyConsumedGrantId
    }
  }

  const activeGrantRes = await tx.query<{ id: string }>(
    `SELECT id::text AS id
       FROM wallet_overrun_grant
      WHERE tenant_id = $1::uuid
        AND status = 'ACTIVE'
        AND overrun_limit_micros >= $2::bigint
      ORDER BY created_at ASC
      LIMIT 1
      FOR UPDATE`,
    [tenantId, shortfallMicros.toString()],
  )
  const grantId = activeGrantRes.rows[0]?.id ?? null
  if (!grantId) return null

  await tx.query(
    `UPDATE wallet_overrun_grant
        SET status = 'CONSUMED',
            consumed_usage_charge_id = $2::uuid,
            consumed_at = now()
      WHERE tenant_id = $1::uuid
        AND id = $3::uuid`,
    [tenantId, chargeId, grantId],
  )
  return grantId
}

/**
 * Executes a metered usage charge while enforcing:
 * 1) TOTAL monthly budget (via SQL RPC / Lago prepaid balance gate),
 * 2) Per-scope MONTHLY AI task budgets saved by PUT /api/wallet/budgets (LiteLLM category budget guard — D-50),
 * 3) Per-scope DAILY AI task budgets for INQUIRY and SITE_CHAT (D-48 / D-50),
 * 4) Single-task confirm threshold wallet.estimate_confirm_threshold_micros (D-48).
 */
export async function executeGovernedMeteredUsageChargeInTx(
  tx: Tx,
  session: AdminSession,
  params: {
    readonly taskKey: MeteredTaskKey
    readonly idempotencyKey: string
    readonly units: number
    readonly confirmAboveThreshold?: boolean
  },
): Promise<GovernedChargeOutcome> {
  await tx.query('SAVEPOINT sp_ub2_metered_charge')

  let payload: GovernedChargeOutcome | undefined
  if (params.taskKey === 'site_chat.ai_reply') {
    payload = await executeSiteChatMeteredChargeInTx(tx, session, params.idempotencyKey, params.units)
  } else {
    const rpcRes = await tx.query<{ payload: GovernedChargeOutcome }>('SELECT a5_execute_metered_usage_charge($1, $2, $3::int) AS payload', [
      params.taskKey,
      params.idempotencyKey,
      params.units,
    ])
    payload = rpcRes.rows[0]?.payload
  }

  if (!payload) {
    await tx.query('ROLLBACK TO SAVEPOINT sp_ub2_metered_charge')
    await tx.query('RELEASE SAVEPOINT sp_ub2_metered_charge')
    return { ok: false, code: 'tariff_unavailable' }
  }

  if (!payload.ok || payload.deduplicated || !payload.usageChargeId) {
    await tx.query('RELEASE SAVEPOINT sp_ub2_metered_charge')
    return payload
  }

  const amountMicros = toBigIntSafe(payload.amountMicros)
  const chargeId = payload.usageChargeId
  let consumedGrantId: string | null = payload.consumedOverrunGrantId ?? null

  // 1) Enforce single-task cost-cap threshold (wallet.estimate_confirm_threshold_micros) when configured (> 0)
  const thresholdRes = await tx.query<{ estimate_confirm_threshold_micros: string | null }>(
    'SELECT estimate_confirm_threshold_micros::text AS estimate_confirm_threshold_micros FROM wallet WHERE tenant_id = $1::uuid LIMIT 1',
    [session.tenantId],
  )
  const thresholdRaw = thresholdRes.rows[0]?.estimate_confirm_threshold_micros ?? null
  const thresholdMicros = thresholdRaw !== null ? toBigIntSafe(thresholdRaw) : 0n
  if (thresholdMicros > 0n && amountMicros > thresholdMicros && !params.confirmAboveThreshold && !consumedGrantId) {
    await tx.query('ROLLBACK TO SAVEPOINT sp_ub2_metered_charge')
    await tx.query('RELEASE SAVEPOINT sp_ub2_metered_charge')
    return {
      ok: false,
      code: 'cost_cap_confirmation_required',
      currency: payload.currency,
      thresholdMicros: String(thresholdMicros),
      requiredMicros: String(amountMicros),
    }
  }

  // 2) Enforce per-scope MONTHLY & DAILY AI task budgets saved in `budget`
  const taskScope = mapTaskKeyToBudgetScope(params.taskKey)
  if (taskScope) {
    const scopeBudgetsRes = await tx.query<{
      period: 'MONTHLY' | 'DAILY'
      limit_micros: string
      freeze_100_enabled: boolean | null
    }>(
      `SELECT period, limit_micros::text AS limit_micros, freeze_100_enabled
         FROM budget
        WHERE tenant_id = $1::uuid
          AND scope = $2
        ORDER BY (period = 'MONTHLY') DESC`,
      [session.tenantId, taskScope],
    )

    for (const bRow of scopeBudgetsRes.rows) {
      const capMicros = toBigIntSafe(bRow.limit_micros)
      const freezeEnabled = bRow.freeze_100_enabled ?? true
      if (capMicros <= 0n || !freezeEnabled) continue

      const truncUnit = bRow.period === 'DAILY' ? 'day' : 'month'
      const spentRes = await tx.query<{ spent_micros: string }>(
        `SELECT (
           COALESCE((
             SELECT sum(u.amount_micros)
               FROM usage_charge u
               LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
              WHERE u.tenant_id = $1::uuid
                AND u.budget_scope = $2
                AND u.occurred_at >= date_trunc($3, now())
                AND u.task_key <> 'sandbox.test_charge'
                AND (u.hold_id IS NULL OR h.status = 'SETTLED')
           ), 0)
           + COALESCE((
             SELECT sum(r.amount_micros)
               FROM hold r
              WHERE r.tenant_id = $1::uuid
                AND r.status = 'ACTIVE'
                AND r.budget_scope = $2
                AND ($3 = 'month' OR r.created_at >= date_trunc('day', now()))
           ), 0)
         )::text AS spent_micros`,
        [session.tenantId, taskScope, truncUnit],
      )

      const totalPeriodSpentWithCurrent = toBigIntSafe(spentRes.rows[0]?.spent_micros)
      if (totalPeriodSpentWithCurrent > capMicros) {
        const shortfall = totalPeriodSpentWithCurrent - capMicros
        const grantId = await ensureOverrunGrantCoversShortfallInTx(tx, session.tenantId, chargeId, shortfall, consumedGrantId)
        if (!grantId) {
          const priorSpent = totalPeriodSpentWithCurrent > amountMicros ? totalPeriodSpentWithCurrent - amountMicros : 0n
          await tx.query('ROLLBACK TO SAVEPOINT sp_ub2_metered_charge')
          await tx.query('RELEASE SAVEPOINT sp_ub2_metered_charge')
          return {
            ok: false,
            code: 'budget_frozen',
            budgetScope: taskScope,
            period: bRow.period,
            currency: payload.currency,
            monthlyCapMicros: String(capMicros),
            monthlySpentMicros: String(priorSpent),
            ...(bRow.period === 'DAILY'
              ? {
                  dailyCapMicros: String(capMicros),
                  dailySpentMicros: String(priorSpent),
                }
              : {}),
            requiredMicros: String(amountMicros),
            shortfallMicros: String(shortfall),
          }
        }
        consumedGrantId = grantId
      }
    }
  }

  await tx.query('RELEASE SAVEPOINT sp_ub2_metered_charge')
  return {
    ...payload,
    consumedOverrunGrantId: consumedGrantId,
  }
}

// ============================================================================
// D-48: Persistent PostgreSQL Cost-Cap Workspace, Policy & Preflight Holds
// ============================================================================

export interface CostCapPolicySnapshot {
  readonly walletOpened: boolean
  readonly currency: SupportedWalletCurrency | null
  readonly canManageWallet: boolean
  readonly availableBalanceMinor: string | null
  readonly singleTaskConfirmThresholdMinor: number | null
  readonly dailyInquiryCapMinor: number
  readonly dailySiteChatCapMinor: number
  readonly dailyInquirySpentMinor: number
  readonly dailySiteChatSpentMinor: number
  readonly jobs: readonly SerializedCostCapJob[]
}

export interface SerializedCostCapJob {
  readonly id: string
  readonly holdId: string
  readonly title: string
  readonly scopeLabel?: string
  readonly originalBudgetCents: string
  readonly estimatedCostCents: string
  readonly frozenHoldCents: string
  readonly approvedOverrideCapCents: string | null
  readonly status?: CostCapJobStatus
  readonly updatedAt: string
}

export function deserializeCostCapJobInput(job: SerializedCostCapJob): CostCapJobInput {
  return {
    id: job.id,
    title: job.title,
    ...(job.scopeLabel ? { scopeLabel: job.scopeLabel } : {}),
    originalBudgetCents: BigInt(job.originalBudgetCents),
    estimatedCostCents: BigInt(job.estimatedCostCents),
    frozenHoldCents: BigInt(job.frozenHoldCents),
    approvedOverrideCapCents: job.approvedOverrideCapCents !== null ? BigInt(job.approvedOverrideCapCents) : null,
    ...(job.status ? { status: job.status } : {}),
    updatedAt: job.updatedAt,
  }
}

export async function readCostCapWorkspaceInTx(tx: Tx, session: AdminSession): Promise<CostCapPolicySnapshot> {
  const role = await requireActiveWalletMemberRole(tx, session)
  const canManageWallet = canWriteWalletFinance(role)
  const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)

  if (!snapshot.walletOpened || !snapshot.currency) {
    return {
      walletOpened: false,
      currency: null,
      canManageWallet,
      availableBalanceMinor: null,
      singleTaskConfirmThresholdMinor: null,
      dailyInquiryCapMinor: 0,
      dailySiteChatCapMinor: 0,
      dailyInquirySpentMinor: 0,
      dailySiteChatSpentMinor: 0,
      jobs: [],
    }
  }

  const currency = snapshot.currency
  const factor = microsPerMinorUnit(currency)

  const walletThresholdRes = await tx.query<{ estimate_confirm_threshold_micros: string | null }>(
    'SELECT estimate_confirm_threshold_micros::text AS estimate_confirm_threshold_micros FROM wallet WHERE tenant_id = $1::uuid LIMIT 1',
    [session.tenantId],
  )
  const rawThreshold = walletThresholdRes.rows[0]?.estimate_confirm_threshold_micros ?? null
  const singleTaskConfirmThresholdMinor = rawThreshold !== null ? Number(toBigIntSafe(rawThreshold) / factor) : null

  const dailyBudgetRes = await tx.query<{ scope: 'INQUIRY' | 'SITE_CHAT'; limit_micros: string }>(
    `SELECT scope, limit_micros::text AS limit_micros
       FROM budget
      WHERE tenant_id = $1::uuid
        AND period = 'DAILY'
        AND scope IN ('INQUIRY', 'SITE_CHAT')`,
    [session.tenantId],
  )
  const dailyCaps = new Map<'INQUIRY' | 'SITE_CHAT', number>()
  for (const row of dailyBudgetRes.rows) {
    dailyCaps.set(row.scope, Number(toBigIntSafe(row.limit_micros) / factor))
  }

  const dailySpentRes = await tx.query<{ scope: 'INQUIRY' | 'SITE_CHAT'; spent_micros: string }>(
    `SELECT u.budget_scope AS scope, COALESCE(sum(u.amount_micros), 0)::text AS spent_micros
       FROM usage_charge u
       LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
      WHERE u.tenant_id = $1::uuid
        AND u.budget_scope IN ('INQUIRY', 'SITE_CHAT')
        AND u.occurred_at >= date_trunc('day', now())
        AND u.task_key <> 'sandbox.test_charge'
        AND (u.hold_id IS NULL OR h.status = 'SETTLED')
      GROUP BY u.budget_scope`,
    [session.tenantId],
  )
  const dailySpent = new Map<'INQUIRY' | 'SITE_CHAT', number>()
  for (const row of dailySpentRes.rows) {
    dailySpent.set(row.scope, Number(toBigIntSafe(row.spent_micros) / factor))
  }

  const holdsRes = await tx.query<{
    id: string
    currency: string
    status: 'ACTIVE' | 'SETTLED' | 'RELEASED'
    amount_micros: string
    ceiling_micros: string
    task_key: string
    budget_scope: string | null
    created_at: Date | string
    closed_at: Date | string | null
    created_metadata: Record<string, unknown> | null
    decision_action: string | null
    decision_metadata: Record<string, unknown> | null
    decision_at: Date | string | null
  }>(
    `SELECT h.id::text AS id,
            h.currency,
            h.status,
            h.amount_micros::text AS amount_micros,
            h.ceiling_micros::text AS ceiling_micros,
            h.task_key,
            h.budget_scope,
            h.created_at,
            h.closed_at,
            created_meta.metadata AS created_metadata,
            latest_dec.action AS decision_action,
            latest_dec.metadata AS decision_metadata,
            latest_dec.created_at AS decision_at
       FROM hold h
       LEFT JOIN LATERAL (
         SELECT a.metadata
           FROM audit_log a
          WHERE a.tenant_id = h.tenant_id
            AND a.target_type = 'hold'
            AND a.target_id = h.id
            AND a.action = 'wallet.hold_preflight_created'
          ORDER BY a.created_at ASC
          LIMIT 1
       ) created_meta ON true
       LEFT JOIN LATERAL (
         SELECT a.action, a.metadata, a.created_at
           FROM audit_log a
          WHERE a.tenant_id = h.tenant_id
            AND a.target_type = 'hold'
            AND a.target_id = h.id
            AND a.action IN (
              'wallet.hold_overage_authorized',
              'wallet.hold_cap_approved',
              'wallet.hold_paused',
              'wallet.hold_resumed',
              'wallet.hold_released'
            )
          ORDER BY a.created_at DESC
          LIMIT 1
       ) latest_dec ON true
      WHERE h.tenant_id = $1::uuid
      ORDER BY h.created_at DESC
      LIMIT 50`,
    [session.tenantId],
  )

  // wallet-cost-cap-model formats cents at 100 cents per major unit (10,000 micros per cent)
  const jobs: SerializedCostCapJob[] = holdsRes.rows.map((row) => {
    const createdTitle = typeof row.created_metadata?.title === 'string' ? row.created_metadata.title.trim() : ''
    const title = createdTitle || row.task_key
    const originalBudgetCents = toBigIntSafe(row.amount_micros) / 10_000n
    const ceilingCents = toBigIntSafe(row.ceiling_micros) / 10_000n
    const isApproved = row.decision_action === 'wallet.hold_overage_authorized' || row.decision_action === 'wallet.hold_cap_approved'

    let estimatedCostCents = ceilingCents
    const createdEstCents = row.created_metadata?.estimatedCostCents
    const decisionEstCents = row.decision_metadata?.estimatedCostCents
    const prevCeilingMicros = row.decision_metadata?.previousCeilingMicros

    if (typeof createdEstCents === 'string' && /^\d+$/.test(createdEstCents)) {
      estimatedCostCents = toBigIntSafe(createdEstCents)
    } else if (typeof decisionEstCents === 'string' && /^\d+$/.test(decisionEstCents)) {
      estimatedCostCents = toBigIntSafe(decisionEstCents)
    } else if (isApproved && typeof prevCeilingMicros === 'string' && /^\d+$/.test(prevCeilingMicros)) {
      const prevCents = toBigIntSafe(prevCeilingMicros) / 10_000n
      if (prevCents > 0n) estimatedCostCents = prevCents
    }

    let status: CostCapJobStatus | undefined
    if (row.decision_action === 'wallet.hold_paused' && row.status !== 'SETTLED') {
      status = 'PAUSED'
    } else if (row.status === 'RELEASED') {
      status = 'ABORTED_RELEASED'
    }

    const frozenCents = row.status === 'ACTIVE' && status !== 'PAUSED' ? originalBudgetCents : 0n
    const shortHoldCode = toShortWalletCode(row.id, 'HLD')

    return {
      id: shortHoldCode,
      holdId: shortHoldCode,
      title,
      ...(row.budget_scope ? { scopeLabel: row.budget_scope } : {}),
      originalBudgetCents: String(originalBudgetCents),
      estimatedCostCents: String(estimatedCostCents),
      frozenHoldCents: String(frozenCents),
      approvedOverrideCapCents: isApproved ? String(ceilingCents) : null,
      ...(status ? { status } : {}),
      updatedAt: toIsoString(row.closed_at ?? row.decision_at ?? row.created_at),
    }
  })

  return {
    walletOpened: true,
    currency,
    canManageWallet,
    availableBalanceMinor: String((snapshot.availableMicros ?? 0n) / factor),
    singleTaskConfirmThresholdMinor,
    dailyInquiryCapMinor: dailyCaps.get('INQUIRY') ?? 0,
    dailySiteChatCapMinor: dailyCaps.get('SITE_CHAT') ?? 0,
    dailyInquirySpentMinor: dailySpent.get('INQUIRY') ?? 0,
    dailySiteChatSpentMinor: dailySpent.get('SITE_CHAT') ?? 0,
    jobs,
  }
}

export async function saveCostCapPolicyInTx(
  tx: Tx,
  session: AdminSession,
  input: {
    readonly singleTaskConfirmThresholdMinor: number | null
    readonly dailyInquiryCapMinor: number
    readonly dailySiteChatCapMinor: number
  },
): Promise<CostCapPolicySnapshot | null> {
  await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
  const walletRes = await tx.query<{ currency: SupportedWalletCurrency }>('SELECT currency FROM wallet WHERE tenant_id = $1::uuid FOR UPDATE', [
    session.tenantId,
  ])
  const currency = walletRes.rows[0]?.currency
  if (!currency) return null

  const factor = microsPerMinorUnit(currency)
  const thresholdMicros =
    input.singleTaskConfirmThresholdMinor !== null && input.singleTaskConfirmThresholdMinor > 0
      ? String(BigInt(input.singleTaskConfirmThresholdMinor) * factor)
      : null

  await tx.query('UPDATE wallet SET estimate_confirm_threshold_micros = $2::bigint WHERE tenant_id = $1::uuid', [session.tenantId, thresholdMicros])

  const dailyEntries: ReadonlyArray<['INQUIRY' | 'SITE_CHAT', number]> = [
    ['INQUIRY', input.dailyInquiryCapMinor],
    ['SITE_CHAT', input.dailySiteChatCapMinor],
  ]

  for (const [scope, minor] of dailyEntries) {
    const limitMicros = String(BigInt(minor) * factor)
    await tx.query(
      `INSERT INTO budget (tenant_id, currency, scope, period, limit_micros, updated_by)
       VALUES ($1::uuid, $2, $3, 'DAILY', $4::bigint, $5::uuid)
       ON CONFLICT (tenant_id, scope, period)
       DO UPDATE SET limit_micros = EXCLUDED.limit_micros,
                     updated_by = EXCLUDED.updated_by,
                     updated_at = now()`,
      [session.tenantId, currency, scope, limitMicros, session.userId],
    )
  }

  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.cost_cap_policy_saved', 'wallet', $3::jsonb)`,
    [
      session.tenantId,
      session.userId,
      JSON.stringify({
        currency,
        singleTaskConfirmThresholdMinor: input.singleTaskConfirmThresholdMinor,
        dailyInquiryCapMinor: input.dailyInquiryCapMinor,
        dailySiteChatCapMinor: input.dailySiteChatCapMinor,
      }),
    ],
  )

  return readCostCapWorkspaceInTx(tx, session)
}

export async function createCostCapPreflightHoldInTx(
  tx: Tx,
  session: AdminSession,
  input: {
    readonly title: string
    readonly originalBudgetCents: bigint
    readonly estimatedCostCents: bigint
    readonly budgetScope?: EnforcedBudgetScope | null
    readonly idempotencyKey: string
  },
): Promise<{
  readonly holdRef: string
  readonly holdCreated: boolean
  readonly requiresConfirmation: boolean
  readonly frozenHoldCents: string
  readonly createdAt: string
} | null> {
  await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
  const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
  if (!snapshot.walletOpened || !snapshot.currency) return null

  await tx.query('SELECT tenant_id FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])
  const refreshed = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
  const currency = refreshed.currency ?? snapshot.currency
  const availableMicros = refreshed.availableMicros ?? 0n

  // 1 cent in wallet-cost-cap-model = 10,000 micros (1/100 of major unit)
  const budgetMicros = input.originalBudgetCents * 10_000n
  const estimatedMicros = input.estimatedCostCents * 10_000n
  const ceilingMicros = estimatedMicros > budgetMicros ? estimatedMicros : budgetMicros
  const exceeds150x = input.estimatedCostCents * 2n > input.originalBudgetCents * 3n

  const thresholdRes = await tx.query<{ estimate_confirm_threshold_micros: string | null }>(
    'SELECT estimate_confirm_threshold_micros::text AS estimate_confirm_threshold_micros FROM wallet WHERE tenant_id = $1::uuid LIMIT 1',
    [session.tenantId],
  )
  const thresholdRaw = thresholdRes.rows[0]?.estimate_confirm_threshold_micros ?? null
  const thresholdMicros = thresholdRaw !== null ? toBigIntSafe(thresholdRaw) : 0n
  const exceedsSavedThreshold = thresholdMicros > 0n && estimatedMicros > thresholdMicros
  const requiresConfirmation = exceeds150x || exceedsSavedThreshold

  if (availableMicros < budgetMicros) {
    throw new AppError('validation_failed', 'Insufficient available wallet balance to reserve task hold')
  }

  const existingHoldRes = await tx.query<{ id: string; created_at: Date | string }>(
    'SELECT id::text AS id, created_at FROM hold WHERE tenant_id = $1::uuid AND idempotency_key = $2 LIMIT 1',
    [session.tenantId, input.idempotencyKey],
  )
  const existing = existingHoldRes.rows[0]
  if (existing) {
    return {
      holdRef: toShortWalletCode(existing.id, 'HLD'),
      holdCreated: false,
      requiresConfirmation,
      frozenHoldCents: String(input.originalBudgetCents),
      createdAt: toIsoString(existing.created_at),
    }
  }

  const holdIns = await tx.query<{ id: string; created_at: Date | string }>(
    `INSERT INTO hold (tenant_id, currency, amount_micros, ceiling_micros, task_key, budget_scope, idempotency_key)
     VALUES ($1::uuid, $2, $3::bigint, $4::bigint, 'cost_cap.preflight', $5, $6)
     RETURNING id::text AS id, created_at`,
    [session.tenantId, currency, budgetMicros.toString(), ceilingMicros.toString(), input.budgetScope ?? null, input.idempotencyKey],
  )
  const created = holdIns.rows[0]
  if (!created) {
    throw new AppError('external_unavailable', 'Failed to persist cost-cap hold')
  }

  await tx.query(
    `INSERT INTO audit_log (tenant_id, actor_type, actor_id, action, target_type, target_id, metadata)
     VALUES ($1::uuid, 'USER', $2::uuid, 'wallet.hold_preflight_created', 'hold', $3::uuid, $4::jsonb)`,
    [
      session.tenantId,
      session.userId,
      created.id,
      JSON.stringify({
        title: input.title,
        originalBudgetCents: String(input.originalBudgetCents),
        estimatedCostCents: String(input.estimatedCostCents),
        requiresConfirmation,
      }),
    ],
  )

  return {
    holdRef: toShortWalletCode(created.id, 'HLD'),
    holdCreated: true,
    requiresConfirmation,
    frozenHoldCents: String(input.originalBudgetCents),
    createdAt: toIsoString(created.created_at),
  }
}

// ============================================================================
// D-49: Verified Binary Transfer-Slip File Upload & Object Storage Persistence
// ============================================================================

export const MAX_TRANSFER_SLIP_UPLOAD_BYTES = 10 * 1024 * 1024
const ALLOWED_SLIP_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg'])
const EXT_TO_CANONICAL_MIME: Readonly<Record<string, 'application/pdf' | 'image/png' | 'image/jpeg'>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
}

const fallbackMemorySlipStore = new Map<string, { readonly body: Uint8Array; readonly contentType: string }>()

function getTransferSlipObjectStorage(): Pick<ObjectStorageAdapter, 'putObject' | 'getObject'> {
  const bundleStorage = getDefaultStorefrontPublishBundle()?.storage
  if (bundleStorage) return bundleStorage
  return {
    async putObject(input) {
      const key = `${input.tenantId}::${input.path}`
      const bodyBytes =
        typeof input.body === 'string'
          ? new Uint8Array(Buffer.from(input.body, 'utf8'))
          : input.body instanceof Uint8Array
            ? new Uint8Array(input.body)
            : new Uint8Array(input.body)
      fallbackMemorySlipStore.set(key, {
        body: bodyBytes,
        contentType: input.contentType ?? 'application/octet-stream',
      })
      const sha256 = createHash('sha256').update(bodyBytes).digest('hex')
      return {
        key,
        tenantId: input.tenantId,
        path: input.path,
        sizeBytes: bodyBytes.byteLength,
        contentType: input.contentType ?? 'application/octet-stream',
        etag: sha256,
        sha256,
      }
    },
    async getObject(input) {
      const key = `${input.tenantId}::${input.path}`
      const found = fallbackMemorySlipStore.get(key)
      if (!found) return null
      const sha256 = createHash('sha256').update(found.body).digest('hex')
      return {
        body: found.body,
        meta: {
          key,
          tenantId: input.tenantId,
          path: input.path,
          sizeBytes: found.body.byteLength,
          contentType: found.contentType,
          etag: sha256,
          sha256,
        },
      }
    },
  }
}

function isDisguisedDangerousPayload(bytes: Uint8Array): boolean {
  if (bytes.byteLength >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a) return true // MZ (PE executable)
  if (bytes.byteLength >= 4 && bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return true // ELF
  const headText = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 256)))
    .toString('utf8')
    .trimStart()
    .toLowerCase()
  if (
    headText.startsWith('<svg') ||
    headText.startsWith('<!doctype html') ||
    headText.startsWith('<html') ||
    headText.startsWith('<script') ||
    headText.includes('<svg')
  ) {
    return true
  }
  return false
}

export interface StoredTransferSlipObject {
  readonly slipStorageKey: string
  readonly fileSha256: string
  readonly fileSizeBytes: number
  readonly fileMimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
  readonly sanitizedFileName: string
}

export async function validateAndStoreTransferSlipBytes(params: {
  readonly tenantId: string
  readonly fileName: string
  readonly mimeType: string
  readonly declaredSizeBytes?: number
  readonly bytes: Uint8Array
}): Promise<StoredTransferSlipObject> {
  const cleanName = params.fileName.trim().replace(/[/\\]/g, '_')
  if (!cleanName || cleanName.length > 260) {
    throw new AppError('invalid_input', 'Invalid transfer slip file name')
  }

  const byteLength = params.bytes.byteLength
  if (byteLength <= 0) {
    throw new AppError('invalid_input', 'Transfer slip file cannot be empty')
  }
  if (byteLength > MAX_TRANSFER_SLIP_UPLOAD_BYTES) {
    throw new AppError('invalid_input', 'Transfer slip file exceeds 10 MB limit')
  }
  if (params.declaredSizeBytes !== undefined && params.declaredSizeBytes !== byteLength) {
    throw new AppError('invalid_input', 'Declared file size does not match uploaded bytes')
  }

  const ext = cleanName.includes('.') ? (cleanName.split('.').pop()?.toLowerCase() ?? '') : ''
  const extMime = EXT_TO_CANONICAL_MIME[ext]
  const rawMime = params.mimeType.trim().toLowerCase()
  const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime

  const effectiveMime = ALLOWED_SLIP_MIMES.has(normalizedMime)
    ? (normalizedMime as 'application/pdf' | 'image/png' | 'image/jpeg')
    : !normalizedMime || normalizedMime === 'application/octet-stream'
      ? extMime
      : undefined

  if (!effectiveMime || (extMime && extMime !== effectiveMime && !(extMime === 'image/jpeg' && effectiveMime === 'image/jpeg'))) {
    throw new AppError('invalid_input', 'Unsupported transfer slip file format')
  }

  if (isDisguisedDangerousPayload(params.bytes)) {
    throw new AppError('invalid_input', 'Disguised SVG/HTML/executable content rejected')
  }

  const canonicalExt = effectiveMime === 'application/pdf' ? 'pdf' : effectiveMime === 'image/png' ? 'png' : 'jpg'
  const fileSha256 = createHash('sha256').update(params.bytes).digest('hex')
  const slipStorageKey = `wallets/${params.tenantId}/transfer-slips/${fileSha256}.${canonicalExt}`

  const storage = getTransferSlipObjectStorage()
  await storage.putObject({
    tenantId: params.tenantId,
    path: slipStorageKey,
    body: params.bytes,
    contentType: effectiveMime,
  })

  return {
    slipStorageKey,
    fileSha256,
    fileSizeBytes: byteLength,
    fileMimeType: effectiveMime,
    sanitizedFileName: cleanName,
  }
}

export async function readStoredTransferSlipBytes(tenantId: string, slipStorageKey: string): Promise<Uint8Array | null> {
  const storage = getTransferSlipObjectStorage()
  const obj = await storage.getObject({ tenantId, path: slipStorageKey })
  return obj?.body ?? null
}
