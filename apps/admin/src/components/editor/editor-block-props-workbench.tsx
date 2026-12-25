'use client'

// 编辑器区块属性面板、$fact 强制绑定与多语双视口实时预览一体化工作台：
// 将 BlockPropsPanel 与 I18nViewportPreview 闭合串联，支持独立挂载于可视化编辑器侧栏或抽屉。
import type { SiteLocale } from '@platform/core'
import { useState } from 'react'
import { BlockPropsPanel } from './block-props-panel'
import type { AdminUiLocale, EditorBlockSchema, EditorFactLedgerEntry, LocalizedBlockPropsMap } from './fact-guard'
import { I18nViewportPreview, type PreviewCompareMode, type PreviewViewportSize } from './i18n-viewport-preview'

export interface EditorBlockPropsWorkbenchProps {
  readonly locale: AdminUiLocale
  readonly schema: EditorBlockSchema
  readonly siteLocales: readonly SiteLocale[]
  readonly sourceLocale?: SiteLocale
  readonly initialContentLocale?: SiteLocale
  readonly initialValueByLocale: LocalizedBlockPropsMap
  readonly facts: readonly EditorFactLedgerEntry[]
  readonly utcToday: string
  readonly initialViewport?: PreviewViewportSize
  readonly initialPreviewMode?: PreviewCompareMode
  readonly initialCompareTargetLocale?: SiteLocale
  readonly onChangeValueByLocale?: (next: LocalizedBlockPropsMap) => void
  readonly onSaveBlockProps?: (cleanValueByLocale: LocalizedBlockPropsMap) => void
  /** When given, the values live with the caller (the editor draft) instead of inside the workbench. */
  readonly valueByLocale?: LocalizedBlockPropsMap
  readonly factReviewHref?: string
}

export function EditorBlockPropsWorkbench({
  locale,
  schema,
  siteLocales,
  sourceLocale,
  initialContentLocale,
  initialValueByLocale,
  facts,
  utcToday,
  initialViewport = 'desktop',
  initialPreviewMode = 'single',
  initialCompareTargetLocale,
  onChangeValueByLocale,
  onSaveBlockProps,
  valueByLocale: controlledValue,
  factReviewHref = '/facts',
}: EditorBlockPropsWorkbenchProps) {
  const resolvedSourceLocale: SiteLocale = sourceLocale ?? siteLocales[0] ?? 'en'
  const resolvedInitialContentLocale: SiteLocale = initialContentLocale ?? resolvedSourceLocale
  const resolvedInitialCompareTarget: SiteLocale = initialCompareTargetLocale ?? siteLocales.find((loc) => loc !== resolvedSourceLocale) ?? resolvedSourceLocale

  const [ownValue, setOwnValue] = useState<LocalizedBlockPropsMap>(() => structuredClone(initialValueByLocale))
  const [activeContentLocale, setActiveContentLocale] = useState<SiteLocale>(resolvedInitialContentLocale)
  const [previewLocale, setPreviewLocale] = useState<SiteLocale>(resolvedInitialContentLocale)
  const [compareTargetLocale, setCompareTargetLocale] = useState<SiteLocale>(resolvedInitialCompareTarget)
  const [viewport, setViewport] = useState<PreviewViewportSize>(initialViewport)
  const [previewMode, setPreviewMode] = useState<PreviewCompareMode>(initialPreviewMode)

  const valueByLocale = controlledValue ?? ownValue
  const handleContentLocaleChange = (nextLocale: SiteLocale): void => {
    setActiveContentLocale(nextLocale)
    setPreviewLocale(nextLocale)
    if (nextLocale !== resolvedSourceLocale) {
      setCompareTargetLocale(nextLocale)
    }
  }

  const handleValueChange = (next: LocalizedBlockPropsMap): void => {
    setOwnValue(next)
    onChangeValueByLocale?.(next)
  }

  return (
    <div data-editor-block-props-workbench className="grid min-w-0 grid-cols-1 gap-4 xl:grid-cols-2">
      <BlockPropsPanel
        locale={locale}
        schema={schema}
        siteLocales={siteLocales}
        activeContentLocale={activeContentLocale}
        onActiveContentLocaleChange={handleContentLocaleChange}
        valueByLocale={valueByLocale}
        onChangeValueByLocale={handleValueChange}
        facts={facts}
        utcToday={utcToday}
        onSaveBlockProps={onSaveBlockProps}
        factReviewHref={factReviewHref}
      />

      <I18nViewportPreview
        locale={locale}
        schema={schema}
        siteLocales={siteLocales}
        sourceLocale={resolvedSourceLocale}
        previewLocale={previewLocale}
        onPreviewLocaleChange={setPreviewLocale}
        compareTargetLocale={compareTargetLocale}
        onCompareTargetLocaleChange={setCompareTargetLocale}
        viewport={viewport}
        onViewportChange={setViewport}
        mode={previewMode}
        onModeChange={setPreviewMode}
        valueByLocale={valueByLocale}
        facts={facts}
        utcToday={utcToday}
      />
    </div>
  )
}
