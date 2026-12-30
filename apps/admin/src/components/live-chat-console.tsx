'use client'

// D5-01 / D5-06 website chat for the merchant: conversations stored by the storefront, reply, take over, hand back.
// Shared by /live-chat (two columns) and /mobile/chat (one column).
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import type { LiveChatConversation, LiveChatMessage } from '@/server/web-chat-pg'
import en from './live-chat-console.en.json'
import zhCN from './live-chat-console.zh-CN.json'

interface State {
  enabled: boolean
  chatwootConnected?: boolean
  chatwootInboxUrl?: string | null
  visitorGateReady?: boolean
  canReply: boolean
  canManage: boolean
  conversations: LiveChatConversation[]
}

const POLL_MS = 4000

export function LiveChatConsole({ locale }: { locale: string }) {
  const copy = locale === 'en' ? en : zhCN
  const [state, setState] = useState<State | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [messages, setMessages] = useState<LiveChatMessage[]>([])
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/live-chat', { cache: 'no-store' }).catch(() => null)
    if (!res?.ok) return setFailure(res?.status === 403 ? copy.forbidden : copy.loadFailed)
    setState((await res.json()) as State)
    if (!selected) return
    const thread = await fetch(`/api/live-chat/${selected}`, { cache: 'no-store' }).catch(() => null)
    if (thread?.ok) setMessages(((await thread.json()) as { messages: LiveChatMessage[] }).messages)
  }, [copy, selected])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  async function send(url: string, method: string, body: unknown): Promise<boolean> {
    setBusy(true)
    setFailure(null)
    const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    setBusy(false)
    if (!res?.ok) {
      setFailure(res?.status === 403 ? copy.forbidden : copy.saveFailed)
      return false
    }
    await load()
    return true
  }

  function open(id: string | null) {
    setSelected(id)
    setMessages([])
    setDraft('')
    setFailure(null)
  }

  async function reply(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = draft.trim()
    if (!body || !selected) return
    if (await send(`/api/live-chat/${selected}`, 'POST', { body })) setDraft('')
  }

  const current = state?.conversations.find((c) => c.id === selected)
  const time = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
  const name = (c: LiveChatConversation) => c.buyerName ?? `${copy.visitor} ${c.id.slice(0, 4).toUpperCase()}`
  const card = 'rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]'
  const from = { BUYER: copy.fromBuyer, AI: copy.fromAi, USER: copy.fromTeam, SYSTEM: copy.fromAi } as const
  const isUnconnected = Boolean(state && (state.chatwootConnected === false || state.visitorGateReady === false))

  return (
    <div className="space-y-4" data-live-chat="">
      {failure ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
          {failure}
        </p>
      ) : null}
      {!state ? (
        failure ? null : (
          <p role="status" className="text-sm text-ink-muted">
            {copy.loading}
          </p>
        )
      ) : (
        <>
          {isUnconnected ? (
            <div
              role="status"
              data-live-chat-connection="not-connected"
              className="space-y-1 rounded-[var(--radius-card)] border border-warn/30 bg-warn-soft px-4 py-3 text-xs text-warn"
            >
              <p className="font-semibold">{copy.notConnectedTitle}</p>
              <p className="text-ink-muted">{copy.notConnectedBody}</p>
            </div>
          ) : null}

          <section className={`${card} space-y-1 p-4`}>
            <Switch
              data-chat-enabled=""
              label={copy.switchLabel}
              checked={state.enabled}
              disabled={busy || !state.canManage}
              onCheckedChange={(enabled) => void send('/api/live-chat', 'PUT', { enabled })}
            />
            <p className="text-xs text-ink-muted">{state.enabled ? (isUnconnected ? copy.switchOnUnconnected : copy.switchOn) : copy.switchOff}</p>
            <p className="text-xs text-ink-muted">{copy.whatsapp}</p>
            {state.chatwootConnected && state.chatwootInboxUrl ? (
              <Button asChild variant="outline" className="mt-2 min-h-11">
                <a href={state.chatwootInboxUrl} target="_blank" rel="noreferrer" data-chatwoot-inbox-link="">
                  {copy.openChatwoot}
                </a>
              </Button>
            ) : null}
          </section>

          <div className="grid gap-4 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
            <section aria-label={copy.listTitle} className={`${card} p-2 ${selected ? 'hidden md:block' : ''}`}>
              {state.conversations.length === 0 ? (
                <p className="px-3 py-6 text-center text-sm text-ink-muted">{copy.empty}</p>
              ) : (
                <ul className="space-y-1">
                  {state.conversations.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        data-chat-conversation={c.id}
                        aria-current={c.id === selected ? 'true' : undefined}
                        onClick={() => open(c.id)}
                        className="ui-interactive w-full min-w-0 rounded-[var(--radius-control)] px-3 py-2.5 text-left hover:bg-surface-hover aria-[current=true]:bg-brand-soft"
                      >
                        <span className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium text-ink">{name(c)}</span>
                          <span className="shrink-0 text-xs text-ink-muted">
                            {c.status === 'RESOLVED' ? copy.resolved : c.waiting ? copy.waiting : c.handledBy === 'AI' ? copy.aiHandling : copy.teamHandling}
                          </span>
                        </span>
                        <span className="mt-0.5 block truncate text-xs text-ink-muted">{c.preview}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-label={copy.threadTitle} className={`${card} min-w-0 space-y-3 p-4 ${selected ? '' : 'hidden md:block'}`}>
              {!current ? (
                <p className="py-6 text-center text-sm text-ink-muted">{copy.pick}</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" variant="outline" className="min-h-11 md:hidden" onClick={() => open(null)}>
                      ‹ {copy.back}
                    </Button>
                    <h2 className="min-w-32 flex-1 truncate text-sm font-semibold text-ink">{name(current)}</h2>
                    {current.inquiryId ? (
                      <Button asChild variant="outline" className="min-h-11">
                        <Link href={`/inquiries/${current.inquiryId}`}>{copy.openInquiry}</Link>
                      </Button>
                    ) : null}
                    {state.canReply ? (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11"
                          data-chat-action="takeover"
                          disabled={busy}
                          onClick={() => void send(`/api/live-chat/${current.id}`, 'PATCH', { handledBy: current.handledBy === 'AI' ? 'HUMAN' : 'AI' })}
                        >
                          {current.handledBy === 'AI' ? copy.takeOver : copy.returnToAi}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11"
                          data-chat-action="resolve"
                          disabled={busy}
                          onClick={() => void send(`/api/live-chat/${current.id}`, 'PATCH', { status: current.status === 'OPEN' ? 'RESOLVED' : 'OPEN' })}
                        >
                          {current.status === 'OPEN' ? copy.resolve : copy.reopen}
                        </Button>
                      </>
                    ) : null}
                  </div>
                  <ol data-chat-timeline="" className="space-y-2">
                    {messages.map((m) => (
                      <li
                        key={m.id}
                        data-chat-from={m.from}
                        className={`max-w-[90%] rounded-[var(--radius-control)] border border-line px-3 py-2 text-sm text-ink ${m.from === 'BUYER' ? 'bg-canvas' : 'ml-auto bg-brand-soft'}`}
                      >
                        <p className="text-xs text-ink-muted">
                          {from[m.from]} · <time dateTime={m.sentAt}>{time(m.sentAt)}</time>
                        </p>
                        <p className="mt-0.5 whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body}</p>
                      </li>
                    ))}
                  </ol>
                  {state.canReply ? (
                    <form data-chat-form="composer" onSubmit={reply} className="space-y-2">
                      <label htmlFor="live-chat-reply" className="block text-xs font-medium text-ink">
                        {copy.replyLabel}
                      </label>
                      <Textarea id="live-chat-reply" rows={3} maxLength={4000} required value={draft} onChange={(e) => setDraft(e.target.value)} />
                      <Button type="submit" className="min-h-11" disabled={busy || !draft.trim()}>
                        {copy.send}
                      </Button>
                    </form>
                  ) : (
                    <p className="text-xs text-ink-muted">{copy.readOnly}</p>
                  )}
                </>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  )
}
