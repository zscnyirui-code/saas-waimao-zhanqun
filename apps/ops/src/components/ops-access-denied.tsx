'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import type { OpsUnauthorizedVariant } from './ops-access-state'
import { OpsDrawerDialog, PolicyNotice, StatusBadge } from './workbench/primitives'

const COPY = {
  'zh-CN': {
    rolePrefix: '当前员工角色：',
    variants: {
      no_read: {
        badge: '读取与写操作受限',
        title: '没有读取权限',
        description:
          '当前员工角色未获授权查看该受限数据或执行此管理变更。运营台默认实行最小权限隔离，高敏资料与越权变更需由授权角色或经双人复核放行。',
      },
      queue_locked: {
        badge: '专案队列隔离',
        title: '队列访问受限',
        description:
          '该审核与处置队列仅对当班指定角色或已领取关联工单的运营员开放。如需协助排障，请提交临时访问申请并等待独立复核员批准。',
      },
      access_denied: {
        badge: '角色权限不足',
        title: '无访问权限',
        description:
          '您的员工账号无权访问此功能模块。本次拦截已按最小权限规范记录，请返回运营总览或提交权限申请由平台管理员与独立复核员双人审批。',
      },
    },
    requestAction: '申请权限',
    backAction: '返回运营总览',
    backInlineAction: '返回上一视图',
    dialogTitle: '提交员工权限或队列访问申请',
    dialogSubtitle: '申请理由需 4–500 字，提交后须由第二位独立复核员审批（申请人不能自审自批）。',
    closeLabel: '关闭',
    reasonLabel: '申请原因与关联工单（必填）',
    reasonPlaceholder: '请说明需要访问该模块或执行操作的具体业务事由与工单编号，切勿粘贴买家隐私原文…',
    reasonError: '请输入 4 至 500 字的申请原因以便双人复核与审计留痕。',
    submitButton: '提交权限申请',
    submittedNotice: '权限申请事由已通过校验；员工提权与队列临时授权审批流待接入，本次未伪造已生效授权。',
  },
  en: {
    rolePrefix: 'Current staff role: ',
    variants: {
      no_read: {
        badge: 'Read & Write Restricted',
        title: 'No Read Permission',
        description:
          'Your current staff role is not authorized to read these restricted records or execute this administrative mutation under least-privilege isolation.',
      },
      queue_locked: {
        badge: 'Queue Isolation',
        title: 'Queue Access Restricted',
        description:
          'This review queue is restricted to assigned queue operators or active ticket handlers. Request temporary queue access for peer approval if needed.',
      },
      access_denied: {
        badge: 'Insufficient Role',
        title: 'Access Denied',
        description:
          'Your staff account does not have permission to access this module. Return to the overview or request role authorization through dual review.',
      },
    },
    requestAction: 'Request Permission',
    backAction: 'Back to Overview',
    backInlineAction: 'Back to Previous View',
    dialogTitle: 'Request Staff Role or Queue Access',
    dialogSubtitle: 'Provide a 4–500 character business justification for independent peer approval (self-approval is blocked).',
    closeLabel: 'Close',
    reasonLabel: 'Business justification & ticket reference (required)',
    reasonPlaceholder: 'Describe the operational need and ticket ID without pasting raw buyer PII…',
    reasonError: 'Enter a justification between 4 and 500 characters for dual review and audit logging.',
    submitButton: 'Submit Access Request',
    submittedNotice: 'Justification validated. Live role-elevation approval API is pending connection; no permission grant was persisted.',
  },
} as const

export interface OpsAccessDeniedPanelProps {
  readonly variant: OpsUnauthorizedVariant
  readonly locale: string
  readonly currentRole?: string | null
  readonly backHref?: string
  readonly backLabelOverride?: string
  readonly onBack?: () => void
}

/**
 * UI-OP-00 通用运营台无权限组件：
 * 覆盖没有读取权限（no_read）、队列访问受限（queue_locked）与无访问权限（access_denied）三种状态，
 * 均包含最小权限说明、「申请权限」原生 <dialog> 抽屉及「返回」操作，兼顾 1440px 与 390px 触控可达性。
 */
export function OpsAccessDeniedPanel({
  variant,
  locale,
  currentRole,
  backHref = '/',
  backLabelOverride,
  onBack,
}: OpsAccessDeniedPanelProps) {
  const c = locale === 'en' ? COPY.en : COPY['zh-CN']
  const item = c.variants[variant]
  const [requestOpen, setRequestOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [reasonInvalid, setReasonInvalid] = useState(false)
  const [submitted, setSubmitted] = useState(false)

  const headingId = useId()
  const reasonId = useId()
  const reasonErrorId = useId()
  const reasonRef = useRef<HTMLTextAreaElement>(null)

  const safeHref = backHref.startsWith('/') && !backHref.startsWith('//') ? backHref : '/'
  const resolvedBackLabel = backLabelOverride ?? (onBack ? c.backInlineAction : c.backAction)

  const handleRequestSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = reason.trim()
    if (trimmed.length < 4 || trimmed.length > 500) {
      setReasonInvalid(true)
      setSubmitted(false)
      reasonRef.current?.focus()
      return
    }
    setReasonInvalid(false)
    setSubmitted(true)
  }

  return (
    <section
      aria-labelledby={headingId}
      data-ops-unauthorized-state={variant}
      className="w-full rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)] sm:p-8"
    >
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone={variant === 'queue_locked' ? 'warn' : 'danger'}>{item.badge}</StatusBadge>
        {currentRole ? (
          <span className="rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 font-mono text-xs text-ink-muted">
            {c.rolePrefix}
            {currentRole}
          </span>
        ) : null}
      </div>

      <h2 id={headingId} className="mt-3 text-lg font-semibold text-ink">
        {item.title}
      </h2>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-ink-muted">{item.description}</p>

      <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
        <button
          type="button"
          data-ops-action="request-permission"
          onClick={() => {
            setReason('')
            setSubmitted(false)
            setReasonInvalid(false)
            setRequestOpen(true)
          }}
          className="ui-interactive ui-press-primary inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong sm:w-auto"
        >
          {c.requestAction}
        </button>

        {onBack ? (
          <button
            type="button"
            data-ops-action="access-back"
            onClick={onBack}
            className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover sm:w-auto"
          >
            {resolvedBackLabel}
          </button>
        ) : (
          <a
            href={safeHref}
            data-ops-action="access-back"
            className="ui-interactive ui-press-outline inline-flex min-h-11 w-full items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover sm:w-auto"
          >
            {resolvedBackLabel}
          </a>
        )}
      </div>

      <OpsDrawerDialog
        open={requestOpen}
        onClose={() => setRequestOpen(false)}
        drawerId={`access-request-${variant}`}
        title={c.dialogTitle}
        subtitle={c.dialogSubtitle}
        closeLabel={c.closeLabel}
      >
        <form onSubmit={handleRequestSubmit} noValidate className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={reasonId} className="block text-sm font-medium text-ink">
              {c.reasonLabel}
            </label>
            <textarea
              ref={reasonRef}
              id={reasonId}
              name="reason"
              rows={4}
              required
              value={reason}
              onChange={(e) => {
                setReason(e.target.value)
                if (reasonInvalid) setReasonInvalid(false)
              }}
              aria-invalid={reasonInvalid ? 'true' : 'false'}
              aria-describedby={reasonInvalid ? reasonErrorId : undefined}
              placeholder={c.reasonPlaceholder}
              className="ui-interactive w-full rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink placeholder:text-ink-subtle"
            />
            {reasonInvalid ? (
              <p id={reasonErrorId} role="alert" className="text-xs text-danger">
                {c.reasonError}
              </p>
            ) : null}
          </div>

          {submitted ? <PolicyNotice tone="info">{c.submittedNotice}</PolicyNotice> : null}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              data-safe-cancel=""
              onClick={() => setRequestOpen(false)}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {c.closeLabel}
            </button>
            <button
              type="submit"
              className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
            >
              {c.submitButton}
            </button>
          </div>
        </form>
      </OpsDrawerDialog>
    </section>
  )
}
