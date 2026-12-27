'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  AI_ROUTING_API_ENDPOINTS,
  AI_ROUTING_PREFS,
  type AiOverCapAction,
  type AiRouteState,
  type AiRoutingPreference,
  type AiRoutingTaskKey,
  type AiRoutingWorkbenchSnapshot,
  type AiTaskRouteDraft,
  buildDefaultAiRoutingSnapshot,
  canBudget,
  canRoute,
  computeUsagePercentDisplay,
  createDraftsFromSnapshot,
  currencyDecimals,
  findNewlyHardBlockedTasks,
  formatBudgetAmount,
  getSupportedOverCapActions,
  isDraftListDirty,
  mergeRemoteRoutingAndBudgets,
  PINNED_MODEL_CATALOG,
  parseCnyInputToFen,
  type RoutingFetchClient,
  type RoutingWorkspaceSummary,
  resolveAppliedActionCopyKey,
  serializeRoutesUpdatePayload,
} from './routing-prefs-model'

export interface RoutingPrefsWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceSummary?: RoutingWorkspaceSummary
  readonly initialSnapshot?: AiRoutingWorkbenchSnapshot
  readonly autoFetch?: boolean
  readonly fetchClient?: RoutingFetchClient
}

type RemoteConnectionState = 'ready' | 'unconnected' | 'forbidden' | 'load_error'
type RefusalReason = keyof (typeof enMessages)['banners']['refused']
type SaveErrorKind = 'unconnected' | 'generic' | RefusalReason | null

function routeStateBadgeClasses(state: AiRouteState): string {
  switch (state) {
    case 'normal':
      return 'border-ok/30 bg-ok-soft text-ok'
    case 'nearing_cap':
      return 'border-warn/30 bg-warn-soft text-warn'
    case 'blocked':
      return 'border-danger/30 bg-danger-soft text-danger'
    case 'fallback_unavailable':
      return 'border-info/30 bg-info-soft text-info'
  }
}

function usageMeterBarClasses(state: AiRouteState): string {
  switch (state) {
    case 'blocked':
      return 'bg-danger'
    case 'nearing_cap':
      return 'bg-warn'
    case 'fallback_unavailable':
      return 'bg-info'
    case 'normal':
      return 'bg-ok'
  }
}

async function readSafeJsonObject(res: Response): Promise<Record<string, unknown> | null> {
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
  if (contentType.includes('text/html') || contentType.includes('xml')) {
    return null
  }
  try {
    const raw = typeof res.text === 'function' ? await res.text() : JSON.stringify(await res.json())
    const trimmed = raw.trim()
    if (!trimmed.startsWith('{')) return null
    const parsed: unknown = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export function RoutingPrefsWorkbench({ locale, workspaceSummary, initialSnapshot, autoFetch = false, fetchClient }: RoutingPrefsWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const captionId = `${baseId}-matrix-caption`
  const confirmTitleId = `${baseId}-hard-block-title`
  const confirmDescId = `${baseId}-hard-block-desc`

  const [snapshot, setSnapshot] = useState<AiRoutingWorkbenchSnapshot>(() => initialSnapshot ?? buildDefaultAiRoutingSnapshot())
  const [drafts, setDrafts] = useState<readonly AiTaskRouteDraft[]>(() => createDraftsFromSnapshot(initialSnapshot ?? buildDefaultAiRoutingSnapshot()))
  const [connectionState, setConnectionState] = useState<RemoteConnectionState>(() =>
    initialSnapshot && !initialSnapshot.canManageRoutes ? 'forbidden' : 'ready',
  )
  const [loadingRemote, setLoadingRemote] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveSuccess, setSaveSuccess] = useState(false)
  const [saveError, setSaveError] = useState<SaveErrorKind>(null)
  const [touchedCaps, setTouchedCaps] = useState<ReadonlySet<AiRoutingTaskKey>>(() => new Set())
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [confirmDialogOpen, setConfirmDialogOpen] = useState(false)

  const inFlightSaveRef = useRef(false)
  const confirmDialogRef = useRef<HTMLDialogElement>(null)
  const saveTriggerRef = useRef<HTMLButtonElement>(null)
  const prevInitialSnapshotRef = useRef<AiRoutingWorkbenchSnapshot | undefined>(initialSnapshot)

  useEffect(() => {
    if (prevInitialSnapshotRef.current !== initialSnapshot && initialSnapshot) {
      prevInitialSnapshotRef.current = initialSnapshot
      setSnapshot(initialSnapshot)
      setDrafts(createDraftsFromSnapshot(initialSnapshot))
      setConnectionState(initialSnapshot.canManageRoutes ? 'ready' : 'forbidden')
      setTouchedCaps(new Set())
      setSubmitAttempted(false)
      setSaveError(null)
      setSaveSuccess(false)
    }
  }, [initialSnapshot])

  const resolveFetch = useCallback((): RoutingFetchClient | null => {
    if (fetchClient) return fetchClient
    if (typeof globalThis.fetch === 'function') {
      return (url, init) => globalThis.fetch(url, init)
    }
    return null
  }, [fetchClient])

  const loadRemoteSettings = useCallback(async () => {
    const client = resolveFetch()
    if (!client) return
    setLoadingRemote(true)
    try {
      const [routesRes, budgetsRes] = await Promise.all([
        client(AI_ROUTING_API_ENDPOINTS.routes, { method: 'GET', cache: 'no-store' }),
        client(AI_ROUTING_API_ENDPOINTS.budgets, { method: 'GET', cache: 'no-store' }).catch(() => null),
      ])

      if (routesRes.status === 403) {
        setConnectionState('forbidden')
        setSnapshot((prev) => ({ ...prev, canManageRoutes: false }))
        return
      }

      if (routesRes.status === 404 || routesRes.status === 501 || routesRes.status === 503) {
        setConnectionState('unconnected')
        return
      }

      if (!routesRes.ok) {
        setConnectionState('load_error')
        return
      }

      const routesJson = await readSafeJsonObject(routesRes)
      if (!routesJson) {
        setConnectionState('load_error')
        return
      }
      // Caps and spend are wallet figures: a role without the wallet still reads the routes
      const budgetsHidden = budgetsRes?.status === 403
      const budgetsJson = budgetsRes?.ok ? await readSafeJsonObject(budgetsRes) : null
      // Without the budgets there is nothing true to show in the cap and usage columns.
      const needsBudgets = Array.isArray(routesJson.routes) && routesJson.routes.some((r) => typeof r?.budgetSupported === 'boolean')
      if (needsBudgets && !budgetsJson && !budgetsHidden) {
        setConnectionState('load_error')
        return
      }

      setLoaded(true)
      setSnapshot((prev) => {
        const read = mergeRemoteRoutingAndBudgets(routesJson, budgetsJson ?? routesJson, prev)
        const merged = budgetsHidden ? { ...read, walletOpened: false, budgetsHidden } : { ...read, budgetsReadOnly: budgetsJson?.canEditBudgets === false }
        setDrafts(createDraftsFromSnapshot(merged))
        setConnectionState(merged.canManageRoutes ? 'ready' : 'forbidden')
        return merged
      })
      setTouchedCaps(new Set())
      setSubmitAttempted(false)
    } catch {
      setConnectionState('load_error')
    } finally {
      setLoadingRemote(false)
    }
  }, [resolveFetch])

  useEffect(() => {
    if (!autoFetch) return
    void loadRemoteSettings()
  }, [autoFetch, loadRemoteSettings])

  useEffect(() => {
    const dialog = confirmDialogRef.current
    if (!dialog) return
    if (confirmDialogOpen) {
      if (!dialog.open) {
        dialog.showModal()
      }
    } else if (dialog.open) {
      dialog.close()
    }
  }, [confirmDialogOpen])

  useEffect(() => {
    const dialog = confirmDialogRef.current
    if (!dialog) return
    const handleCancel = (event: Event) => {
      if (inFlightSaveRef.current) {
        event.preventDefault()
      }
    }
    const handleClose = () => {
      setConfirmDialogOpen(false)
      if (saveTriggerRef.current?.isConnected) {
        saveTriggerRef.current.focus()
      }
    }
    dialog.addEventListener('cancel', handleCancel)
    dialog.addEventListener('close', handleClose)
    return () => {
      dialog.removeEventListener('cancel', handleCancel)
      dialog.removeEventListener('close', handleClose)
    }
  }, [])

  const isReadOnly = connectionState === 'forbidden' || !snapshot.canManageRoutes
  const controlsDisabled = isReadOnly || saving

  // Nothing is shown in place of settings that have not been read.
  const showData = !autoFetch || initialSnapshot !== undefined || loaded || connectionState === 'forbidden'
  // True once the server has said what it can store
  const serverDescribesSupport = snapshot.tasks.some((row) => row.routingSupported !== undefined)
  const decimals = currencyDecimals(snapshot.currency)
  const money = (minor: bigint) => formatBudgetAmount(minor, snapshot.currency)

  const totalMonthlyCapFen = useMemo(() => {
    let total = 0n
    for (const row of snapshot.tasks) {
      const draft = drafts.find((d) => d.taskKey === row.taskKey)
      const parsed = draft ? parseCnyInputToFen(draft.monthlyCapInput, decimals) : null
      total += parsed?.ok ? parsed.fen : row.monthlyCapFen
    }
    return total
  }, [snapshot.tasks, drafts, decimals])

  const totalUsedFen = useMemo(() => {
    let used = 0n
    for (const row of snapshot.tasks) {
      used += row.usedThisMonthFen
    }
    return used
  }, [snapshot.tasks])

  const attentionCount = useMemo(() => snapshot.tasks.filter((row) => row.routeState !== 'normal').length, [snapshot.tasks])

  const isDirty = useMemo(() => isDraftListDirty(snapshot, drafts), [snapshot, drafts])
  const newlyHardBlockedTasks = useMemo(() => findNewlyHardBlockedTasks(snapshot, drafts), [snapshot, drafts])

  function updateDraft(taskKey: AiRoutingTaskKey, patch: Partial<Omit<AiTaskRouteDraft, 'taskKey'>>) {
    if (controlsDisabled) return
    setSaveSuccess(false)
    setDrafts((prev) => prev.map((item) => (item.taskKey === taskKey ? { ...item, ...patch } : item)))
  }

  function markCapTouched(taskKey: AiRoutingTaskKey) {
    setTouchedCaps((prev) => {
      if (prev.has(taskKey)) return prev
      const next = new Set(prev)
      next.add(taskKey)
      return next
    })
  }

  function handleResetDraft() {
    if (controlsDisabled) return
    setDrafts(createDraftsFromSnapshot(snapshot))
    setTouchedCaps(new Set())
    setSubmitAttempted(false)
    setSaveError(null)
    setSaveSuccess(false)
  }

  async function executePutSave() {
    if (inFlightSaveRef.current || isReadOnly) return
    const serialized = serializeRoutesUpdatePayload(snapshot, drafts)
    if (!serialized.ok) {
      setSubmitAttempted(true)
      return
    }

    const client = resolveFetch()
    if (!client) {
      setSaveError('unconnected')
      setSaveSuccess(false)
      return
    }

    inFlightSaveRef.current = true
    setSaving(true)
    setSaveError(null)
    setSaveSuccess(false)

    try {
      const putRes = await client(AI_ROUTING_API_ENDPOINTS.routes, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(serialized.payload),
      })

      if (putRes.status === 403) {
        setConnectionState('forbidden')
        setSnapshot((prev) => ({ ...prev, canManageRoutes: false }))
        setConfirmDialogOpen(false)
        return
      }

      if (putRes.status === 404 || putRes.status === 501 || putRes.status === 503) {
        setSaveError('unconnected')
        setConfirmDialogOpen(false)
        return
      }

      if (!putRes.ok) {
        const reason = (await readSafeJsonObject(putRes))?.reason
        setSaveError(typeof reason === 'string' && Object.hasOwn(copy.banners.refused, reason) ? (reason as RefusalReason) : 'generic')
        setConfirmDialogOpen(false)
        return
      }

      const putJson = await readSafeJsonObject(putRes)
      let authoritativeRoutesJson: Record<string, unknown> | null = putJson && Array.isArray(putJson.routes) ? putJson : null
      let authoritativeBudgetsJson: Record<string, unknown> | null =
        putJson && (Array.isArray(putJson.budgets) || Array.isArray(putJson.routes)) ? putJson : null

      if (!authoritativeRoutesJson) {
        const [reReadRoutesRes, reReadBudgetsRes] = await Promise.all([
          client(AI_ROUTING_API_ENDPOINTS.routes, { method: 'GET', cache: 'no-store' }),
          client(AI_ROUTING_API_ENDPOINTS.budgets, { method: 'GET', cache: 'no-store' }).catch(() => null),
        ])
        if (reReadRoutesRes.ok) {
          const parsedRoutes = await readSafeJsonObject(reReadRoutesRes)
          if (parsedRoutes && Array.isArray(parsedRoutes.routes)) {
            authoritativeRoutesJson = parsedRoutes
          }
        }
        if (reReadBudgetsRes?.ok) {
          authoritativeBudgetsJson = await readSafeJsonObject(reReadBudgetsRes)
        }
      }

      if (!authoritativeRoutesJson) {
        setSaveError('generic')
        setConfirmDialogOpen(false)
        return
      }

      const confirmedSnapshot = mergeRemoteRoutingAndBudgets(authoritativeRoutesJson, authoritativeBudgetsJson ?? authoritativeRoutesJson, snapshot)
      setSnapshot(confirmedSnapshot)
      setDrafts(createDraftsFromSnapshot(confirmedSnapshot))
      setTouchedCaps(new Set())
      setSubmitAttempted(false)
      setConnectionState(confirmedSnapshot.canManageRoutes ? 'ready' : 'forbidden')
      setConfirmDialogOpen(false)
      setSaveSuccess(true)
    } catch {
      setSaveError('generic')
      setConfirmDialogOpen(false)
    } finally {
      inFlightSaveRef.current = false
      setSaving(false)
    }
  }

  function handleSaveIntent() {
    if (inFlightSaveRef.current || isReadOnly) return
    setSubmitAttempted(true)
    const serialized = serializeRoutesUpdatePayload(snapshot, drafts)
    if (!serialized.ok) {
      return
    }
    if (newlyHardBlockedTasks.length > 0) {
      setConfirmDialogOpen(true)
      return
    }
    void executePutSave()
  }

  return (
    <div className="min-w-0 space-y-6">
      {/* 平台直连密钥未开通诚实提示横幅（温和 role="note"，不阻断商户保存偏好与月预算） */}
      {showData && !snapshot.providerKeysConfigured && !serverDescribesSupport ? (
        <div
          role="note"
          data-testid="provider-keys-unactivated-banner"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-info">
            <Icon name="clock" size={18} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full border border-info/30 bg-surface px-2.5 py-0.5 text-xs font-medium text-info">
                {copy.banners.providerKeysUnactivatedBadge}
              </span>
              <p className="type-body-strong text-ink">{copy.banners.providerKeysUnactivatedTitle}</p>
            </div>
            <p className="type-body text-ink-muted">{copy.banners.providerKeysUnactivatedDesc}</p>
          </div>
        </div>
      ) : null}

      {!showData && loadingRemote ? (
        <p role="status" className="type-body text-ink-muted">
          {copy.banners.loading}
        </p>
      ) : null}

      {showData ? (
        <div
          role="note"
          data-testid="enforcement-note"
          className="space-y-1 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4 [overflow-wrap:anywhere]"
        >
          <p className="type-body-strong text-ink">{copy.banners.enforcementTitle}</p>
          <p className="type-body text-ink-muted">{copy.banners.enforcementDesc}</p>
          <p data-testid="choice-not-yet-used" className="type-body text-ink-muted">
            {copy.banners.choiceNotYetUsed}
          </p>
          {snapshot.walletOpened === false && !snapshot.budgetsHidden ? (
            <p className="type-body text-ink">
              {copy.banners.walletNotOpened}{' '}
              <Link href="/wallet" className="font-semibold text-brand underline">
                {copy.banners.openWallet}
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}

      {/* 403 只读角色门禁提示 */}
      {isReadOnly ? (
        <div
          role="status"
          data-testid="readonly-role-banner"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-warn">
            <Icon name="alertTriangle" size={18} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-body-strong text-ink">{copy.banners.readonlyRoleTitle}</p>
            <p className="type-body text-ink-muted">{copy.banners.readonlyRoleDesc}</p>
          </div>
        </div>
      ) : null}

      {/* 404/501/503 服务未接入诚实横幅 */}
      {connectionState === 'unconnected' ? (
        <div
          role="status"
          data-testid="service-unconnected-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft p-4"
        >
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-body-strong text-ink">{copy.banners.unconnectedTitle}</p>
            <p className="type-body text-ink-muted">{copy.banners.unconnectedDesc}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-action="retry-load"
            disabled={loadingRemote}
            onClick={() => void loadRemoteSettings()}
            className="min-h-11 shrink-0"
          >
            {copy.banners.retryLoad}
          </Button>
        </div>
      ) : null}

      {/* 500/网络异常加载失败横幅 */}
      {connectionState === 'load_error' ? (
        <div
          role="alert"
          data-testid="load-error-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4"
        >
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-body-strong text-danger">{copy.banners.loadErrorTitle}</p>
            <p className="type-body text-ink">{copy.banners.loadErrorDesc}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-action="retry-load"
            disabled={loadingRemote}
            onClick={() => void loadRemoteSettings()}
            className="min-h-11 shrink-0"
          >
            {copy.banners.retryLoad}
          </Button>
        </div>
      ) : null}

      {/* 保存成功回读确认横幅 */}
      {saveSuccess && !saveError ? (
        <div
          role="status"
          data-testid="save-success-banner"
          className="flex items-center gap-3 rounded-[var(--radius-card)] border border-ok/30 bg-ok-soft px-4 py-3"
        >
          <span aria-hidden="true" className="shrink-0 text-ok">
            <Icon name="check" size={18} />
          </span>
          <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.banners.saveSuccessTitle}</p>
        </div>
      ) : null}

      {/* 保存失败保留草稿与一键重试横幅 */}
      {saveError ? (
        <div
          role="alert"
          data-testid="save-error-banner"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4"
        >
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <p className="type-body-strong text-danger">{copy.banners.saveErrorTitle}</p>
            <p className="type-body text-ink">
              {saveError === 'unconnected'
                ? copy.banners.saveErrorUnconnected
                : saveError === 'generic'
                  ? copy.banners.saveErrorGeneric
                  : copy.banners.refused[saveError]}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-action="retry-save"
            disabled={saving || isReadOnly}
            onClick={() => handleSaveIntent()}
            className="min-h-11 shrink-0"
          >
            {copy.banners.retrySave}
          </Button>
        </div>
      ) : null}

      {showData ? (
        <>
          {/* 周期预算与状态概览指标卡 */}
          <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.summary.billingCycleLabel}</p>
              <p className="mt-1 font-mono text-base font-semibold text-ink">{snapshot.billingCycle}</p>
              {workspaceSummary ? (
                <p className="mt-1 font-mono text-xs text-ink-subtle">
                  {copy.summary.workspaceRefLabel}: {workspaceSummary.workspaceRef}
                </p>
              ) : null}
            </div>
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.summary.totalMonthlyCapLabel}</p>
              <p className="mt-1 font-mono text-base font-semibold text-ink">{snapshot.walletOpened === false ? '—' : money(totalMonthlyCapFen)}</p>
            </div>
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.summary.totalUsedLabel}</p>
              <p className="mt-1 font-mono text-base font-semibold text-ink">{snapshot.walletOpened === false ? '—' : money(totalUsedFen)}</p>
            </div>
            <div className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <p className="type-caption text-ink-muted">{copy.summary.attentionTasksLabel}</p>
              <p className="mt-1 font-mono text-base font-semibold text-ink">{attentionCount}</p>
              {snapshot.receiptRef ? (
                <p className="mt-1 font-mono text-xs text-ink-subtle">
                  {copy.summary.receiptRefLabel}: {snapshot.receiptRef}
                </p>
              ) : null}
            </div>
          </section>

          {/* 统一任务路由偏好与单任务月预算矩阵 */}
          <section
            aria-labelledby={`${baseId}-matrix-heading`}
            className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] md:p-5"
          >
            <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
              <h2 id={`${baseId}-matrix-heading`} className="type-h2 text-ink">
                {copy.matrix.sectionTitle}
              </h2>
              <p className="type-body text-ink-muted">{copy.matrix.sectionSubtitle}</p>
            </div>

            <section
              aria-labelledby={captionId}
              className="w-full min-w-0 max-w-full overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface"
            >
              <table className="w-full min-w-0 border-collapse text-left text-sm max-md:block">
                <caption id={captionId} className="sr-only">
                  {copy.matrix.tableCaption}
                </caption>
                <thead className="border-b border-line bg-surface-muted text-xs font-semibold text-ink-muted max-md:sr-only">
                  <tr>
                    <th scope="col" className="px-3.5 py-3">
                      {copy.matrix.columns.task}
                    </th>
                    <th scope="col" className="px-3.5 py-3">
                      {copy.matrix.columns.effectiveRoute}
                    </th>
                    <th scope="col" className="px-3.5 py-3">
                      {copy.matrix.columns.preference}
                    </th>
                    <th scope="col" className="px-3.5 py-3">
                      {copy.matrix.columns.monthlyCap}
                    </th>
                    <th scope="col" className="px-3.5 py-3">
                      {copy.matrix.columns.overCapAction}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line max-md:block">
                  {snapshot.tasks.map((row) => {
                    const draft = drafts.find((d) => d.taskKey === row.taskKey) ?? {
                      taskKey: row.taskKey,
                      preference: row.preference,
                      pinnedModelId: row.pinnedModelId ?? '',
                      monthlyCapInput: '0.00',
                      overCapAction: row.overCapAction,
                    }
                    const taskCopy = copy.matrix.tasks[row.taskKey]
                    const capParse = parseCnyInputToFen(draft.monthlyCapInput, decimals)
                    const routable = canRoute(row)
                    const budgetable = canBudget(snapshot, row)
                    const showCapError = !capParse.ok && (touchedCaps.has(row.taskKey) || submitAttempted)
                    const previewCapFen = capParse.ok ? capParse.fen : row.monthlyCapFen
                    const usagePct = computeUsagePercentDisplay(row.usedThisMonthFen, previewCapFen)
                    const clampedBarPct = Math.min(100, Math.max(0, usagePct))
                    const appliedActionKey =
                      row.budgetSupported === false
                        ? 'noBudget'
                        : row.budgetSupported === true && row.monthlyCapFen === 0n
                          ? 'noCap'
                          : resolveAppliedActionCopyKey(row, snapshot.providerKeysConfigured || serverDescribesSupport)
                    const models: readonly { readonly id: string; readonly label: string }[] = row.pinnableModels ?? PINNED_MODEL_CATALOG
                    const supportedActions = getSupportedOverCapActions(row.taskKey, row.allowHardBlock)

                    const prefSelectId = `${baseId}-${row.taskKey}-pref`
                    const pinnedSelectId = `${baseId}-${row.taskKey}-pinned`
                    const capInputId = `${baseId}-${row.taskKey}-cap`
                    const capUsageId = `${baseId}-${row.taskKey}-cap-usage`
                    const capErrorId = `${baseId}-${row.taskKey}-cap-err`
                    const actionSelectId = `${baseId}-${row.taskKey}-action`

                    const validationMessage = !capParse.ok
                      ? capParse.reason === 'EMPTY'
                        ? copy.matrix.validation.empty
                        : capParse.reason === 'NEGATIVE'
                          ? copy.matrix.validation.negative
                          : capParse.reason === 'OVER_MAX'
                            ? copy.matrix.validation.overMax
                            : copy.matrix.validation.invalidFormat
                      : null

                    const effectiveRouteText =
                      row.routingSupported !== undefined
                        ? !routable
                          ? copy.matrix.notAvailable
                          : row.preference === 'pinned_model'
                            ? (models.find((m) => m.id === row.pinnedModelId)?.label ?? copy.matrix.preferences.pinned_model)
                            : copy.matrix.routeNames[row.preference]
                        : snapshot.providerKeysConfigured
                          ? (row.effectiveModelLabel ?? copy.matrix.platformDefaultUnactivated)
                          : copy.matrix.platformDefaultUnactivated

                    return (
                      <tr
                        key={row.taskKey}
                        data-task-key={row.taskKey}
                        data-route-state={row.routeState}
                        className={`align-top transition-colors max-md:block max-md:space-y-3 max-md:p-4 ${
                          row.routeState === 'blocked' ? 'bg-danger-soft/30' : 'hover:bg-surface-hover'
                        }`}
                      >
                        <th scope="row" className="min-w-0 px-3.5 py-3.5 font-medium text-ink max-md:block max-md:p-0">
                          <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                            <p className="type-body-strong text-ink">{taskCopy.name}</p>
                            <p className="type-caption font-normal text-ink-muted">{taskCopy.desc}</p>
                            {!row.allowHardBlock && row.budgetSupported !== false ? (
                              <div data-policy-no-hard-block="true" className="space-y-1 pt-1">
                                <span className="inline-flex items-center rounded-full border border-brand/30 bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                                  {copy.matrix.siteNoHardBlockBadge}
                                </span>
                                <p className="type-caption font-normal text-ink-muted">{copy.matrix.siteNoHardBlockHint}</p>
                              </div>
                            ) : null}
                          </div>
                        </th>

                        <td className="min-w-0 px-3.5 py-3.5 max-md:block max-md:p-0">
                          <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
                            <p className="type-caption text-ink-muted md:hidden">{copy.matrix.columns.effectiveRoute}</p>
                            <div className="flex flex-wrap items-center gap-2">
                              <span data-testid={`effective-route-${row.taskKey}`} className="font-mono text-xs font-semibold text-ink">
                                {effectiveRouteText}
                              </span>
                              {row.budgetSupported !== false ? (
                                <span
                                  data-route-state-badge={row.routeState}
                                  className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${routeStateBadgeClasses(row.routeState)}`}
                                >
                                  {copy.matrix.routeStates[row.routeState]}
                                </span>
                              ) : null}
                            </div>
                            <p
                              data-testid={`applied-action-${row.taskKey}`}
                              className={`text-xs leading-5 ${row.routeState === 'blocked' ? 'font-medium text-danger' : 'text-ink-muted'}`}
                            >
                              {copy.matrix.appliedActions[appliedActionKey]}
                            </p>
                            {snapshot.providerKeysConfigured && row.fallbackModelLabel ? (
                              <p className="type-caption text-ink-subtle">
                                {copy.matrix.fallbackPrefix}
                                <span className="font-mono">{row.fallbackModelLabel}</span>
                              </p>
                            ) : null}
                          </div>
                        </td>

                        <td className="min-w-0 px-3.5 py-3.5 max-md:block max-md:p-0">
                          {!routable ? (
                            <p data-testid={`routing-unavailable-${row.taskKey}`} className="type-caption text-ink-muted">
                              <span className="font-semibold md:sr-only">{copy.matrix.columns.preference}: </span>
                              {copy.matrix.notAvailable}
                            </p>
                          ) : (
                            <div className="min-w-0 space-y-2">
                              <label htmlFor={prefSelectId} className="sr-only">
                                {copy.matrix.preferenceLabelPrefix}
                                {taskCopy.name}
                              </label>
                              <select
                                id={prefSelectId}
                                data-field="preference"
                                data-task={row.taskKey}
                                value={draft.preference}
                                disabled={controlsDisabled}
                                onChange={(event) =>
                                  updateDraft(row.taskKey, {
                                    preference: event.target.value as AiRoutingPreference,
                                  })
                                }
                                className="ui-interactive block min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {AI_ROUTING_PREFS.map((prefKey) => {
                                  const unavailable =
                                    prefKey !== row.preference &&
                                    (row.unavailablePreferences?.includes(prefKey) || (prefKey === 'pinned_model' && models.length === 0))
                                  return (
                                    <option key={prefKey} value={prefKey} disabled={unavailable}>
                                      {copy.matrix.preferences[prefKey]}
                                      {unavailable ? ` (${copy.matrix.notAvailable})` : ''}
                                    </option>
                                  )
                                })}
                              </select>

                              {draft.preference === 'pinned_model' ? (
                                <div className="space-y-1">
                                  <label htmlFor={pinnedSelectId} className="block text-xs font-medium text-ink-muted">
                                    {copy.matrix.pinnedModelLabelPrefix}
                                    <span className="sr-only">{taskCopy.name}</span>
                                  </label>
                                  <select
                                    id={pinnedSelectId}
                                    data-field="pinned-model"
                                    data-task={row.taskKey}
                                    value={draft.pinnedModelId}
                                    disabled={controlsDisabled}
                                    onChange={(event) =>
                                      updateDraft(row.taskKey, {
                                        pinnedModelId: event.target.value,
                                      })
                                    }
                                    className="ui-interactive block min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-xs text-ink disabled:cursor-not-allowed disabled:opacity-60"
                                  >
                                    {models.map((modelOption) => (
                                      <option key={modelOption.id} value={modelOption.id}>
                                        {modelOption.label}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : (
                                <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.matrix.preferenceHints[draft.preference]}</p>
                              )}
                              {row.modelNotice ? (
                                <p data-model-notice={row.modelNotice} className="type-caption text-danger [overflow-wrap:anywhere]">
                                  {copy.matrix.modelNotice[row.modelNotice]}
                                </p>
                              ) : null}
                            </div>
                          )}
                        </td>

                        <td className="min-w-0 px-3.5 py-3.5 max-md:block max-md:p-0">
                          {!budgetable ? (
                            <p data-testid={`budget-unavailable-${row.taskKey}`} className="type-caption text-ink-muted">
                              <span className="font-semibold md:sr-only">{copy.matrix.columns.monthlyCap}: </span>
                              {row.budgetSupported === false
                                ? copy.matrix.notAvailable
                                : snapshot.budgetsHidden
                                  ? copy.matrix.budgetsHidden
                                  : copy.matrix.walletNeeded}
                            </p>
                          ) : (
                            <div className="min-w-0 space-y-1.5">
                              <label htmlFor={capInputId} className="sr-only">
                                {copy.matrix.monthlyCapLabelPrefix}
                                {taskCopy.name}
                                {snapshot.currency ? ` (${snapshot.currency})` : ''}
                              </label>
                              <input
                                ref={(el) => {
                                  if (!el) return
                                  el.onblur = () => markCapTouched(row.taskKey)
                                }}
                                id={capInputId}
                                type="text"
                                inputMode="decimal"
                                autoComplete="off"
                                data-field="monthly-cap"
                                data-task={row.taskKey}
                                value={draft.monthlyCapInput}
                                disabled={controlsDisabled || snapshot.budgetsReadOnly}
                                aria-invalid={showCapError ? 'true' : undefined}
                                aria-describedby={showCapError ? `${capUsageId} ${capErrorId}` : capUsageId}
                                onChange={(event) =>
                                  updateDraft(row.taskKey, {
                                    monthlyCapInput: event.target.value,
                                  })
                                }
                                onBlur={() => markCapTouched(row.taskKey)}
                                className="ui-interactive block min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink aria-invalid:border-danger disabled:cursor-not-allowed disabled:opacity-60"
                              />

                              <div id={capUsageId} className="space-y-1 text-xs text-ink-muted">
                                <div className="flex flex-wrap items-center justify-between gap-1 font-mono">
                                  <span>
                                    {copy.matrix.usedOfCapPrefix} {money(row.usedThisMonthFen)} / {money(previewCapFen)}
                                  </span>
                                  <span>
                                    {usagePct}% {copy.matrix.usagePercentSuffix}
                                  </span>
                                </div>
                                <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-muted">
                                  <div
                                    aria-hidden="true"
                                    style={{ width: `${clampedBarPct}%` }}
                                    className={`h-full rounded-full transition-all motion-reduce:transition-none ${usageMeterBarClasses(row.routeState)}`}
                                  />
                                </div>
                              </div>

                              {showCapError && validationMessage ? (
                                <p id={capErrorId} role="alert" className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                                  {validationMessage}
                                </p>
                              ) : null}
                            </div>
                          )}
                        </td>

                        <td className="min-w-0 px-3.5 py-3.5 max-md:block max-md:p-0">
                          {!budgetable ? (
                            <p className="type-caption text-ink-muted max-md:hidden">—</p>
                          ) : (
                            <div className="min-w-0 space-y-1.5">
                              <label htmlFor={actionSelectId} className="sr-only">
                                {copy.matrix.overCapActionLabelPrefix}
                                {taskCopy.name}
                              </label>
                              <select
                                id={actionSelectId}
                                data-field="over-cap-action"
                                data-task={row.taskKey}
                                value={row.allowHardBlock ? draft.overCapAction : 'downgrade'}
                                disabled={controlsDisabled || snapshot.budgetsReadOnly || !row.allowHardBlock}
                                onChange={(event) =>
                                  updateDraft(row.taskKey, {
                                    overCapAction: event.target.value as AiOverCapAction,
                                  })
                                }
                                className="ui-interactive block min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink disabled:cursor-not-allowed disabled:opacity-60"
                              >
                                {supportedActions.map((actKey) => (
                                  <option key={actKey} value={actKey}>
                                    {copy.matrix.overCapActions[actKey]}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </section>

            {/* 底部保存与草稿重置操作栏 */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{isDirty ? copy.footer.dirtyHint : copy.footer.cleanHint}</p>
              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant="outline"
                  data-action="reset-draft"
                  disabled={!isDirty || controlsDisabled}
                  onClick={handleResetDraft}
                  className="min-h-11"
                >
                  {copy.footer.resetDraft}
                </Button>
                <Button
                  ref={saveTriggerRef}
                  type="button"
                  data-action="save-routes"
                  disabled={controlsDisabled || (serverDescribesSupport && !isDirty)}
                  aria-busy={saving ? 'true' : undefined}
                  onClick={handleSaveIntent}
                  className="min-h-11"
                >
                  {saving ? copy.footer.savingRoutes : copy.footer.saveRoutes}
                </Button>
              </div>
            </div>
          </section>
        </>
      ) : null}

      {/* 原生 <dialog> 高危超限硬拦截确认对话框（使用 showModal() + aria-labelledby，零冗余 role="dialog" 或 aria-modal） */}
      <dialog
        ref={confirmDialogRef}
        data-dialog="confirm-hard-block"
        aria-labelledby={confirmTitleId}
        aria-describedby={confirmDescId}
        className="m-auto w-[min(32rem,calc(100%-1.5rem))] max-w-full rounded-[var(--radius-card)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] open:flex open:flex-col"
      >
        <div className="flex max-h-[85dvh] flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div className="min-w-0 space-y-1">
              <h2 id={confirmTitleId} className="type-h2 text-ink">
                {copy.hardBlockDialog.title}
              </h2>
              <p id={confirmDescId} className="text-sm leading-5 text-ink-muted">
                {copy.hardBlockDialog.description}
              </p>
            </div>
            <button
              type="button"
              aria-label={copy.hardBlockDialog.closeLabel}
              disabled={saving}
              onClick={() => {
                if (!inFlightSaveRef.current) {
                  setConfirmDialogOpen(false)
                }
              }}
              className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink disabled:opacity-50"
            >
              <Icon name="x" size={16} />
            </button>
          </div>

          <div className="space-y-4 overflow-y-auto px-5 py-4">
            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <p className="text-xs font-medium text-ink-muted">{copy.hardBlockDialog.affectedTasksHeading}</p>
              <ul className="mt-2 space-y-1.5 text-sm font-medium text-ink">
                {newlyHardBlockedTasks.map((taskKey) => {
                  const draft = drafts.find((d) => d.taskKey === taskKey)
                  const parsed = draft ? parseCnyInputToFen(draft.monthlyCapInput, decimals) : null
                  const formattedCap = parsed?.ok ? money(parsed.fen) : ''
                  return (
                    <li key={taskKey} className="flex flex-wrap items-baseline justify-between gap-2">
                      <span>{copy.matrix.tasks[taskKey].name}</span>
                      <span className="font-mono text-xs text-ink-muted">{formattedCap}</span>
                    </li>
                  )
                })}
              </ul>
            </div>

            <ul className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft/60 p-3.5 text-sm leading-5 text-ink">
              <li>• {copy.hardBlockDialog.consequencePause}</li>
              <li>• {copy.hardBlockDialog.consequenceAlternative}</li>
            </ul>
          </div>

          <div className="flex flex-col-reverse gap-2 border-t border-line bg-canvas px-5 py-4 sm:flex-row sm:items-center sm:justify-end">
            <Button
              type="button"
              variant="outline"
              data-action="cancel-hard-block-save"
              disabled={saving}
              onClick={() => {
                if (!inFlightSaveRef.current) {
                  setConfirmDialogOpen(false)
                }
              }}
              className="min-h-11"
            >
              {copy.hardBlockDialog.cancel}
            </Button>
            <Button
              type="button"
              variant="danger"
              data-action="confirm-hard-block-save"
              disabled={saving}
              aria-busy={saving ? 'true' : undefined}
              onClick={() => void executePutSave()}
              className="min-h-11"
            >
              {saving ? copy.hardBlockDialog.confirming : copy.hardBlockDialog.confirm}
            </Button>
          </div>
        </div>
      </dialog>
    </div>
  )
}
