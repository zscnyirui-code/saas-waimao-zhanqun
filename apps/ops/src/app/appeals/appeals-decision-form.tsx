'use client'

import { type FormEvent, useRef, useState } from 'react'
import type { OpsAppealOutcome, OpsAppealRow } from '@/server/ops-appeals'

export interface AppealsDecisionFormProps {
  readonly locale: 'en' | 'zh-CN'
  readonly initialAppeals: readonly OpsAppealRow[]
  readonly canAdjudicate: boolean
  readonly formattedSubmittedMap: Readonly<Record<string, string>>
  readonly formattedDecidedMap: Readonly<Record<string, string>>
}

const INPUT_CLASS =
  'ui-interactive mt-1.5 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle aria-invalid:border-danger'

export function AppealsDecisionWorkbench({ locale, initialAppeals, canAdjudicate, formattedSubmittedMap, formattedDecidedMap }: AppealsDecisionFormProps) {
  const en = locale === 'en'
  const [appeals, setAppeals] = useState<readonly OpsAppealRow[]>(initialAppeals)
  const [draftOutcome, setDraftOutcome] = useState<Record<string, OpsAppealOutcome>>({})
  const [draftNote, setDraftNote] = useState<Record<string, string>>({})
  const [errorByRef, setErrorByRef] = useState<Record<string, string>>({})
  const [receiptByRef, setReceiptByRef] = useState<Record<string, string>>({})
  const [submittingRef, setSubmittingRef] = useState<string | null>(null)
  const noteRefs = useRef<Record<string, HTMLTextAreaElement | null>>({})

  const handleDecide = async (event: FormEvent<HTMLFormElement>, appeal: OpsAppealRow) => {
    event.preventDefault()
    if (!canAdjudicate || submittingRef) return

    const selectedOutcome: OpsAppealOutcome = draftOutcome[appeal.appealRef] ?? 'UPHELD'
    const note = (draftNote[appeal.appealRef] ?? '').trim()
    if (note.length < 4) {
      setErrorByRef((prev) => ({
        ...prev,
        [appeal.appealRef]: en
          ? 'Enter a review rationale of at least 4 characters before recording the decision.'
          : '请填写至少 4 个字符的复核结论依据后再提交。',
      }))
      noteRefs.current[appeal.appealRef]?.focus()
      return
    }

    setSubmittingRef(appeal.appealRef)
    setErrorByRef((prev) => {
      const next = { ...prev }
      delete next[appeal.appealRef]
      return next
    })

    try {
      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const res = await fetch('/api/ops/appeals', {
        method: 'POST',
        headers: origin ? { 'Content-Type': 'application/json', Origin: origin } : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          appealRef: appeal.appealRef,
          outcome: selectedOutcome,
          decisionNote: note,
        }),
      })
      const payload = (await res.json().catch(() => null)) as {
        readonly ok?: boolean
        readonly appeal?: OpsAppealRow
        readonly actionRef?: string
        readonly detail?: string
      } | null

      if (!res.ok || !payload?.ok || !payload.appeal) {
        const msg =
          payload?.detail === 'independent_reviewer_required'
            ? en
              ? 'Independent reviewer required: the operator who issued the original enforcement cannot adjudicate this appeal.'
              : '独立复核要求：做出原处置的员工不能复核该申诉。'
            : res.status === 409
              ? en
                ? 'This appeal already has a recorded decision.'
                : '该申诉已存在生效裁决，不可重复提交。'
              : res.status === 403
                ? en
                  ? 'Your current role is not authorized to adjudicate appeals.'
                  : '当前角色无权执行申诉裁决。'
                : en
                  ? 'Could not save the appeal decision. Please retry.'
                  : '保存申诉裁决失败，请稍后重试。'
        setErrorByRef((prev) => ({ ...prev, [appeal.appealRef]: msg }))
        return
      }

      const updated = payload.appeal
      setAppeals((prev) => prev.map((item) => (item.appealRef === appeal.appealRef ? updated : item)))
      setReceiptByRef((prev) => ({
        ...prev,
        [appeal.appealRef]: en
          ? `Decision recorded (${updated.outcome === 'OVERTURNED' ? 'Overturned' : 'Upheld'} · Audit ${payload.actionRef ?? 'ACT'}).`
          : `申诉裁决已记录（${updated.outcome === 'OVERTURNED' ? '撤销原处置' : '维持原处置'} · 审计编号 ${payload.actionRef ?? 'ACT'}）。`,
      }))
    } catch {
      setErrorByRef((prev) => ({
        ...prev,
        [appeal.appealRef]: en ? 'Network interruption while saving the decision.' : '网络中断，裁决尚未保存。',
      }))
    } finally {
      setSubmittingRef(null)
    }
  }

  if (appeals.length === 0) {
    return (
      <p data-appeals-empty="true" className="text-sm text-ink-muted">
        {en ? 'No merchant enforcement appeals have been submitted.' : '当前暂无商户提交的处置申诉记录。'}
      </p>
    )
  }

  return (
    <ul data-appeals-list="true" className="space-y-4">
      {appeals.map((item) => {
        const selectedOutcome: OpsAppealOutcome = draftOutcome[item.appealRef] ?? 'UPHELD'
        const fieldError = errorByRef[item.appealRef]
        const receiptMsg = receiptByRef[item.appealRef]
        const headingId = `appeal-heading-${item.appealRef}`
        const noteId = `appeal-note-${item.appealRef}`
        const errorId = `appeal-error-${item.appealRef}`
        const submittedDisplay = formattedSubmittedMap[item.appealRef] ?? item.submittedAtIso
        const decidedDisplay = item.decidedAtIso ? (formattedDecidedMap[item.appealRef] ?? item.decidedAtIso) : null

        return (
          <li key={item.appealRef} data-appeal-card={item.appealRef} className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-ink">{item.appealRef}</span>
                <span className="rounded-[var(--radius-pill)] border border-line bg-surface px-2.5 py-0.5 font-mono text-xs text-ink-muted">
                  {item.tenantRef}
                </span>
                <h2 id={headingId} className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                  {item.tenant}
                </h2>
              </div>
              <span
                data-appeal-outcome={item.outcome ?? 'PENDING'}
                className={
                  item.outcome === 'OVERTURNED'
                    ? 'rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok'
                    : item.outcome === 'UPHELD'
                      ? 'rounded-[var(--radius-pill)] border border-warn/30 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn'
                      : 'rounded-[var(--radius-pill)] border border-line-strong bg-surface px-2.5 py-0.5 text-xs font-medium text-ink'
                }
              >
                {item.outcome === 'UPHELD'
                  ? en
                    ? 'Upheld'
                    : '维持处置'
                  : item.outcome === 'OVERTURNED'
                    ? en
                      ? 'Overturned'
                      : '撤销处置'
                    : en
                      ? 'Awaiting decision'
                      : '待独立复核'}
              </span>
            </div>

            <dl className="grid grid-cols-1 gap-2 text-xs text-ink-muted sm:grid-cols-3">
              <div>
                <dt className="font-medium text-ink">{en ? 'Enforcement Action' : '原处置类型'}</dt>
                <dd className="mt-0.5">
                  {item.kind} · {item.policyCode}
                </dd>
              </div>
              <div>
                <dt className="font-medium text-ink">{en ? 'Submitted (UTC+8)' : '申诉提交时间 (UTC+8)'}</dt>
                <dd className="mt-0.5 font-mono">{submittedDisplay}</dd>
              </div>
              <div>
                <dt className="font-medium text-ink">{en ? 'Enforcement Status' : '当前处置状态'}</dt>
                <dd className="mt-0.5 font-mono">{item.status}</dd>
              </div>
            </dl>

            <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs">
              <p className="font-medium text-ink">{en ? 'Merchant Appeal Statement' : '商户申诉陈述'}</p>
              <p className="text-ink-muted [overflow-wrap:anywhere]">{item.appealText}</p>
            </div>

            {receiptMsg ? (
              <p role="status" data-appeal-receipt={item.appealRef} className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
                {receiptMsg}
              </p>
            ) : null}

            {item.outcome !== null ? (
              <div className="rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs text-ink-muted">
                <p className="font-medium text-ink">
                  {en ? 'Recorded Review Note' : '已生效复核结论'}
                  {decidedDisplay ? ` · ${decidedDisplay}` : ''}
                </p>
                {item.decisionNote ? <p className="mt-1 [overflow-wrap:anywhere]">{item.decisionNote}</p> : null}
              </div>
            ) : canAdjudicate ? (
              item.requiresDifferentReviewer ? (
                <p
                  role="status"
                  data-appeal-independent-guard={item.appealRef}
                  className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2.5 text-xs text-warn"
                >
                  {en
                    ? 'Independent review required (I2-06): you issued the original enforcement action, so another authorized operator must adjudicate this appeal.'
                    : '独立复核守卫（I2-06）：您是原处置发起人，须由另一位授权运营人员裁决本申诉。'}
                </p>
              ) : (
                <form
                  method="post"
                  action="/api/ops/appeals"
                  noValidate
                  aria-labelledby={headingId}
                  data-appeal-decision-form={item.appealRef}
                  onSubmit={(e) => void handleDecide(e, item)}
                  className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-3.5"
                >
                  <fieldset className="space-y-2">
                    <legend className="text-xs font-semibold text-ink">{en ? 'Adjudication Outcome' : '申诉复核裁决'}</legend>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3">
                        <input
                          id={`outcome-upheld-${item.appealRef}`}
                          type="radio"
                          name={`outcome_${item.appealRef}`}
                          value="UPHELD"
                          checked={selectedOutcome === 'UPHELD'}
                          onChange={() => setDraftOutcome((prev) => ({ ...prev, [item.appealRef]: 'UPHELD' }))}
                          className="size-4 accent-brand"
                        />
                        <label htmlFor={`outcome-upheld-${item.appealRef}`} className="flex min-h-11 flex-1 cursor-pointer items-center text-xs text-ink">
                          {en ? 'Uphold Enforcement' : '维持原处置 (UPHELD)'}
                        </label>
                      </div>
                      <div className="flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-canvas px-3">
                        <input
                          id={`outcome-overturned-${item.appealRef}`}
                          type="radio"
                          name={`outcome_${item.appealRef}`}
                          value="OVERTURNED"
                          checked={selectedOutcome === 'OVERTURNED'}
                          onChange={() => setDraftOutcome((prev) => ({ ...prev, [item.appealRef]: 'OVERTURNED' }))}
                          className="size-4 accent-brand"
                        />
                        <label htmlFor={`outcome-overturned-${item.appealRef}`} className="flex min-h-11 flex-1 cursor-pointer items-center text-xs text-ink">
                          {en ? 'Overturn & Lift Enforcement' : '支持申诉并撤销处置 (OVERTURNED)'}
                        </label>
                      </div>
                    </div>
                  </fieldset>

                  <div>
                    <label htmlFor={noteId} className="block text-xs font-semibold text-ink">
                      {en ? 'Review Rationale (4–2000 chars)' : '复核结论与审计依据（4–2000 字）'}
                    </label>
                    <textarea
                      ref={(el) => {
                        noteRefs.current[item.appealRef] = el
                      }}
                      id={noteId}
                      name="decisionNote"
                      required
                      minLength={4}
                      maxLength={2000}
                      rows={2}
                      value={draftNote[item.appealRef] ?? ''}
                      onChange={(e) => {
                        const val = e.target.value
                        setDraftNote((prev) => ({ ...prev, [item.appealRef]: val }))
                        if (fieldError) {
                          setErrorByRef((prev) => {
                            const next = { ...prev }
                            delete next[item.appealRef]
                            return next
                          })
                        }
                      }}
                      aria-invalid={fieldError ? 'true' : 'false'}
                      aria-describedby={fieldError ? errorId : undefined}
                      placeholder={en ? 'Document evidence verified and independent review conclusion...' : '请记录核验过的凭证与独立复核裁决理由…'}
                      className={INPUT_CLASS}
                    />
                    {fieldError ? (
                      <p id={errorId} role="alert" className="mt-1.5 text-xs font-medium text-danger">
                        {fieldError}
                      </p>
                    ) : null}
                  </div>

                  <button
                    type="submit"
                    data-action="submit-appeal-decision"
                    disabled={submittingRef === item.appealRef}
                    className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-xs font-medium text-on-brand hover:bg-brand-strong"
                  >
                    {submittingRef === item.appealRef
                      ? en
                        ? 'Recording Decision...'
                        : '正在写入裁决…'
                      : en
                        ? 'Record Independent Decision'
                        : '提交独立复核裁决'}
                  </button>
                </form>
              )
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
