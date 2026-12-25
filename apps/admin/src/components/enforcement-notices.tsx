'use client'

import { useRouter } from 'next/navigation'
import { useLocale } from 'next-intl'
import { type FormEvent, useState } from 'react'
import type { MerchantEnforcement } from '@/server/merchant-enforcements'

const KINDS: Record<string, readonly [string, string]> = {
  WARNING: ['Warning', '警告'],
  PAGE_TAKEDOWN: ['Page takedown', '页面下线'],
  SITE_FREEZE: ['Site freeze', '站点冻结'],
  SERVICE_TERMINATION: ['Service termination', '终止服务'],
}

/** `items` is null when the records could not be read. */
export function EnforcementNotices({ items }: { items: readonly MerchantEnforcement[] | null }) {
  const isEn = useLocale() === 'en'
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<{ id: string; message: string } | null>(null)

  if (!items) {
    return (
      <p role="alert" className="mt-4 text-sm text-danger">
        {isEn ? 'Platform enforcement notices could not be loaded. Reload the page to try again.' : '平台处置通知读取失败，请刷新页面重试。'}
      </p>
    )
  }

  const submit = (id: string) => async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const appealText = new FormData(event.currentTarget).get('appealText')
    setBusy(true)
    setFailed(null)
    try {
      const res = await fetch(`/api/merchant/enforcements/${id}/appeal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ appealText }),
      })
      if (!res.ok) {
        const message =
          res.status === 400
            ? isEn
              ? 'Write between 10 and 5000 characters.'
              : '请填写 10 至 5000 个字。'
            : res.status === 409
              ? isEn
                ? 'This case was already appealed or is no longer active. Reload to see it.'
                : '这条处置已申诉过或已解除，请刷新查看。'
              : isEn
                ? 'The appeal was not sent. Try again.'
                : '申诉未发送成功，请重试。'
        setFailed({ id, message })
      }
      if (res.ok || res.status === 409) router.refresh()
    } catch {
      setFailed({ id, message: isEn ? 'The appeal was not sent. Try again.' : '申诉未发送成功，请重试。' })
    } finally {
      setBusy(false)
    }
  }

  return items.map((item) => (
    <section
      key={item.id}
      aria-labelledby={`enforcement-${item.id}`}
      className="mt-4 space-y-2 rounded-[var(--radius-card)] border border-danger bg-surface p-5 text-sm text-ink [overflow-wrap:anywhere]"
    >
      <h2 id={`enforcement-${item.id}`} className="text-base font-semibold text-danger">
        {isEn ? 'Platform enforcement' : '平台处置'}: {KINDS[item.kind]?.[isEn ? 0 : 1] ?? item.kind}
      </h2>
      <p className="text-ink-muted">
        {isEn ? 'Since' : '生效日期'} <time dateTime={item.decidedAt}>{item.decidedAt.slice(0, 10)}</time> (UTC)
      </p>
      <p className="whitespace-pre-wrap">{item.notice}</p>
      {item.appeal ? (
        <div className="rounded-[var(--radius-control)] bg-canvas p-3">
          <p className="font-medium">
            {isEn ? 'Your appeal, sent' : '已提交的申诉'} <time dateTime={item.appeal.submittedAt}>{item.appeal.submittedAt.slice(0, 10)}</time> (UTC)
          </p>
          <p className="whitespace-pre-wrap">{item.appeal.text}</p>
        </div>
      ) : (
        <form onSubmit={submit(item.id)} className="space-y-2">
          <label className="block space-y-1">
            <span className="font-medium">{isEn ? 'Appeal (10 to 5000 characters, can be sent once)' : '申诉说明（10 至 5000 字，只能提交一次）'}</span>
            <textarea
              name="appealText"
              required
              minLength={10}
              maxLength={5000}
              rows={4}
              className="ui-interactive w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] bg-brand px-4 font-medium text-on-brand hover:bg-brand-strong"
          >
            {isEn ? 'Send appeal' : '提交申诉'}
          </button>
        </form>
      )}
      <p role="status" className="text-danger">
        {failed?.id === item.id ? failed.message : ''}
      </p>
    </section>
  ))
}
