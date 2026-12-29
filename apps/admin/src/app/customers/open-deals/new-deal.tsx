'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import type en from './en.json'

const CURRENCIES = ['USD', 'EUR', 'CNY', 'GBP', 'JPY', 'AUD', 'CAD', 'MYR', 'SGD', 'VND']
const field = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-ink'
type Props = {
  t: typeof en.create
  contacts: readonly { id: string; label: string }[]
  /** the buyer the member came from: the form opens with them chosen */
  contactId?: string | undefined
}

export function NewDeal(props: Props) {
  const [open, setOpen] = useState(() => Boolean(props.contactId))
  return open ? (
    <NewDealForm {...props} />
  ) : (
    <Button type="button" variant="outline" className="min-h-11" onClick={() => setOpen(true)}>
      {props.t.open}
    </Button>
  )
}

function NewDealForm({ t, contacts, contactId }: Props) {
  const router = useRouter()
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<'saved' | 'invalid' | 'login' | 'forbidden' | 'failed' | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const text = (name: string) => String(data.get(name) ?? '').trim()
    setSaving(true)
    setOutcome(null)
    try {
      const response = await fetch('/api/crm/deals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: text('title'),
          contactId: text('contactId') || null,
          followUpOn: text('followUpOn') || null,
          forecast: text('amount') ? { amount: text('amount'), currency: text('currency') } : null,
        }),
      })
      if (response.status === 201) {
        form.reset()
        setOutcome('saved')
        router.refresh()
      } else setOutcome(response.status === 400 ? 'invalid' : response.status === 401 ? 'login' : response.status === 403 ? 'forbidden' : 'failed')
    } catch {
      setOutcome('failed')
    } finally {
      setSaving(false)
    }
  }

  const unavailable = Boolean(contactId) && !contacts.some((c) => c.id === contactId)

  return (
    <form aria-label={t.open} onSubmit={submit} className="grid gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm sm:grid-cols-2">
      {unavailable ? (
        <p role="alert" className="text-danger sm:col-span-2">
          {t.contactUnavailable}
        </p>
      ) : null}
      <label className="grid gap-1 font-medium text-ink sm:col-span-2">
        {t.name}
        <input name="title" required maxLength={200} autoComplete="off" className={field} />
      </label>
      <label className="grid gap-1 font-medium text-ink sm:col-span-2">
        {t.contact}
        <select name="contactId" defaultValue={unavailable ? '' : (contactId ?? '')} className={field}>
          <option value="">{t.noContact}</option>
          {contacts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1 font-medium text-ink sm:col-span-2">
        {t.day}
        <input name="followUpOn" type="date" min="0001-01-01" max="9999-12-31" className={field} />
      </label>
      <label className="grid gap-1 font-medium text-ink">
        {t.amount}
        <input name="amount" inputMode="decimal" pattern="[0-9]+([.][0-9]+)?" maxLength={15} autoComplete="off" className={field} />
      </label>
      <label className="grid gap-1 font-medium text-ink">
        {t.currency}
        <select name="currency" className={field}>
          {CURRENCIES.map((code) => (
            <option key={code}>{code}</option>
          ))}
        </select>
      </label>
      <Button type="submit" className="min-h-11 sm:col-span-2" disabled={saving}>
        {saving ? t.saving : t.save}
      </Button>
      <p role="status" className="text-ink-muted sm:col-span-2">
        {outcome && t[outcome]}
      </p>
    </form>
  )
}
