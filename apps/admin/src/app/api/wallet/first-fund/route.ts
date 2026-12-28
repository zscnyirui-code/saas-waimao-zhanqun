// A5 / 首笔充值工作台只读快照接口 GET /api/wallet/first-fund（直连 wallet 与 topup 表，保留原汇款附言并如实映射全部终态）。
import { z } from 'zod'
import { airwallexFor } from '@/server/airwallex'
import { jsonFailure, jsonOk, mapRouteError, requireApiSession, requireJsonMutationSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import { parseManualTransferNote } from '@/server/manual-transfer-receipt'
import { readPlatformReceivingAccount } from '@/server/wallet-receiving-account'
import {
  microsPerMinorUnit,
  openOrLockWallet,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
  WALLET_CURRENCIES,
} from '../_shared'

export const dynamic = 'force-dynamic'

function mapTopupStatus(status: string): 'PENDING_REVIEW' | 'CREDITED' | 'FAILED' | 'CANCELLED' | 'EXPIRED' | 'REVERSED' | 'REJECTED' {
  switch (status) {
    case 'CREDITED':
      return 'CREDITED'
    case 'FAILED':
      return 'FAILED'
    case 'CANCELLED':
      return 'CANCELLED'
    case 'EXPIRED':
      return 'EXPIRED'
    case 'REVERSED':
      return 'REVERSED'
    case 'REJECTED':
      return 'REJECTED'
    default:
      return 'PENDING_REVIEW'
  }
}

export async function GET(): Promise<Response> {
  try {
    const session = await requireApiSession()
    if (session instanceof Response) return session

    const db = await getDb()
    const payload = await db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session)
      const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
      const pendingRes = await tx.query<{ pending_minor: string | null }>(
        `SELECT COALESCE(SUM(amount_minor), 0)::text AS pending_minor
           FROM topup
          WHERE tenant_id = $1::uuid
            AND method = 'MANUAL'
            AND status = 'PENDING'`,
        [session.tenantId],
      )
      const pendingMinor = toBigIntSafe(pendingRes.rows[0]?.pending_minor)

      const latestRes = await tx.query<{
        id: string
        currency: SupportedWalletCurrency
        amount_minor: string
        status: string
        note: string | null
        created_at: Date | string
        credited_at: Date | string | null
      }>(
        `SELECT id::text AS id, currency, amount_minor::text AS amount_minor, status, note, created_at, credited_at
           FROM topup
          WHERE tenant_id = $1::uuid
            AND method = 'MANUAL'
          ORDER BY created_at DESC
          LIMIT 1`,
        [session.tenantId],
      )
      const latest = latestRes.rows[0] ?? null
      const currency: SupportedWalletCurrency | null = snapshot.walletOpened ? snapshot.currency : null
      const divisor = microsPerMinorUnit(currency)
      const availableMinor = snapshot.walletOpened ? toBigIntSafe(snapshot.availableMicros) / divisor : 0n
      const parsedNote = latest ? parseManualTransferNote(latest.note) : null

      const receiving = await readPlatformReceivingAccount(tx)

      return {
        walletOpened: snapshot.walletOpened,
        currency,
        currencyLocked: snapshot.walletOpened,
        availableBalanceMinor: availableMinor.toString(),
        pendingReviewMinor: pendingMinor.toString(),
        onlineGatewayConnected: (await airwallexFor(tx, session.tenantId)) !== null,
        // the same account and code /wallet/transfer shows; the code exists once the wallet does
        beneficiaryAccount: receiving ? { ...receiving, memoCode: snapshot.remittanceCode } : null,
        latestTransfer:
          latest && parsedNote
            ? {
                transferId: toShortWalletCode(latest.id, 'TRF'),
                currency: latest.currency,
                amountMinor: toBigIntSafe(latest.amount_minor).toString(),
                status: mapTopupStatus(latest.status),
                remittanceRef: parsedNote.remittanceRef ?? toShortWalletCode(latest.id, 'TRF'),
                ...(parsedNote.payerAccountName ? { payerAccountName: parsedNote.payerAccountName } : {}),
                submittedAt: toIsoString(latest.created_at),
                creditedAt: latest.credited_at ? toIsoString(latest.credited_at) : null,
              }
            : null,
      }
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}

const lockCurrencySchema = z.strictObject({ currency: z.enum(WALLET_CURRENCIES) })

/** A5-05：确认锁定结算币种。开钱包即锁定（wallet.currency 不可改）；已锁成别的币种时返回 conflict。 */
export async function POST(request: Request): Promise<Response> {
  try {
    const gated = await requireJsonMutationSession(request)
    if (gated instanceof Response) return gated
    const parsed = lockCurrencySchema.safeParse(gated.body)
    if (!parsed.success) return jsonFailure('invalid_input')

    const { session } = gated
    const db = await getDb()
    await db.asTenant({ ...session, actor: 'MEMBER' }, async (tx) => {
      await requireActiveWalletMemberRole(tx, session, { requireFinanceWrite: true })
      await openOrLockWallet(tx, session, parsed.data.currency)
    })
    return jsonOk({ currency: parsed.data.currency, currencyLocked: true })
  } catch (error) {
    return mapRouteError(error)
  }
}
