'use client'
// AI 一句话修改面板（C3-14 / C3-PUCK-D，对齐 Figma 116:976）：
// 提议与审查在服务端（真实 ai-gateway 结构化输出 + 租户计量；无凭据或故障优雅降级沙盒）；客户端保留完整多步撤销栈。
import type { Data } from '@puckeditor/core'
import { useLocale, useTranslations } from 'next-intl'
import { useRef, useState } from 'react'
import { formatExactMicros } from '@/app/wallet/exact-amount'
import aiEn from '@/components/ai/messages.en.json'
import aiZh from '@/components/ai/messages.zh-CN.json'
import { usdPerMtok } from '@/components/ai/metered-text-box'
import { popUndoState, pushUndoState } from '@/editor/ai-edit'
import { HoldToTalk } from '@/editor/hold-to-talk'
import { deepEqual } from '@/editor/tree'
import type { EditorAiStatus } from '@/server/ai-proposer'
import { type AiProposeResult, aiProposeAction } from './actions'
import { AiFeedback } from './ai-feedback'
import type { EditorLocale } from './demo-page'

const BTN =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const BTN_PRIMARY =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:opacity-40'

type Note = { kind: 'ok' | 'info'; text: string } | null

export function AiPanel({
  data,
  locale,
  onReplace,
  refusal,
  pageId,
  lockHolderNow,
  status,
}: {
  data: Data
  locale: EditorLocale
  /** what to show for the issues of a refused page */
  refusal?: (page: Data, issues: readonly string[]) => string[]
  /** false: the editor refused the change and the draft is as it was. */
  onReplace: (next: Data) => unknown
  pageId?: string
  lockHolderNow?: () => Promise<string | null>
  status?: EditorAiStatus
}) {
  const t = useTranslations('editor')
  const uiLocale = useLocale()
  const [instruction, setInstruction] = useState('')
  const [submittedInstruction, setSubmittedInstruction] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState<{ source: Data; locale: EditorLocale; result: AiProposeResult } | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [undoStack, setUndoStack] = useState<Data[]>([])
  const [note, setNote] = useState<Note>(null)
  const [appliedCount, setAppliedCount] = useState<number | null>(null)
  const [proposalNo, setProposalNo] = useState(0)
  const [notApplied, setNotApplied] = useState<string | null>(null)
  const [applying, setApplying] = useState(false)
  // a higher figure the server answered with replaces the one read with the page
  const [raisedTo, setRaisedTo] = useState<string | null>(null)
  const upTo = status?.upTo ? { ...status.upTo, amountMicros: raisedTo ?? status.upTo.amountMicros } : undefined
  const dataRef = useRef(data)
  dataRef.current = data
  const inputRef = useRef<HTMLInputElement>(null)
  const focusInput = (): void => {
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  // confirmed: the estimate the merchant agreed to after being asked (cost-cap threshold)
  const propose = async (trimmed: string, confirmed?: string): Promise<void> => {
    // 整页预览只适用于发起提议时的草稿，响应到达时用户可能已继续编辑。
    const source = structuredClone(data)
    setBusy(true)
    setNote(null)
    setAppliedCount(null)
    setFailure(null)
    setNotApplied(null)
    setReview(null)
    setSubmittedInstruction(trimmed)
    const to = upTo ? [pageId ?? null, confirmed, upTo.amountMicros] : confirmed ? [pageId ?? null, confirmed] : pageId ? [pageId] : []
    const r = await aiProposeAction(data, trimmed, locale, ...(to as [string?, string?, string?])).catch((err: unknown) => {
      setFailure(String(err))
      return null
    })
    setBusy(false)
    if (r && !r.ok && r.confirm) setRaisedTo(r.confirm.amountMicros)
    if (r) {
      setProposalNo((n) => n + 1)
      const result = r.ok || r.confirm || !refusal ? r : { ...r, issues: refusal(source, r.issues) }
      setReview({ source, locale, result })
    }
  }

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    const trimmed = instruction.trim()
    if (busy || trimmed === '') return
    await propose(trimmed)
  }

  const result = review?.result
  const proposal = result?.ok ? result : null
  const hasChange = proposal ? proposal.changed.length + proposal.removed.length > 0 || proposal.rootChanged : false
  const matchesDraft = () => review?.locale === locale && deepEqual(review.source, data)
  const stale = hasChange && !matchesDraft()
  // Before a request the server says what the next one will do; an answer that did use the model says so itself
  const willPay = status?.mode === 'paid' && !status.short && !(proposal?.mode === 'sandbox' && proposal.fallbackReason === 'insufficient_balance')
  // the model was asked and did not give a usable answer: what follows, if anything, is the free sandbox's
  const modelFailed = proposal?.mode === 'sandbox' && (proposal.fallbackReason === 'gateway_error' || proposal.fallbackReason === 'output_rejected')
  const isGateway = proposal?.mode === 'gateway' || (willPay && !modelFailed)
  const lacking = proposal?.mode === 'sandbox' && proposal.fallbackReason === 'insufficient_balance'
  const rate = (micros: string) => `USD ${usdPerMtok.format(Number(micros) / 1_000_000)}`

  const money = (charge: { amountMicros: number | string; currency: string }) =>
    formatExactMicros(String(charge.amountMicros), uiLocale === 'en' ? 'en' : 'zh-CN', charge.currency)
  const shared = uiLocale === 'en' ? aiEn : aiZh
  const perMtok = (words: string, p: { inputUsdMicrosPerMtok: string; outputUsdMicrosPerMtok: string }) =>
    words
      .replace('{input}', usdPerMtok.format(Number(p.inputUsdMicrosPerMtok) / 1_000_000))
      .replace('{output}', usdPerMtok.format(Number(p.outputUsdMicrosPerMtok) / 1_000_000))

  // a failed call with nothing to apply is said as a failure, without an empty proposal
  const callFailed =
    modelFailed && !hasChange ? (proposal.charge ? t('aiCallFailedCharged', { amount: money(proposal.charge) }) : shared.reasons.gateway_error) : null
  const shown = callFailed ? null : proposal

  const fallbackBanner =
    proposal?.mode === 'sandbox'
      ? proposal.fallbackReason === 'insufficient_balance'
        ? proposal.shortfall
          ? t(proposal.shortfall.neededMicros === null ? 'aiNoCredits' : proposal.shortfall.cause === 'budget' ? 'aiShortfallBudget' : 'aiShortfallCredits', {
              needed: money({ amountMicros: proposal.shortfall.neededMicros ?? 0, currency: proposal.shortfall.currency }),
              available: money({ amountMicros: proposal.shortfall.availableMicros, currency: proposal.shortfall.currency }),
            })
          : t('aiFallbackInsufficientBalance')
        : proposal.fallbackReason === 'output_rejected'
          ? t('aiFallbackOutputRejected', { amount: proposal.charge ? money(proposal.charge) : '' })
          : proposal.fallbackReason === 'price_unavailable'
            ? t('aiFallbackPriceUnavailable')
            : proposal.fallbackReason === 'duplicate_request'
              ? t('aiFallbackDuplicate')
              : proposal.fallbackReason === 'gateway_error'
                ? t('aiFallbackGatewayError')
                : proposal.fallbackReason === 'model_not_allowed'
                  ? t('aiFallbackModelNotAllowed')
                  : proposal.fallbackReason === 'read_only'
                    ? t('aiFallbackReadOnly')
                    : t('aiFallbackMissingKeyMode')
      : null

  const planSteps: { key: string; text: string }[] = proposal
    ? [
        ...proposal.changed.map((c) => ({ key: `chg-${c.id}`, text: `${c.label} (${c.id})` })),
        ...proposal.removed.map((c) => ({ key: `rm-${c.id}`, text: `${t('aiRemovedBlocks', { count: 1 })} ${c.label} (${c.id})` })),
        ...(proposal.rootChanged ? [{ key: 'root', text: t('aiRootChanged') }] : []),
      ]
    : []

  return (
    <section aria-labelledby="ai-edit-title" className="mt-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ai-edit-title" className="flex items-center gap-1.5 text-base font-medium text-brand">
          <span aria-hidden="true">✦</span>
          <span>{t('aiTitle')}</span>
        </h2>
        <span
          className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${isGateway ? 'bg-brand-soft text-brand' : 'border border-line bg-canvas text-ink-muted'}`}
        >
          {isGateway ? t('aiGatewayTag') : t('aiSandboxTag')}
        </span>
      </div>
      {isGateway || status?.mode === 'paid' ? null : <p className="mt-1 text-sm text-ink-muted">{t.raw('aiSandboxNote')}</p>}
      {willPay && status?.price ? (
        <p data-ai-cost="true" className="mt-1 text-sm text-ink-muted">
          {upTo
            ? [
                (status.backup ? shared.costWithBackup : shared.cost).replace('{amount}', money(upTo)),
                perMtok(shared.price, status.price),
                ...(status.backup ? [perMtok(shared.backupPrice, status.backup)] : []),
              ].join(' ')
            : t('aiPaidNote', { input: rate(status.price.inputUsdMicrosPerMtok), output: rate(status.price.outputUsdMicrosPerMtok) })}{' '}
          <a className="text-brand underline" href="/wallet">
            {t('aiPriceList')}
          </a>
        </p>
      ) : null}
      {status?.short === 'workspace_suspended' ? (
        <p data-ai-short={status.short} className="mt-1 text-sm text-ink">
          {t('aiWorkspaceSuspended')}
        </p>
      ) : status?.short === 'no_price' ? (
        <p data-ai-short={status.short} className="mt-1 text-sm text-ink">
          {t('aiNoPriceInCurrency', { currency: status.currency ?? '' })}
        </p>
      ) : status?.short || lacking ? (
        <p data-ai-short={status?.short ?? 'unknown'} className="mt-1 text-sm text-ink">
          {status?.short === 'budget' ? t('aiShortBudget') : status?.short === 'credits' ? t('aiShortCredits') : null}{' '}
          {status?.short !== 'budget' ? (
            <a className="me-3 inline-flex min-h-11 items-center text-brand underline" href="/wallet/topup">
              {t('aiTopUp')}
            </a>
          ) : null}
          {status?.short !== 'credits' ? (
            <a className="inline-flex min-h-11 items-center text-brand underline" href="/wallet/budget-invoice">
              {t('aiBudgetSettings')}
            </a>
          ) : null}
        </p>
      ) : null}
      {status?.needed ? (
        <p data-ai-needed="" className="text-sm text-ink">
          {(uiLocale === 'en' ? aiEn : aiZh).needed.replace(
            '{amount}',
            formatExactMicros(status.needed.amountMicros, uiLocale === 'en' ? 'en' : 'zh-CN', status.needed.currency),
          )}
        </p>
      ) : null}

      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => void submit(e)}>
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
          <label htmlFor="ai-instruction" className="text-sm font-medium text-ink">
            {t('aiLabel')}
          </label>
          <input
            id="ai-instruction"
            ref={inputRef}
            type="text"
            maxLength={500}
            autoComplete="off"
            className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm"
            placeholder={t('aiPlaceholder')}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />
        </div>
        <HoldToTalk uiLocale={uiLocale} onText={(heard) => setInstruction((prev) => (prev.trim() ? `${prev.trim()} ${heard}` : heard).slice(0, 500))} />
        <button type="submit" className={BTN_PRIMARY} disabled={busy || instruction.trim() === ''}>
          {t('aiSubmit')}
        </button>
        {undoStack.length > 0 ? (
          <button
            type="button"
            className={BTN}
            onClick={() => {
              const popped = popUndoState(undoStack)
              if (!popped.restored) return
              if (onReplace(popped.restored) === false) return
              setUndoStack(popped.stack)
              setAppliedCount(null)
              setNote({ kind: 'info', text: t('aiUndone') })
              focusInput()
            }}
          >
            {undoStack.length > 1 ? t('aiUndoCount', { count: undoStack.length }) : t('aiUndo')}
          </button>
        ) : null}
      </form>

      {busy ? <p className="mt-2 text-sm font-medium text-info">{t('aiBusy')}</p> : null}
      {failure ? (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t('aiFailed', { message: failure })}
        </p>
      ) : null}
      {result && !result.ok && !result.confirm ? (
        <div role="alert" className="mt-3 rounded-[var(--radius-control)] bg-danger-soft p-3 text-sm">
          <p className="font-medium text-danger">{t('aiRejected')}</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-danger">
            {result.issues.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {result && !result.ok && result.confirm ? (
        <div role="status" data-ai-question="true" className="mt-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink">
          <p className="font-medium">{t('aiConfirmTitle')}</p>
          <p className="mt-1">{result.issues.join(' ')}</p>
          {submittedInstruction ? (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button type="button" data-ai-confirm="true" className={BTN} onClick={() => void propose(submittedInstruction, result.confirm?.amountMicros)}>
                {t('aiConfirmRun')}
              </button>
              <a className="inline-flex min-h-11 items-center text-brand underline" href="/wallet/cost-cap">
                {t('aiCostCapSettings')}
              </a>
            </div>
          ) : null}
        </div>
      ) : null}

      <p role="status" aria-live="polite" className="mt-2 text-sm font-medium empty:hidden">
        {shown ? t('aiSummary', { summary: shown.summary }) : (note?.text ?? '')}
      </p>

      {appliedCount !== null ? (
        <section data-ai-applied="true" className="mt-3 rounded-[var(--radius-card)] border border-ok/25 bg-ok-soft p-3 text-sm">
          <h3 className="font-semibold text-ink">{uiLocale !== 'en' ? '已应用到草稿' : 'Applied to draft'}</h3>
          <p className="mt-1 text-ink-muted">
            {uiLocale !== 'en'
              ? `已应用所示 ${appliedCount} 处修改`
              : appliedCount === 1
                ? 'Applied the 1 change shown'
                : `Applied the ${appliedCount} changes shown`}
          </p>
        </section>
      ) : null}

      {callFailed ? (
        <p role="alert" className="mt-3 rounded-[var(--radius-control)] bg-danger-soft p-3 text-sm text-danger">
          {callFailed}
        </p>
      ) : null}

      {proposal && !callFailed ? (
        <div className="mt-3 space-y-3">
          {submittedInstruction ? (
            <div className="flex justify-end">
              <p className="max-w-[90%] rounded-[var(--radius-card)] bg-brand px-3 py-2 text-sm text-on-brand">{submittedInstruction}</p>
            </div>
          ) : null}

          {fallbackBanner ? (
            <p role="status" className="rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-xs text-warn">
              {fallbackBanner}
            </p>
          ) : null}

          {proposal.mode === 'gateway' && proposal.chargeCapped ? <p className="text-xs text-ink-muted">{t('aiChargeCapped')}</p> : null}
          {proposal.mode === 'gateway' && proposal.endpointKey ? (
            <p className="text-xs text-ink-muted">
              {proposal.charge
                ? t('aiCostCaption', {
                    endpoint: proposal.endpointKey,
                    amount: money(proposal.charge),
                  })
                : t('aiNoChargeCaption', { endpoint: proposal.endpointKey })}
            </p>
          ) : null}

          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-3 text-sm">
            {planSteps.length > 0 ? (
              <ol className="space-y-2">
                {planSteps.map((step, index) => (
                  <li key={step.key} className="flex items-center gap-2">
                    <span className="inline-flex size-[22px] shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-medium text-brand">
                      {index + 1}
                    </span>
                    <span className="min-w-0 text-sm text-ink">{step.text}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-ink-muted">{t('aiNoChange')}</p>
            )}

            {stale ? (
              <p role="status" className="mt-3 rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-xs text-warn">
                {uiLocale === 'zh-CN' ? '草稿已更改，请重新生成提议。' : 'The draft has changed. Request a new proposal.'}
              </p>
            ) : (
              <p className="mt-3 rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">{t('aiValidationClean')}</p>
            )}

            {notApplied ? (
              <p role="alert" className="mt-3 rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                {notApplied}
              </p>
            ) : null}

            {hasChange && !stale ? <p className="mt-2 text-xs text-ink-muted">{t('aiUndoHint')}</p> : null}

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                className={BTN_PRIMARY}
                disabled={!hasChange || stale || applying}
                onClick={async () => {
                  if (!hasChange || !matchesDraft()) return
                  setApplying(true)
                  setNotApplied(null)
                  setNote(null)
                  const zh = uiLocale !== 'en'
                  const unchanged = zh ? '草稿没有改动。' : 'The draft is unchanged.'
                  const charged =
                    proposal.mode === 'gateway' && proposal.charge
                      ? zh
                        ? '模型已运行，本次提议的费用照常收取。'
                        : 'The model ran, so the proposal stays charged.'
                      : ''
                  const refuse = (why: string) => setNotApplied([why, unchanged, charged].filter(Boolean).join(zh ? '' : ' '))
                  try {
                    const holder = (await lockHolderNow?.()) ?? null
                    if (holder !== null) return refuse(zh ? `未应用：当前页面正在由 ${holder} 编辑。` : `Not applied: ${holder} is editing this page now.`)
                    // The draft may have moved on while the lock was being checked.
                    if (!deepEqual(review?.source, dataRef.current)) return
                    const before = dataRef.current
                    if (onReplace(proposal.data) === false) return refuse(zh ? '未应用：当前页面为只读。' : 'Not applied: this page is read-only for you.')
                    const totalChanges = proposal.changed.length + proposal.removed.length + (proposal.rootChanged ? 1 : 0)
                    setUndoStack((prev) => pushUndoState(prev, before))
                    setReview(null)
                    setAppliedCount(totalChanges)
                    setNote({ kind: 'ok', text: t('aiApplied') })
                    focusInput()
                  } catch {
                    refuse(zh ? '未应用：无法检查编辑锁，请重试。' : 'Not applied: the edit lock could not be checked. Try again.')
                  } finally {
                    setApplying(false)
                  }
                }}
              >
                {t('aiApply')}
              </button>
              <button
                type="button"
                className={BTN}
                onClick={() => {
                  setReview(null)
                  focusInput()
                }}
              >
                {t('aiDiscard')}
              </button>
            </div>
          </div>
          <AiFeedback key={proposalNo} modelCallId={proposal.modelCallId ?? null} sandbox={proposal.mode === 'sandbox'} />
        </div>
      ) : null}
    </section>
  )
}
