// 平台运营台 /wallet-metering 真库快照读取：租户钱包余额、流水、待复核调账、供应商日对账与第三方按次费用月度垫付回收台账（含 qaTenantIds 隔离与筛选）。
import { asTenantRefQuery } from '@/app/merchant-ref'
import { toShortEntityRef } from '@/app/wallet-metering/wallet-metering-model'
import type { getOpsDb } from '@/server/db'
import { OPS_WRITE_ROLES } from '@/server/ops-finance-write'
import { microsPerMinor, type WalletActionParams, walletActionsFor } from '@/server/ops-wallet-writes'
import type { OpsVerifiedStaff } from '../../../../packages/db-repositories/src/ops-platform-wiring.ts'

type OpsDb = Awaited<ReturnType<typeof getOpsDb>>

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : new Date(val).toISOString()
}

// The page's month and keyword filters run in the queries, before LIMIT, so they reach every stored row.
const ROWS = 100
const REF_SCAN_ROWS = 1000
/** TNT-XXXXXX and the other short references are computed here, not stored: resolve the ids a keyword names. */
const REF_KEYWORD_RE = /^[a-z0-9-]{1,10}$/

async function idsByShortRef(
  tx: { query<T extends Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }> },
  keyword: string,
  prefix: 'TNT' | 'LDG' | 'REC' | 'REV',
  orderedIdSql: string,
  params: unknown[],
  max: number,
): Promise<string[]> {
  const found: string[] = []
  if (!REF_KEYWORD_RE.test(keyword)) return found
  await tx.query(`DECLARE short_ref_scan NO SCROLL CURSOR FOR ${orderedIdSql}`, params)
  while (found.length < max) {
    const res = await tx.query<{ id: string }>(`FETCH ${REF_SCAN_ROWS} FROM short_ref_scan`)
    for (const { id } of res.rows) if (toShortEntityRef(id, prefix).toLowerCase().includes(keyword)) found.push(id)
    if (res.rows.length < REF_SCAN_ROWS) break
  }
  await tx.query('CLOSE short_ref_scan')
  return found
}

/** Case-insensitive plain-text containment (no wildcards); an empty keyword matches every row. */
const containsKeyword = (param: string, ...columns: string[]) => `position(${param}::text in lower(concat_ws(chr(10), ${columns.join(', ')}))) > 0`
const TENANT_NAME = `COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name)`

const absolute = (value: bigint): bigint => (value < 0n ? -value : value)
const toUsdCents = (micros: string): string => ((BigInt(micros) + 5_000n) / 10_000n).toString()

export async function readOpsWalletMeteringSnapshotPayload(
  db: OpsDb,
  input: {
    readonly staff: OpsVerifiedStaff
    readonly qaTenantIds?: readonly string[]
    readonly periodMonth?: string | null
    readonly keyword?: string | null
  },
) {
  // R-046: finance adjusts wallets without the other writer duties, such as acknowledging a metering variance
  const adjustActions = input.qaTenantIds ? [] : walletActionsFor(input.staff.staffRole)
  const canWrite = adjustActions.length > 0
  const canAcknowledge = OPS_WRITE_ROLES.has(input.staff.staffRole) && !input.qaTenantIds
  const scopedTenantIds = input.qaTenantIds ? input.qaTenantIds.map((id) => id.toLowerCase()) : null

  const period = input.periodMonth?.trim() ?? ''
  const month = period && period !== 'ALL' ? period : null
  const kw = input.keyword?.trim().toLowerCase() ?? ''

  return db.asPlatform({ staffId: input.staff.staffId, reason: '运营台读取租户钱包余额与流水快照' }, async (tx) => {
    // a transfer code is at least six characters; shorter text would match unrelated codes
    const byTransferCode =
      kw.length < 6
        ? []
        : (
            await tx.query<{ tenant_id: string }>(
              `SELECT tenant_id::text FROM wallet WHERE position($1::text in lower(remittance_code)) > 0 AND ($2::uuid[] IS NULL OR tenant_id = ANY($2::uuid[]))`,
              [kw, scopedTenantIds],
            )
          ).rows.map((r) => r.tenant_id)
    const byWorkspaceCode = await idsByShortRef(
      tx,
      asTenantRefQuery(kw).toLowerCase(),
      'TNT',
      'SELECT id::text FROM tenant WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[])) ORDER BY created_at DESC, id',
      [scopedTenantIds],
      Number.POSITIVE_INFINITY,
    )
    const tenantRefIds = [...byWorkspaceCode, ...byTransferCode]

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
        WHERE ($1::uuid[] IS NULL OR t.id = ANY($1::uuid[]))
          AND (${containsKeyword('$2', TENANT_NAME, 'w.currency')} OR t.id = ANY($3::uuid[]))
        ORDER BY t.created_at DESC
        LIMIT ${ROWS}`,
      [scopedTenantIds, kw, tenantRefIds],
    )

    const ledgerMonth = (param: string) => `(${param}::text IS NULL OR to_char(wl.created_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM') = ${param})`
    const ledgerRefIds = await idsByShortRef(
      tx,
      kw,
      'LDG',
      `SELECT wl.id::text FROM wallet_ledger wl
        WHERE ($1::uuid[] IS NULL OR wl.tenant_id = ANY($1::uuid[])) AND ${ledgerMonth('$2')}
        ORDER BY wl.created_at DESC, wl.seq DESC, wl.id`,
      [scopedTenantIds, month],
      ROWS,
    )
    const entryType = `CASE WHEN wl.reverses_entry_id IS NOT NULL THEN 'REVERSAL' WHEN wl.kind = 'USAGE' THEN 'USAGE_DEBIT'
              WHEN wl.kind = 'COMPENSATION' THEN 'COMPENSATION_GRANT' WHEN wl.kind = 'REFUND' THEN 'REFUND_DEBIT' WHEN wl.amount_micros < 0 THEN 'REVERSAL' ELSE 'MANUAL_CREDIT' END`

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
        WHERE ($1::uuid[] IS NULL OR wl.tenant_id = ANY($1::uuid[]))
          AND ${ledgerMonth('$2')}
          AND (${containsKeyword('$3', TENANT_NAME, 'tp.bank_reference', 'COALESCE(wl.reason, wl.kind)', entryType)}
               OR wl.tenant_id = ANY($4::uuid[]) OR wl.id = ANY($5::uuid[]))
        ORDER BY wl.created_at DESC, wl.seq DESC
        LIMIT ${ROWS}`,
      [scopedTenantIds, month, kw, tenantRefIds, ledgerRefIds],
    )

    const reviewRefIds = await idsByShortRef(
      tx,
      kw,
      'REV',
      `SELECT id::text FROM staff_action
        WHERE status = 'PENDING_REVIEW' AND target_type = 'wallet_adjustment' AND ($1::uuid[] IS NULL OR tenant_id = ANY($1::uuid[]))
        ORDER BY requested_at, id`,
      [scopedTenantIds],
      ROWS,
    )

    const pendingRes = await tx.query<{
      id: string
      staff_id: string
      tenant_id: string
      tenant_name: string
      params: WalletActionParams
      requested_at: Date | string
    }>(
      `SELECT a.id::text,
              a.staff_id::text,
              a.tenant_id::text,
              COALESCE(NULLIF(btrim(t.display_name_zh), ''), t.legal_name) AS tenant_name,
              a.params,
              a.requested_at
         FROM staff_action a
         JOIN tenant t ON t.id = a.tenant_id
        WHERE a.status = 'PENDING_REVIEW'
          AND a.target_type = 'wallet_adjustment'
          AND ($1::uuid[] IS NULL OR a.tenant_id = ANY($1::uuid[]))
          AND (${containsKeyword('$2', TENANT_NAME, "a.params->>'externalReferenceId'", "a.params->>'reason'", "a.params->>'actionType'")}
               OR a.tenant_id = ANY($3::uuid[]) OR a.id = ANY($4::uuid[]))
        ORDER BY a.requested_at
        LIMIT ${ROWS}`,
      [scopedTenantIds, kw, tenantRefIds, reviewRefIds],
    )

    const usageMonth = (param: string) => `(${param}::text IS NULL OR to_char(p.day, 'YYYY-MM') = ${param})`
    const usageRefIds =
      scopedTenantIds !== null
        ? []
        : await idsByShortRef(
            tx,
            kw,
            'REC',
            `SELECT p.id::text FROM provider_usage_daily p WHERE ${usageMonth('$1')} ORDER BY p.day DESC, p.provider, p.model`,
            [month],
            ROWS,
          )
    const providerRes = scopedTenantIds !== null ? { rows: [] } : await tx.query('SELECT 1 FROM provider_usage_daily LIMIT 1')

    const usageRes =
      scopedTenantIds !== null
        ? { rows: [] }
        : await tx.query<{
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
            `SELECT p.id::text,
                    p.day::text AS day,
                    p.provider,
                    p.model,
                    p.cost_micros::text AS provider_micros,
                    (SELECT COALESCE(sum(c.cost_micros), 0)::text
                       FROM cost_daily c
                       JOIN model_endpoint m ON m.key = c.model_code
                      WHERE c.day = p.day AND m.provider = p.provider AND m.model = p.model) AS cost_micros,
                    a.id::text AS ack_id,
                    a.metadata->>'note' AS ack_note,
                    a.created_at AS ack_at,
                    a.actor_id::text AS ack_by
               FROM provider_usage_daily p
               LEFT JOIN audit_log a
                 ON a.action = 'metering.reconciliation_acknowledge'
                AND a.target_type = 'provider_usage_daily'
                AND a.target_id = p.id
              WHERE ${usageMonth('$1')}
                AND (${containsKeyword('$2', "p.provider || ' / ' || p.model", 'p.day::text', "a.metadata->>'note'")} OR p.id = ANY($3::uuid[]))
              ORDER BY p.day DESC, p.provider, p.model
              LIMIT ${ROWS}`,
            [month, kw, usageRefIds],
          )

    const feeRes = await tx.query<{
      period_month: string
      channel_code: string
      advanced_micros: string
      recovered_micros: string
      last_calibrated_at: Date | string
    }>(
      `SELECT * FROM (SELECT to_char(uc.occurred_at AT TIME ZONE 'Asia/Kuala_Lumpur', 'YYYY-MM') AS period_month,
              COALESCE(pi.fee_type, upper(pi.code), upper(uc.task_key)) AS channel_code,
              COALESCE(sum(uc.cost_micros), 0)::text AS advanced_micros,
              COALESCE(
                sum(
                  CASE
                    WHEN EXISTS (
                      SELECT 1
                        FROM wallet_ledger wl
                       WHERE wl.tenant_id = uc.tenant_id
                         AND wl.kind = 'USAGE'
                         AND (
                           (uc.hold_id IS NULL AND wl.usage_charge_id = uc.id)
                           OR (uc.hold_id IS NOT NULL AND wl.hold_id = uc.hold_id)
                         )
                         AND NOT EXISTS (
                           SELECT 1
                             FROM wallet_ledger rev
                            WHERE rev.tenant_id = wl.tenant_id
                              AND rev.reverses_entry_id = wl.id
                         )
                    ) THEN uc.price_micros
                    ELSE 0
                  END
                ),
                0
              )::text AS recovered_micros,
              max(uc.occurred_at) AS last_calibrated_at
         FROM usage_charge uc
         JOIN price_item pi ON pi.price_list_id = uc.price_list_id AND pi.id = uc.price_item_id
        WHERE uc.charge_kind = 'THIRD_PARTY'
          AND ($1::uuid[] IS NULL OR uc.tenant_id = ANY($1::uuid[]))
        GROUP BY 1, 2) f
        WHERE ($2::text IS NULL OR f.period_month = $2)
          AND ${containsKeyword(
            '$3',
            'f.channel_code',
            'f.period_month',
            "CASE WHEN f.recovered_micros::numeric < f.advanced_micros::numeric THEN 'RECALIBRATION_NEEDED' ELSE 'CALIBRATED' END",
          )}
        ORDER BY f.period_month DESC, f.channel_code ASC
        LIMIT ${ROWS}`,
      [scopedTenantIds, month, kw],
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
        ...(available % div === 0n ? {} : { balanceMicros: available.toString() }),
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
            : r.kind === 'REFUND'
              ? 'REFUND_DEBIT'
              : micros < 0n
                ? 'REVERSAL'
                : 'MANUAL_CREDIT'
      const reversible = entryType !== 'REVERSAL' && !r.reversed
      return {
        entryId: r.entry_id,
        tenantId: r.tenant_id,
        tenantName: r.tenant_name,
        currency: r.currency,
        entryType,
        amountMinor: (absolute(micros) / div).toString(),
        ...(micros % div === 0n ? {} : { amountMicros: absolute(micros).toString() }),
        remainingReversibleMinor: reversible ? (absolute(micros) / div).toString() : '0',
        ...(reversible && micros % div !== 0n ? { remainingReversibleMicros: absolute(micros).toString() } : {}),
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
      amountMinor:
        r.params.amountMinor ?? (r.params.amountMicros ? (BigInt(r.params.amountMicros) / microsPerMinor(r.params.currency ?? '')).toString() : null),
      ...(r.params.amountMicros ? { amountMicros: r.params.amountMicros } : {}),
      quotaCapUnits: r.params.quotaCapUnits,
      externalReferenceId: r.params.externalReferenceId,
      originalEntryId: r.params.originalEntryId,
      initiatorStaffId: r.staff_id,
      reason: r.params.reason,
      requestedAt: toIso(r.requested_at),
    }))

    const reconciliationItems = usageRes.rows.map((r) => ({
      id: r.id,
      scope: 'PLATFORM',
      billingDate: r.day,
      periodMonth: r.day.slice(0, 7),
      providerCode: `${r.provider} / ${r.model}`,
      currency: 'USD',
      costDailyMinor: toUsdCents(r.cost_micros),
      providerUsageDailyMinor: toUsdCents(r.provider_micros),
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

    const monthlyFeeLedger = feeRes.rows.map((f) => {
      const adv = BigInt(f.advanced_micros)
      const rec = BigInt(f.recovered_micros)
      return {
        periodMonth: f.period_month,
        channelCode: f.channel_code,
        currency: 'USD',
        advancedMinor: toUsdCents(f.advanced_micros),
        recoveredMinor: toUsdCents(f.recovered_micros),
        rateLimitCalibrationStatus: rec < adv ? 'RECALIBRATION_NEEDED' : 'CALIBRATED',
        lastCalibratedAt: toIso(f.last_calibrated_at),
      }
    })

    // who else on the team could be the second person; the system account is nobody
    const peers = await tx.query<{ role: string }>('SELECT DISTINCT role FROM staff_account WHERE NOT is_system AND user_id <> $1::uuid', [input.staff.staffId])

    return {
      peerStaffRoles: peers.rows.map((r) => r.role),
      canWrite,
      canAcknowledge,
      adjustActions,
      // Whether any supplier report exists at all, not whether the filters left one in the list
      providerConnected: providerRes.rows.length > 0,
      tenants,
      ledgerEntries,
      pendingReviews,
      reconciliationItems,
      monthlyFeeLedger,
    }
  })
}
