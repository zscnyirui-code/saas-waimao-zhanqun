'use client'

import type zhMessages from './messages.zh-CN.json'
import { PREVIEW_VIEWPORT_KEYS, type PreviewViewportKey, type StyleSchemeKey, type StyleSchemeProfile } from './style-preview-model'

export type StylePreviewMessages = typeof zhMessages

export interface StyleSchemeSelectorProps {
  readonly copy: StylePreviewMessages
  readonly profiles: readonly StyleSchemeProfile[]
  readonly selectedScheme: StyleSchemeKey | null
  readonly viewport: PreviewViewportKey
  readonly watermarkOverlayVisible: boolean
  readonly onSelectScheme: (scheme: StyleSchemeKey) => void
  readonly onSelectViewport: (viewport: PreviewViewportKey) => void
  readonly onToggleWatermark: (nextVisible: boolean) => void
}

function renderSchemeSwatchStrip(scheme: StyleSchemeKey) {
  if (scheme === 'A') {
    return (
      <div aria-hidden="true" className="flex items-center gap-1.5">
        <span className="size-4 rounded-full border border-line bg-sidebar" />
        <span className="size-4 rounded-full border border-line bg-brand" />
        <span className="size-4 rounded-full border border-line bg-surface-muted" />
      </div>
    )
  }
  if (scheme === 'B') {
    return (
      <div aria-hidden="true" className="flex items-center gap-1.5">
        <span className="size-4 rounded-full border border-line bg-canvas" />
        <span className="size-4 rounded-full border border-line bg-brand-soft" />
        <span className="size-4 rounded-full border border-line bg-ink" />
      </div>
    )
  }
  return (
    <div aria-hidden="true" className="flex items-center gap-1.5">
      <span className="size-4 rounded-full border border-line bg-surface" />
      <span className="size-4 rounded-full border border-line bg-brand" />
      <span className="size-4 rounded-full border border-line bg-ok-soft" />
    </div>
  )
}

export function StyleSchemeSelector({
  copy,
  profiles,
  selectedScheme,
  viewport,
  watermarkOverlayVisible,
  onSelectScheme,
  onSelectViewport,
  onToggleWatermark,
}: StyleSchemeSelectorProps) {
  return (
    <section
      aria-labelledby="style-schemes-heading"
      data-style-card="scheme-selector"
      className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
    >
      <div className="min-w-0 space-y-1.5">
        <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.selector.badge}</span>
        <h2 id="style-schemes-heading" className="type-h2 text-ink">
          {profiles.length === 1 ? copy.selector.headingOne : copy.selector.heading}
        </h2>
        <p className="type-body text-ink-muted">{profiles.length === 1 ? copy.selector.descriptionOne : copy.selector.description}</p>
      </div>

      <fieldset className="min-w-0 space-y-2.5 border-0 p-0">
        <legend className="text-sm font-medium text-ink">{profiles.length === 1 ? copy.selector.schemeGroupLegendOne : copy.selector.schemeGroupLegend}</legend>
        <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-3">
          {profiles.map((profile) => {
            const active = selectedScheme === profile.scheme
            const schemeCopy = copy.selector.schemes[profile.scheme]
            return (
              <button
                key={profile.scheme}
                type="button"
                data-style-scheme-option={profile.scheme}
                aria-pressed={active}
                onClick={() => onSelectScheme(profile.scheme)}
                className="ui-interactive flex min-h-11 min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4 text-left hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft"
              >
                <div className="w-full min-w-0 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-0.5 text-xs font-semibold text-ink">
                      {schemeCopy.codeLabel}
                    </span>
                    <div className="flex items-center gap-2">
                      {renderSchemeSwatchStrip(profile.scheme)}
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${active ? 'bg-brand text-on-brand' : 'bg-surface text-ink-muted'}`}>
                        {active ? copy.selector.selectedTag : copy.selector.selectTag}
                      </span>
                    </div>
                  </div>

                  <div className="min-w-0 space-y-1">
                    <p className="type-h3 text-ink">{schemeCopy.title}</p>
                    <p className="text-xs leading-relaxed text-ink-muted">{schemeCopy.subtitle}</p>
                  </div>
                </div>

                <div className="flex w-full flex-wrap items-center gap-1.5 border-t border-line pt-2.5 text-xs text-ink-muted">
                  <span className="rounded bg-surface px-2 py-0.5">{schemeCopy.heroBadge}</span>
                  <span className="rounded bg-surface px-2 py-0.5">{schemeCopy.cardBadge}</span>
                  <span className="rounded bg-surface px-2 py-0.5">{schemeCopy.footerBadge}</span>
                  <span className="rounded bg-surface px-2 py-0.5">{schemeCopy.densityBadge}</span>
                  <span className="ml-auto font-mono text-xs text-ink-subtle">
                    {copy.selector.containerUnit} {profile.containerPx}px
                  </span>
                </div>
              </button>
            )
          })}
        </div>
      </fieldset>

      <div className="grid min-w-0 grid-cols-1 gap-4 border-t border-line pt-4 lg:grid-cols-2">
        <fieldset className="min-w-0 space-y-2 border-0 p-0" data-style-viewport-switcher="">
          <legend className="text-sm font-medium text-ink">{copy.selector.viewportGroupLabel}</legend>
          <div className="flex flex-wrap items-center gap-2">
            {PREVIEW_VIEWPORT_KEYS.map((vp) => {
              const active = viewport === vp
              const label = vp === 'desktop' ? copy.selector.viewportDesktop : copy.selector.viewportMobile
              return (
                <button
                  key={vp}
                  type="button"
                  data-viewport-option={vp}
                  aria-pressed={active}
                  onClick={() => onSelectViewport(vp)}
                  className="ui-interactive inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2 text-sm font-medium text-ink hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:text-brand"
                >
                  {label}
                </button>
              )
            })}
          </div>
        </fieldset>

        <div className="min-w-0 space-y-1.5">
          <label
            htmlFor="style-watermark-toggle"
            className="ui-interactive flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            <input
              id="style-watermark-toggle"
              name="watermarkOverlay"
              type="checkbox"
              data-style-toggle="watermark"
              checked={watermarkOverlayVisible}
              aria-describedby="style-watermark-toggle-hint"
              onChange={(event) => onToggleWatermark(event.target.checked)}
              className="size-4 shrink-0 accent-brand"
            />
            <span>{copy.selector.watermarkToggleLabel}</span>
          </label>
          <p id="style-watermark-toggle-hint" className="text-xs leading-relaxed text-ink-muted">
            {copy.selector.watermarkToggleHint}
          </p>
        </div>
      </div>
    </section>
  )
}
