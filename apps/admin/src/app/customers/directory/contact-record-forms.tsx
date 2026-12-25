'use client'

import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CRM_DIRECTORY_ENDPOINTS, type NormalizedDirectoryContact } from './contacts-directory-model'
import type messages from './messages.en.json'

type Copy = (typeof messages)['groups']

const FIELD = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink'

async function send(url: string, method: 'PATCH' | 'POST', body: unknown): Promise<boolean> {
  try {
    const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return response.ok
  } catch {
    return false
  }
}

/** D4-05 / D4-03: edit a customer's groups and add a timeline note. */
export function ContactRecordForms({
  contact,
  categories,
  copy,
  onGroupsSaved,
  onNoteAdded,
}: {
  readonly contact: NormalizedDirectoryContact
  readonly categories: readonly string[]
  readonly copy: Copy
  readonly onGroupsSaved: (groups: { category: string; level: string; tags: string[] }) => void
  readonly onNoteAdded: () => void
}) {
  const [category, setCategory] = useState(contact.category)
  const [level, setLevel] = useState(contact.level)
  const [tags, setTags] = useState(contact.tags.join(', '))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<'saved' | 'failed' | null>(null)

  const saveGroups = async (event: FormEvent) => {
    event.preventDefault()
    const groups = {
      category: category.trim(),
      level,
      tags: tags
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean),
    }
    setBusy(true)
    const ok = await send(CRM_DIRECTORY_ENDPOINTS.contactDetail(contact.id), 'PATCH', groups)
    setBusy(false)
    setStatus(ok ? 'saved' : 'failed')
    if (ok) onGroupsSaved(groups)
  }

  const addNote = async (event: FormEvent) => {
    event.preventDefault()
    if (!note.trim()) return
    setBusy(true)
    const ok = await send(CRM_DIRECTORY_ENDPOINTS.contactNotes(contact.id), 'POST', { note })
    setBusy(false)
    setStatus(ok ? null : 'failed')
    if (!ok) return
    setNote('')
    onNoteAdded()
  }

  return (
    <div className="space-y-4 border-b border-line pb-4 text-xs">
      <form data-contact-groups-form="true" onSubmit={saveGroups} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <h3 className="text-sm font-semibold text-ink sm:col-span-2">{copy.editHeading}</h3>
        <label className="min-w-0 space-y-1 text-ink-muted">
          <span>{copy.category}</span>
          <input name="category" value={category} maxLength={40} list="contact-categories" onChange={(e) => setCategory(e.target.value)} className={FIELD} />
          <datalist id="contact-categories">
            {categories.map((value) => (
              <option key={value} value={value} />
            ))}
          </datalist>
        </label>
        <label className="min-w-0 space-y-1 text-ink-muted">
          <span>{copy.level}</span>
          <select name="level" value={level} onChange={(e) => setLevel(e.target.value)} className={FIELD}>
            <option value="">{copy.none}</option>
            <option value="A">A</option>
            <option value="B">B</option>
            <option value="C">C</option>
          </select>
        </label>
        <label className="min-w-0 space-y-1 text-ink-muted sm:col-span-2">
          <span>{copy.tags}</span>
          <input name="tags" value={tags} onChange={(e) => setTags(e.target.value)} className={FIELD} />
        </label>
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <Button type="submit" variant="outline" disabled={busy} data-action="save-contact-groups" className="ui-press-outline min-h-11">
            {copy.save}
          </Button>
          <span role="status" className={status === 'failed' ? 'text-danger' : 'text-ink-muted'}>
            {status === 'saved' ? copy.saved : status === 'failed' ? copy.failed : ''}
          </span>
        </div>
      </form>
      <form data-contact-note-form="true" onSubmit={addNote} className="space-y-2">
        <label className="block space-y-1 text-ink-muted">
          <span>{copy.noteLabel}</span>
          <textarea name="note" value={note} required maxLength={5000} rows={3} onChange={(e) => setNote(e.target.value)} className={`${FIELD} py-2`} />
        </label>
        <Button type="submit" variant="outline" disabled={busy} data-action="add-contact-note" className="ui-press-outline min-h-11">
          {copy.addNote}
        </Button>
      </form>
    </div>
  )
}
