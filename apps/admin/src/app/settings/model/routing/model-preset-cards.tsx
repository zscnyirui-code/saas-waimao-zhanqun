'use client'

// H1-12: one-click "Standard" / "High quality", with the models each one uses listed on the card (decision 82).
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ModelPreset, ModelPresetView } from '@/server/model-presets-pg'
import type messages from './messages.en.json'

export function ModelPresetCards({
  copy,
  presets,
  canEdit,
}: {
  readonly copy: typeof messages
  readonly presets: readonly ModelPresetView[]
  readonly canEdit: boolean
}) {
  const [busy, setBusy] = useState<ModelPreset | null>(null)
  const [error, setError] = useState('')

  async function apply(preset: ModelPreset) {
    setBusy(preset)
    setError('')
    try {
      const res = await fetch('/api/model-routing/preset', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ preset }),
      })
      if (res.ok) {
        // Every task form reads the database again
        window.location.reload()
        return
      }
      const payload = (await res.json().catch(() => null)) as { reason?: string; code?: string } | null
      const errors: Record<string, string> = copy.live.errors
      setError(errors[payload?.reason ?? payload?.code ?? ''] ?? copy.live.errors.generic)
    } catch {
      setError(copy.live.errors.generic)
    }
    setBusy(null)
  }

  return (
    <section aria-labelledby="model-presets-heading" data-model-presets="" className="space-y-3">
      <h2 id="model-presets-heading" className="type-h2 text-ink">
        {copy.presets.title}
      </h2>
      <p className="type-body text-ink-muted">{copy.presets.intro}</p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {presets.map((item) => (
          <article key={item.preset} data-preset={item.preset} className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4">
            <h3 className="type-body-strong text-ink">
              {copy.presets.names[item.preset]}
              {item.inUse ? <span className="type-caption text-success"> · {copy.presets.inUse}</span> : null}
            </h3>
            {item.models.length > 0 ? (
              <dl className="space-y-1">
                {item.models.map((model) => (
                  <div key={model.category} className="type-caption min-w-0 [overflow-wrap:anywhere]">
                    <dt className="inline text-ink-muted">{copy.presets.categories[model.category as keyof typeof copy.presets.categories]}: </dt>
                    <dd className="inline text-ink">
                      {model.primary}
                      {model.fallback ? `; ${copy.live.backup}: ${model.fallback}` : ''}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {item.available ? null : <p className="type-caption text-ink-muted">{copy.presets.unavailable}</p>}
            {canEdit ? (
              <Button
                type="button"
                variant="outline"
                className="ui-press-outline min-h-11"
                disabled={!item.available || item.inUse || busy !== null}
                onClick={() => void apply(item.preset)}
              >
                {busy === item.preset ? copy.live.saving : `${copy.presets.apply} ${copy.presets.names[item.preset]}`}
              </Button>
            ) : null}
          </article>
        ))}
      </div>
      {error ? (
        <p role="alert" className="type-body text-danger">
          {error}
        </p>
      ) : null}
    </section>
  )
}
