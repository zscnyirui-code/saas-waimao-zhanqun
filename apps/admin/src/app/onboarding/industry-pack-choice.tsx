'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { IndustryPackChoiceState } from '@/server/industry-pack-choice'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

export function IndustryPackChoice({ locale, choice }: { readonly locale: 'en' | 'zh-CN'; readonly choice: IndustryPackChoiceState }) {
  const copy = (locale === 'en' ? en : zhCN).l09.packChoice
  const headingId = useId()
  const [selected, setSelected] = useState(choice.current)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState<'fixed' | 'forbidden' | 'failed' | null>(null)
  const editable = choice.isOwner && choice.blockers.length === 0

  async function save() {
    setSaving(true)
    setFailed(null)
    try {
      const res = await fetch('/api/onboarding/industry-pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ industryCode: selected }),
      })
      // every step of the wizard reads the pack, so the page is read again
      if (res.ok) return window.location.reload()
      setFailed(res.status === 409 ? 'fixed' : res.status === 403 ? 'forbidden' : 'failed')
    } catch {
      setFailed('failed')
    }
    setSaving(false)
  }

  return (
    <div data-industry-pack-choice="" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink">
      <fieldset className="space-y-2" disabled={!editable || saving} aria-describedby={`${headingId}-note`}>
        <legend className="font-medium text-ink">{copy.legend}</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {choice.options.map((option) => (
            <label key={option.code} className="flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2">
              <input
                type="radio"
                name="industry-pack"
                value={option.code}
                checked={selected === option.code}
                onChange={() => setSelected(option.code)}
                className="size-4 accent-brand"
              />
              <span>{option.names[locale]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div id={`${headingId}-note`} className="space-y-1 text-xs text-ink-muted [overflow-wrap:anywhere]">
        {choice.blockers.length > 0 ? (
          <p data-industry-pack-fixed="">{copy.fixed.replace('{reasons}', choice.blockers.map((b) => copy.reasons[b]).join(locale === 'en' ? ', ' : '、'))}</p>
        ) : (
          <p>{choice.isOwner ? copy.changeable : copy.ownerOnly}</p>
        )}
        <p>{copy.noFit}</p>
      </div>
      {editable ? (
        <Button
          type="button"
          data-action="change-industry-pack"
          className="min-h-11"
          disabled={saving || selected === choice.current}
          onClick={() => void save()}
        >
          {saving ? copy.saving : copy.save}
        </Button>
      ) : null}
      {failed ? (
        <p role="alert" className="text-xs text-danger">
          {copy.errors[failed]}
        </p>
      ) : null}
    </div>
  )
}
