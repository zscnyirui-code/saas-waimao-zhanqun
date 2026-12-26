'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { ModelPresetView } from '@/server/model-presets-pg'
import type { ModelRoutingView, TaskRoute } from '@/server/model-routing-pg'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { ModelPresetCards } from './model-preset-cards'

type Copy = typeof enMessages
type Result = { readonly kind: 'saved' } | { readonly kind: 'error'; readonly message: string } | null

export function LiveRoutingMatrix({
  locale,
  view,
  presets,
}: {
  readonly locale: EnabledAdminLocale
  readonly view: ModelRoutingView & { readonly platformConfigured: boolean }
  readonly presets?: readonly ModelPresetView[]
}) {
  const copy = locale === 'en' ? enMessages : zhMessages
  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.live.subtitle}</p>
        </div>
        <Button asChild variant="outline" className="ui-press-outline min-h-11">
          <Link href="/settings/model" data-action-link="true">
            {copy.backToModelOverview}
          </Link>
        </Button>
      </header>
      <p role="note" className="type-body rounded-[var(--radius-card)] border border-info/30 bg-info-soft p-4 text-ink [overflow-wrap:anywhere]">
        {[view.canEdit ? null : copy.live.readOnly, view.platformConfigured ? copy.live.scope : copy.live.noKey].filter(Boolean).join(' ')}
      </p>
      {presets ? <ModelPresetCards copy={copy} presets={presets} canEdit={view.canEdit} /> : null}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {view.tasks.map((route) => (
          <RouteForm key={route.task} copy={copy} route={route} canEdit={view.canEdit} />
        ))}
      </div>
    </div>
  )
}

function RouteForm({ copy, route, canEdit }: { readonly copy: Copy; readonly route: TaskRoute; readonly canEdit: boolean }) {
  const router = useRouter()
  const saved = route.source === 'choice'
  // A saved model the platform no longer offers starts empty: the select cannot show it, and sending it is refused
  const offered = (key: string | undefined) => (saved && route.options.some((option) => option.key === key) ? (key ?? '') : '')
  const initialPrimary = offered(route.primary?.key)
  const initialFallback = offered(route.fallback?.key)
  const [primary, setPrimary] = useState(initialPrimary)
  const [fallback, setFallback] = useState(initialFallback)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<Result>(null)
  const id = `route-${route.task}`
  const changed = primary !== initialPrimary || fallback !== initialFallback
  const current = route.primary ? `${route.primary.label}${route.fallback ? `; ${copy.live.backup}: ${route.fallback.label}` : ''}` : copy.live.notChosen

  async function send(method: 'PUT' | 'DELETE', body: object, confirmed: (payload: { confirmedEndpointKey?: string } | null) => boolean) {
    setSaving(true)
    setResult(null)
    try {
      const response = await fetch(`/api/model-routing/tasks/${route.task}`, {
        method,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      })
      const payload = (await response.json().catch(() => null)) as { confirmedEndpointKey?: string; reason?: string; code?: string } | null
      if (response.ok && confirmed(payload)) {
        if (method === 'DELETE') {
          setPrimary('')
          setFallback('')
        }
        setResult({ kind: 'saved' })
        router.refresh()
      } else {
        const errors: Record<string, string> = copy.live.errors
        setResult({ kind: 'error', message: errors[payload?.reason ?? payload?.code ?? ''] ?? copy.live.errors.generic })
      }
    } catch {
      setResult({ kind: 'error', message: copy.live.errors.generic })
    } finally {
      setSaving(false)
    }
  }

  function save(event: React.FormEvent) {
    event.preventDefault()
    void send('PUT', { primaryEndpointKey: primary, fallbackEndpointKey: fallback || null }, (payload) => payload?.confirmedEndpointKey === primary)
  }

  const options = route.options.map((option) => (
    <option key={option.key} value={option.key}>
      {option.refusal ? `${option.label} - ${copy.live.optionNotes[option.refusal]}` : option.label}
    </option>
  ))
  const selectClass = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-ink disabled:opacity-60'

  return (
    <article data-task-key={route.task} className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.tasks[route.task].name}</h2>
      <p data-current className="type-body text-ink [overflow-wrap:anywhere]">
        {`${copy.live.sources[route.source]}: ${current}`}
      </p>
      <p className="type-caption text-ink-muted">{route.task === 'assistant' ? copy.live.usedByEditor : copy.live.notYetUsed}</p>
      {route.options.length === 0 ? (
        <p className="type-body text-ink-muted">{copy.live.noModels}</p>
      ) : (
        <form onSubmit={save} className="space-y-3">
          <label htmlFor={`${id}-primary`} className="block space-y-1">
            <span className="type-body-strong text-ink">{copy.live.primary}</span>
            <select
              id={`${id}-primary`}
              value={primary}
              disabled={!canEdit || saving}
              onChange={(e) => {
                setPrimary(e.target.value)
                setResult(null)
              }}
              className={selectClass}
            >
              <option value="" disabled>
                {copy.live.choose}
              </option>
              {options}
            </select>
          </label>
          <label htmlFor={`${id}-fallback`} className="block space-y-1">
            <span className="type-body-strong text-ink">{copy.live.backup}</span>
            <select
              id={`${id}-fallback`}
              value={fallback}
              disabled={!canEdit || saving}
              onChange={(e) => {
                setFallback(e.target.value)
                setResult(null)
              }}
              className={selectClass}
            >
              <option value="">{copy.live.noBackup}</option>
              {options}
            </select>
          </label>
          {canEdit ? (
            <Button type="submit" className="min-h-11" disabled={saving || !primary || !changed}>
              {saving ? copy.live.saving : copy.live.save}
            </Button>
          ) : null}
        </form>
      )}
      {canEdit && saved ? (
        <Button type="button" variant="outline" className="ui-press-outline min-h-11" disabled={saving} onClick={() => send('DELETE', {}, () => true)}>
          {copy.live.useStandard}
        </Button>
      ) : null}
      {result?.kind === 'error' ? (
        <p role="alert" className="type-body text-danger [overflow-wrap:anywhere]">
          {result.message}
        </p>
      ) : null}
      <p role="status" className="type-body text-success">
        {result?.kind === 'saved' ? copy.live.saved : null}
      </p>
    </article>
  )
}
