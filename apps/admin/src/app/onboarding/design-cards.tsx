'use client'
// The two demo designs of the shop's trade, offered above the three plain styles. The page draws their home sections on
// the server; the picture here is the editor's own, loaded after the wizard so the step itself stays light.
import { getBuiltinThemeById } from '@platform/renderer/builtin-themes'
import type { PageData } from '@platform/sitespec'
import { lazy, Suspense } from 'react'
import type { SavedWizardState } from '@/server/onboarding-wizard'
import { readableIn, ThemeLook } from './theme-look'

const Picture = lazy(() => import('@/editor/look-thumbnail').then((m) => ({ default: m.LookThumbnail })))

export interface WizardDesign {
  /** the demo's id, which is also its theme's */
  readonly id: string
  readonly name: { readonly en: string; readonly 'zh-CN': string }
  readonly home: PageData['content']
}

export function DesignCards({
  designs,
  selected,
  onSelect,
  ownColors,
  locale,
}: {
  readonly designs: readonly WizardDesign[]
  readonly selected: string | null
  readonly onSelect: (id: string) => void
  readonly ownColors: SavedWizardState['ownColors']
  readonly locale: 'en' | 'zh-CN'
}) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {designs.map((design) => {
        const theme = getBuiltinThemeById(design.id)
        return (
          <button
            key={design.id}
            type="button"
            data-demo-id={design.id}
            aria-pressed={selected === design.id}
            onClick={() => onSelect(design.id)}
            className="ui-interactive flex min-h-11 flex-col items-stretch overflow-hidden rounded-[var(--radius-card)] border border-line bg-canvas text-left hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft"
          >
            {theme ? (
              <Suspense fallback={<span aria-hidden="true" className="block aspect-[4/3] w-full bg-surface-muted" />}>
                <Picture
                  sections={design.home}
                  theme={theme}
                  overrides={ownColors && readableIn(design.id, ownColors) ? { color: ownColors } : {}}
                  locale={locale}
                />
              </Suspense>
            ) : null}
            <span className="flex flex-col gap-2 border-t border-line p-4">
              <span className="text-sm font-semibold text-ink">{design.name[locale]}</span>
              <ThemeLook themeId={design.id} ownColors={ownColors} locale={locale} design />
            </span>
          </button>
        )
      })}
    </div>
  )
}
