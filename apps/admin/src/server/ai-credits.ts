// Wallet credits for the editor AI (A5-03, A5-08, A5-14): no model call without enough credits, and every call is charged
// at the published price. Sandbox test credit never pays for a model (migration 1178).
import type { Tx } from '@platform/db'
import { readWalletFinancialSnapshotInTx } from '@/app/api/wallet/_shared'
import type { PageSession } from './pages.ts'

export interface Tokens {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedTokens: number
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
              WHERE w.tenant_id = $1::uuid AND (e.key = $2 OR i.code = 'platform-text-v1') AND (w.currency = 'USD' OR f.id IS NOT NULL)
              ORDER BY (e.key = $2) DESC NULLS LAST LIMIT 1) c
      WHERE c.cost > 0`,
    [tenantId, endpointKey, fresh, t.outputTokens, t.cachedTokens],
  )
  return res.rows[0]
}

export type ModelCallRefusal = 'read_only' | 'insufficient_balance' | 'price_unavailable' | 'duplicate_request'

/**
 * Reserves the most this call can cost before the provider is called (A5-10), or says why it may not start. The hold ties
 * up those credits, so a second call cannot spend them; it is settled by chargeModelCall or given back by releaseModelCall.
 */
export async function reserveModelCall(
  tx: Tx,
  session: PageSession,
  call: { endpointKeys: readonly string[]; worstCase: Tokens; idempotencyKey: string },
): Promise<{ holdId: string } | { refused: ModelCallRefusal }> {
  const member = await tx.query<{ role: string | null }>('SELECT app_member_role($1::uuid, $2::uuid) AS role', [session.tenantId, session.userId])
  const role = member.rows[0]?.role
  if (!role || role === 'VIEWER') return { refused: 'read_only' }
  await tx.query('SELECT 1 FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])
  await releaseAbandonedModelCalls(tx, session.tenantId)
  const wallet = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
  const sandbox = wallet.sandboxMicros ?? 0n
  const credits = (wallet.availableMicros ?? 0n) - (sandbox > 0n ? sandbox : 0n)
  if (credits <= 0n) return { refused: 'insufficient_balance' }
  // A fallback model may cost more than the first one
  let worst: Quote | undefined
  for (const key of call.endpointKeys) {
    const q = await quote(tx, session.tenantId, key, call.worstCase)
    if (q && (!worst || BigInt(q.amount) > BigInt(worst.amount))) worst = q
  }
  // No published price or exchange rate: the call could not be charged, so it is not made
  if (!worst) return { refused: 'price_unavailable' }
  if (credits < BigInt(worst.amount)) return { refused: 'insufficient_balance' }
  const short = await capShortfall(tx, session.tenantId, BigInt(worst.amount))
  if (short > 0n && !(await coveringGrant(tx, session.tenantId, short))) return { refused: 'insufficient_balance' }
  const hold = await tx.query<{ id: string }>(
    `INSERT INTO hold (tenant_id, currency, amount_micros, task_key, idempotency_key)
     VALUES ($1::uuid, $2, $3::bigint, 'site.patch', $4) ON CONFLICT (tenant_id, idempotency_key) DO NOTHING RETURNING id::text AS id`,
    [session.tenantId, worst.currency, worst.amount, call.idempotencyKey],
  )
  const holdId = hold.rows[0]?.id
  return holdId ? { holdId } : { refused: 'duplicate_request' }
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
  await tx.query(
    `UPDATE hold h SET status = 'RELEASED'
      WHERE h.tenant_id = $1::uuid AND h.status = 'ACTIVE' AND h.task_key = 'site.patch' AND h.created_at < now() - interval '15 minutes'
        AND NOT EXISTS (SELECT 1 FROM usage_charge u WHERE u.tenant_id = h.tenant_id AND u.hold_id = h.id)`,
    [tenantId],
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

/** One usage_charge per call. Under a hold, settling it writes the wallet ledger entry; without one the charge does */
export async function chargeModelCall(
  tx: Tx,
  session: PageSession,
  call: Tokens & { endpointKey: string; idempotencyKey: string; modelCallId: string | null; holdId?: string },
): Promise<void> {
  await tx.query('SELECT 1 FROM balance_gate WHERE tenant_id = $1::uuid FOR UPDATE', [session.tenantId])
  const q = await quote(tx, session.tenantId, call.endpointKey, call)
  if (!q) return call.holdId ? releaseModelCall(tx, session.tenantId, call.holdId) : undefined
  const short = await capShortfall(tx, session.tenantId, BigInt(q.amount), call.holdId)
  const grantId = short > 0n ? await coveringGrant(tx, session.tenantId, short) : undefined
  const charged = await tx.query<{ id: string }>(
    `INSERT INTO usage_charge (tenant_id, currency, idempotency_key, charge_kind, task_key, user_id, model_call_id, price_list_id,
                               price_item_id, input_tokens, output_tokens, cached_tokens, cost_micros, markup_bps, price_micros,
                               fx_rate_id, fx_rate, amount_micros, hold_id)
     VALUES ($1::uuid, $2, $3, 'MODEL', 'site.patch', $4::uuid, $5::uuid, $6::uuid, $7::uuid, $8, $9, $10, $11::bigint, $12,
             $13::bigint, $14::uuid, $15::numeric, $16::bigint, $17::uuid)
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
      call.holdId ?? null,
    ],
  )
  // One permission covers one call
  if (grantId && charged.rows[0]) {
    await tx.query(
      `UPDATE wallet_overrun_grant SET status = 'CONSUMED', consumed_at = now(), consumed_usage_charge_id = $3::uuid
        WHERE tenant_id = $1::uuid AND id = $2::uuid`,
      [session.tenantId, grantId, charged.rows[0].id],
    )
  }
  if (!call.holdId) return
  if (!charged.rows[0]) return releaseModelCall(tx, session.tenantId, call.holdId)
  await tx.query("UPDATE hold SET status = 'SETTLED' WHERE tenant_id = $1::uuid AND id = $2::uuid", [session.tenantId, call.holdId])
}
