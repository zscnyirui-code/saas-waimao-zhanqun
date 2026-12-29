// A5-05 / A5-06：商户充值记录列表只读接口 GET /api/wallet/topups（直连 topup 表，严格租户 RLS 与短编码脱敏）。

import { randomUUID } from 'node:crypto'
import type { Tx } from '@platform/db'
import { z } from 'zod'
import { isBelowMinimumTopup } from '@/lib/min-topup'
import { airwallexClient, airwallexFor } from '@/server/airwallex'
import { AIRWALLEX_SANDBOX_PROVIDER } from '@/server/airwallex-settle'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxAllowed, paymentUnavailable, SANDBOX_NOTE, SANDBOX_PROVIDER } from '@/server/payment-sandbox'
import type { AdminSession } from '@/server/session'
import { openOrLockWallet, requireActiveWalletMemberRole, toIsoString, toShortWalletCode, WALLET_CURRENCIES } from '../_shared'

export const dynamic = 'force-dynamic'

interface TopupRow {
  id: string
  currency: string
  method: 'ONLINE' | 'MANUAL'
  status: string
  provider: string | null
  amount_minor: string
  fee_minor: string
  credited_micros: string | null
  is_auto: boolean
  bank_reference: string | null
  note: string | null
  refusal_note: string | null
  created_at: Date | string
}

export async function GET(request: Request): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session
    if (new URL(request.url).search) return jsonFailure('invalid_input')

    const db = await getDb()
    const items = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const res = await tx.query<TopupRow>(
        `SELECT
           id,
           currency,
           method,
           status,
           provider,
           amount_minor::text AS amount_minor,
           fee_minor::text AS fee_minor,
           credited_micros::text AS credited_micros,
           is_auto,
           bank_reference,
           note,
           refusal_note,
           created_at
           FROM topup
          WHERE tenant_id = $1::uuid
          ORDER BY created_at DESC
          LIMIT 50`,
        [session.tenantId],
      )

      return res.rows.map((row) => ({
        id: toShortWalletCode(row.id, 'TOP'),
        currency: row.currency,
        method: row.method,
        status: row.status,
        sandbox: row.provider === SANDBOX_PROVIDER || row.provider === AIRWALLEX_SANDBOX_PROVIDER,
        amountMinor: row.amount_minor,
        feeMinor: row.fee_minor,
        creditedMicros: row.credited_micros,
        isAuto: row.is_auto,
        bankReference: row.bank_reference,
        note: row.note,
        refusalNote: row.refusal_note,
        createdAt: toIsoString(row.created_at),
      }))
    })

    return jsonOk({ items })
  } catch (error) {
    return mapRouteError(error)
  }
}

const onlineTopupSchema = z.object({
  method: z.literal('online_qr'),
  currency: z.enum(WALLET_CURRENCIES),
  amountMinor: z
    .string()
    .regex(/^[1-9]\d{0,10}$/)
    .refine((v) => BigInt(v) <= 10_000_000_000n),
})

// A listed test workspace gets a SANDBOX test payment to confirm on the page. Everyone else pays on Airwallex's hosted
// page when the server has the platform's Airwallex settings (with sandbox keys, only the test workspace); otherwise online
// topup stays unavailable. Nothing is credited here: only a confirmed read-back from the provider does that.
export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = onlineTopupSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const { session } = gated
    const { currency, amountMinor } = parsed.data

    const db = await getDb()
    const row = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      if (isBelowMinimumTopup(BigInt(amountMinor), currency)) return 'below'
      if (!(await paymentSandboxAllowed(tx, session.tenantId))) return 'live'
      await openOrLockWallet(tx, session, currency)
      // An unpaid test payment for the same amount is reused, so a repeated click does not pile up orders
      const open = await tx.query<{ id: string; provider_payment_id: string }>(
        `SELECT id::text AS id, provider_payment_id FROM topup
          WHERE tenant_id = $1::uuid AND provider = $2 AND status = 'PENDING' AND amount_minor = $3::bigint
          ORDER BY created_at LIMIT 1`,
        [session.tenantId, SANDBOX_PROVIDER, amountMinor],
      )
      if (open.rows[0]) return open.rows[0]
      const created = await tx.query<{ id: string; provider_payment_id: string }>(
        `INSERT INTO topup (tenant_id, currency, method, amount_minor, provider, provider_payment_id, note, created_by)
         VALUES ($1::uuid, $2, 'ONLINE', $3::bigint, $4, $5, $6, $7::uuid)
         RETURNING id::text AS id, provider_payment_id`,
        [session.tenantId, currency, amountMinor, SANDBOX_PROVIDER, `sbx_${randomUUID().replaceAll('-', '')}`, SANDBOX_NOTE, session.userId],
      )
      return created.rows[0]
    })
    if (row === 'below') return jsonFailure('invalid_input', 400, { reason: 'below_minimum' })
    if (row === 'live') return startHostedPayment(request, session, currency, BigInt(amountMinor))
    if (!row) return jsonFailure('external_unavailable')

    return jsonOk(
      {
        sandbox: true,
        topupId: toShortWalletCode(row.id, 'TOP'),
        status: 'scanning',
        currency,
        amountMinor,
        confirmUrl: `/api/wallet/sandbox-payments/${row.provider_payment_id}/confirm`,
      },
      201,
    )
  } catch (error) {
    return mapRouteError(error)
  }
}

// Decision 84: at least 10 US dollars. Other currencies have no confirmed equivalent yet.
const USD_MINIMUM_MINOR = 1000n

async function startHostedPayment(request: Request, session: AdminSession, currency: (typeof WALLET_CURRENCIES)[number], amount: bigint) {
  const client = airwallexClient()
  if (!client) return paymentUnavailable()
  if (currency === 'USD' && amount < USD_MINIMUM_MINOR) return jsonFailure('invalid_input')
  const db = await getDb()
  const memberCtx = { ...session, actor: 'MEMBER' } as const
  // An unpaid order for the same amount from the last hour is reused, so a repeated click does not create a second payment
  const gateway = await db.asTenant(memberCtx, async (tx) => {
    await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
    return airwallexFor(tx, session.tenantId)
  })
  if (!gateway) return paymentUnavailable()
  const openOrder = async (tx: Tx) => {
    await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
    await openOrLockWallet(tx, session, currency)
    const open = await tx.query<{ id: string }>(
      `SELECT id::text AS id FROM topup
        WHERE tenant_id = $1::uuid AND provider = $2 AND status = 'PENDING' AND amount_minor = $3::bigint
          AND currency = $4 AND created_at > now() - interval '1 hour'
        ORDER BY created_at DESC LIMIT 1`,
      [session.tenantId, gateway.provider, String(amount), currency],
    )
    return open.rows[0]?.id
  }

  let id = await db.asTenant(memberCtx, openOrder)
  if (!id) {
    const topupId = randomUUID()
    // The hosted page is opened from this site, so the browser's (already verified) Origin is where the buyer returns to
    const origin = request.headers.get('origin') ?? new URL(request.url).origin
    let intentId: string
    try {
      intentId = (
        await client.createIntent({
          requestId: topupId,
          merchantOrderId: topupId,
          amountMinor: amount,
          currency,
          returnUrl: `${origin}/wallet/topup/pay/${topupId}`,
        })
      ).id
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'airwallex create failed')
      return jsonFailure('external_unavailable')
    }
    id = await db.asTenant(memberCtx, async (tx) => {
      const existing = await openOrder(tx)
      if (existing) return existing
      await tx.query(
        `INSERT INTO topup (id, tenant_id, currency, method, amount_minor, provider, provider_payment_id, note, created_by)
         VALUES ($1::uuid, $2::uuid, $3, 'ONLINE', $4::bigint, $5, $6, $7, $8::uuid)`,
        [
          topupId,
          session.tenantId,
          currency,
          String(amount),
          gateway.provider,
          intentId,
          gateway.sandbox ? 'SANDBOX Airwallex test payment, no real money collected' : null,
          session.userId,
        ],
      )
      return topupId
    })
  }
  return jsonOk(
    {
      ...(gateway.sandbox ? { providerSandbox: true } : {}),
      topupId: toShortWalletCode(id, 'TOP'),
      status: 'pending',
      currency,
      amountMinor: String(amount),
      redirectUrl: `/wallet/topup/pay/${id}`,
    },
    201,
  )
}
