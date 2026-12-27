'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import en from './messages.en.json'
import zhCN from './messages.zh-CN.json'

export function AppealForm({ locale, actionId }: { locale: string; actionId: string }) {
  const c = locale === 'en' ? en : zhCN
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const text = new FormData(event.currentTarget).get('text')
    setBusy(true)
    setFailed(false)
    try {
      const res = await fetch('/api/merchant/enforcement/appeals', {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ actionId, text }),
      })
      if (res.ok) router.refresh()
      else setFailed(true)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-2">
      <label className="block space-y-1 text-xs font-medium text-ink-muted">
        <span>{c.label}</span>
        <textarea
          name="text"
          rows={3}
          required
          minLength={10}
          maxLength={5000}
          className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-base text-ink"
        />
      </label>
      <Button type="submit" disabled={busy} className="min-h-11">
        {busy ? c.submitting : c.submit}
      </Button>
      {failed ? (
        <p role="alert" className="text-sm text-danger">
          {c.failed}
        </p>
      ) : null}
    </form>
  )
}
