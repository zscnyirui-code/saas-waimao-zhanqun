'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:3] · M07 手机实时客服接管与快捷回复（49:192）。
// 严格遵循零假业务数据原则：未接入实时渠道时诚实呈现空态与回复草稿预览，所有按钮 min-h-11（>=44px），390x844 零横向溢出。
import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { MobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

interface DraftMessage {
  id: string
  body: string
}

export function MobileChatView({ locale, initialState = 'empty' }: { locale: string; initialState?: MobileViewState }) {
  const copy = locale === 'en' ? en : zhCN
  const [viewState, setViewState] = useState<MobileViewState>(initialState)
  const [takenOver, setTakenOver] = useState(false)
  const [draftText, setDraftText] = useState('')
  const [composerError, setComposerError] = useState<string | null>(null)
  const [draftMessages, setDraftMessages] = useState<DraftMessage[]>([])
  const [lastStatus, setLastStatus] = useState<string | null>(null)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  function handleSend(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const trimmed = draftText.trim()
    if (!trimmed) {
      setComposerError(copy.composerError)
      setLastStatus(null)
      return
    }
    setComposerError(null)
    setDraftMessages((prev) => [...prev, { id: `draft-${prev.length + 1}`, body: trimmed }])
    setDraftText('')
    setLastStatus(copy.draftStatus)
  }

  return (
    <div data-mobile-page="chat" className="mx-auto w-full max-w-2xl space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Link
            href="/more"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            ‹ {copy.backToMore}
          </Link>
          <h1 className="sr-only md:not-sr-only md:text-lg md:font-bold md:text-ink">{copy.title}</h1>
        </div>
        <Link href="/live-chat" className="ui-interactive inline-flex min-h-11 items-center text-xs font-medium text-brand hover:text-brand-strong">
          {copy.desktopViewLink}
        </Link>
      </div>

      {/* Channel status strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <span className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{copy.channelBadge}</span>
        <span className="text-xs text-ink-muted">{copy.windowLabel}</span>
      </div>

      {viewState === 'loading' ? (
        <section data-view-state="loading" aria-busy="true" className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-ink-muted">
            <progress aria-label={copy.loadingLabel} className="h-2 w-24 accent-brand" />
            <span>{copy.loadingLabel}</span>
          </div>
          {[0, 1, 2].map((idx) => (
            <div key={idx} aria-hidden="true" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
              <div className="h-4 w-1/2 rounded bg-surface-muted motion-safe:animate-pulse" />
              <div className="mt-2.5 h-3 w-4/5 rounded bg-surface-muted motion-safe:animate-pulse" />
            </div>
          ))}
        </section>
      ) : null}

      {viewState === 'error' ? (
        <section data-view-state="error" className="rounded-[var(--radius-card)] border border-danger/25 bg-surface p-5 shadow-[var(--shadow-card)]">
          <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
            {copy.errorMessage}
          </p>
          <Button type="button" variant="outline" data-action="retry" className="mt-4 min-h-11" onClick={() => setViewState('empty')}>
            {copy.reload}
          </Button>
        </section>
      ) : null}

      {viewState === 'empty' ? (
        <div data-view-state="empty" className="space-y-4">
          {/* Takeover Bar */}
          <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 flex-1 space-y-1">
                <h2 className="text-sm font-semibold text-ink">{copy.takeoverBannerTitle}</h2>
                <p className="text-xs text-ink-muted">{takenOver ? copy.takeoverActive : copy.takeoverIdle}</p>
              </div>
              <Button
                type="button"
                variant={takenOver ? 'secondary' : 'outline'}
                data-chat-action="takeover"
                aria-pressed={takenOver}
                className="min-h-11 w-full sm:w-auto"
                onClick={() => setTakenOver((prev) => !prev)}
              >
                {takenOver ? copy.takeoverButtonStop : copy.takeoverButtonStart}
              </Button>
            </div>
          </section>

          {/* Timeline */}
          <section
            data-chat-timeline=""
            aria-label={copy.timelineTitle}
            className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <h2 className="text-sm font-medium text-ink">{copy.timelineTitle}</h2>
            {draftMessages.length === 0 ? (
              <div className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-4 py-6 text-center">
                <p className="text-sm font-medium text-ink">{copy.emptyTitle}</p>
                <p className="mt-1.5 text-xs text-ink-muted">{copy.emptyBody}</p>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {draftMessages.map((msg) => (
                  <li key={msg.id} className="rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft p-3 text-sm text-ink">
                    <p className="text-[11px] font-medium text-brand">{copy.draftTag}</p>
                    <p className="mt-1 [overflow-wrap:anywhere]">{msg.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Quick Actions */}
          <section aria-label={copy.quickTitle} className="space-y-2">
            <p className="text-xs font-medium text-ink-muted">{copy.quickTitle}</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Button
                type="button"
                variant="outline"
                data-chat-quick="spec"
                className="min-h-11 w-full"
                onClick={() => {
                  setDraftText(copy.quickSpecText)
                  setComposerError(null)
                }}
              >
                {copy.quickSpec}
              </Button>
              <Button
                type="button"
                variant="outline"
                data-chat-quick="inquiry"
                className="min-h-11 w-full"
                onClick={() => {
                  setDraftText(copy.quickInquiryText)
                  setComposerError(null)
                }}
              >
                {copy.quickInquiry}
              </Button>
              <Button asChild variant="outline" className="min-h-11 w-full">
                <Link href="/mobile/quotes">{copy.quickSample}</Link>
              </Button>
            </div>
          </section>

          {/* Composer */}
          <form
            data-chat-form="composer"
            noValidate
            onSubmit={handleSend}
            className="space-y-2.5 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <label htmlFor="mobile-chat-input" className="block text-xs font-medium text-ink">
              {copy.composerLabel}
            </label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                id="mobile-chat-input"
                data-chat-field="message"
                type="text"
                placeholder={copy.composerPlaceholder}
                value={draftText}
                onChange={(e) => {
                  setDraftText(e.target.value)
                  if (composerError) setComposerError(null)
                }}
                aria-invalid={composerError ? 'true' : 'false'}
                aria-describedby={composerError ? 'mobile-chat-error' : undefined}
                className="ui-interactive min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
              />
              <Button type="submit" className="min-h-11 shrink-0">
                {copy.sendAction}
              </Button>
            </div>
            {composerError ? (
              <p id="mobile-chat-error" data-chat-error="message" role="alert" className="text-xs text-danger">
                {composerError}
              </p>
            ) : null}
            {lastStatus ? (
              <p data-chat-status="draft" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
                {lastStatus}
              </p>
            ) : null}
          </form>
        </div>
      ) : null}
    </div>
  )
}
