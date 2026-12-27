'use client'

import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { classifyGlossaryHttpError, getSupportedGlossaryLocales } from './glossary-parsejobs-model'
import type zhMessages from './messages.zh-CN.json'

type Messages = typeof zhMessages
type ErrorKind = 'unauthenticated' | 'forbidden' | 'invalid_input' | 'external_unavailable' | 'reload_failed'
interface Term {
  readonly sourceTerm: string
  readonly target: string
}

function errorKind(status: number): ErrorKind {
  const kind = classifyGlossaryHttpError(status)
  return kind === 'unauthenticated' || kind === 'forbidden' || kind === 'invalid_input' ? kind : 'external_unavailable'
}

const control = 'ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink'

export function StandardTermsSection({ copy, canWrite = true }: { readonly copy: Messages; readonly canWrite?: boolean }) {
  const uid = useId()
  const text = copy.standardTerms
  const localeNames = copy.localeNames as Record<string, string>
  const [sourceLocale, setSourceLocale] = useState('zh-CN')
  const [targetLocale, setTargetLocale] = useState('en')
  const [sourceTerm, setSourceTerm] = useState('')
  const [target, setTarget] = useState('')
  const [terms, setTerms] = useState<readonly Term[]>([])
  const [next, setNext] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<ErrorKind | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const sequence = useRef(0)
  const samePair = sourceLocale === targetLocale

  const load = useCallback(
    async (after: string | null, failure: ErrorKind = 'external_unavailable') => {
      const seq = ++sequence.current
      if (after === null) {
        setTerms([])
        setNext(null)
      }
      if (sourceLocale === targetLocale) {
        setLoading(false)
        return
      }
      setLoading(true)
      setError(null)
      const params = new URLSearchParams({ sourceLocale, targetLocale, ...(after === null ? {} : { after }) })
      try {
        const res = await fetch(`/api/glossary/terms?${params}`, { mode: 'same-origin', cache: 'no-store' })
        const page = res.ok ? ((await res.json()) as { terms: Term[]; nextSourceTerm: string | null }) : null
        if (seq !== sequence.current) return
        if (!page) setError(failure === 'reload_failed' ? failure : errorKind(res.status))
        else {
          setTerms((previous) => (after === null ? page.terms : [...previous, ...page.terms]))
          setNext(page.nextSourceTerm)
        }
      } catch {
        if (seq === sequence.current) setError(failure)
      }
      if (seq === sequence.current) setLoading(false)
    },
    [sourceLocale, targetLocale],
  )

  useEffect(() => {
    setStatus(null)
    void load(null)
  }, [load])

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || samePair) return
    setStatus(null)
    setError(null)
    const body = { sourceLocale, sourceTerm: sourceTerm.trim(), targetLocale, target: target.trim() }
    if (!body.sourceTerm || !body.target) {
      setError('invalid_input')
      return
    }
    setSaving(true)
    try {
      const res = await fetch('/api/glossary/terms', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) setError(errorKind(res.status))
      else {
        const { changed } = (await res.json()) as { changed: boolean }
        await load(null, 'reload_failed')
        setStatus(changed ? text.saved : text.unchanged)
        if (changed) {
          setSourceTerm('')
          setTarget('')
        }
      }
    } catch {
      setError('external_unavailable')
    }
    setSaving(false)
  }

  const localeSelect = (name: string, label: string, value: string, onChange: (value: string) => void) => (
    <div className="min-w-0 space-y-1">
      <label htmlFor={`${uid}-${name}`} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <select id={`${uid}-${name}`} value={value} disabled={saving} onChange={(e) => onChange(e.currentTarget.value)} className={control}>
        {getSupportedGlossaryLocales().map((code) => (
          <option key={code} value={code}>
            {localeNames[code] ?? code}
          </option>
        ))}
      </select>
    </div>
  )

  const termInput = (name: string, label: string, value: string, onChange: (value: string) => void) => (
    <div className="min-w-0 space-y-1">
      <label htmlFor={`${uid}-${name}`} className="block text-sm font-medium text-ink">
        {label}
      </label>
      <input
        id={`${uid}-${name}`}
        name={name}
        required
        maxLength={200}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        className={control}
      />
    </div>
  )

  return (
    <section
      data-section="standard-terms"
      aria-labelledby={`${uid}-heading`}
      className="mx-auto w-full min-w-0 max-w-6xl space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="space-y-1">
        <h2 id={`${uid}-heading`} className="type-h2 text-ink">
          {text.heading}
        </h2>
        <p className="type-body text-ink-muted">{text.description}</p>
      </div>

      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {localeSelect('source-locale', copy.glossary.sourceLocaleLabel, sourceLocale, setSourceLocale)}
        {localeSelect('target-locale', copy.glossary.targetLocaleLabel, targetLocale, setTargetLocale)}
      </div>
      {samePair ? <p className="type-body text-ink-muted">{copy.glossary.sameLocaleNotice}</p> : null}

      {canWrite ? (
        <form data-glossary-form="standard-term" onSubmit={save} className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
          {termInput('sourceTerm', text.sourceTermLabel, sourceTerm, setSourceTerm)}
          {termInput('target', text.targetLabel, target, setTarget)}
          <Button type="submit" disabled={saving || samePair}>
            {saving ? text.saving : text.save}
          </Button>
        </form>
      ) : null}

      {error ? (
        <p role="alert" className="type-body text-danger">
          {text.errors[error]}
        </p>
      ) : null}
      <p role="status" className="type-body text-ink-muted">
        {loading ? text.loading : (status ?? (!error && !samePair && terms.length === 0 ? text.empty : ''))}
      </p>

      <ul data-standard-term-list="" className="divide-y divide-line">
        {terms.map((item) => (
          <li key={item.sourceTerm} className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 py-2 text-sm text-ink">
            <span lang={sourceLocale} className="min-w-0 break-words font-medium">
              {item.sourceTerm}
            </span>
            <span lang={targetLocale} className="min-w-0 break-words">
              {item.target}
            </span>
          </li>
        ))}
      </ul>
      {next !== null ? (
        <Button type="button" variant="secondary" disabled={loading} onClick={() => void load(next)}>
          {text.loadMore}
        </Button>
      ) : null}
    </section>
  )
}
