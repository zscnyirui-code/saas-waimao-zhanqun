'use client'

// 等待第二人复核的判定：另一位员工确认后才对商户生效。

import { type FormEvent, useId, useState } from 'react'
import type { OpsPendingKybReview } from '@/server/ops-kyb-processing-api'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { withItemLabels } from '../item-labels'
import en from '../messages.en.json'
import zh from '../messages.zh-CN.json'

const COPY = {
  en: {
    title: 'Decision waiting for a second staff member',
    decisions: { APPROVED: 'Approve', NEEDS_INFO: 'Request more information', REJECTED: 'Reject' },
    requestedBy: 'Proposed by',
    reason: 'Their reason',
    merchantMessage: 'The merchant will see this message',
    noMerchantMessage: 'No message was written for the merchant.',
    level: 'Risk level',
    levels: { LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High' },
    waiting: (roles: string) => `It takes effect only after a different staff member with the ${roles} role confirms it here.`,
    roles: { PLATFORM_ADMIN: 'platform administrator', OPERATIONS: 'operations', SUPPORT: 'support', FINANCE_OPS: 'finance', REVIEWER: 'reviewer' },
    or: ' or ',
    note: 'Your review note (4-2000 characters)',
    confirm: 'Confirm and apply',
    withdraw: 'Withdraw',
    sendBack: 'Send back',
    closeReason: 'Reason (4-500 characters, staff only)',
    withdrawConfirm: 'Withdraw this decision',
    sendBackConfirm: 'Send this decision back',
    closeConflict: 'This decision is no longer waiting. Reload the page.',
    closeFailed: 'Not closed. Try again.',
    saving: 'Saving…',
    conflict: 'The case changed in the meantime. Reload the page.',
    forbidden: 'You cannot confirm this decision.',
    failed: 'Not applied. Try again.',
  },
  'zh-CN': {
    title: '有一项判定等待第二人复核',
    decisions: { APPROVED: '通过', NEEDS_INFO: '要求补充材料', REJECTED: '驳回' },
    requestedBy: '发起人',
    reason: '发起理由',
    merchantMessage: '商户将看到这段内容',
    noMerchantMessage: '没有给商户写留言。',
    level: '风险等级',
    levels: { LOW: '低', MEDIUM: '中', HIGH: '高' },
    waiting: (roles: string) => `要由另一位${roles}角色的员工在这里确认后才生效。`,
    roles: { PLATFORM_ADMIN: '平台管理员', OPERATIONS: '运营', SUPPORT: '客服', FINANCE_OPS: '财务运营', REVIEWER: '审核员' },
    or: '或',
    note: '你的复核意见（4 到 2000 字）',
    confirm: '确认并生效',
    withdraw: '撤回',
    sendBack: '退回',
    closeReason: '理由（4 到 500 字，仅员工可见）',
    withdrawConfirm: '确认撤回',
    sendBackConfirm: '确认退回',
    closeConflict: '这项判定已经不在等待复核，请刷新页面。',
    closeFailed: '没有撤下，请重试。',
    saving: '正在保存……',
    conflict: '案件状态已变化，请刷新页面。',
    forbidden: '你不能确认这项判定。',
    failed: '没有生效，请重试。',
  },
}

export function KybPendingReview({ locale, ...pending }: OpsPendingKybReview & { readonly locale: string }) {
  const c = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const itemLabels: Readonly<Record<string, string>> = (locale === 'en' ? en : zh).decisions.supplementItems
  const titleId = useId()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const reviewNote = String(new FormData(event.currentTarget).get('reviewNote') ?? '')
    setBusy(true)
    setNotice(c.saving)
    try {
      const res = await fetch(`/api/ops/kyb/actions/${pending.staffActionId}/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedVersion: pending.expectedVersion, reviewNote }),
      })
      if (res.ok) return window.location.reload()
      setNotice(res.status === 409 ? c.conflict : res.status === 403 ? c.forbidden : c.failed)
    } catch {
      setNotice(c.failed)
    }
    setBusy(false)
  }

  const onClose = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '')
    setBusy(true)
    setNotice(c.saving)
    try {
      const res = await fetch(`/api/ops/kyb/actions/${pending.staffActionId}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      })
      if (res.ok) return window.location.reload()
      setNotice(res.status === 409 ? c.closeConflict : res.status === 403 ? c.forbidden : c.closeFailed)
    } catch {
      setNotice(c.closeFailed)
    }
    setBusy(false)
  }

  return (
    <section
      data-kyb-pending-review={pending.decision}
      aria-labelledby={titleId}
      className="mb-6 min-w-0 space-y-3 rounded-[var(--radius-card)] border border-warn bg-surface p-5 text-sm text-ink shadow-[var(--shadow-card)] [overflow-wrap:anywhere]"
    >
      <h2 id={titleId} className="type-h2">
        {c.title}: {c.decisions[pending.decision]}
      </h2>
      <p>
        {c.requestedBy} {pending.requestedByName} · {formatOpsMalaysiaDateTime(pending.requestedAtIso)}
      </p>
      {pending.riskLevel ? (
        <p>
          {c.level}: {c.levels[pending.riskLevel as keyof typeof c.levels]}
        </p>
      ) : null}
      <p className="whitespace-pre-wrap">
        {c.reason}: {withItemLabels(pending.reason, locale)}
      </p>
      {pending.decision === 'APPROVED' ? null : (
        <div data-kyb-pending-merchant-message="">
          <p className="font-medium">{c.merchantMessage}</p>
          {pending.merchantRequest?.items.map((code) => (
            <p key={code}>{itemLabels[code] ?? code}</p>
          ))}
          <p className="whitespace-pre-wrap">{pending.merchantRequest?.note || c.noMerchantMessage}</p>
        </div>
      )}
      {pending.canConfirm ? (
        <form onSubmit={onSubmit} className="space-y-3">
          <label className="block space-y-1 text-xs font-medium text-ink-muted">
            <span>{c.note}</span>
            <textarea
              name="reviewNote"
              required
              minLength={4}
              maxLength={2000}
              rows={2}
              className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="ui-interactive ui-press-primary inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand hover:bg-brand-strong"
          >
            {c.confirm}
          </button>
        </form>
      ) : (
        <p className="text-ink-muted">{c.waiting(pending.confirmRoles.map((role) => c.roles[role]).join(c.or))}</p>
      )}
      {pending.canClose ? (
        <details>
          <summary className="ui-interactive inline-flex min-h-11 cursor-pointer items-center underline">{pending.own ? c.withdraw : c.sendBack}</summary>
          <form onSubmit={onClose} className="space-y-3">
            <label className="block space-y-1 text-xs font-medium text-ink-muted">
              <span>{c.closeReason}</span>
              <textarea
                name="reason"
                required
                minLength={4}
                maxLength={500}
                rows={2}
                className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
            >
              {pending.own ? c.withdrawConfirm : c.sendBackConfirm}
            </button>
          </form>
        </details>
      ) : null}
      <p role="status" aria-live="polite" className="font-medium">
        {notice}
      </p>
    </section>
  )
}
