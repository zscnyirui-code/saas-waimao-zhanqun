'use client'

import Link from 'next/link'
import { type KeyboardEvent, type PointerEvent, type TouchEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { evidenceHref } from '@/lib/fact-evidence-rule'
import { evaluateHorizontalSwipe, type FactSwipeCardViewModel, type FactSwipePanelPhase } from './fact-swipe-model'
import type enMessages from './messages.en.json'

type Messages = typeof enMessages

export type FactConfirmErrorReason = 'evidence_blocked' | 'conflict' | 'forbidden' | 'login' | 'failed' | 'invalid_value' | 'locked_value' | 'change_failed'

export interface FactSwipeConfirmError {
  readonly displayRef: string
  readonly reason: FactConfirmErrorReason
}

export interface FactSwipeReviewDeckProps {
  readonly copy: Messages
  /** names of the known attribute keys */
  readonly specNames?: Readonly<Record<string, string>>
  readonly phase: FactSwipePanelPhase
  readonly pendingCards: readonly FactSwipeCardViewModel[]
  readonly totalExtractedCount: number
  readonly confirmedCount: number
  readonly activeIndex: number
  readonly flaggedRefs: ReadonlySet<string>
  readonly confirmBusy: boolean
  readonly statusAnnouncement: string | null
  readonly confirmError: FactSwipeConfirmError | null
  readonly onConfirmCard: (card: FactSwipeCardViewModel) => void
  readonly onSkipCard: (card: FactSwipeCardViewModel) => void
  readonly onPreviousCard: () => void
  readonly onRetryLoad: () => void
  /** the role may not read the ledger */
  readonly forbidden: boolean
  readonly onRejectCard: (card: FactSwipeCardViewModel) => void
  readonly onEditCard: (card: FactSwipeCardViewModel, valueText: string) => Promise<boolean>
}

interface GestureState {
  active: boolean
  startX: number
  startY: number
  lastX: number
  lastY: number
}

function isInteractiveChild(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('button, a, input'))
}

export function FactSwipeReviewDeck({
  copy,
  phase,
  pendingCards,
  totalExtractedCount,
  confirmedCount,
  activeIndex,
  flaggedRefs,
  confirmBusy,
  statusAnnouncement,
  confirmError,
  onConfirmCard,
  onSkipCard,
  onPreviousCard,
  onRetryLoad,
  onRejectCard,
  onEditCard,
  forbidden,
  specNames = {},
}: FactSwipeReviewDeckProps) {
  // which card has its edit field or reject question open
  const [open, setOpen] = useState<{ ref: string; mode: 'edit' | 'reject' } | null>(null)
  const [draftValue, setDraftValue] = useState('')
  const editInputId = useId()
  const deckHeadingId = useId()
  const cardTitleId = useId()
  const shortcutHintId = useId()
  const d = copy.deck

  const gestureRef = useRef<GestureState>({
    active: false,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
  })
  const [dragDeltaX, setDragDeltaX] = useState(0)

  const safeIndex = pendingCards.length > 0 ? Math.min(Math.max(0, activeIndex), pendingCards.length - 1) : 0
  const activeCard = pendingCards[safeIndex] ?? null

  function resolveLocalizedAttributeLabel(card: FactSwipeCardViewModel): string {
    const table = copy.attributeLabels as Record<string, string | undefined>
    return table[card.attributeKey] ?? specNames[card.attributeKey] ?? card.fallbackAttributeLabel
  }

  function resetGesture() {
    gestureRef.current.active = false
    setDragDeltaX(0)
  }

  function commitSwipe(card: FactSwipeCardViewModel, startX: number, startY: number, endX: number, endY: number) {
    const decision = evaluateHorizontalSwipe({ startX, startY, endX, endY })
    if (decision === 'confirm') {
      onConfirmCard(card)
    } else if (decision === 'skip') {
      onSkipCard(card)
    }
  }

  function handlePointerDown(event: PointerEvent<HTMLElement>) {
    if (confirmBusy || !activeCard || isInteractiveChild(event.target)) return
    if (typeof event.button === 'number' && event.button !== 0) return
    gestureRef.current = {
      active: true,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
    }
    setDragDeltaX(0)
  }

  function handlePointerMove(event: PointerEvent<HTMLElement>) {
    if (!gestureRef.current.active) return
    gestureRef.current.lastX = event.clientX
    gestureRef.current.lastY = event.clientY
    const dx = Math.max(-120, Math.min(120, event.clientX - gestureRef.current.startX))
    setDragDeltaX(dx)
  }

  function handlePointerUp(event: PointerEvent<HTMLElement>) {
    if (!gestureRef.current.active || !activeCard) return
    const { startX, startY } = gestureRef.current
    const endX = event.clientX
    const endY = event.clientY
    resetGesture()
    commitSwipe(activeCard, startX, startY, endX, endY)
  }

  function handleTouchStart(event: TouchEvent<HTMLElement>) {
    if (confirmBusy || !activeCard || isInteractiveChild(event.target)) return
    const touch = event.touches[0]
    if (!touch) return
    gestureRef.current = {
      active: true,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
    }
    setDragDeltaX(0)
  }

  function handleTouchMove(event: TouchEvent<HTMLElement>) {
    if (!gestureRef.current.active) return
    const touch = event.touches[0]
    if (!touch) return
    gestureRef.current.lastX = touch.clientX
    gestureRef.current.lastY = touch.clientY
    const dx = Math.max(-120, Math.min(120, touch.clientX - gestureRef.current.startX))
    setDragDeltaX(dx)
  }

  function handleTouchEnd(event: TouchEvent<HTMLElement>) {
    if (!gestureRef.current.active || !activeCard) return
    const { startX, startY, lastX, lastY } = gestureRef.current
    const changed = event.changedTouches[0]
    const endX = changed ? changed.clientX : lastX
    const endY = changed ? changed.clientY : lastY
    resetGesture()
    commitSwipe(activeCard, startX, startY, endX, endY)
  }

  function handleDeckKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.defaultPrevented || confirmBusy || !activeCard) return
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.target instanceof HTMLInputElement) return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      onConfirmCard(activeCard)
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      onSkipCard(activeCard)
    }
  }

  return (
    <section
      data-fact-review-card="swipe-deck"
      data-deck-phase={phase}
      data-deck-pending-count={phase === 'ready' ? String(pendingCards.length) : 'unknown'}
      data-deck-confirmed-count={phase === 'ready' ? String(confirmedCount) : 'unknown'}
      data-deck-flagged-count={String(flaggedRefs.size)}
      aria-labelledby={deckHeadingId}
      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_16rem] space-y-1">
          <span className="inline-flex rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{d.badge}</span>
          <h2 id={deckHeadingId} className="type-h2 text-ink">
            {d.title}
          </h2>
          <p className="text-sm text-ink-muted">{d.description}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1.5 font-medium tabular-nums text-ink">
            {d.counts.pending}: {phase === 'ready' ? pendingCards.length : '—'}
          </span>
          <span className="rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1.5 font-medium tabular-nums text-ok">
            {d.counts.confirmed}: {phase === 'ready' ? confirmedCount : '—'}
          </span>
          <span className="rounded-[var(--radius-pill)] border border-line bg-canvas px-3 py-1.5 font-medium tabular-nums text-warn">
            {d.counts.flagged}: {flaggedRefs.size}
          </span>
        </div>
      </div>

      {/* 常驻无障碍礼貌播报区（遵循 MWG live-regions / swipe-to-remove） */}
      <p
        role="status"
        aria-live="polite"
        data-deck-live-status=""
        className={statusAnnouncement ? 'rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-2.5 text-xs font-medium text-ok' : 'sr-only'}
      >
        {statusAnnouncement ?? ''}
      </p>

      {confirmError ? (
        <div
          role="alert"
          data-fact-confirm-error={confirmError.reason}
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-xs text-danger"
        >
          <span className="min-w-0 flex-1 leading-relaxed">{d.errors[confirmError.reason]}</span>
          {confirmError.reason === 'login' ? (
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/login">{d.errors.login}</Link>
            </Button>
          ) : (
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/facts">{copy.nav.openFactLedger}</Link>
            </Button>
          )}
        </div>
      ) : null}

      {phase === 'loading' ? (
        <div role="status" data-deck-state="loading" className="rounded-[var(--radius-control)] border border-line bg-canvas p-6 text-sm text-ink-muted">
          {d.loadingStatus}
        </div>
      ) : null}

      {phase === 'error' ? (
        <div
          role="alert"
          data-deck-state="error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-4"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-sm font-semibold text-danger">{d.errorTitle}</p>
            <p className="text-xs leading-relaxed text-ink">{forbidden ? copy.forbidden : d.errorDescription}</p>
          </div>
          <Button type="button" variant="outline" data-deck-action="retry" className="min-h-11" onClick={onRetryLoad}>
            {d.retryBtn}
          </Button>
        </div>
      ) : null}

      {phase === 'ready' && totalExtractedCount === 0 ? (
        <div data-deck-state="empty" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-6">
          <h3 className="type-h3 text-ink">{d.emptyTitle}</h3>
          <p className="text-sm leading-relaxed text-ink-muted">{d.emptyDescription}</p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button asChild variant="default" className="min-h-11">
              <Link href="/onboarding">{copy.nav.backToWizard}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/facts">{copy.nav.openFactLedger}</Link>
            </Button>
          </div>
        </div>
      ) : null}

      {phase === 'ready' && totalExtractedCount > 0 && pendingCards.length === 0 ? (
        <div data-deck-state="all-confirmed" className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-6">
          <h3 className="type-h3 text-ink">{d.allConfirmedTitle}</h3>
          <p className="text-sm leading-relaxed text-ink-muted">{d.allConfirmedDescription}</p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button asChild variant="default" className="min-h-11">
              <Link href="/onboarding/plan-estimate">{copy.nav.continueToEstimate}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/onboarding">{copy.nav.backToWizard}</Link>
            </Button>
          </div>
        </div>
      ) : null}

      {phase === 'ready' && activeCard ? (
        // biome-ignore lint/a11y/noStaticElementInteractions: keyboard ArrowLeft/ArrowRight delegation wrapper for accessible action buttons and card container
        <div className="space-y-4" onKeyDown={handleDeckKeyDown}>
          <article
            data-fact-swipe-card={activeCard.displayRef}
            data-evidence-status={activeCard.evidenceStatus}
            data-photo-status={activeCard.photoStatus}
            tabIndex={-1}
            aria-labelledby={cardTitleId}
            aria-describedby={shortcutHintId}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={resetGesture}
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
            onTouchCancel={resetGesture}
            style={dragDeltaX !== 0 ? { transform: `translateX(${dragDeltaX}px)` } : undefined}
            className="space-y-4 rounded-[var(--radius-card)] border border-line-strong bg-canvas p-5 touch-pan-y select-none transition-transform motion-reduce:transition-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          >
            {/* 顶栏：序号、脱敏短码、主体类型、风险与置信度 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-[var(--radius-pill)] bg-surface px-2.5 py-0.5 text-xs font-semibold tabular-nums text-ink">
                  <span className="sr-only">{d.cardPositionLabel}: </span>
                  {safeIndex + 1} / {pendingCards.length}
                </span>
                <span className="font-mono text-xs text-ink-subtle">{activeCard.displayRef}</span>
                <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                  {d.subjectTypes[activeCard.subjectCategory]}
                </span>
                {activeCard.subjectLabel ? <span className="text-xs font-medium text-ink [overflow-wrap:anywhere]">{activeCard.subjectLabel}</span> : null}
                {flaggedRefs.has(activeCard.displayRef) ? (
                  <span className="rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-0.5 text-xs font-semibold text-warn">{d.flaggedBadge}</span>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-semibold ${
                    activeCard.riskTier === 'HIGH'
                      ? 'bg-warn-soft text-warn'
                      : activeCard.riskTier === 'MEDIUM'
                        ? 'bg-info-soft text-info'
                        : 'bg-surface-muted text-ink-muted'
                  }`}
                >
                  {d.riskBadges[activeCard.riskTier]}
                </span>
                {activeCard.confidencePercent !== null ? (
                  <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 text-xs font-medium tabular-nums text-ink">
                    {d.confidencePrefix} {activeCard.confidencePercent}%
                  </span>
                ) : null}
              </div>
            </div>

            {/* 字段标题与键名 */}
            <div className="space-y-1">
              <h3 id={cardTitleId} className="type-h3 text-ink [overflow-wrap:anywhere]">
                {resolveLocalizedAttributeLabel(activeCard)}
              </h3>
            </div>

            {/* 抽取候选值与单位 */}
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <dt className="text-xs font-medium text-ink-muted">{d.extractedValueLabel}</dt>
                <dd data-fact-value="" className="mt-1 text-base font-semibold text-ink [overflow-wrap:anywhere]">
                  {activeCard.valueText}
                </dd>
                {activeCard.validUntil ? (
                  <p className="mt-1.5 text-xs text-ink-muted">
                    {d.validUntilPrefix}
                    {activeCard.validUntil}
                  </p>
                ) : null}
              </div>

              <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3.5">
                <dt className="text-xs font-medium text-ink-muted">{d.extractedUnitLabel}</dt>
                <dd data-fact-unit="" className="mt-1 text-base font-medium text-ink [overflow-wrap:anywhere]">
                  {(activeCard.unitText === 'pcs' ? d.pcsUnit : activeCard.unitText) ?? d.noUnitLabel}
                </dd>
              </div>
            </dl>

            {/* 来源页码区域定位示意与原文摘录（零外部图片依赖、零原始 UUID 泄漏） */}
            <figure data-fact-evidence-box="" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-4">
              <figcaption className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">{d.evidenceSectionTitle}</span>
                <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">{d.evidenceCropBadge}</span>
              </figcaption>

              {activeCard.evidenceSourceFile || activeCard.evidenceSnippet || activeCard.evidenceRegion ? (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-1 gap-2 rounded-[var(--radius-control)] border border-dashed border-brand/50 bg-brand-soft/30 p-3 text-xs sm:grid-cols-3">
                    <div>
                      <span className="text-ink-muted">{d.evidenceFileLabel}: </span>
                      <span className="font-medium text-ink [overflow-wrap:anywhere]">{activeCard.evidenceSourceFile ?? '—'}</span>
                    </div>
                    <div>
                      <span className="text-ink-muted">{d.evidencePageLabel}: </span>
                      <span className="font-medium tabular-nums text-ink">{activeCard.evidencePage !== null ? `P.${activeCard.evidencePage}` : '—'}</span>
                    </div>
                    <div>
                      <span className="text-ink-muted">{d.evidenceRegionLabel}: </span>
                      <span className="font-mono font-medium text-ink [overflow-wrap:anywhere]">{activeCard.evidenceRegion ?? '—'}</span>
                    </div>
                  </div>

                  {activeCard.evidenceSnippet ? (
                    <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-3">
                      <p className="text-xs font-medium text-ink-muted">{d.evidenceSnippetLabel}</p>
                      <blockquote className="mt-1 text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{activeCard.evidenceSnippet}</blockquote>
                    </div>
                  ) : null}
                </div>
              ) : (
                <p className="rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas p-3 text-xs leading-relaxed text-ink-muted">
                  {activeCard.evidenceStatus === 'insufficient' ? d.evidenceMissingBoxNotice : d.evidenceUnattachedNotice}
                </p>
              )}
            </figure>

            {/* Access/evidence：证据不足硬门禁 */}
            {activeCard.isConfirmBlockedByEvidence ? (
              <div data-access-guard="insufficient-evidence" className="space-y-2.5 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-4">
                <p className="text-sm font-semibold text-warn">{d.insufficientEvidenceTitle}</p>
                <p className="text-xs leading-relaxed text-ink">{d.insufficientEvidenceBody}</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button asChild className="min-h-11">
                    <Link href={evidenceHref(activeCard.factId)}>{d.addEvidenceForClaim}</Link>
                  </Button>
                  <Button asChild variant="outline" className="min-h-11">
                    <Link href="/facts" data-evidence-upload-link="/facts">
                      {copy.nav.uploadEvidence}
                    </Link>
                  </Button>
                </div>
              </div>
            ) : null}

            {/* Access/missing：缺真实实拍图引导（绝不使用图库或 AI 生成假图顶替） */}
            {activeCard.photoStatus === 'missing' ? (
              <div data-access-guard="missing-photo" className="space-y-2.5 rounded-[var(--radius-control)] border border-info/40 bg-info-soft p-4">
                <p className="text-sm font-semibold text-info">{d.missingPhotoTitle}</p>
                <p className="text-xs leading-relaxed text-ink">{d.missingPhotoBody}</p>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <Button asChild variant="outline" className="min-h-11">
                    <Link href="/assets" data-missing-photo-link="/assets">
                      {copy.nav.uploadRealPhotos}
                    </Link>
                  </Button>
                  <Button asChild variant="outline" className="min-h-11">
                    <Link href="/content" data-missing-photo-content-link="/content">
                      {copy.nav.manageProductContent}
                    </Link>
                  </Button>
                </div>
              </div>
            ) : null}

            <p id={shortcutHintId} className="text-xs leading-relaxed text-ink-muted">
              {d.shortcutHint}
            </p>
          </article>

          {open?.ref === activeCard.displayRef && open.mode === 'edit' ? (
            <form
              data-fact-edit-form=""
              className="flex flex-wrap items-end gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
              onSubmit={async (event) => {
                event.preventDefault()
                if (await onEditCard(activeCard, draftValue)) setOpen(null)
              }}
            >
              <div className="min-w-0 flex-1 basis-56 space-y-1">
                <label htmlFor={editInputId} className="block text-xs font-medium text-ink-muted">
                  {d.editValueLabel}
                </label>
                <input
                  id={editInputId}
                  name="valueText"
                  required
                  maxLength={4000}
                  value={draftValue}
                  onChange={(event) => setDraftValue(event.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink"
                />
              </div>
              <Button type="submit" data-deck-action="save-edit" disabled={confirmBusy} className="min-h-11">
                {d.actions.saveEdit}
              </Button>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setOpen(null)}>
                {d.actions.cancel}
              </Button>
            </form>
          ) : null}

          {open?.ref === activeCard.displayRef && open.mode === 'reject' ? (
            <div
              data-fact-reject-question=""
              className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5"
            >
              <p className="min-w-0 flex-1 basis-56 text-sm text-ink">{d.rejectQuestion}</p>
              <Button
                type="button"
                variant="outline"
                data-deck-action="confirm-reject"
                disabled={confirmBusy}
                className="min-h-11"
                onClick={() => {
                  setOpen(null)
                  onRejectCard(activeCard)
                }}
              >
                {d.actions.confirmReject}
              </Button>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => setOpen(null)}>
                {d.actions.cancel}
              </Button>
            </div>
          ) : null}

          {/* 1:1 显式键盘/点击等价操作栏（全部控件 min-h-11 >=44px） */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
            <Button
              type="button"
              variant="outline"
              data-deck-action="previous"
              disabled={safeIndex === 0 || confirmBusy}
              className="min-h-11"
              onClick={onPreviousCard}
            >
              {d.actions.previous}
            </Button>

            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant="outline"
                data-deck-action="edit"
                disabled={confirmBusy || activeCard.editableText === null}
                className="min-h-11"
                onClick={() => {
                  setDraftValue(activeCard.editableText ?? '')
                  setOpen({ ref: activeCard.displayRef, mode: 'edit' })
                }}
              >
                {d.actions.edit}
              </Button>

              <Button
                type="button"
                variant="outline"
                data-deck-action="reject"
                disabled={confirmBusy}
                className="min-h-11"
                onClick={() => setOpen({ ref: activeCard.displayRef, mode: 'reject' })}
              >
                {d.actions.reject}
              </Button>

              <Button
                type="button"
                variant="outline"
                data-deck-action="skip"
                data-swipe-equivalent="left"
                disabled={confirmBusy}
                className="min-h-11"
                onClick={() => onSkipCard(activeCard)}
              >
                {d.actions.skip}
              </Button>

              <Button
                type="button"
                variant="default"
                data-deck-action="confirm"
                data-swipe-equivalent="right"
                disabled={confirmBusy || activeCard.isConfirmBlockedByEvidence}
                aria-busy={confirmBusy}
                className="min-h-11"
                onClick={() => onConfirmCard(activeCard)}
              >
                {confirmBusy ? d.actions.confirming : d.actions.confirm}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
