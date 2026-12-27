'use client'

// /dsar-workflow 专页：真实的个人数据请求队列。接手/转交商户、核验身份、记录步骤、下载成员本人数据文件、带回复办结（全量脱敏 36 位 UUID）。

import { useRouter } from 'next/navigation'
import { type FormEvent, useState, useTransition } from 'react'
import type { OpsDsarCase, OpsDsarView } from '@/server/ops-dsar'
import { formatOpsMalaysiaDateTime } from '@/server/staff-session'
import { toDsarShortRef } from './dsar-workflow-model'
import en from './live.en.json'
import zhCN from './live.zh-CN.json'

const CARD = 'min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]'
const INPUT = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink'
const BUTTON =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 text-sm font-medium text-ink hover:bg-surface-hover'

type Copy = typeof en

export function DsarLive({ locale, view, canWrite }: { locale: string; view: OpsDsarView | null; canWrite: boolean }) {
  const c: Copy = locale === 'en' ? en : zhCN
  if (!view) {
    return (
      <p role="alert" data-dsar-live="error" className={`${CARD} text-sm text-ink`}>
        {c.loadFailed}
      </p>
    )
  }
  return (
    <div data-dsar-live="ready" className="min-w-0 space-y-6">
      <p className="type-body text-ink-muted">{c.intro}</p>
      {canWrite ? null : <p className="text-sm font-medium text-ink">{c.readOnly}</p>}
      {view.cases.length === 0 ? <p className={`${CARD} text-sm text-ink-muted`}>{c.empty}</p> : null}
      {view.cases.map((item) => {
        const caseRef = item.shortRef || toDsarShortRef(item.id, 'CSR')
        return <Case key={caseRef} c={c} item={item} caseRef={caseRef} retention={view.retention} canWrite={canWrite} />
      })}
    </div>
  )
}

function Case({
  c,
  item,
  caseRef,
  retention,
  canWrite,
}: {
  c: Copy
  item: OpsDsarCase
  caseRef: string
  retention: OpsDsarView['retention']
  canWrite: boolean
}) {
  const router = useRouter()
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [, startTransition] = useTransition()
  const closed = item.status === 'COMPLETED' || item.status === 'REJECTED'
  const buyerSite = item.source === 'BUYER_SITE'
  const taken = item.status === 'IN_PROGRESS'
  const forwarded = item.status === 'FORWARDED'
  const member = item.source === 'MEMBER'
  const buyerFiled = item.source === 'BUYER_FILED'
  const wantsFile = item.kind === 'ACCESS' || item.kind === 'PORTABILITY'
  const overdue = !closed && Date.parse(item.dueAt) < Date.now()

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = event.currentTarget
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') ?? ''
    const values = Object.fromEntries(new FormData(form)) as Record<string, string>
    const [verb, outcome] = action.split(':')
    const url = `/api/ops/dsar/requests/${encodeURIComponent(caseRef)}${verb === 'export' ? '/export' : ''}`
    setBusy(true)
    setNotice(c.saving)
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(verb === 'export' ? { reason: values.reason } : { ...values, action: verb, outcome }),
      })
      if (!res.ok) {
        const why = res.status === 409 ? ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason : undefined
        setNotice(
          why === 'legal_hold'
            ? c.legalHold
            : why === 'export_too_large'
              ? c.exportTooLarge
              : res.status === 409
                ? c.conflict
                : res.status === 403
                  ? c.forbidden
                  : res.status === 412
                    ? c.precondition
                    : res.status === 400
                      ? c.invalid
                      : c.failed,
        )
        return
      }
      if (verb === 'export') {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(await res.blob())
        link.download = `data-request-${caseRef.toLowerCase()}.${res.headers?.get('content-type')?.includes('csv') ? 'csv' : 'json'}`
        link.click()
        URL.revokeObjectURL(link.href)
      }
      setNotice(c.saved)
      form.reset()
      startTransition(() => router.refresh())
    } catch {
      setNotice(c.failed)
    } finally {
      setBusy(false)
    }
  }

  const button = (value: string, label: string) => (
    <button type="submit" value={value} disabled={busy} className={BUTTON}>
      {label}
    </button>
  )
  const fact = (label: string, value: string) => (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-ink-muted">{label}</dt>
      <dd className="whitespace-pre-wrap">{value}</dd>
    </div>
  )
  const titleId = `dsar-${caseRef.toLowerCase()}`

  return (
    <article aria-labelledby={titleId} data-dsar-case={`${caseRef}:${item.status}`} className={`${CARD} text-sm text-ink [overflow-wrap:anywhere]`}>
      <h2 id={titleId} className="text-base font-semibold">
        {caseRef} · {c.kinds[item.kind]} · {item.tenantName} · {c.statuses[item.status]}
      </h2>
      <dl className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        {fact(c.requester, item.requester)}
        {fact(c.received, formatOpsMalaysiaDateTime(item.receivedAt))}
        {fact(c.due, `${formatOpsMalaysiaDateTime(item.dueAt)}${overdue ? ` · ${c.overdue}` : ''}`)}
        {fact(c.handler, item.handlerName ?? '—')}
        {member || buyerFiled ? fact(c.verified, item.identityVerifiedAt ? formatOpsMalaysiaDateTime(item.identityVerifiedAt) : c.notVerified) : null}
        {item.merchantNotifiedAt ? fact(c.merchantNotified, formatOpsMalaysiaDateTime(item.merchantNotifiedAt)) : null}
        {item.buyer ? fact(c.buyerConcerned, item.buyer) : null}
        {item.note ? fact(c.note, item.note) : null}
        {item.exportFormat ? fact(c.format, item.exportFormat.toUpperCase()) : null}
        {item.exportedAt ? fact(c.exported, formatOpsMalaysiaDateTime(item.exportedAt)) : null}
        {item.outcomeNote ? fact(c.outcome, item.outcomeNote) : null}
      </dl>
      {item.steps.length ? (
        <section className="space-y-1">
          <h3 className="text-xs font-medium text-ink-muted">{c.history}</h3>
          <ol className="space-y-1">
            {item.steps.map((step) => (
              <li key={`${step.at}-${step.action}`}>
                {formatOpsMalaysiaDateTime(step.at)} · {step.staffName} · {c.steps[step.action as keyof Copy['steps']] ?? step.action}
                {step.reason ? `: ${step.reason}` : ''}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
      {buyerSite ? <p className="text-ink-muted">{c.buyer}</p> : null}
      {item.source === 'BUYER_FILED' ? <p className="text-ink-muted">{c.buyerFiled}</p> : null}
      {canWrite && !closed ? (
        <form onSubmit={onSubmit} className="space-y-3 border-t border-line pt-3">
          <label className="block space-y-1 text-xs font-medium text-ink-muted">
            <span>{c.reason}</span>
            <input name="reason" required minLength={8} maxLength={500} autoComplete="off" className={INPUT} />
          </label>
          <div className="flex flex-wrap gap-2">
            {buyerSite ? (forwarded ? null : button('forward', c.forward)) : taken ? null : button('take', c.take)}
            {buyerSite ? button('note', c.addNote) : null}
            {!buyerSite && taken && !item.identityVerifiedAt ? button('verify', c.verify) : null}
            {!buyerSite && taken ? button('note', c.addNote) : null}
            {!buyerSite && taken && member && wantsFile && item.identityVerifiedAt ? button('export', c.download) : null}
          </div>
          {taken || (buyerSite && forwarded) ? (
            <>
              {member && wantsFile ? <p className="text-ink-muted">{c.downloadHint}</p> : null}
              {item.kind === 'RECTIFICATION' ? <p className="text-ink-muted">{c.rectifyHint}</p> : null}
              {buyerFiled ? <p className="text-ink-muted">{item.kind === 'ERASURE' ? c.buyerEraseHint : c.buyerExportHint}</p> : null}
              {item.kind === 'ERASURE' ? (
                <div className="text-ink-muted">
                  <p>{buyerFiled ? c.buyerEraseKept : c.eraseHint}</p>
                  <ul className="list-disc pl-5">
                    {retention.map((r) => (
                      <li key={r.category}>
                        {c.retentionItem
                          .replace('{category}', c.categories[r.category as keyof Copy['categories']] ?? r.category)
                          .replace('{years}', String(r.years))}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <label className="block space-y-1 text-xs font-medium text-ink-muted">
                <span>{c.reply}</span>
                <textarea name="reply" rows={3} maxLength={3000} className={INPUT} />
              </label>
              <div className="flex flex-wrap gap-2">
                {member && item.kind !== 'ERASURE' && item.identityVerifiedAt && (!wantsFile || item.exportedAt) ? button('close:COMPLETED', c.complete) : null}
                {buyerFiled && item.identityVerifiedAt && item.kind === 'ERASURE' ? button('erase', c.eraseNow) : null}
                {buyerFiled && item.identityVerifiedAt && item.kind !== 'ERASURE' ? button('close:COMPLETED', c.complete) : null}
                {button('close:REJECTED', c.reject)}
              </div>
            </>
          ) : null}
        </form>
      ) : null}
      <p role="status" aria-live="polite" className="font-medium">
        {notice}
      </p>
    </article>
  )
}
