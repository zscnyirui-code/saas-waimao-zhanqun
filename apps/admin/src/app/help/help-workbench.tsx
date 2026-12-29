'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ChangelogFeedSection, type ChangelogLoadState } from './changelog-feed-section'
import {
  buildSupportTicketCreatePayload,
  classifyHelpHttpError,
  extractTicketReferenceSuffix,
  formatTicketReferenceCode,
  getBuiltinHelpGuides,
  type HelpGuideCategoryKey,
  type HelpWorkbenchLocale,
  isValidTicketUuid,
  parseChangelogResponse,
  parseHelpGuidesResponse,
  parseSupportTicketListResponse,
  parseSupportTicketProgressResponse,
  parseSupportTicketReceipt,
  type SupportTicketCategory,
  type SupportTicketPriority,
  stripInternalUuids,
} from './help-changelog-support-model'
import { type GuidesLoadState, HelpGuidesSection } from './help-guides-section'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { SupportTicketsSection, type TicketSubmitFeedbackState, type TicketsListLoadState, type TrackedSupportTicketItem } from './support-tickets-section'

export interface HelpChangelogSupportWorkbenchProps {
  readonly locale: HelpWorkbenchLocale
  /** 本人工单的标题等：列表接口只返回进度字段，重载后靠它认出是哪张工单 */
  readonly summaries?: Readonly<Record<string, { subject: string; category: string; priority: string }>>
  /** 真实帮助中心页在运营尚未发布数据库指南时回退至内置真实操作指南；单测直挂组件时默认关闭以兼容空态断言 */
  readonly useBuiltinGuidesWhenEmpty?: boolean
  /** Whether this platform can issue certificates; the built-in domain guide says which */
  readonly certificateService?: boolean
  /** The subject a link from another page fills in; the reader can change it */
  readonly initialTicketSubject?: string
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `help-tkt-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

export function HelpChangelogSupportWorkbench({
  locale,
  summaries,
  useBuiltinGuidesWhenEmpty = false,
  certificateService = false,
  initialTicketSubject = '',
}: HelpChangelogSupportWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const mountedRef = useRef<boolean>(true)
  const guidesSeqRef = useRef<number>(0)
  const changelogSeqRef = useRef<number>(0)
  const ticketsListSeqRef = useRef<number>(0)
  const ticketOrdinalRef = useRef<number>(0)
  const submitInFlightRef = useRef<boolean>(false)
  const idempotencyMemoRef = useRef<{ fingerprint: string; key: string } | null>(null)
  const subjectInputRef = useRef<HTMLInputElement>(null)

  const [activeGuideCategory, setActiveGuideCategory] = useState<HelpGuideCategoryKey>('task:account_support')
  const [guidesLoadState, setGuidesLoadState] = useState<GuidesLoadState>({ status: 'loading' })
  const [changelogLoadState, setChangelogLoadState] = useState<ChangelogLoadState>({ status: 'loading' })

  const [ticketsListState, setTicketsListState] = useState<TicketsListLoadState>({ status: 'loading' })
  const [trackedTickets, setTrackedTickets] = useState<readonly TrackedSupportTicketItem[]>([])
  const [ticketCategory, setTicketCategory] = useState<SupportTicketCategory>('GENERAL')
  const [ticketPriority, setTicketPriority] = useState<SupportTicketPriority>('NORMAL')
  const [ticketSubject, setTicketSubject] = useState<string>(initialTicketSubject)
  const [ticketBody, setTicketBody] = useState<string>('')
  const [redactSensitive, setRedactSensitive] = useState<boolean>(true)
  const [submitState, setSubmitState] = useState<TicketSubmitFeedbackState>({ status: 'idle' })
  const [refreshingTicketId, setRefreshingTicketId] = useState<string | null>(null)
  const [lookupBusy, setLookupBusy] = useState<boolean>(false)
  const [isolationAlert, setIsolationAlert] = useState<{
    readonly kind: 'not_found' | 'forbidden' | 'login' | 'unavailable'
  } | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadHelpGuides = useCallback(
    async (categoryKey: HelpGuideCategoryKey) => {
      const seq = ++guidesSeqRef.current
      setGuidesLoadState({ status: 'loading' })
      try {
        const res = await fetch(`/api/help/guides?context=${encodeURIComponent(categoryKey)}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
        })
        if (!mountedRef.current || seq !== guidesSeqRef.current) return
        if (!res.ok) {
          setGuidesLoadState({ status: 'degraded', errorKind: classifyHelpHttpError(res.status) })
          return
        }
        const raw: unknown = await res.json().catch(() => null)
        if (!mountedRef.current || seq !== guidesSeqRef.current) return
        const parsed = parseHelpGuidesResponse(raw, locale, categoryKey)
        if (!parsed.ok) {
          setGuidesLoadState({ status: 'degraded', errorKind: 'unavailable' })
          return
        }
        const effectiveItems =
          parsed.items.length > 0 || !useBuiltinGuidesWhenEmpty ? parsed.items : getBuiltinHelpGuides(locale, categoryKey, certificateService)
        setGuidesLoadState({ status: 'ready', items: effectiveItems })
      } catch {
        if (mountedRef.current && seq === guidesSeqRef.current) {
          setGuidesLoadState({ status: 'degraded', errorKind: 'unavailable' })
        }
      }
    },
    [locale, useBuiltinGuidesWhenEmpty, certificateService],
  )

  const loadChangelog = useCallback(async () => {
    const seq = ++changelogSeqRef.current
    setChangelogLoadState({ status: 'loading' })
    try {
      const res = await fetch('/api/changelog', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current || seq !== changelogSeqRef.current) return
      if (!res.ok) {
        setChangelogLoadState({ status: 'degraded', errorKind: classifyHelpHttpError(res.status) })
        return
      }
      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current || seq !== changelogSeqRef.current) return
      const parsed = parseChangelogResponse(raw, locale)
      if (!parsed.ok) {
        setChangelogLoadState({ status: 'degraded', errorKind: 'unavailable' })
        return
      }
      setChangelogLoadState({ status: 'ready', items: parsed.items })
    } catch {
      if (mountedRef.current && seq === changelogSeqRef.current) {
        setChangelogLoadState({ status: 'degraded', errorKind: 'unavailable' })
      }
    }
  }, [locale])

  const loadTicketsList = useCallback(async () => {
    const seq = ++ticketsListSeqRef.current
    setTicketsListState({ status: 'loading' })
    try {
      const res = await fetch('/api/support/tickets', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current || seq !== ticketsListSeqRef.current) return
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        setTicketsListState({ status: 'unwired' })
        return
      }
      if (res.status === 401 || res.status === 403) {
        setTrackedTickets([])
        setTicketsListState({ status: 'degraded', errorKind: classifyHelpHttpError(res.status) })
        return
      }
      if (!res.ok) {
        setTicketsListState({ status: 'degraded', errorKind: 'unavailable' })
        return
      }
      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current || seq !== ticketsListSeqRef.current) return
      const parsed = parseSupportTicketListResponse(raw)
      if (!parsed.ok) {
        setTicketsListState({ status: 'degraded', errorKind: 'unavailable' })
        return
      }

      setTrackedTickets((prev) => {
        const byId = new Map<string, TrackedSupportTicketItem>()
        for (const existing of prev) {
          byId.set(existing.id, existing)
        }
        for (const item of parsed.items) {
          const prevEntry = byId.get(item.id)
          const ordinal = prevEntry?.ordinal ?? ++ticketOrdinalRef.current
          const summary = summaries?.[item.id]
          const subject = item.subject ?? prevEntry?.subject ?? summary?.subject
          byId.set(item.id, {
            id: item.id,
            ordinal,
            refCode: prevEntry?.refCode ?? formatTicketReferenceCode(item.id, ordinal),
            subject: subject ? stripInternalUuids(subject) : copy.support.lookupDefaultSubject,
            category: item.category ?? prevEntry?.category ?? (summary?.category as SupportTicketCategory | undefined),
            priority: item.priority ?? prevEntry?.priority ?? (summary?.priority as SupportTicketPriority | undefined),
            status: item.status,
            firstResponseDueAt: item.firstResponseDueAt,
            firstRespondedAt: item.firstRespondedAt,
          })
        }
        return Array.from(byId.values())
      })
      setTicketsListState({ status: 'ready' })
    } catch {
      if (mountedRef.current && seq === ticketsListSeqRef.current) {
        setTicketsListState({ status: 'degraded', errorKind: 'unavailable' })
      }
    }
  }, [copy.support.lookupDefaultSubject, summaries])

  useEffect(() => {
    void loadHelpGuides('task:account_support')
    void loadChangelog()
    void loadTicketsList()
  }, [loadHelpGuides, loadChangelog, loadTicketsList])

  const handleSelectGuideCategory = useCallback(
    (nextCategory: HelpGuideCategoryKey) => {
      setActiveGuideCategory(nextCategory)
      void loadHelpGuides(nextCategory)
    },
    [loadHelpGuides],
  )

  const handleEscalateToTicket = useCallback((suggestedCategory: SupportTicketCategory, guideTitle?: string) => {
    setTicketCategory(suggestedCategory)
    if (guideTitle) {
      setTicketSubject((prev) => (prev.trim().length > 0 ? prev : stripInternalUuids(guideTitle).slice(0, 200)))
    }
    subjectInputRef.current?.focus()
  }, [])

  const handleCreateTicket = useCallback(async (): Promise<boolean> => {
    if (submitInFlightRef.current) return false

    const fingerprint = JSON.stringify([ticketCategory, ticketPriority, ticketSubject.trim(), ticketBody.trim(), redactSensitive])
    let idempotencyKey = idempotencyMemoRef.current?.fingerprint === fingerprint ? idempotencyMemoRef.current.key : ''
    if (!idempotencyKey) {
      idempotencyKey = generateIdempotencyKey()
      idempotencyMemoRef.current = { fingerprint, key: idempotencyKey }
    }

    const payload = buildSupportTicketCreatePayload({
      category: ticketCategory,
      priority: ticketPriority,
      subject: ticketSubject,
      body: ticketBody,
      idempotencyKey,
      redactSensitive,
    })

    submitInFlightRef.current = true
    setSubmitState({ status: 'submitting' })
    setIsolationAlert(null)

    try {
      const res = await fetch('/api/support/tickets', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      if (!mountedRef.current) return false
      if (!res.ok) {
        const errKind = classifyHelpHttpError(res.status)
        if (errKind === 'login' || errKind === 'forbidden') {
          setTrackedTickets([])
        }
        setSubmitState({ status: 'error', errorKind: errKind })
        return false
      }

      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current) return false
      const receipt = parseSupportTicketReceipt(raw)
      if (!receipt.ok) {
        setSubmitState({ status: 'error', errorKind: 'unavailable' })
        return false
      }

      const ordinal = ++ticketOrdinalRef.current
      const refCode = formatTicketReferenceCode(receipt.id, ordinal)
      const safeSubject = stripInternalUuids(payload.subject)

      setTrackedTickets((prev) => {
        const existing = prev.find((t) => t.id === receipt.id)
        const nextItem: TrackedSupportTicketItem = {
          id: receipt.id,
          ordinal: existing?.ordinal ?? ordinal,
          refCode: existing?.refCode ?? refCode,
          subject: safeSubject,
          category: ticketCategory,
          priority: ticketPriority,
          status: receipt.status,
          firstResponseDueAt: existing?.firstResponseDueAt ?? null,
          firstRespondedAt: existing?.firstRespondedAt ?? null,
        }
        return [nextItem, ...prev.filter((t) => t.id !== receipt.id)]
      })

      idempotencyMemoRef.current = null
      setTicketSubject('')
      setTicketBody('')
      setSubmitState({ status: 'submitted', deduplicated: res.status === 200, refCode })
      return true
    } catch {
      if (mountedRef.current) {
        setSubmitState({ status: 'error', errorKind: 'unavailable' })
      }
      return false
    } finally {
      submitInFlightRef.current = false
    }
  }, [redactSensitive, ticketBody, ticketCategory, ticketPriority, ticketSubject])

  const handleRefreshTicketStatus = useCallback(async (ticketId: string): Promise<void> => {
    setRefreshingTicketId(ticketId)
    setIsolationAlert(null)
    try {
      const res = await fetch(`/api/support/tickets/${encodeURIComponent(ticketId)}/status`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current) return

      if (res.status === 404 || res.status === 403) {
        setTrackedTickets((prev) => prev.filter((item) => item.id !== ticketId))
        setIsolationAlert({ kind: res.status === 404 ? 'not_found' : 'forbidden' })
        return
      }
      if (res.status === 401) {
        setTrackedTickets([])
        setIsolationAlert({ kind: 'login' })
        return
      }
      if (!res.ok) {
        setIsolationAlert({ kind: 'unavailable' })
        return
      }

      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current) return
      const parsed = parseSupportTicketProgressResponse(raw)
      if (!parsed.ok) {
        setIsolationAlert({ kind: 'unavailable' })
        return
      }

      setTrackedTickets((prev) =>
        prev.map((item) =>
          item.id === ticketId
            ? {
                ...item,
                status: parsed.status,
                firstResponseDueAt: parsed.firstResponseDueAt,
                firstRespondedAt: parsed.firstRespondedAt,
              }
            : item,
        ),
      )
    } catch {
      if (mountedRef.current) {
        setIsolationAlert({ kind: 'unavailable' })
      }
    } finally {
      if (mountedRef.current) {
        setRefreshingTicketId(null)
      }
    }
  }, [])

  const trackedTicketsRef = useRef<readonly TrackedSupportTicketItem[]>([])
  trackedTicketsRef.current = trackedTickets

  const handleLookupTicketById = useCallback(
    async (ticketInput: string): Promise<boolean> => {
      const trimmed = ticketInput.trim()
      const cleanedRef = trimmed.replace(/^Ref\s+/i, '').toUpperCase()
      const suffix = extractTicketReferenceSuffix(trimmed)
      const matchesEntry = (id: string, refCode?: string): boolean => {
        if (id.toLowerCase() === trimmed.toLowerCase()) return true
        if (refCode && refCode.toUpperCase() === cleanedRef) return true
        if (suffix) {
          return id
            .replace(/[^0-9a-f]/gi, '')
            .toUpperCase()
            .endsWith(suffix)
        }
        return false
      }

      const matchedLocal = trackedTicketsRef.current.find((item) => matchesEntry(item.id, item.refCode))
      const matchedSummaryId = !matchedLocal && summaries ? Object.keys(summaries).find((key) => matchesEntry(key)) : undefined
      const requestToken = isValidTicketUuid(trimmed)
        ? trimmed
        : matchedLocal && isValidTicketUuid(matchedLocal.id)
          ? matchedLocal.id
          : matchedSummaryId && isValidTicketUuid(matchedSummaryId)
            ? matchedSummaryId
            : cleanedRef

      setLookupBusy(true)
      setIsolationAlert(null)
      try {
        const res = await fetch(`/api/support/tickets/${encodeURIComponent(requestToken)}/status`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
        })
        if (!mountedRef.current) return false

        if (res.status === 404 || res.status === 403) {
          setTrackedTickets((prev) => prev.filter((item) => !matchesEntry(item.id, item.refCode)))
          setIsolationAlert({ kind: res.status === 404 ? 'not_found' : 'forbidden' })
          return false
        }
        if (res.status === 401) {
          setTrackedTickets([])
          setIsolationAlert({ kind: 'login' })
          return false
        }
        if (!res.ok) {
          setIsolationAlert({ kind: 'unavailable' })
          return false
        }

        const raw: unknown = await res.json().catch(() => null)
        if (!mountedRef.current) return false
        const parsed = parseSupportTicketProgressResponse(raw)
        if (!parsed.ok) {
          setIsolationAlert({ kind: 'unavailable' })
          return false
        }

        setTrackedTickets((prev) => {
          const existing = prev.find((item) => matchesEntry(item.id, item.refCode))
          const canonicalId = existing?.id ?? matchedSummaryId ?? requestToken
          const summary = summaries?.[canonicalId]
          const ordinal = existing?.ordinal ?? ++ticketOrdinalRef.current
          const resolvedRefCode = existing?.refCode ?? (isValidTicketUuid(canonicalId) ? formatTicketReferenceCode(canonicalId, ordinal) : cleanedRef)
          const nextItem: TrackedSupportTicketItem = {
            id: canonicalId,
            ordinal,
            refCode: resolvedRefCode,
            subject: existing?.subject ?? (summary?.subject ? stripInternalUuids(summary.subject) : copy.support.lookupDefaultSubject),
            category: existing?.category ?? (summary?.category as SupportTicketCategory | undefined),
            priority: existing?.priority ?? (summary?.priority as SupportTicketPriority | undefined),
            status: parsed.status,
            firstResponseDueAt: parsed.firstResponseDueAt,
            firstRespondedAt: parsed.firstRespondedAt,
          }
          return [nextItem, ...prev.filter((item) => !matchesEntry(item.id, item.refCode) && item.id !== canonicalId)]
        })
        return true
      } catch {
        if (mountedRef.current) {
          setIsolationAlert({ kind: 'unavailable' })
        }
        return false
      } finally {
        if (mountedRef.current) {
          setLookupBusy(false)
        }
      }
    },
    [copy.support.lookupDefaultSubject, summaries],
  )

  const handleRefreshAll = useCallback(() => {
    void loadHelpGuides(activeGuideCategory)
    void loadChangelog()
    void loadTicketsList()
  }, [activeGuideCategory, loadChangelog, loadHelpGuides, loadTicketsList])

  return (
    <div data-help-changelog-support-workbench className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="default" onClick={() => subjectInputRef.current?.focus()} className="ui-press-primary min-h-11">
            {copy.nav.jumpToSupportForm}
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/settings/tickets" className="min-h-11">
              {copy.nav.openTicketsCenter}
            </Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/help/diagnostics" className="min-h-11">
              {copy.nav.openSelfCheck}
            </Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/settings" className="min-h-11">
              {copy.nav.backToSettings}
            </Link>
          </Button>
          <Button type="button" variant="outline" onClick={handleRefreshAll} className="min-h-11">
            {copy.nav.refreshAll}
          </Button>
        </div>
      </header>

      <HelpGuidesSection
        copy={copy}
        activeCategory={activeGuideCategory}
        loadState={guidesLoadState}
        onSelectCategory={handleSelectGuideCategory}
        onRetry={() => void loadHelpGuides(activeGuideCategory)}
        onEscalateToTicket={handleEscalateToTicket}
      />

      <ChangelogFeedSection copy={copy} loadState={changelogLoadState} onRetry={() => void loadChangelog()} />

      <SupportTicketsSection
        copy={copy}
        subjectInputRef={subjectInputRef}
        category={ticketCategory}
        priority={ticketPriority}
        subject={ticketSubject}
        body={ticketBody}
        redactSensitive={redactSensitive}
        listLoadState={ticketsListState}
        submitState={submitState}
        trackedTickets={trackedTickets}
        refreshingTicketId={refreshingTicketId}
        lookupBusy={lookupBusy}
        isolationAlert={isolationAlert}
        onCategoryChange={setTicketCategory}
        onPriorityChange={setTicketPriority}
        onSubjectChange={setTicketSubject}
        onBodyChange={setTicketBody}
        onRedactToggle={setRedactSensitive}
        onRetryList={() => void loadTicketsList()}
        onSubmitCreate={handleCreateTicket}
        onRefreshTicketStatus={handleRefreshTicketStatus}
        onLookupTicketById={handleLookupTicketById}
      />
    </div>
  )
}
