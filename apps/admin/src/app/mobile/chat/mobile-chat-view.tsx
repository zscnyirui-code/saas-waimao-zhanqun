'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:3] · M07 手机实时客服接管与快捷回复（49:192）。
// 严格遵循零假业务数据原则：未接入实时渠道时诚实呈现空态与回复草稿预览；连接真库会话时持久化接管状态与回复草稿。
import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { MobileViewState } from '@/components/mobile/view-state'
import { Button } from '@/components/ui/button'
import type { LiveChatThreadSummary } from '@/server/live-chat-pg'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

interface DraftMessage {
  id: string
  body: string
}

export function MobileChatView({
  locale,
  initialState = 'empty',
  liveThreads,
  canReply = true,
}: {
  locale: string
  initialState?: MobileViewState
  liveThreads?: readonly LiveChatThreadSummary[]
  canReply?: boolean
}) {
  const isEn = locale === 'en'
  const copy = isEn ? en : zhCN
  const hasLiveThreads = Boolean(liveThreads && liveThreads.length > 0)
  const [selectedThreadId, setSelectedThreadId] = useState<string>(() => liveThreads?.[0]?.id ?? '')
  const activeLiveThread = hasLiveThreads ? (liveThreads?.find((t) => t.id === selectedThreadId) ?? liveThreads?.[0] ?? null) : null

  const [viewState, setViewState] = useState<MobileViewState>(initialState)
  const [takenOver, setTakenOver] = useState<boolean>(() => activeLiveThread?.isAssignedToMe ?? false)
  const [draftText, setDraftText] = useState('')
  const [composerError, setComposerError] = useState<string | null>(null)
  const [draftMessages, setDraftMessages] = useState<DraftMessage[]>(() =>
    activeLiveThread?.savedDraftBody ? [{ id: `saved-${activeLiveThread.shortRef}`, body: activeLiveThread.savedDraftBody }] : [],
  )
  const [lastStatus, setLastStatus] = useState<string | null>(null)
  const [persisting, setPersisting] = useState(false)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  function handleSelectThread(nextId: string) {
    setSelectedThreadId(nextId)
    const nextThread = liveThreads?.find((t) => t.id === nextId) ?? null
    setTakenOver(nextThread?.isAssignedToMe ?? false)
    setDraftMessages(nextThread?.savedDraftBody ? [{ id: `saved-${nextThread.shortRef}`, body: nextThread.savedDraftBody }] : [])
    setDraftText('')
    setComposerError(null)
    setLastStatus(null)
  }

  function editDraft(value: string) {
    setDraftText(value)
    setComposerError(null)
    setLastStatus(null)
  }

  async function handleToggleTakeover() {
    if (!activeLiveThread) {
      setTakenOver((prev) => !prev)
      return
    }
    if (!canReply || persisting) return

    const nextTakenOver = !takenOver
    setPersisting(true)
    setComposerError(null)
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const actionPath = nextTakenOver ? 'assign' : 'release'
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(activeLiveThread.id)}/${actionPath}`, {
        method: 'POST',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (!res.ok) {
        setComposerError(isEn ? 'Could not update takeover state. Please retry.' : '接管状态更新失败，请重试。')
        return
      }
      setTakenOver(nextTakenOver)
      setLastStatus(
        nextTakenOver
          ? isEn
            ? 'Session takeover saved to workspace.'
            : '会话接管状态已保存至数据库。'
          : isEn
            ? 'Session released back to team queue.'
            : '已释放会话回团队队列。',
      )
    } catch {
      setComposerError(isEn ? 'Network interruption while updating takeover.' : '网络中断，接管状态未能保存。')
    } finally {
      setPersisting(false)
    }
  }

  async function handleSend(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const trimmed = draftText.trim()
    if (!trimmed) {
      setComposerError(copy.composerError)
      setLastStatus(null)
      return
    }

    if (!activeLiveThread) {
      setComposerError(null)
      setDraftMessages((prev) => [...prev, { id: `draft-${prev.length + 1}`, body: trimmed }])
      setDraftText('')
      setLastStatus(copy.draftStatus)
      return
    }

    if (!canReply || persisting) return
    setPersisting(true)
    setComposerError(null)
    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const res = await fetch(`/api/merchant/inquiries/${encodeURIComponent(activeLiveThread.id)}/reply-draft`, {
        method: 'PUT',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: isEn ? 'en' : 'zh-CN',
          tone: 'SHORT',
          subject: 'Live chat reply draft',
          body: trimmed,
          pendingFields: [],
        }),
      })
      if (!res.ok) {
        setComposerError(isEn ? 'Could not save reply draft. Please retry.' : '回复草稿保存失败，请重试。')
        return
      }
      setDraftMessages([{ id: `saved-${activeLiveThread.shortRef}`, body: trimmed }])
      setDraftText('')
      setLastStatus(isEn ? 'Reply draft saved to PostgreSQL (not sent until approved).' : '回复草稿已持久化保存至数据库（人工批准前未外发）。')
    } catch {
      setComposerError(isEn ? 'Network interruption while saving reply draft.' : '网络中断，回复草稿未能保存。')
    } finally {
      setPersisting(false)
    }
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
        <span
          className={
            activeLiveThread
              ? 'inline-flex rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok'
              : 'inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn'
          }
        >
          {activeLiveThread ? `${activeLiveThread.channel} · ${activeLiveThread.shortRef}` : copy.channelBadge}
        </span>
        <span className="text-xs text-ink-muted">{copy.windowLabel}</span>
      </div>

      {activeLiveThread && liveThreads && liveThreads.length > 1 ? (
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-3 shadow-[var(--shadow-card)]">
          <label htmlFor="mobile-chat-thread-select" className="block text-xs font-medium text-ink-muted">
            {isEn ? 'Active Conversation' : '当前买家会话'}
          </label>
          <select
            id="mobile-chat-thread-select"
            name="threadId"
            value={activeLiveThread.id}
            onChange={(e) => handleSelectThread(e.target.value)}
            className="mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
          >
            {liveThreads.map((t) => (
              <option key={t.id} value={t.id}>
                {t.buyerDisplay} ({t.shortRef})
              </option>
            ))}
          </select>
        </div>
      ) : null}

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
                <h2 className="text-sm font-semibold text-ink">
                  {activeLiveThread ? `${copy.takeoverBannerTitle} · ${activeLiveThread.buyerDisplay}` : copy.takeoverBannerTitle}
                </h2>
                <p className="text-xs text-ink-muted">{takenOver ? copy.takeoverActive : copy.takeoverIdle}</p>
              </div>
              <Button
                type="button"
                variant={takenOver ? 'secondary' : 'outline'}
                data-chat-action="takeover"
                aria-pressed={takenOver}
                disabled={Boolean(activeLiveThread && (!canReply || persisting))}
                className="min-h-11 w-full sm:w-auto"
                onClick={() => void handleToggleTakeover()}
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
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-medium text-ink">{copy.timelineTitle}</h2>
              {activeLiveThread ? (
                <Link
                  href={`/inquiries/${activeLiveThread.id}`}
                  data-chat-action="open-inquiry-detail"
                  className="ui-interactive inline-flex min-h-11 items-center text-xs font-medium text-brand hover:text-brand-strong"
                >
                  {isEn ? 'Open full inquiry →' : '查看完整询盘 →'}
                </Link>
              ) : null}
            </div>

            {activeLiveThread ? (
              <div
                data-chat-buyer-message={activeLiveThread.shortRef}
                className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink"
              >
                <p className="text-[11px] font-medium text-ink-muted">{activeLiveThread.buyerDisplay}</p>
                <p className="mt-1 [overflow-wrap:anywhere]">{activeLiveThread.messagePreview}</p>
              </div>
            ) : null}

            {draftMessages.length === 0 && !activeLiveThread ? (
              <div className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-4 py-6 text-center">
                <p className="text-sm font-medium text-ink">{copy.emptyTitle}</p>
                <p className="mt-1.5 text-xs text-ink-muted">{copy.emptyBody}</p>
              </div>
            ) : draftMessages.length > 0 ? (
              <ul className="space-y-2.5">
                {draftMessages.map((msg) => (
                  <li key={msg.id} className="rounded-[var(--radius-control)] border border-brand/25 bg-brand-soft p-3 text-sm text-ink">
                    <p className="text-[11px] font-medium text-brand">{copy.draftTag}</p>
                    <p className="mt-1 [overflow-wrap:anywhere]">{msg.body}</p>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>

          {/* Quick Actions */}
          <section aria-label={copy.quickTitle} className="space-y-2">
            <p className="text-xs font-medium text-ink-muted">{copy.quickTitle}</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <Button type="button" variant="outline" data-chat-quick="spec" className="min-h-11 w-full" onClick={() => editDraft(copy.quickSpecText)}>
                {copy.quickSpec}
              </Button>
              <Button type="button" variant="outline" data-chat-quick="inquiry" className="min-h-11 w-full" onClick={() => editDraft(copy.quickInquiryText)}>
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
            onSubmit={(e) => void handleSend(e)}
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
                onChange={(e) => editDraft(e.target.value)}
                aria-invalid={composerError ? 'true' : 'false'}
                aria-describedby={composerError ? 'mobile-chat-error' : undefined}
                className="ui-interactive min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
              />
              <Button type="submit" disabled={Boolean(activeLiveThread && (!canReply || persisting))} className="min-h-11 shrink-0">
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
