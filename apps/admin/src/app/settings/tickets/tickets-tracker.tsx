'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { analyzeHelpRedaction, type RedactionKind, type RedactionSegment } from '@/components/ui/help-redaction'
import { SkeletonLine } from '@/components/ui/skeleton'
import enCopy from './messages/tickets.en.json'
import zhCopy from './messages/tickets.zh-CN.json'
import { TicketThread, type TicketThreadData } from './ticket-thread'

const CATEGORIES = ['GENERAL', 'SITE'] as const
type TicketCategory = (typeof CATEGORIES)[number]

const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const
type TicketPriority = (typeof PRIORITIES)[number]

const TICKET_STATUSES = ['OPEN', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED'] as const
type TicketStatus = (typeof TICKET_STATUSES)[number]

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const TICKET_REF_RE = /^(?:Ref\s+)?TKT-(?:\d{1,4}-)?([a-f0-9]{6,12})$/i
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

function matchesTicketLookupToken(ticketId: string, token: string): boolean {
  const trimmed = token.trim()
  if (UUID_RE.test(trimmed)) {
    return ticketId.toLowerCase() === trimmed.toLowerCase()
  }
  const refMatch = TICKET_REF_RE.exec(trimmed)
  if (!refMatch?.[1]) return false
  const hexOnly = ticketId.replace(/[^a-f0-9]/gi, '').toLowerCase()
  return hexOnly.endsWith(refMatch[1].toLowerCase())
}

function formatShortTicketRef(ticketId: string): string {
  const hexOnly = ticketId.replace(/[^a-f0-9]/gi, '').toUpperCase()
  return hexOnly.length >= 6 ? `TKT-${hexOnly.slice(-6)}` : ticketId
}

const nullableIsoTimestampSchema = z
  .string()
  .refine((value) => ISO_TIMESTAMP_PATTERN.test(value) && !Number.isNaN(Date.parse(value)), {
    message: 'invalid_iso_timestamp',
  })
  .nullable()

const ticketReceiptSchema = z.strictObject({
  id: z.uuid(),
  status: z.enum(TICKET_STATUSES),
})

const ticketProgressSchema = z.strictObject({
  status: z.enum(TICKET_STATUSES),
  firstResponseDueAt: nullableIsoTimestampSchema,
  firstRespondedAt: nullableIsoTimestampSchema,
})

const ticketListItemSchema = z.object({
  id: z.uuid(),
  subject: z.string().min(1).max(200).optional(),
  category: z.enum(CATEGORIES).optional(),
  priority: z.enum(PRIORITIES).optional(),
  status: z.enum(TICKET_STATUSES),
  firstResponseDueAt: nullableIsoTimestampSchema.optional(),
  firstRespondedAt: nullableIsoTimestampSchema.optional(),
})

const ticketListResponseSchema = z.object({
  items: z.array(ticketListItemSchema),
})

type ListLoadState = 'loading' | 'ready' | 'unwired' | 'login' | 'forbidden' | 'unavailable'
type SubmitPhase = 'idle' | 'submitting' | 'login' | 'forbidden' | 'conflict' | 'rejected' | 'unavailable'
type IsolationErrorKind = 'login' | 'forbidden' | 'not_found' | 'unavailable'

interface TrackedTicketRecord {
  readonly id: string
  readonly subject: string
  readonly category?: TicketCategory
  readonly priority?: TicketPriority
  readonly status: TicketStatus
  readonly firstResponseDueAt: string | null
  readonly firstRespondedAt: string | null
  readonly deduplicated?: boolean
  readonly progressSynced?: boolean
}

function makeIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `tkt-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

function formatUtcTimestamp(iso: string, locale: EnabledAdminLocale): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
    timeZoneName: 'short',
  }).format(new Date(iso))
}

function renderHighlightedSegments(segments: readonly RedactionSegment[], kindLabels: Readonly<Record<RedactionKind, string>>) {
  return segments.map((seg, index) => {
    const key = `${index}-${seg.text.slice(0, 16)}`
    if (!seg.redacted || !seg.kind) {
      return <span key={key}>{seg.text}</span>
    }
    return (
      <mark
        key={key}
        data-redaction-kind={seg.kind}
        title={kindLabels[seg.kind]}
        className="rounded border border-warn/30 bg-warn-soft px-1 py-0.5 font-mono text-xs font-medium text-warn"
      >
        {seg.text}
      </mark>
    )
  })
}

export function TicketsTracker({
  locale,
  summaries,
  canSubmit = true,
}: {
  locale: EnabledAdminLocale
  summaries?: Readonly<Record<string, { subject: string; category: string; priority: string }>>
  canSubmit?: boolean
}) {
  const copy = locale === 'en' ? enCopy : zhCopy
  const [openThreadId, setOpenThreadId] = useState<string | null>(null)
  const baseId = useId()

  const redactionKindLabels = useMemo<Readonly<Record<RedactionKind, string>>>(
    () => ({
      email: copy.redactionEmailLabel,
      phone: copy.redactionPhoneLabel,
      credential: copy.redactionAuthLabel,
    }),
    [copy.redactionAuthLabel, copy.redactionEmailLabel, copy.redactionPhoneLabel],
  )

  // 批量列表探测状态
  const [listState, setListState] = useState<ListLoadState>('loading')
  const [listReloadTick, setListReloadTick] = useState(0)
  const listEpochRef = useRef(0)

  // 已核验归属本人的工单列表
  const [tickets, setTickets] = useState<readonly TrackedTicketRecord[]>([])
  const [refreshingTicketId, setRefreshingTicketId] = useState<string | null>(null)
  const [isolationAlert, setIsolationAlert] = useState<{ kind: IsolationErrorKind; message: string } | null>(null)

  // 按编号查询状态
  const [lookupId, setLookupId] = useState('')
  const [lookupTouched, setLookupTouched] = useState(false)
  const [lookupAttempted, setLookupAttempted] = useState(false)
  const [lookupLoading, setLookupLoading] = useState(false)
  const lookupInputRef = useRef<HTMLInputElement>(null)

  // 新建工单表单状态
  const [category, setCategory] = useState<TicketCategory>('GENERAL')
  const [priority, setPriority] = useState<TicketPriority>('NORMAL')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [applyRedaction, setApplyRedaction] = useState(true)
  const [subjectTouched, setSubjectTouched] = useState(false)
  const [bodyTouched, setBodyTouched] = useState(false)
  const [submitAttempted, setSubmitAttempted] = useState(false)
  const [submitPhase, setSubmitPhase] = useState<SubmitPhase>('idle')

  const subjectRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const submitControllerRef = useRef<AbortController | null>(null)
  const submitInFlightRef = useRef(false)
  const statusControllerRef = useRef<AbortController | null>(null)
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(null)

  useEffect(
    () => () => {
      submitControllerRef.current?.abort()
      statusControllerRef.current?.abort()
      submitInFlightRef.current = false
    },
    [],
  )

  // 探测 GET /api/support/tickets（若返回 404/405/501 诚实提示全量历史列表待接入；若 401/403 立即隔离清空缓存）
  // biome-ignore lint/correctness/useExhaustiveDependencies: listReloadTick 显式触发手动刷新列表
  useEffect(() => {
    const epoch = listEpochRef.current + 1
    listEpochRef.current = epoch
    const controller = new AbortController()
    setListState('loading')

    const fetchList = async () => {
      try {
        const response = await fetch('/api/support/tickets', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        })
        if (listEpochRef.current !== epoch || controller.signal.aborted) return

        if (response.status === 404 || response.status === 405 || response.status === 501) {
          setListState('unwired')
          return
        }
        if (response.status === 401) {
          setTickets([])
          setListState('login')
          return
        }
        if (response.status === 403) {
          setTickets([])
          setListState('forbidden')
          return
        }
        if (response.status !== 200) {
          setListState('unavailable')
          return
        }

        const rawJson: unknown = await response.json()
        if (listEpochRef.current !== epoch || controller.signal.aborted) return
        const parsed = ticketListResponseSchema.safeParse(rawJson)
        if (!parsed.success) {
          setListState('unavailable')
          return
        }

        setTickets((prev) => {
          const byId = new Map<string, TrackedTicketRecord>()
          for (const item of parsed.data.items) {
            const known = prev.find((local) => local.id === item.id)
            const summary = summaries?.[item.id]
            byId.set(item.id, {
              id: item.id,
              subject: item.subject ?? summary?.subject ?? known?.subject ?? copy.verifiedByLookupSubject,
              category: item.category ?? CATEGORIES.find((value) => value === summary?.category) ?? known?.category,
              priority: item.priority ?? PRIORITIES.find((value) => value === summary?.priority) ?? known?.priority,
              status: item.status,
              firstResponseDueAt: item.firstResponseDueAt ?? null,
              firstRespondedAt: item.firstRespondedAt ?? null,
            })
          }
          for (const local of prev) {
            if (!byId.has(local.id)) {
              byId.set(local.id, local)
            }
          }
          return Array.from(byId.values())
        })
        setListState('ready')
      } catch {
        if (listEpochRef.current === epoch && !controller.signal.aborted) {
          setListState('unavailable')
        }
      }
    }

    void fetchList()
    return () => {
      controller.abort()
    }
  }, [copy.verifiedByLookupSubject, listReloadTick, summaries])

  const handleThreadLoaded = useCallback((ticketId: string, data: TicketThreadData) => {
    setTickets((prev) =>
      prev.map((item) =>
        item.id === ticketId
          ? {
              ...item,
              subject: data.subject,
              category: CATEGORIES.find((value) => value === data.category) ?? item.category,
              priority: PRIORITIES.find((value) => value === data.priority) ?? item.priority,
              status: data.status,
            }
          : item,
      ),
    )
  }, [])

  const subjectPreview = useMemo(() => analyzeHelpRedaction(subject), [subject])
  const bodyPreview = useMemo(() => analyzeHelpRedaction(body), [body])
  const hasAnyRedactions = subjectPreview.hasRedactions || bodyPreview.hasRedactions

  const totalCounts = useMemo<Readonly<Record<RedactionKind, number>>>(
    () => ({
      email: subjectPreview.counts.email + bodyPreview.counts.email,
      phone: subjectPreview.counts.phone + bodyPreview.counts.phone,
      credential: subjectPreview.counts.credential + bodyPreview.counts.credential,
    }),
    [bodyPreview.counts, subjectPreview.counts],
  )

  const effectiveSubject = (applyRedaction && subjectPreview.hasRedactions ? subjectPreview.redactedText : subject).trim()
  const effectiveBody = (applyRedaction && bodyPreview.hasRedactions ? bodyPreview.redactedText : body).trim()

  const subjectValid = effectiveSubject.length > 0 && effectiveSubject.length <= 200
  const bodyValid = effectiveBody.length > 0 && effectiveBody.length <= 8000
  const subjectInvalid = (subjectTouched || submitAttempted) && !subjectValid
  const bodyInvalid = (bodyTouched || submitAttempted) && !bodyValid

  const trimmedLookupId = lookupId.trim()
  const lookupValid = UUID_RE.test(trimmedLookupId) || TICKET_REF_RE.test(trimmedLookupId)
  const lookupInvalid = (lookupTouched || lookupAttempted) && !lookupValid

  const ticketsRef = useRef<readonly TrackedTicketRecord[]>([])
  ticketsRef.current = tickets

  const markDraftMutated = () => {
    operationRef.current = null
    if (submitPhase !== 'idle' && submitPhase !== 'submitting') {
      setSubmitPhase('idle')
    }
  }

  const syncTicketStatus = useCallback(
    async (targetId: string, source: 'refresh' | 'lookup') => {
      const rawToken = targetId.trim()
      if (!UUID_RE.test(rawToken) && !TICKET_REF_RE.test(rawToken)) return

      const matchedLocal = ticketsRef.current.find((item) => matchesTicketLookupToken(item.id, rawToken))
      const matchedSummaryId = !matchedLocal && summaries ? Object.keys(summaries).find((key) => matchesTicketLookupToken(key, rawToken)) : undefined
      const normalizedId = UUID_RE.test(rawToken)
        ? rawToken
        : matchedLocal && UUID_RE.test(matchedLocal.id)
          ? matchedLocal.id
          : matchedSummaryId && UUID_RE.test(matchedSummaryId)
            ? matchedSummaryId
            : rawToken.replace(/^Ref\s+/i, '').toUpperCase()

      statusControllerRef.current?.abort()
      const controller = new AbortController()
      statusControllerRef.current = controller

      if (source === 'lookup') {
        setLookupLoading(true)
      } else {
        setRefreshingTicketId(normalizedId)
      }
      setIsolationAlert(null)

      try {
        const response = await fetch(`/api/support/tickets/${encodeURIComponent(normalizedId)}/status`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        })
        if (statusControllerRef.current !== controller) return

        if (response.status === 401) {
          setTickets([])
          setIsolationAlert({ kind: 'login', message: copy.isolationLogin })
          return
        }
        if (response.status === 403) {
          // 权限隔离：无权成员或已停权成员查询/刷新时立即移除该工单本地缓存，绝不保留原主题或时间线
          setTickets((prev) => prev.filter((item) => !matchesTicketLookupToken(item.id, rawToken) && item.id.toLowerCase() !== normalizedId.toLowerCase()))
          setIsolationAlert({ kind: 'forbidden', message: copy.isolationForbidden })
          return
        }
        if (response.status === 404) {
          // 归属隔离：非本人工单或不存在时立即驱逐界面缓存，防止同会话换成员残留他人内容
          setTickets((prev) => prev.filter((item) => !matchesTicketLookupToken(item.id, rawToken) && item.id.toLowerCase() !== normalizedId.toLowerCase()))
          setIsolationAlert({ kind: 'not_found', message: copy.isolationNotFound })
          return
        }
        if (response.status !== 200) {
          setIsolationAlert({ kind: 'unavailable', message: copy.isolationUnavailable })
          return
        }

        const rawJson: unknown = await response.json()
        if (statusControllerRef.current !== controller) return
        const parsed = ticketProgressSchema.safeParse(rawJson)
        if (!parsed.success) {
          setIsolationAlert({ kind: 'unavailable', message: copy.isolationUnavailable })
          return
        }

        setTickets((prev) => {
          const existingIndex = prev.findIndex((item) => matchesTicketLookupToken(item.id, rawToken) || item.id.toLowerCase() === normalizedId.toLowerCase())
          if (existingIndex >= 0) {
            return prev.map((item, idx) =>
              idx === existingIndex
                ? {
                    ...item,
                    status: parsed.data.status,
                    firstResponseDueAt: parsed.data.firstResponseDueAt,
                    firstRespondedAt: parsed.data.firstRespondedAt,
                    progressSynced: true,
                  }
                : item,
            )
          }
          const summary = summaries?.[normalizedId]
          return [
            {
              id: normalizedId,
              subject: summary?.subject ?? copy.verifiedByLookupSubject,
              category: CATEGORIES.find((value) => value === summary?.category),
              priority: PRIORITIES.find((value) => value === summary?.priority),
              status: parsed.data.status,
              firstResponseDueAt: parsed.data.firstResponseDueAt,
              firstRespondedAt: parsed.data.firstRespondedAt,
              progressSynced: true,
            },
            ...prev,
          ]
        })
      } catch {
        if (statusControllerRef.current === controller) {
          setIsolationAlert({ kind: 'unavailable', message: copy.isolationUnavailable })
        }
      } finally {
        if (statusControllerRef.current === controller) {
          statusControllerRef.current = null
          setRefreshingTicketId(null)
          setLookupLoading(false)
        }
      }
    },
    [copy.isolationForbidden, copy.isolationLogin, copy.isolationNotFound, copy.isolationUnavailable, copy.verifiedByLookupSubject, summaries],
  )

  const handleLookupSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (lookupLoading) return
    setLookupAttempted(true)
    if (!lookupValid) {
      lookupInputRef.current?.focus()
      return
    }
    await syncTicketStatus(trimmedLookupId, 'lookup')
  }

  const handleCreateSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitInFlightRef.current || submitPhase === 'submitting') return

    setSubmitAttempted(true)
    if (!subjectValid) {
      subjectRef.current?.focus()
      return
    }
    if (!bodyValid) {
      bodyRef.current?.focus()
      return
    }

    submitInFlightRef.current = true
    const fingerprint = JSON.stringify([category, priority, effectiveSubject, effectiveBody])
    const idempotencyKey = operationRef.current && operationRef.current.fingerprint === fingerprint ? operationRef.current.key : makeIdempotencyKey()
    operationRef.current = { fingerprint, key: idempotencyKey }

    const controller = new AbortController()
    submitControllerRef.current = controller
    setSubmitPhase('submitting')

    try {
      const response = await fetch('/api/support/tickets', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category,
          priority,
          subject: effectiveSubject,
          body: effectiveBody,
          idempotencyKey,
        }),
        signal: controller.signal,
      })
      if (submitControllerRef.current !== controller) return

      if (response.status === 401) {
        setSubmitPhase('login')
        return
      }
      if (response.status === 403) {
        setSubmitPhase('forbidden')
        return
      }
      if (response.status === 409) {
        operationRef.current = null
        setSubmitPhase('conflict')
        return
      }
      if (response.status === 400 || response.status === 413 || response.status === 415) {
        setSubmitPhase('rejected')
        return
      }
      if (response.status !== 201 && response.status !== 200) {
        setSubmitPhase('unavailable')
        return
      }

      const rawJson: unknown = await response.json()
      if (submitControllerRef.current !== controller) return
      const parsed = ticketReceiptSchema.safeParse(rawJson)
      if (!parsed.success) {
        setSubmitPhase('unavailable')
        return
      }

      const newRecord: TrackedTicketRecord = {
        id: parsed.data.id,
        subject: effectiveSubject,
        category,
        priority,
        status: parsed.data.status,
        firstResponseDueAt: null,
        firstRespondedAt: null,
        deduplicated: response.status === 200,
        progressSynced: false,
      }

      setTickets((prev) => [newRecord, ...prev.filter((item) => item.id !== parsed.data.id)])
      setIsolationAlert(null)
      operationRef.current = null
      setSubject('')
      setBody('')
      setSubjectTouched(false)
      setBodyTouched(false)
      setSubmitAttempted(false)
      setSubmitPhase('idle')
    } catch {
      if (submitControllerRef.current === controller) {
        setSubmitPhase('unavailable')
      }
    } finally {
      if (submitControllerRef.current === controller) {
        submitControllerRef.current = null
      }
      submitInFlightRef.current = false
    }
  }

  const subjectId = `${baseId}-subject`
  const subjectHintId = `${baseId}-subject-hint`
  const subjectErrorId = `${baseId}-subject-error`
  const bodyId = `${baseId}-body`
  const bodyHintId = `${baseId}-body-hint`
  const bodyErrorId = `${baseId}-body-error`
  const redactionCheckId = `${baseId}-apply-redaction`
  const lookupInputId = `${baseId}-lookup-id`
  const lookupHintId = `${baseId}-lookup-hint`
  const lookupErrorId = `${baseId}-lookup-error`

  const submitting = submitPhase === 'submitting'
  const submitErrorMessage =
    submitPhase === 'login'
      ? copy.submitLogin
      : submitPhase === 'forbidden'
        ? copy.submitForbidden
        : submitPhase === 'conflict'
          ? copy.submitConflict
          : submitPhase === 'rejected'
            ? copy.submitRejected
            : submitPhase === 'unavailable'
              ? copy.submitUnavailable
              : null

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      {/* 左栏：历史列表状态 + 按编号核验 + 本人已核验工单时间线 */}
      <div className="min-w-0 space-y-6">
        <section
          aria-labelledby={`${baseId}-list-heading`}
          className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id={`${baseId}-list-heading`} className="type-h2 text-ink">
              {copy.listSectionTitle}
            </h2>
            <Button
              type="button"
              variant="outline"
              disabled={listState === 'loading'}
              aria-busy={listState === 'loading' || undefined}
              onClick={() => setListReloadTick((n) => n + 1)}
              className="min-h-11"
            >
              {listState === 'loading' ? copy.listRefreshing : copy.listRefresh}
            </Button>
          </div>

          {listState === 'loading' ? (
            <div
              data-tickets-list-banner=""
              data-list-state="loading"
              aria-busy="true"
              className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
            >
              <progress aria-label={copy.listLoading} className="sr-only" />
              <SkeletonLine className="h-4 w-56 max-w-full motion-reduce:animate-none" />
              <SkeletonLine className="h-4 w-full motion-reduce:animate-none" />
            </div>
          ) : null}

          {listState === 'unwired' ? (
            <div
              role="status"
              data-tickets-list-banner=""
              data-list-state="unwired"
              className="rounded-[var(--radius-control)] border border-info/30 bg-info-soft px-4 py-3 text-xs leading-relaxed text-info"
            >
              {copy.listUnwiredNotice}
            </div>
          ) : null}

          {listState === 'login' || listState === 'forbidden' || listState === 'unavailable' ? (
            <div
              role="alert"
              data-tickets-list-banner=""
              data-list-state={listState}
              className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-xs font-medium text-danger"
            >
              <p>{listState === 'login' ? copy.listLogin : listState === 'forbidden' ? copy.listForbidden : copy.listUnavailable}</p>
              {listState === 'login' ? (
                <Button asChild variant="outline" className="min-h-11">
                  <a href="/login">{copy.signIn}</a>
                </Button>
              ) : null}
            </div>
          ) : null}

          {listState === 'ready' && tickets.length === 0 ? (
            <p
              role="status"
              data-tickets-list-banner=""
              data-list-state="ready"
              className="rounded-[var(--radius-control)] border border-line bg-canvas px-4 py-3 text-xs text-ink-muted"
            >
              {copy.listEmpty}
            </p>
          ) : null}

          {listState === 'ready' && tickets.length > 0 ? <div data-tickets-list-banner="" data-list-state="ready" className="sr-only" /> : null}

          {/* 按本人工单编号精确查询与手动刷新 */}
          <form
            data-ticket-lookup-form=""
            aria-labelledby={`${baseId}-lookup-heading`}
            noValidate
            onSubmit={handleLookupSubmit}
            className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
          >
            <h3 id={`${baseId}-lookup-heading`} className="type-h3 text-ink">
              {copy.lookupHeading}
            </h3>
            <div className="flex flex-col gap-1">
              <label htmlFor={lookupInputId} className="text-xs font-medium text-ink">
                {copy.lookupLabel}
              </label>
              <span id={lookupHintId} className="text-xs text-ink-muted">
                {copy.lookupHint}
              </span>
              <div className="mt-1 flex flex-col gap-2 sm:flex-row">
                <input
                  ref={lookupInputRef}
                  id={lookupInputId}
                  name="ticketId"
                  type="text"
                  required
                  value={lookupId}
                  disabled={lookupLoading}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={copy.lookupPlaceholder}
                  aria-invalid={lookupInvalid ? 'true' : 'false'}
                  aria-describedby={lookupInvalid ? `${lookupHintId} ${lookupErrorId}` : lookupHintId}
                  onChange={(event) => {
                    setLookupId(event.target.value)
                    if (isolationAlert) setIsolationAlert(null)
                  }}
                  onBlur={() => {
                    if (lookupId.length > 0) setLookupTouched(true)
                  }}
                  className="ui-interactive min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-xs text-ink focus-visible:border-brand aria-invalid:border-danger"
                />
                <Button
                  type="submit"
                  variant="outline"
                  data-action="lookup-ticket"
                  disabled={lookupLoading}
                  aria-busy={lookupLoading || undefined}
                  className="min-h-11 shrink-0"
                >
                  {lookupLoading ? copy.lookupSubmitting : copy.lookupSubmit}
                </Button>
              </div>
              {lookupInvalid ? (
                <p id={lookupErrorId} className="text-xs font-medium text-danger">
                  {copy.lookupError}
                </p>
              ) : null}
            </div>
          </form>

          {isolationAlert ? (
            <div
              role="alert"
              data-ticket-isolation-alert=""
              data-error-kind={isolationAlert.kind}
              className="space-y-2 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-4 py-3 text-xs font-medium text-danger"
            >
              <p>{isolationAlert.message}</p>
              {isolationAlert.kind === 'login' ? (
                <Button asChild variant="outline" className="min-h-11">
                  <a href="/login">{copy.signIn}</a>
                </Button>
              ) : null}
            </div>
          ) : null}
        </section>

        {/* 已核验的本人工单卡片与进度时间线 */}
        {tickets.length > 0 ? (
          <section aria-labelledby={`${baseId}-tracked-heading`} className="space-y-4">
            <h2 id={`${baseId}-tracked-heading`} className="type-h2 text-ink">
              {copy.trackedHeading}
            </h2>

            {tickets.map((ticket) => {
              const isRefreshing = refreshingTicketId === ticket.id
              const statusTone =
                ticket.status === 'RESOLVED'
                  ? 'border-ok/30 bg-ok-soft text-ok'
                  : ticket.status === 'WAITING_CUSTOMER'
                    ? 'border-warn/30 bg-warn-soft text-warn'
                    : ticket.status === 'CLOSED'
                      ? 'border-line bg-surface-muted text-ink-muted'
                      : 'border-brand/30 bg-brand-soft text-brand'

              return (
                <article
                  key={ticket.id}
                  data-tracked-ticket={ticket.id}
                  data-ticket-status={ticket.status}
                  className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{ticket.subject}</h3>
                      <p className="font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">
                        {copy.ticketIdLabel}: {formatShortTicketRef(ticket.id)}
                        {UUID_RE.test(ticket.id) ? ` · ${ticket.id}` : ''}
                      </p>
                      {ticket.deduplicated ? <p className="text-xs text-ok">{copy.deduplicatedNotice}</p> : null}
                      {ticket.progressSynced ? <p className="text-xs text-ok">{copy.progressUpdatedNotice}</p> : null}
                    </div>
                    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-medium ${statusTone}`}>
                      {copy.statuses[ticket.status]}
                    </span>
                  </div>

                  {ticket.category || ticket.priority ? (
                    <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {ticket.category ? (
                        <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
                          <dt className="text-xs text-ink-muted">{copy.categoryLabel}</dt>
                          <dd className="mt-0.5 text-xs font-medium text-ink">{copy.categories[ticket.category]}</dd>
                        </div>
                      ) : null}
                      {ticket.priority ? (
                        <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
                          <dt className="text-xs text-ink-muted">{copy.priorityLabel}</dt>
                          <dd className="mt-0.5 text-xs font-medium text-ink">{copy.priorities[ticket.priority]}</dd>
                        </div>
                      ) : null}
                    </dl>
                  ) : null}

                  <ol data-ticket-timeline={ticket.id} aria-label={copy.timelineAriaLabel} className="space-y-3 border-l-2 border-line pl-4">
                    <li className="space-y-0.5">
                      <p className="text-xs font-semibold text-ink">{copy.timelineStepSubmitted}</p>
                      <p className="text-xs text-ink-muted">{copy.timelineStepSubmittedDesc}</p>
                    </li>

                    <li className="space-y-1.5">
                      <p className="text-xs font-semibold text-ink">{copy.timelineStepFirstResponse}</p>
                      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
                          <dt className="text-xs text-ink-muted">{copy.dueLabel}</dt>
                          <dd className="mt-0.5 text-xs font-medium text-ink">
                            {ticket.firstResponseDueAt ? (
                              <time dateTime={ticket.firstResponseDueAt}>{formatUtcTimestamp(ticket.firstResponseDueAt, locale)}</time>
                            ) : (
                              <span className="text-ink-muted">{copy.dueEmpty}</span>
                            )}
                          </dd>
                        </div>
                        <div className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
                          <dt className="text-xs text-ink-muted">{copy.respondedLabel}</dt>
                          <dd className="mt-0.5 text-xs font-medium text-ink">
                            {ticket.firstRespondedAt ? (
                              <time dateTime={ticket.firstRespondedAt}>{formatUtcTimestamp(ticket.firstRespondedAt, locale)}</time>
                            ) : (
                              <span className="text-ink-muted">{copy.respondedEmpty}</span>
                            )}
                          </dd>
                        </div>
                      </dl>
                    </li>

                    <li className="space-y-0.5">
                      <p className="text-xs font-semibold text-ink">{copy.timelineStepCurrentStatus}</p>
                      <p className="text-xs text-ink-muted">
                        {copy.statusLabel}: <span className="font-medium text-ink">{copy.statuses[ticket.status]}</span>
                      </p>
                    </li>
                  </ol>

                  <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
                    <Button
                      type="button"
                      variant="outline"
                      data-action="refresh-ticket"
                      data-ticket-id={ticket.id}
                      disabled={isRefreshing}
                      aria-busy={isRefreshing || undefined}
                      onClick={() => void syncTicketStatus(ticket.id, 'refresh')}
                      className="min-h-11"
                    >
                      {isRefreshing ? copy.refreshingProgress : copy.refreshProgress}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      data-action="toggle-ticket-thread"
                      aria-expanded={openThreadId === ticket.id}
                      onClick={() => setOpenThreadId((current) => (current === ticket.id ? null : ticket.id))}
                      className="min-h-11"
                    >
                      {openThreadId === ticket.id ? copy.thread.hide : copy.thread.show}
                    </Button>
                  </div>

                  {openThreadId === ticket.id ? (
                    <TicketThread ticketId={ticket.id} status={ticket.status} locale={locale} onLoaded={handleThreadLoaded} />
                  ) : null}
                </article>
              )
            })}
          </section>
        ) : null}
      </div>

      {/* 右栏：提交新工单（内置 D48 敏感片段自动脱敏高亮与前后对照预览确认） */}
      {canSubmit ? (
        <section
          aria-labelledby={`${baseId}-create-heading`}
          className="space-y-4 self-start rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1">
            <h2 id={`${baseId}-create-heading`} className="type-h2 text-ink">
              {copy.createHeading}
            </h2>
            <p className="type-caption text-ink-muted">{copy.createHint}</p>
          </div>

          <form
            action="/api/support/tickets"
            method="POST"
            data-ticket-create-form=""
            aria-labelledby={`${baseId}-create-heading`}
            noValidate
            onSubmit={handleCreateSubmit}
            className="space-y-4"
          >
            <fieldset className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-3">
              <legend className="px-1 text-xs font-medium text-ink">{copy.categoryLegend}</legend>
              <div className="flex flex-wrap gap-4">
                {CATEGORIES.map((cat) => {
                  const radioId = `${baseId}-cat-${cat.toLowerCase()}`
                  return (
                    <div key={cat} className="flex min-h-11 items-center gap-2">
                      <input
                        id={radioId}
                        type="radio"
                        name="category"
                        value={cat}
                        checked={category === cat}
                        disabled={submitting}
                        onChange={() => {
                          setCategory(cat)
                          markDraftMutated()
                        }}
                        className="size-4 accent-brand"
                      />
                      <label htmlFor={radioId} className="cursor-pointer text-sm text-ink">
                        {copy.categories[cat]}
                      </label>
                    </div>
                  )
                })}
              </div>
            </fieldset>

            <fieldset className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-3">
              <legend className="px-1 text-xs font-medium text-ink">{copy.priorityLegend}</legend>
              <div className="grid grid-cols-2 gap-2">
                {PRIORITIES.map((prio) => {
                  const radioId = `${baseId}-prio-${prio.toLowerCase()}`
                  return (
                    <div key={prio} className="flex min-h-11 items-center gap-2">
                      <input
                        id={radioId}
                        type="radio"
                        name="priority"
                        value={prio}
                        checked={priority === prio}
                        disabled={submitting}
                        onChange={() => {
                          setPriority(prio)
                          markDraftMutated()
                        }}
                        className="size-4 accent-brand"
                      />
                      <label htmlFor={radioId} className="cursor-pointer text-xs text-ink">
                        {copy.priorities[prio]}
                      </label>
                    </div>
                  )
                })}
              </div>
            </fieldset>

            <div className="flex flex-col gap-1">
              <label htmlFor={subjectId} className="text-sm font-medium text-ink">
                {copy.subjectLabel}{' '}
                <span aria-hidden="true" className="text-danger">
                  *
                </span>
              </label>
              <span id={subjectHintId} className="text-xs text-ink-muted">
                {copy.subjectHint}
              </span>
              <input
                ref={subjectRef}
                id={subjectId}
                name="subject"
                type="text"
                required
                maxLength={200}
                value={subject}
                disabled={submitting}
                placeholder={copy.subjectPlaceholder}
                aria-invalid={subjectInvalid ? 'true' : 'false'}
                aria-describedby={subjectInvalid ? `${subjectHintId} ${subjectErrorId}` : subjectHintId}
                onChange={(event) => {
                  setSubject(event.target.value)
                  markDraftMutated()
                }}
                onBlur={() => {
                  if (subject.length > 0) setSubjectTouched(true)
                }}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink focus-visible:border-brand aria-invalid:border-danger"
              />
              {subjectInvalid ? (
                <p id={subjectErrorId} className="text-xs font-medium text-danger">
                  {copy.subjectError}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={bodyId} className="text-sm font-medium text-ink">
                {copy.bodyLabel}{' '}
                <span aria-hidden="true" className="text-danger">
                  *
                </span>
              </label>
              <span id={bodyHintId} className="text-xs text-ink-muted">
                {copy.bodyHint}
              </span>
              <textarea
                ref={bodyRef}
                id={bodyId}
                name="body"
                required
                maxLength={8000}
                rows={5}
                value={body}
                disabled={submitting}
                placeholder={copy.bodyPlaceholder}
                aria-invalid={bodyInvalid ? 'true' : 'false'}
                aria-describedby={bodyInvalid ? `${bodyHintId} ${bodyErrorId}` : bodyHintId}
                onChange={(event) => {
                  setBody(event.target.value)
                  markDraftMutated()
                }}
                onBlur={() => {
                  if (body.length > 0) setBodyTouched(true)
                }}
                className="ui-interactive min-h-32 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink focus-visible:border-brand aria-invalid:border-danger"
              />
              {bodyInvalid ? (
                <p id={bodyErrorId} className="text-xs font-medium text-danger">
                  {copy.bodyError}
                </p>
              ) : null}
            </div>

            {/* 提交前敏感片段自动脱敏高亮与对照预览 */}
            {hasAnyRedactions ? (
              <div data-redaction-preview="" className="space-y-3 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft/50 p-4">
                <div className="space-y-1">
                  <p className="text-xs font-semibold text-warn">{copy.redactionTitle}</p>
                  <p className="text-xs text-ink-muted">{copy.redactionSubtitle}</p>
                </div>

                <div className="flex flex-wrap gap-2">
                  {(['email', 'phone', 'credential'] as const).map((kind) =>
                    totalCounts[kind] > 0 ? (
                      <span
                        key={kind}
                        className="inline-flex items-center gap-1 rounded-full border border-warn/30 bg-surface px-2.5 py-0.5 text-xs font-medium text-warn"
                      >
                        <span>{redactionKindLabels[kind]}</span>
                        <span className="font-mono">{totalCounts[kind]}</span>
                      </span>
                    ) : null,
                  )}
                </div>

                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-ink">{copy.redactionOriginalLabel}</p>
                  <div className="whitespace-pre-wrap rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">
                    {subjectPreview.hasRedactions ? (
                      <p className="mb-1.5 font-medium">{renderHighlightedSegments(subjectPreview.segments, redactionKindLabels)}</p>
                    ) : null}
                    {bodyPreview.hasRedactions ? <p>{renderHighlightedSegments(bodyPreview.segments, redactionKindLabels)}</p> : null}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-ink">{copy.redactionOutputLabel}</p>
                  <div
                    data-redaction-output=""
                    className="whitespace-pre-wrap rounded-[var(--radius-control)] border border-line bg-canvas p-3 font-mono text-xs leading-relaxed text-ink-muted [overflow-wrap:anywhere]"
                  >
                    {subjectPreview.hasRedactions ? <p className="mb-1.5">{subjectPreview.redactedText}</p> : null}
                    {bodyPreview.hasRedactions ? <p>{bodyPreview.redactedText}</p> : null}
                  </div>
                </div>

                <div className="flex min-h-11 items-center gap-2 pt-1">
                  <input
                    id={redactionCheckId}
                    type="checkbox"
                    name="applyRedaction"
                    checked={applyRedaction}
                    disabled={submitting}
                    onChange={(event) => {
                      setApplyRedaction(event.target.checked)
                      markDraftMutated()
                    }}
                    className="size-4 accent-brand"
                  />
                  <label htmlFor={redactionCheckId} className="cursor-pointer text-xs font-medium text-ink">
                    {copy.redactionApplyLabel}
                  </label>
                </div>
              </div>
            ) : null}

            {submitErrorMessage ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger">
                {submitErrorMessage}
              </p>
            ) : null}

            {submitPhase === 'login' ? (
              <Button asChild variant="outline" className="min-h-11">
                <a href="/login">{copy.signIn}</a>
              </Button>
            ) : null}

            <Button
              type="submit"
              data-action="submit-ticket"
              disabled={submitting}
              aria-busy={submitting || undefined}
              className="ui-press-primary min-h-11 w-full"
            >
              {submitting ? copy.submittingTicket : submitPhase === 'unavailable' ? copy.retrySubmitTicket : copy.submitTicket}
            </Button>
          </form>
        </section>
      ) : (
        <p data-role-note="" className="type-body self-start text-ink-muted">
          {locale === 'en'
            ? 'You have view-only access. Ask an owner, admin, editor, sales or finance member of your workspace to submit a ticket.'
            : '你是只读成员。提交工单请联系工作区的所有者、管理员、编辑、业务或财务成员。'}
        </p>
      )}
    </div>
  )
}
