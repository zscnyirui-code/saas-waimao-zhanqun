// A5-05 / A5-06：商户充值记录列表只读接口 GET /api/wallet/topups（直连 topup 表，严格租户 RLS 与短编码脱敏）。
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { jsonFailure, jsonOk, mapRouteError, NO_STORE_HEADERS, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { paymentSandboxEnabled, SANDBOX_NOTE, SANDBOX_PROVIDER } from '@/server/payment-sandbox'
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
        sandbox: row.provider === SANDBOX_PROVIDER,
        amountMinor: row.amount_minor,
        feeMinor: row.fee_minor,
        creditedMicros: row.credited_micros,
        isAuto: row.is_auto,
        bankReference: row.bank_reference,
        note: row.note,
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

// No payment company is connected yet. With the sandbox on, this creates a test payment that the merchant confirms on the page;
// with it off, online topup stays unavailable.
export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    if (!paymentSandboxEnabled()) {
      return Response.json({ code: 'service_unavailable', pspConnected: false }, { status: 503, headers: NO_STORE_HEADERS })
    }
    const parsed = onlineTopupSchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')
    const { session } = gated
    const { currency, amountMinor } = parsed.data

    const db = await getDb()
    const row = await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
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
