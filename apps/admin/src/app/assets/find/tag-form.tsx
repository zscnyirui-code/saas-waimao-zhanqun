'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import type en from './messages.en.json'

export function TagForm({ copy, assetId, tags }: { copy: typeof en; assetId: string; tags: readonly string[] }) {
  const router = useRouter()
  const id = useId()
  const [value, setValue] = useState(tags.join(', '))
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle')

  async function save(event: FormEvent) {
    event.preventDefault()
    setState('busy')
    const next = value
      .split(/[,，]/)
      .map((tag) => tag.trim())
      .filter(Boolean)
    const res = await fetch(`/api/merchant/assets/${assetId.replaceAll('-', '')}/tags`, {
      method: 'PUT',
      mode: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tags: next }),
    }).catch(() => null)
    if (!res?.ok) return setState('failed')
    setState('saved')
    router.refresh()
  }

  return (
    <form onSubmit={save} className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-ink-muted">
        {copy.tags}
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={id}
          value={value}
          autoComplete="off"
          onChange={(event) => {
            setValue(event.target.value)
            setState('idle')
          }}
          className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 text-base text-ink sm:text-sm"
        />
        <Button type="submit" variant="outline" className="min-h-11" disabled={state === 'busy'}>
          {copy.save}
        </Button>
      </div>
      <p role="status" className={state === 'failed' ? 'text-xs text-danger' : 'text-xs text-ok'}>
        {state === 'saved' ? copy.saved : state === 'failed' ? copy.failed : ''}
      </p>
    </form>
  )
}
