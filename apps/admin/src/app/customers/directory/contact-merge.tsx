'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { CRM_DIRECTORY_ENDPOINTS } from './contacts-directory-model'
import type messages from './messages.en.json'

type Copy = (typeof messages)['merge']
type Candidate = { id: string; company: string; contactName: string; email: string }

const FIELD = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink'
const describe = (c: Candidate) => [c.contactName, c.company, c.email].filter((part) => part && part !== '-' && part !== '—').join(' · ')

/** D4-01 (R-121): find a duplicate of this customer and merge it into the open one. It cannot be undone. */
export function ContactMerge({
  contact,
  locale,
  copy,
  onMerged,
  suggested,
}: {
  readonly contact: Candidate
  /** records already known to match; they are listed before any search */
  readonly suggested?: readonly Candidate[]
  readonly locale: string
  readonly copy: Copy
  readonly onMerged: () => void
}) {
  const [query, setQuery] = useState('')
  const [found, setFound] = useState<readonly Candidate[] | null>(suggested ?? null)
  const [chosen, setChosen] = useState<Candidate | null>(null)
  const [status, setStatus] = useState<'merged' | 'searchFailed' | null>(null)

  const search = async () => {
    if (!query.trim()) return
    setStatus(null)
    try {
      const response = await fetch(`/api/crm/contacts?pageSize=10&company=${encodeURIComponent(query.trim())}`)
      if (!response.ok) throw new Error()
      const body = (await response.json()) as { items: Candidate[] }
      setFound(body.items.filter((item) => item.id !== contact.id))
    } catch {
      setFound(null)
      setStatus('searchFailed')
    }
  }

  const merge = async () => {
    if (!chosen) return
    const response = await fetch(`${CRM_DIRECTORY_ENDPOINTS.contactDetail(contact.id)}/merge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mergeContactId: chosen.id, confirmIrreversible: true }),
    }).catch(() => null)
    // the dialog shows the thrown text
    if (!response?.ok) {
      const reason = response?.status === 409 ? ((await response.json().catch(() => null)) as { reason?: string } | null)?.reason : null
      throw new Error(reason === 'privacy_pending' ? copy.privacyPending : reason === 'too_many_tags' ? copy.tooManyTags : copy.failed)
    }
    setFound(null)
    setQuery('')
    setStatus('merged')
    onMerged()
  }

  return (
    <div data-contact-merge="true" className="space-y-2 border-b border-line pb-4 text-xs">
      <h3 className="text-sm font-semibold text-ink">{copy.heading}</h3>
      <p className="text-ink-muted">{copy.intro}</p>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void search()
        }}
      >
        <label className="min-w-0 flex-1 space-y-1 text-ink-muted">
          <span>{copy.searchLabel}</span>
          <input type="search" name="mergeQuery" value={query} maxLength={200} onChange={(e) => setQuery(e.target.value)} className={FIELD} />
        </label>
        <Button type="submit" variant="outline" data-action="search-duplicate" className="ui-press-outline min-h-11">
          {copy.search}
        </Button>
      </form>
      {found?.length === 0 ? <p className="text-ink-muted">{copy.noMatch}</p> : null}
      {found?.length ? (
        <ul className="divide-y divide-line">
          {found.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0 flex-1 text-ink [overflow-wrap:anywhere]">{describe(item)}</span>
              <Button type="button" variant="outline" data-action="choose-duplicate" onClick={() => setChosen(item)} className="ui-press-outline min-h-11">
                {copy.choose}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <p role="status" className={status === 'searchFailed' ? 'text-danger' : 'text-ink-muted'}>
        {status === 'merged' ? copy.merged : status === 'searchFailed' ? copy.failed : ''}
      </p>
      <ConfirmDialog
        open={chosen !== null}
        onOpenChange={(open) => {
          if (!open) setChosen(null)
        }}
        locale={locale}
        tone="danger"
        title={copy.confirmTitle}
        summaryItems={
          chosen
            ? [
                { label: copy.kept, value: describe(contact) },
                { label: copy.removed, value: describe(chosen) },
              ]
            : []
        }
        consequences={[copy.moves, copy.discards, copy.noUndo]}
        confirmLabel={copy.confirm}
        onConfirm={merge}
      />
    </div>
  )
}
