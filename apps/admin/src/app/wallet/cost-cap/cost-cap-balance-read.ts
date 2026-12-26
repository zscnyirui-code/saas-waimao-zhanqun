import { currencyExponent } from '@platform/core'
import { getDb } from '@/server/db'
import type { AdminSession } from '@/server/session'
import {
  microsPerMinorUnit,
  readWalletFinancialSnapshotInTx,
  requireActiveWalletMemberRole,
  type SupportedWalletCurrency,
  toBigIntSafe,
  toIsoString,
  toShortWalletCode,
} from '../../api/wallet/_shared'
import type { CostCapJobStatus } from './wallet-cost-cap-model'

export interface SerializedCostCapJob {
  readonly id: string
  readonly title: string
  readonly scopeLabel?: string
  readonly originalBudgetCents: string
  readonly estimatedCostCents: string
  readonly frozenHoldCents: string
  readonly approvedOverrideCapCents: string | null
  readonly status?: CostCapJobStatus
  readonly updatedAt: string
}

export interface CostCapWorkspaceSnapshot {
  readonly billingConnected: boolean
  readonly currency: SupportedWalletCurrency | null
  readonly initialBalanceMinor: string | null
  readonly jobs: readonly SerializedCostCapJob[]
}

function microsFactorForCurrency(rawCurrency: string | null | undefined): bigint {
  const upper = String(rawCurrency ?? '')
    .trim()
    .toUpperCase()
  if (/^[A-Z]{3}$/.test(upper)) {
    const exp = currencyExponent(upper)
    if (exp === 0) return 1_000_000n
    if (exp === 3) return 1_000n
    return 10_000n
  }
  return microsPerMinorUnit(upper)
}

function minorToDisplayCents(minor: bigint, rawCurrency: string | null | undefined): bigint {
  const upper = String(rawCurrency ?? '')
    .trim()
    .toUpperCase()
  if (/^[A-Z]{3}$/.test(upper) && currencyExponent(upper) === 0) {
    return minor * 100n
  }
  return minor
}

/** Available balance in the wallet currency's minor unit; null while no wallet is open */
export async function readCostCapBalance(session: AdminSession) {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireActiveWalletMemberRole(tx, session)
    const { currency, availableMicros } = await readWalletFinancialSnapshotInTx(tx, session.tenantId)
    return currency && availableMicros !== null ? { currency, minor: availableMicros / microsFactorForCurrency(currency) } : null
  })
}

/** Server loader for /wallet/cost-cap returning Flight-serializable strings backed by PostgreSQL hold and audit_log rows */
export async function readCostCapWorkspace(session: AdminSession): Promise<CostCapWorkspaceSnapshot> {
  const db = await getDb()
  return db.asTenant({ ...session, actor: 'MEMBER', readOnly: true }, async (tx) => {
    await requireActiveWalletMemberRole(tx, session)
    const snapshot = await readWalletFinancialSnapshotInTx(tx, session.tenantId)

    const holdsRes = await tx.query<{
      id: string
      currency: string
      status: 'ACTIVE' | 'SETTLED' | 'RELEASED'
      amount_micros: string
      ceiling_micros: string
      settled_micros: string | null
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
              h.settled_micros::text AS settled_micros,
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
                'wallet.hold_cap_approved',
                'wallet.hold_overage_authorized',
                'wallet.hold_paused',
                'wallet.hold_resumed',
                'wallet.hold_aborted_released',
                'wallet.hold_overage_rejected',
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

    const preflightRes = await tx.query<{
      target_id: string
      metadata: Record<string, unknown> | null
      created_at: Date | string
    }>(
      `SELECT DISTINCT ON (target_id)
              target_id::text AS target_id,
              metadata,
              created_at
         FROM audit_log
        WHERE tenant_id = $1::uuid
          AND target_type = 'cost_cap_preflight'
          AND target_id IS NOT NULL
        ORDER BY target_id, created_at DESC`,
      [session.tenantId],
    )

    const holdJobs: SerializedCostCapJob[] = holdsRes.rows.map((row) => {
      const createdTitle = typeof row.created_metadata?.title === 'string' ? row.created_metadata.title.trim() : ''
      const title = createdTitle || row.task_key
      const originalBudgetCents = toBigIntSafe(row.amount_micros) / 10_000n
      const ceilingCents = toBigIntSafe(row.ceiling_micros) / 10_000n
      const isApproved = row.decision_action === 'wallet.hold_cap_approved' || row.decision_action === 'wallet.hold_overage_authorized'

      let estimatedCostCents = ceilingCents
      const createdEstRaw = row.created_metadata?.estimatedCostMinor
      const decisionEstRaw = row.decision_metadata?.estimatedCostMinor
      const prevCeilingRaw = row.decision_metadata?.previousCeilingMicros

      if (typeof createdEstRaw === 'string' && /^\d+$/.test(createdEstRaw)) {
        estimatedCostCents = minorToDisplayCents(toBigIntSafe(createdEstRaw), row.currency)
      } else if (typeof decisionEstRaw === 'string' && /^\d+$/.test(decisionEstRaw)) {
        estimatedCostCents = minorToDisplayCents(toBigIntSafe(decisionEstRaw), row.currency)
      } else if (isApproved && typeof prevCeilingRaw === 'string' && /^\d+$/.test(prevCeilingRaw)) {
        const prevCents = toBigIntSafe(prevCeilingRaw) / 10_000n
        if (prevCents > 0n) estimatedCostCents = prevCents
      }

      const approvedOverrideCapCents = isApproved ? ceilingCents.toString() : null
      let status: CostCapJobStatus | undefined
      if (row.status === 'RELEASED') {
        status = 'ABORTED_RELEASED'
      } else if (row.status === 'ACTIVE' && row.decision_action === 'wallet.hold_paused') {
        status = 'PAUSED'
      }

      const frozenCents = row.status === 'ACTIVE' && status !== 'PAUSED' ? originalBudgetCents : 0n

      return {
        id: toShortWalletCode(row.id, 'HLD'),
        title,
        ...(row.budget_scope ? { scopeLabel: row.budget_scope } : {}),
        originalBudgetCents: originalBudgetCents.toString(),
        estimatedCostCents: estimatedCostCents.toString(),
        frozenHoldCents: frozenCents.toString(),
        approvedOverrideCapCents,
        ...(status ? { status } : {}),
        updatedAt: toIsoString(row.closed_at ?? row.decision_at ?? row.created_at),
      }
    })

    const preflightJobs: SerializedCostCapJob[] = preflightRes.rows.map((row) => {
      const meta = row.metadata ?? {}
      const pCurrency = typeof meta.currency === 'string' ? meta.currency : (snapshot.currency ?? 'CNY')
      const title = typeof meta.title === 'string' && meta.title.trim().length > 0 ? meta.title.trim() : 'cost_cap.preflight'
      const scopeLabel = typeof meta.budgetScope === 'string' && meta.budgetScope.trim().length > 0 ? meta.budgetScope.trim() : undefined
      const origMinor = typeof meta.originalBudgetMinor === 'string' ? toBigIntSafe(meta.originalBudgetMinor) : 0n
      const estMinor = typeof meta.estimatedCostMinor === 'string' ? toBigIntSafe(meta.estimatedCostMinor) : 0n
      const approvedMinor = typeof meta.approvedCapMinor === 'string' ? toBigIntSafe(meta.approvedCapMinor) : 0n

      let status: CostCapJobStatus | undefined
      if (meta.uiState === 'ABORTED_RELEASED') {
        status = 'ABORTED_RELEASED'
      } else if (meta.uiState === 'PAUSED') {
        status = 'PAUSED'
      }

      return {
        id: toShortWalletCode(row.target_id, 'HLD'),
        title,
        ...(scopeLabel ? { scopeLabel } : {}),
        originalBudgetCents: minorToDisplayCents(origMinor, pCurrency).toString(),
        estimatedCostCents: minorToDisplayCents(estMinor, pCurrency).toString(),
        frozenHoldCents: '0',
        approvedOverrideCapCents: approvedMinor > 0n ? minorToDisplayCents(approvedMinor, pCurrency).toString() : null,
        ...(status ? { status } : {}),
        updatedAt: toIsoString(row.created_at),
      }
    })

    const jobs = [...holdJobs, ...preflightJobs].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const initialBalanceMinor =
      snapshot.currency && snapshot.availableMicros !== null ? (snapshot.availableMicros / microsFactorForCurrency(snapshot.currency)).toString() : null

    return {
      billingConnected: snapshot.walletOpened || jobs.length > 0,
      currency: snapshot.currency,
      initialBalanceMinor,
      jobs,
    }
  })
}
