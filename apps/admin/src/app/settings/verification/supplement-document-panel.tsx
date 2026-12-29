'use client'

// A4-12: the reviewers asked for a document, so the document is all that has to be sent; what was filed stays as it is.
import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { type VerificationMessages, validateLicenseFile } from './verification-model'

/** Which kind of document answers each thing a reviewer can ask for */
const DOC_TYPE_OF: Readonly<Record<string, string>> = {
  BUSINESS_REGISTRATION_PROOF: 'REGISTRATION_CERT',
  BENEFICIAL_OWNER_DECLARATION: 'OWNERSHIP_PROOF',
  ADDRESS_UTILITY_STATEMENT: 'ADDRESS_PROOF',
  AUTHORIZED_SIGNATORY_LETTER: 'OTHER',
}

async function readBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

export function SupplementDocumentPanel({
  copy,
  requestedItems,
  onFiled,
}: {
  readonly copy: VerificationMessages['submission']['documentOnly']
  /** Codes of what the reviewer asked for; the first one preselects the kind */
  readonly requestedItems: readonly string[]
  readonly onFiled: () => void
}) {
  const id = useId()
  const [docType, setDocType] = useState(DOC_TYPE_OF[requestedItems[0] ?? ''] ?? 'OTHER')
  const [file, setFile] = useState<File | null>(null)
  const [remark, setRemark] = useState('')
  const [error, setError] = useState<'fileRequired' | 'sameFile' | 'failed' | null>(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    if (!file || validateLicenseFile({ name: file.name, size: file.size, type: file.type })) {
      setError('fileRequired')
      return
    }
    lock.current = true
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/merchant/kyb/submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          documentOnly: true,
          docType,
          file: { name: file.name, type: file.type, contentBase64: await readBase64(file) },
          supplementRemark: remark.trim(),
        }),
      })
      if (res.ok) {
        onFiled()
        return
      }
      const reason = ((await res.json().catch(() => null)) as { reason?: unknown } | null)?.reason
      setError(reason === 'same_file' ? 'sameFile' : 'failed')
    } catch {
      setError('failed')
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return (
    <form
      data-slot="kyb-document-only"
      onSubmit={handleSubmit}
      noValidate
      className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1">
        <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.title}</h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.subtitle}</p>
      </div>
      <label className="block type-body-strong text-ink" htmlFor={`${id}-type`}>
        {copy.typeLabel}
      </label>
      <select
        id={`${id}-type`}
        value={docType}
        onChange={(e) => setDocType(e.target.value)}
        className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3"
      >
        {Object.entries(copy.types).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <label className="block type-body-strong text-ink" htmlFor={`${id}-file`}>
        {copy.fileLabel}
      </label>
      <input
        id={`${id}-file`}
        type="file"
        accept="application/pdf,image/jpeg,image/png"
        aria-describedby={`${id}-hint`}
        onChange={(e) => {
          setFile(e.target.files?.[0] ?? null)
          setError(null)
        }}
        className="block min-h-11 w-full min-w-0"
      />
      <p id={`${id}-hint`} className="type-caption text-ink-subtle">
        {copy.fileHint}
      </p>
      <label className="block type-body-strong text-ink" htmlFor={`${id}-remark`}>
        {copy.remarkLabel}
      </label>
      <textarea
        id={`${id}-remark`}
        value={remark}
        maxLength={1000}
        rows={3}
        onChange={(e) => setRemark(e.target.value)}
        className="w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface p-3"
      />
      {error ? (
        <p role="alert" className="type-body text-danger">
          {copy[error]}
        </p>
      ) : null}
      <Button type="submit" disabled={busy} className="ui-press-primary min-h-11">
        {busy ? copy.submitting : copy.submit}
      </Button>
    </form>
  )
}
