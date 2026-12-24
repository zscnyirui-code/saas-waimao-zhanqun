// 运营台钱包与计量监控快照接口 GET /api/ops/wallet-metering（直连 tenant / wallet / balance_gate / wallet_ledger）。
import { mapOpsRouteError, opsJsonOk, requireOpsApiStaff } from '@/server/ops-api-http'
import { OPS_WRITE_ROLES } from '@/server/ops-finance-write'
import { microsPerMinor, type WalletActionParams } from '@/server/ops-wallet-writes'

export const dynamic = 'force-dynamic'

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

const absolute = (value: bigint): bigint => (value < 0n ? -value : value)

export async function GET(): Promise<Response> {
  try {
    const auth = await requireOpsApiStaff('运营台读取钱包与用量计量快照')
    if (auth instanceof Response) return auth

    const canWrite = OPS_WRITE_ROLES.has(auth.staff.staffRole) && !auth.qaTenantIds
    const payload = await auth.db.asPlatform({ staffId: auth.staff.staffId, reason: '运营台读取租户钱包余额与流水快照' }, async (tx) => {
      // 没开钱包的租户没有币种，不列出（不能替它猜一个）。
      // 补偿余额按决策 88“补偿额度先花掉”推算：净发放的补偿减去净消耗，不小于 0。
      const tenantsRes = await tx.query<{
        tenant_id: string
        tenant_name: string
        currency: string
        available_micros: string | null
        compensation_micros: string
        free_limit_monthly_pageviews: string | null
      }>(
        `SELECT t.id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                w.currency,
                bg.available_micros::text AS available_micros,
                (SELECT GREATEST(COALESCE(sum(l.amount_micros), 0), 0)::text
                   FROM wallet_ledger l
                   LEFT JOIN wallet_ledger o ON o.tenant_id = l.tenant_id AND o.id = l.reverses_entry_id
                  WHERE l.tenant_id = t.id AND COALESCE(o.kind, l.kind) IN ('COMPENSATION', 'USAGE')) AS compensation_micros,
                COALESCE(t.free_limit_monthly_pageviews, 0)::text AS free_limit_monthly_pageviews
           FROM tenant t
           JOIN wallet w ON w.tenant_id = t.id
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
        bank_reference: string | null
        reverses_entry_id: string | null
        reversed: boolean
        reason: string | null
        created_at: Date | string
      }>(
        `SELECT wl.id::text AS entry_id,
                wl.tenant_id::text AS tenant_id,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                wl.currency,
                wl.kind,
                wl.amount_micros::text AS amount_micros,
                tp.bank_reference,
                wl.reverses_entry_id::text AS reverses_entry_id,
                EXISTS (SELECT 1 FROM wallet_ledger r WHERE r.tenant_id = wl.tenant_id AND r.reverses_entry_id = wl.id) AS reversed,
                wl.reason,
                wl.created_at
           FROM wallet_ledger wl
           JOIN tenant t ON t.id = wl.tenant_id
           LEFT JOIN topup tp ON tp.tenant_id = wl.tenant_id AND tp.id = wl.topup_id
          ORDER BY wl.created_at DESC, wl.seq DESC
          LIMIT 100`,
      )

      const pendingRes = await tx.query<{
        id: string
        staff_id: string
        tenant_id: string
        tenant_name: string
        params: WalletActionParams
        reason: string
        requested_at: Date | string
      }>(
        `SELECT a.id::text, a.staff_id::text, a.tenant_id::text,
                COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
                a.params, a.reason, a.requested_at
           FROM staff_action a
           JOIN tenant t ON t.id = a.tenant_id
          WHERE a.status = 'PENDING_REVIEW' AND a.target_type = 'wallet_adjustment'
          ORDER BY a.requested_at
          LIMIT 100`,
      )

      // 供应商报告是全平台口径（不分租户）：与同日、同供应商、同模型的自记成本核对。
      const usageRes = await tx.query<{
        id: string
        day: string
        provider: string
        model: string
        provider_micros: string
        cost_micros: string
        ack_id: string | null
        ack_note: string | null
        ack_at: Date | string | null
        ack_by: string | null
      }>(
        `SELECT p.id::text, p.day::text AS day, p.provider, p.model, p.cost_micros::text AS provider_micros,
                (SELECT COALESCE(sum(c.cost_micros), 0)::text
                   FROM cost_daily c
                   JOIN model_endpoint m ON m.key = c.model_code
                  WHERE c.day = p.day AND m.provider = p.provider AND m.model = p.model) AS cost_micros,
                a.id::text AS ack_id, a.metadata->>'note' AS ack_note, a.created_at AS ack_at, a.actor_id::text AS ack_by
           FROM provider_usage_daily p
           LEFT JOIN audit_log a
             ON a.action = 'metering.reconciliation_acknowledge' AND a.target_type = 'provider_usage_daily' AND a.target_id = p.id
          ORDER BY p.day DESC, p.provider, p.model
          LIMIT 100`,
      )

      const tenants = tenantsRes.rows.map((r) => {
        const div = microsPerMinor(r.currency)
        const available = BigInt(r.available_micros ?? '0')
        const compensation = BigInt(r.compensation_micros)
        return {
          tenantId: r.tenant_id,
          tenantName: r.tenant_name,
          currency: r.currency,
          balanceMinor: (available / div).toString(),
          // biome-ignore lint/complexity/useMathMinMax: 两个操作数是 bigint，Math.min 不接受
          compensationBalanceMinor: ((compensation < available ? compensation : available) / div).toString(),
          freeQuotaCapUnits: r.free_limit_monthly_pageviews ?? '0',
        }
      })

      const ledgerEntries = ledgerRes.rows.map((r) => {
        const div = microsPerMinor(r.currency)
        const micros = BigInt(r.amount_micros)
        const entryType = r.reverses_entry_id
          ? 'REVERSAL'
          : r.kind === 'USAGE'
            ? 'USAGE_DEBIT'
            : r.kind === 'COMPENSATION'
              ? 'COMPENSATION_GRANT'
              : micros < 0n
                ? 'REVERSAL'
                : 'MANUAL_CREDIT'
        // 只能整笔冲正：已冲过、本身是冲正、或折不成整数最小单位的，一律为 0。
        const reversible = entryType !== 'REVERSAL' && !r.reversed && micros % div === 0n
        return {
          entryId: r.entry_id,
          tenantId: r.tenant_id,
          tenantName: r.tenant_name,
          currency: r.currency,
          entryType,
          amountMinor: (absolute(micros) / div).toString(),
          remainingReversibleMinor: reversible ? (absolute(micros) / div).toString() : '0',
          externalReferenceId: r.bank_reference,
          originalEntryId: r.reverses_entry_id,
          reasonSummary: r.reason ?? r.kind,
          createdAt: toIso(r.created_at),
        }
      })

      const pendingReviews = pendingRes.rows.map((r) => ({
        reviewId: r.id,
        actionType: r.params.actionType,
        tenantId: r.tenant_id,
        tenantName: r.tenant_name,
        currency: r.params.currency,
        amountMinor: r.params.amountMinor,
        quotaCapUnits: r.params.quotaCapUnits,
        externalReferenceId: r.params.externalReferenceId,
        originalEntryId: r.params.originalEntryId,
        initiatorStaffId: r.staff_id,
        reason: r.reason,
        requestedAt: toIso(r.requested_at),
      }))

      const toCents = (micros: string): string => ((BigInt(micros) + 5_000n) / 10_000n).toString()
      const reconciliationItems = usageRes.rows.map((r) => ({
        id: r.id,
        scope: 'PLATFORM',
        billingDate: r.day,
        periodMonth: r.day.slice(0, 7),
        providerCode: `${r.provider} / ${r.model}`,
        currency: 'USD',
        costDailyMinor: toCents(r.cost_micros),
        providerUsageDailyMinor: toCents(r.provider_micros),
        providerConnected: true,
        ...(r.ack_id
          ? {
              status: 'VARIANCE_ACKNOWLEDGED_NO_ADJUST',
              ackAuditRef: r.ack_id,
              ackReason: r.ack_note,
              acknowledgedAt: toIso(r.ack_at ?? ''),
              acknowledgedBy: r.ack_by,
            }
          : {}),
      }))

      return {
        canWrite,
        providerConnected: reconciliationItems.length > 0,
        tenants,
        ledgerEntries,
        pendingReviews,
        reconciliationItems,
        monthlyFeeLedger: [],
      }
    })

    return opsJsonOk(payload)
  } catch (error) {
    return mapOpsRouteError(error)
  }
}
