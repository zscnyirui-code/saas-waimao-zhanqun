'use client'

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { StoryLocaleState, StoryPageState, StoryRefusal } from '@/server/company-story-page'
import type { CompanyMessages } from './story-baseline-section'

const ENDPOINT = '/api/company/story/page'
type Outcome = { locale: string; added: true } | { locale: string; added: false; code: StoryRefusal | 'failed' }

/** The confirmed story and the company page: add it, update it, or say why the page shows something else. */
export function StoryPagePanel({ copy, revision }: { copy: CompanyMessages; revision: string }) {
  const [state, setState] = useState<StoryPageState | null>(null)
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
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

  const add = async (item: StoryLocaleState, replaceEdited: boolean) => {
    setBusy(true)
    setOutcome(null)
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locale: item.locale, expectedDraftVersion: item.draftVersion, ...(replaceEdited ? { replaceEdited } : {}) }),
    }).catch(() => null)
    const body = (await res?.json().catch(() => null)) as { ok?: boolean; code?: StoryRefusal } | null
    setOutcome(
      body?.ok
        ? { locale: item.locale, added: true }
        : { locale: item.locale, added: false, code: body?.code && body.code in text.refused ? body.code : 'failed' },
    )
    await load()
    setBusy(false)
  }

  if (!state?.locales.length) return null
  const editorHref = (locale: string) => `/editor?pageId=${state.pageId}&locale=${locale}`
  return (
    <section data-story-page="" aria-label={text.heading} className="space-y-3 rounded-[var(--radius-control)] border border-line bg-surface p-4">
      <h2 className="type-h3 text-ink">{text.heading}</h2>
      {state.locales.map((item) => (
        <div key={item.locale} data-story-page-locale={item.locale} data-placement={item.placement} className="space-y-2 type-body text-ink">
          <p>
            <span className="font-semibold">{names[item.locale] ?? item.locale}</span>: {text.placement[item.placement]}
          </p>
          {item.placement === 'no_page' ? (
            <Link href="/site/pages" className="inline-flex min-h-11 items-center text-brand underline">
              {text.addPage}
            </Link>
          ) : null}
          {state.canEdit && (item.placement === 'add' || item.placement === 'update' || item.placement === 'edited') ? (
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void add(item, item.placement === 'edited')}>
              {text.action[item.placement]}
            </Button>
          ) : null}
          {outcome?.locale === item.locale ? (
            outcome.added ? (
              <p role="status">
                {text.added}{' '}
                <Link href={editorHref(item.locale)} className="text-brand underline">
                  {text.openPage}
                </Link>{' '}
                <Link href="/site/releases" className="text-brand underline">
                  {text.publish}
                </Link>
              </p>
            ) : (
              <p role="alert" className="text-danger">
                {text.refused[outcome.code]}
              </p>
            )
          ) : null}
        </div>
      ))}
    </section>
  )
}
