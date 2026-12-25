'use client'
// A7-07：一个 AI 结果旁的“不满意”按钮和原因。
import { useTranslations } from 'next-intl'
import { useId, useState } from 'react'

const REASONS = ['INACCURATE', 'OFF_BRAND', 'POOR_LANGUAGE', 'IRRELEVANT', 'INCOMPLETE', 'OTHER'] as const
const BTN =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'

export function AiFeedback({ modelCallId, sandbox }: { modelCallId: string | null; sandbox: boolean }) {
  const t = useTranslations('editor')
  const id = useId()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<(typeof REASONS)[number] | ''>('')
  const [comment, setComment] = useState('')
  const [phase, setPhase] = useState<'idle' | 'busy' | 'saved' | 'forbidden' | 'failed'>('idle')
  const [idempotencyKey] = useState(() => `${Date.now()}-${Math.random().toString(36).slice(2)}`)

  const send = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setPhase('busy')
    const response = await fetch('/api/editor/ai-feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ modelCallId, sandbox, reason, comment, idempotencyKey }),
    }).catch(() => null)
    setPhase(response?.ok ? 'saved' : response?.status === 403 ? 'forbidden' : 'failed')
  }

  if (phase === 'saved')
    return (
      <p role="status" data-ai-feedback="saved" className="text-sm font-medium text-ok">
        {t('aiFeedbackSaved')}
      </p>
    )
  return (
    <div data-ai-feedback={phase} className="text-sm">
      <button type="button" className={BTN} aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        {t('aiFeedbackToggle')}
      </button>
      <form id={id} hidden={!open} className="mt-2 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-3" onSubmit={(e) => void send(e)}>
        <fieldset>
          <legend className="font-medium text-ink">{t('aiFeedbackLegend')}</legend>
          <div className="flex flex-wrap gap-x-4">
            {REASONS.map((value) => (
              <label key={value} className="inline-flex min-h-11 items-center gap-2">
                <input type="radio" name={`${id}-reason`} value={value} required checked={reason === value} onChange={() => setReason(value)} />
                {t(`aiFeedback${value}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex flex-col gap-1 font-medium text-ink">
          {t('aiFeedbackComment')}
          <textarea
            className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 font-normal"
            maxLength={1000}
            rows={2}
            required={reason === 'OTHER'}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        <button type="submit" className={BTN} disabled={phase === 'busy'}>
          {t('aiFeedbackSend')}
        </button>
        {phase === 'forbidden' || phase === 'failed' ? (
          <p role="alert" className="text-danger">
            {t(phase === 'forbidden' ? 'aiFeedbackForbidden' : 'aiFeedbackFailed')}
          </p>
        ) : null}
      </form>
    </div>
  )
}
