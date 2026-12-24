// A5 / 首笔充值工作台只读快照接口 GET /api/wallet/first-fund（直连 wallet 与 topup 表，保留原汇款附言并如实映射全部终态）。
import { jsonOk, mapRouteError, requireApiSession } from '@/server/api-http'
import { getDb } from '@/server/db'
import {
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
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

function extractRemittanceRef(note: string | null, fallbackId: string): string {
  if (!note) return toShortWalletCode(fallbackId, 'TRF')
  const sepIdx = note.indexOf(' | ')
  const raw = sepIdx >= 0 ? note.slice(0, sepIdx).trim() : note.trim()
  return raw.length > 0 ? raw : toShortWalletCode(fallbackId, 'TRF')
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
      }>(
        `SELECT id::text AS id, currency, amount_minor::text AS amount_minor, status, note, created_at
           FROM topup
          WHERE tenant_id = $1::uuid
            AND method = 'MANUAL'
          ORDER BY created_at DESC
          LIMIT 1`,
        [session.tenantId],
      )
      const latest = latestRes.rows[0] ?? null
      const currency: SupportedWalletCurrency = snapshot.currency ?? 'USD'
      const divisor = microsPerMinorUnit(currency)
      const availableMinor = snapshot.walletOpened ? toBigIntSafe(snapshot.availableMicros) / divisor : 0n

      return {
        currency,
        currencyLocked: snapshot.walletOpened,
        availableBalanceMinor: availableMinor.toString(),
        pendingReviewMinor: pendingMinor.toString(),
        onlineGatewayConnected: false,
        beneficiaryAccount: null,
        latestTransfer: latest
          ? {
              transferId: toShortWalletCode(latest.id, 'TRF'),
              currency: latest.currency,
              amountMinor: toBigIntSafe(latest.amount_minor).toString(),
              status: mapTopupStatus(latest.status),
              remittanceRef: extractRemittanceRef(latest.note, latest.id),
              submittedAt: toIsoString(latest.created_at),
            }
          : null,
      }
    })

    return jsonOk(payload)
  } catch (error) {
    return mapRouteError(error)
  }
}
