'use client'

// 桌面（1440px）/ 移动（390px）双视口与多语种实时预览对比面板（C3 / C5）：
// 1. 视口切换器（Desktop 1440px / Mobile 390px）与模式切换器（单语 / 双语并排对比）均遵循 ARIA tablist + 方向键漫游焦点 + min-h-11 >=44px；
// 2. 实时解析已绑定的 $fact 在目标语种下的已确认值，对缺译、待确认或已过期事实展示诚实状态标记，绝不展示未核实或过期内容；
// 3. 对阿拉伯语（ar）等 RTL 语种容器自动挂载 dir="rtl"、lang="ar" 与 CSS 逻辑对齐（text-start、ps-*、border-s-*）。
import { isRtl, type SiteLocale } from '@platform/core'
import { type KeyboardEvent, useId, useMemo, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import {
  type AdminUiLocale,
  type EditorBlockSchema,
  type EditorFactLedgerEntry,
  getEditorBlockPropsMessages,
  getLocalizedSiteLocaleName,
  type LocalizedBlockPropsMap,
  resolveBlockFieldPreview,
} from './fact-guard'

export type PreviewViewportSize = 'desktop' | 'mobile'
export type PreviewCompareMode = 'single' | 'compare'

export const VIEWPORT_WIDTH_MAP: Readonly<Record<PreviewViewportSize, number>> = {
  desktop: 1440,
  mobile: 390,
}

export interface I18nViewportPreviewProps {
  readonly locale: AdminUiLocale
  readonly schema: EditorBlockSchema
  readonly siteLocales: readonly SiteLocale[]
  readonly sourceLocale: SiteLocale
  readonly previewLocale?: SiteLocale
  readonly onPreviewLocaleChange?: (next: SiteLocale) => void
  readonly compareTargetLocale?: SiteLocale
  readonly onCompareTargetLocaleChange?: (next: SiteLocale) => void
  readonly viewport?: PreviewViewportSize
  readonly defaultViewport?: PreviewViewportSize
  readonly onViewportChange?: (next: PreviewViewportSize) => void
  readonly mode?: PreviewCompareMode
  readonly defaultMode?: PreviewCompareMode
  readonly onModeChange?: (next: PreviewCompareMode) => void
  readonly valueByLocale: LocalizedBlockPropsMap
  readonly facts: readonly EditorFactLedgerEntry[]
  readonly utcToday: string
}

const VIEWPORT_ORDER: readonly PreviewViewportSize[] = ['desktop', 'mobile']
const MODE_ORDER: readonly PreviewCompareMode[] = ['single', 'compare']

export function I18nViewportPreview({
  locale,
  schema,
  siteLocales,
  sourceLocale,
  previewLocale: controlledPreviewLocale,
  onPreviewLocaleChange,
  compareTargetLocale: controlledCompareLocale,
  onCompareTargetLocaleChange,
  viewport: controlledViewport,
  defaultViewport = 'desktop',
  onViewportChange,
  mode: controlledMode,
  defaultMode = 'single',
  onModeChange,
  valueByLocale,
  facts,
  utcToday,
}: I18nViewportPreviewProps) {
  const copy = getEditorBlockPropsMessages(locale)
  const baseId = useId()

  const [internalViewport, setInternalViewport] = useState<PreviewViewportSize>(defaultViewport)
  const [internalMode, setInternalMode] = useState<PreviewCompareMode>(defaultMode)
  const [internalPreviewLocale, setInternalPreviewLocale] = useState<SiteLocale>(siteLocales[0] ?? sourceLocale)

  const fallbackCompareTarget = useMemo(() => siteLocales.find((loc) => loc !== sourceLocale) ?? siteLocales[0] ?? sourceLocale, [siteLocales, sourceLocale])
  const [internalCompareLocale, setInternalCompareLocale] = useState<SiteLocale>(fallbackCompareTarget)

  const activeViewport = controlledViewport ?? internalViewport
  const activeMode = controlledMode ?? internalMode
  const activePreviewLocale = controlledPreviewLocale ?? internalPreviewLocale
  const activeCompareLocale = controlledCompareLocale ?? internalCompareLocale

  const viewportRefs = useRef<Array<HTMLButtonElement | null>>([])
  const modeRefs = useRef<Array<HTMLButtonElement | null>>([])
  const localeRefs = useRef<Array<HTMLButtonElement | null>>([])

  const factsById = useMemo(() => {
    const map = new Map<string, EditorFactLedgerEntry>()
    for (const item of facts) map.set(item.id, item)
    return map
  }, [facts])

  const selectableLocales = useMemo(() => {
    if (activeMode === 'single') return siteLocales
    const targets = siteLocales.filter((loc) => loc !== sourceLocale)
    return targets.length > 0 ? targets : siteLocales
  }, [activeMode, siteLocales, sourceLocale])

  const setViewport = (next: PreviewViewportSize): void => {
    setInternalViewport(next)
    onViewportChange?.(next)
  }

  const setMode = (next: PreviewCompareMode): void => {
    setInternalMode(next)
    onModeChange?.(next)
  }

  const setTargetLocale = (next: SiteLocale): void => {
    if (activeMode === 'single') {
      setInternalPreviewLocale(next)
      onPreviewLocaleChange?.(next)
    } else {
      setInternalCompareLocale(next)
      onCompareTargetLocaleChange?.(next)
    }
  }

  function handleRovingKeyDown<T extends string>(
    e: KeyboardEvent<HTMLButtonElement>,
    items: readonly T[],
    index: number,
    refs: Array<HTMLButtonElement | null>,
    onSelect: (value: T) => void,
  ): void {
    if (items.length === 0) return
    let nextIndex: number | null = null
    if (e.key === 'ArrowRight') nextIndex = (index + 1) % items.length
    else if (e.key === 'ArrowLeft') nextIndex = (index - 1 + items.length) % items.length
    else if (e.key === 'Home') nextIndex = 0
    else if (e.key === 'End') nextIndex = items.length - 1
    if (nextIndex === null) return
    e.preventDefault()
    const nextItem = items[nextIndex]
    if (!nextItem) return
    onSelect(nextItem)
    refs[nextIndex]?.focus()
  }

  const renderPreviewPane = (paneRole: 'single' | 'source' | 'target', paneLocale: SiteLocale) => {
    const rtl = isRtl(paneLocale)
    const dir = rtl ? 'rtl' : 'ltr'
    const localeProps = valueByLocale[paneLocale]
    const paneTag = paneRole === 'source' ? copy.preview.sourcePaneTag : paneRole === 'target' ? copy.preview.targetPaneTag : copy.preview.singlePaneTag

    return (
      <article
        key={`${paneRole}-${paneLocale}`}
        data-preview-pane={paneRole}
        data-preview-locale={paneLocale}
        dir={dir}
        lang={paneLocale}
        className="flex min-w-0 flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-start shadow-[var(--shadow-card)]"
      >
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-0.5 type-caption text-ink-muted">
              {paneTag}
            </span>
            <h3 className="type-h3 text-ink">{getLocalizedSiteLocaleName(paneLocale, locale)}</h3>
          </div>
          <span
            data-preview-direction={dir}
            className={cn(
              'inline-flex items-center rounded-[var(--radius-pill)] border px-2.5 py-0.5 type-caption',
              rtl ? 'border-info/30 bg-info-soft text-info' : 'border-line bg-surface-muted text-ink-subtle',
            )}
          >
            {rtl ? copy.preview.rtlBadge : copy.preview.ltrBadge}
          </span>
        </header>

        <div className="flex flex-col gap-3">
          {schema.fields.map((field) => {
            const resolved = resolveBlockFieldPreview({
              field,
              localeProps,
              targetLocale: paneLocale,
              factsById,
              utcToday,
            })

            return (
              <div key={field.key} data-preview-field={field.key} className="flex flex-col gap-1 border-s-2 border-line ps-3 text-start">
                <span className="type-caption text-ink-muted">{field.label[locale]}</span>

                {resolved.status === 'ready' ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <p className={cn(field.key === 'headline' ? 'type-h3 text-ink' : 'type-body text-ink')}>{resolved.text}</p>
                    {resolved.source === 'fact' ? (
                      <span
                        data-preview-fact-resolved={field.key}
                        className="inline-flex items-center rounded-[var(--radius-pill)] border border-ok/30 bg-ok-soft px-2 py-0.5 type-caption text-ok"
                      >
                        {copy.preview.verifiedFactBadge}
                      </span>
                    ) : null}
                  </div>
                ) : resolved.status === 'missing_translation' ? (
                  <div>
                    <span
                      data-preview-missing-translation={field.key}
                      className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-warn-soft px-2.5 py-0.5 type-caption text-warn"
                    >
                      {copy.preview.missingTranslationBadge}
                    </span>
                  </div>
                ) : resolved.status === 'expired_fact' ? (
                  <div>
                    <span
                      data-preview-fact-expired={field.key}
                      className="inline-flex items-center rounded-[var(--radius-pill)] border border-danger/30 bg-danger-soft px-2.5 py-0.5 type-caption text-danger"
                    >
                      {copy.preview.expiredFactBadge}
                    </span>
                  </div>
                ) : resolved.status === 'claim_blocked' ? (
                  <div>
                    <span
                      data-preview-claim-blocked={field.key}
                      className="inline-flex items-center rounded-[var(--radius-pill)] border border-danger/30 bg-danger-soft px-2.5 py-0.5 type-caption text-danger"
                    >
                      {copy.preview.claimBlockedBadge}
                    </span>
                  </div>
                ) : (
                  <div>
                    <span
                      data-preview-fact-unconfirmed={field.key}
                      className="inline-flex items-center rounded-[var(--radius-pill)] border border-warn/30 bg-warn-soft px-2.5 py-0.5 type-caption text-warn"
                    >
                      {copy.preview.unconfirmedFactBadge}
                    </span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </article>
    )
  }

  const viewportWidthPx = VIEWPORT_WIDTH_MAP[activeViewport]
  const activeSelectableLocale = activeMode === 'single' ? activePreviewLocale : activeCompareLocale

  return (
    <section
      data-i18n-viewport-preview
      aria-labelledby={`${baseId}-preview-heading`}
      className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={`${baseId}-preview-heading`} className="type-h2 text-ink">
          {copy.preview.heading}
        </h2>

        <div className="flex flex-wrap items-center gap-3">
          {/* 桌面 1440 / 移动 390 视口切换器 */}
          <div
            role="tablist"
            data-viewport-tablist
            aria-label={copy.preview.viewportTabsLabel}
            className="inline-flex items-center gap-1 border-b border-line pb-1"
          >
            {VIEWPORT_ORDER.map((vp, idx) => {
              const selected = vp === activeViewport
              return (
                <button
                  key={vp}
                  ref={(el) => {
                    viewportRefs.current[idx] = el
                  }}
                  type="button"
                  role="tab"
                  data-viewport-tab={vp}
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setViewport(vp)}
                  onKeyDown={(e) => handleRovingKeyDown(e, VIEWPORT_ORDER, idx, viewportRefs.current, setViewport)}
                  className={cn(
                    'ui-interactive inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-t-[var(--radius-control)] border-b-2 px-3.5 py-2 type-body-strong whitespace-nowrap',
                    selected ? 'border-brand bg-brand-soft text-brand' : 'border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink',
                  )}
                >
                  {vp === 'desktop' ? copy.preview.viewportDesktop : copy.preview.viewportMobile}
                </button>
              )
            })}
          </div>

          {/* 单语预览 / 双语并排对比模式切换器 */}
          <div
            role="tablist"
            data-preview-mode-tablist
            aria-label={copy.preview.modeTabsLabel}
            className="inline-flex items-center gap-1 border-b border-line pb-1"
          >
            {MODE_ORDER.map((m, idx) => {
              const selected = m === activeMode
              return (
                <button
                  key={m}
                  ref={(el) => {
                    modeRefs.current[idx] = el
                  }}
                  type="button"
                  role="tab"
                  data-preview-mode-tab={m}
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setMode(m)}
                  onKeyDown={(e) => handleRovingKeyDown(e, MODE_ORDER, idx, modeRefs.current, setMode)}
                  className={cn(
                    'ui-interactive inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-t-[var(--radius-control)] border-b-2 px-3.5 py-2 type-body-strong whitespace-nowrap',
                    selected ? 'border-brand bg-brand-soft text-brand' : 'border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink',
                  )}
                >
                  {m === 'single' ? copy.preview.modeSingle : copy.preview.modeCompare}
                </button>
              )
            })}
          </div>
        </div>
      </div>

      {/* 目标预览语种切换 Tablist */}
      <div
        role="tablist"
        data-preview-locale-tablist
        aria-label={copy.preview.localeTabsLabel}
        className="flex w-full min-w-0 items-center gap-1 overflow-x-auto border-b border-line pb-1"
      >
        {selectableLocales.map((loc, idx) => {
          const selected = loc === activeSelectableLocale
          return (
            <button
              key={loc}
              ref={(el) => {
                localeRefs.current[idx] = el
              }}
              type="button"
              role="tab"
              data-preview-locale-tab={loc}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setTargetLocale(loc)}
              onKeyDown={(e) => handleRovingKeyDown(e, selectableLocales, idx, localeRefs.current, setTargetLocale)}
              className={cn(
                'ui-interactive inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-t-[var(--radius-control)] border-b-2 px-3.5 py-2 type-body-strong whitespace-nowrap',
                selected ? 'border-brand bg-brand-soft text-brand' : 'border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink',
              )}
            >
              {getLocalizedSiteLocaleName(loc, locale)}
            </button>
          )
        })}
      </div>

      {/* 响应式视口画布容器（Desktop 1440px / Mobile 390px） */}
      <div
        data-preview-stage
        data-preview-viewport={activeViewport}
        data-viewport-width={String(viewportWidthPx)}
        style={{ maxWidth: `${viewportWidthPx}px` }}
        className={cn(
          'mx-auto w-full min-w-0',
          activeMode === 'compare' && activeViewport === 'desktop' ? 'grid grid-cols-1 gap-4 lg:grid-cols-2' : 'flex flex-col gap-4',
        )}
      >
        {activeMode === 'single' ? (
          renderPreviewPane('single', activePreviewLocale)
        ) : (
          <>
            {renderPreviewPane('source', sourceLocale)}
            {renderPreviewPane('target', activeCompareLocale)}
          </>
        )}
      </div>
    </section>
  )
}
