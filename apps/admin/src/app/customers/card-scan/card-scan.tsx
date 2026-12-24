'use client'

import Link from 'next/link'
import { type ChangeEvent, type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type en from './en.json'

const FIELDS = [
  { key: 'name', type: 'text', identifier: false },
  { key: 'company', type: 'text', identifier: false },
  { key: 'jobTitle', type: 'text', identifier: false },
  { key: 'email', type: 'email', identifier: true },
  { key: 'phone', type: 'tel', identifier: true },
  { key: 'website', type: 'text', identifier: true },
  { key: 'country', type: 'text', identifier: true },
] as const
type Key = (typeof FIELDS)[number]['key']
type Draft = { fields: Record<Key, string>; fromPhoto: boolean; ocrToken: string | null }
type Message = 'unconfigured' | 'timeout' | 'unread' | 'large' | 'badImage' | 'login' | 'forbidden' | 'failed' | 'identity' | 'created' | 'exists'

const BLANK: Record<Key, string> = { name: '', company: '', jobTitle: '', email: '', phone: '', website: '', country: '' }

/** 手机原图动辄十几兆且靠 EXIF 记方向：先按正确方向缩到长边 2200 像素的 JPEG；浏览器解不开就原样上传 */
async function shrink(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, 2200 / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return await new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? file), 'image/jpeg', 0.92))
  } catch {
    return file
  }
}

const failure = (status: number): Message => (status === 401 ? 'login' : status === 403 ? 'forbidden' : 'failed')

export function CardScan({ t, ocrConfigured }: { t: typeof en; ocrConfigured: boolean }) {
  const [ocrAvailable, setOcrAvailable] = useState(ocrConfigured)
  const [draft, setDraft] = useState<Draft | null>(() => (ocrConfigured ? null : { fields: { ...BLANK }, fromPhoto: false, ocrToken: null }))
  const [busy, setBusy] = useState<'reading' | 'saving' | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const [badField, setBadField] = useState<Key | null>(null)

  const openManualDraft = () => setDraft({ fields: { ...BLANK }, fromPhoto: false, ocrToken: null })

  async function read(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setBusy('reading')
    setMessage(null)
    setBadField(null)
    setDraft(null)
    try {
      const form = new FormData()
      form.set('image', await shrink(file), 'card.jpg')
      const response = await fetch('/api/customers/card-scan', { method: 'POST', body: form })
      if (response.status === 413) return setMessage('large')
      if (response.status === 415) return setMessage('badImage')
      if (response.status === 503) {
        setOcrAvailable(false)
        openManualDraft()
        return
      }
      if (response.status === 504) {
        openManualDraft()
        return setMessage('timeout')
      }
      if (response.status === 502) {
        openManualDraft()
        return setMessage('failed')
      }
      if (!response.ok) return setMessage(failure(response.status))
      const result = (await response.json()) as { read: boolean; fields: Record<Key, string>; ocrToken?: string | null }
      const verifiedPhoto = Boolean(result.read && result.ocrToken)
      setDraft({
        fields: result.fields,
        fromPhoto: verifiedPhoto,
        ocrToken: verifiedPhoto ? (result.ocrToken ?? null) : null,
      })
      if (!result.read) setMessage('unread')
    } catch {
      openManualDraft()
      setMessage('failed')
    } finally {
      setBusy(null)
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || busy) return
    setBusy('saving')
    setMessage(null)
    setBadField(null)
    try {
      const response = await fetch('/api/customers/card-scan/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft.fields, fromPhoto: draft.fromPhoto, ocrToken: draft.ocrToken }),
      })
      const result = (await response.json()) as { status?: 'created' | 'exists'; field?: Key | 'identity' }
      if (response.ok && result.status) {
        setMessage(result.status)
        setDraft(null)
      } else if (response.status === 409) {
        // OCR 签名已过期或服务端未启用 OCR：保留商户已填字段并降级为手工录入，绝不伪造 CARD_OCR
        setDraft({ ...draft, fromPhoto: false, ocrToken: null })
        setMessage('failed')
      } else if (result.field === 'identity') setMessage('identity')
      else if (result.field) setBadField(result.field)
      else setMessage(failure(response.status))
    } catch {
      setMessage('failed')
    } finally {
      setBusy(null)
    }
  }

  const pickerDisabled = !ocrAvailable || busy !== null
  const picker = (label: string, capture?: 'environment') => (
    <label
      className={`ui-interactive inline-flex min-h-11 flex-1 items-center justify-center rounded-[var(--radius-control)] border border-line px-4 font-medium focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-brand ${
        pickerDisabled ? 'cursor-not-allowed bg-surface-muted text-ink-muted' : 'cursor-pointer bg-surface hover:bg-surface-hover'
      }`}
    >
      {label}
      <input type="file" accept="image/jpeg,image/png,image/webp,image/*" capture={capture} className="sr-only" disabled={pickerDisabled} onChange={read} />
    </label>
  )

  return (
    <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink shadow-[var(--shadow-card)] sm:p-6">
      <p>{t.instructions}</p>
      {!ocrAvailable && (
        <div role="status" className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 py-2.5 font-medium text-ink">
          {t.unconfigured}
        </div>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        {picker(t.takePhoto, 'environment')}
        {picker(t.chooseFile)}
      </div>
      <p className="text-ink-muted">{t.privacy}</p>
      <div role="status">
        {busy === 'reading' && t.reading}
        {message && <p className="font-medium">{t[message]}</p>}
      </div>
      {(message === 'created' || message === 'exists') && (
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/customers/directory">{t.viewList}</Link>
        </Button>
      )}
      {draft && (
        <form method="post" action="/api/customers/card-scan/save" onSubmit={save} className="space-y-3" autoComplete="off">
          <h2 className="font-semibold">{t.review}</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {FIELDS.map(({ key, type, identifier }) => (
              <Input
                key={key}
                name={key}
                type={type}
                label={t.fields[key]}
                hint={key === 'phone' ? t.phoneHint : key === 'country' ? t.countryHint : undefined}
                error={badField === key ? t.invalidField : undefined}
                autoCorrect={identifier ? 'off' : undefined}
                autoCapitalize={key === 'country' ? 'characters' : identifier ? 'none' : undefined}
                spellCheck={identifier ? false : undefined}
                maxLength={key === 'country' ? 2 : undefined}
                value={draft.fields[key]}
                onChange={(event) => {
                  if (badField === key) setBadField(null)
                  setDraft({ ...draft, fields: { ...draft.fields, [key]: event.target.value } })
                }}
              />
            ))}
          </div>
          <Button type="submit" className="min-h-11 w-full scroll-mb-24 sm:w-auto" disabled={busy !== null}>
            {busy === 'saving' ? t.saving : t.save}
          </Button>
        </form>
      )}
      {!draft && !busy && (
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => {
            openManualDraft()
            setMessage(null)
          }}
        >
          {t.typeInstead}
        </Button>
      )}
    </div>
  )
}
