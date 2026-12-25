'use client'

// D1 手工录入询盘（展会名片、电话）。不给买家发任何消息。
import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

const COPY = {
  en: {
    name: 'Buyer name',
    email: 'Email (optional)',
    company: 'Company (optional)',
    country: 'Country code (optional)',
    countryHint: 'Two letters, for example DE',
    message: 'What the buyer asked for',
    note: 'Nothing is sent to the buyer.',
    save: 'Save inquiry',
    saving: 'Saving…',
    forbidden: 'Your role cannot add inquiries.',
    failed: 'Not saved. Check the fields and try again.',
  },
  'zh-CN': {
    name: '买家姓名',
    email: '邮箱（选填）',
    company: '公司（选填）',
    country: '国家代码（选填）',
    countryHint: '两个字母，例如 DE',
    message: '买家的需求',
    note: '不会给买家发送任何消息。',
    save: '保存询盘',
    saving: '正在保存…',
    forbidden: '当前角色不能录入询盘。',
    failed: '没有保存。请检查填写内容后重试。',
  },
} as const

export function ManualInquiryForm({ locale, onSaved }: { locale: string; onSaved: () => void }) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
  // one key per opened form: a double click or a retry stores one row
  const [idempotencyKey] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const fields = Object.fromEntries([...new FormData(event.currentTarget)].filter(([, value]) => String(value).trim() !== ''))
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/merchant/inquiries', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, idempotencyKey }),
      })
      if (res.ok) return onSaved()
      setError(res.status === 403 ? t.forbidden : t.failed)
    } catch {
      setError(t.failed)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form data-manual-inquiry="" onSubmit={(event) => void submit(event)} className="mt-4 space-y-3">
      <Input name="buyerName" label={t.name} required maxLength={200} autoComplete="off" />
      <Input name="buyerEmail" type="email" label={t.email} maxLength={320} autoComplete="off" />
      <Input name="buyerCompany" label={t.company} maxLength={300} autoComplete="off" />
      <Input name="buyerCountry" label={t.country} hint={t.countryHint} maxLength={2} pattern="[A-Za-z]{2}" autoCapitalize="characters" autoComplete="off" />
      <Textarea name="message" label={t.message} required rows={4} maxLength={20000} />
      <p className="text-xs text-ink-muted">{t.note}</p>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={busy} className="min-h-11">
        {busy ? t.saving : t.save}
      </Button>
    </form>
  )
}
