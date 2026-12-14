'use client'

import { type FormEvent, useState } from 'react'
import en from '@/components/messages/en.json'
import zhCN from '@/components/messages/zh-CN.json'

export type ActionLinkState = 'valid' | 'executed' | 'expired'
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

const TOKEN_PATTERN = /^[A-Za-z0-9._-]{8,160}$/
const EXPIRED_PREFIXES = ['expired-', 'invalid-', 'used-'] as const

function getActionCopy(locale: string) {
  return (locale === 'en' ? en : zhCN).pages.actionConfirm
}

/**
 * 解析签名短链展示状态（A6-08）：
 * - GET 打开页面绝不自动触发执行，合法令牌默认落入 `valid`（待明确确认）；
 * - 畸形、过短或明确标记为过期/失效/已使用的令牌落入 `expired`；
 * - 支持受控 `overrideState`（供组件单测与三态验收视图使用）。
 */
export function resolveActionLinkState(token: string, overrideState?: string): ActionLinkState {
  if (overrideState === 'valid' || overrideState === 'executed' || overrideState === 'expired') {
    return overrideState
  }

  const trimmed = token.trim()
  if (!TOKEN_PATTERN.test(trimmed)) {
    return 'expired'
  }

  const lower = trimmed.toLowerCase()
  if (EXPIRED_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return 'expired'
  }

  return 'valid'
}

function maskTokenFingerprint(token: string): string {
  const trimmed = token.trim()
  if (!trimmed) return '—'
  if (trimmed.length <= 10) {
    return `${trimmed.slice(0, 3)}…${trimmed.slice(-2)}`
  }
  return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`
}

export function buildActionLinkSummary(token: string, locale: string, actionKind?: ActionKind): ActionLinkSummary {
  const copy = getActionCopy(locale)
  const resolvedKind: ActionKind = actionKind ?? (token.toLowerCase().includes('confirm') ? 'POST_CONFIRM' : 'POST_CANCEL')
  const fingerprint = maskTokenFingerprint(token)

  return {
    tokenFingerprint: fingerprint,
    actionKind: resolvedKind,
    channelLabel: copy.channelDefault,
    targetRef: `${resolvedKind} · ${fingerprint}`,
    expiresInMinutes: 15,
  }
}

/**
 * 后端短链核销接口尚未接入时的诚实回执：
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

/**
 * W08 签名短链确认交互区（Figma 04 平台官网 · 54:150 / cnlink / cnreceipt / cnexpired）：
 * - 遵循 A6-08 与 mwg: forms / accessibility：打开页面不执行任何副作用，仅在用户显式点击 POST 表单提交按钮后响应；
 * - 支持 `valid`（待明确确认）、`executed`（已执行回执）、`expired`（已使用或超时失效）三态。
 */
export function ActionConfirmClient({
  locale,
  token,
  adminUrl,
  initialState,
  actionKind,
}: {
  locale: string
  token: string
  adminUrl: string
  initialState?: ActionLinkState
  actionKind?: ActionKind
}) {
  const copy = getActionCopy(locale)
  const state = resolveActionLinkState(token, initialState)
  const summary = buildActionLinkSummary(token, locale, actionKind)
  const adminHref = `${adminUrl.replace(/\/$/, '')}/login`

  const [submission, setSubmission] = useState<ActionConfirmSubmissionResult | null>(null)

  const handleConfirm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (state !== 'valid') return
    setSubmission(formatActionConfirmSubmissionResult(locale))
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

        <div className="mt-6 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:p-5">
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
              <dd className="min-w-0 text-ink">{copy.windowValue}</dd>
            </div>
            {state === 'executed' ? (
              <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-3">
                <dt className="text-xs font-medium text-ink-muted">{copy.executedReceiptLabel}</dt>
                <dd className="min-w-0 font-medium text-ok">{copy.executedReceiptValue}</dd>
              </div>
            ) : null}
          </dl>
        </div>

        {state === 'valid' ? (
          <form method="post" onSubmit={handleConfirm} className="mt-6 space-y-4">
            {submission ? (
              <p role="status" className="rounded-[var(--radius-control)] border border-info/25 bg-info-soft px-4 py-3 text-sm leading-6 text-ink">
                {submission.message}
              </p>
            ) : null}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <button
                type="submit"
                className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-5 text-sm font-medium text-on-brand hover:bg-brand-strong sm:w-auto"
              >
                {copy.confirmButton}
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
              <p className="rounded-[var(--radius-control)] border border-danger/20 bg-danger-soft px-4 py-3 text-sm leading-6 text-ink">{copy.expiredHint}</p>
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
