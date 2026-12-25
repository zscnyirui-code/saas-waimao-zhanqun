'use client'

import { type FormEvent, useCallback, useEffect, useId, useState } from 'react'
import type { CollaborationView } from '@/server/inquiry-collaboration'
import en from './en.json'
import zhCN from './zh-CN.json'

const card = 'rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]'
const field = 'min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink'
const button =
  'ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover disabled:opacity-60'

/** D2-06 internal notes, mentions and tags for one inquiry. */
export function InquiryCollaboration({ inquiryId, locale }: { inquiryId: string; locale: string }) {
  const copy = locale === 'en' ? en : zhCN
  const url = `/api/merchant/inquiries/${encodeURIComponent(inquiryId)}/collaboration`
  const titleId = useId()
  const [view, setView] = useState<CollaborationView | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'hidden' | 'error'>('loading')
  const [note, setNote] = useState('')
  const [mentions, setMentions] = useState<readonly string[]>([])
  const [tag, setTag] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setState('loading')
    try {
      const res = await fetch(url, { cache: 'no-store' })
      // The detail above already explains a missing or forbidden inquiry.
      if (res.status === 403 || res.status === 404) return setState('hidden')
      if (!res.ok) return setState('error')
      setView((await res.json()) as CollaborationView)
      setState('ready')
    } catch {
      setState('error')
    }
  }, [url])

  useEffect(() => {
    void load()
  }, [load])

  async function send(body: object): Promise<boolean> {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      if (!res.ok) {
        setError(res.status === 403 ? copy.forbidden : copy.saveFailed)
        return false
      }
      setView((await res.json()) as CollaborationView)
      return true
    } catch {
      setError(copy.saveFailed)
      return false
    } finally {
      setBusy(false)
    }
  }

  async function saveNote(event: FormEvent) {
    event.preventDefault()
    if (await send({ action: 'note', body: note, mentions })) {
      setNote('')
      setMentions([])
    }
  }

  async function addTag(event: FormEvent) {
    event.preventDefault()
    if (await send({ action: 'add-tag', tag })) setTag('')
  }

  if (state === 'hidden') return null

  return (
    <section data-inquiry-collab={state} aria-labelledby={titleId} aria-busy={state === 'loading'} className={`mx-auto mt-4 max-w-2xl space-y-4 ${card}`}>
      <div>
        <h2 id={titleId} className="text-base font-semibold text-ink">
          {copy.title}
        </h2>
        <p className="text-xs text-ink-muted">{copy.hint}</p>
      </div>

      {state === 'error' ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-danger">
            {copy.loadFailed}
          </p>
          <button type="button" className={button} onClick={() => void load()}>
            {copy.retry}
          </button>
        </div>
      ) : null}

      {view ? (
        <>
          <div className="space-y-2">
            <h3 className="text-sm font-medium text-ink">{copy.tags}</h3>
            {view.tags.length ? (
              <ul className="flex flex-wrap gap-2">
                {view.tags.map((t) => (
                  <li key={t} data-tag={t} className="flex max-w-full items-center gap-1 rounded-[var(--radius-pill)] bg-surface-muted ps-3 text-sm text-ink">
                    <span className="break-all">{t}</span>
                    {view.canWrite ? (
                      <button
                        type="button"
                        aria-label={copy.removeTag.replace('{tag}', t)}
                        disabled={busy}
                        onClick={() => void send({ action: 'remove-tag', tag: t })}
                        className="ui-interactive inline-flex min-h-11 min-w-11 items-center justify-center text-ink-muted hover:text-ink"
                      >
                        ×
                      </button>
                    ) : (
                      <span className="py-2 pe-2" />
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-muted">{copy.noTags}</p>
            )}
            {view.canWrite ? (
              <form onSubmit={addTag} className="flex gap-2">
                <input
                  name="tag"
                  aria-label={copy.newTag}
                  placeholder={copy.newTag}
                  required
                  maxLength={40}
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                  className={field}
                />
                <button type="submit" disabled={busy || !tag.trim()} className={`${button} shrink-0`}>
                  {copy.addTag}
                </button>
              </form>
            ) : null}
          </div>

          {view.canWrite ? (
            <form onSubmit={saveNote} className="space-y-3">
              <label className="block space-y-1.5">
                <span className="text-sm font-medium text-ink">{copy.noteLabel}</span>
                <textarea name="note" rows={3} required maxLength={5000} value={note} onChange={(e) => setNote(e.target.value)} className={`${field} py-2`} />
              </label>
              <fieldset>
                <legend className="text-sm font-medium text-ink">{copy.mentionLegend}</legend>
                {view.colleagues.length ? (
                  <div className="flex flex-wrap gap-x-4">
                    {view.colleagues.map((c) => (
                      <label key={c.userId} className="flex min-h-11 items-center gap-2 text-sm text-ink">
                        <input
                          type="checkbox"
                          name="mention"
                          value={c.userId}
                          checked={mentions.includes(c.userId)}
                          onChange={(e) => setMentions(e.target.checked ? [...mentions, c.userId] : mentions.filter((id) => id !== c.userId))}
                          className="size-5 accent-brand"
                        />
                        <span className="break-all">@{c.name}</span>
                      </label>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-ink-muted">{copy.noColleagues}</p>
                )}
              </fieldset>
              <button type="submit" disabled={busy || !note.trim()} className={button}>
                {copy.saveNote}
              </button>
            </form>
          ) : null}

          {error ? (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          ) : null}

          {view.notes.length ? (
            <ol className="space-y-3">
              {view.notes.map((n) => (
                <li key={n.id} data-note="" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <span className="font-medium text-ink">{n.author ?? copy.formerMember}</span>
                    <time dateTime={n.createdAtIso}>{n.createdAtIso.slice(0, 16).replace('T', ' ')} UTC</time>
                  </div>
                  <p className="mt-2 whitespace-pre-wrap break-words text-sm text-ink">{n.body}</p>
                  {n.mentions.length ? (
                    <p className="mt-1 text-xs text-ink-muted">
                      {copy.mentioned}: {n.mentions.map((m) => `@${m}`).join(' ')}
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-ink-muted">{copy.noNotes}</p>
          )}
        </>
      ) : null}
    </section>
  )
}
