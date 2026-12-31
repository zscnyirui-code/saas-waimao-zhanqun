'use client'
// The built-in themes shown by their look: one tap changes the colors and fonts of the whole site and saves them.
// Colors the owner chose are replaced only after a yes, and the look before is one tap away.
import { ALL_BUILTIN_THEMES } from '@platform/renderer/builtin-themes'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { PageData, Theme, ThemeOverrides } from '@platform/sitespec'
import { useRouter } from 'next/navigation'
import { useLocale } from 'next-intl'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { defaultBaseTheme } from '@/editor/block-preview'
import { LookThumbnail } from '@/editor/look-thumbnail'
import en from './one-click-theme/en.json'
import zhCN from './one-click-theme/zh-CN.json'
import { readSiteLook, type SiteLook, saveSiteLook } from './site-look'
import { fill, hasOwnLook } from './template-start/words'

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

interface Props {
  readonly onChange: (overrides: ThemeOverrides) => void
  readonly onThemeChange?: (themeId: string) => void
  /** colours stored from elsewhere on this page, so that the look here is the one the site has */
  readonly savedColours?: Pick<SiteLook, 'overrides' | 'updatedAt'> | null
  /** taken before reading the site; false afterwards when a colour was picked or stored in between */
  readonly colourMark?: () => () => boolean
}

export function OneClickTheme({ onChange, onThemeChange, savedColours, colourMark }: Props) {
  const uiLocale = useLocale() === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? en : zhCN
  const router = useRouter()
  const [look, setLook] = useState<SiteLook | 'loading' | 'failed'>('loading')
  const [previous, setPrevious] = useState<Pick<SiteLook, 'themeId' | 'overrides'> | null>(null)
  const [asking, setAsking] = useState<Theme | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ text: string; bad?: boolean } | null>(null)
  const working = useRef(false)
  const question = useRef<HTMLDivElement>(null)
  const sample = useMemo(() => sampleSections(copy), [copy])

  const report = useRef({ onChange, onThemeChange, refresh: () => router.refresh() })
  report.current = { onChange, onThemeChange, refresh: () => router.refresh() }
  /** the canvas draws the page in this look from now on */
  const show = useCallback((next: Pick<SiteLook, 'themeId' | 'overrides'>, before: string | null) => {
    const { onChange, onThemeChange, refresh } = report.current
    onChange(next.overrides)
    if (next.themeId === before) return
    if (onThemeChange) onThemeChange(next.themeId)
    else if (before !== null) refresh()
  }, [])

  const colours = useRef({ savedColours, colourMark })
  colours.current = { savedColours, colourMark }
  const load = useCallback(async (): Promise<void> => {
    const fresh = colours.current.colourMark?.()
    const read = await readSiteLook()
    // an answer that a picked colour has overtaken changes nothing on the canvas
    if (fresh && !fresh()) return setLook(read ? { ...read, ...colours.current.savedColours } : 'failed')
    setLook(read ?? 'failed')
    if (read) show(read, null)
  }, [show])
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (!savedColours) return
    setPrevious(null)
    setMessage(null)
    setLook((now) => (typeof now === 'string' ? now : { ...now, ...savedColours }))
  }, [savedColours])
  useEffect(() => {
    if (asking) question.current?.focus()
  }, [asking])

  if (look === 'loading') {
    return (
      <p role="status" className="text-sm text-ink-muted">
        {copy.loading}
      </p>
    )
  }
  if (look === 'failed') {
    return (
      <div className="space-y-3">
        <p role="alert" className="text-sm text-danger">
          {copy.loadFailed}
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setLook('loading')
            void load()
          }}
        >
          {copy.retry}
        </Button>
      </div>
    )
  }

  const own = hasOwnLook(look.overrides)
  const nameOf = (theme: Theme) => theme.name[uiLocale]

  const change = async (to: { themeId: string; overrides: ThemeOverrides }, done: string, undoable: boolean) => {
    if (working.current) return
    working.current = true
    setBusyId(to.themeId)
    setAsking(null)
    setMessage(null)
    const saved = await saveSiteLook(look, { ...to, rearrangeBlocks: false })
    if (saved.ok) {
      setPrevious(undoable ? { themeId: look.themeId, overrides: look.overrides } : null)
      setLook({ ...look, themeId: saved.themeId, overrides: saved.overrides, updatedAt: saved.updatedAt })
      show(saved, look.themeId)
      setMessage({ text: done })
    } else {
      if (saved.reason === 'conflict') {
        setPrevious(null)
        await load()
      }
      setMessage({ text: copy[saved.reason], bad: true })
    }
    working.current = false
    setBusyId(null)
  }

  const pick = (theme: Theme) => {
    if (theme.id === look.themeId && !own) return
    if (own) setAsking(theme)
    else void change({ themeId: theme.id, overrides: {} }, fill(copy.done, { name: nameOf(theme) }), true)
  }

  return (
    <section aria-label={copy.title} data-one-click-theme="" className="space-y-3" aria-busy={busyId !== null}>
      <p className="text-sm text-ink-muted">{look.canEdit ? copy.intro : copy.readOnly}</p>

      {own ? (
        <div className="flex items-center gap-3 rounded-[var(--radius-card)] border-2 border-brand p-2" data-own-look="">
          <span className="block w-24 shrink-0 overflow-hidden rounded-[var(--radius-control)]" role="img" aria-label={copy.ownPicture}>
            <LookThumbnail sections={sample} theme={defaultBaseTheme(look.themeId)} overrides={look.overrides} locale={uiLocale} screen={800} />
          </span>
          <p className="text-sm">{copy.own}</p>
        </div>
      ) : null}

      <div aria-live="polite" className="space-y-2 empty:hidden">
        {busyId ? <p className="text-sm text-ink-muted">{copy.saving}</p> : null}
        {message ? <p className={`text-sm font-medium ${message.bad ? 'text-danger' : 'text-ok'}`}>{message.text}</p> : null}
        {previous && !busyId ? (
          <Button type="button" variant="outline" className="w-full whitespace-normal" onClick={() => void change(previous, copy.restored, false)}>
            {copy.back}
          </Button>
        ) : null}
      </div>

      {asking ? (
        <div ref={question} tabIndex={-1} data-look-question="" className="space-y-3 rounded-[var(--radius-card)] bg-warn-soft p-3 outline-none">
          <p className="text-sm font-medium">{fill(copy.ask, { name: nameOf(asking) })}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => void change({ themeId: asking.id, overrides: {} }, fill(copy.done, { name: nameOf(asking) }), true)}>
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
                disabled={!look.canEdit || busyId !== null}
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
