'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, type ReactNode, useRef, useState, useTransition } from 'react'
import type { OpsEnforcementView } from '@/server/ops-enforcement'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import en from './live.en.json'
import zhCN from './live.zh-CN.json'

const CARD = 'min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const ITEM = 'min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm text-ink [overflow-wrap:anywhere]'
const INPUT = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink'
const BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover'

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: 控件由调用处作为子元素放进 label
    <label className="block min-w-0 space-y-1 text-xs font-medium text-ink-muted">
      <span>{label}</span>
      {children}
    </label>
  )
}

export function EnforcementLive({
  locale,
  view,
  staffId,
  canWrite,
  canReview,
}: {
  locale: string
  view: OpsEnforcementView | null
  staffId: string
  canWrite: boolean
  canReview: boolean
}) {
  const c = locale === 'en' ? en : zhCN
  const router = useRouter()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [, startTransition] = useTransition()
  const key = useRef('')

  if (!view) {
    return (
      <p role="alert" data-enforcement-live="error" className={`${CARD} text-sm text-ink`}>
        {c.loadFailed}
      </p>
    )
  }

  const send = async (url: string, payload: Record<string, unknown>) => {
    setBusy(true)
    setNotice(c.saving)
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      setNotice(res.ok ? c.saved : res.status === 409 ? c.conflict : res.status === 403 ? c.forbidden : c.failed)
      if (res.ok) {
        key.current = ''
        startTransition(() => router.refresh())
      }
    } catch {
      setNotice(c.failed)
    } finally {
      setBusy(false)
    }
  }

  // 按下的按钮决定做什么，表单里填的值一起带上
  const onSubmit = (build: (values: Record<string, string>, choice: string) => readonly [string, Record<string, unknown>]) => {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null
      const values = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>
      key.current ||= `enforcement-${crypto.randomUUID()}`
      void send(...build(values, submitter?.value ?? ''))
    }
  }

  const tenantName = (id: string | null) => view.tenants.find((t) => t.id === id)?.name ?? c.none
  const button = (label: string, value = '') => (
    <button type="submit" value={value} disabled={busy} className={BUTTON}>
      {label}
    </button>
  )

  return (
    <div data-enforcement-live="ready" className="min-w-0 space-y-6">
      <p className="type-body text-ink-muted">{c.intro}</p>
      <p role="status" aria-live="polite" className="text-sm font-medium text-ink">
        {notice}
      </p>

      <section className={CARD}>
        <h2 className="text-base font-semibold text-ink">{c.reports}</h2>
        {view.reports.length === 0 ? <p className="text-sm text-ink-muted">{c.noReports}</p> : null}
        {view.reports.map((report) => (
          <article key={report.id} data-enforcement-report={`${report.id}:${report.status}`} className={ITEM}>
            <p className="font-medium">
              {c.policies[report.category as keyof typeof c.policies]} · {c.statuses[report.status as keyof typeof c.statuses]} ·{' '}
              {formatOpsMalaysiaDateTime(report.receivedAt)}
            </p>
            <p>{report.targetUrl}</p>
            <p>{report.description}</p>
            <p>
              {c.tenant}: {tenantName(report.tenantId)}
            </p>
            {canWrite ? (
              <form
                className="space-y-2"
                onSubmit={onSubmit((v, choice) => [
                  `/api/ops/reports/${report.id}/resolve`,
                  {
                    nextStatus: choice,
                    reason: v.reason,
                    resolutionNote: v.reason,
                    ...(report.tenantId || !v.tenantId ? {} : { assignTenantId: v.tenantId }),
                  },
                ])}
              >
                {report.tenantId ? null : (
                  <Field label={c.tenant}>
                    <select name="tenantId" defaultValue="" className={INPUT}>
                      <option value="">{c.choose}</option>
                      {view.tenants.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <Field label={c.reason}>
                  <input name="reason" maxLength={2000} className={INPUT} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  {report.status === 'NEW' ? button(c.bind, 'IN_REVIEW') : null}
                  {button(c.actioned, 'ACTIONED')}
                  {button(c.dismissed, 'DISMISSED')}
                </div>
              </form>
            ) : null}
          </article>
        ))}
      </section>

      {canWrite ? (
        <form
          data-enforcement-new=""
          className={CARD}
          onSubmit={onSubmit((v, choice) => ['/api/ops/enforcement', { ...v, operation: choice, idempotencyKey: key.current }])}
        >
          <h2 className="text-base font-semibold text-ink">{c.newAction}</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label={c.tenant}>
              <select name="tenantId" defaultValue="" className={INPUT}>
                <option value="">{c.choose}</option>
                {view.tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={c.policy}>
              <select name="policyCode" className={INPUT}>
                {Object.entries(c.policies).map(([code, label]) => (
                  <option key={code} value={code}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={c.linkedReport}>
              <select name="reportId" defaultValue="" className={INPUT}>
                <option value="">{c.none}</option>
                {view.reports
                  .filter((r) => r.tenantId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {tenantName(r.tenantId)} · {r.targetUrl}
                    </option>
                  ))}
              </select>
            </Field>
          </div>
          <Field label={c.notice}>
            <textarea name="merchantNotice" rows={3} maxLength={5000} className={INPUT} />
          </Field>
          <Field label={c.reason}>
            <input name="reason" maxLength={2000} className={INPUT} />
          </Field>
          <div className="flex flex-wrap gap-2">
            {button(c.warn, 'warn')}
            {button(c.requestFreeze, 'request_freeze')}
          </div>
        </form>
      ) : null}

      <section className={CARD}>
        <h2 className="text-base font-semibold text-ink">{c.pending}</h2>
        {view.pending.length === 0 ? <p className="text-sm text-ink-muted">{c.noPending}</p> : null}
        {view.pending.map((p) => (
          <article key={p.staffActionId} data-enforcement-pending={p.staffActionId} className={ITEM}>
            <p className="font-medium">
              {p.tenantName} · {c.policies[p.policyCode as keyof typeof c.policies]}
            </p>
            <p>{p.merchantNotice}</p>
            <p>{p.reason}</p>
            <p>
              {c.requestedBy}: {p.requestedByName} · {formatOpsMalaysiaDateTime(p.requestedAt)}
            </p>
            {p.requestedBy === staffId ? <p className="text-ink-muted">{c.ownRequest}</p> : null}
            {canReview ? (
              <form
                className="space-y-2"
                onSubmit={onSubmit((v, choice) => ['/api/ops/enforcement', { operation: choice, staffActionId: p.staffActionId, reason: v.reason }])}
              >
                <Field label={c.reason}>
                  <input name="reason" maxLength={2000} className={INPUT} />
                </Field>
                <div className="flex flex-wrap gap-2">
                  {p.requestedBy === staffId ? null : button(c.approve, 'approve')}
                  {button(c.reject, 'reject')}
                </div>
              </form>
            ) : null}
          </article>
        ))}
      </section>

      <section className={CARD}>
        <h2 className="text-base font-semibold text-ink">{c.actions}</h2>
        {view.actions.length === 0 ? <p className="text-sm text-ink-muted">{c.noActions}</p> : null}
        {view.actions.map((a) => (
          <article key={a.id} data-enforcement-action={`${a.kind}:${a.status}`} className={ITEM}>
            <p className="font-medium">
              {a.tenantName} · {c.kinds[a.kind as keyof typeof c.kinds]} · {c.statuses[a.status as keyof typeof c.statuses]}
            </p>
            <p>{a.merchantNotice}</p>
            <p>
              {c.policies[a.policyCode as keyof typeof c.policies]} · {c.decidedBy}: {a.decidedByName} · {formatOpsMalaysiaDateTime(a.decidedAt)}
            </p>
            {a.liftReason ? (
              <p>
                {c.liftReason}: {a.liftReason}
              </p>
            ) : null}
            {a.appealText && a.appealSubmittedAt ? (
              <p className="whitespace-pre-wrap">
                {c.appeal} ({formatOpsMalaysiaDateTime(a.appealSubmittedAt)}): {a.appealText}
              </p>
            ) : null}
            {canWrite && a.status === 'ACTIVE' ? (
              <form
                className="space-y-2"
                onSubmit={onSubmit((v) => ['/api/ops/enforcement', { operation: 'lift', actionId: a.id, reason: v.reason, idempotencyKey: key.current }])}
              >
                <Field label={c.liftReason}>
                  <input name="reason" maxLength={2000} className={INPUT} />
                </Field>
                {button(c.lift)}
              </form>
            ) : null}
          </article>
        ))}
      </section>
    </div>
  )
}
