'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { TextPrice } from '@/server/onboarding-text-price'
import { type FactConfirmErrorState, FactRiskReviewPanel } from './fact-risk-review-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildWizardSummaryViewModel,
  canProceedPastFactGate,
  computeStandardRateEstimate,
  groupCandidateFactsByRisk,
  type IndustryPackChoice,
  isValidFactUuid,
  type OnboardingThemeKey,
  type PanelPhase,
  parseConfirmFactResponse,
  parseIndustryPacksResponse,
  parseMerchantFactsResponse,
  parseOnboardingMarketsResponse,
  parseOnboardingSessionResponse,
  type RawMerchantFactItem,
  type RawOnboardingMarketsSession,
  type RawOnboardingSession,
  type SafeCandidateFactItem,
} from './plan-estimate-model'
import { SitePlanEstimatorCard } from './site-plan-estimator-card'
import { WizardSummaryStrip } from './wizard-summary-strip'

export interface OnboardingPlanEstimateWorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
  readonly initialTheme: OnboardingThemeKey | null
  readonly price?: TextPrice | null
}

interface SummaryState {
  readonly phase: PanelPhase
  readonly session: RawOnboardingSession | null
  readonly marketsSession: RawOnboardingMarketsSession | null
}

interface EstimatorState {
  readonly phase: PanelPhase
  readonly packs: readonly IndustryPackChoice[]
}

interface FactsState {
  readonly phase: PanelPhase
  readonly items: readonly RawMerchantFactItem[]
}

export function OnboardingPlanEstimateWorkbench({ locale, initialTheme, price }: OnboardingPlanEstimateWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const router = useRouter()
  const gateStatusId = useId()

  const [selectedTheme, setSelectedTheme] = useState<OnboardingThemeKey | null>(initialTheme)
  const [themeSaveFailed, setThemeSaveFailed] = useState(false)
  const [summaryState, setSummaryState] = useState<SummaryState>({ phase: 'loading', session: null, marketsSession: null })
  const [estimatorState, setEstimatorState] = useState<EstimatorState>({ phase: 'loading', packs: [] })
  const [factsState, setFactsState] = useState<FactsState>({ phase: 'loading', items: [] })
  const [initialHighRiskTotal, setInitialHighRiskTotal] = useState(0)

  const [confirmingDisplayRef, setConfirmingDisplayRef] = useState<string | null>(null)
  const [confirmSuccessNotice, setConfirmSuccessNotice] = useState<string | null>(null)
  const [confirmError, setConfirmError] = useState<FactConfirmErrorState | null>(null)

  const summaryAbortRef = useRef<AbortController | null>(null)
  const estimatorAbortRef = useRef<AbortController | null>(null)
  const factsAbortRef = useRef<AbortController | null>(null)
  const confirmAbortRef = useRef<AbortController | null>(null)

  const summarySeqRef = useRef(0)
  const estimatorSeqRef = useRef(0)
  const factsSeqRef = useRef(0)

  const loadSummary = useCallback(async () => {
    summaryAbortRef.current?.abort()
    const controller = new AbortController()
    summaryAbortRef.current = controller
    const seq = ++summarySeqRef.current
    setSummaryState((prev) => ({ ...prev, phase: 'loading' }))

    try {
      const [sessionOutcome, marketsOutcome] = await Promise.allSettled([
        fetch('/api/onboarding/session', {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch('/api/onboarding/markets', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
      ])

      if (controller.signal.aborted || seq !== summarySeqRef.current) return

      if (sessionOutcome.status !== 'fulfilled' || !sessionOutcome.value.ok) {
        setSummaryState({ phase: 'error', session: null, marketsSession: null })
        return
      }

      const parsedSession = parseOnboardingSessionResponse(await sessionOutcome.value.json().catch(() => null))
      if (controller.signal.aborted || seq !== summarySeqRef.current) return
      if (!parsedSession) {
        setSummaryState({ phase: 'error', session: null, marketsSession: null })
        return
      }

      let parsedMarketsSession: RawOnboardingMarketsSession | null = null
      if (marketsOutcome.status === 'fulfilled' && marketsOutcome.value.ok) {
        const marketsPayload = parseOnboardingMarketsResponse(await marketsOutcome.value.json().catch(() => null))
        parsedMarketsSession = marketsPayload?.session ?? null
      }
      if (controller.signal.aborted || seq !== summarySeqRef.current) return

      setSummaryState({
        phase: 'ready',
        session: parsedSession,
        marketsSession: parsedMarketsSession,
      })
    } catch {
      if (!controller.signal.aborted && seq === summarySeqRef.current) {
        setSummaryState({ phase: 'error', session: null, marketsSession: null })
      }
    }
  }, [])

  const loadEstimatorPacks = useCallback(async () => {
    estimatorAbortRef.current?.abort()
    const controller = new AbortController()
    estimatorAbortRef.current = controller
    const seq = ++estimatorSeqRef.current
    setEstimatorState((prev) => ({ ...prev, phase: 'loading' }))

    try {
      const res = await fetch('/api/merchant/industry-packs', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== estimatorSeqRef.current) return
      if (!res.ok) {
        setEstimatorState({ phase: 'error', packs: [] })
        return
      }
      const parsed = parseIndustryPacksResponse(await res.json().catch(() => null))
      if (controller.signal.aborted || seq !== estimatorSeqRef.current) return
      if (!parsed) {
        setEstimatorState({ phase: 'error', packs: [] })
        return
      }
      setEstimatorState({ phase: 'ready', packs: parsed.packs })
    } catch {
      if (!controller.signal.aborted && seq === estimatorSeqRef.current) {
        setEstimatorState({ phase: 'error', packs: [] })
      }
    }
  }, [])

  const loadFacts = useCallback(async () => {
    factsAbortRef.current?.abort()
    const controller = new AbortController()
    factsAbortRef.current = controller
    const seq = ++factsSeqRef.current
    setFactsState((prev) => ({ ...prev, phase: 'loading' }))
    setConfirmError(null)
    setConfirmSuccessNotice(null)

    try {
      const res = await fetch('/api/merchant/facts', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== factsSeqRef.current) return
      if (!res.ok) {
        setFactsState({ phase: 'error', items: [] })
        return
      }
      const parsed = parseMerchantFactsResponse(await res.json().catch(() => null))
      if (controller.signal.aborted || seq !== factsSeqRef.current) return
      if (!parsed) {
        setFactsState({ phase: 'error', items: [] })
        return
      }
      const initialGrouped = groupCandidateFactsByRisk(parsed.items)
      setInitialHighRiskTotal(initialGrouped.pendingHighRiskCount)
      setFactsState({ phase: 'ready', items: parsed.items })
    } catch {
      if (!controller.signal.aborted && seq === factsSeqRef.current) {
        setFactsState({ phase: 'error', items: [] })
      }
    }
  }, [])

  useEffect(() => {
    void loadSummary()
    void loadEstimatorPacks()
    void loadFacts()
    return () => {
      summaryAbortRef.current?.abort()
      estimatorAbortRef.current?.abort()
      factsAbortRef.current?.abort()
      confirmAbortRef.current?.abort()
    }
  }, [loadSummary, loadEstimatorPacks, loadFacts])

  async function handleConfirmFact(fact: SafeCandidateFactItem) {
    if (confirmingDisplayRef !== null || !isValidFactUuid(fact.id)) return

    confirmAbortRef.current?.abort()
    const controller = new AbortController()
    confirmAbortRef.current = controller

    setConfirmingDisplayRef(fact.displayRef)
    setConfirmError(null)
    setConfirmSuccessNotice(null)

    try {
      const res = await fetch(`/api/merchant/facts/${encodeURIComponent(fact.id)}/confirm`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: controller.signal,
      })

      if (controller.signal.aborted) return

      if (res.status === 409) {
        setConfirmError({ displayRef: fact.displayRef, reason: 'conflict' })
        return
      }
      if (res.status === 401) {
        setConfirmError({ displayRef: fact.displayRef, reason: 'login' })
        return
      }
      if (res.status === 403) {
        setConfirmError({ displayRef: fact.displayRef, reason: 'forbidden' })
        return
      }
      if (!res.ok) {
        setConfirmError({ displayRef: fact.displayRef, reason: 'failed' })
        return
      }

      const confirmedFact = parseConfirmFactResponse(await res.json().catch(() => null))
      if (controller.signal.aborted) return
      if (!confirmedFact) {
        setConfirmError({ displayRef: fact.displayRef, reason: 'failed' })
        return
      }

      setFactsState((prev) => ({
        phase: 'ready',
        items: prev.items.map((item) => (item.id === confirmedFact.id ? confirmedFact : item)),
      }))
      setConfirmSuccessNotice(copy.facts.confirmedFeedback)
    } catch {
      if (!controller.signal.aborted) {
        setConfirmError({ displayRef: fact.displayRef, reason: 'failed' })
      }
    } finally {
      if (confirmAbortRef.current === controller) {
        confirmAbortRef.current = null
      }
      setConfirmingDisplayRef(null)
    }
  }

  const summaryViewModel = useMemo(() => {
    if (summaryState.phase !== 'ready' || !summaryState.session) return null
    return buildWizardSummaryViewModel({
      session: summaryState.session,
      marketsSession: summaryState.marketsSession,
      packs: estimatorState.packs,
      locale,
    })
  }, [summaryState, estimatorState.packs, locale])

  const groupedFacts = useMemo(() => groupCandidateFactsByRisk(factsState.items), [factsState.items])

  const estimateSummary = useMemo(
    () =>
      computeStandardRateEstimate({
        localeCount: summaryViewModel?.siteLocales.length ?? 1,
        confirmedFactCount: groupedFacts.confirmedCount,
        pendingFactCount: groupedFacts.pendingHighRiskCount + groupedFacts.pendingStandardRiskCount + groupedFacts.pendingEvidence.length,
      }),
    [summaryViewModel?.siteLocales.length, groupedFacts],
  )

  const canProceed = canProceedPastFactGate({
    factsPhase: factsState.phase,
    pendingHighRiskCount: groupedFacts.pendingHighRiskCount,
  })

  function handleSelectTheme(nextTheme: OnboardingThemeKey) {
    setSelectedTheme(nextTheme)
    if (typeof window !== 'undefined') {
      const nextUrl = new URL(window.location.href)
      nextUrl.searchParams.set('theme', nextTheme)
      window.history.replaceState(null, '', `${nextUrl.pathname}${nextUrl.search}`)
    }
    void saveTheme(nextTheme)
  }

  async function saveTheme(theme: OnboardingThemeKey) {
    setThemeSaveFailed(false)
    const res = await fetch('/api/onboarding/wizard', {
      method: 'POST',
      mode: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ theme }),
    }).catch(() => null)
    if (!res?.ok) setThemeSaveFailed(true)
  }

  function handleProceed() {
    if (!canProceed) return
    router.push('/editor')
  }

  const gateMessage =
    factsState.phase === 'loading'
      ? copy.footer.gateLockedLoading
      : factsState.phase === 'error'
        ? copy.footer.gateLockedError
        : groupedFacts.pendingHighRiskCount > 0
          ? `${copy.footer.gateLockedPendingPrefix}${groupedFacts.pendingHighRiskCount}${copy.footer.gateLockedPendingSuffix}`
          : groupedFacts.pendingEvidence.length > 0
            ? copy.footer.gateUnlockedEvidencePending.replace('{count}', String(groupedFacts.pendingEvidence.length))
            : copy.footer.gateUnlocked

  return (
    <div data-onboarding-plan-estimate="" className="mt-5 max-w-6xl space-y-6">
      <WizardSummaryStrip
        copy={copy}
        phase={summaryState.phase}
        summary={summaryViewModel}
        selectedTheme={selectedTheme}
        onSelectTheme={handleSelectTheme}
        onRetry={() => void loadSummary()}
      />

      {themeSaveFailed ? (
        <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger">
          {copy.themeSaveFailed}
        </p>
      ) : null}

      <SitePlanEstimatorCard
        copy={copy}
        phase={estimatorState.phase}
        estimate={estimateSummary}
        priceVersion={price?.version ?? null}
        onRetry={() => void loadEstimatorPacks()}
      />

      <FactRiskReviewPanel
        locale={locale}
        copy={copy}
        phase={factsState.phase}
        grouped={groupedFacts}
        initialHighRiskTotal={initialHighRiskTotal}
        confirmingDisplayRef={confirmingDisplayRef}
        confirmSuccessNotice={confirmSuccessNotice}
        confirmError={confirmError}
        onConfirmFact={(fact) => void handleConfirmFact(fact)}
        onRetryLoad={() => void loadFacts()}
      />

      <footer className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <p id={gateStatusId} role="status" className={`min-w-0 flex-1 text-sm ${canProceed ? 'font-medium text-ok' : 'text-ink-muted'}`}>
          {gateMessage}
        </p>

        <div className="flex flex-wrap items-center gap-3">
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/onboarding">{copy.footer.backOnboarding}</Link>
          </Button>
          <Button
            type="button"
            data-plan-estimate-action="proceed"
            disabled={!canProceed}
            aria-describedby={gateStatusId}
            className="min-h-11"
            onClick={handleProceed}
          >
            {copy.footer.proceedCta}
          </Button>
        </div>
      </footer>
    </div>
  )
}
