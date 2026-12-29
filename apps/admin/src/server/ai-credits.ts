// Wallet credits for the editor AI (A5-03, A5-08, A5-14): no model call without enough credits, and every call is charged
// at the published price. Sandbox test credit never pays for a model (migration 1178).

import type { Permission } from '@platform/core'
import type { Tx } from '@platform/db'
import { readWalletFinancialSnapshotInTx } from '@/app/api/wallet/_shared'
import type { CostConfirmation, ModelCallRefusal, ModelCharge } from '@/lib/ai-types'
import { EDITOR_AI_TASK, METERED_TASKS } from './metered-tasks.ts'
import type { PageSession } from './pages.ts'

export type { CostConfirmation, ModelCallRefusal, ModelCharge }

export interface Tokens {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
}

/** The price code used for a model that has no price of its own */
export const DEFAULT_TEXT_PRICE_CODE = 'platform-text-v1'

/** Which price applies to a call of one of these endpoints: its own, else the default. `keys` is a SQL text array */
const priceMatch = (keys: string) => `(e.key = ANY(${keys}) OR i.code = '${DEFAULT_TEXT_PRICE_CODE}')`
const priceOrder = (keys: string) => `(e.key = ANY(${keys})) DESC NULLS LAST`

export interface TextPrice {
  readonly version: number
  readonly inputUsdMicrosPerMtok: number
  readonly outputUsdMicrosPerMtok: number
}

/** The merchant price a call of one of these endpoints is charged at now; null while none is published */
export async function readTextPrice(tx: Tx, endpointKeys: readonly string[]): Promise<TextPrice | null> {
  const res = await tx.query<{ version: number; input: string; output: string }>(
    `SELECT l.version, i.input_price_per_mtok_micros::text AS input, i.output_price_per_mtok_micros::text AS output
       FROM price_list l
       JOIN price_item i ON i.price_list_id = l.id AND i.kind = 'MODEL' AND i.unit = 'TOKEN'
       LEFT JOIN model_endpoint e ON e.id = i.model_endpoint_id
      WHERE l.id = a5_price_list_in_effect(now()) AND ${priceMatch('$1::text[]')}
      ORDER BY ${priceOrder('$1::text[]')}, i.code LIMIT 1`,
    [endpointKeys],
  )
  const row = res.rows[0]
  return row ? { version: row.version, inputUsdMicrosPerMtok: Number(row.input), outputUsdMicrosPerMtok: Number(row.output) } : null
}

interface Quote {
  price_list_id: string
  price_item_id: string
  markup_bps: number
  currency: string
  fx_rate_id: string | null
  fx_rate: string | null
  cost: string
  price: string
  amount: string
}

/** The charge for these tokens in the wallet currency; undefined while no price (or exchange rate) is published */
async function quote(tx: Tx, tenantId: string, endpointKey: string, t: Tokens): Promise<Quote | undefined> {
  // cached tokens are part of the provider's prompt token count
  const fresh = Math.max(0, t.inputTokens - t.cachedTokens)
  const res = await tx.query<Quote>(
    `SELECT c.price_list_id, c.price_item_id, c.markup_bps, c.currency, c.fx_rate_id, c.fx_rate, c.cost::text AS cost,
            ((c.cost * (10000 + c.markup_bps) + 9999) / 10000)::text AS price,
            (CASE WHEN c.currency = 'USD' THEN (c.cost * (10000 + c.markup_bps) + 9999) / 10000
                  ELSE ceil(((c.cost * (10000 + c.markup_bps) + 9999) / 10000) * c.fx_rate::numeric) END)::bigint::text AS amount
       FROM (SELECT i.price_list_id::text AS price_list_id, i.id::text AS price_item_id, l.markup_bps, w.currency,
                    f.id::text AS fx_rate_id, f.rate::text AS fx_rate,
                    (($3::bigint * i.input_cost_per_mtok_micros + $4::bigint * i.output_cost_per_mtok_micros
                      + $5::bigint * coalesce(i.cached_cost_per_mtok_micros, i.input_cost_per_mtok_micros) + 999999) / 1000000) AS cost
               FROM wallet w
               JOIN price_list l ON l.id = a5_price_list_in_effect(now())
               JOIN price_item i ON i.price_list_id = l.id AND i.kind = 'MODEL' AND i.unit = 'TOKEN'
               LEFT JOIN model_endpoint e ON e.id = i.model_endpoint_id
               LEFT JOIN LATERAL (
                 SELECT r.id, r.rate FROM fx_rate r WHERE r.quote_currency = w.currency AND r.effective_date <= current_date
                  ORDER BY r.effective_date DESC LIMIT 1
               ) f ON w.currency <> 'USD'
              WHERE w.tenant_id = $1::uuid AND ${priceMatch('ARRAY[$2::text]')} AND (w.currency = 'USD' OR f.id IS NOT NULL)
              ORDER BY ${priceOrder('ARRAY[$2::text]')} LIMIT 1) c
      WHERE c.cost > 0`,
    [tenantId, endpointKey, fresh, t.outputTokens, t.cachedTokens],
  )
  return res.rows[0]
}

/** Task codes of the metered model calls; their holds are settled or given back by the call itself */
export const MODEL_TASK_CODES: readonly string[] = METERED_TASKS.map((t) => t.key)

/** taskKey and permission default to the editor AI edit's */
type Call = { endpointKeys: readonly string[]; worstCase: Tokens; taskKey?: string; permission?: Permission }
/** Why a call was refused for money: which limit, what it needs at most and what is left of that limit */
export interface Shortfall {
  readonly cause: 'credits' | 'budget'
  /** null while no price is published, so no amount can be worked out */
  readonly neededMicros: number | null
  readonly availableMicros: number
  readonly currency: string
}

type Check =
  | { refused: ModelCallRefusal; short?: 'credits' | 'budget'; credits?: bigint; shortfall?: Shortfall }
  | { priced: readonly string[]; worst: bigint; currency: string; overrunApproved: boolean }

/**
 * A5-09 (D-48): the saved per-task confirmation threshold when a task of this amount is over it, otherwise null. The one
 * rule for every metered task; 0 or unset is no threshold.
 */
export async function confirmThresholdExceeded(tx: Tx, tenantId: string, amountMicros: bigint): Promise<bigint | null> {
  const res = await tx.query<{ threshold: string | null }>(
    'SELECT estimate_confirm_threshold_micros::text AS threshold FROM wallet WHERE tenant_id = $1::uuid LIMIT 1',
    [tenantId],
  )
  const threshold = BigInt(res.rows[0]?.threshold ?? 0)
  return threshold > 0n && amountMicros > threshold ? threshold : null
}

/** A suspended workspace runs and pays no AI request until the suspension is lifted */
export async function workspaceSuspended(tx: Tx, tenantId: string): Promise<boolean> {
  const res = await tx.query<{ status: string }>('SELECT status FROM tenant WHERE id = $1::uuid', [tenantId])
  return res.rows[0]?.status === 'SUSPENDED'
}

/** Whether a call of this size may start now; reads only */
export async function checkModelCall(tx: Tx, session: PageSession, call: Call): Promise<Check> {
  const can = await tx.query<{ allowed: boolean }>(`SELECT app_member_can($1::uuid, $2, 'write') AS allowed`, [
    session.tenantId,
    call.permission ?? 'page.edit',
  ])
  if (can.rows[0]?.allowed !== true) return { refused: 'read_only' }
  const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
  const sandbox = wallet.sandboxMicros ?? 0n
  const credits = (wallet.availableMicros ?? 0n) - (sandbox > 0n ? sandbox : 0n)
  const priced: string[] = []
  let worst = 0n
  let currency = ''
  for (const key of call.endpointKeys) {
    const q = await quote(tx, session.tenantId, key, call.worstCase)
    if (!q) continue
    priced.push(key)
    worst += BigInt(q.amount)
    currency = q.currency
  }
  const shortfall = (cause: Shortfall['cause'], available: bigint): Check => ({
    refused: 'insufficient_balance',
    short: cause,
    credits,
    shortfall: {
      cause,
      neededMicros: priced.length === 0 ? null : Number(worst),
      availableMicros: Number(available > 0n ? available : 0n),
      currency: currency || wallet.currency || 'USD',
    },
  })
  if (credits <= 0n) return shortfall('credits', credits)
  // No published price or exchange rate: the call could not be charged, so it is not made
  if (priced.length === 0) return { refused: 'price_unavailable' }
  if (credits < worst) return shortfall('credits', credits)
  const short = await capShortfall(tx, session.tenantId, worst)
  if (short > 0n && !(await coveringGrant(tx, session.tenantId, short))) return shortfall('budget', worst - short)
  return { priced, worst, currency, overrunApproved: short > 0n }
}

/**
 * A task was refused for lack of credits: tell the members who manage the wallet, once until the next top-up.
 * A balance that reached zero is already announced by the ledger trigger (wallet.empty). A member's transaction may write
 * the in-app notice but not queue its e-mail. No conflict target: one would need to read other members' notifications.
 */
export async function noticeLowCredits(tx: Tx, tenantId: string): Promise<void> {
  await tx.query(
    `INSERT INTO notification (tenant_id, user_id, template_key, payload, status, dedupe_key, event_type)
     SELECT m.tenant_id, m.user_id, 'wallet.low_balance', jsonb_build_object('currency', w.currency, 'available_micros',
              -- what can really be spent: held credit is spoken for, sandbox test credit was never money
              greatest(g.balance_micros - g.held_micros - greatest(coalesce((SELECT sum(l.amount_micros) FROM wallet_ledger l
                 WHERE l.tenant_id = w.tenant_id
                   AND NOT EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = l.tenant_id AND r.reverses_entry_id = l.id)
                   AND (EXISTS (SELECT 1 FROM topup t WHERE t.tenant_id = l.tenant_id AND t.id = l.topup_id AND t.provider IN ('sandbox', 'airwallex_sandbox'))
                     OR EXISTS (SELECT 1 FROM usage_charge u WHERE u.tenant_id = l.tenant_id AND u.id = l.usage_charge_id AND u.task_key = 'sandbox.test_charge'))), 0), 0), 0)),
            'DELIVERED',
            'wallet.refused:' || coalesce((SELECT l.id::text FROM wallet_ledger l
                                            WHERE l.tenant_id = w.tenant_id AND l.amount_micros > 0 ORDER BY l.seq DESC LIMIT 1), 'none'),
            'wallet.low_balance'
       FROM wallet w
       JOIN balance_gate g ON g.tenant_id = w.tenant_id
       JOIN membership m ON m.tenant_id = w.tenant_id AND m.status = 'ACTIVE' AND app_permission_marks('wallet.manage') ->> m.role = 'W'
      WHERE w.tenant_id = $1::uuid AND g.balance_micros > 0
     ON CONFLICT DO NOTHING`,
    [tenantId],
  )
}

/**
 * Reserves the most this call can cost before a provider is called (A5-10), or says why it may not start. A rejected
 * answer is billed too, so the hold covers every candidate that may be tried; a candidate without a price is not tried.
 * The hold is settled by chargeModelCall or given back by releaseModelCall.
 */
export async function reserveModelCall(
  tx: Tx,
  session: PageSession,
  call: Call & { idempotencyKey: string; confirmedMicros?: string; statedMicros?: string },
): Promise<
  { holdId: string; endpointKeys: readonly string[]; confirmed: boolean } | { refused: ModelCallRefusal; confirm?: CostConfirmation; shortfall?: Shortfall }
> {
  await releaseAbandonedModelCalls(tx, session.tenantId)
  const check = await checkModelCall(tx, session, call)
  if ('refused' in check) {
    if (check.short === 'credits') await noticeLowCredits(tx, session.tenantId)
    return { refused: check.refused, ...(check.shortfall ? { shortfall: check.shortfall } : {}) }
  }
  const { priced, worst, currency } = check
  // Over the threshold the merchant says yes first, to an amount no smaller than this estimate, and the estimate then caps the
  // charge. A one-off overrun permission for this call is such a yes already. The client's figure is read here only
  const threshold = check.overrunApproved ? null : await confirmThresholdExceeded(tx, session.tenantId, worst)
  if (threshold !== null && worst > BigInt(call.confirmedMicros ?? 0)) {
    return { refused: 'confirm_required', confirm: { amountMicros: String(worst), thresholdMicros: String(threshold), currency } }
  }
  // The "up to" the member saw is a maximum: a request that has grown past it is not sent until they see the new figure
  if (call.statedMicros !== undefined && worst > BigInt(call.statedMicros) && worst > BigInt(call.confirmedMicros ?? 0)) {
    return { refused: 'estimate_raised', confirm: { amountMicros: String(worst), thresholdMicros: call.statedMicros, currency } }
  }
  const hold = await tx.query<{ id: string }>(
    `INSERT INTO hold (tenant_id, currency, amount_micros, task_key, idempotency_key)
     VALUES ($1::uuid, $2, $3::bigint, $5, $4) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id::text AS id`,
    [session.tenantId, currency, worst.toString(), call.idempotencyKey, call.taskKey ?? EDITOR_AI_TASK.key],
  )
  const holdId = hold.rows[0]?.id
  return holdId ? { holdId, endpointKeys: priced, confirmed: threshold !== null || call.statedMicros !== undefined } : { refused: 'duplicate_request' }
}

/** What the supplier charges for these tokens by the price list, in USD micros; undefined while no price is published */
export async function listCostMicros(tx: Tx, tenantId: string, endpointKey: string, t: Tokens): Promise<string | undefined> {
  return (await quote(tx, tenantId, endpointKey, t))?.cost
}

/** Gives the reserved credits back; a settled hold is left as it is */
export async function releaseModelCall(tx: Tx, tenantId: string, holdId: string): Promise<void> {
  await tx.query("UPDATE hold SET status = 'RELEASED' WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'ACTIVE'", [tenantId, holdId])
}

/**
 * A process that dies between the reservation and the settlement leaves its hold ACTIVE. A call ends within a few provider
 * timeouts, so a model hold this old belongs to no running call and its credits are given back.
 */
export async function releaseAbandonedModelCalls(tx: Tx, tenantId: string): Promise<void> {
  // Balance first, then the hold: the same order as reservation and settlement
  await tx.query('SELECT 1 FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE', [tenantId])
  await tx.query(
    `UPDATE hold h SET status = 'RELEASED'
      WHERE h.tenant_id = $1::uuid AND h.status = 'ACTIVE' AND h.task_key = ANY($2::text[]) AND h.created_at < now() - interval '15 minutes'
        AND NOT EXISTS (SELECT 1 FROM usage_charge u WHERE u.tenant_id = h.tenant_id AND u.hold_id = h.id)`,
    [tenantId, MODEL_TASK_CODES],
  )
}

/** How far `amount` would take this month past a frozen total budget; same month and filter as the metered charge (1185) */
async function capShortfall(tx: Tx, tenantId: string, amount: bigint, ownHoldId: string | null = null): Promise<bigint> {
  const res = await tx.query<{ short: string }>(
    `SELECT (coalesce((SELECT sum(u.amount_micros) FROM usage_charge u
                        LEFT JOIN hold h ON h.tenant_id = u.tenant_id AND h.id = u.hold_id
                       WHERE u.tenant_id = b.tenant_id AND u.occurred_at >= date_trunc('month', now())
                         AND u.task_key <> 'sandbox.test_charge' AND (u.hold_id IS NULL OR h.status = 'SETTLED')), 0)
             + coalesce((SELECT sum(r.amount_micros) FROM hold r WHERE r.tenant_id = b.tenant_id AND r.status = 'ACTIVE'
                           AND r.id IS DISTINCT FROM $3::uuid), 0)
             + $2::bigint - b.limit_micros)::text AS short
       FROM budget b
      WHERE b.tenant_id = $1::uuid AND b.scope = 'TOTAL' AND b.period = 'MONTHLY' AND b.freeze_100_enabled AND b.limit_micros > 0`,
    [tenantId, amount.toString(), ownHoldId],
  )
  return BigInt(res.rows[0]?.short ?? 0)
}

/** The merchant's one-off permission to go past the cap, oldest first */
async function coveringGrant(tx: Tx, tenantId: string, short: bigint): Promise<string | undefined> {
  const res = await tx.query<{ id: string }>(
    `SELECT id::text AS id FROM wallet_overrun_grant
      WHERE tenant_id = $1::uuid AND status = 'ACTIVE' AND overrun_limit_micros >= $2::bigint ORDER BY created_at LIMIT 1`,
    [tenantId, short.toString()],
  )
  return res.rows[0]?.id
}

/** The most that may still be charged against a hold: its ceiling, as far as the wallet can pay it */
async function holdRoom(tx: Tx, tenantId: string, holdId: string, withinAmount: boolean): Promise<bigint> {
  const res = await tx.query<{ ceiling: string; amount: string }>(
    'SELECT ceiling_micros::text AS ceiling, amount_micros::text AS amount FROM hold WHERE tenant_id = $1::uuid AND id = $2::uuid',
    [tenantId, holdId],
  )
  const hold = res.rows[0]
  if (!hold) return 0n
  const wallet = await readWalletFinancialSnapshotInTx(tx, tenantId)
  const sandbox = wallet.sandboxMicros ?? 0n
  const payable = BigInt(hold.amount) + (wallet.availableMicros ?? 0n) - (sandbox > 0n ? sandbox : 0n)
  const ceiling = BigInt(withinAmount ? hold.amount : hold.ceiling)
  return payable < ceiling ? payable : ceiling
}

/** The same price with the supplier cost lowered until the amount is at most `limit` */
async function quoteWithin(tx: Tx, q: Quote, limit: bigint): Promise<Quote> {
  const res = await tx.query<{ cost: string; price: string; amount: string }>(
    `SELECT c::text AS cost, ((c * (10000 + $2::int) + 9999) / 10000)::text AS price,
            (CASE WHEN $3::numeric IS NULL THEN (c * (10000 + $2::int) + 9999) / 10000
                  ELSE ceil(((c * (10000 + $2::int) + 9999) / 10000) * $3::numeric) END)::bigint::text AS amount
       FROM (SELECT (floor($1::numeric / coalesce($3::numeric, 1))::bigint * 10000 / (10000 + $2::int)) AS c) x`,
    [limit.toString(), q.markup_bps, q.fx_rate],
  )
  return { ...q, ...res.rows[0] }
}

export interface BilledCall extends Tokens {
  readonly endpointKey: string
  readonly idempotencyKey: string
  readonly modelCallId: string | null
  /** default: the editor AI edit's */
  readonly taskKey?: string
  /** the answer was refused; it is charged all the same and marked so (A5-11, A5-12) */
  readonly blocked?: boolean
}

/**
 * One usage_charge per provider answer that reported usage. Under a hold, settling it writes the wallet ledger entry;
 * without one each charge does. `capped` says the reported usage was worth more than the hold ceiling allows.
 */
export async function chargeModelCall(
  tx: Tx,
  session: PageSession,
  calls: readonly BilledCall[],
  holdId?: string,
  /** a task that stated "up to", or whose estimate the member confirmed, is charged no more than what was reserved */
  options: { readonly withinAmount?: boolean } = {},
): Promise<{ capped: boolean; charge: ModelCharge | null }> {
  await tx.query('SELECT 1 FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])
  let room = holdId ? await holdRoom(tx, session.tenantId, holdId, options.withinAmount === true) : null
  let capped = false
  const due: { call: BilledCall; q: Quote }[] = []
  for (const call of calls) {
    let q = await quote(tx, session.tenantId, call.endpointKey, call)
    if (!q) continue
    if (room !== null && BigInt(q.amount) > room) {
      capped = true
      q = await quoteWithin(tx, q, room)
      if (BigInt(q.cost) <= 0n) continue
    }
    if (room !== null) room -= BigInt(q.amount)
    due.push({ call, q })
  }
  const total = due.reduce((sum, d) => sum + BigInt(d.q.amount), 0n)
  const short = await capShortfall(tx, session.tenantId, total, holdId)
  const grantId = short > 0n ? await coveringGrant(tx, session.tenantId, short) : undefined
  let lastChargeId: string | undefined
  let chargedMicros = 0
  let chargedCurrency = ''
  for (const { call, q } of due) {
    const charged = await tx.query<{ id: string }>(
      `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, user_id, model_call_id, price_list_id,
                                 price_item_id, input_tokens, output_tokens, cached_tokens, cost_micros, markup_bps, price_micros,
                                 fx_rate_id, fx_rate, amount_micros, hold_id, is_blocked)
       VALUES ($1::uuid, $2, $3, 'MODEL', $18, $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8, $9, $10, $11::bigint, $12,
               $13::bigint, $14::uuid, $15::numeric, $16::bigint, $17::uuid, $19)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id::text AS id`,
      [
        session.tenantId,
        q.currency,
        call.idempotencyKey,
        session.userId,
        call.modelCallId,
        q.price_list_id,
        q.price_item_id,
        Math.max(0, call.inputTokens - call.cachedTokens),
        call.outputTokens,
        call.cachedTokens,
        q.cost,
        q.markup_bps,
        q.price,
        q.fx_rate_id,
        q.fx_rate,
        q.amount,
        holdId ?? null,
        call.taskKey ?? EDITOR_AI_TASK.key,
        call.blocked === true,
      ],
    )
    if (!charged.rows[0]) continue
    lastChargeId = charged.rows[0].id
    chargedMicros += Number(q.amount)
    chargedCurrency = q.currency
  }
  const charge: ModelCharge | null = lastChargeId ? { amountMicros: chargedMicros, currency: chargedCurrency } : null
  // One permission covers one call
  if (grantId && lastChargeId) {
    await tx.query(
      `UPDATE wallet_overrun_grant SET status = 'CONSUMED', consumed_at = now(), consumed_usage_charge_id = $3::uuid
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, grantId, lastChargeId],
    )
  }
  if (!holdId) return { capped, charge }
  if (!lastChargeId) await releaseModelCall(tx, session.tenantId, holdId)
  else await tx.query("UPDATE hold SET status = 'SETTLED' WHERE tenant_id = $1::uuid AND id = $2::uuid", [session.tenantId, holdId])
  return { capped, charge }
}
