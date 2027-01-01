'use client'
// The built-in themes shown by their look: one tap changes the colors and fonts of the whole site and saves them.
// Colors the owner chose are replaced only after a yes, and the look before is one tap away.
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData, Theme } from '@platform/sitespec'
import { useLocale } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { defaultBaseTheme } from '@/editor/block-preview'
import { LookThumbnail } from '@/editor/look-thumbnail'
import en from './one-click-theme/en.json'
import zhCN from './one-click-theme/zh-CN.json'
import { readSiteLook } from './site-look'
import { fill, hasOwnLook } from './template-start/words'
import type { Look, SiteColours } from './use-site-colours'

type Sections = PageData['content'][number][]

/** The same few words in every look, so that only the look differs */
function sampleSections(copy: typeof en): Sections {
  const block = (type: string, props: Record<string, unknown>) =>
    ({ type, props: { ...structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults ?? {}), ...props, id: `look-${type}`, _v: 1 } }) as unknown as Sections[number]
  const icons = ['package', 'factory', 'handshake']
  return [
    block('Hero', { headline: copy.sample.headline, subheadline: copy.sample.text, primaryAction: { label: copy.sample.button, link: { kind: 'inquiry' } } }),
    block('FeatureStrip', { items: copy.sample.items.map((title, i) => ({ icon: icons[i], title })) }),
  ]
}

export function OneClickTheme({ colours }: { colours: SiteColours }) {
  const uiLocale = useLocale() === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  const [site, setSite] = useState<{ canEdit: boolean } | 'loading' | 'failed'>('loading')
  const [asking, setAsking] = useState<Theme | null>(null)
  const question = useRef<HTMLDivElement>(null)
  const sample = useMemo(() => sampleSections(copy), [copy])

  const shared = useRef(colours)
  shared.current = colours
  const load = useCallback(async (): Promise<void> => {
    const fresh = shared.current.mark()
    const read = await readSiteLook()
    // an answer that a choice has overtaken changes nothing on the canvas
    if (read && fresh()) shared.current.adopt(read)
    setSite(read ?? 'failed')
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (asking) question.current?.focus()
  }, [asking])

  if (site === 'loading') {
    return (
      <p role="status" className="text-sm text-ink-muted">
        {copy.loading}
      </p>
    )
  }
  if (site === 'failed') {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-danger">
          {copy.loadFailed}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setSite('loading')
            void load()
          }}
        >
          {copy.retry}
        </Button>
      </div>
    )
  }

  const look = colours.theme
  const { news, previous, busy } = colours.looks
  const own = hasOwnLook(look.overrides)
  const nameOf = (theme: Theme) => theme.name[uiLocale]
  const choose = (to: Look, done: 'done' | 'restored') => {
    setAsking(null)
    colours.chooseLook(to, done)
  }
  const pick = (theme: Theme) => {
    if (theme.id === look.themeId && !own) return
    if (own) setAsking(theme)
    else choose({ themeId: theme.id, overrides: {} }, 'done')
  }
  const bad = news !== null && news.key !== 'done' && news.key !== 'restored'
  const newsText = news && (news.key === 'done' ? fill(copy.done, { name: nameOf(defaultBaseTheme(news.themeId)) }) : copy[news.key])

  return (
    <section aria-label={copy.title} data-one-click-theme="" className="space-y-3" aria-busy={busy !== null}>
      <p className="text-sm text-ink-muted">{site.canEdit ? copy.intro : copy.readOnly}</p>

      {own ? (
        <div className="flex items-center gap-3 rounded-[var(--radius-card)] border-2 border-brand p-2" data-own-look="">
          <span className="block w-24 shrink-0 overflow-hidden rounded-[var(--radius-control)]" role="img" aria-label={copy.ownPicture}>
            <LookThumbnail sections={sample} theme={defaultBaseTheme(look.themeId)} overrides={look.overrides} locale={uiLocale} screen={800} />
          </span>
          <p className="text-sm">{copy.own}</p>
        </div>
      ) : null}

      <div aria-live="polite" className="space-y-2 empty:hidden">
        {busy ? <p className="text-sm text-ink-muted">{copy.saving}</p> : null}
        {newsText ? <p className={`text-sm font-medium ${bad ? 'text-danger' : 'text-ok'}`}>{newsText}</p> : null}
        {previous && !busy ? (
          <Button type="button" variant="outline" className="w-full whitespace-normal" onClick={() => choose(previous, 'restored')}>
            {copy.back}
          </Button>
        ) : null}
      </div>

      {asking ? (
        <div ref={question} tabIndex={-1} data-look-question="" className="space-y-3 rounded-[var(--radius-card)] bg-warn-soft p-3 outline-none">
          <p className="text-sm font-medium">{fill(copy.ask, { name: nameOf(asking) })}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => choose({ themeId: asking.id, overrides: {} }, 'done')}>
              {copy.replace}
            </Button>
            <Button type="button" variant="outline" onClick={() => setAsking(null)}>
              {copy.keep}
            </Button>
          </div>
        </div>
      ) : null}

      <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-3">
        {ALL_BUILTIN_THEMES.map((theme) => {
          const current = theme.id === look.themeId && !own
          return (
            <li key={theme.id}>
              <button
                type="button"
                data-theme-id={theme.id}
                aria-pressed={current}
                disabled={!site.canEdit}
                onClick={() => pick(theme)}
                className={`ui-interactive flex h-full w-full flex-col overflow-hidden rounded-[var(--radius-card)] border-2 bg-surface text-left hover:bg-surface-hover ${current ? 'border-brand' : 'border-line'}`}
              >
                <LookThumbnail sections={sample} theme={theme} locale={uiLocale} screen={800} />
                <span className="min-h-11 border-t border-line px-2 py-2 text-sm font-medium">
                  {nameOf(theme)}
                  {current ? <span className="block text-xs font-normal text-ok">{copy.inUse}</span> : null}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
