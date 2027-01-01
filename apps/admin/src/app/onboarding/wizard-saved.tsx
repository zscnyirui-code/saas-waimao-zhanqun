'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
// ADMIN #66: the parts of the wizard that read and write the workspace's stored data.
import { type StorageFull, storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import type { SavedWizardState } from '@/server/onboarding-wizard'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import type { OnboardingSessionSnapshot } from './onboarding-step1-context'
import resumeEn from './resume-import/messages.en.json'
import resumeZh from './resume-import/messages.zh-CN.json'
import type { StyleSchemeProfile } from './style-preview/style-preview-model'

type Locale = 'en' | 'zh-CN'
type Source = SavedWizardState['sources'][number]
export const STEP_ORDER = ['industry', 'upload', 'capture', 'theme', 'generate', 'launch'] as const
export type StepKey = (typeof STEP_ORDER)[number]

const MAX_FILE_BYTES = 7 * 1024 * 1024
const copyFor = (locale: Locale) => (locale === 'en' ? en : zhCN)

async function post(url: string, body: unknown, onFull?: (full: StorageFull) => void): Promise<Response | null> {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (res.ok) return res
    const full = onFull ? storageFullFrom(await res.json().catch(() => null)) : null
    if (full) onFull?.(full)
    return null
  } catch {
    return null
  }
}

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ''))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

/** Scan, type and size checks and publication approval are those of any other upload */
async function toAsset(file: File, onFull: (full: StorageFull) => void): Promise<boolean> {
  const first = await post('/api/merchant/assets/uploads', {
    fileName: file.name,
    mimeType: file.type,
    sizeBytes: file.size,
    group: 'general',
    originKind: 'uploaded',
  })
  if (!first) return false
  const target = (await first.json()) as { uploadUrl: string; uploadHeaders: Record<string, string> }
  const second = await fetch(target.uploadUrl, { method: 'PUT', mode: 'same-origin', headers: target.uploadHeaders, body: file }).catch(() => null)
  if (second?.ok === false) {
    const full = storageFullFrom(await second.json().catch(() => null))
    if (full) onFull(full)
  }
  return second?.ok === true
}

export function useWizardStore(saved: SavedWizardState | undefined) {
  const [sources, setSources] = useState<readonly Source[]>(saved?.sources ?? [])
  const [pages, setPages] = useState<readonly string[]>(saved?.pages ?? [])
  const [theme, setTheme] = useState(saved?.theme ?? null)
  const [demoId, setDemoId] = useState(saved?.demoId ?? null)
  // sign-up leaves a starter home page, so a stored page alone does not mean this step was done
  const [generated, setGenerated] = useState(saved?.session?.completedSteps.includes('PREVIEW') ?? false)
  const [busy, setBusy] = useState(false)
  const [uploadFailed, setUploadFailed] = useState(false)
  const [storageFull, setStorageFull] = useState<StorageFull | null>(null)
  const [saveFailed, setSaveFailed] = useState(false)

  const [facts, setFacts] = useState({ confirmed: saved?.confirmedFacts ?? 0, pending: saved?.pendingFacts ?? 0 })

  async function addSource(body: unknown): Promise<boolean> {
    const res = await post('/api/onboarding/sources', body, setStorageFull)
    if (!res) return false
    const { source, facts: counts } = (await res.json()) as { source: Source; facts?: { confirmed: number; pending: number } }
    if (counts) setFacts(counts)
    setSources((prev) => [...prev.filter((s) => s.id !== source.id), source])
    return true
  }

  const completed = saved?.session?.completedSteps ?? []
  const done: Record<StepKey, boolean> = {
    industry: completed.includes('INDUSTRY') && completed.includes('MARKETS'),
    upload: sources.length > 0,
    capture: facts.confirmed > 0,
    theme: theme !== null || demoId !== null,
    generate: generated,
    launch: saved?.published === true || completed.includes('PUBLISH'),
  }

  // a new visit continues at the first step that still has nothing stored
  function initialStep(): number {
    if (!saved || saved.session?.status === 'COMPLETED') return 0
    if (saved.published) return STEP_ORDER.indexOf('launch')
    return Math.max(
      0,
      STEP_ORDER.findIndex((step) => !done[step]),
    )
  }

  return {
    facts,
    initialSession: (saved?.session ?? null) as OnboardingSessionSnapshot | null,
    sources,
    pages,
    generated,
    /** Another trade: the design and the draft shown so far were the old one's. */
    resetDraft(next: SavedWizardState) {
      setTheme(next.theme)
      setDemoId(next.demoId ?? null)
      setGenerated(next.session?.completedSteps.includes('PREVIEW') ?? false)
    },
    showDraft(next: readonly string[]) {
      setPages(next)
      setGenerated(true)
    },
    done,
    busy,
    uploadFailed,
    storageFull,
    saveFailed,
    initialStep,
    async chooseTheme(next: NonNullable<SavedWizardState['theme']>) {
      setTheme(next)
      setDemoId(null)
      setSaveFailed((await post('/api/onboarding/wizard', { theme: next })) === null)
    },
    async chooseDemo(next: string) {
      setDemoId(next)
      setTheme(null)
      setSaveFailed((await post('/api/onboarding/wizard', { demoId: next })) === null)
    },
    /** Photos are kept as source material and also as photo assets, through the asset library's own upload */
    async addFiles(files: readonly File[], { photos = false } = {}) {
      setBusy(true)
      setUploadFailed(false)
      setStorageFull(null)
      for (const file of files) {
        const ok =
          file.size > 0 &&
          file.size <= MAX_FILE_BYTES &&
          (await addSource({
            kind: 'file',
            fileName: file.name,
            fileSizeBytes: file.size,
            mimeType: file.type || 'application/octet-stream',
            contentBase64: await toBase64(file),
          }))
        if (!ok || (photos && /^image\/(jpeg|png|webp)$/.test(file.type) && !(await toAsset(file, (full) => setStorageFull({ ...full, keptAsSource: true })))))
          setUploadFailed(true)
      }
      setBusy(false)
    },
    async addUrl(url: string) {
      const ok = await addSource({ kind: 'website_url', url })
      setSaveFailed(!ok)
      return ok
    },
  }
}

export function SavedChoices({
  locale,
  saved,
  missing,
  onAdopted,
  industryChangeable = false,
}: {
  readonly locale: Locale
  readonly saved: SavedWizardState
  /** Next or a save was pressed while no business type is chosen */
  readonly missing: boolean
  readonly onAdopted: (businessType: string) => void
  /** this member can still change the industry: the owner, with no product, confirmed fact or release yet */
  readonly industryChangeable?: boolean
}) {
  const [failed, setFailed] = useState(false)
  const fieldset = useRef<HTMLFieldSetElement>(null)
  // brings the choice into view: Next is far below it on a phone
  useEffect(() => {
    if (missing) fieldset.current?.querySelector('button')?.focus()
  }, [missing])

  // no reload: it would drop the markets and languages ticked further down
  async function chooseModel(businessType: string) {
    if (await post('/api/onboarding/wizard', { businessType })) onAdopted(businessType)
    else setFailed(true)
  }

  const copy = copyFor(locale)
  const t = copy.saved
  const model = saved.businessType as keyof typeof copy.l09.models | null
  const rows = [
    [t.industry, saved.industryName?.[locale] ?? saved.industryCode],
    [t.model, model ? copy.l09.models[model] : null],
    [t.markets, saved.targetMarkets.join(', ')],
    [t.locales, saved.siteLocales.join(', ')],
  ].filter((row): row is [string, string] => Boolean(row[1]))

  return (
    <div data-onboarding-saved-choices="" className="rounded-[var(--radius-control)] border border-line bg-canvas p-3 text-sm">
      <p className="font-medium text-ink">{t.savedTitle}</p>
      {rows.length === 0 ? (
        <p className="mt-1 text-ink-muted">{t.savedNone}</p>
      ) : (
        <dl className="mt-1 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
          {rows.map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-wrap gap-x-2">
              <dt className="text-ink-muted">{label}</dt>
              <dd className="min-w-0 break-words text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {saved.industryCode && !saved.industrySaved ? (
        <fieldset ref={fieldset} className="mt-2 space-y-2">
          <legend className="text-ink-muted">
            {(industryChangeable ? t.chooseModelChangeable : t.chooseModel).replace('{industry}', saved.industryName?.[locale] ?? saved.industryCode)}
          </legend>
          <div className="flex flex-wrap gap-2">
            {(['oem', 'hybrid', 'brand'] as const).map((key) => (
              <Button
                key={key}
                type="button"
                variant="outline"
                className="min-h-11 whitespace-normal"
                data-onboarding-adopt-model={key}
                onClick={() => void chooseModel(key)}
              >
                {copy.l09.models[key]}
              </Button>
            ))}
          </div>
          {missing ? (
            <p role="alert" data-onboarding-model-missing="" className="text-danger">
              {locale === 'en'
                ? 'Choose a business type: target markets and languages can only be saved after it. Press Next again to skip for now.'
                : '请先选择业务类型：选好之后才能保存目标市场和语言。再点一次“下一步”可暂时跳过。'}
            </p>
          ) : null}
          {failed ? (
            <p role="alert" className="text-danger">
              {t.saveError}
            </p>
          ) : null}
        </fieldset>
      ) : null}
    </div>
  )
}

// What is stored about reading this file, and where to go next
function SourceResult({ locale, source }: { readonly locale: Locale; readonly source: Source }) {
  const t = copyFor(locale).saved
  const reasons: Readonly<Record<string, string>> = (locale === 'en' ? resumeEn : resumeZh).sources.queue.readCodes
  const failed = source.status === 'FAILED'
  const found = source.status === 'DONE' || source.status === 'PARTIAL'
  const code = source.readCode === 'ROWS_LEFT_OUT' && source.rowsLeftOut === 1 ? 'ROWS_LEFT_OUT_ONE' : (source.readCode ?? '')
  const text = failed ? (reasons[source.readCode ?? ''] ?? t.sourceFailed) : found ? `${t.sourceFound} ${source.factsProposed}` : t.sourceUnread
  // why only part of it was read: its own paragraph, or the two sentences run together
  const partial = source.status === 'PARTIAL' ? (reasons[code] ?? '').replace('{count}', String(source.rowsLeftOut)) : ''
  return (
    <div data-onboarding-source-status={source.status} className="break-normal">
      <p className={failed ? 'text-danger' : 'text-ink-muted'}>{text}</p>
      {partial ? <p className="text-ink-muted">{partial}</p> : null}
      {found && source.factsProposed > 0 ? (
        <Link href="/facts" className="inline-flex min-h-11 items-center text-brand underline">
          {t.openFacts}
        </Link>
      ) : null}
      {failed ? (
        <>
          <Link href="/products/new-sku" className="ml-4 inline-flex min-h-11 items-center text-brand underline">
            {t.addByHand}
          </Link>
          <p className="text-ink-muted">{t.nextWithoutFile}</p>
        </>
      ) : null}
    </div>
  )
}

export function SavedSources({
  locale,
  sources,
  busy,
  failed,
  full = null,
}: {
  readonly locale: Locale
  readonly full?: StorageFull | null
  readonly sources: readonly Source[]
  readonly busy: boolean
  readonly failed: boolean
}) {
  const t = copyFor(locale).saved
  return (
    <div data-onboarding-saved-sources="" className="space-y-2">
      <h3 className="text-sm font-medium text-ink">{t.filesTitle}</h3>
      {sources.length === 0 ? (
        <p className="rounded-[var(--radius-control)] border border-dashed border-line p-4 text-sm text-ink-muted">{t.filesEmpty}</p>
      ) : (
        <ul className="divide-y divide-line rounded-[var(--radius-control)] border border-line">
          {sources.map((source) => (
            <li key={source.id} className="min-w-0 break-all px-3.5 py-2.5 text-sm text-ink">
              {source.fileName ?? source.url}
              <SourceResult locale={locale} source={source} />
            </li>
          ))}
        </ul>
      )}
      {busy ? (
        <p role="status" className="text-sm text-ink-muted">
          {t.uploading}
        </p>
      ) : null}
      {failed ? (
        <p role="alert" className="text-sm text-danger">
          {full ? storageFullText(locale, full) : t.uploadError}
          {full ? <StorageSupportLink message={storageFullText(locale, full)} locale={locale} /> : null}
        </p>
      ) : null}
    </div>
  )
}

export function MissingMaterials({ locale, materials }: { readonly locale: Locale; readonly materials: SavedWizardState['materials'] }) {
  const t = copyFor(locale).saved
  const missing = [
    materials.photoProducts < 3 && {
      key: 'products',
      href: '/products',
      text: `${t.missingProducts} ${materials.photoProducts} / 3`,
    },
    !materials.contact && { key: 'contact', href: '/content/brand', text: t.missingContact },
  ].filter((item) => item !== false)
  if (missing.length === 0) return null
  return (
    <div data-onboarding-missing-materials="" className="rounded-[var(--radius-control)] bg-warn-soft px-3.5 py-2.5 text-sm">
      <p className="font-medium text-ink">{t.missingTitle}</p>
      <ul className="mt-1">
        {missing.map((item) => (
          <li key={item.key} data-onboarding-missing={item.key}>
            <Link href={item.href} className="flex min-h-11 items-center text-ink underline">
              {item.text}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function SavedDraft({
  locale,
  profile,
  demoId,
  pages,
  generated,
  onGenerated,
}: {
  readonly locale: Locale
  readonly profile: StyleSchemeProfile | undefined
  /** a demo design chosen on the style step, instead of the profile's plain style */
  readonly demoId?: string | null
  readonly pages: readonly string[]
  readonly generated: boolean
  readonly onGenerated: (pages: readonly string[]) => void
}) {
  const t = copyFor(locale).saved
  const [state, setState] = useState<'idle' | 'busy' | 'error'>('idle')
  const [colorsRemoved, setColorsRemoved] = useState(false)

  async function generate() {
    if (!profile) return
    setState('busy')
    setColorsRemoved(false)
    // saving the style first creates the progress record that generation then marks as done
    if (!(await post('/api/onboarding/wizard', demoId ? { demoId } : { theme: profile.themeSlug }))) return setState('error')
    const res = await post('/api/onboarding/generate', {
      scheme: profile.scheme,
      theme: profile.themeSlug,
      builtinThemeId: profile.builtinThemeId,
      locale,
      ...(demoId ? { demoId } : {}),
    })
    if (!res) return setState('error')
    const { routes, colorsRemoved: removed } = (await res.json()) as { routes: readonly string[]; colorsRemoved?: boolean }
    setColorsRemoved(removed === true)
    onGenerated(routes)
    setState('idle')
  }

  return (
    <div className="space-y-3">
      {colorsRemoved ? (
        <p data-onboarding-status="colors-removed" role="status" className="rounded-[var(--radius-control)] bg-warn-soft px-3.5 py-2.5 text-sm text-ink">
          {t.colorsRemoved}
        </p>
      ) : null}
      {generated ? (
        <div data-onboarding-status="draft-ready" role="status" className="rounded-[var(--radius-control)] bg-ok-soft px-3.5 py-2.5 text-sm text-ok">
          <p>{t.generated}</p>
          <p className="mt-1 break-all">
            {t.pages}: {pages.join('  ')}
          </p>
        </div>
      ) : null}
      {state === 'error' ? (
        <p role="alert" className="text-sm text-danger">
          {t.generateError}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" data-onboarding-action="start-draft" className="min-h-11" disabled={state === 'busy'} onClick={() => void generate()}>
          {state === 'busy' ? t.generating : generated ? t.regenerate : t.generate}
        </Button>
        {generated ? (
          <Button asChild variant="outline" className="min-h-11">
            <Link href="/editor">{t.openEditor}</Link>
          </Button>
        ) : null}
        <Button asChild variant="outline" className="min-h-11">
          <Link href="/onboarding/style-preview" data-onboarding-subroute="style-preview">
            {t.preview}
          </Link>
        </Button>
      </div>
    </div>
  )
}
