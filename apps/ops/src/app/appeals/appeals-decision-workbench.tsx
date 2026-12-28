'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type FormEvent, useRef, useState, useTransition } from 'react'
import type { OpsAppealCaseItem, OpsAppealsSnapshot } from '@/server/ops-appeals'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i

const COPY = {
  en: {
    subtitle: 'Adjudicate merchant enforcement appeals with independent-reviewer separation and immutable staff audit logging.',
    backToOverview: 'Back to Overview',
    loadError: 'The appeal records could not be read.',
    emptyTitle: 'No merchant appeals submitted',
    emptyBody: 'Appeals submitted by merchants against active enforcement actions appear here automatically.',
    readonlyBanner: 'Read-only session: appeal records are visible within your authorized scope, and adjudication controls are disabled.',
    pendingBadge: 'Awaiting decision',
    upheldBadge: 'Upheld',
    overturnedBadge: 'Overturned',
    selfReviewBadge: 'Independent reviewer required: you decided the original enforcement action and cannot review your own decision.',
    enforcementLabel: 'Enforcement',
    policyLabel: 'Policy',
    merchantNoticeLabel: 'Original Notice',
    appealStatementLabel: 'Merchant Appeal',
    submittedAtLabel: 'Submitted',
    decidedByLabel: 'Original Decider',
    reviewedByLabel: 'Appeal Reviewer',
    decidedAtLabel: 'Adjudicated',
    decisionNoteResultLabel: 'Review Conclusion',
    decisionFormTitle: 'Adjudicate Appeal',
    outcomeLegend: 'Appeal Decision',
    upholdOption: 'Uphold original enforcement',
    overturnOption: 'Overturn enforcement & restore',
    noteLabel: 'Reason for the decision (the merchant reads it)',
    noteHint: '4-2000 characters. Shown to the merchant with the result: do not write internal notes or raw internal UUIDs.',
    noteError: 'Enter 4-2000 characters without raw 36-character UUIDs.',
    submitButton: 'Record Appeal Decision',
    submitting: 'Recording decision...',
    savedStatus: 'Appeal decision recorded.',
    selfConflictError: 'Independent reviewer required: another staff member must decide this appeal.',
    alreadyDecidedError: 'This appeal has already been decided.',
    forbiddenError: 'Current session is not permitted to decide appeals.',
    genericError: 'Appeal decision could not be saved. Verify input and try again.',
    kinds: {
      WARNING: 'Warning',
      PAGE_TAKEDOWN: 'Page Takedown',
      SITE_FREEZE: 'Site Freeze',
      SERVICE_TERMINATION: 'Service Termination',
    },
  },
  zh: {
    subtitle: '对商户提交的合规处置申诉执行独立复核裁决，全程遵循原处置人回避规则并写入员工操作审计台账。',
    backToOverview: '返回运营总览',
    loadError: '无法从数据库读取商户申诉记录。',
    emptyTitle: '当前没有已提交的商户申诉',
    emptyBody: '商户针对生效中处置提交的申诉会自动进入本队列待独立复核人裁决。',
    readonlyBanner: '当前为只读会话：仅展示授权范围内的申诉记录，裁决写入控件已停用。',
    pendingBadge: '待裁决',
    upheldBadge: '维持原处置',
    overturnedBadge: '撤销原处置',
    selfReviewBadge: '需独立复核人：您是原处置决定人，按回避规则不能复核自己作出的处置。',
    enforcementLabel: '处置类型',
    policyLabel: '违规条款',
    merchantNoticeLabel: '原处置通知',
    appealStatementLabel: '商户申诉陈述',
    submittedAtLabel: '申诉时间',
    decidedByLabel: '原处置人',
    reviewedByLabel: '申诉复核人',
    decidedAtLabel: '裁决时间',
    decisionNoteResultLabel: '复核结论说明',
    decisionFormTitle: '提交申诉裁决',
    outcomeLegend: '裁决结论',
    upholdOption: '维持原处置（驳回申诉）',
    overturnOption: '撤销原处置并恢复状态',
    noteLabel: '复核结论说明（商户会看到）',
    noteHint: '请输入 4–2000 字说明。内容会随结果展示给商户，请勿写内部备注或 36 位原始内部 UUID。',
    noteError: '请填写 4–2000 字复核说明，且不得包含 36 位原始 UUID。',
    submitButton: '确认写入裁决',
    submitting: '正在写入裁决…',
    savedStatus: '申诉裁决已写入数据库并完成审计留痕。',
    selfConflictError: '原处置人回避拦截：必须由另一位平台复核人员裁决该申诉。',
    alreadyDecidedError: '该申诉已完成裁决，不可重复提交。',
    forbiddenError: '当前会话无权执行申诉裁决写入。',
    genericError: '申诉裁决保存失败，请核对输入后重试。',
    kinds: {
      WARNING: '合规警告',
      PAGE_TAKEDOWN: '页面下线',
      SITE_FREEZE: '站点冻结',
      SERVICE_TERMINATION: '终止服务',
    },
  },
} as const

function makeIdempotencyKey(actionRef: string): string {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '').slice(0, 16) : `${Date.now()}0000`
  return `appeal-${actionRef.toLowerCase()}-${rand}`
}

function AppealDecisionCard({
  item,
  en,
  canDecideGlobal,
  onStatusAnnouncement,
}: {
  readonly item: OpsAppealCaseItem
  readonly en: boolean
  readonly canDecideGlobal: boolean
  readonly onStatusAnnouncement: (msg: string) => void
}) {
  const c = en ? COPY.en : COPY.zh
  const router = useRouter()
  const [, startTransition] = useTransition()
  const [outcome, setOutcome] = useState<'UPHELD' | 'OVERTURNED'>('UPHELD')
  const [note, setNote] = useState('')
  const [noteTouched, setNoteTouched] = useState(false)
  const [noteInvalid, setNoteInvalid] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [busy, setBusy] = useState(false)
  const [localDecided, setLocalDecided] = useState<{
    readonly outcome: 'UPHELD' | 'OVERTURNED'
    readonly decisionNote: string
    readonly decidedAtIso: string
    readonly auditRef: string
  } | null>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const idemKeyRef = useRef('')

  const formHeadingId = `appeal-form-heading-${item.actionRef}`
  const noteId = `appeal-note-${item.actionRef}`
  const noteHintId = `appeal-note-hint-${item.actionRef}`
  const noteErrId = `appeal-note-error-${item.actionRef}`

  const effectiveOutcome = localDecided?.outcome ?? item.outcome
  const effectiveDecisionNote = localDecided?.decisionNote ?? item.decisionNote
  const effectiveDecidedAtIso = localDecided?.decidedAtIso ?? item.appealDecidedAtIso
  const displayTenantName = en ? item.tenantName : item.tenantNameZh

  const validateNoteValue = (raw: string): boolean => {
    const trimmed = raw.trim()
    return trimmed.length >= 4 && trimmed.length <= 2000 && !RAW_UUID_RE.test(trimmed)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSubmitError('')
    setNoteTouched(true)
    if (!validateNoteValue(note)) {
      setNoteInvalid(true)
      noteRef.current?.focus()
      return
    }
    setNoteInvalid(false)
    setBusy(true)
    onStatusAnnouncement(c.submitting)
    idemKeyRef.current ||= makeIdempotencyKey(item.actionRef)

    try {
      const response = await fetch('/api/ops/appeals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          actionRef: item.actionRef,
          outcome,
          decisionNote: note.trim(),
          idempotencyKey: idemKeyRef.current,
        }),
      })
      const body = (await response.json().catch(() => ({}))) as {
        readonly detail?: string
        readonly decidedAtIso?: string
        readonly auditRef?: string
      }

      if (!response.ok) {
        const msg =
          response.status === 409 && body.detail === 'independent_reviewer_required'
            ? c.selfConflictError
            : response.status === 409
              ? c.alreadyDecidedError
              : response.status === 403
                ? c.forbiddenError
                : c.genericError
        setSubmitError(msg)
        onStatusAnnouncement(msg)
        return
      }

      idemKeyRef.current = ''
      setLocalDecided({
        outcome,
        decisionNote: note.trim(),
        decidedAtIso: body.decidedAtIso ?? new Date().toISOString(),
        auditRef: body.auditRef ?? '',
      })
      onStatusAnnouncement(c.savedStatus)
      startTransition(() => router.refresh())
    } catch {
      setSubmitError(c.genericError)
      onStatusAnnouncement(c.genericError)
    } finally {
      setBusy(false)
    }
  }

  const badgeTone =
    effectiveOutcome === 'OVERTURNED' ? 'bg-ok-soft text-ok' : effectiveOutcome === 'UPHELD' ? 'bg-surface-muted text-ink' : 'bg-warn-soft text-warn'
  const badgeLabel = effectiveOutcome === 'OVERTURNED' ? c.overturnedBadge : effectiveOutcome === 'UPHELD' ? c.upheldBadge : c.pendingBadge

  return (
    <article
      data-appeal-card={item.actionRef}
      className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs font-semibold text-ink">{item.actionRef}</span>
            <span className="font-mono text-xs text-ink-muted">{item.tenantRef}</span>
            <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${badgeTone}`}>{badgeLabel}</span>
          </div>
          <h3 className="text-base font-semibold text-ink [overflow-wrap:anywhere]">{displayTenantName}</h3>
        </div>
        <div className="text-xs text-ink-muted">
          {c.submittedAtLabel}: {formatOpsMalaysiaDateTime(item.submittedAtIso, true)}
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs font-medium text-ink-muted">{c.enforcementLabel}</dt>
          <dd className="mt-0.5 font-medium text-ink">{c.kinds[item.kind]}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-ink-muted">{c.policyLabel}</dt>
          <dd className="mt-0.5 font-mono text-xs text-ink">{item.policyCode}</dd>
        </div>
        <div>
          <dt className="text-xs font-medium text-ink-muted">{c.decidedByLabel}</dt>
          <dd className="mt-0.5 text-ink">
            {en && /[\u4e00-\u9fff]/.test(item.decidedByName) ? item.decidedByRef : `${item.decidedByName} (${item.decidedByRef})`}
          </dd>
        </div>
      </dl>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm">
          <p className="text-xs font-medium text-ink-muted">{c.merchantNoticeLabel}</p>
          <p className="mt-1 text-ink [overflow-wrap:anywhere]">{item.merchantNotice}</p>
        </div>
        <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm">
          <p className="text-xs font-medium text-ink-muted">{c.appealStatementLabel}</p>
          <p className="mt-1 text-ink [overflow-wrap:anywhere]">{item.appealText}</p>
        </div>
      </div>

      {effectiveOutcome !== null ? (
        <div className="rounded-[var(--radius-control)] border border-line bg-surface-muted p-3 text-sm text-ink">
          <p className="text-xs font-medium text-ink-muted">
            {c.decidedAtLabel}: {formatOpsMalaysiaDateTime(effectiveDecidedAtIso, true)}
            {item.reviewedByRef
              ? ` · ${c.reviewedByLabel}: ${
                  en && /[\u4e00-\u9fff]/.test(item.reviewedByName ?? '') ? item.reviewedByRef : `${item.reviewedByName ?? ''} (${item.reviewedByRef})`
                }`
              : ''}
            {localDecided?.auditRef ? ` · ${localDecided.auditRef}` : ''}
          </p>
          {effectiveDecisionNote ? (
            <p className="mt-1 [overflow-wrap:anywhere]">
              <span className="font-medium">{c.decisionNoteResultLabel}: </span>
              {effectiveDecisionNote}
            </p>
          ) : null}
        </div>
      ) : item.isSelfDecider ? (
        <p
          data-appeal-self-review-blocked="true"
          className="rounded-[var(--radius-control)] border border-line bg-warn-soft px-3.5 py-2.5 text-sm font-medium text-warn"
        >
          {c.selfReviewBadge}
        </p>
      ) : canDecideGlobal && item.canCurrentStaffDecide ? (
        <form
          method="post"
          action="/api/ops/appeals"
          aria-labelledby={formHeadingId}
          noValidate
          onSubmit={(e) => void handleSubmit(e)}
          className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
        >
          <h4 id={formHeadingId} className="text-sm font-semibold text-ink">
            {c.decisionFormTitle}
          </h4>

          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-ink-muted">{c.outcomeLegend}</legend>
            <div className="flex flex-wrap gap-3">
              <div className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3">
                <input
                  type="radio"
                  id={`outcome-upheld-${item.actionRef}`}
                  name={`outcome-${item.actionRef}`}
                  value="UPHELD"
                  checked={outcome === 'UPHELD'}
                  onChange={() => setOutcome('UPHELD')}
                />
                <label htmlFor={`outcome-upheld-${item.actionRef}`} className="cursor-pointer text-sm text-ink">
                  {c.upholdOption}
                </label>
              </div>
              <div className="inline-flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3">
                <input
                  type="radio"
                  id={`outcome-overturned-${item.actionRef}`}
                  name={`outcome-${item.actionRef}`}
                  value="OVERTURNED"
                  checked={outcome === 'OVERTURNED'}
                  onChange={() => setOutcome('OVERTURNED')}
                />
                <label htmlFor={`outcome-overturned-${item.actionRef}`} className="cursor-pointer text-sm text-ink">
                  {c.overturnOption}
                </label>
              </div>
            </div>
          </fieldset>

          <div className="space-y-1">
            <label htmlFor={noteId} className="block text-xs font-medium text-ink">
              {c.noteLabel} <span aria-hidden="true">*</span>
            </label>
            <p id={noteHintId} className="text-xs text-ink-muted">
              {c.noteHint}
            </p>
            <textarea
              ref={noteRef}
              id={noteId}
              name="decisionNote"
              rows={3}
              required
              minLength={4}
              maxLength={2000}
              value={note}
              aria-invalid={noteInvalid ? 'true' : 'false'}
              aria-describedby={noteInvalid ? `${noteHintId} ${noteErrId}` : noteHintId}
              onChange={(e) => {
                const next = e.target.value
                setNote(next)
                if (noteInvalid && validateNoteValue(next)) {
                  setNoteInvalid(false)
                }
              }}
              onBlur={() => {
                if (noteTouched || note.length > 0) {
                  setNoteTouched(true)
                  setNoteInvalid(!validateNoteValue(note))
                }
              }}
              className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-base text-ink"
            />
            {noteInvalid ? (
              <p id={noteErrId} className="text-xs font-medium text-danger">
                {c.noteError}
              </p>
            ) : null}
          </div>

          {submitError ? (
            <p role="alert" className="text-xs font-medium text-danger">
              {submitError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={busy}
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-60"
            >
              {busy ? c.submitting : c.submitButton}
            </button>
          </div>
        </form>
      ) : null}
    </article>
  )
}

export function AppealsDecisionWorkbench({ locale, snapshot }: { readonly locale: string; readonly snapshot: OpsAppealsSnapshot | null }) {
  const en = locale === 'en'
  const c = en ? COPY.en : COPY.zh
  const [liveStatus, setLiveStatus] = useState('')

  return (
    <section data-ops-extended-section="appeals" className="min-w-0 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <p className="max-w-2xl text-sm text-ink-muted">{c.subtitle}</p>
        <Link
          href="/"
          className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
        >
          {c.backToOverview}
        </Link>
      </div>

      <p role="status" aria-live="polite" className="sr-only">
        {liveStatus}
      </p>

      {snapshot === null ? (
        <div role="alert" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm text-danger shadow-[var(--shadow-card)]">
          {c.loadError}
        </div>
      ) : (
        <>
          {!snapshot.canDecide ? (
            <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-4 py-3 text-sm text-ink-muted">{c.readonlyBanner}</p>
          ) : null}

          {snapshot.appeals.length === 0 ? (
            <div
              data-ops-state="empty"
              className="rounded-[var(--radius-card)] border border-line bg-surface px-6 py-10 text-center shadow-[var(--shadow-card)]"
            >
              <h2 className="text-base font-semibold text-ink">{c.emptyTitle}</h2>
              <p className="mx-auto mt-2 max-w-md text-sm text-ink-muted">{c.emptyBody}</p>
            </div>
          ) : (
            <div className="space-y-4">
              {snapshot.appeals.map((item) => (
                <AppealDecisionCard key={item.actionRef} item={item} en={en} canDecideGlobal={snapshot.canDecide} onStatusAnnouncement={setLiveStatus} />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
