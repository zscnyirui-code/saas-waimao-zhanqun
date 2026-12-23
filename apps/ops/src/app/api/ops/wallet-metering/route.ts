// 运营台钱包与计量监控快照接口 GET /api/ops/wallet-metering（直连 tenant / wallet / balance_gate / wallet_ledger）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'

export const dynamic = 'force-dynamic'

function microsPerMinor(currency: string): bigint {
  return currency === 'VND' ? 1_000_000n : 10_000n
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取钱包与用量计量快照')
    if (auth instanceof Response) return auth

    const canWrite = auth.staff.opsRole === 'OPS_RISK' || auth.staff.opsRole === 'OPS_SUPER_ADMIN'
    const payload = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取租户钱包余额与流水快照' }, async (tx) => {
      const tenantsRes = await tx.query<{
        tenant_id: string
        tenant_name: string
        currency: string | null
        available_micros: string | null
        free_limit_monthly_pageviews: string | null
      }>(
        `SELECT t.id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                w.currency,
                bg.available_micros::text AS available_micros,
                COALESCE(t.free_limit_monthly_pageviews, 0)::text AS free_limit_monthly_pageviews
           FROM tenant t
           LEFT JOIN wallet w ON w.tenant_id = t.id
           LEFT JOIN balance_gate bg ON bg.tenant_id = t.id
          ORDER BY t.created_at DESC
          LIMIT 100`,
      )

      const ledgerRes = await tx.query<{
        entry_id: string
        tenant_id: string
        tenant_name: string
        currency: string
        kind: string
        amount_micros: string
        idempotency_key: string
        reason: string | null
        created_at: Date | string
      }>(
        `SELECT wl.id::text AS entry_id,
                wl.tenant_id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                wl.currency,
                wl.kind,
                wl.amount_micros::text AS amount_micros,
                wl.idempotency_key,
                wl.reason,
                wl.created_at
           FROM wallet_ledger wl
           JOIN tenant t ON t.id = wl.tenant_id
          ORDER BY wl.created_at DESC
          LIMIT 100`,
      )

      const tenants = tenantsRes.rows.map((r) => {
        const cur = r.currency === 'MYR' ? 'MYR' : 'USD'
        const div = microsPerMinor(r.currency ?? 'USD')
        const availMinor = r.available_micros ? BigInt(r.available_micros) / div : 0n
        return {
          tenantId: r.tenant_id,
          tenantName: r.tenant_name,
          currency: cur,
          balanceMinor: availMinor.toString(),
          compensationBalanceMinor: '0',
          freeQuotaCapUnits: r.free_limit_monthly_pageviews ?? '0',
        }
      })

      const ledgerEntries = ledgerRes.rows.map((r) => {
        const div = microsPerMinor(r.currency)
        const minor = BigInt(r.amount_micros) / div
        const absMinor = minor < 0n ? -minor : minor
        const entryType = r.kind === 'USAGE' ? 'USAGE_DEBIT' : r.kind === 'COMPENSATION' ? 'COMPENSATION_GRANT' : minor < 0n ? 'REVERSAL' : 'MANUAL_CREDIT'
        return {
          entryId: r.entry_id,
          tenantId: r.tenant_id,
          tenantName: r.tenant_name,
          currency: r.currency === 'MYR' ? 'MYR' : 'USD',
          entryType,
          amountMinor: absMinor.toString(),
          remainingReversibleMinor: entryType === 'MANUAL_CREDIT' ? absMinor.toString() : '0',
          externalReferenceId: r.idempotency_key,
          reasonSummary: r.reason ?? r.kind,
          postedAt: toIso(r.created_at),
        }
      })

      return {
        canWrite,
        providerConnected: false,
        tenants,
        ledgerEntries,
        reconciliationItems: [],
        rateLimitStatuses: [],
        auditTrail: [],
      }
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
