'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import type messages from './manage.en.json'
import { TEMPLATE_VARIABLES } from './variables'

export interface StoredTemplate {
  readonly id: string
  readonly name: string
  readonly purpose: string
  readonly language: string
  readonly subject: string | null
  readonly body: string
}

type Messages = typeof messages

const field = 'min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink focus-visible:border-brand'

export function TemplateManager({ t, canManage, items }: { t: Messages; canManage: boolean; items: readonly StoredTemplate[] }) {
  const router = useRouter()
  const [editing, setEditing] = useState<StoredTemplate | 'new' | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ readonly tone: 'status' | 'alert'; readonly text: string } | null>(null)

  async function send(url: string, method: string, body: unknown, done: string) {
    setBusy(true)
    setMessage(null)
    try {
      const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const payload = (await response.json().catch(() => ({}))) as { code?: string; unknownVariables?: string[] }
      if (!response.ok) {
        const text = payload.unknownVariables
          ? `${t.unknownVariable} ${payload.unknownVariables.map((name) => `{{${name}}}`).join(', ')}`
          : response.status === 409
            ? t.conflict
            : response.status === 403
              ? t.forbidden
              : t.saveFailed
        setMessage({ tone: 'alert', text })
        return
      }
      setEditing(null)
      setRemoving(null)
      setMessage({ tone: 'status', text: done })
      router.refresh()
    } catch {
      setMessage({ tone: 'alert', text: t.saveFailed })
    } finally {
      setBusy(false)
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const text = (key: string) => String(data.get(key) ?? '')
    const subject = text('subject') || null
    if (editing === 'new') {
      void send(
        '/api/replies/templates',
        'POST',
        { name: text('name'), purpose: text('purpose'), language: text('language'), subject, body: text('body') },
        t.created,
      )
    } else if (editing) {
      const expected = { expectedName: editing.name, expectedSubject: editing.subject, expectedBody: editing.body }
      void send(`/api/replies/templates/${editing.id}`, 'PATCH', { name: text('name'), subject, body: text('body'), ...expected }, t.saved)
    }
  }

  const current = editing === 'new' ? null : editing
  const purposes = t.purposes as Record<string, string>
  return (
    <div className="space-y-4">
      {message ? (
        <p role={message.tone} className={message.tone === 'alert' ? 'type-body text-danger' : 'type-body text-ink'}>
          {message.text}
        </p>
      ) : null}
      {!canManage ? <p className="type-caption text-ink-muted">{t.readOnly}</p> : null}
      {canManage && !editing ? (
        <Button type="button" data-template-action="new" className="min-h-11" onClick={() => setEditing('new')}>
          {t.add}
        </Button>
      ) : null}
      {editing ? (
        <form key={current?.id ?? 'new'} onSubmit={save} className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
          <label className="block space-y-1 type-caption font-medium text-ink">
            <span>{t.name}</span>
            <input name="name" required maxLength={100} defaultValue={current?.name} className={field} />
          </label>
          {current ? null : (
            <>
              <label className="block space-y-1 type-caption font-medium text-ink">
                <span>{t.purpose}</span>
                <select name="purpose" className={field}>
                  {Object.entries(purposes).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1 type-caption font-medium text-ink">
                <span>{t.language}</span>
                <input name="language" required defaultValue="en" pattern="[a-z]{2,3}(-[A-Za-z0-9]{2,8})*" maxLength={35} className={field} />
              </label>
            </>
          )}
          <label className="block space-y-1 type-caption font-medium text-ink">
            <span>{t.subject}</span>
            <input name="subject" maxLength={500} defaultValue={current?.subject ?? ''} className={field} />
          </label>
          <label className="block space-y-1 type-caption font-medium text-ink">
            <span>{t.body}</span>
            <textarea name="body" required rows={8} maxLength={20000} defaultValue={current?.body} className={field} />
          </label>
          <p className="type-caption text-ink-muted">
            {t.variables} {TEMPLATE_VARIABLES.map((name) => `{{${name}}}`).join(', ')}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" data-template-action="save" disabled={busy} className="min-h-11">
              {t.save}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditing(null)}>
              {t.cancel}
            </Button>
          </div>
        </form>
      ) : null}
      {items.length === 0 ? <p className="type-body text-ink-muted">{t.empty}</p> : null}
      <ul className="space-y-3">
        {items.map((item) => (
          <li
            key={item.id}
            data-template={item.name}
            className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 [overflow-wrap:anywhere]"
          >
            <p className="type-body-strong text-ink">
              <bdi>{item.name}</bdi>
            </p>
            <p className="type-caption text-ink-muted">
              {purposes[item.purpose] ?? item.purpose} · {item.language}
            </p>
            {item.subject ? <p className="type-caption text-ink">{item.subject}</p> : null}
            <p className="whitespace-pre-wrap type-body text-ink">{item.body}</p>
            {canManage ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" data-template-action="edit" className="min-h-11" onClick={() => setEditing(item)}>
                  {t.edit}
                </Button>
                {removing === item.id ? (
                  <>
                    <Button
                      type="button"
                      data-template-action="confirm-delete"
                      disabled={busy}
                      className="min-h-11"
                      onClick={() => void send(`/api/replies/templates/${item.id}`, 'DELETE', {}, t.deleted)}
                    >
                      {t.confirmDelete}
                    </Button>
                    <Button type="button" variant="outline" className="min-h-11" onClick={() => setRemoving(null)}>
                      {t.cancel}
                    </Button>
                  </>
                ) : (
                  <Button type="button" variant="outline" data-template-action="delete" className="min-h-11" onClick={() => setRemoving(item.id)}>
                    {t.delete}
                  </Button>
                )}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
