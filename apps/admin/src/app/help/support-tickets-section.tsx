'use client'

import { type FormEvent, type RefObject, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { analyzeHelpRedaction, type RedactionKind, type RedactionSegment } from '@/components/ui/help-redaction'
import { SkeletonLine } from '@/components/ui/skeleton'
import {
  buildTicketTimelineSteps,
  formatTicketReferenceCode,
  formatUtcDateTime,
  type HelpHttpErrorKind,
  isValidTicketLookupInput,
  type SupportTicketCategory,
  type SupportTicketPriority,
  type SupportTicketStatus,
  stripInternalUuids,
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  type TicketValidationErrorCode,
  validateSupportTicketDraft,
} from './help-changelog-support-model'
import type zhMessages from './messages.zh-CN.json'

export interface TrackedSupportTicketItem {
  readonly id: string
  readonly ordinal: number
  readonly refCode: string
  readonly subject: string
  readonly category?: SupportTicketCategory
  readonly priority?: SupportTicketPriority
  readonly status: SupportTicketStatus
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
}

export type TicketsListLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready' }
  | { readonly status: 'unwired' }
  | { readonly status: 'degraded'; readonly errorKind: HelpHttpErrorKind }

export type TicketSubmitFeedbackState =
  | { readonly status: 'idle' }
  | { readonly status: 'submitting' }
  | { readonly status: 'submitted'; readonly deduplicated: boolean; readonly refCode: string }
  | { readonly status: 'error'; readonly errorKind: HelpHttpErrorKind }

export interface SupportTicketsSectionProps {
  readonly copy: typeof zhMessages
  readonly subjectInputRef: RefObject<HTMLInputElement | null>
  readonly category: SupportTicketCategory
  readonly priority: SupportTicketPriority
  readonly subject: string
  readonly body: string
  readonly redactSensitive: boolean
  readonly listLoadState: TicketsListLoadState
  readonly submitState: TicketSubmitFeedbackState
  readonly trackedTickets: readonly TrackedSupportTicketItem[]
  readonly refreshingTicketId: string | null
  readonly lookupBusy: boolean
  readonly isolationAlert: { readonly kind: 'not_found' | 'forbidden' | 'login' | 'unavailable' } | null
  readonly onCategoryChange: (next: SupportTicketCategory) => void
  readonly onPriorityChange: (next: SupportTicketPriority) => void
  readonly onSubjectChange: (next: string) => void
  readonly onBodyChange: (next: string) => void
  readonly onRedactToggle: (next: boolean) => void
  readonly onRetryList: () => void
  readonly onSubmitCreate: () => Promise<boolean>
  readonly onRefreshTicketStatus: (ticketId: string) => Promise<void>
  readonly onLookupTicketById: (ticketId: string) => Promise<boolean>
}

function renderRedactionHighlights(segments: readonly RedactionSegment[], kindLabels: Readonly<Record<RedactionKind, string>>) {
  return segments.map((seg, index) => {
    const key = `${index}-${seg.redacted ? seg.kind : 'plain'}`
    if (!seg.redacted || !seg.kind) {
      return <span key={key}>{stripInternalUuids(seg.text)}</span>
    }
    return (
      <mark
        key={key}
        data-redaction-kind={seg.kind}
        title={kindLabels[seg.kind]}
        className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-1.5 py-0.5 font-mono text-xs font-medium text-warn"
      >
        {seg.text}
      </mark>
    )
  })
}

function resolveTicketStatusBadgeClass(status: SupportTicketStatus): string {
  switch (status) {
    case 'OPEN':
      return 'bg-info-soft text-info'
    case 'WAITING_CUSTOMER':
      return 'bg-warn-soft text-warn'
    case 'RESOLVED':
      return 'bg-ok-soft text-ok'
    case 'CLOSED':
      return 'bg-surface-muted text-ink-muted'
  }
}

export function SupportTicketsSection({
  copy,
  subjectInputRef,
  category,
  priority,
  subject,
  body,
  redactSensitive,
  listLoadState,
  submitState,
  trackedTickets,
  refreshingTicketId,
  lookupBusy,
  isolationAlert,
  onCategoryChange,
  onPriorityChange,
  onSubjectChange,
  onBodyChange,
  onRedactToggle,
  onRetryList,
  onSubmitCreate,
  onRefreshTicketStatus,
  onLookupTicketById,
}: SupportTicketsSectionProps) {
  const baseId = useId()
  const prioritySelectId = `${baseId}-priority`
  const subjectFieldId = `${baseId}-subject`
  const subjectHintId = `${baseId}-subject-hint`
  const subjectErrorId = `${baseId}-subject-error`
  const bodyFieldId = `${baseId}-body`
  const bodyHintId = `${baseId}-body-hint`
  const bodyErrorId = `${baseId}-body-error`
  const lookupInputId = `${baseId}-lookup-id`
  const lookupHintId = `${baseId}-lookup-hint`
  const lookupErrorId = `${baseId}-lookup-error`

  const bodyTextareaRef = useRef<HTMLTextAreaElement>(null)
  const lookupInputRef = useRef<HTMLInputElement>(null)

  const [fieldErrors, setFieldErrors] = useState<Partial<Record<'category' | 'priority' | 'subject' | 'body', TicketValidationErrorCode>>>({})
  const [lookupInput, setLookupInput] = useState<string>('')
  const [lookupError, setLookupError] = useState<boolean>(false)

  const redactionPreview = useMemo(() => analyzeHelpRedaction(body), [body])
  const redactionKindMap = useMemo<Readonly<Record<RedactionKind, string>>>(
    () => ({
      email: copy.support.redactionLabels.emailLabel,
      phone: copy.support.redactionLabels.phoneLabel,
      credential: copy.support.redactionLabels.authLabel,
    }),
    [copy.support.redactionLabels.authLabel, copy.support.redactionLabels.emailLabel, copy.support.redactionLabels.phoneLabel],
  )

  const handleSubjectInput = (value: string) => {
    onSubjectChange(value)
    if (fieldErrors.subject) {
      const nextCheck = validateSupportTicketDraft({ category, priority, subject: value, body })
      if (!nextCheck.errors.subject) {
        setFieldErrors((prev) => ({ ...prev, subject: undefined }))
      }
    }
  }

  const handleBodyInput = (value: string) => {
    onBodyChange(value)
    if (fieldErrors.body) {
      const nextCheck = validateSupportTicketDraft({ category, priority, subject, body: value })
      if (!nextCheck.errors.body) {
        setFieldErrors((prev) => ({ ...prev, body: undefined }))
      }
    }
  }

  const handleFieldBlur = (field: 'subject' | 'body') => {
    const check = validateSupportTicketDraft({ category, priority, subject, body })
    if (field === 'subject' && subject.length > 0) {
      setFieldErrors((prev) => ({ ...prev, subject: check.errors.subject }))
    }
    if (field === 'body' && body.length > 0) {
      setFieldErrors((prev) => ({ ...prev, body: check.errors.body }))
    }
  }

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const check = validateSupportTicketDraft({ category, priority, subject, body })
    setFieldErrors(check.errors)
    if (!check.valid) {
      if (check.errors.subject) {
        subjectInputRef.current?.focus()
      } else if (check.errors.body) {
        bodyTextareaRef.current?.focus()
      }
      return
    }
    const ok = await onSubmitCreate()
    if (ok) {
      setFieldErrors({})
    }
  }

  const handleLookupSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const candidate = lookupInput.trim()
    if (!isValidTicketLookupInput(candidate)) {
      setLookupError(true)
      lookupInputRef.current?.focus()
      return
    }
    setLookupError(false)
    const ok = await onLookupTicketById(candidate)
    // 无论查询成功或被跨成员隔离拦截，均立即清空输入框，防止原始内部 UUID 驻留 DOM
    setLookupInput('')
    if (!ok) {
      lookupInputRef.current?.focus()
    }
  }

  // A link from another admin page arrives before this section exists, so the browser's own jump to #help-support-tickets
  // finds nothing; do it once the section is there
  const sectionRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (window.location.hash === '#help-support-tickets') sectionRef.current?.scrollIntoView()
  }, [])

  const isSubmitting = submitState.status === 'submitting'

  return (
    <section
      ref={sectionRef}
      id="help-support-tickets"
      aria-labelledby="support-tickets-heading"
      data-support-tickets-section
      className="space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="space-y-1">
        <h2 id="support-tickets-heading" className="type-h2 text-ink">
          {copy.support.heading}
        </h2>
        <p className="type-body text-ink-muted">{copy.support.description}</p>
      </div>

      {/* GET /api/support/tickets 批量列表状态提示 */}
      {listLoadState.status === 'loading' ? (
        <div role="status" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4">
          <p className="text-sm text-ink-muted">{copy.common.loading}</p>
          <SkeletonLine className="h-4 w-1/2 max-w-full motion-reduce:animate-none" />
        </div>
      ) : listLoadState.status === 'unwired' ? (
        <div
          role="status"
          data-tickets-list-state="unwired"
          className="rounded-[var(--radius-card)] border border-info/30 bg-info-soft px-4 py-3 text-xs text-info"
        >
          {copy.support.unwiredListBanner}
        </div>
      ) : listLoadState.status === 'degraded' ? (
        <div role="alert" className="space-y-3 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-4 text-sm text-danger">
          <p>
            {listLoadState.errorKind === 'login'
              ? copy.common.loginRequired
              : listLoadState.errorKind === 'forbidden'
                ? copy.common.forbidden
                : copy.common.unavailable}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {listLoadState.errorKind === 'login' ? (
              <Button asChild variant="outline" className="min-h-11">
                <a href="/login" className="min-h-11">
                  {copy.common.goToLogin}
                </a>
              </Button>
            ) : listLoadState.errorKind !== 'forbidden' ? (
              <Button type="button" variant="outline" data-retry-source="supportTickets" onClick={onRetryList} className="min-h-11">
                {copy.common.retry}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* 左栏：创建支持工单表单 */}
        <form
          action="/api/support/tickets"
          method="POST"
          data-ticket-create-form
          aria-labelledby={`${baseId}-create-heading`}
          noValidate
          onSubmit={(event) => void handleCreateSubmit(event)}
          className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4 md:p-5"
        >
          <h3 id={`${baseId}-create-heading`} className="text-base font-semibold text-ink">
            {copy.support.createHeading}
          </h3>

          {/* 问题分类（MWG 2-5 互斥选项使用原生 radio） */}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-ink">{copy.support.categoryLegend}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {TICKET_CATEGORIES.map((cat) => {
                const checked = category === cat
                return (
                  <label
                    key={cat}
                    className={`ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border px-3 py-2 text-sm ${
                      checked ? 'border-brand bg-brand-soft font-medium text-brand' : 'border-line bg-surface text-ink'
                    }`}
                  >
                    <input type="radio" name="category" value={cat} checked={checked} onChange={() => onCategoryChange(cat)} className="size-4 shrink-0" />
                    <span>{copy.support.categories[cat]}</span>
                  </label>
                )
              })}
            </div>
          </fieldset>

          {/* 优先级选择 */}
          <div className="space-y-1.5">
            <label htmlFor={prioritySelectId} className="block text-sm font-medium text-ink">
              {copy.support.priorityLabel}
            </label>
            <select
              id={prioritySelectId}
              name="priority"
              value={priority}
              onChange={(event) => onPriorityChange(event.target.value as SupportTicketPriority)}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              {TICKET_PRIORITIES.map((prio) => (
                <option key={prio} value={prio}>
                  {copy.support.priorities[prio]}
                </option>
              ))}
            </select>
          </div>

          {/* 工单主题 */}
          <div className="space-y-1.5">
            <label htmlFor={subjectFieldId} className="block text-sm font-medium text-ink">
              {copy.support.subjectLabel} <span aria-hidden="true">*</span>
            </label>
            <p id={subjectHintId} className="text-xs text-ink-muted">
              {copy.support.subjectHint}
            </p>
            <input
              ref={subjectInputRef}
              id={subjectFieldId}
              type="text"
              name="subject"
              required
              maxLength={200}
              value={subject}
              aria-invalid={fieldErrors.subject ? 'true' : 'false'}
              aria-describedby={fieldErrors.subject ? `${subjectHintId} ${subjectErrorId}` : subjectHintId}
              onChange={(event) => handleSubjectInput(event.target.value)}
              onBlur={() => handleFieldBlur('subject')}
              placeholder={copy.support.subjectPlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-sm text-ink placeholder:text-ink-subtle"
            />
            {fieldErrors.subject ? (
              <p id={subjectErrorId} role="alert" className="text-xs font-medium text-danger">
                {copy.support.validation[fieldErrors.subject]}
              </p>
            ) : null}
          </div>

          {/* 问题详情 */}
          <div className="space-y-1.5">
            <label htmlFor={bodyFieldId} className="block text-sm font-medium text-ink">
              {copy.support.bodyLabel} <span aria-hidden="true">*</span>
            </label>
            <p id={bodyHintId} className="text-xs text-ink-muted">
              {copy.support.bodyHint}
            </p>
            <textarea
              ref={bodyTextareaRef}
              id={bodyFieldId}
              name="body"
              required
              rows={5}
              maxLength={8000}
              value={body}
              aria-invalid={fieldErrors.body ? 'true' : 'false'}
              aria-describedby={fieldErrors.body ? `${bodyHintId} ${bodyErrorId}` : bodyHintId}
              onChange={(event) => handleBodyInput(event.target.value)}
              onBlur={() => handleFieldBlur('body')}
              placeholder={copy.support.bodyPlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-subtle"
            />
            {fieldErrors.body ? (
              <p id={bodyErrorId} role="alert" className="text-xs font-medium text-danger">
                {copy.support.validation[fieldErrors.body]}
              </p>
            ) : null}
          </div>

          {/* 敏感片段自动脱敏高亮预览 */}
          {redactionPreview.hasRedactions ? (
            <div data-redaction-preview className="space-y-2.5 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-xs text-ink">
              <p className="font-semibold text-warn">{copy.support.redactionTitle}</p>
              <p className="text-ink-muted">{copy.support.redactionHint}</p>
              <div className="whitespace-pre-wrap rounded-[var(--radius-control)] border border-line bg-surface p-2.5 leading-relaxed text-ink [overflow-wrap:anywhere]">
                {renderRedactionHighlights(redactionPreview.segments, redactionKindMap)}
              </div>
              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-xs font-medium text-ink">
                <input
                  type="checkbox"
                  name="redactSensitive"
                  checked={redactSensitive}
                  onChange={(event) => onRedactToggle(event.target.checked)}
                  className="size-4 shrink-0"
                />
                <span>{copy.support.redactionToggleLabel}</span>
              </label>
            </div>
          ) : null}

          {/* 提交反馈提示 */}
          {submitState.status === 'submitted' ? (
            <div
              role="status"
              data-ticket-submit-receipt={submitState.refCode}
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok"
            >
              {submitState.deduplicated ? copy.support.submitDeduplicated : copy.support.submitSuccess} ({copy.support.referencePrefix}
              {submitState.refCode})
            </div>
          ) : submitState.status === 'error' ? (
            <div role="alert" className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs text-danger">
              <p>
                {submitState.errorKind === 'login'
                  ? copy.common.loginRequired
                  : submitState.errorKind === 'forbidden'
                    ? copy.common.forbidden
                    : submitState.errorKind === 'conflict'
                      ? copy.support.submitConflict
                      : copy.common.unavailable}
              </p>
              {submitState.errorKind === 'login' ? (
                <Button asChild variant="outline" size="sm" className="min-h-11">
                  <a href="/login" className="min-h-11">
                    {copy.common.goToLogin}
                  </a>
                </Button>
              ) : null}
            </div>
          ) : null}

          <Button type="submit" variant="default" disabled={isSubmitting} className="ui-press-primary min-h-11 w-full sm:w-auto">
            {isSubmitting ? copy.support.submittingAction : copy.support.submitAction}
          </Button>
        </form>

        {/* 右栏：按编号查询 + 本人工单状态时间线追踪 */}
        <div className="space-y-5">
          <form
            action="/api/support/tickets"
            method="GET"
            data-ticket-lookup-form
            aria-labelledby={`${baseId}-lookup-heading`}
            noValidate
            onSubmit={(event) => void handleLookupSubmit(event)}
            className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface-muted p-4"
          >
            <h3 id={`${baseId}-lookup-heading`} className="text-base font-semibold text-ink">
              {copy.support.lookupHeading}
            </h3>
            <div className="space-y-1.5">
              <label htmlFor={lookupInputId} className="block text-sm font-medium text-ink">
                {copy.support.lookupLabel}
              </label>
              <p id={lookupHintId} className="text-xs text-ink-muted">
                {copy.support.lookupHint}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={lookupInputRef}
                  id={lookupInputId}
                  type="text"
                  name="ticketId"
                  value={lookupInput}
                  aria-invalid={lookupError ? 'true' : 'false'}
                  aria-describedby={lookupError ? `${lookupHintId} ${lookupErrorId}` : lookupHintId}
                  onChange={(event) => {
                    setLookupInput(event.target.value)
                    if (lookupError) setLookupError(false)
                  }}
                  placeholder={copy.support.lookupPlaceholder}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle"
                />
                <Button type="submit" variant="outline" disabled={lookupBusy} className="min-h-11">
                  {lookupBusy ? copy.support.lookupLoadingAction : copy.support.lookupAction}
                </Button>
              </div>
              {lookupError ? (
                <p id={lookupErrorId} role="alert" className="text-xs font-medium text-danger">
                  {copy.support.validation.lookup_invalid}
                </p>
              ) : null}
            </div>
          </form>

          {/* 权限隔离或状态查询告警 */}
          {isolationAlert ? (
            <div
              role="alert"
              data-ticket-isolation-alert
              data-error-kind={isolationAlert.kind}
              className="space-y-2 rounded-[var(--radius-card)] border border-danger/30 bg-danger-soft p-3.5 text-xs text-danger"
            >
              <p>
                {isolationAlert.kind === 'not_found'
                  ? copy.support.isolationNotFound
                  : isolationAlert.kind === 'forbidden'
                    ? copy.support.isolationForbidden
                    : isolationAlert.kind === 'login'
                      ? copy.common.loginRequired
                      : copy.common.unavailable}
              </p>
              {isolationAlert.kind === 'login' ? (
                <Button asChild variant="outline" size="sm" className="min-h-11">
                  <a href="/login" className="min-h-11">
                    {copy.common.goToLogin}
                  </a>
                </Button>
              ) : null}
            </div>
          ) : null}

          {/* 本人工单时间线卡片列表（全程使用短参考编码 refCode，绝不向 DOM 输出原始 UUID） */}
          <div className="space-y-3">
            <h3 className="text-base font-semibold text-ink">{copy.support.trackerHeading}</h3>
            {trackedTickets.length === 0 ? (
              <div role="status" className="rounded-[var(--radius-card)] border border-line bg-surface-muted p-4 text-sm text-ink-muted">
                {copy.support.emptyTracked}
              </div>
            ) : (
              <div className="space-y-4">
                {trackedTickets.map((ticket) => {
                  const safeRef = ticket.refCode || formatTicketReferenceCode(ticket.id, ticket.ordinal)
                  const safeSubject = stripInternalUuids(ticket.subject)
                  const isRefreshing = refreshingTicketId === ticket.id
                  const timelineSteps = buildTicketTimelineSteps({
                    status: ticket.status,
                    firstResponseDueAt: ticket.firstResponseDueAt,
                    firstRespondedAt: ticket.firstRespondedAt,
                  })

                  return (
                    <article
                      key={ticket.id}
                      data-tracked-ticket-card={safeRef}
                      data-ticket-status={ticket.status}
                      className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2.5">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="inline-flex items-center rounded-full border border-line-strong bg-surface-muted px-2.5 py-0.5 font-mono font-semibold text-ink">
                              {copy.support.referencePrefix}
                              {safeRef}
                            </span>
                            <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 font-medium ${resolveTicketStatusBadgeClass(ticket.status)}`}>
                              {copy.support.statuses[ticket.status]}
                            </span>
                            {ticket.category ? (
                              <span className="inline-flex items-center rounded-full bg-surface-muted px-2.5 py-0.5 text-ink-muted">
                                {copy.support.categories[ticket.category]}
                              </span>
                            ) : null}
                          </div>
                          <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{safeSubject}</p>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isRefreshing}
                          data-action="refresh-ticket-status"
                          onClick={() => void onRefreshTicketStatus(ticket.id)}
                          className="min-h-11"
                        >
                          {isRefreshing ? copy.support.refreshingStatusAction : copy.support.refreshStatusAction}
                        </Button>
                      </div>

                      {/* 4 阶段处理里程碑时间线（在 first_response 阶段内嵌真实 SLA <time> 里程碑，空值绝不伪造 <time>） */}
                      <ol data-ticket-timeline={safeRef} aria-label={copy.support.timelineLabel} className="space-y-2.5">
                        {timelineSteps.map((step) => {
                          const dotClass =
                            step.state === 'completed'
                              ? 'bg-ok text-on-brand'
                              : step.state === 'current'
                                ? 'bg-brand text-on-brand'
                                : 'bg-surface-muted text-ink-subtle'
                          return (
                            <li
                              key={step.key}
                              data-timeline-step={step.key}
                              data-timeline-state={step.state}
                              aria-current={step.state === 'current' ? 'step' : undefined}
                              className="space-y-1.5 rounded-[var(--radius-control)] bg-surface-muted px-3 py-2 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="flex min-w-0 items-center gap-2">
                                  <span aria-hidden="true" className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full ${dotClass}`}>
                                    {step.state === 'completed' ? <Icon name="check" size={12} /> : <Icon name="clock" size={12} />}
                                  </span>
                                  <span className={step.state === 'upcoming' ? 'text-ink-muted' : 'font-medium text-ink'}>
                                    {copy.support.timelineSteps[step.key]}
                                  </span>
                                </span>
                                <span className="shrink-0 text-ink-muted">{copy.support.timelineStates[step.state]}</span>
                              </div>

                              {step.key === 'first_response' ? (
                                <div className="grid grid-cols-1 gap-1.5 pl-7 text-xs sm:grid-cols-2">
                                  <div>
                                    <span className="text-ink-muted">{copy.support.slaDueLabel} </span>
                                    {ticket.firstResponseDueAt ? (
                                      <time dateTime={ticket.firstResponseDueAt} className="font-medium text-ink tabular-nums">
                                        {formatUtcDateTime(ticket.firstResponseDueAt)}
                                      </time>
                                    ) : (
                                      <span className="text-ink-muted">{copy.support.slaDuePending}</span>
                                    )}
                                  </div>
                                  <div>
                                    <span className="text-ink-muted">{copy.support.slaRespondedLabel} </span>
                                    {ticket.firstRespondedAt ? (
                                      <time dateTime={ticket.firstRespondedAt} className="font-medium text-ink tabular-nums">
                                        {formatUtcDateTime(ticket.firstRespondedAt)}
                                      </time>
                                    ) : (
                                      <span className="text-ink-muted">{copy.support.slaRespondedPending}</span>
                                    )}
                                  </div>
                                </div>
                              ) : null}
                            </li>
                          )
                        })}
                      </ol>
                    </article>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
