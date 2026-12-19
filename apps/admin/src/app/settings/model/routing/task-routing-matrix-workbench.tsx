'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useLocale } from 'next-intl'
import { useState } from 'react'
import { Icon } from '@/components/icons'
import { LocalDemoNotice } from '@/components/local-demo-notice'
import { Button } from '@/components/ui/button'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { TaskRouteCard, type UnconfirmedSaveErrorKind } from './task-route-card'
import {
  ACTIVE_PRICE_SCHEDULE_VERSION,
  buildTaskRouteCardViewModel,
  evaluateCandidateState,
  getTaskMatrixSpec,
  ROUTING_TASK_KEYS,
  type RoutingCardState,
  type RoutingTaskKey,
  type SavedRouteReceipt,
  validateTaskRoutePutResponse,
} from './task-routing-matrix-model'

export interface TaskRoutingMatrixWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly domesticConsentActive?: boolean
  readonly restrictedVendorEligible?: boolean
  readonly liveGatewayConnected?: boolean
}

export interface TaskRoutingPageContentProps {
  readonly initialLocale: EnabledAdminLocale
  readonly scopeKey: string
  readonly unprovisionedDemo: boolean
}

interface TaskInteractiveEntry {
  readonly state: RoutingCardState
  readonly currentEndpointKey: string
  readonly candidateEndpointKey: string
  readonly savedReceipt: SavedRouteReceipt | null
  readonly saving: boolean
  readonly unconfirmedSaveError: UnconfirmedSaveErrorKind | null
}

function createInitialTaskStates(): Record<RoutingTaskKey, TaskInteractiveEntry> {
  const entries = {} as Record<RoutingTaskKey, TaskInteractiveEntry>
  for (const task of ROUTING_TASK_KEYS) {
    const spec = getTaskMatrixSpec(task)
    entries[task] = {
      state: 'R',
      currentEndpointKey: spec.defaultCurrentKey,
      candidateEndpointKey: spec.defaultEditCandidateKey,
      savedReceipt: null,
      saving: false,
      unconfirmedSaveError: null,
    }
  }
  return entries
}

export function TaskRoutingPageContent({ initialLocale, scopeKey, unprovisionedDemo }: TaskRoutingPageContentProps) {
  const contextLocale = useLocale()
  const locale: EnabledAdminLocale = contextLocale === 'en' ? 'en' : contextLocale === 'zh-CN' ? 'zh-CN' : initialLocale
  const copy = locale === 'en' ? enMessages : zhMessages

  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/settings/model" data-action-link="true" data-testid="back-to-model-overview">
              {copy.backToModelOverview}
            </Link>
          </Button>
        </div>
      </header>

      {unprovisionedDemo ? <LocalDemoNotice locale={locale} /> : <TaskRoutingMatrixWorkbench key={`${scopeKey}:${locale}`} locale={locale} />}
    </div>
  )
}

export function TaskRoutingMatrixWorkbench({
  locale,
  domesticConsentActive = false,
  restrictedVendorEligible = false,
  liveGatewayConnected = false,
}: TaskRoutingMatrixWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const [cards, setCards] = useState<Record<RoutingTaskKey, TaskInteractiveEntry>>(createInitialTaskStates)

  function handleEnterEdit(task: RoutingTaskKey) {
    const spec = getTaskMatrixSpec(task)
    setCards((prev) => {
      const current = prev[task]
      const defaultCandidate = current.currentEndpointKey === spec.defaultEditCandidateKey ? spec.defaultCurrentKey : spec.defaultEditCandidateKey
      const evaluated = evaluateCandidateState({
        task,
        candidateEndpointKey: defaultCandidate,
        domesticConsentActive,
        restrictedVendorEligible,
      })
      return {
        ...prev,
        [task]: {
          ...current,
          state: evaluated.state,
          candidateEndpointKey: defaultCandidate,
          unconfirmedSaveError: null,
        },
      }
    })
  }

  function handleSelectCandidate(task: RoutingTaskKey, endpointKey: string) {
    const evaluated = evaluateCandidateState({
      task,
      candidateEndpointKey: endpointKey,
      domesticConsentActive,
      restrictedVendorEligible,
    })
    setCards((prev) => ({
      ...prev,
      [task]: {
        ...prev[task],
        state: evaluated.state,
        candidateEndpointKey: endpointKey,
        unconfirmedSaveError: null,
      },
    }))
  }

  function handleCancelEdit(task: RoutingTaskKey) {
    const spec = getTaskMatrixSpec(task)
    setCards((prev) => ({
      ...prev,
      [task]: {
        ...prev[task],
        state: 'R',
        candidateEndpointKey: spec.defaultEditCandidateKey,
        saving: false,
        unconfirmedSaveError: null,
      },
    }))
  }

  async function handleSave(task: RoutingTaskKey, candidateEndpointKey: string) {
    const entryBeforeSave = cards[task]
    if (entryBeforeSave.saving || entryBeforeSave.state !== 'EDIT') return

    setCards((prev) => ({
      ...prev,
      [task]: {
        ...prev[task],
        saving: true,
        unconfirmedSaveError: null,
      },
    }))

    try {
      const response = await fetch(`/api/model-routing/tasks/${encodeURIComponent(task)}`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          task,
          primaryEndpointKey: candidateEndpointKey,
          previousEndpointKey: entryBeforeSave.currentEndpointKey,
          scheduleVersion: ACTIVE_PRICE_SCHEDULE_VERSION,
        }),
      })

      if (!response.ok) {
        setCards((prev) => ({
          ...prev,
          [task]: {
            ...prev[task],
            state: 'EDIT',
            candidateEndpointKey,
            saving: false,
            unconfirmedSaveError: 'GATEWAY_UNAVAILABLE',
          },
        }))
        return
      }

      let payload: unknown = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }

      const verified = validateTaskRoutePutResponse(task, payload)
      if (!verified.ok) {
        setCards((prev) => ({
          ...prev,
          [task]: {
            ...prev[task],
            state: 'EDIT',
            candidateEndpointKey,
            saving: false,
            unconfirmedSaveError: 'UNCONFIRMED_PAYLOAD',
          },
        }))
        return
      }

      const previousView = buildTaskRouteCardViewModel({
        task,
        state: 'R',
        currentEndpointKey: entryBeforeSave.currentEndpointKey,
      })

      setCards((prev) => ({
        ...prev,
        [task]: {
          state: 'OK',
          currentEndpointKey: verified.confirmedEndpointKey,
          candidateEndpointKey: verified.confirmedEndpointKey,
          savedReceipt: {
            previousEndpointKey: previousView.currentEndpointKey,
            previousModelLabel: previousView.currentModelLabel,
            confirmedEndpointKey: verified.confirmedEndpointKey,
            confirmedModelLabel: verified.confirmedModelLabel,
            receiptRef: verified.receiptRef,
            confirmedAt: verified.confirmedAt,
          },
          saving: false,
          unconfirmedSaveError: null,
        },
      }))
    } catch {
      setCards((prev) => ({
        ...prev,
        [task]: {
          ...prev[task],
          state: 'EDIT',
          candidateEndpointKey,
          saving: false,
          unconfirmedSaveError: 'NETWORK_ERROR',
        },
      }))
    }
  }

  return (
    <div className="min-w-0 space-y-6">
      {!liveGatewayConnected ? (
        <div
          role="note"
          data-testid="routing-gateway-note"
          className="flex items-start gap-3 rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4"
        >
          <span aria-hidden="true" className="mt-0.5 shrink-0 text-info">
            <Icon name="clock" size={18} />
          </span>
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full border border-info/30 bg-surface px-2.5 py-0.5 text-xs font-medium text-info">
                {copy.gatewayNote.badge}
              </span>
              <p className="type-body-strong text-ink">{copy.gatewayNote.title}</p>
            </div>
            <p className="type-body text-ink-muted">{copy.gatewayNote.description}</p>
          </div>
        </div>
      ) : null}

      <section aria-labelledby="routing-matrix-cards-heading" className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <h2 id="routing-matrix-cards-heading" className="type-h2 text-ink">
              {copy.matrixHeader.sectionTitle}
            </h2>
            <p className="type-body text-ink-muted">{copy.matrixHeader.sectionSubtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 py-2 font-mono text-xs font-medium text-ink">
              {`${copy.matrixHeader.scheduleLabel}: ${ACTIVE_PRICE_SCHEDULE_VERSION}`}
            </span>
            <Button asChild variant="outline" className="ui-press-outline min-h-11">
              <Link href="/wallet" data-action-link="true" data-testid="jump-to-wallet-budgets">
                {copy.jumpToWalletBudgets}
              </Link>
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4">
          {ROUTING_TASK_KEYS.map((task) => {
            const item = cards[task]
            return (
              <TaskRouteCard
                key={task}
                locale={locale}
                task={task}
                state={item.state}
                currentEndpointKey={item.currentEndpointKey}
                candidateEndpointKey={item.candidateEndpointKey}
                domesticConsentActive={domesticConsentActive}
                restrictedVendorEligible={restrictedVendorEligible}
                savedReceipt={item.savedReceipt}
                saving={item.saving}
                unconfirmedSaveError={item.unconfirmedSaveError}
                onEnterEdit={handleEnterEdit}
                onSelectCandidate={handleSelectCandidate}
                onCancelEdit={handleCancelEdit}
                onSave={handleSave}
              />
            )
          })}
        </div>
      </section>
    </div>
  )
}
