'use client'

// A4-12: the reviewers asked for documents, so those are all that has to be sent; what was filed stays as it is.
import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { KybFiled } from '@/server/kyb-filed'
import { KYB_MAX_DOCUMENTS_BYTES, type VerificationMessages, validateLicenseFile } from './verification-model'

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
  itemLabels,
  requestedItems,
  onFiled,
}: {
  readonly copy: VerificationMessages['submission']['documentOnly']
  /** What each requested item is called */
  readonly itemLabels: Readonly<Record<string, string>>
  /** Codes of what the reviewer asked for: one file field each */
  readonly requestedItems: readonly string[]
  /** What the server stored, for the list of uploaded files */
  readonly onFiled: (documents: KybFiled['documents']) => void
}) {
  const id = useId()
  const items = requestedItems.filter((code) => Object.hasOwn(itemLabels, code))
  // nothing itemised: one field, and the person says what it is
  const fields = items.length > 0 ? items : ['']
  const [otherType, setOtherType] = useState('OTHER')
  const [files, setFiles] = useState<Readonly<Record<string, readonly File[]>>>({})
  const [remark, setRemark] = useState('')
  const [error, setError] = useState<'fileRequired' | 'sameFile' | 'failed' | null>(null)
  const [busy, setBusy] = useState(false)
  // the files the server already has, by the name the person chose
  const [known, setKnown] = useState<readonly string[]>([])
  const lock = useRef(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    const chosen = fields.flatMap((code) => (files[code] ?? []).map((file) => ({ file, docType: code ? DOC_TYPE_OF[code] : otherType })))
    const complete = fields.every((code) => (files[code]?.length ?? 0) > 0)
    const bad = chosen.some(({ file }) => validateLicenseFile({ name: file.name, size: file.size, type: file.type }))
    if (!complete || bad) {
      setError('fileRequired')
      return
    }
    lock.current = true
    setBusy(true)
    setError(null)
    try {
      // the same scan chosen for several items is sent once, naming what else it answers
      const byContent = new Map<
        string,
        { docType: string | undefined; alsoDocTypes: (string | undefined)[]; name: string; type: string; contentBase64: string; size: number }
      >()
      for (const { file, docType } of chosen) {
        const contentBase64 = await readBase64(file)
        const known = byContent.get(contentBase64)
        if (known) known.alsoDocTypes.push(docType)
        else byContent.set(contentBase64, { docType, alsoDocTypes: [], name: file.name, type: file.type, contentBase64, size: file.size })
      }
      const unique = [...byContent.values()]
      if (unique.length > 8 || unique.reduce((sum, file) => sum + file.size, 0) > KYB_MAX_DOCUMENTS_BYTES) {
        setError('fileRequired')
        return
      }
      const documents = unique.map(({ size: _, ...sent }) => sent)
      const res = await fetch('/api/merchant/kyb/submissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({ documentOnly: true, documents, supplementRemark: remark.trim() }),
      })
      if (res.ok) {
        const receipt = (await res.json().catch(() => null)) as { documents?: KybFiled['documents'] } | null
        onFiled(receipt?.documents ?? [])
        return
      }
      const answer = (await res.json().catch(() => null)) as { reason?: unknown; files?: readonly string[] } | null
      const reason = answer?.reason
      setKnown(answer?.files ?? [])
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
      {items.length === 0 ? (
        <>
          <label className="block type-body-strong text-ink" htmlFor={`${id}-type`}>
            {copy.typeLabel}
          </label>
          <select
            id={`${id}-type`}
            value={otherType}
            onChange={(e) => setOtherType(e.target.value)}
            className="min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3"
          >
            {Object.entries(copy.types).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </>
      ) : null}
      {fields.map((code) => (
        <div key={code} className="space-y-1">
          <label className="block type-body-strong text-ink [overflow-wrap:anywhere]" htmlFor={`${id}-file-${code}`}>
            {code ? itemLabels[code] : copy.fileLabel}
          </label>
          <input
            id={`${id}-file-${code}`}
            type="file"
            multiple
            accept="application/pdf,image/jpeg,image/png"
            aria-describedby={`${id}-hint`}
            onChange={(e) => {
              const chosen = Array.from(e.target.files ?? [])
              setFiles((prev) => ({ ...prev, [code]: chosen }))
              setError(null)
            }}
            className="block min-h-11 w-full min-w-0"
          />
        </div>
      ))}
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
          {error === 'sameFile' ? copy.sameFile.replace('{files}', known.join(', ')) : copy[error]}
        </p>
      ) : null}
      <Button type="submit" disabled={busy} className="ui-press-primary min-h-11">
        {busy ? copy.submitting : copy.submit}
      </Button>
    </form>
  )
}
