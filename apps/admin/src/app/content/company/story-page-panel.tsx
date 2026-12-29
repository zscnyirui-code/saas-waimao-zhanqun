'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { StoryLocaleState, StoryPageState, StoryRefusal } from '@/server/company-story-page'
import type { CompanyMessages } from './story-baseline-section'

const ENDPOINT = '/api/company/story/page'
type Outcome = { locale: string; done: 'added' | 'removed' | 'created' } | { locale: string; done: null; code: StoryRefusal | 'failed'; holder?: string }

/** The confirmed story and the company page: add it, update it, or say why the page shows something else. */
export function StoryPagePanel({ copy, revision }: { copy: CompanyMessages; revision: string }) {
  const [state, setState] = useState<StoryPageState | null>(null)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  // the language whose edited section waits for a second press before it is removed
  const [removing, setRemoving] = useState<string | null>(null)
  const text = copy.storyPage
  const names = copy.story.localeNames as Record<string, string>

  const load = useCallback(async () => {
    const res = await fetch(ENDPOINT, { cache: 'no-store' }).catch(() => null)
    const next = res?.ok ? ((await res.json().catch(() => null)) as StoryPageState | null) : null
    setState(Array.isArray(next?.locales) ? next : null)
  }, [])

  // a saved or confirmed story has a new revision, which changes what the page can take
  // biome-ignore lint/correctness/useExhaustiveDependencies: revision is the reason to read again
  useEffect(() => {
    setOutcome(null)
    void load()
  }, [load, revision])

  const send = async (locale: string, done: 'added' | 'removed' | 'created', request: object) => {
    setBusy(true)
    setOutcome(null)
    setRemoving(null)
    const res = await fetch(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) }).catch(() => null)
    const body = (await res?.json().catch(() => null)) as { ok?: boolean; code?: StoryRefusal; holder?: string } | null
    setOutcome(
      body?.ok
        ? { locale, done }
        : { locale, done: null, code: body?.code && body.code in text.refused ? body.code : 'failed', ...(body?.holder ? { holder: body.holder } : {}) },
    )
    await load()
    setBusy(false)
  }
  const change = (item: StoryLocaleState) => ({ locale: item.locale, expectedDraftVersion: item.draftVersion })
  const replace = (item: StoryLocaleState) => ({
    ...change(item),
    // pressing a button that says it replaces an edited text is the consent
    ...(item.placement === 'edited' || item.placement === 'translated' ? { replaceEdited: true } : {}),
  })

  if (!state?.locales.length) return null
  return (
    <section data-story-page="" aria-label={text.heading} className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-4">
      <h2 className="type-h3 text-ink">{text.heading}</h2>
      {state.locales.map((item) => (
        <div key={item.locale} data-story-page-locale={item.locale} data-placement={item.placement} className="space-y-2 type-body text-ink">
          <p>
            <span className="font-semibold">{names[item.locale] ?? item.locale}</span>: {text.placement[item.placement]}
          </p>
          {state.canEdit && item.placement === 'no_page' ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={busy}
              onClick={() => void send(item.locale, 'created', { action: 'create_page' })}
            >
              {text.createPage}
            </Button>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {state.canEdit && (item.placement === 'add' || item.placement === 'update' || item.placement === 'edited' || item.placement === 'translated') ? (
              <Button
                type="button"
                variant="outline"
                data-action="story-page-put"
                className="min-h-11"
                disabled={busy}
                onClick={() => void send(item.locale, 'added', replace(item))}
              >
                {text.action[item.placement]}
              </Button>
            ) : null}
            {state.canEdit && ['current', 'update', 'edited', 'older', 'translated'].includes(item.placement) ? (
              <Button
                type="button"
                variant="outline"
                data-action="story-page-remove"
                className="min-h-11"
                disabled={busy}
                onClick={() => (item.edited ? setRemoving(item.locale) : void send(item.locale, 'removed', { action: 'remove', ...change(item) }))}
              >
                {text.remove}
              </Button>
            ) : null}
          </div>
          {removing === item.locale ? (
            <div role="alert" className="space-y-2">
              <p className="text-danger">{text.confirmRemove}</p>
              <Button
                type="button"
                variant="outline"
                data-action="story-page-remove-confirm"
                className="min-h-11"
                disabled={busy}
                onClick={() => void send(item.locale, 'removed', { action: 'remove', ...change(item), replaceEdited: true })}
              >
                {text.confirmRemoveAction}
              </Button>
            </div>
          ) : null}
          {outcome?.locale === item.locale ? (
            outcome.done ? (
              <p role="status">
                {text[outcome.done]}{' '}
                <Link href="/site/share-preview" className="text-brand underline">
                  {text.openPage}
                </Link>{' '}
                <Link href="/site/releases" className="text-brand underline">
                  {text.publish}
                </Link>
              </p>
            ) : (
              <p role="alert" className="text-danger">
                {text.refused[outcome.code].replace('{name}', () => outcome.holder ?? text.refused.someone)}
              </p>
            )
          ) : null}
        </div>
      ))}
    </section>
  )
}
