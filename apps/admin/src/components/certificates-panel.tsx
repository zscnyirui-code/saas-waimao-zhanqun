'use client'

import { useRouter } from 'next/navigation'
import { type FormEvent, useState } from 'react'
import { EvidenceUpload } from '@/app/facts/adjudicate/evidence-upload'
import en from '@/app/facts/adjudicate/messages.en.json'
import zhCN from '@/app/facts/adjudicate/messages.zh-CN.json'
import { type CertificateDetails, type CertificateProblem, certificateBody, certificateProblem, EMPTY_CERTIFICATE } from '@/lib/certificate-form'
import type { FactCertificateView } from '@/server/fact-certificates'
import { certificateCopy } from './certificate-copy'
import { CertificateFields } from './certificate-fields'

const detailsOf = (record: FactCertificateView['record']): CertificateDetails =>
  record
    ? {
        number: record.number,
        standard: record.standard ?? '',
        issuer: record.issuer ?? '',
        holderName: record.holderName,
        holderIsSelf: record.holderIsSelf,
        authorizationFileId: record.authorizationFileId ?? null,
        models: record.models.join(', '),
        validFrom: record.validFrom ?? '',
        validUntil: record.validUntil ?? '',
      }
    : EMPTY_CERTIFICATE

function Row({ item, name, locale, canWrite }: { item: FactCertificateView; name: string; locale: string; canWrite: boolean }) {
  const copy = certificateCopy(locale)
  const router = useRouter()
  const [details, setDetails] = useState(() => (item.record ? detailsOf(item.record) : { ...EMPTY_CERTIFICATE, number: item.evidenceNumber ?? '' }))
  const [fileId, setFileId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<CertificateProblem | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  async function save(event: FormEvent) {
    event.preventDefault()
    const certificate = certificateBody(details)
    // the number and the holder are always required here
    const found = certificateProblem(details, details.number) ?? (certificate.holderName ? null : 'holder')
    setProblem(found)
    if (found) return setMessage(null)
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/merchant/facts/${item.factId}/certificate`, {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ certificate, ...(fileId ? { sourceFileId: fileId } : {}) }),
      })
      if (res.ok) {
        setMessage({ ok: true, text: copy.saved })
        router.refresh()
      } else {
        const reason = ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason
        const text = reason === 'evidence_required' ? copy.errorFile : reason === 'number_in_use' ? copy.errorNumber : copy.errorSave
        setMessage({ ok: false, text })
      }
    } catch {
      setMessage({ ok: false, text: copy.errorSave })
    } finally {
      setBusy(false)
    }
  }

  const record = item.record
  return (
    <li data-certificate-row="" className="space-y-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-sm font-medium text-ink [overflow-wrap:anywhere]">
          {name}: {item.value}
          {record ? ` · ${record.number}` : ''}
        </p>
        {record ? (
          <span data-certificate-state={record.state} className="rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink">
            {copy.states[record.state]}
          </span>
        ) : null}
      </div>
      {record ? null : <p className="text-xs text-ink-muted">{copy.missing}</p>}
      {record?.unscanned ? (
        <p data-certificate-unscanned="" className="text-xs text-warn">
          {copy.unscanned}
        </p>
      ) : null}
      {record?.state === 'refused' && record.reason ? (
        <p className="text-xs text-danger [overflow-wrap:anywhere]">
          {copy.reason}: {record.reason}
        </p>
      ) : null}
      {canWrite && item.factStatus === 'CONFIRMED' ? (
        <details>
          <summary className="min-h-11 cursor-pointer content-center text-sm font-medium text-brand">{record ? copy.edit : copy.add}</summary>
          <form onSubmit={(e) => void save(e)} className="space-y-3 pt-2">
            <CertificateFields locale={locale} value={details} onChange={setDetails} disabled={busy} withNumber problem={problem} />
            {fileId ? (
              <p className="text-xs text-ink">{copy.fileAttached}</p>
            ) : (
              <EvidenceUpload copy={locale === 'en' ? en : zhCN} disabled={busy} onUploaded={async (id) => setFileId(id)} />
            )}
            {record ? <p className="text-xs text-ink-muted">{copy.editNote}</p> : null}
            <button
              type="submit"
              disabled={busy}
              className="min-h-11 rounded-[var(--radius-control)] bg-brand px-4 text-sm font-medium text-on-brand disabled:opacity-50"
            >
              {busy ? copy.saving : copy.save}
            </button>
          </form>
        </details>
      ) : null}
      <p role="status" className={`text-xs ${message?.ok === false ? 'text-danger' : 'text-ink-muted'}`}>
        {message?.text}
      </p>
    </li>
  )
}

/** B2-09: the workspace's certifications with the state of their check. */
export function CertificatesPanel({
  items,
  locale,
  canWrite,
  specNames,
}: {
  items: readonly FactCertificateView[]
  locale: string
  canWrite: boolean
  specNames: Readonly<Record<string, string>>
}) {
  const copy = certificateCopy(locale)
  if (items.length === 0) return null
  return (
    <section id="certificates" className="min-w-0 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
      <h2 className="text-base font-semibold text-ink">{copy.title}</h2>
      <p className="mt-1 text-xs text-ink-muted">{copy.intro}</p>
      <ul className="mt-2 divide-y divide-line">
        {items.map((item) => (
          <Row
            key={`${item.factId}:${item.record?.state ?? ''}`}
            item={item}
            name={specNames[item.attributeKey] ?? item.attributeKey}
            locale={locale}
            canWrite={canWrite}
          />
        ))}
      </ul>
    </section>
  )
}
