'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:4]：L09（53:119）→ L04（13:112）→ L12（53:207）→ L10（53:141）→ L05（13:170）→ L11（53:168）。
// 复用 Stepper / StepperItem / UploadDropzone / Button，全部交互按钮 >= 44px（min-h-11），双视口 1440px / 390px 零横向溢出。
import Link from 'next/link'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Stepper, StepperItem, type StepperItemState } from '@/components/ui/stepper'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { OnboardingIndustryConfirm } from './onboarding-industry-confirm'
import { OnboardingMarketsConfirm } from './onboarding-markets-confirm'
import { OnboardingStep1Provider } from './onboarding-step1-context'
import { ParseProgressDisclosure } from './parse-progress'
import { resolveStyleSchemeProfiles } from './style-preview/style-preview-model'

type StepKey = 'industry' | 'upload' | 'capture' | 'theme' | 'generate' | 'launch'
type IndustryKey = 'lighting' | 'appliances'
type BusinessModelKey = 'oem' | 'hybrid' | 'brand'
type ThemeKey = 'technical' | 'architectural' | 'catalog'

const STEP_ORDER: readonly StepKey[] = ['industry', 'upload', 'capture', 'theme', 'generate', 'launch']
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i
// long subroute labels wrap instead of overflowing a 390 px screen
const SUBROUTE_BUTTON = 'h-auto min-h-11 max-w-full whitespace-normal py-2 text-center'
// mirrors MAX_SOURCE_BYTES in server/onboarding-sources
const MAX_FILE_BYTES = 7 * 1024 * 1024

type SaveState = 'saving' | 'stored' | 'failed'
type SaveFailure = 'login' | 'forbidden' | 'rejected' | 'failed'
type QueuedFile = { id: string; name: string; state: SaveState; failure?: SaveFailure | 'tooLarge' }

/** POSTs one request and says how it failed, or null when the server accepted it. */
async function save(path: string, body: unknown): Promise<SaveFailure | null> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      mode: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.status === 201) return null
    if (res.status === 401) return 'login'
    if (res.status === 403) return 'forbidden'
    return res.status === 400 || res.status === 422 ? 'rejected' : 'failed'
  } catch {
    return 'failed'
  }
}

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 32_768) binary += String.fromCharCode(...bytes.subarray(i, i + 32_768))
  return btoa(binary)
}

export function OnboardingWizard({
  locale,
  directory,
  progress,
  savedIndustry,
  savedFiles,
  savedDraft,
}: {
  locale: string
  directory?: ReactNode
  progress?: ReactNode
  savedIndustry?: string | null
  savedFiles?: ReadonlyArray<{ id: string; name: string }>
  savedDraft?: { themeId: string; complete: boolean } | null
}) {
  const copy = locale === 'en' ? en : zhCN
  const uiLanguage: 'en' | 'zh-CN' = locale === 'en' ? 'en' : 'zh-CN'
  const [stepIndex, setStepIndex] = useState(0)
  const currentStep = STEP_ORDER[stepIndex] ?? 'industry'

  const stepHeadingRef = useRef<HTMLHeadingElement>(null)
  const previousStep = useRef(currentStep)

  // 只在新步骤已挂载时定位标题；首次渲染和同一步的校验不移动焦点。
  useLayoutEffect(() => {
    if (previousStep.current === currentStep) return
    previousStep.current = currentStep
    stepHeadingRef.current?.focus()
  }, [currentStep])

  const firstLocaleRef = useRef<HTMLInputElement>(null)
  const sourceUrlRef = useRef<HTMLInputElement>(null)
  const [focusRequest, setFocusRequest] = useState<{ field: 'locale' | 'url' } | null>(null)

  // 只响应明确的下一步操作，等错误说明挂载后再定位；同一错误再次提交也能定位。
  useLayoutEffect(() => {
    if (!focusRequest) return
    const target = focusRequest.field === 'locale' ? firstLocaleRef : sourceUrlRef
    target.current?.focus()
  }, [focusRequest])

  // L09 state
  const [industry, setIndustry] = useState<IndustryKey>('lighting')
  const [businessModel, setBusinessModel] = useState<BusinessModelKey>('oem')
  const [selectedLocales, setSelectedLocales] = useState<string[]>(['en', 'zhCN'])
  const [selectedMarkets, setSelectedMarkets] = useState<string[]>(['eu', 'na'])
  const [selectedSources, setSelectedSources] = useState<string[]>(['oldSite', 'spreadsheet'])
  const [useSampleWatermark, setUseSampleWatermark] = useState(false)
  const [localeError, setLocaleError] = useState<string | null>(null)

  // L04 state
  const [queuedFiles, setQueuedFiles] = useState<QueuedFile[]>(() => (savedFiles ?? []).map((f) => ({ ...f, state: 'stored' })))
  const nextFileId = useRef(0)
  const [sourceUrl, setSourceUrl] = useState('')
  const [urlSave, setUrlSave] = useState<{ state: SaveState; failure?: SaveFailure } | null>(null)
  const [urlError, setUrlError] = useState<string | null>(null)

  // L12 state
  const captureInputRef = useRef<HTMLInputElement>(null)
  const [capturedPhotos, setCapturedPhotos] = useState<string[]>([])
  const [evidenceAttached, setEvidenceAttached] = useState(false)
  const [factDecision, setFactDecision] = useState<'none' | 'confirmed' | 'skipped'>('none')

  // L10 state
  const [selectedTheme, setSelectedTheme] = useState<ThemeKey>(
    () =>
      [savedIndustry, 'lighting'].flatMap((code) => resolveStyleSchemeProfiles(code)).find((p) => p.builtinThemeId === savedDraft?.themeId)?.themeSlug ??
      'technical',
  )

  // L05 state
  const [industryCode, setIndustryCode] = useState(savedIndustry ?? null)
  const [draft, setDraft] = useState<{ state: SaveState; failure?: SaveFailure } | null>(savedDraft?.complete ? { state: 'stored' } : null)
  const draftGenerated = draft?.state === 'stored'

  // L11 state
  const [notifyMobile, setNotifyMobile] = useState(false)

  // 按需真库同步状态（严格仅在用户点击同步按钮时触发，挂载与上/下一步保持 0 请求）
  const [liveFactsSummary, setLiveFactsSummary] = useState<{ confirmed: number; draft: number } | null>(null)
  const [liveFactsError, setLiveFactsError] = useState<string | null>(null)
  const [liveReleasesCount, setLiveReleasesCount] = useState<number | null>(null)
  const [liveReleasesError, setLiveReleasesError] = useState<string | null>(null)

  async function handleSyncLiveFacts() {
    setLiveFactsError(null)
    try {
      const res = await fetch('/api/merchant/facts', {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) {
        setLiveFactsSummary(null)
        setLiveFactsError(copy.liveSync.factsError)
        return
      }
      const payload = (await res.json()) as { items?: ReadonlyArray<{ status?: string }>; facts?: ReadonlyArray<{ status?: string }> }
      const rows = Array.isArray(payload.items) ? payload.items : Array.isArray(payload.facts) ? payload.facts : []
      let confirmed = 0
      let draft = 0
      for (const row of rows) {
        if (row?.status === 'CONFIRMED') confirmed += 1
        else draft += 1
      }
      setLiveFactsSummary({ confirmed, draft })
    } catch {
      setLiveFactsSummary(null)
      setLiveFactsError(copy.liveSync.factsError)
    }
  }

  async function handleSyncLiveReleases() {
    setLiveReleasesError(null)
    try {
      const res = await fetch('/api/releases', {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })
      if (!res.ok) {
        setLiveReleasesCount(null)
        setLiveReleasesError(copy.liveSync.releasesError)
        return
      }
      const payload = (await res.json()) as { releases?: readonly unknown[]; items?: readonly unknown[] }
      const list = Array.isArray(payload.releases) ? payload.releases : Array.isArray(payload.items) ? payload.items : []
      setLiveReleasesCount(list.length)
    } catch {
      setLiveReleasesCount(null)
      setLiveReleasesError(copy.liveSync.releasesError)
    }
  }

  async function uploadFiles(files: FileList) {
    const queued = Array.from(files).map((file) => {
      nextFileId.current += 1
      return { file, id: `file-${nextFileId.current}` }
    })
    setQueuedFiles((prev) => [...prev, ...queued.map(({ file, id }) => ({ id, name: file.name, state: 'saving' as const }))])
    const settle = (id: string, failure: QueuedFile['failure'] | null) =>
      setQueuedFiles((prev) => prev.map((f) => (f.id === id ? { ...f, state: failure ? 'failed' : 'stored', failure: failure ?? undefined } : f)))
    for (const { file, id } of queued) {
      if (file.size > MAX_FILE_BYTES) {
        settle(id, 'tooLarge')
        continue
      }
      try {
        settle(
          id,
          await save('/api/onboarding/sources', {
            kind: 'file',
            fileName: file.name,
            fileSizeBytes: file.size,
            mimeType: file.type || 'application/octet-stream',
            contentBase64: await toBase64(file),
          }),
        )
      } catch {
        settle(id, 'failed')
      }
    }
  }

  async function saveSourceUrl() {
    const url = sourceUrl.trim()
    if (!URL_RE.test(url)) {
      setUrlError(copy.l04.urlError)
      setFocusRequest({ field: 'url' })
      return
    }
    setUrlSave({ state: 'saving' })
    const failure = await save('/api/onboarding/sources', { kind: 'website_url', url })
    setUrlSave(failure ? { state: 'failed', failure } : { state: 'stored' })
  }

  async function startDraft() {
    setDraft({ state: 'saving' })
    const profile = resolveStyleSchemeProfiles(industryCode).find((p) => p.themeSlug === selectedTheme)
    if (!profile) return setDraft({ state: 'failed', failure: 'failed' })
    const failure = await save('/api/onboarding/generate', {
      scheme: profile.scheme,
      theme: profile.themeSlug,
      builtinThemeId: profile.builtinThemeId,
      locale: uiLanguage,
    })
    setDraft(failure ? { state: 'failed', failure } : { state: 'stored' })
  }

  function toggleItem(list: string[], value: string): string[] {
    return list.includes(value) ? list.filter((item) => item !== value) : [...list, value]
  }

  function stepState(idx: number): StepperItemState {
    if (idx < stepIndex) return 'done'
    if (idx === stepIndex) {
      if ((currentStep === 'industry' && localeError) || (currentStep === 'upload' && urlError)) return 'error'
      return 'current'
    }
    return 'upcoming'
  }

  function validateCurrentStep(): boolean {
    if (currentStep === 'industry') {
      if (selectedLocales.length === 0) {
        setLocaleError(copy.l09.localeError)
        return false
      }
      setLocaleError(null)
      return true
    }
    if (currentStep === 'upload') {
      const trimmed = sourceUrl.trim()
      if (trimmed.length > 0 && !URL_RE.test(trimmed)) {
        setUrlError(copy.l04.urlError)
        return false
      }
      setUrlError(null)
      return true
    }
    return true
  }

  function handleNext() {
    if (!validateCurrentStep()) {
      if (currentStep === 'industry') setFocusRequest({ field: 'locale' })
      if (currentStep === 'upload') setFocusRequest({ field: 'url' })
      return
    }
    setStepIndex((prev) => Math.min(STEP_ORDER.length - 1, prev + 1))
  }

  function handlePrev() {
    setStepIndex((prev) => Math.max(0, prev - 1))
  }

  const themeKeys: readonly ThemeKey[] = ['technical', 'architectural', 'catalog']
  const checklistKeys = ['structure', 'products', 'locales', 'seo', 'compliance'] as const
  const launchTaskKeys = ['kyb', 'domain', 'social', 'payment', 'products', 'team'] as const

  return (
    <OnboardingStep1Provider>
      <div data-onboarding-wizard="" className="mx-auto w-full max-w-[1040px] space-y-5">
        <header className="space-y-1">
          <h1 className="sr-only md:not-sr-only type-h1 text-ink">{copy.title}</h1>
          <p className="type-body text-ink-muted">{copy.subtitle}</p>
        </header>

        {/* 移动端紧凑进度条（< md，390px 零裁切）+ 桌面端完整 6 步 Stepper（>= md） */}
        <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <div className="space-y-2 md:hidden" data-onboarding-mobile-progress="">
            <div className="flex items-center justify-between gap-2 text-xs font-medium text-ink">
              <span className="truncate">
                {locale === 'en'
                  ? `Step ${stepIndex + 1} / ${STEP_ORDER.length} · ${copy.steps[currentStep]}`
                  : `第 ${stepIndex + 1} / ${STEP_ORDER.length} 步 · ${copy.steps[currentStep]}`}
              </span>
              <span className="shrink-0 tabular-nums text-ink-muted">{Math.round(((stepIndex + 1) / STEP_ORDER.length) * 100)}%</span>
            </div>
            <progress
              aria-label={copy.stepperLabel}
              value={stepIndex + 1}
              max={STEP_ORDER.length}
              className="h-2 w-full overflow-hidden rounded-full accent-brand"
            />
          </div>
          <div className="hidden md:block">
            <Stepper aria-label={copy.stepperLabel} className="[&>ol]:flex-wrap">
              {STEP_ORDER.map((key, idx) => (
                <StepperItem key={key} step={idx + 1} label={copy.steps[key]} state={stepState(idx)} />
              ))}
            </Stepper>
          </div>
        </div>

        {/* Step 1: L09 行业品类、目标市场与导入源 */}
        {currentStep === 'industry' ? (
          <section
            data-onboarding-step="industry"
            className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <span className="inline-flex rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{copy.l09.badge}</span>
            <h2 ref={stepHeadingRef} tabIndex={-1} className="type-h2 text-ink">
              {copy.l09.title}
            </h2>
            {progress}
            <p data-onboarding-unsaved-notice="" className="text-xs text-ink-muted">
              {copy.l09.unsavedNotice}
            </p>

            <div className="space-y-2">
              <p className="text-sm font-medium text-ink">{copy.l09.industryLabel}</p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {(['lighting', 'appliances'] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={industry === key}
                    onClick={() => setIndustry(key)}
                    className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-left text-sm text-ink hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:font-medium aria-pressed:text-brand"
                  >
                    {copy.l09.industries[key]}
                  </button>
                ))}
              </div>
              {directory}
            </div>

            <div className="space-y-2">
              <p className="text-sm font-medium text-ink">{copy.l09.modelLabel}</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(['oem', 'hybrid', 'brand'] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={businessModel === key}
                    onClick={() => setBusinessModel(key)}
                    className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-sm text-ink hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:font-medium aria-pressed:text-brand"
                  >
                    {copy.l09.models[key]}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <p className="text-sm font-medium text-ink">{copy.l09.localesLabel}</p>
                <div className="space-y-1.5">
                  {(['en', 'zhCN', 'zhTW'] as const).map((key) => (
                    <label
                      key={key}
                      className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line px-3 text-sm text-ink"
                    >
                      <input
                        type="checkbox"
                        ref={key === 'en' ? firstLocaleRef : undefined}
                        checked={selectedLocales.includes(key)}
                        aria-invalid={localeError ? true : undefined}
                        aria-describedby={localeError ? 'onboarding-locales-error' : undefined}
                        onChange={() => {
                          setSelectedLocales((prev) => toggleItem(prev, key))
                          setLocaleError(null)
                        }}
                        className="size-4 accent-brand"
                      />
                      <span>{copy.l09.locales[key]}</span>
                    </label>
                  ))}
                </div>
                {localeError ? (
                  <p id="onboarding-locales-error" role="alert" className="text-xs text-danger">
                    {localeError}
                  </p>
                ) : null}
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium text-ink">{copy.l09.marketsLabel}</p>
                <div className="space-y-1.5">
                  {(['eu', 'na', 'mea'] as const).map((key) => (
                    <label
                      key={key}
                      className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line px-3 text-sm text-ink"
                    >
                      <input
                        type="checkbox"
                        checked={selectedMarkets.includes(key)}
                        onChange={() => setSelectedMarkets((prev) => toggleItem(prev, key))}
                        className="size-4 accent-brand"
                      />
                      <span>{copy.l09.markets[key]}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-2 border-t border-line pt-4">
              <p className="text-sm font-medium text-ink">{copy.l09.sourcesTitle}</p>
              <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                {(['oldSite', 'spreadsheet', 'alibaba', 'amazon', 'social'] as const).map((key) => (
                  <label
                    key={key}
                    className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 text-xs text-ink"
                  >
                    <input
                      type="checkbox"
                      checked={selectedSources.includes(key)}
                      onChange={() => setSelectedSources((prev) => toggleItem(prev, key))}
                      className="size-4 shrink-0 accent-brand"
                    />
                    <span>{copy.l09.sources[key]}</span>
                  </label>
                ))}
              </div>
              <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] bg-brand-soft px-3 py-2 text-xs font-medium text-brand">
                <input
                  type="checkbox"
                  checked={useSampleWatermark}
                  onChange={(e) => setUseSampleWatermark(e.target.checked)}
                  className="size-4 shrink-0 accent-brand"
                />
                <span>{copy.l09.sampleToggle}</span>
              </label>
            </div>

            <OnboardingIndustryConfirm locale={uiLanguage} onContinue={handleNext} onSaved={setIndustryCode} />
            <OnboardingMarketsConfirm locale={uiLanguage} onContinue={handleNext} />
          </section>
        ) : null}

        {/* Step 2: L04 上传资料 */}
        {currentStep === 'upload' ? (
          <section
            data-onboarding-step="upload"
            className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.l04.badge}</span>
            <div className="space-y-1">
              <h2 ref={stepHeadingRef} tabIndex={-1} className="type-h2 text-ink">
                {copy.l04.title}
              </h2>
              <p className="text-sm text-ink-muted">{copy.l04.desc}</p>
            </div>

            <UploadDropzone
              title={copy.l04.dropTitle}
              hint={copy.l04.dropHint}
              accept=".pdf,.xlsx,.xls,.csv,.docx,.jpg,.jpeg,.png"
              multiple
              state={queuedFiles.length > 0 ? 'done' : 'default'}
              onFilesSelected={(files) => void uploadFiles(files)}
            />

            <div className="space-y-1.5">
              <label htmlFor="onboarding-source-url" className="block text-sm font-medium text-ink">
                {copy.l04.urlLabel}
              </label>
              <p id="onboarding-source-url-hint" className="text-xs text-ink-muted">
                {copy.l04.urlHint}
              </p>
              <input
                ref={sourceUrlRef}
                id="onboarding-source-url"
                data-onboarding-field="source-url"
                type="url"
                placeholder={copy.l04.urlPlaceholder}
                value={sourceUrl}
                onChange={(e) => {
                  setSourceUrl(e.target.value)
                  setUrlSave(null)
                  if (urlError) setUrlError(null)
                }}
                onBlur={() => {
                  const trimmed = sourceUrl.trim()
                  setUrlError(trimmed.length > 0 && !URL_RE.test(trimmed) ? copy.l04.urlError : null)
                }}
                aria-invalid={urlError ? 'true' : 'false'}
                aria-describedby={urlError ? 'onboarding-source-url-hint onboarding-source-url-error' : 'onboarding-source-url-hint'}
                className="ui-interactive min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
              />
              {urlError ? (
                <p id="onboarding-source-url-error" data-onboarding-error="source-url" role="alert" className="text-xs text-danger">
                  {urlError}
                </p>
              ) : null}
              {sourceUrl.trim() ? (
                <div className="flex flex-wrap items-center gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    data-onboarding-action="save-source-url"
                    className="min-h-11"
                    disabled={urlSave?.state === 'saving' || urlSave?.state === 'stored'}
                    onClick={() => void saveSourceUrl()}
                  >
                    {copy.l04.urlSave}
                  </Button>
                  <span data-onboarding-url-state={urlSave?.state ?? 'unsaved'} role="status" className="text-xs text-ink-muted">
                    {urlSave?.state === 'saving' ? copy.saving : urlSave?.state === 'stored' ? copy.l04.urlStored : urlSave ? '' : copy.l04.urlUnsaved}
                  </span>
                  {urlSave?.failure ? (
                    <span role="alert" className="text-xs text-danger">
                      {copy.saveErrors[urlSave.failure]}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="space-y-2 border-t border-line pt-4">
              <h3 className="text-sm font-medium text-ink">{copy.l04.queueTitle}</h3>
              {queuedFiles.length === 0 ? (
                <p className="rounded-[var(--radius-control)] border border-dashed border-line p-4 text-sm text-ink-muted">{copy.l04.queueEmpty}</p>
              ) : (
                <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
                  {queuedFiles.map((file) => (
                    <li
                      key={file.id}
                      data-onboarding-file-state={file.state}
                      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3.5 py-2.5 text-sm"
                    >
                      <span className="min-w-0 flex-1 truncate text-ink">{file.name}</span>
                      {file.failure ? (
                        <span role="alert" className="w-full text-xs text-danger">
                          {file.failure === 'tooLarge' || file.failure === 'rejected' ? copy.l04.fileErrors[file.failure] : copy.saveErrors[file.failure]}
                        </span>
                      ) : (
                        <span role="status" className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-xs text-ink-muted">
                          {file.state === 'saving' ? copy.saving : copy.l04.fileStored}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <div className="pt-2">
                <Button asChild variant="outline" className={SUBROUTE_BUTTON}>
                  <Link href="/onboarding/resume-import" data-onboarding-subroute="resume-import" className="min-h-11">
                    {copy.subroutes.resumeImport}
                  </Link>
                </Button>
              </div>
            </div>
          </section>
        ) : null}

        {/* Step 3: L12 手机连拍与高风险事实确认卡 */}
        {currentStep === 'capture' ? (
          <section
            data-onboarding-step="capture"
            className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.l12.badge}</span>
            <div className="space-y-1">
              <h2 ref={stepHeadingRef} tabIndex={-1} className="type-h2 text-ink">
                {copy.l12.title}
              </h2>
              <p className="text-sm text-ink-muted">{copy.l12.captureDesc}</p>
            </div>

            <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <input
                ref={captureInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                multiple
                className="sr-only"
                onChange={(e) => {
                  if (!e.target.files) return
                  setCapturedPhotos((prev) => [...prev, ...Array.from(e.target.files ?? []).map((f) => f.name)])
                }}
              />
              <Button type="button" variant="outline" className="min-h-11" onClick={() => captureInputRef.current?.click()}>
                {copy.l12.captureButton}
              </Button>
              <span className="text-xs text-ink-muted">
                {copy.l12.capturedCount} <strong className="tabular-nums text-ink">{capturedPhotos.length}</strong>
              </span>
            </div>

            <article className="space-y-3 rounded-[var(--radius-card)] border border-warn/30 bg-canvas p-4">
              <h3 className="type-h3 text-ink">{copy.l12.cardTitle}</h3>
              <p className="text-sm font-medium text-ink">{copy.l12.cardField}</p>
              <p className="rounded-[var(--radius-control)] bg-warn-soft px-3 py-2 text-xs text-warn">{copy.l12.cardNotice}</p>

              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink">
                <input
                  type="checkbox"
                  data-onboarding-field="evidence-attached"
                  checked={evidenceAttached}
                  onChange={(e) => {
                    setEvidenceAttached(e.target.checked)
                    setFactDecision('none')
                  }}
                  className="size-4 shrink-0 accent-brand"
                />
                <span>{copy.l12.evidenceCheckbox}</span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" className="min-h-11" onClick={() => setFactDecision('skipped')}>
                  {copy.l12.skipAction}
                </Button>
                <Button
                  type="button"
                  data-onboarding-action="confirm-fact"
                  disabled={!evidenceAttached}
                  className="min-h-11"
                  onClick={() => setFactDecision('confirmed')}
                >
                  {copy.l12.confirmAction}
                </Button>
              </div>

              {factDecision === 'confirmed' ? (
                <p
                  data-onboarding-status="fact-confirmed"
                  role="status"
                  className="rounded-[var(--radius-control)] bg-surface-muted px-3 py-2 text-xs text-ink-muted"
                >
                  {copy.l12.confirmedStatus}
                </p>
              ) : null}
              {factDecision === 'skipped' ? (
                <p role="status" className="rounded-[var(--radius-control)] bg-surface-muted px-3 py-2 text-xs text-ink-muted">
                  {copy.l12.skippedStatus}
                </p>
              ) : null}
            </article>

            <div className="space-y-3 border-t border-line pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button asChild variant="outline" className={SUBROUTE_BUTTON}>
                  <Link href="/onboarding/fact-review" data-onboarding-subroute="fact-review" className="min-h-11">
                    {copy.subroutes.factReview}
                  </Link>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  data-onboarding-action="sync-live-facts"
                  className="min-h-11"
                  onClick={() => void handleSyncLiveFacts()}
                >
                  {copy.liveSync.syncFactsAction}
                </Button>
              </div>
              {liveFactsError ? (
                <p data-onboarding-live-error="" role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3 py-2 text-xs text-danger">
                  {liveFactsError}
                </p>
              ) : null}
              {liveFactsSummary ? (
                <p data-onboarding-live-facts-status="" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3 py-2 text-xs text-ok">
                  {copy.liveSync.factsStatusPrefix} {liveFactsSummary.confirmed} · {copy.liveSync.factsStatusDraftPrefix} {liveFactsSummary.draft}
                </p>
              ) : null}
            </div>
          </section>
        ) : null}

        {/* Step 4: L10 费用预估与 3 套主题选型 */}
        {currentStep === 'theme' ? (
          <section
            data-onboarding-step="theme"
            className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.l10.badge}</span>
            <h2 ref={stepHeadingRef} tabIndex={-1} className="type-h2 text-ink">
              {copy.l10.title}
            </h2>

            <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
              <h3 className="text-sm font-medium text-ink">{copy.l10.costTitle}</h3>
              <p className="mt-1 text-xs text-ink-muted">{copy.l10.costNotice}</p>
              <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2 border-t border-line pt-3">
                <span className="text-xs text-ink-muted">{copy.l10.costEstimatedLabel}</span>
                <span className="text-sm font-semibold text-ink">{copy.l10.costEstimatedValue}</span>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button asChild variant="outline" className={SUBROUTE_BUTTON}>
                  <Link href="/onboarding/plan-estimate" data-onboarding-subroute="plan-estimate" className="min-h-11">
                    {copy.subroutes.planEstimate}
                  </Link>
                </Button>
                <Button asChild variant="outline" className={SUBROUTE_BUTTON}>
                  <Link href="/onboarding/first-fund" data-onboarding-subroute="first-fund" className="min-h-11">
                    {copy.subroutes.firstFund}
                  </Link>
                </Button>
              </div>
            </div>

            <div className="space-y-3">
              <h3 className="text-sm font-medium text-ink">{copy.l10.themesTitle}</h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                {themeKeys.map((key) => {
                  const active = selectedTheme === key
                  const theme = copy.l10.themes[key]
                  return (
                    <button
                      key={key}
                      type="button"
                      data-onboarding-theme={key}
                      aria-pressed={active}
                      onClick={() => {
                        setSelectedTheme(key)
                        if (key !== selectedTheme) setDraft((prev) => (prev?.state === 'saving' ? prev : null))
                      }}
                      className="ui-interactive flex min-h-11 flex-col items-start gap-2 rounded-[var(--radius-card)] border border-line bg-canvas p-4 text-left hover:bg-surface-hover aria-pressed:border-brand aria-pressed:bg-brand-soft"
                    >
                      <span className="text-sm font-semibold text-ink">{theme.name}</span>
                      <span className="text-xs leading-relaxed text-ink-muted">{theme.desc}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          </section>
        ) : null}

        {/* Step 5: L05 生成网站草稿 */}
        {currentStep === 'generate' ? (
          <section
            data-onboarding-step="generate"
            className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.l05.badge}</span>
            <div className="space-y-1">
              <h2 ref={stepHeadingRef} tabIndex={-1} className="type-h2 text-ink">
                {copy.l05.title}
              </h2>
              <p className="text-sm text-ink-muted">{copy.l05.desc}</p>
            </div>

            <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
              {checklistKeys.map((key) => (
                <li key={key} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <span className="text-ink">{copy.l05.checklist[key]}</span>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${draftGenerated ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'}`}
                  >
                    {draftGenerated ? copy.l05.doneLabel : copy.l05.pendingLabel}
                  </span>
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                data-onboarding-action="start-draft"
                className="min-h-11"
                disabled={draft?.state === 'saving'}
                onClick={() => void startDraft()}
              >
                {copy.l05.startButton}
              </Button>
              <Button asChild variant="outline" className={SUBROUTE_BUTTON}>
                <Link href="/onboarding/style-preview" data-onboarding-subroute="style-preview" className="min-h-11">
                  {copy.subroutes.stylePreview}
                </Link>
              </Button>
              <Button
                type="button"
                variant="outline"
                data-onboarding-action="sync-live-releases"
                className="min-h-11"
                onClick={() => void handleSyncLiveReleases()}
              >
                {copy.liveSync.syncReleasesAction}
              </Button>
            </div>

            {draft ? (
              <p
                data-onboarding-status="draft-ready"
                data-onboarding-draft-state={draft.state}
                role="status"
                className={`rounded-[var(--radius-control)] px-3.5 py-2.5 text-xs ${
                  draft.state === 'stored' ? 'bg-ok-soft text-ok' : draft.state === 'failed' ? 'bg-danger-soft text-danger' : 'bg-surface-muted text-ink-muted'
                }`}
              >
                {draft.state === 'saving'
                  ? copy.saving
                  : draft.failure
                    ? `${copy.l05.failedStatus} ${copy.saveErrors[draft.failure]}`
                    : `${copy.l05.storedStatus} ${copy.l05.readyStatus}`}
              </p>
            ) : null}
            {liveReleasesError ? (
              <p data-onboarding-live-error="" role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-2.5 text-xs text-danger">
                {liveReleasesError}
              </p>
            ) : null}
            {liveReleasesCount !== null ? (
              <p data-onboarding-live-releases-status="" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-xs text-ok">
                {copy.liveSync.releasesStatusPrefix} {liveReleasesCount}
              </p>
            ) : null}
          </section>
        ) : null}

        {/* Step 6: L11 首次发布与后续引导任务中心 */}
        {currentStep === 'launch' ? (
          <section
            data-onboarding-step="launch"
            className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
          >
            <span className="inline-flex rounded-full bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">{copy.l11.badge}</span>
            <h2 ref={stepHeadingRef} tabIndex={-1} className="type-h2 text-ink">
              {copy.l11.title}
            </h2>
            <p className="rounded-[var(--radius-control)] bg-info-soft px-3.5 py-2.5 text-xs leading-relaxed text-info">{copy.l11.t0Notice}</p>

            <div>
              <Button asChild variant="outline" className={SUBROUTE_BUTTON}>
                <Link href="/onboarding/preflight" data-onboarding-subroute="preflight" className="min-h-11">
                  {copy.subroutes.preflight}
                </Link>
              </Button>
            </div>

            <div className="space-y-2.5">
              <h3 className="text-sm font-medium text-ink">{copy.l11.tasksTitle}</h3>
              <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {launchTaskKeys.map((key) => {
                  const task = copy.l11.tasks[key]
                  return (
                    <li key={key} data-onboarding-task={key}>
                      <Link
                        href={task.href}
                        className="ui-interactive flex min-h-11 flex-col gap-1 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5 hover:bg-surface-hover"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-ink">{task.title}</span>
                          <span className="shrink-0 rounded-full bg-surface-muted px-2 py-0.5 text-xs font-medium text-ink-muted">{task.tag}</span>
                        </div>
                        <span className="text-xs text-ink-muted">{task.desc}</span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </div>

            <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line px-3 text-sm text-ink">
              <input type="checkbox" checked={notifyMobile} onChange={(e) => setNotifyMobile(e.target.checked)} className="size-4 shrink-0 accent-brand" />
              <span>{copy.l11.notifyOptional}</span>
            </label>
          </section>
        ) : null}

        <ParseProgressDisclosure locale={uiLanguage} />

        {/* Bottom Step Controls */}
        <footer className="flex flex-wrap items-center justify-between gap-3">
          <Button type="button" variant="outline" className="min-h-11" disabled={stepIndex === 0} onClick={handlePrev}>
            {copy.actions.prev}
          </Button>
          {stepIndex < STEP_ORDER.length - 1 ? (
            <Button type="button" data-onboarding-action="next" className="min-h-11" onClick={handleNext}>
              {copy.actions.next}
            </Button>
          ) : (
            <Button asChild className="min-h-11">
              <Link href="/">{copy.actions.finish}</Link>
            </Button>
          )}
        </footer>
      </div>
    </OnboardingStep1Provider>
  )
}
