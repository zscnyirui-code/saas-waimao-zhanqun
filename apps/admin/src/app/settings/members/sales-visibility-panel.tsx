'use client'

// A2-06: shown to the OWNER and admins only (the API answers 403 to everyone else, and the panel then renders nothing).
import { useEffect, useState } from 'react'
import { Switch } from '@/components/ui/switch'

const ENDPOINT = '/api/members/sales-visibility'

export function SalesVisibilityPanel({
  copy,
}: {
  copy: { readonly title: string; readonly label: string; readonly description: string; readonly saved: string; readonly failed: string }
}) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  const [outcome, setOutcome] = useState<'saved' | 'failed' | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    fetch(ENDPOINT, { cache: 'no-store', signal: controller.signal })
      .then(async (res) => (res.ok ? ((await res.json()) as { enabled: boolean }) : null))
      .then((body) => body && setEnabled(body.enabled))
      .catch(() => {})
    return () => controller.abort()
  }, [])

  if (enabled === null) return null

  const change = async (next: boolean) => {
    setSaving(true)
    setOutcome(null)
    try {
      const res = await fetch(ENDPOINT, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: next }) })
      if (res.ok) setEnabled(next)
      setOutcome(res.ok ? 'saved' : 'failed')
    } catch {
      setOutcome('failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section
      data-panel="sales-visibility"
      aria-labelledby="sales-visibility-title"
      className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
    >
      <h2 id="sales-visibility-title" className="type-h3 text-ink">
        {copy.title}
      </h2>
      <Switch label={copy.label} description={copy.description} checked={enabled} disabled={saving} onCheckedChange={(next) => void change(next)} />
      <p role="status" className="type-caption text-ink-muted">
        {outcome ? copy[outcome] : ''}
      </p>
    </section>
  )
}
