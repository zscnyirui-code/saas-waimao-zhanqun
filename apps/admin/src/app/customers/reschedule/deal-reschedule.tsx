'use client'

// ADM-CRM-DEAL-RESCHEDULE（D4-02）：本人未关闭商机显式改期交互。
// 遵循 MWG capture-location-agnostic-data、forms、required-field-feedback、accessible-error-announcement：
//   1) 全程保留原始 YYYY-MM-DD 公历字符串，不经过 Date / 时区换算；
//   2) 不保存、不展示预计金额或任何报价字段，仅调用 GET /api/crm/deals/edit-baselines 与 #958 PUT /api/crm/deals/[dealId]/follow-up；
//   3) 仅在 PUT 200 且再次 GET 基线核实同一笔商机日期后才显示已保存；409/404 自动重读服务端最新基线并提示，绝不自动覆盖；断网与不确定回执保留当前选择与输入。
import { isoDateSchema } from '@platform/core/fact'
import { type FormEvent, useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import type { DealDisplayDetail } from '@/app/customers/open-deals/workspace'
import { Button } from '@/components/ui/button'
import { ListItem } from '@/components/ui/data-row'
import type en from './en.json'

const calendarDaySchema = isoDateSchema.refine((day) => !day.startsWith('0000'))

const amountMinorSchema = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,18})$/)
  .refine((value) => value.length < 19 || value <= '9223372036854775807')

const wireBaselineItemSchema = z.strictObject({
  id: z.guid(),
  expectedNextFollowUpOn: calendarDaySchema.nullable(),
  expected: z.strictObject({ amountMinor: amountMinorSchema, currency: z.string().regex(/^[A-Z]{3}$/) }).nullable(),
})

const wireBaselineBatchSchema = z.strictObject({
  items: z.array(wireBaselineItemSchema).max(50),
  nextCursor: z.guid().nullable(),
})

const putFollowUpReceiptSchema = z.strictObject({
  nextFollowUpOn: calendarDaySchema.nullable(),
  changed: z.boolean(),
})

interface DealDateBaseline {
  readonly id: string
  readonly expectedNextFollowUpOn: string | null
}

interface LoadedBaselinePage {
  readonly items: readonly DealDateBaseline[]
  readonly nextCursor: string | null
  readonly after: string | null
}

type LoadStatus = 'idle' | 'loading' | 'loaded' | 'invalid' | 'login' | 'forbidden' | 'failed'
type ConflictKind = 'baseline_changed' | 'reassigned_or_closed' | null

type ReadOutcome =
  | { readonly ok: true; readonly page: LoadedBaselinePage }
  | { readonly ok: false; readonly reason: 'invalid' | 'login' | 'forbidden' | 'failed' }

async function readBaselinePage(after: string | null, signal: AbortSignal): Promise<ReadOutcome> {
  const path = '/api/crm/deals/edit-baselines'
  const response = await fetch(after ? `${path}?after=${after}` : path, {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
  if (response.status === 401) return { ok: false, reason: 'login' }
  if (response.status === 403) return { ok: false, reason: 'forbidden' }
  if (response.status === 400 && after) return { ok: false, reason: 'invalid' }
  if (response.status !== 200) return { ok: false, reason: 'failed' }

  const parsed = wireBaselineBatchSchema.safeParse(await response.json())
  if (!parsed.success) return { ok: false, reason: 'failed' }
  const batch = parsed.data

  let prior = after?.toLowerCase() ?? ''
  const stripped: DealDateBaseline[] = []
  for (const row of batch.items) {
    const id = row.id.toLowerCase()
    if (id <= prior) return { ok: false, reason: 'failed' }
    prior = id
    stripped.push({ id: row.id, expectedNextFollowUpOn: row.expectedNextFollowUpOn })
  }
  if (batch.nextCursor !== null && (batch.items.length !== 50 || batch.nextCursor !== batch.items.at(-1)?.id)) {
    return { ok: false, reason: 'failed' }
  }
  return { ok: true, page: { items: stripped, nextCursor: batch.nextCursor, after } }
}

async function locateDealAcrossBaselines(
  dealId: string,
  preferredAfter: string | null,
  signal: AbortSignal,
): Promise<{ readonly ok: true; readonly page: LoadedBaselinePage; readonly match: DealDateBaseline | null } | { readonly ok: false }> {
  const firstAttempt = await readBaselinePage(preferredAfter, signal)
  const initialOutcome = firstAttempt.ok || preferredAfter === null ? firstAttempt : await readBaselinePage(null, signal)
  if (!initialOutcome.ok) return { ok: false }

  const directMatch = initialOutcome.page.items.find((item) => item.id === dealId) ?? null
  if (directMatch) {
    return { ok: true, page: initialOutcome.page, match: directMatch }
  }

  // 若首选页在游标之后未命中，从首页顺序查找（最多 20 页保护），确保跨页重读准确。
  let cursor: string | null = null
  let firstPage: LoadedBaselinePage | null = preferredAfter === null ? initialOutcome.page : null
  for (let hop = 0; hop < 20; hop += 1) {
    const step: ReadOutcome = hop === 0 && firstPage ? { ok: true, page: firstPage } : await readBaselinePage(cursor, signal)
    if (!step.ok) return { ok: false }
    if (hop === 0) firstPage = step.page
    const found = step.page.items.find((item) => item.id === dealId) ?? null
    if (found) {
      return { ok: true, page: step.page, match: found }
    }
    if (!step.page.nextCursor) {
      return { ok: true, page: initialOutcome.page, match: null }
    }
    cursor = step.page.nextCursor
  }
  return { ok: true, page: initialOutcome.page, match: null }
}

export function DealReschedule({ t, details }: { t: typeof en; details?: Readonly<Record<string, DealDisplayDetail>> }) {
  const inputId = useId()
  const hintId = `${inputId}-hint`
  const errorId = `${inputId}-error`

  const [loadStatus, setLoadStatus] = useState<LoadStatus>('idle')
  const [page, setPage] = useState<LoadedBaselinePage | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draftDate, setDraftDate] = useState<string>('')
  const [dateInvalid, setDateInvalid] = useState(false)
  const [saving, setSaving] = useState(false)
  const [savedReceipt, setSavedReceipt] = useState<{ readonly dealId: string; readonly verifiedDate: string | null } | null>(null)
  const [conflictKind, setConflictKind] = useState<ConflictKind>(null)
  const [saveUncertain, setSaveUncertain] = useState(false)

  const activeRequest = useRef<AbortController | null>(null)
  const feedbackRef = useRef<HTMLDivElement>(null)
  const loadButtonRef = useRef<HTMLButtonElement>(null)
  const dateInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => () => activeRequest.current?.abort(), [])

  const denied = loadStatus === 'login' || loadStatus === 'forbidden'
  const selectedDeal = page?.items.find((item) => item.id === selectedId) ?? null

  function loadBaselines(after: string | null) {
    if (activeRequest.current || saving || denied) return
    const controller = new AbortController()
    activeRequest.current = controller
    if (after) feedbackRef.current?.focus()

    setLoadStatus('loading')
    setConflictKind(null)
    setSaveUncertain(false)
    setSavedReceipt(null)

    const timeout = window.setTimeout(() => {
      controller.abort()
    }, 30_000)

    void readBaselinePage(after, controller.signal)
      .then((outcome) => {
        if (controller !== activeRequest.current) return
        activeRequest.current = null
        window.clearTimeout(timeout)

        if (!outcome.ok) {
          setPage(null)
          setSelectedId(null)
          setLoadStatus(outcome.reason)
          if ((outcome.reason === 'login' || outcome.reason === 'forbidden') && document.activeElement === loadButtonRef.current) {
            feedbackRef.current?.focus()
          }
          return
        }

        setPage(outcome.page)
        setLoadStatus('loaded')
        if (selectedId && !outcome.page.items.some((item) => item.id === selectedId)) {
          setSelectedId(null)
          setDraftDate('')
          setDateInvalid(false)
        }
      })
      .catch(() => {
        if (controller !== activeRequest.current) return
        activeRequest.current = null
        window.clearTimeout(timeout)
        setPage(null)
        setSelectedId(null)
        setLoadStatus('failed')
      })
  }

  function selectDeal(deal: DealDateBaseline) {
    if (saving) return
    setSelectedId(deal.id)
    setDraftDate(deal.expectedNextFollowUpOn ?? '')
    setDateInvalid(false)
    setSavedReceipt(null)
    setConflictKind(null)
    setSaveUncertain(false)
  }

  async function submitReschedule(targetDeal: DealDateBaseline, requestedDate: string | null) {
    if (activeRequest.current || saving) return
    const controller = new AbortController()
    activeRequest.current = controller
    setSaving(true)
    setDateInvalid(false)
    setSavedReceipt(null)
    setConflictKind(null)
    setSaveUncertain(false)

    const timeout = window.setTimeout(() => {
      controller.abort()
    }, 30_000)

    try {
      const response = await fetch(`/api/crm/deals/${targetDeal.id}/follow-up`, {
        method: 'PUT',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          expectedNextFollowUpOn: targetDeal.expectedNextFollowUpOn,
          nextFollowUpOn: requestedDate,
        }),
        signal: controller.signal,
      })

      if (response.status === 401) {
        setPage(null)
        setSelectedId(null)
        setLoadStatus('login')
        return
      }

      if (response.status === 403) {
        setPage(null)
        setSelectedId(null)
        setLoadStatus('forbidden')
        return
      }

      if (response.status === 409 || response.status === 404) {
        const refreshed = await locateDealAcrossBaselines(targetDeal.id, page?.after ?? null, controller.signal)
        if (refreshed.ok) {
          setPage(refreshed.page)
          if (response.status === 409 && refreshed.match) {
            setSelectedId(refreshed.match.id)
            setConflictKind('baseline_changed')
          } else {
            setSelectedId(null)
            setConflictKind('reassigned_or_closed')
          }
        } else if (response.status === 404) {
          setPage((prev) => (prev ? { ...prev, items: prev.items.filter((item) => item.id !== targetDeal.id) } : prev))
          setSelectedId(null)
          setConflictKind('reassigned_or_closed')
        } else {
          setConflictKind('baseline_changed')
        }
        return
      }

      if (response.status !== 200) {
        setSaveUncertain(true)
        return
      }

      const rawJson: unknown = await response.json()
      const parsedReceipt = putFollowUpReceiptSchema.safeParse(rawJson)
      if (!parsedReceipt.success || parsedReceipt.data.nextFollowUpOn !== requestedDate) {
        setSaveUncertain(true)
        return
      }

      // 写后必读回服务端同一笔商机基线核实；读回失败或不一致均视为不确定回执，保留当前选择与输入。
      const verified = await locateDealAcrossBaselines(targetDeal.id, page?.after ?? null, controller.signal)
      if (!verified.ok || !verified.match || verified.match.expectedNextFollowUpOn !== requestedDate) {
        setSaveUncertain(true)
        return
      }

      setPage(verified.page)
      setSelectedId(verified.match.id)
      setDraftDate(verified.match.expectedNextFollowUpOn ?? '')
      setSavedReceipt({
        dealId: verified.match.id,
        verifiedDate: verified.match.expectedNextFollowUpOn,
      })
    } catch {
      setSaveUncertain(true)
    } finally {
      window.clearTimeout(timeout)
      if (controller === activeRequest.current) {
        activeRequest.current = null
      }
      setSaving(false)
    }
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedDeal || saving) return
    const trimmed = draftDate.trim()
    const check = calendarDaySchema.safeParse(trimmed)
    if (!check.success) {
      setDateInvalid(true)
      setSavedReceipt(null)
      dateInputRef.current?.focus()
      return
    }
    void submitReschedule(selectedDeal, check.data)
  }

  return (
    <section
      aria-label={t.title}
      className="space-y-4 text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView?.({ block: 'nearest' })}
    >
      <p className="text-ink-muted">{t.scope}</p>

      {!denied && (
        <Button
          ref={loadButtonRef}
          type="button"
          data-action="load-reschedule-deals"
          className="min-h-11"
          disabled={loadStatus === 'loading' || saving}
          onClick={() => loadBaselines(null)}
        >
          {loadStatus === 'idle' ? t.load : t.refresh}
        </Button>
      )}

      <div ref={feedbackRef} tabIndex={-1} className="space-y-2">
        <div role="status" className="text-ink-muted">
          {loadStatus === 'loading' && t.loading}
          {loadStatus === 'loaded' && page && (page.items.length > 0 ? t.loaded : t.empty)}
          {saving && ` ${t.saving}`}
        </div>

        {(loadStatus === 'invalid' || loadStatus === 'login' || loadStatus === 'forbidden' || loadStatus === 'failed') && (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3 py-2 text-danger">
            {t[loadStatus]}
          </p>
        )}

        {conflictKind === 'baseline_changed' && (
          <p
            role="alert"
            data-reschedule-conflict="baseline_changed"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3 py-2 text-warn"
          >
            {t.conflictBaseline}
          </p>
        )}

        {conflictKind === 'reassigned_or_closed' && (
          <p
            role="alert"
            data-reschedule-conflict="reassigned_or_closed"
            className="rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft px-3 py-2 text-warn"
          >
            {t.conflictReassigned}
          </p>
        )}

        {saveUncertain && (
          <p role="alert" data-reschedule-uncertain="" className="rounded-[var(--radius-control)] border border-danger/25 bg-danger-soft px-3 py-2 text-danger">
            {t.saveUncertain}
          </p>
        )}

        {savedReceipt && (
          <p
            role="status"
            data-reschedule-saved=""
            data-verified-date={savedReceipt.verifiedDate ?? ''}
            className="rounded-[var(--radius-control)] border border-ok/25 bg-ok-soft px-3 py-2 text-ok"
          >
            {t.savedPrefix}{' '}
            {savedReceipt.verifiedDate ? (
              <time dateTime={savedReceipt.verifiedDate} className="font-medium tabular-nums">
                {savedReceipt.verifiedDate}
              </time>
            ) : (
              <span className="font-medium">{t.unset}</span>
            )}
          </p>
        )}
      </div>

      {loadStatus === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}

      {page && page.items.length > 0 && (
        <ul aria-label={t.title} className="divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface">
          {page.items.map((item) => {
            const isSelected = selectedDeal?.id === item.id
            const detail = details?.[item.id]
            const buyerSummary = detail ? [detail.buyerName, detail.companyName].filter(Boolean).join(' · ') : ''
            return (
              <li key={item.id}>
                <ListItem
                  title={
                    detail ? (
                      <span className="block space-y-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink [overflow-wrap:anywhere]">{detail.title || detail.inquirySubject || detail.shortRef}</span>
                          <span className="rounded-[var(--radius-pill)] bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">
                            {t.stages[detail.stage]}
                          </span>
                          <span className="font-mono text-xs font-normal text-ink-muted">{detail.shortRef}</span>
                        </span>
                        <span className="block text-xs font-normal text-ink-muted [overflow-wrap:anywhere]">
                          {t.buyer} <span className="font-medium text-ink">{buyerSummary || t.unlinkedBuyer}</span>
                        </span>
                        <span className="block text-xs font-normal text-ink-subtle">
                          {t.deal}{' '}
                          <bdi dir="ltr" translate="no" className="[overflow-wrap:anywhere]">
                            {item.id}
                          </bdi>
                        </span>
                      </span>
                    ) : (
                      <>
                        {t.deal}{' '}
                        <bdi dir="ltr" translate="no" className="[overflow-wrap:anywhere]">
                          {item.id}
                        </bdi>
                      </>
                    )
                  }
                  description={
                    <span className="mt-1 block text-sm">
                      {t.currentDay}{' '}
                      {item.expectedNextFollowUpOn ? (
                        <time dateTime={item.expectedNextFollowUpOn} className="tabular-nums text-ink">
                          {item.expectedNextFollowUpOn}
                        </time>
                      ) : (
                        t.unset
                      )}
                    </span>
                  }
                  trailing={
                    <Button
                      type="button"
                      variant={isSelected ? 'default' : 'outline'}
                      size="sm"
                      className="min-h-11 shrink-0"
                      data-select-deal={item.id}
                      aria-pressed={isSelected}
                      disabled={saving}
                      onClick={() => selectDeal(item)}
                    >
                      {isSelected ? t.selectedAction : t.selectAction}
                    </Button>
                  }
                />
              </li>
            )
          })}
        </ul>
      )}

      {page?.nextCursor && (
        <Button type="button" variant="outline" className="min-h-11" disabled={saving} onClick={() => loadBaselines(page.nextCursor)}>
          {t.next}
        </Button>
      )}

      {selectedDeal && (
        <form
          data-reschedule-form=""
          noValidate
          onSubmit={handleFormSubmit}
          className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4"
        >
          <h2 className="type-h3 text-ink">{t.formHeading}</h2>

          <div className="space-y-1 text-sm text-ink-muted">
            {details?.[selectedDeal.id] ? (
              <p className="font-medium text-ink [overflow-wrap:anywhere]">
                {details[selectedDeal.id]?.title}
                {[details[selectedDeal.id]?.buyerName, details[selectedDeal.id]?.companyName].filter(Boolean).length > 0
                  ? ` · ${[details[selectedDeal.id]?.buyerName, details[selectedDeal.id]?.companyName].filter(Boolean).join(' · ')}`
                  : ''}
              </p>
            ) : null}
            <p>
              {t.selectedDealLabel}{' '}
              <bdi dir="ltr" translate="no" className="font-medium text-ink [overflow-wrap:anywhere]">
                {selectedDeal.id}
              </bdi>
            </p>
            <p>
              {t.baselineLabel}{' '}
              {selectedDeal.expectedNextFollowUpOn ? (
                <time dateTime={selectedDeal.expectedNextFollowUpOn} className="font-medium tabular-nums text-ink">
                  {selectedDeal.expectedNextFollowUpOn}
                </time>
              ) : (
                <span className="font-medium text-ink">{t.unset}</span>
              )}
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor={inputId} className="block font-medium text-ink">
              {t.dateLabel}
            </label>
            <input
              ref={dateInputRef}
              id={inputId}
              type="date"
              name="nextFollowUpOn"
              required
              min="0001-01-01"
              max="9999-12-31"
              autoComplete="off"
              value={draftDate}
              aria-invalid={dateInvalid ? 'true' : 'false'}
              aria-describedby={dateInvalid ? `${hintId} ${errorId}` : hintId}
              disabled={saving}
              onChange={(event) => {
                setDraftDate(event.currentTarget.value)
                setDateInvalid(false)
                setSavedReceipt(null)
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm tabular-nums text-ink"
            />
            <p id={hintId} className="text-xs text-ink-muted">
              {t.dateHint}
            </p>
            {dateInvalid && (
              <p id={errorId} role="alert" className="text-xs font-medium text-danger">
                {t.invalidDate}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" className="min-h-11" disabled={saving}>
              {saving ? t.saving : t.save}
            </Button>
            {selectedDeal.expectedNextFollowUpOn !== null && (
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={saving}
                data-action="clear-follow-up-date"
                onClick={() => void submitReschedule(selectedDeal, null)}
              >
                {t.clearDate}
              </Button>
            )}
          </div>
        </form>
      )}
    </section>
  )
}
