'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { analyzeHelpRedaction } from '@/components/ui/help-redaction'
import enCopy from './messages/tickets.en.json'
import zhCopy from './messages/tickets.zh-CN.json'

const threadSchema = z.object({
  subject: z.string(),
  category: z.string(),
  priority: z.string(),
  status: z.enum(['OPEN', 'WAITING_CUSTOMER', 'RESOLVED', 'CLOSED']),
  canWrite: z.boolean(),
  messages: z.array(z.object({ id: z.string(), authorType: z.enum(['USER', 'STAFF', 'SYSTEM']), body: z.string(), createdAt: z.string() })),
})
export type TicketThreadData = z.infer<typeof threadSchema>

export function TicketThread({
  ticketId,
  status,
  locale,
  onLoaded,
}: {
  ticketId: string
  status: string
  locale: EnabledAdminLocale
  onLoaded: (ticketId: string, data: TicketThreadData) => void
}) {
  const copy = (locale === 'en' ? enCopy : zhCopy).thread
  const fieldId = useId()
  const [thread, setThread] = useState<TicketThreadData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const keyRef = useRef<string | null>(null)

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/support/tickets/${ticketId}`, { cache: 'no-store', redirect: 'error' })
      if (!response.ok) {
        setThread(null)
        setError(response.status === 401 ? copy.login : copy.loadFailed)
        return
      }
      const data = threadSchema.parse(await response.json())
      setThread(data)
      setError(null)
      onLoaded(ticketId, data)
    } catch {
      setError(copy.loadFailed)
    }
  }, [copy.loadFailed, copy.login, onLoaded, ticketId])

  // 卡片上的状态变了（手动刷新进度）也重读一次往来
  // biome-ignore lint/correctness/useExhaustiveDependencies: status 触发重读
  useEffect(() => {
    void load()
  }, [load, status])

  const write = async (path: string, method: 'POST' | 'PATCH', body: object): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`/api/support/tickets/${ticketId}/${path}`, {
        method,
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) {
        setError(response.status === 401 ? copy.login : response.status === 403 ? copy.forbidden : copy.writeFailed)
        if (response.status === 409) await load()
        return false
      }
      await load()
      return true
    } catch {
      setError(copy.writeFailed)
      return false
    } finally {
      setBusy(false)
    }
  }

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const redacted = analyzeHelpRedaction(reply)
    const body = (redacted.hasRedactions ? redacted.redactedText : reply).trim()
    if (!body || busy) return
    keyRef.current ??= crypto.randomUUID()
    if (await write('messages', 'POST', { body, idempotencyKey: keyRef.current })) {
      keyRef.current = null
      setReply('')
    }
  }

  const time = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })

  return (
    <section data-ticket-thread={ticketId} aria-label={copy.heading} className="space-y-3 border-t border-line pt-3">
      <h4 className="text-xs font-semibold text-ink">{copy.heading}</h4>
      {!thread && !error ? <p className="text-xs text-ink-muted">{copy.loading}</p> : null}
      {thread ? (
        <ul className="space-y-2">
          {thread.messages.map((message) => (
            <li key={message.id} data-message-author={message.authorType} className="rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2">
              <p className="text-xs text-ink-muted">
                <span className="font-semibold text-ink">{copy.authors[message.authorType]}</span>
                {' · '}
                <time dateTime={message.createdAt}>{time.format(new Date(message.createdAt))} UTC</time>
              </p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-ink [overflow-wrap:anywhere]">{message.body}</p>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs font-medium text-danger">
          {error}
        </p>
      ) : null}
      {thread?.canWrite ? (
        <>
          {thread.status === 'CLOSED' ? (
            <p className="text-xs text-ink-muted">{copy.closedHint}</p>
          ) : (
            <form onSubmit={send} className="space-y-2">
              <label htmlFor={fieldId} className="block text-xs font-medium text-ink">
                {copy.replyLabel}
              </label>
              <span className="block text-xs text-ink-muted">{copy.replyHint}</span>
              <textarea
                id={fieldId}
                name="reply"
                rows={3}
                required
                maxLength={8000}
                value={reply}
                disabled={busy}
                onChange={(event) => {
                  setReply(event.target.value)
                  keyRef.current = null
                }}
                className="ui-interactive w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-base text-ink focus-visible:border-brand"
              />
              <Button type="submit" disabled={busy || !reply.trim()} aria-busy={busy || undefined} className="min-h-11">
                {copy.send}
              </Button>
            </form>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            data-action="toggle-ticket-status"
            onClick={() => void write('status', 'PATCH', { status: thread.status === 'CLOSED' ? 'OPEN' : 'CLOSED' })}
            className="min-h-11"
          >
            {thread.status === 'CLOSED' ? copy.reopen : copy.close}
          </Button>
        </>
      ) : null}
      {thread && !thread.canWrite ? <p className="text-xs text-ink-muted">{copy.readOnly}</p> : null}
    </section>
  )
}
