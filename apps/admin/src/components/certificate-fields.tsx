'use client'

import { useId } from 'react'
import { EvidenceUpload } from '@/app/facts/adjudicate/evidence-upload'
import en from '@/app/facts/adjudicate/messages.en.json'
import zhCN from '@/app/facts/adjudicate/messages.zh-CN.json'
import type { CertificateDetails, CertificateProblem } from '@/lib/certificate-form'
import { certificateCopy, problemText } from './certificate-copy'

const INPUT = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus:border-brand'

/** The B2-09 fields. The number is left out where the page already asks for it (the evidence step). */
export function CertificateFields({
  locale,
  value,
  onChange,
  disabled,
  withNumber,
  problem = null,
}: {
  locale: string
  value: CertificateDetails
  onChange: (next: CertificateDetails) => void
  disabled: boolean
  withNumber: boolean
  problem?: CertificateProblem | null
}) {
  const copy = certificateCopy(locale)
  const id = useId()
  const invalid = problem === 'holder' ? 'holderName' : problem === 'dates' ? 'validUntil' : problem
  const field = (name: 'number' | 'holderName' | 'standard' | 'issuer' | 'models' | 'validFrom' | 'validUntil', label: string, type = 'text') => (
    <div className="space-y-1">
      <label htmlFor={`${id}-${name}`} className="block text-xs font-medium text-ink">
        {label}
      </label>
      <input
        id={`${id}-${name}`}
        data-certificate-field={name}
        type={type}
        value={value[name]}
        maxLength={200}
        disabled={disabled}
        onChange={(e) => onChange({ ...value, [name]: e.target.value })}
        aria-invalid={name === invalid || undefined}
        aria-describedby={name === invalid ? `${id}-problem` : undefined}
        className={INPUT}
      />
      {name === invalid && problem ? (
        <p id={`${id}-problem`} role="alert" data-certificate-problem={problem} className="text-xs font-medium text-danger">
          {problemText(locale, problem)}
        </p>
      ) : null}
    </div>
  )

  return (
    <fieldset data-certificate-fields="" className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-line p-3">
      <legend className="px-1 text-xs font-semibold text-ink">{copy.legend}</legend>
      <p className="text-xs text-ink-muted">{copy.note}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {withNumber ? field('number', copy.number) : null}
        {field('holderName', copy.holder)}
        {field('standard', copy.standard)}
        {field('issuer', copy.issuer)}
        {field('validFrom', copy.validFrom, 'date')}
        {field('validUntil', copy.validUntil, 'date')}
      </div>
      {field('models', copy.models)}
      <label className="flex min-h-11 items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          data-certificate-field="holderIsSelf"
          checked={value.holderIsSelf}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, holderIsSelf: e.target.checked })}
          className="size-5"
        />
        {copy.holderIsSelf}
      </label>
      {value.holderIsSelf ? null : (
        <div className="space-y-2">
          <p className="text-xs text-ink-muted">{copy.otherHolder}</p>
          <p className="text-xs font-medium text-ink">{copy.letter}</p>
          {value.authorizationFileId ? (
            <p className="text-xs text-ink">
              {copy.letterAttached}{' '}
              <button type="button" className="min-h-11 text-brand underline" onClick={() => onChange({ ...value, authorizationFileId: null })}>
                {copy.removeLetter}
              </button>
            </p>
          ) : (
            <EvidenceUpload
              copy={locale === 'en' ? en : zhCN}
              disabled={disabled}
              onUploaded={async (fileId) => onChange({ ...value, authorizationFileId: fileId })}
            />
          )}
        </div>
      )}
    </fieldset>
  )
}
