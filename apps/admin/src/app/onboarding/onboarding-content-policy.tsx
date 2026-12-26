'use client'

import { type FormEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'

export type OnboardingContentPublishMode = 'ONE_CLICK_CONFIRM' | 'FULL_AUTO'

export interface OnboardingContentPolicyCopy {
  readonly heading: string
  readonly subtitle: string
  readonly modeLegend: string
  readonly modes: {
    readonly oneClickTitle: string
    readonly oneClickDesc: string
    readonly fullAutoTitle: string
    readonly fullAutoDesc: string
  }
  readonly standingGrantLabel: string
  readonly monthlyCapLabel: string
  readonly monthlyCapHint: string
  readonly monthlyCapError: string
  readonly saveAction: string
  readonly savingAction: string
  readonly savedNotice: string
  readonly forbiddenError: string
  readonly saveError: string
}

export interface StoredContentPolicy {
  readonly publishMode: OnboardingContentPublishMode
  readonly monthlyCap: number
  readonly standingGrantActive: boolean
}

export function OnboardingContentPolicyCard({
  copy,
  stored,
  canWrite = true,
  onSaved,
}: {
  readonly copy: OnboardingContentPolicyCopy
  /** what the server holds; the defaults apply only without it */
  readonly stored?: StoredContentPolicy | null | undefined
  /** false for a role the API refuses */
  readonly canWrite?: boolean
  readonly onSaved?: (policy: StoredContentPolicy) => void
}) {
  const baseId = useId()
  const headingId = `${baseId}-content-policy-heading`
  const capInputId = `${baseId}-monthly-cap`
  const capHintId = `${baseId}-monthly-cap-hint`
  const capErrorId = `${baseId}-monthly-cap-error`
  const radioName = `${baseId}-publish-mode`

  // Pre-selected default per Decision 53: One-Click Confirm + 4 articles/month; zero automatic fetch on mount.
  const [publishMode, setPublishMode] = useState<OnboardingContentPublishMode>(stored?.publishMode ?? 'ONE_CLICK_CONFIRM')
  const [monthlyCapInput, setMonthlyCapInput] = useState(String(stored?.monthlyCap ?? 4))
  const [standingGrantActive, setStandingGrantActive] = useState(stored?.standingGrantActive ?? false)
  const [capInvalid, setCapInvalid] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [savedReceipt, setSavedReceipt] = useState<{
    readonly publishMode: OnboardingContentPublishMode
    readonly monthlyCap: number
    readonly standingGrantActive: boolean
  } | null>(null)
  const [serverError, setServerError] = useState<'forbidden' | 'failed' | null>(null)

  const capInputRef = useRef<HTMLInputElement>(null)

  function parseCap(raw: string): number | null {
    const trimmed = raw.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const n = Number(trimmed)
    if (!Number.isInteger(n) || n < 1 || n > 20) return null
    return n
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting || !canWrite) return

    const parsedCap = parseCap(monthlyCapInput)
    if (parsedCap === null) {
      setCapInvalid(true)
      setSavedReceipt(null)
      setServerError(null)
      capInputRef.current?.focus()
      return
    }

    setCapInvalid(false)
    setServerError(null)
    setSubmitting(true)

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }
      if (typeof window !== 'undefined' && window.location?.origin) {
        headers.Origin = window.location.origin
      }

      const res = await fetch('/api/onboarding/content-policy', {
        method: 'POST',
        headers,
        cache: 'no-store',
        body: JSON.stringify({
          publishMode,
          monthlyCap: parsedCap,
          standingGrantActive: publishMode === 'FULL_AUTO' ? standingGrantActive : false,
        }),
      })

      if (res.status === 403) {
        setSavedReceipt(null)
        setServerError('forbidden')
        return
      }
      if (!res.ok) {
        setSavedReceipt(null)
        setServerError('failed')
        return
      }

      const json = (await res.json().catch(() => null)) as {
        readonly publishMode?: unknown
        readonly monthlyCap?: unknown
        readonly standingGrantActive?: unknown
      } | null

      const nextMode: OnboardingContentPublishMode = json?.publishMode === 'FULL_AUTO' ? 'FULL_AUTO' : 'ONE_CLICK_CONFIRM'
      const nextCap = typeof json?.monthlyCap === 'number' && Number.isInteger(json.monthlyCap) ? json.monthlyCap : parsedCap
      const nextGrant = Boolean(json?.standingGrantActive)

      setPublishMode(nextMode)
      setMonthlyCapInput(String(nextCap))
      setStandingGrantActive(nextGrant)
      const saved = { publishMode: nextMode, monthlyCap: nextCap, standingGrantActive: nextGrant }
      setSavedReceipt(saved)
      onSaved?.(saved)
    } catch {
      setSavedReceipt(null)
      setServerError('failed')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section data-onboarding-content-policy="" aria-labelledby={headingId} className="space-y-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
      <div className="space-y-1">
        <h3 id={headingId} className="type-h3 text-ink">
          {copy.heading}
        </h3>
        <p className="text-xs leading-relaxed text-ink-muted">{copy.subtitle}</p>
      </div>

      <form aria-labelledby={headingId} onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-4">
        <fieldset className="space-y-2 border-0 p-0">
          <legend className="text-sm font-medium text-ink">{copy.modeLegend}</legend>
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <label
              className={`flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border p-3 text-left ${
                publishMode === 'ONE_CLICK_CONFIRM' ? 'border-brand bg-brand-soft' : 'border-line bg-surface hover:bg-surface-hover'
              }`}
            >
              <input
                type="radio"
                name={radioName}
                value="ONE_CLICK_CONFIRM"
                disabled={!canWrite}
                data-onboarding-policy-mode="ONE_CLICK_CONFIRM"
                checked={publishMode === 'ONE_CLICK_CONFIRM'}
                onChange={() => {
                  setPublishMode('ONE_CLICK_CONFIRM')
                  setSavedReceipt(null)
                  setServerError(null)
                }}
                className="mt-1 size-4 shrink-0 accent-brand"
              />
              <span className="min-w-0 space-y-0.5">
                <span className="block text-sm font-medium text-ink">{copy.modes.oneClickTitle}</span>
                <span className="block text-xs leading-relaxed text-ink-muted">{copy.modes.oneClickDesc}</span>
              </span>
            </label>

            <label
              className={`flex min-h-11 cursor-pointer items-start gap-2.5 rounded-[var(--radius-control)] border p-3 text-left ${
                publishMode === 'FULL_AUTO' ? 'border-brand bg-brand-soft' : 'border-line bg-surface hover:bg-surface-hover'
              }`}
            >
              <input
                type="radio"
                name={radioName}
                value="FULL_AUTO"
                disabled={!canWrite}
                data-onboarding-policy-mode="FULL_AUTO"
                checked={publishMode === 'FULL_AUTO'}
                onChange={() => {
                  setPublishMode('FULL_AUTO')
                  setSavedReceipt(null)
                  setServerError(null)
                }}
                className="mt-1 size-4 shrink-0 accent-brand"
              />
              <span className="min-w-0 space-y-0.5">
                <span className="block text-sm font-medium text-ink">{copy.modes.fullAutoTitle}</span>
                <span className="block text-xs leading-relaxed text-ink-muted">{copy.modes.fullAutoDesc}</span>
              </span>
            </label>
          </div>
        </fieldset>

        {publishMode === 'FULL_AUTO' ? (
          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs text-ink">
            <input
              type="checkbox"
              name="standingGrantActive"
              data-onboarding-policy-field="standing-grant"
              disabled={!canWrite}
              checked={standingGrantActive}
              onChange={(e) => {
                setStandingGrantActive(e.target.checked)
                setSavedReceipt(null)
                setServerError(null)
              }}
              className="size-4 shrink-0 accent-brand"
            />
            <span>{copy.standingGrantLabel}</span>
          </label>
        ) : null}

        <div className="space-y-1.5">
          <label htmlFor={capInputId} className="block text-sm font-medium text-ink">
            {copy.monthlyCapLabel}
          </label>
          <p id={capHintId} className="text-xs text-ink-muted">
            {copy.monthlyCapHint}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <input
              ref={capInputRef}
              id={capInputId}
              name="monthlyCap"
              data-onboarding-policy-field="monthly-cap"
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              step={1}
              required
              disabled={!canWrite}
              value={monthlyCapInput}
              aria-invalid={capInvalid ? 'true' : 'false'}
              aria-describedby={capInvalid ? `${capHintId} ${capErrorId}` : capHintId}
              onChange={(e) => {
                setMonthlyCapInput(e.target.value)
                if (capInvalid && parseCap(e.target.value) !== null) {
                  setCapInvalid(false)
                }
                setSavedReceipt(null)
                setServerError(null)
              }}
              className="ui-interactive min-h-11 w-28 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm tabular-nums text-ink aria-invalid:border-danger"
            />
            {canWrite ? (
              <Button
                type="submit"
                data-onboarding-action="save-content-policy"
                disabled={submitting}
                aria-busy={submitting ? 'true' : undefined}
                className="min-h-11"
              >
                {submitting ? copy.savingAction : copy.saveAction}
              </Button>
            ) : (
              <p className="text-xs text-ink-muted">{copy.forbiddenError}</p>
            )}
          </div>
          {capInvalid ? (
            <p id={capErrorId} data-onboarding-policy-error="monthly-cap" role="alert" className="text-xs text-danger">
              {copy.monthlyCapError}
            </p>
          ) : null}
        </div>

        {serverError ? (
          <p data-onboarding-policy-error="server" role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
            {serverError === 'forbidden' ? copy.forbiddenError : copy.saveError}
          </p>
        ) : null}

        {savedReceipt ? (
          <p data-onboarding-policy-status="saved" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
            {copy.savedNotice}
          </p>
        ) : null}
      </form>
    </section>
  )
}
