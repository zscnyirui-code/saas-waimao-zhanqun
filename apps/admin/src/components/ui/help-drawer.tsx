'use client'

import { type GuideInline, parseGuideMarkdown } from '@platform/core/guide-markdown'
import type { EnabledAdminLocale } from '@platform/i18n'
import { useLocale } from 'next-intl'
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonLine } from '@/components/ui/skeleton'
import enCopy from './help-drawer-messages.en.json'
import zhCopy from './help-drawer-messages.zh-CN.json'
import { analyzeHelpRedaction, resolveHelpContextKey } from './help-redaction'

export { resolveHelpContextKey } from './help-redaction'

const FEEDBACK_REASONS = ['OUTDATED', 'INACCURATE', 'INCOMPLETE'] as const
type FeedbackReason = (typeof FEEDBACK_REASONS)[number]

const guideItemSchema = z.object({
  slug: z.string().min(1),
  title: z.string().min(1),
  bodyMd: z.string(),
  publishedAt: z.string(),
})

const guidesResponseSchema = z.object({
  locale: z.string(),
  items: z.array(guideItemSchema),
})

export type HelpGuideItem = z.infer<typeof guideItemSchema>

type GuidesLoadState = 'idle' | 'loading' | 'ready' | 'login' | 'forbidden' | 'unavailable'
type FeedbackPhase = 'idle' | 'submitting' | 'submitted' | 'unwired' | 'error'

function makeIdempotencyKey(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

function formatPublishedDate(iso: string, locale: EnabledAdminLocale): string {
  const parsed = Date.parse(iso)
  if (Number.isNaN(parsed)) return ''
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(parsed))
}

function renderGuideInline(nodes: readonly GuideInline[]): ReactNode {
  return nodes.map((node, index) => {
    const key = `${index}-${node.type}`
    if (node.type === 'text') return node.text
    if (node.type === 'strong') {
      return (
        <strong key={key} className="font-semibold text-ink">
          {renderGuideInline(node.children)}
        </strong>
      )
    }
    return (
      <a
        key={key}
        href={node.href}
        className="font-medium text-brand underline underline-offset-4"
        {...(node.href.startsWith('http') ? { target: '_blank', rel: 'noreferrer' } : {})}
      >
        {renderGuideInline(node.children)}
      </a>
    )
  })
}

export function renderGuideMarkdownLines(bodyMd: string) {
  return parseGuideMarkdown(bodyMd).map((block, index) => {
    const key = `${index}-${block.type}`
    if (block.type === 'image') {
      if (block.src) {
        // biome-ignore lint/performance/noImgElement: guide screenshots are plain same-site files with unknown dimensions, not next/image
        return <img key={key} src={block.src} alt={block.alt} loading="lazy" className="h-auto max-w-full rounded-[var(--radius-control)] border border-line" />
      }
      return block.alt ? (
        <p key={key} className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink-muted">
          {block.alt}
        </p>
      ) : null
    }
    if (block.type === 'heading') {
      return (
        <h4 key={key} className="type-body-strong text-ink [overflow-wrap:anywhere]">
          {renderGuideInline(block.children)}
        </h4>
      )
    }
    if (block.type === 'list') {
      const Tag = block.ordered ? 'ol' : 'ul'
      return (
        <Tag key={key} className={`type-body space-y-1 pl-5 text-ink-muted [overflow-wrap:anywhere] ${block.ordered ? 'list-decimal' : 'list-disc'}`}>
          {block.items.map((item, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a parsed article never reorders
            <li key={at}>{renderGuideInline(item)}</li>
          ))}
        </Tag>
      )
    }
    return (
      <p key={key} className="type-body text-ink-muted [overflow-wrap:anywhere]">
        {renderGuideInline(block.children)}
      </p>
    )
  })
}

function GuideFeedbackCard({ guide, contextKey, copy }: { guide: HelpGuideItem; contextKey: string; copy: typeof enCopy }) {
  const baseId = useId()
  const panelId = `${baseId}-feedback-panel`
  const commentId = `${baseId}-feedback-comment`
  const commentHintId = `${baseId}-feedback-hint`

  const [expanded, setExpanded] = useState(false)
  const [reason, setReason] = useState<FeedbackReason>('OUTDATED')
  const [comment, setComment] = useState('')
  const [phase, setPhase] = useState<FeedbackPhase>('idle')

  const inFlightRef = useRef(false)
  const controllerRef = useRef<AbortController | null>(null)
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(null)

  useEffect(
    () => () => {
      controllerRef.current?.abort()
      controllerRef.current = null
      inFlightRef.current = false
    },
    [],
  )

  const redactionPreview = useMemo(() => analyzeHelpRedaction(comment), [comment])

  const handleFieldChange = () => {
    operationRef.current = null
    if (phase === 'submitted' || phase === 'error' || phase === 'unwired') {
      setPhase('idle')
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (inFlightRef.current || phase === 'submitting') return

    inFlightRef.current = true
    const sanitizedComment = redactionPreview.hasRedactions ? redactionPreview.redactedText.trim() : comment.trim()
    const fingerprint = JSON.stringify([guide.slug, contextKey, reason, sanitizedComment])
    const idempotencyKey = operationRef.current && operationRef.current.fingerprint === fingerprint ? operationRef.current.key : makeIdempotencyKey('hlp-fb')
    operationRef.current = { fingerprint, key: idempotencyKey }

    const controller = new AbortController()
    controllerRef.current = controller
    setPhase('submitting')

    try {
      const response = await fetch('/api/help/feedback', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: guide.slug,
          context: contextKey,
          reason,
          comment: sanitizedComment,
          idempotencyKey,
        }),
        signal: controller.signal,
      })

      if (controllerRef.current !== controller) return

      if (response.status === 404 || response.status === 405 || response.status === 501) {
        setPhase('unwired')
        return
      }
      if (response.status === 409) {
        operationRef.current = null
        setPhase('error')
        return
      }
      if (response.status === 200 || response.status === 201) {
        setPhase('submitted')
        return
      }
      setPhase('error')
    } catch {
      if (controllerRef.current === controller) {
        setPhase('error')
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null
      }
      inFlightRef.current = false
    }
  }

  const submitting = phase === 'submitting'

  return (
    <div className="mt-3 border-t border-line pt-3">
      <button
        type="button"
        data-feedback-toggle={guide.slug}
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((prev) => !prev)}
        className="ui-interactive inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-left text-xs font-medium text-ink hover:bg-surface-hover"
      >
        <span>{copy.feedbackToggle}</span>
        <svg aria-hidden="true" focusable="false" width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d={expanded ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6'} />
        </svg>
      </button>

      <div id={panelId} hidden={!expanded} className="mt-3">
        {expanded ? (
          <form
            action="/api/help/feedback"
            method="POST"
            data-feedback-form={guide.slug}
            noValidate
            onSubmit={handleSubmit}
            className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
          >
            <fieldset className="space-y-1.5">
              <legend className="text-xs font-medium text-ink">{copy.feedbackReasonLegend}</legend>
              <div className="space-y-1">
                {FEEDBACK_REASONS.map((item) => {
                  const radioId = `${baseId}-reason-${item.toLowerCase()}`
                  return (
                    <div key={item} className="flex min-h-11 items-center gap-2">
                      <input
                        id={radioId}
                        type="radio"
                        name={`reason-${guide.slug}`}
                        value={item}
                        checked={reason === item}
                        disabled={submitting}
                        onChange={() => {
                          setReason(item)
                          handleFieldChange()
                        }}
                        className="size-4 accent-brand"
                      />
                      <label htmlFor={radioId} className="cursor-pointer text-xs text-ink">
                        {copy.feedbackReasons[item]}
                      </label>
                    </div>
                  )
                })}
              </div>
            </fieldset>

            <div className="flex flex-col gap-1">
              <label htmlFor={commentId} className="text-xs font-medium text-ink">
                {copy.feedbackCommentLabel}
              </label>
              <span id={commentHintId} className="text-xs text-ink-muted">
                {copy.feedbackCommentHint}
              </span>
              <textarea
                id={commentId}
                name="comment"
                rows={3}
                maxLength={1000}
                value={comment}
                disabled={submitting}
                placeholder={copy.feedbackCommentPlaceholder}
                aria-describedby={commentHintId}
                onChange={(event) => {
                  setComment(event.target.value)
                  handleFieldChange()
                }}
                className="ui-interactive min-h-20 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink focus-visible:border-brand"
              />
              {redactionPreview.hasRedactions ? (
                <p className="rounded-[var(--radius-control)] bg-warn-soft px-2.5 py-1.5 text-xs text-warn">{copy.feedbackRedactionHint}</p>
              ) : null}
            </div>

            {phase === 'submitted' ? (
              <p
                role="status"
                data-feedback-status={guide.slug}
                data-feedback-phase="submitted"
                className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 py-2 text-xs font-medium text-ok"
              >
                {copy.feedbackSubmitted}
              </p>
            ) : null}

            {phase === 'unwired' ? (
              <p
                role="status"
                data-feedback-status={guide.slug}
                data-feedback-phase="unwired"
                className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-3 py-2 text-xs leading-relaxed text-info"
              >
                {copy.feedbackUnwired}
              </p>
            ) : null}

            {phase === 'error' ? (
              <p
                role="alert"
                data-feedback-status={guide.slug}
                data-feedback-phase="error"
                className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs font-medium text-danger"
              >
                {copy.feedbackError}
              </p>
            ) : null}

            <Button type="submit" variant="outline" disabled={submitting} aria-busy={submitting || undefined} className="min-h-11 w-full">
              {submitting ? copy.feedbackSubmitting : copy.feedbackSubmit}
            </Button>
          </form>
        ) : null}
      </div>
    </div>
  )
}

export interface HelpDrawerProps {
  currentPath: string
  contextKey?: string
  locale?: EnabledAdminLocale
  defaultOpen?: boolean
  ticketsHref?: string
}

/**
 * 商户后台右侧帮助中心抽屉（原生 `<dialog>` + mwg: dialog / navigation-drawer / forms / accessibility）：
 * - 按当前路由上下文请求 `GET /api/help/guides?context=...`，支持关键词实时筛选、加载/空/出错带重试三态；
 * - 每篇指南附折叠式回答反馈（带请求幂等锁与未接入接口诚实提示）；
 * - 原生 modal `<dialog>`（无冗余 role/aria-modal），支持 ESC/遮罩/关闭按钮退出并自动归焦触发按钮。
 */
export function HelpDrawer({
  currentPath,
  contextKey: explicitContext,
  locale: explicitLocale,
  defaultOpen = false,
  ticketsHref = '/settings/tickets',
}: HelpDrawerProps) {
  const contextLocale = useLocale()
  const activeLocale: EnabledAdminLocale = (explicitLocale ?? contextLocale) === 'en' ? 'en' : 'zh-CN'
  const copy = activeLocale === 'en' ? enCopy : zhCopy

  const resolvedContext = useMemo(() => resolveHelpContextKey(currentPath, explicitContext), [currentPath, explicitContext])

  const triggerRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const closeBtnRef = useRef<HTMLButtonElement>(null)
  const pressedOutsideRef = useRef(false)
  const fetchEpochRef = useRef(0)

  const [isOpen, setIsOpen] = useState(Boolean(defaultOpen))
  const [searchQuery, setSearchQuery] = useState('')
  const [loadState, setLoadState] = useState<GuidesLoadState>('idle')
  const [guides, setGuides] = useState<readonly HelpGuideItem[]>([])
  const [reloadTick, setReloadTick] = useState(0)

  const openDrawer = useCallback(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) {
      dialog.showModal()
    }
    setIsOpen(true)
    closeBtnRef.current?.focus()
  }, [])

  const closeDrawer = useCallback(() => {
    const dialog = dialogRef.current
    if (dialog?.open) {
      dialog.close()
    } else {
      setIsOpen(false)
      if (triggerRef.current && document.activeElement !== triggerRef.current) {
        triggerRef.current.focus()
      }
    }
  }, [])

  useEffect(() => {
    if (defaultOpen) {
      const dialog = dialogRef.current
      if (dialog && !dialog.open) {
        dialog.showModal()
      }
      setIsOpen(true)
    }
  }, [defaultOpen])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    const onClose = () => {
      setIsOpen(false)
      if (triggerRef.current && document.activeElement !== triggerRef.current) {
        triggerRef.current.focus()
      }
    }

    const isOutsidePanel = (event: PointerEvent) => {
      const panel = panelRef.current
      if (!panel) return false
      const rect = panel.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) return false
      return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
    }

    const onPointerDown = (event: PointerEvent) => {
      pressedOutsideRef.current = isOutsidePanel(event)
    }

    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutsideRef.current && isOutsidePanel(event)) {
        dialog.close()
      }
      pressedOutsideRef.current = false
    }

    dialog.addEventListener('close', onClose)
    dialog.addEventListener('pointerdown', onPointerDown)
    dialog.addEventListener('pointerup', onPointerUp)
    return () => {
      dialog.removeEventListener('close', onClose)
      dialog.removeEventListener('pointerdown', onPointerDown)
      dialog.removeEventListener('pointerup', onPointerUp)
    }
  }, [])

  // 路由上下文变化或打开抽屉时拉取当前页面指南，取消过期未决请求
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadTick 显式驱动失败重试
  useEffect(() => {
    if (!isOpen) return

    const epoch = fetchEpochRef.current + 1
    fetchEpochRef.current = epoch
    const controller = new AbortController()

    setGuides([])
    setLoadState('loading')

    const loadGuides = async () => {
      try {
        const response = await fetch(`/api/help/guides?context=${encodeURIComponent(resolvedContext)}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        })
        if (fetchEpochRef.current !== epoch || controller.signal.aborted) return

        if (response.status === 401) {
          setLoadState('login')
          return
        }
        if (response.status === 403) {
          setLoadState('forbidden')
          return
        }
        if (response.status !== 200) {
          setLoadState('unavailable')
          return
        }

        const rawJson: unknown = await response.json()
        if (fetchEpochRef.current !== epoch || controller.signal.aborted) return

        const parsed = guidesResponseSchema.safeParse(rawJson)
        if (!parsed.success) {
          setLoadState('unavailable')
          return
        }

        setGuides(parsed.data.items)
        setLoadState('ready')
      } catch {
        if (fetchEpochRef.current === epoch && !controller.signal.aborted) {
          setLoadState('unavailable')
        }
      }
    }

    void loadGuides()
    return () => {
      controller.abort()
    }
  }, [isOpen, resolvedContext, activeLocale, reloadTick])

  const normalizedQuery = searchQuery.trim().toLowerCase()
  const filteredGuides = useMemo(() => {
    if (!normalizedQuery) return guides
    return guides.filter((item) => `${item.title}\n${item.bodyMd}\n${item.slug}`.toLowerCase().includes(normalizedQuery))
  }, [guides, normalizedQuery])

  const errorMessage =
    loadState === 'login' ? copy.errorLogin : loadState === 'forbidden' ? copy.errorForbidden : loadState === 'unavailable' ? copy.errorUnavailable : null

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        data-help-drawer-trigger=""
        onClick={openDrawer}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="adm-help-drawer"
        aria-label={copy.triggerAriaLabel}
        className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink lg:min-w-0 lg:px-3"
      >
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="12" cy="12" r="10" />
          <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
          <path d="M12 17h.01" />
        </svg>
        <span className="sr-only lg:not-sr-only">{copy.triggerLabel}</span>
      </button>

      <dialog
        id="adm-help-drawer"
        ref={dialogRef}
        aria-labelledby="adm-help-drawer-title"
        onKeyDown={(event) => {
          if (event.key === 'Escape' && dialogRef.current?.open) {
            event.preventDefault()
            closeDrawer()
          }
        }}
        className="my-0 ml-auto mr-0 h-dvh max-h-none w-[min(30rem,100vw)] max-w-none rounded-l-[var(--radius-card)] rounded-r-none border-l border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] max-sm:w-full max-sm:rounded-none open:flex open:flex-col"
      >
        <div ref={panelRef} className="flex h-full min-h-0 flex-col">
          <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
            <div className="min-w-0 space-y-1">
              <p className="type-caption font-medium text-brand">{copy.contextBadgeLabel}</p>
              <h2 id="adm-help-drawer-title" className="type-h2 text-ink">
                {copy.drawerTitle}
              </h2>
              <p className="type-caption text-ink-muted">{copy.drawerSubtitle}</p>
            </div>
            <button
              ref={closeBtnRef}
              type="button"
              data-help-drawer-close=""
              onClick={closeDrawer}
              aria-label={copy.closeAriaLabel}
              className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-ink-muted hover:bg-surface-hover hover:text-ink"
            >
              <Icon name="x" size={16} />
            </button>
          </header>

          <div className="border-b border-line bg-canvas px-5 py-3">
            <search>
              <div className="flex flex-col gap-1.5">
                <label htmlFor="adm-help-search-input" className="type-caption font-medium text-ink">
                  {copy.searchLabel}
                </label>
                <input
                  id="adm-help-search-input"
                  name="q"
                  type="search"
                  value={searchQuery}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={copy.searchPlaceholder}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink focus-visible:border-brand"
                />
              </div>
            </search>
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
            {loadState === 'loading' ? (
              <div aria-busy="true" className="space-y-3">
                <progress aria-label={copy.loadingGuides} className="sr-only" />
                <div className="space-y-2 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                  <SkeletonLine className="h-5 w-48 max-w-full motion-reduce:animate-none" />
                  <SkeletonLine className="h-4 w-full motion-reduce:animate-none" />
                  <SkeletonLine className="h-4 w-3/4 motion-reduce:animate-none" />
                </div>
              </div>
            ) : null}

            {errorMessage ? (
              <div role="alert" className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4">
                <p className="type-body-strong text-danger">{errorMessage}</p>
                <Button type="button" variant="outline" data-help-guides-retry="" onClick={() => setReloadTick((n) => n + 1)} className="min-h-11">
                  {copy.retryLoad}
                </Button>
              </div>
            ) : null}

            {loadState === 'ready' && guides.length === 0 ? (
              <div role="status" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <p className="type-body-strong text-ink">{copy.emptyContextTitle}</p>
                <p className="type-caption text-ink-muted">{copy.emptyContextHint}</p>
              </div>
            ) : null}

            {loadState === 'ready' && guides.length > 0 && filteredGuides.length === 0 ? (
              <div role="status" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <p className="type-body-strong text-ink">{copy.emptySearchTitle}</p>
                <p className="type-caption text-ink-muted">{copy.emptySearchHint}</p>
                <Button type="button" variant="outline" onClick={() => setSearchQuery('')} className="min-h-11">
                  {copy.clearSearch}
                </Button>
              </div>
            ) : null}

            {loadState === 'ready' && filteredGuides.length > 0
              ? filteredGuides.map((guide) => {
                  const headingId = `adm-help-guide-${guide.slug}`
                  const formattedDate = formatPublishedDate(guide.publishedAt, activeLocale)
                  return (
                    <article
                      key={guide.slug}
                      data-guide-slug={guide.slug}
                      aria-labelledby={headingId}
                      className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
                    >
                      <div className="space-y-1">
                        <h3 id={headingId} className="type-h3 text-ink">
                          {guide.title}
                        </h3>
                        {formattedDate ? (
                          <p className="type-caption text-ink-subtle">
                            {copy.publishedAtLabel} <time dateTime={guide.publishedAt}>{formattedDate}</time>
                          </p>
                        ) : null}
                      </div>

                      <div className="mt-2.5 space-y-2">{renderGuideMarkdownLines(guide.bodyMd)}</div>

                      <GuideFeedbackCard guide={guide} contextKey={resolvedContext} copy={copy} />
                    </article>
                  )
                })
              : null}
          </div>

          <footer className="border-t border-line bg-canvas px-5 py-4">
            <p className="mb-2.5 type-caption text-ink-muted">{copy.ticketsLinkHint}</p>
            <a
              href={ticketsHref}
              data-help-tickets-link=""
              onClick={closeDrawer}
              className="ui-interactive inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              <span>{copy.ticketsLinkLabel}</span>
              <Icon name="arrowRight" size={15} />
            </a>
          </footer>
        </div>
      </dialog>
    </>
  )
}
