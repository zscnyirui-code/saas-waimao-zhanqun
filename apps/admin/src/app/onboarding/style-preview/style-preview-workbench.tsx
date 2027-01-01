'use client'

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { DraftGenerationPanel } from './draft-generation-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { type OwnPreviewContent, StyleLayoutStage } from './style-layout-stage'
import {
  type ContextLoadPhase,
  classifyGenerateDraftResponse,
  type DraftGenerationPhase,
  evaluateWatermarkState,
  type GenerateErrorKind,
  type PreviewViewportKey,
  parseMerchantFactsContext,
  parseOnboardingMarketsContext,
  parseReleasesContext,
  offeredStyleProfiles,
  STYLE_PREVIEW_PAGE_KEYS,
  type StylePreviewFactsContext,
  type StylePreviewMarketsContext,
  type StylePreviewPageKey,
  type StylePreviewReleasesContext,
  type StyleSchemeKey,
} from './style-preview-model'
import { StyleSchemeSelector } from './style-scheme-selector'
import { StyleZoomDialog } from './style-zoom-dialog'

export interface OnboardingStylePreviewWorkbenchProps {
  readonly locale: 'zh-CN' | 'en'
  /** null: a demo design is saved, so no style is shown as chosen until one is pressed */
  readonly initialScheme: StyleSchemeKey | null
  /** the workspace's trade as the server reads it; the onboarding session has none until step 1 is confirmed */
  readonly industryCode?: string | null
  readonly initialViewport: PreviewViewportKey
  readonly ownContent?: OwnPreviewContent | null
}

export function OnboardingStylePreviewWorkbench({ locale, initialScheme, initialViewport, ownContent, industryCode }: OnboardingStylePreviewWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const [selectedScheme, setSelectedScheme] = useState<StyleSchemeKey | null>(initialScheme)
  const [viewport, setViewport] = useState<PreviewViewportKey>(initialViewport)
  const [watermarkOverlayVisible, setWatermarkOverlayVisible] = useState(true)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [liveMessage, setLiveMessage] = useState('')

  const [contextPhase, setContextPhase] = useState<ContextLoadPhase>('loading')
  const [marketsCtx, setMarketsCtx] = useState<StylePreviewMarketsContext | null>(null)
  const [factsCtx, setFactsCtx] = useState<StylePreviewFactsContext | null>(null)
  const [releasesCtx, setReleasesCtx] = useState<StylePreviewReleasesContext | null>(null)

  const [generationPhase, setGenerationPhase] = useState<DraftGenerationPhase>('idle')
  const [generateErrorKind, setGenerateErrorKind] = useState<GenerateErrorKind | null>(null)
  const [draftShortRef, setDraftShortRef] = useState<string | null>(null)
  const [generatedPages, setGeneratedPages] = useState<readonly StylePreviewPageKey[]>(STYLE_PREVIEW_PAGE_KEYS)

  const zoomTriggerRef = useRef<HTMLButtonElement | null>(null)
  const contextAbortRef = useRef<AbortController | null>(null)
  const generateAbortRef = useRef<AbortController | null>(null)
  const contextSeqRef = useRef(0)
  const generateSeqRef = useRef(0)

  const loadWorkspaceContext = useCallback(async () => {
    contextAbortRef.current?.abort()
    const controller = new AbortController()
    contextAbortRef.current = controller
    const seq = ++contextSeqRef.current
    setContextPhase('loading')

    try {
      const [marketsRes, factsRes, releasesRes] = await Promise.all([
        fetch('/api/onboarding/markets', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch('/api/merchant/facts', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
        fetch('/api/releases', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal: controller.signal,
        }),
      ])

      if (controller.signal.aborted || seq !== contextSeqRef.current) return
      if (!marketsRes.ok || !factsRes.ok || !releasesRes.ok) {
        setContextPhase('error')
        return
      }

      const [marketsJson, factsJson, releasesJson] = await Promise.all([
        marketsRes.json().catch(() => null),
        factsRes.json().catch(() => null),
        releasesRes.json().catch(() => null),
      ])
      if (controller.signal.aborted || seq !== contextSeqRef.current) return

      const parsedMarkets = parseOnboardingMarketsContext(marketsJson)
      const parsedFacts = parseMerchantFactsContext(factsJson)
      const parsedReleases = parseReleasesContext(releasesJson)
      if (!parsedMarkets || !parsedFacts || !parsedReleases) {
        setContextPhase('error')
        return
      }

      setMarketsCtx(parsedMarkets)
      setFactsCtx(parsedFacts)
      setReleasesCtx(parsedReleases)
      setContextPhase('ready')
    } catch {
      if (!controller.signal.aborted && seq === contextSeqRef.current) {
        setContextPhase('error')
      }
    }
  }, [])

  useEffect(() => {
    void loadWorkspaceContext()
    return () => {
      contextAbortRef.current?.abort()
      generateAbortRef.current?.abort()
    }
  }, [loadWorkspaceContext])

  const trade = industryCode ?? marketsCtx?.industryCode ?? null
  const profiles = useMemo(() => offeredStyleProfiles(trade), [trade])
  const activeProfile = useMemo(
    () => profiles.find((p) => p.scheme === selectedScheme) ?? (profiles[0] as (typeof profiles)[number]),
    [profiles, selectedScheme],
  )

  const watermarkState = useMemo(
    () =>
      evaluateWatermarkState({
        hasLiveRelease: releasesCtx?.hasLiveRelease ?? false,
        firstFundCompleted: releasesCtx?.hasLiveRelease ?? false,
        watermarkOverlayToggle: watermarkOverlayVisible,
        confirmedFactsCount: contextPhase === 'ready' ? (factsCtx?.confirmedCount ?? 0) : null,
      }),
    [contextPhase, factsCtx?.confirmedCount, releasesCtx?.hasLiveRelease, watermarkOverlayVisible],
  )

  function handleSelectScheme(nextScheme: StyleSchemeKey) {
    setSelectedScheme(nextScheme)
    const schemeCopy = copy.selector.schemes[nextScheme]
    setLiveMessage(`${copy.liveAnnouncements.schemeChanged}${schemeCopy.codeLabel} ${schemeCopy.title}`)
  }

  function handleSelectViewport(nextViewport: PreviewViewportKey) {
    setViewport(nextViewport)
    setLiveMessage(nextViewport === 'mobile' ? copy.liveAnnouncements.viewportMobile : copy.liveAnnouncements.viewportDesktop)
  }

  function handleToggleWatermark(nextVisible: boolean) {
    setWatermarkOverlayVisible(nextVisible)
    setLiveMessage(nextVisible ? copy.liveAnnouncements.watermarkEnabled : copy.liveAnnouncements.watermarkDisabled)
  }

  async function handleGenerateDraft() {
    if (generationPhase === 'generating') return
    generateAbortRef.current?.abort()
    const controller = new AbortController()
    generateAbortRef.current = controller
    const seq = ++generateSeqRef.current

    setGenerationPhase('generating')
    setGenerateErrorKind(null)

    try {
      const res = await fetch('/api/onboarding/generate', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheme: activeProfile.scheme,
          theme: activeProfile.themeSlug,
          builtinThemeId: activeProfile.builtinThemeId,
          locale,
        }),
        signal: controller.signal,
      })

      if (controller.signal.aborted || seq !== generateSeqRef.current) return
      const json = await res.json().catch(() => null)
      if (controller.signal.aborted || seq !== generateSeqRef.current) return

      const classified = classifyGenerateDraftResponse(res.status, json)
      // the draft was made in this style, so it is now the chosen one
      if (classified.outcome === 'ai_ready' || classified.outcome === 'template_fallback') setSelectedScheme(activeProfile.scheme)
      if (classified.outcome === 'ai_ready') {
        setDraftShortRef(classified.draftRef)
        setGeneratedPages(classified.pages)
        setGenerateErrorKind(null)
        setGenerationPhase('ai_ready')
        return
      }
      if (classified.outcome === 'template_fallback') {
        setDraftShortRef(classified.draftRef)
        setGeneratedPages(classified.pages)
        setGenerateErrorKind(null)
        setGenerationPhase('template_fallback')
        return
      }
      setGenerateErrorKind(classified.errorKind)
      setGenerationPhase('error')
    } catch {
      if (!controller.signal.aborted && seq === generateSeqRef.current) {
        setGenerateErrorKind('server_failed')
        setGenerationPhase('error')
      }
    }
  }

  const confirmedFacts = contextPhase === 'ready' ? (factsCtx?.confirmedItems ?? []) : []

  return (
    <div data-onboarding-style-preview-root="" data-context-phase={contextPhase} className="mt-5 min-w-0 max-w-6xl space-y-5">
      <p role="status" data-style-live-region="" className="sr-only">
        {liveMessage}
      </p>

      {contextPhase === 'error' ? (
        <div
          role="alert"
          data-style-context-error=""
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-4 shadow-[var(--shadow-card)]"
        >
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold text-danger">{copy.contextAlert.title}</p>
            <p className="text-xs leading-relaxed text-ink-muted">{copy.contextAlert.description}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-style-action="retry-context"
            onClick={() => void loadWorkspaceContext()}
            className="ui-press-outline min-h-11 shrink-0"
          >
            {copy.contextAlert.retryAction}
          </Button>
        </div>
      ) : null}

      <StyleSchemeSelector
        copy={copy}
        profiles={profiles}
        selectedScheme={selectedScheme === null ? null : activeProfile.scheme}
        viewport={viewport}
        watermarkOverlayVisible={watermarkOverlayVisible}
        onSelectScheme={handleSelectScheme}
        onSelectViewport={handleSelectViewport}
        onToggleWatermark={handleToggleWatermark}
      />

      <StyleLayoutStage
        copy={copy}
        contextPhase={contextPhase}
        activeProfile={activeProfile}
        industryCode={trade}
        targetMarkets={marketsCtx?.targetMarkets ?? []}
        siteLocales={marketsCtx?.siteLocales ?? []}
        viewport={viewport}
        watermarkState={watermarkState}
        confirmedCount={contextPhase === 'ready' ? (factsCtx?.confirmedCount ?? null) : null}
        confirmedFacts={confirmedFacts}
        ownContent={ownContent}
        zoomTriggerRef={zoomTriggerRef}
        onOpenZoom={() => setZoomOpen(true)}
      />

      <DraftGenerationPanel
        copy={copy}
        generationPhase={generationPhase}
        generateErrorKind={generateErrorKind}
        draftShortRef={draftShortRef}
        generatedPages={generatedPages}
        existingDraftPageCount={contextPhase === 'ready' ? (releasesCtx?.draftPageCount ?? null) : null}
        onGenerateDraft={() => void handleGenerateDraft()}
      />

      <footer
        data-style-footer-nav=""
        className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/onboarding/fact-review" data-style-footer-link="fact-review">
              {copy.nav.backToFactReview}
            </Link>
          </Button>
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link
              href={selectedScheme === null ? '/onboarding/plan-estimate' : `/onboarding/plan-estimate?theme=${activeProfile.themeSlug}`}
              data-style-footer-link="plan-estimate"
            >
              {copy.nav.backToPlanEstimate}
            </Link>
          </Button>
        </div>

        <Button asChild variant="default" className="ui-press-primary min-h-11">
          <Link href="/onboarding/preflight" data-style-footer-link="preflight">
            {copy.nav.continueToPreflight}
          </Link>
        </Button>
      </footer>

      <StyleZoomDialog
        open={zoomOpen}
        onOpenChange={setZoomOpen}
        returnFocusRef={zoomTriggerRef}
        copy={copy}
        profiles={profiles}
        activeProfile={activeProfile}
        viewport={viewport}
        watermarkState={watermarkState}
        confirmedFacts={confirmedFacts}
        ownContent={ownContent}
        onSelectScheme={handleSelectScheme}
        onSelectViewport={handleSelectViewport}
      />
    </div>
  )
}
