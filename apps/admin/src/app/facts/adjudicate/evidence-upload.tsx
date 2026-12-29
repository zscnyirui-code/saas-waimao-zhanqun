'use client'

import { type ChangeEvent, useId, useState } from 'react'
import { MAX_IMPORT_FILE_BYTES } from '@/app/onboarding/resume-import/resume-import-model'
import { type StorageFull, storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import type zhCN from './messages.zh-CN.json'

type Copy = (typeof zhCN)['evidence']
type Refusal = Extract<keyof Copy, `upload${string}`>

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768))
  return btoa(binary)
}

/** Stores the file through the materials upload API (same type, size and virus checks); resolves to its id or why it was refused. */
async function store(file: File): Promise<{ id: string } | { refusal: Refusal } | { full: StorageFull }> {
  if (file.size <= 0) return { refusal: 'uploadEmpty' }
  if (file.size > MAX_IMPORT_FILE_BYTES) return { refusal: 'uploadTooLarge' }
  const res = await fetch('/api/onboarding/sources', {
    method: 'POST',
    mode: 'same-origin',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      kind: 'file',
      fileName: file.name.trim(),
      fileSizeBytes: file.size,
      mimeType: file.type || 'application/octet-stream',
      contentBase64: await toBase64(file),
    }),
  })
  const body = (await res.json().catch(() => null)) as {
    reason?: string
    code?: string
    source?: { id: string; readCode: string | null; scanRefused?: boolean }
  } | null
  const full = storageFullFrom(body)
  if (full) return { full }
  if (body?.reason === 'virus_found') return { refusal: 'uploadVirus' }
  if (body?.reason === 'macro_workbook') return { refusal: 'uploadMacro' }
  if (res.status === 401 || res.status === 403) return { refusal: 'uploadForbidden' }
  const source = body?.source
  if (!source) return { refusal: res.status === 400 ? 'uploadUnsupported' : 'uploadFailed' }
  if (source.scanRefused) return { refusal: 'uploadVirus' }
  // these two are refused files; any other read problem only means no facts could be read from a stored file
  if (source.readCode === 'MACRO') return { refusal: 'uploadMacro' }
  if (source.readCode === 'WRONG_FORMAT') return { refusal: 'uploadWrongFormat' }
  return { id: source.id }
}

export function EvidenceUpload({
  copy,
  disabled,
  onUploaded,
  locale = 'zh-CN',
}: {
  copy: { readonly evidence: Copy }
  disabled: boolean
  onUploaded: (fileId: string) => Promise<void>
  readonly locale?: string
}) {
  const id = useId()
  const errorId = useId()
  const [busy, setBusy] = useState(false)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  const [full, setFull] = useState<StorageFull | null>(null)
  const error = full ? storageFullText(locale, full) : refusal ? copy.evidence[refusal] : null

  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const input = event.target
    const file = input.files?.[0]
    if (!file) return
    setBusy(true)
    setRefusal(null)
    setFull(null)
    const result = await store(file).catch(() => ({ refusal: 'uploadFailed' as const }))
    if ('id' in result) await onUploaded(result.id)
    else if ('full' in result) setFull(result.full)
    else setRefusal(result.refusal)
    input.value = ''
    setBusy(false)
  }

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-xs font-medium text-ink">
        {copy.evidence.uploadFile}
      </label>
      <input
        id={id}
        type="file"
        data-evidence-upload=""
        accept=".pdf,.xlsx,.xls,.csv,.doc,.docx,.jpg,.jpeg,.png,.webp"
        disabled={disabled || busy}
        aria-invalid={refusal ? 'true' : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => void pick(e)}
        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface p-1.5 text-sm text-ink file:mr-3 file:min-h-8 file:rounded-[var(--radius-control)] file:border-0 file:bg-surface-muted file:px-3 file:text-xs file:font-medium file:text-ink"
      />
      <p role="status" className="text-xs text-ink-muted">
        {busy ? copy.evidence.uploading : ''}
      </p>
      {error ? (
        <p id={errorId} role="alert" data-evidence-upload-error="" className="text-xs font-medium text-danger">
          {error}
          <StorageSupportLink message={error} locale={locale} />
        </p>
      ) : null}
    </div>
  )
}
