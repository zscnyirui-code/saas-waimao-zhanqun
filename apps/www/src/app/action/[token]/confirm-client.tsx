'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'
import { type ActionLinkState, resolveActionLinkState } from './action-link-state'
import { type QuickActionConsumeClientOutcome, submitQuickActionConsume } from './quick-action-submit'

export { type ActionLinkState, resolveActionLinkState }
export type ActionKind = 'POST_CANCEL' | 'POST_CONFIRM'

export interface ActionLinkSummary {
  tokenFingerprint: string
  actionKind: ActionKind
  channelLabel: string
  targetRef: string
  expiresInMinutes: 15
}

export interface ActionConfirmSubmissionResult {
  status: 'pending_integration'
  executed: false
  message: string
}

interface ActionRuntimeReceipt {
  readonly receiptId: string
  readonly consumedAtIso: string
  readonly targetSummary?: string
}

function getActionCopy(locale: string) {
  return (locale === 'en' ? en : zhCN).pages.actionConfirm
}

function getRuntimeCopy(locale: string) {
  if (locale === 'en') {
    return {
      confirmingButton: 'Verifying token…',
      receiptIdLabel: 'Receipt ID',
      consumedAtLabel: 'Verified at',
      alreadyUsedAlert:
        'This verification token has already been used and replay was blocked; no workspace data was changed without signing in. Sign in to Merchant Admin or the mobile approval workbench to confirm actions.',
      unavailableAlert: 'The verification request could not be completed and no changes were made. Sign in to Merchant Admin directly.',
    }
  }
  return {
    confirmingButton: '正在核验令牌…',
    receiptIdLabel: '核验回执编号',
    consumedAtLabel: '核验记录时间',
    alreadyUsedAlert: '该核验令牌已被使用且系统已拦截重复提交，未在免登录状态下修改工作区数据。请登录商户后台或移动审批工作台继续处理。',
    unavailableAlert: '核验请求未能完成，当前未产生任何业务变更。请直接登录商户后台处理。',
  }
}

function maskTokenFingerprint(token: string): string {
  const trimmed = token.trim()
  if (!trimmed) return '—'
  if (trimmed.length <= 10) {
    return `${trimmed.slice(0, 3)}…${trimmed.slice(-2)}`
  }
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`
}

export function buildActionLinkSummary(token: string, locale: string, actionKind?: ActionKind, targetSummary?: string): ActionLinkSummary {
  const copy = getActionCopy(locale)
  const resolvedKind: ActionKind = actionKind ?? (token.toLowerCase().includes('confirm') ? 'POST_CONFIRM' : 'POST_CANCEL')
  const fingerprint = maskTokenFingerprint(token)
  const cleanTarget = targetSummary?.trim()

  return {
    tokenFingerprint: fingerprint,
    actionKind: resolvedKind,
    channelLabel: copy.channelDefault,
    targetRef: cleanTarget ? cleanTarget : `${resolvedKind} · ${fingerprint}`,
    expiresInMinutes: 15,
  }
}

/**
 * 后端短链核销接口尚未接入或离线回退时的诚实回执：
 * 严禁伪造真实业务已落库执行，明确返回 `executed: false`。
 */
export function formatActionConfirmSubmissionResult(locale: string): ActionConfirmSubmissionResult {
  const copy = getActionCopy(locale)
  return {
    status: 'pending_integration',
    executed: false,
    message: copy.pendingIntegrationNotice,
  }
}

function buildClientIdempotencyKey(tokenFingerprint: string, instanceId: string): string {
  const safeInstance = instanceId.replace(/[^A-Za-z0-9_-]/g, '') || 'inst'
  const safeFp = tokenFingerprint.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'tok'
  return `w08-${safeFp}-${safeInstance}`
}

/**
 * W08 签名短链确认交互区（Figma 04 平台官网 · 54:150 / cnlink / cnreceipt / cnexpired）：
 * - 遵循 A6-08 与 mwg: forms / accessibility / security：打开页面零写请求，仅在用户显式提交确认表单后核销；
 * - 确认中同步锁定防连点；首次核销成功展示真实回执编号与时间戳，重放或过期诚实切入失效态并提供后台登录入口。
 */
export function ActionConfirmClient({
  locale,
  token,
  adminUrl,
  initialState,
  actionKind,
  targetSummary,
  expiresAtIso,
}: {
  locale: string
  token: string
  adminUrl: string
  initialState?: ActionLinkState
  actionKind?: ActionKind
  targetSummary?: string
  expiresAtIso?: string
}) {
  const copy = getActionCopy(locale)
  const runtimeCopy = getRuntimeCopy(locale)
  const instanceId = useId()
  const baseState: ActionLinkState =
    initialState === 'valid' || initialState === 'executed' || initialState === 'expired' ? initialState : resolveActionLinkState(token)

  const propResetKey = `${token}\0${initialState ?? ''}`
  const [trackedKey, setTrackedKey] = useState(propResetKey)
  const [runtimeState, setRuntimeState] = useState<ActionLinkState | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [receipt, setReceipt] = useState<ActionRuntimeReceipt | null>(null)
  const [alertMessage, setAlertMessage] = useState<string | null>(null)
  const submittingRef = useRef(false)

  if (trackedKey !== propResetKey) {
    setTrackedKey(propResetKey)
    setRuntimeState(null)
    setIsSubmitting(false)
    setReceipt(null)
    setAlertMessage(null)
    submittingRef.current = false
  }

  const state: ActionLinkState = runtimeState ?? baseState
  const summary = buildActionLinkSummary(token, locale, actionKind, receipt?.targetSummary ?? targetSummary)
  const adminHref = `${adminUrl.replace(/\/$/, '')}/login`

  const handleConfirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (state !== 'valid' || submittingRef.current) return

    submittingRef.current = true
    setIsSubmitting(true)
    setAlertMessage(null)

    const outcome: QuickActionConsumeClientOutcome = await submitQuickActionConsume({
      token,
      confirm: true,
      idempotencyKey: buildClientIdempotencyKey(summary.tokenFingerprint, instanceId),
      locale,
    })

    if (outcome.kind === 'executed') {
      setReceipt({
        receiptId: outcome.receiptId,
        consumedAtIso: outcome.consumedAtIso,
        targetSummary: outcome.targetSummary,
      })
      setRuntimeState('executed')
      setIsSubmitting(false)
      return
    }

    if (outcome.kind === 'already_used') {
      setAlertMessage(runtimeCopy.alreadyUsedAlert)
      setRuntimeState('expired')
      setIsSubmitting(false)
      return
    }

    if (outcome.kind === 'expired') {
      setAlertMessage(copy.expiredHint)
      setRuntimeState('expired')
      setIsSubmitting(false)
      return
    }

    submittingRef.current = false
    setIsSubmitting(false)
    setAlertMessage(runtimeCopy.unavailableAlert)
  }

  const actionLabel = summary.actionKind === 'POST_CONFIRM' ? copy.actionConfirmLabel : copy.actionCancelLabel

  const badgeClass = state === 'executed' ? 'bg-ok-soft text-ok' : state === 'expired' ? 'bg-danger-soft text-danger' : 'bg-info-soft text-info'

  const badgeText = state === 'executed' ? copy.badgeExecuted : state === 'expired' ? copy.badgeExpired : copy.badgeValid

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6">
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-6 shadow-[var(--shadow-card)] md:p-8">
        <div className="flex flex-wrap items-center gap-2.5">
          <p className="text-xs font-medium text-brand-strong">{copy.eyebrow}</p>
          <span className={`inline-flex rounded-[var(--radius-pill)] px-3 py-0.5 text-xs font-medium ${badgeClass}`}>{badgeText}</span>
        </div>

        <h1 className="mt-2.5 text-[24px] font-bold leading-[32px] text-ink md:text-[28px] md:leading-[36px]">
          {state === 'executed' ? copy.executedHeading : state === 'expired' ? copy.expiredHeading : copy.title}
        </h1>
        <p className="mt-2.5 text-sm leading-6 text-ink-muted">
          {state === 'executed' ? copy.executedBody : state === 'expired' ? copy.expiredBody : copy.subtitle}
        </p>

        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          <div className="min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
            <p className="text-xs font-medium text-ink-muted">{copy.validityLabel}</p>
            <p className="mt-1 text-sm leading-5 text-ink">{copy.validityValue}</p>
          </div>
          <div className="min-w-0 rounded-[var(--radius-control)] border border-warn/25 bg-warn-soft/50 p-4">
            <p className="text-xs font-medium text-warn">{copy.boundaryLabel}</p>
            <p className="mt-1 text-sm leading-5 text-ink">{copy.boundaryValue}</p>
          </div>
        </div>

        {/* A link that fails verification carries no known action, so no action summary is shown for it */}
        <div hidden={state === 'expired' && !actionKind} className="mt-6 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:p-5">
          <h2 className="text-sm font-bold text-ink">{copy.summaryHeading}</h2>
          <dl className="mt-3 divide-y divide-line text-sm">
            <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
              <dt className="text-xs font-medium text-ink-muted">{copy.fieldAction}</dt>
              <dd className="min-w-0 font-medium text-ink">{actionLabel}</dd>
            </div>
            <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
              <dt className="text-xs font-medium text-ink-muted">{copy.fieldChannel}</dt>
              <dd className="min-w-0 text-ink">{summary.channelLabel}</dd>
            </div>
            <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
              <dt className="text-xs font-medium text-ink-muted">{copy.fieldTarget}</dt>
              <dd className="min-w-0 break-words font-mono text-xs text-ink [overflow-wrap:anywhere]">{summary.targetRef}</dd>
            </div>
            <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
              <dt className="text-xs font-medium text-ink-muted">{copy.fieldLinkRef}</dt>
              <dd className="min-w-0 break-words font-mono text-xs text-ink-muted [overflow-wrap:anywhere]">{summary.tokenFingerprint}</dd>
            </div>
            <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
              <dt className="text-xs font-medium text-ink-muted">{copy.fieldWindow}</dt>
              <dd className="min-w-0 break-words text-ink [overflow-wrap:anywhere]">
                {expiresAtIso ? `${copy.windowValue} · ${expiresAtIso}` : copy.windowValue}
              </dd>
            </div>
            {state === 'executed' ? (
              <>
                <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
                  <dt className="text-xs font-medium text-ink-muted">{copy.executedReceiptLabel}</dt>
                  <dd className="min-w-0 font-medium text-ok" role="status">
                    {copy.executedReceiptValue}
                  </dd>
                </div>
                {receipt ? (
                  <>
                    <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
                      <dt className="text-xs font-medium text-ink-muted">{runtimeCopy.receiptIdLabel}</dt>
                      <dd className="min-w-0 break-words font-mono text-xs font-medium text-ink [overflow-wrap:anywhere]">{receipt.receiptId}</dd>
                    </div>
                    <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
                      <dt className="text-xs font-medium text-ink-muted">{runtimeCopy.consumedAtLabel}</dt>
                      <dd className="min-w-0 break-words font-mono text-xs text-ink [overflow-wrap:anywhere]">{receipt.consumedAtIso}</dd>
                    </div>
                  </>
                ) : null}
              </>
            ) : null}
          </dl>
        </div>

        {state === 'valid' ? (
          <form method="post" action="/api/quick-actions/consume" onSubmit={handleConfirm} className="mt-6 space-y-4">
            {alertMessage ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/20 bg-danger-soft px-4 py-3 text-sm leading-6 text-ink">
                {alertMessage}
              </p>
            ) : null}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <button
                type="submit"
                disabled={isSubmitting}
                aria-busy={isSubmitting || undefined}
                className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
              >
                {isSubmitting ? runtimeCopy.confirmingButton : copy.confirmButton}
              </button>
              <a
                href={adminHref}
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover sm:w-auto"
              >
                {copy.cancelToAdmin}
              </a>
            </div>
          </form>
        ) : (
          <div className="mt-6 space-y-4">
            {state === 'expired' ? (
              <p
                role={alertMessage ? 'alert' : undefined}
                className="rounded-[var(--radius-control)] border border-danger/20 bg-danger-soft px-4 py-3 text-sm leading-6 text-ink"
              >
                {alertMessage ?? copy.expiredHint}
              </p>
            ) : null}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <a
                href={adminHref}
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong sm:w-auto"
              >
                {copy.goAdmin}
              </a>
              <a
                href="/"
                className="ui-interactive inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover sm:w-auto"
              >
                {copy.goHome}
              </a>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
