'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  applyConfirmedFactToSnapshot,
  buildFactSwipeDeckViewModel,
  type FactSwipeCardViewModel,
  type FactSwipePanelPhase,
  isValidFactUuid,
  parseConfirmFactSwipeResponse,
  parseMerchantFactsSwipeResponse,
  type RawMerchantFactSwipeItem,
  type RawMerchantFactsSwipeSnapshot,
} from './fact-swipe-model'
import { type FactSwipeConfirmError, FactSwipeReviewDeck } from './fact-swipe-review-deck'
import { LayoutParsePreviewCard } from './layout-parse-preview-card'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface OnboardingFactSwipeWorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
  /** keeps the skip marks of different workspaces apart in this browser */
  readonly workspaceId?: string
  /** names of the known attribute keys */
  readonly specNames?: Readonly<Record<string, string>>
}

function readFlaggedIds(key: string): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(key) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

export function OnboardingFactSwipeWorkbench({ locale, workspaceId = '', specNames = {} }: OnboardingFactSwipeWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const [phase, setPhase] = useState<FactSwipePanelPhase>('loading')
  const [snapshot, setSnapshot] = useState<RawMerchantFactsSwipeSnapshot | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  // fact ids, not FACT-01 refs: a ref is only the position in the list
  const flaggedKey = `fact-review-flagged:${workspaceId}`
  const [flaggedIds, setFlaggedIds] = useState<ReadonlySet<string>>(() => new Set())
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [statusAnnouncement, setStatusAnnouncement] = useState<string | null>(null)
  const [confirmError, setConfirmError] = useState<FactSwipeConfirmError | null>(null)

  const [forbidden, setForbidden] = useState(false)

  const loadAbortRef = useRef<AbortController | null>(null)
  const confirmAbortRef = useRef<AbortController | null>(null)
  const loadSeqRef = useRef(0)

  const loadFacts = useCallback(async () => {
    loadAbortRef.current?.abort()
    const controller = new AbortController()
    loadAbortRef.current = controller
    const seq = ++loadSeqRef.current

    setPhase('loading')
    setConfirmError(null)
    setStatusAnnouncement(null)

    try {
      const res = await fetch('/api/merchant/facts', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      })
      if (controller.signal.aborted || seq !== loadSeqRef.current) return
      setForbidden(res.status === 403)
      if (!res.ok) {
        setPhase('error')
        setSnapshot(null)
        return
      }
      const parsed = parseMerchantFactsSwipeResponse(await res.json().catch(() => null))
      if (controller.signal.aborted || seq !== loadSeqRef.current) return
      if (!parsed) {
        setPhase('error')
        setSnapshot(null)
        return
      }
      setSnapshot(parsed)
      setActiveIndex(0)
      setPhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === loadSeqRef.current) {
        setPhase('error')
        setSnapshot(null)
      }
    }
  }, [])

  useEffect(() => {
    setFlaggedIds(readFlaggedIds(flaggedKey))
  }, [flaggedKey])

  useEffect(() => {
    void loadFacts()
    return () => {
      loadAbortRef.current?.abort()
      confirmAbortRef.current?.abort()
    }
  }, [loadFacts])

  const deckModel = useMemo(() => (snapshot ? buildFactSwipeDeckViewModel(snapshot) : null), [snapshot])
  const pendingCards = deckModel?.pendingCards ?? []
  // only facts still waiting for a decision count as flagged
  const flaggedRefs: ReadonlySet<string> = new Set(pendingCards.filter((c) => flaggedIds.has(c.factId)).map((c) => c.displayRef))

  async function handleConfirmCard(card: FactSwipeCardViewModel) {
    if (confirmBusy || !isValidFactUuid(card.factId)) return

    // Access/evidence 硬门禁：按钮、右滑手势与 ArrowRight 均不可绕过
    if (card.isConfirmBlockedByEvidence) {
      setStatusAnnouncement(null)
      setConfirmError({ displayRef: card.displayRef, reason: 'evidence_blocked' })
      return
    }

    confirmAbortRef.current?.abort()
    const controller = new AbortController()
    confirmAbortRef.current = controller

    setConfirmBusy(true)
    setConfirmError(null)
    setStatusAnnouncement(null)

    try {
      const res = await fetch(`/api/merchant/facts/${encodeURIComponent(card.factId)}/confirm`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: controller.signal,
      })

      if (controller.signal.aborted) return

      if (res.status === 409) {
        setConfirmError({ displayRef: card.displayRef, reason: 'conflict' })
        return
      }
      if (res.status === 401) {
        setConfirmError({ displayRef: card.displayRef, reason: 'login' })
        return
      }
      if (res.status === 403) {
        setConfirmError({ displayRef: card.displayRef, reason: 'forbidden' })
        return
      }
      if (!res.ok) {
        setConfirmError({ displayRef: card.displayRef, reason: 'failed' })
        return
      }

      const confirmedFact = parseConfirmFactSwipeResponse(await res.json().catch(() => null))
      if (controller.signal.aborted) return
      if (!confirmedFact) {
        setConfirmError({ displayRef: card.displayRef, reason: 'failed' })
        return
      }

      const nextPendingLength = Math.max(0, pendingCards.length - 1)
      setSnapshot((prev) => (prev ? applyConfirmedFactToSnapshot(prev, confirmedFact) : prev))
      setActiveIndex((prev) => Math.min(prev, Math.max(0, nextPendingLength - 1)))
      setStatusAnnouncement(copy.deck.liveAnnouncements.confirmed)
    } catch {
      if (!controller.signal.aborted) {
        setConfirmError({ displayRef: card.displayRef, reason: 'failed' })
      }
    } finally {
      if (!controller.signal.aborted) {
        setConfirmBusy(false)
      }
    }
  }

  /** Edit and reject: the list changes only after the server stored the change. */
  async function changeCard(card: FactSwipeCardViewModel, url: string, init: RequestInit, change: Partial<RawMerchantFactSwipeItem>, done: string) {
    if (confirmBusy || !isValidFactUuid(card.factId)) return false
    setConfirmBusy(true)
    setConfirmError(null)
    setStatusAnnouncement(null)
    const fail = (reason: FactSwipeConfirmError['reason']) => {
      setConfirmError({ displayRef: card.displayRef, reason })
      return false
    }
    try {
      const res = await fetch(url, { mode: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, ...init })
      if (res.status === 401) return fail('login')
      if (res.status === 403) return fail('forbidden')
      if (res.status === 400) return fail('invalid_value')
      if (res.status === 409) return fail('locked_value')
      if (!res.ok) return fail('change_failed')
      const body = (await res.json().catch(() => null)) as { valueDisplay?: string; editableText?: string | null } | null
      const patch = body?.valueDisplay === undefined ? change : { ...change, valueDisplay: body.valueDisplay, editableText: body.editableText }
      setSnapshot((prev) => (prev ? { ...prev, items: prev.items.map((item) => (item.id === card.factId ? { ...item, ...patch } : item)) } : prev))
      setStatusAnnouncement(done)
      return true
    } catch {
      return fail('change_failed')
    } finally {
      setConfirmBusy(false)
    }
  }

  function handleSkipCard(card: FactSwipeCardViewModel) {
    if (confirmBusy || pendingCards.length === 0) return
    setConfirmError(null)
    const nextFlagged = new Set(flaggedIds).add(card.factId)
    setFlaggedIds(nextFlagged)
    try {
      window.localStorage.setItem(flaggedKey, JSON.stringify([...nextFlagged]))
    } catch {
      // storage blocked or full: the mark stays for this visit only
    }
    setActiveIndex((prev) => (prev + 1 < pendingCards.length ? prev + 1 : 0))
    setStatusAnnouncement(copy.deck.liveAnnouncements.skipped)
  }

  function handlePreviousCard() {
    if (confirmBusy) return
    setConfirmError(null)
    setActiveIndex((prev) => Math.max(0, prev - 1))
  }

  return (
    <div data-onboarding-fact-swipe="" className="mt-5 max-w-6xl space-y-5">
      <LayoutParsePreviewCard copy={copy} phase={phase} deckModel={deckModel} onRetryLoad={() => void loadFacts()} />

      <FactSwipeReviewDeck
        copy={copy}
        specNames={specNames}
        phase={phase}
        pendingCards={pendingCards}
        totalExtractedCount={deckModel?.summary.totalExtractedCount ?? 0}
        confirmedCount={deckModel?.summary.confirmedCount ?? 0}
        activeIndex={activeIndex}
        flaggedRefs={flaggedRefs}
        confirmBusy={confirmBusy}
        statusAnnouncement={statusAnnouncement}
        confirmError={confirmError}
        onConfirmCard={(card) => void handleConfirmCard(card)}
        onSkipCard={handleSkipCard}
        onPreviousCard={handlePreviousCard}
        forbidden={forbidden}
        onRejectCard={(card) =>
          void changeCard(
            card,
            `/api/merchant/facts/${encodeURIComponent(card.factId)}/reject`,
            { method: 'POST', body: JSON.stringify({}) },
            { status: 'REJECTED', effectiveStatus: 'rejected' },
            copy.deck.liveAnnouncements.rejected,
          )
        }
        onEditCard={(card, valueText) =>
          changeCard(
            card,
            `/api/merchant/facts/${encodeURIComponent(card.factId)}`,
            { method: 'PATCH', body: JSON.stringify({ valueText }) },
            {},
            copy.deck.liveAnnouncements.edited,
          )
        }
        onRetryLoad={() => void loadFacts()}
      />

      <footer className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/onboarding">{copy.nav.backToWizard}</Link>
        </Button>
        <Button asChild variant="default" className="min-h-11">
          <Link href="/onboarding/plan-estimate">{copy.nav.continueToEstimate}</Link>
        </Button>
      </footer>
    </div>
  )
}
