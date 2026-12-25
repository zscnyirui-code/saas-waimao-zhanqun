'use client'

import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import en from './add-customer.en.json'
import zhCN from './add-customer.zh-CN.json'

const field = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-ink'
const cell = (value: string) => `"${value.replaceAll('"', '""')}"`
type Outcome = 'exists' | 'invalid' | 'login' | 'forbidden' | 'failed'

/** Saves one contact through the contact import, which checks the address and skips duplicates */
export function AddCustomerForm({ locale }: { locale: string }) {
  const t = locale === 'en' ? en : zhCN
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const text = (name: string) => String(data.get(name) ?? '').trim()
    setSaving(true)
    setOutcome(null)
    try {
      const response = await fetch('/api/crm/contacts/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csv: `email,name\n${cell(text('email'))},${cell(text('name'))}`, dataSource: t.source }),
      })
      if (response.status === 200) {
        const { imported } = (await response.json()) as { imported: number }
        // The table is rendered by the server; reload to show the new row
        if (imported === 1) return window.location.reload()
        setOutcome('exists')
      } else setOutcome(response.status === 400 ? 'invalid' : response.status === 401 ? 'login' : response.status === 403 ? 'forbidden' : 'failed')
    } catch {
      setOutcome('failed')
    }
    setSaving(false)
  }

  return (
    <form aria-label={t.form} onSubmit={submit} className="mt-4 grid gap-3 text-sm">
      <label className="grid gap-1 font-medium text-ink">
        {t.name}
        <input name="name" required maxLength={200} autoComplete="off" className={field} />
      </label>
      <label className="grid gap-1 font-medium text-ink">
        {t.email}
        <input name="email" type="email" required maxLength={254} autoComplete="off" className={field} />
      </label>
      <Button type="submit" className="min-h-11" disabled={saving}>
        {saving ? t.saving : t.save}
      </Button>
      <p role="status" className="text-ink-muted">
        {outcome && t[outcome]}
      </p>
    </form>
  )
}
