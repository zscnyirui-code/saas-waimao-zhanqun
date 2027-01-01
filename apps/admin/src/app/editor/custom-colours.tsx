'use client'
// The main and the accent colour of the site, in the easy editor. The state is in use-site-colours.ts.
import { useTranslations } from 'next-intl'
import { useEffect } from 'react'
import { ColorSwatchPopover } from '@/editor/oss-primitives'
import type { ColourKey, SiteColours } from './use-site-colours'

const ACTION =
  'ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-hover disabled:opacity-40'
const NAMES = { primary: 'themeColorPrimary', accent: 'themeColorAccent' } as const

export function CustomColours({
  colours,
  title,
  copy,
  active,
}: {
  colours: SiteColours
  title: string
  copy: { colourDarker: string; colourLighter: string; colourResetRefused: string }
  /** Puck keeps every panel mounted: the site is asked only once the colours are on screen */
  active: boolean
}) {
  const t = useTranslations('editor')
  const { open, status, hard, flush } = colours
  useEffect(() => {
    if (!active) return
    open()
    // closing this part (the sheet of a tablet, another tool) does not wait for the pause
    return () => void flush()
  }, [active, open, flush])
  return (
    <div data-editor-custom-colors="" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-canvas p-3">
      <p className="text-xs font-semibold text-ink">{title}</p>
      {(['primary', 'accent'] as const satisfies readonly ColourKey[]).map((key) => {
        const label = t(NAMES[key])
        return (
          <div key={key} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm">{label}</span>
            <span className="flex items-center gap-2">
              <ColorSwatchPopover label={label} value={colours.colours[key]} disabled={!colours.canEdit} onChange={(hex) => colours.choose(key, hex)} />
              <button
                type="button"
                className={ACTION}
                aria-label={t('themeResetColor', { label })}
                disabled={!colours.canEdit || !colours.own(key)}
                onClick={() => colours.choose(key, null)}
              >
                {t('themeReset')}
              </button>
            </span>
          </div>
        )
      })}
      {colours.canEdit ? null : <p className="text-sm text-ink-muted">{t('themeReadOnly')}</p>}
      {colours.persisted ? null : <p className="text-sm text-ink-muted">{t('themeSessionNote')}</p>}
      <div role="status" className="space-y-2 text-sm empty:hidden">
        {status === 'saving' ? <p className="text-ink-muted">{t('themeSaving')}</p> : null}
        {status === 'saved' ? <p className="font-medium text-ok">{t('themeSaved')}</p> : null}
        {status === 'contrast' && hard ? (
          <p className="font-medium text-warn">
            {(hard.reset ? copy.colourResetRefused : hard.darker ? copy.colourDarker : copy.colourLighter).replace('{name}', () => t(NAMES[hard.key]))}
          </p>
        ) : null}
        {status === 'failed' ? <p className="font-medium text-danger">{t('themeSaveFailed')}</p> : null}
        {status === 'conflict' ? (
          <>
            <p className="font-medium text-danger">{t('themeConflict')}</p>
            <button type="button" className={ACTION} onClick={() => void colours.reload()}>
              {t('themeReload')}
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}
