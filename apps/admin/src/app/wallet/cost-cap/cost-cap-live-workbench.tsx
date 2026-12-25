'use client'

import { currencyExponent } from '@platform/core'
import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useMemo, useRef } from 'react'
import type { CostCapWorkspaceSnapshot } from './cost-cap-balance-read'
import { type CostCapJobInput, parseYuanToMinorCentsBigInt, redactRawUuids, toShortJobRef } from './wallet-cost-cap-model'
import { type CostCapDecisionCallbackPayload, type CostCapDecisionCallbackResult, WalletCostCapWorkbench } from './wallet-cost-cap-workbench'

export interface CostCapLiveWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspace?: CostCapWorkspaceSnapshot | null
}

export interface PreflightCreatePayload {
  readonly title: string
  readonly originalBudgetCents: bigint
  readonly estimatedCostCents: bigint
  readonly clientJobRef: string
}

export interface PreflightCreateResult {
  readonly holdId: string
  readonly createdAt: string
}

function displayCentsToMinor(cents: bigint, rawCurrency: string | null | undefined): bigint {
  const upper = String(rawCurrency ?? '')
    .trim()
    .toUpperCase()
  if (/^[A-Z]{3}$/.test(upper) && currencyExponent(upper) === 0) {
    const scaled = cents / 100n
    return scaled > 0n ? scaled : 1n
  }
  return cents
}

export async function submitCostCapPreflightRequest(
  payload: PreflightCreatePayload,
  currency: string | null | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<PreflightCreateResult | undefined> {
  const res = await fetchImpl('/api/wallet/holds', {
    method: 'POST',
    mode: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: payload.title,
      originalBudgetMinor: displayCentsToMinor(payload.originalBudgetCents, currency).toString(),
      estimatedCostMinor: displayCentsToMinor(payload.estimatedCostCents, currency).toString(),
      clientJobRef: payload.clientJobRef,
    }),
  })
  if (!res.ok) return undefined
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null
  const holdId = typeof json?.holdId === 'string' ? json.holdId.trim() : ''
  const createdAt = typeof json?.createdAt === 'string' ? json.createdAt.trim() : ''
  if (!holdId) return undefined
  return { holdId, createdAt }
}

export async function submitCostCapDecisionRequest(
  payload: CostCapDecisionCallbackPayload,
  currency: string | null | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<CostCapDecisionCallbackResult | undefined> {
  const res = await fetchImpl(`/api/wallet/holds/${encodeURIComponent(payload.jobShortRef)}/decision`, {
    method: 'POST',
    mode: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      holdRef: payload.jobShortRef,
      action: payload.action,
      authorizedCapMinor: displayCentsToMinor(payload.approvedCapCents, currency).toString(),
      estimatedCostMinor: displayCentsToMinor(payload.estimatedCostCents, currency).toString(),
      ...(currency ? { currency } : {}),
    }),
  })
  if (!res.ok) {
    throw new Error('cost_cap_decision_failed')
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null
  const receiptRef = typeof json?.receiptRef === 'string' ? json.receiptRef.trim() : ''
  const actedAt = typeof json?.actedAt === 'string' ? json.actedAt.trim() : ''
  if (!receiptRef || !actedAt) {
    throw new Error('cost_cap_receipt_missing')
  }
  return { receiptRef, actedAt }
}

export function CostCapLiveWorkbench(props: CostCapLiveWorkbenchProps) {
  const { locale, workspace = null } = props
  const resolvedRefMap = useRef<Map<string, string>>(new Map())
  const pendingCreatesRef = useRef<Map<string, Promise<string | undefined>>>(new Map())
  const liveJobCountRef = useRef<number>(workspace?.jobs.length ?? 0)

  const hydratedJobs = useMemo<readonly CostCapJobInput[] | undefined>(() => {
    if (!workspace || (!workspace.billingConnected && workspace.jobs.length === 0)) {
      return undefined
    }
    return workspace.jobs.map((job) => ({
      id: job.id,
      title: job.title,
      ...(job.scopeLabel ? { scopeLabel: job.scopeLabel } : {}),
      originalBudgetCents: BigInt(job.originalBudgetCents),
      estimatedCostCents: BigInt(job.estimatedCostCents),
      frozenHoldCents: BigInt(job.frozenHoldCents),
      approvedOverrideCapCents: job.approvedOverrideCapCents !== null ? BigInt(job.approvedOverrideCapCents) : null,
      ...(job.status ? { status: job.status } : {}),
      updatedAt: job.updatedAt,
    }))
  }, [workspace])

  const initialBalanceCents = useMemo<bigint | null>(() => {
    if (!workspace || workspace.initialBalanceMinor === null) return null
    return BigInt(workspace.initialBalanceMinor)
  }, [workspace])

  const handleDecideCostCap = useCallback(
    async (payload: CostCapDecisionCallbackPayload): Promise<CostCapDecisionCallbackResult | undefined> => {
      let targetRef = resolvedRefMap.current.get(payload.jobShortRef) ?? payload.jobShortRef
      const pendingCreate = pendingCreatesRef.current.get(payload.jobShortRef)
      if (pendingCreate) {
        const createdHoldId = await pendingCreate
        if (createdHoldId) {
          targetRef = createdHoldId
        }
      }
      return submitCostCapDecisionRequest({ ...payload, jobShortRef: targetRef }, workspace?.currency)
    },
    [workspace?.currency],
  )

  const handlePreflightSubmitBubble = useCallback(
    (event: FormEvent<HTMLDivElement>) => {
      if (!workspace) return
      const target = event.target
      if (!(target instanceof HTMLFormElement) || target.getAttribute('data-form') !== 'preflight-evaluator') {
        return
      }
      const formData = new FormData(target)
      const rawTitle = String(formData.get('taskTitle') ?? '')
      const rawBudget = String(formData.get('originalBudgetYuan') ?? '')
      const rawEstimate = String(formData.get('estimatedCostYuan') ?? '')

      const cleanTitle = redactRawUuids(rawTitle.trim(), 'REF')
      if (cleanTitle.length < 2) return
      const parsedBudget = parseYuanToMinorCentsBigInt(rawBudget)
      const parsedEstimate = parseYuanToMinorCentsBigInt(rawEstimate)
      if (!parsedBudget.ok || !parsedEstimate.ok) return

      const nextOrdinal = liveJobCountRef.current + 1
      liveJobCountRef.current = nextOrdinal
      const syntheticSeed = `${cleanTitle}:${String(parsedBudget.cents)}:${String(parsedEstimate.cents)}:${String(nextOrdinal)}`
      const clientShortRef = toShortJobRef(syntheticSeed, 'JOB')

      const createPromise = submitCostCapPreflightRequest(
        {
          title: cleanTitle,
          originalBudgetCents: parsedBudget.cents,
          estimatedCostCents: parsedEstimate.cents,
          clientJobRef: clientShortRef,
        },
        workspace.currency,
      )
        .then((created) => {
          if (created?.holdId) {
            resolvedRefMap.current.set(clientShortRef, created.holdId)
            return created.holdId
          }
          return undefined
        })
        .catch(() => undefined)
        .finally(() => {
          pendingCreatesRef.current.delete(clientShortRef)
        })

      pendingCreatesRef.current.set(clientShortRef, createPromise)
    },
    [workspace],
  )

  if (!workspace) {
    return <WalletCostCapWorkbench locale={locale} />
  }

  return (
    <div className="contents" onSubmit={handlePreflightSubmitBubble}>
      <WalletCostCapWorkbench
        locale={locale}
        billingConnected={workspace.billingConnected}
        pspConnected={false}
        initialBalanceCents={initialBalanceCents}
        currency={workspace.currency}
        {...(hydratedJobs !== undefined ? { jobs: hydratedJobs } : {})}
        onDecideCostCap={handleDecideCostCap}
      />
    </div>
  )
}
