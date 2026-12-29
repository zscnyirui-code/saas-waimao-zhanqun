'use client'

import Link from 'next/link'
import { type ChangeEvent, type FormEvent, type KeyboardEvent, useId, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import {
  type BrandArchiveDraft,
  evaluateBrandContrastGate,
  formatContrastRatio,
  PROFILE_BRAND_ENDPOINTS,
  PROFILE_BRAND_FONT_FAMILIES,
  type ProfileBrandFontFamily,
  type ProfileBrandMessages,
  removeBannedTerm,
  type SaveLifecycleState,
  SELF_HOSTED_FONT_MAX_BYTES,
  type SelfHostedFontAsset,
  type StoredBrandContrastPair,
  toShortProfileRef,
  validateAndAddBannedTerm,
  validateSelfHostedFontFile,
} from './profile-brand-model'

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export interface BrandArchiveCardProps {
  readonly copy: ProfileBrandMessages
  readonly draft: BrandArchiveDraft
  /** kept by the parent so that it survives this card being taken off the screen */
  readonly shownRef?: { current: BrandArchiveDraft }
  readonly storedContrastPairs: readonly StoredBrandContrastPair[]
  readonly onDraftChange: (next: BrandArchiveDraft) => void
  readonly onStoredContrastPairsChange: (pairs: readonly StoredBrandContrastPair[]) => void
  readonly onForbiddenDetected: () => void
  readonly onAnnounce: (text: string) => void
  readonly locale?: string
}

const INPUT_CLASS =
  'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3.5 py-2.5 type-body text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted'

export function BrandArchiveCard({
  copy,
  draft,
  shownRef,
  storedContrastPairs,
  onDraftChange,
  onStoredContrastPairsChange,
  onForbiddenDetected,
  onAnnounce,
  locale = 'zh-CN',
}: BrandArchiveCardProps) {
  const t = copy.brand
  const uid = useId()

  const headingId = `${uid}-brand-heading`
  const primaryColorId = `${uid}-brand-primary`
  const primaryHintId = `${uid}-brand-primary-hint`
  const onPrimaryColorId = `${uid}-brand-on-primary`
  const onPrimaryHintId = `${uid}-brand-on-primary-hint`
  const bgColorId = `${uid}-brand-bg`
  const bgHintId = `${uid}-brand-bg-hint`
  const textColorId = `${uid}-brand-text`
  const textHintId = `${uid}-brand-text-hint`
  const contrastGateId = `${uid}-brand-contrast-gate`
  const termInputId = `${uid}-banned-term-input`
  const termErrId = `${uid}-banned-term-error`
  const headingFontId = `${uid}-heading-font`
  const bodyFontId = `${uid}-body-font`
  const fontFileId = `${uid}-brand-font-file`
  const fontUploadErrId = `${uid}-font-upload-error`

  const saveLockRef = useRef(false)
  // what this page showed last: only what differs from it is a choice for the website
  const ownShownRef = useRef(draft)
  const shown = shownRef ?? ownShownRef
  const uploadLockRef = useRef(false)
  const cachedFontBase64Ref = useRef<{ file: File; base64: string } | null>(null)
  const [expectedFonts, setExpectedFonts] = useState<{ heading: ProfileBrandFontFamily; body: ProfileBrandFontFamily } | null>(null)

  const [saveState, setSaveState] = useState<SaveLifecycleState>('idle')
  const [unconnected, setUnconnected] = useState(false)
  const [colorsNotSaved, setColorsNotSaved] = useState<string | null>(null)
  const [verifyingContrast, setVerifyingContrast] = useState(false)

  const [newBannedTerm, setNewBannedTerm] = useState('')
  const [bannedTermError, setBannedTermError] = useState<string | null>(null)

  const [selectedFontFile, setSelectedFontFile] = useState<File | null>(null)
  const [uploadingFont, setUploadingFont] = useState(false)
  const [fontUploadError, setFontUploadError] = useState<string | null>(null)

  // the site refused a pair this page has no field for
  const [refusedElsewhere, setRefusedElsewhere] = useState(false)

  const contrastGate = evaluateBrandContrastGate({
    primaryColor: draft.primaryColor,
    onPrimaryColor: draft.onPrimaryColor,
    backgroundColor: draft.backgroundColor,
    textColor: draft.textColor,
    storedPairs: storedContrastPairs,
  })

  const markBrandDirty = (next: BrandArchiveDraft) => {
    onDraftChange(next)
    setColorsNotSaved(null)
    if (saveState === 'saved' || saveState === 'error') {
      setSaveState('idle')
    }
    if (unconnected) {
      setUnconnected(false)
    }
  }

  const refreshServerContrast = async (): Promise<'ok' | 'forbidden' | 'skip'> => {
    setVerifyingContrast(true)
    try {
      const res = await fetch(PROFILE_BRAND_ENDPOINTS.brandColorContrast, {
        method: 'GET',
        cache: 'no-store',
      })
      if (res.status === 403) {
        onForbiddenDetected()
        return 'forbidden'
      }
      if (!res.ok) return 'skip'
      const body: unknown = await res.json().catch(() => null)
      if (body && typeof body === 'object' && 'pairs' in body && Array.isArray((body as Record<string, unknown>).pairs)) {
        const parsedPairs: StoredBrandContrastPair[] = []
        for (const rawPair of (body as { pairs: unknown[] }).pairs) {
          if (!rawPair || typeof rawPair !== 'object') continue
          const rec = rawPair as Record<string, unknown>
          const status = rec.status === 'pass' || rec.status === 'fail' || rec.status === 'unavailable' ? rec.status : 'unavailable'
          const ratio = typeof rec.ratio === 'number' && Number.isFinite(rec.ratio) ? rec.ratio : null
          if (typeof rec.pair === 'string') {
            parsedPairs.push({ pair: rec.pair, status, ratio })
          }
        }
        onStoredContrastPairsChange(parsedPairs)
      }
      return 'ok'
    } catch {
      return 'skip'
    } finally {
      setVerifyingContrast(false)
    }
  }

  const handleAddBannedTerm = () => {
    const check = validateAndAddBannedTerm(draft.bannedTerms, newBannedTerm)
    if (!check.ok) {
      const msg =
        check.reason === 'empty'
          ? t.bannedTerms.errors.empty
          : check.reason === 'too_long'
            ? t.bannedTerms.errors.tooLong
            : check.reason === 'duplicate'
              ? t.bannedTerms.errors.duplicate
              : t.bannedTerms.errors.limitReached
      setBannedTermError(msg)
      onAnnounce(msg)
      return
    }
    setBannedTermError(null)
    setNewBannedTerm('')
    markBrandDirty({ ...draft, bannedTerms: check.nextTerms })
  }

  const handleTermKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    if (event.nativeEvent.isComposing) return
    event.preventDefault()
    handleAddBannedTerm()
  }

  const handleRemoveBannedTerm = (term: string) => {
    const nextTerms = removeBannedTerm(draft.bannedTerms, term)
    markBrandDirty({ ...draft, bannedTerms: nextTerms })
  }

  const handleFontFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null
    setSelectedFontFile(file)
    setFontUploadError(null)
    cachedFontBase64Ref.current = null
    if (file && file.size > 0 && file.size <= SELF_HOSTED_FONT_MAX_BYTES) {
      void file
        .arrayBuffer()
        .then((buf) => {
          cachedFontBase64Ref.current = { file, base64: bytesToBase64(new Uint8Array(buf)) }
        })
        .catch(() => {})
    }
  }

  const handleUploadSelfHostedFont = async () => {
    if (uploadLockRef.current || uploadingFont) return
    if (!selectedFontFile) {
      setFontUploadError(t.fonts.errors.noFile)
      onAnnounce(t.fonts.errors.noFile)
      return
    }

    const check = validateSelfHostedFontFile({
      fileName: selectedFontFile.name,
      byteLength: selectedFontFile.size,
      mimeType: selectedFontFile.type,
    })

    if (!check.ok) {
      const msg =
        check.reason === 'external_url_forbidden'
          ? t.fonts.errors.externalUrlForbidden
          : check.reason === 'not_woff2'
            ? t.fonts.errors.notWoff2
            : check.reason === 'empty_file'
              ? t.fonts.errors.emptyFile
              : t.fonts.errors.tooLarge
      setFontUploadError(msg)
      onAnnounce(msg)
      return
    }

    setFontUploadError(null)
    uploadLockRef.current = true
    setUploadingFont(true)

    try {
      const contentBase64 =
        cachedFontBase64Ref.current?.file === selectedFontFile
          ? cachedFontBase64Ref.current.base64
          : bytesToBase64(new Uint8Array(await selectedFontFile.arrayBuffer()))

      const reqHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      }
      if (typeof window !== 'undefined' && window.location?.origin) {
        reqHeaders.Origin = window.location.origin
      }

      const res = await fetch(PROFILE_BRAND_ENDPOINTS.brandFonts, {
        method: 'POST',
        headers: reqHeaders,
        cache: 'no-store',
        body: JSON.stringify({
          action: 'upload_woff2',
          fileName: check.cleanFileName,
          byteLength: selectedFontFile.size,
          format: 'woff2',
          selfHostedOnly: true,
          contentBase64,
        }),
      })

      const bodyJson: unknown = await res.json().catch(() => null)

      if (res.status === 403) {
        onForbiddenDetected()
        return
      }
      if (res.status === 404 || res.status === 405 || res.status === 501) {
        setFontUploadError(t.fonts.errors.uploadUnconnected)
        onAnnounce(t.fonts.errors.uploadUnconnected)
        return
      }
      if (res.status === 413) {
        // another try cannot work: say the file is too large, with the limit
        setFontUploadError(t.fonts.errors.tooLarge)
        onAnnounce(t.fonts.errors.tooLarge)
        return
      }
      if (!res.ok) {
        const refusedFile = bodyJson && typeof bodyJson === 'object' && 'reason' in bodyJson && bodyJson.reason === 'invalid_woff2_file'
        const full = storageFullFrom(bodyJson)
        const msg = full ? storageFullText(locale, full) : refusedFile ? t.fonts.errors.invalidFile : t.fonts.errors.uploadFailed
        setFontUploadError(msg)
        onAnnounce(msg)
        return
      }

      const rawFontId =
        bodyJson && typeof bodyJson === 'object' && 'fontId' in bodyJson && typeof (bodyJson as Record<string, unknown>).fontId === 'string'
          ? String((bodyJson as Record<string, unknown>).fontId)
          : check.cleanFileName
      const newAsset: SelfHostedFontAsset = {
        shortRef: toShortProfileRef(rawFontId, 'FNT'),
        fileName: check.cleanFileName,
        format: 'woff2',
        byteLength: selectedFontFile.size,
      }
      const deduped = [...draft.uploadedFonts.filter((item) => item.fileName !== newAsset.fileName), newAsset]
      markBrandDirty({ ...draft, uploadedFonts: deduped })
      setSelectedFontFile(null)
      cachedFontBase64Ref.current = null
    } catch {
      setFontUploadError(t.fonts.errors.uploadFailed)
      onAnnounce(t.fonts.errors.uploadFailed)
    } finally {
      uploadLockRef.current = false
      setUploadingFont(false)
    }
  }

  const submitBrandArchive = async () => {
    if (!contrastGate.passesAa || saveLockRef.current || saveState === 'saving') return

    saveLockRef.current = true
    setUnconnected(false)
    setColorsNotSaved(null)
    setSaveState('saving')

    try {
      let res = await fetch(PROFILE_BRAND_ENDPOINTS.brandFonts, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        cache: 'no-store',
        body: JSON.stringify({
          colors: {
            primaryColor: draft.primaryColor.trim(),
            onPrimaryColor: draft.onPrimaryColor.trim(),
            backgroundColor: draft.backgroundColor.trim(),
            textColor: draft.textColor.trim(),
          },
          bannedTerms: draft.bannedTerms,
          fonts: {
            heading: draft.headingFont,
            body: draft.bodyFont,
          },
          uploadedFonts: draft.uploadedFonts.map((asset) => asset.fileName),
          was: {
            colors: {
              primaryColor: shown.current.primaryColor.trim(),
              onPrimaryColor: shown.current.onPrimaryColor.trim(),
              backgroundColor: shown.current.backgroundColor.trim(),
              textColor: shown.current.textColor.trim(),
            },
            fonts: { heading: shown.current.headingFont, body: shown.current.bodyFont },
          },
        }),
      })

      if (res.status === 405) {
        res = await fetch(PROFILE_BRAND_ENDPOINTS.brandFonts, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          cache: 'no-store',
          body: JSON.stringify({
            expectedFonts,
            fonts: {
              heading: draft.headingFont,
              body: draft.bodyFont,
            },
          }),
        })
      }

      if (res.status === 403) {
        onForbiddenDetected()
        return
      }
      if (res.status === 404 || res.status === 501) {
        setUnconnected(true)
        setSaveState('error')
        onAnnounce(t.feedback.unconnectedAlert)
        return
      }
      if (!res.ok) {
        setSaveState('error')
        onAnnounce(t.feedback.errorAlert)
        return
      }

      setExpectedFonts({ heading: draft.headingFont, body: draft.bodyFont })
      const answer = (await res.json().catch(() => null)) as { colorsNotSaved?: unknown } | null
      const pairs = Array.isArray(answer?.colorsNotSaved) ? answer.colorsNotSaved.map(String) : []
      const names = t.feedback.pairs as Record<string, string>
      const notice = pairs.length ? t.feedback.colorsNotSaved.replace('{pairs}', pairs.map((pair) => names[pair] ?? pair).join(t.feedback.pairSeparator)) : null
      setColorsNotSaved(notice)
      setRefusedElsewhere(pairs.some((pair) => pair !== 'onPrimary/primary' && pair !== 'text/background'))
      // colours the site refused stay a change still to be made
      shown.current = notice ? { ...shown.current, headingFont: draft.headingFont, bodyFont: draft.bodyFont } : draft
      const contrastOutcome = await refreshServerContrast()
      if (contrastOutcome === 'forbidden') return

      setSaveState('saved')
      onAnnounce(notice ?? t.feedback.savedStatus)
    } catch {
      setSaveState('error')
      onAnnounce(t.feedback.errorAlert)
    } finally {
      saveLockRef.current = false
    }
  }

  const handleBrandFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void submitBrandArchive()
  }

  const primaryPairInvalid = contrastGate.failingPairs.some((item) => item.pair === 'onPrimary/primary')
  const textBgPairInvalid = contrastGate.failingPairs.some((item) => item.pair === 'text/background')

  return (
    <section
      data-section="brand-archive"
      data-brand-save-state={saveState}
      data-brand-unconnected={unconnected ? 'true' : undefined}
      aria-labelledby={headingId}
      className="min-w-0 space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] md:p-6"
    >
      <div className="space-y-1">
        <h2 id={headingId} className="type-h2 text-ink [overflow-wrap:anywhere]">
          {t.heading}
        </h2>
        <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{t.description}</p>
      </div>

      <form
        aria-labelledby={headingId}
        action={PROFILE_BRAND_ENDPOINTS.brandFonts}
        method="POST"
        noValidate
        onSubmit={handleBrandFormSubmit}
        className="space-y-6"
      >
        {/* 1. 品牌配色与 WCAG 4.5:1 无障碍对比度硬门禁 */}
        <div className="space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="type-h3 text-ink">{t.colors.subheading}</h3>
            <Button
              type="button"
              variant="outline"
              data-action="verify-server-contrast"
              disabled={verifyingContrast}
              aria-busy={verifyingContrast ? 'true' : undefined}
              className="min-h-11"
              onClick={() => void refreshServerContrast()}
            >
              {verifyingContrast ? t.colors.verifyingServerAction : t.colors.verifyServerAction}
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={primaryColorId} className="type-body-strong text-ink">
                {t.colors.primaryColorLabel}
              </label>
              <input
                id={primaryColorId}
                name="primaryColor"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.primaryColor}
                aria-invalid={primaryPairInvalid ? 'true' : 'false'}
                aria-describedby={primaryPairInvalid ? `${primaryHintId} ${contrastGateId}` : primaryHintId}
                onChange={(event) => markBrandDirty({ ...draft, primaryColor: event.target.value })}
                className={`${INPUT_CLASS} font-mono`}
              />
              <p id={primaryHintId} className="type-caption text-ink-muted">
                {t.colors.primaryColorHint}
              </p>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={onPrimaryColorId} className="type-body-strong text-ink">
                {t.colors.onPrimaryColorLabel}
              </label>
              <input
                id={onPrimaryColorId}
                name="onPrimaryColor"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.onPrimaryColor}
                aria-invalid={primaryPairInvalid ? 'true' : 'false'}
                aria-describedby={primaryPairInvalid ? `${onPrimaryHintId} ${contrastGateId}` : onPrimaryHintId}
                onChange={(event) => markBrandDirty({ ...draft, onPrimaryColor: event.target.value })}
                className={`${INPUT_CLASS} font-mono`}
              />
              <p id={onPrimaryHintId} className="type-caption text-ink-muted">
                {t.colors.onPrimaryColorHint}
              </p>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={bgColorId} className="type-body-strong text-ink">
                {t.colors.backgroundColorLabel}
              </label>
              <input
                id={bgColorId}
                name="backgroundColor"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.backgroundColor}
                aria-invalid={textBgPairInvalid ? 'true' : 'false'}
                aria-describedby={textBgPairInvalid ? `${bgHintId} ${contrastGateId}` : bgHintId}
                onChange={(event) => markBrandDirty({ ...draft, backgroundColor: event.target.value })}
                className={`${INPUT_CLASS} font-mono`}
              />
              <p id={bgHintId} className="type-caption text-ink-muted">
                {t.colors.backgroundColorHint}
              </p>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={textColorId} className="type-body-strong text-ink">
                {t.colors.textColorLabel}
              </label>
              <input
                id={textColorId}
                name="textColor"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={draft.textColor}
                aria-invalid={textBgPairInvalid ? 'true' : 'false'}
                aria-describedby={textBgPairInvalid ? `${textHintId} ${contrastGateId}` : textHintId}
                onChange={(event) => markBrandDirty({ ...draft, textColor: event.target.value })}
                className={`${INPUT_CLASS} font-mono`}
              />
              <p id={textHintId} className="type-caption text-ink-muted">
                {t.colors.textColorHint}
              </p>
            </div>
          </div>

          {contrastGate.passesAa && colorsNotSaved ? null : contrastGate.passesAa ? (
            <div
              id={contrastGateId}
              role="status"
              data-contrast-gate="pass"
              className="space-y-1 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 type-body text-ink"
            >
              <p className="font-semibold text-ok">{t.colors.gatePassTitle}</p>
              <p className="type-caption tabular-nums text-ink-muted">
                {t.colors.gatePassSummary
                  .replace('{onPrimary}', formatContrastRatio(contrastGate.onPrimaryRatio))
                  .replace('{textBg}', formatContrastRatio(contrastGate.textBackgroundRatio))
                  .replace('{required}', String(contrastGate.required))}
              </p>
            </div>
          ) : (
            <div
              id={contrastGateId}
              role="alert"
              data-contrast-gate="blocked"
              className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3 type-body text-ink"
            >
              <p className="font-semibold text-danger">{t.colors.gateBlockedTitle}</p>
              <p className="tabular-nums font-medium text-ink">
                {contrastGate.lowestRatio !== null
                  ? t.colors.gateBlockedRatioLine.replace('{measured}', contrastGate.formattedLowestRatio).replace('{required}', String(contrastGate.required))
                  : t.colors.gateBlockedInvalidHex.replace('{required}', String(contrastGate.required))}
              </p>
              <p className="type-caption text-ink-muted">{t.colors.gateBlockedReason}</p>
            </div>
          )}
        </div>

        {/* 2. 品牌语气禁用词清单 */}
        <div data-panel="banned-terms" className="space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-4">
          <div className="space-y-1">
            <h3 className="type-h3 text-ink">{t.bannedTerms.subheading}</h3>
            <p className="type-caption text-ink-muted">{t.bannedTerms.helper}</p>
          </div>

          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-end">
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <label htmlFor={termInputId} className="type-body-strong text-ink">
                {t.bannedTerms.inputLabel}
              </label>
              <input
                id={termInputId}
                name="newBannedTerm"
                type="text"
                maxLength={64}
                value={newBannedTerm}
                placeholder={t.bannedTerms.inputPlaceholder}
                aria-invalid={bannedTermError ? 'true' : 'false'}
                aria-describedby={bannedTermError ? termErrId : undefined}
                onChange={(event) => {
                  setNewBannedTerm(event.target.value)
                  if (bannedTermError) setBannedTermError(null)
                }}
                onKeyDown={handleTermKeyDown}
                className={INPUT_CLASS}
              />
            </div>
            <Button type="button" variant="outline" data-action="add-banned-term" className="min-h-11 shrink-0" onClick={handleAddBannedTerm}>
              {t.bannedTerms.addAction}
            </Button>
          </div>

          {bannedTermError ? (
            <p id={termErrId} role="alert" data-banned-term-error="true" className="type-caption font-medium text-danger">
              {bannedTermError}
            </p>
          ) : null}

          {draft.bannedTerms.length === 0 ? (
            <p className="type-caption text-ink-muted">{t.bannedTerms.emptyHint}</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {draft.bannedTerms.map((term) => (
                <li
                  key={term}
                  data-banned-term-item={term}
                  className="inline-flex min-w-0 items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface pl-3 pr-1.5 py-1"
                >
                  <span className="type-body text-ink [overflow-wrap:anywhere]">{term}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    data-action="remove-banned-term"
                    data-term={term}
                    aria-label={`${t.bannedTerms.removeActionPrefix} ${term}`}
                    className="min-h-11 px-2.5 type-caption text-danger"
                    onClick={() => handleRemoveBannedTerm(term)}
                  >
                    {t.bannedTerms.removeActionPrefix}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* 3. 自托管品牌字体选择与 .woff2 上传（零第三方外部字体 CDN） */}
        <div data-panel="self-hosted-fonts" className="space-y-4 rounded-[var(--radius-control)] border border-line bg-surface-muted/40 p-4">
          <div className="space-y-1">
            <h3 className="type-h3 text-ink">{t.fonts.subheading}</h3>
            <p className="type-caption text-ink-muted">{t.fonts.securityNotice}</p>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={headingFontId} className="type-body-strong text-ink">
                {t.fonts.headingFontLabel}
              </label>
              <select
                id={headingFontId}
                name="headingFont"
                value={draft.headingFont}
                aria-invalid="false"
                onChange={(event) => markBrandDirty({ ...draft, headingFont: event.target.value as ProfileBrandFontFamily })}
                className={INPUT_CLASS}
              >
                {PROFILE_BRAND_FONT_FAMILIES.map((family) => (
                  <option key={family} value={family}>
                    {t.fonts.families[family]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <label htmlFor={bodyFontId} className="type-body-strong text-ink">
                {t.fonts.bodyFontLabel}
              </label>
              <select
                id={bodyFontId}
                name="bodyFont"
                value={draft.bodyFont}
                aria-invalid="false"
                onChange={(event) => markBrandDirty({ ...draft, bodyFont: event.target.value as ProfileBrandFontFamily })}
                className={INPUT_CLASS}
              >
                {PROFILE_BRAND_FONT_FAMILIES.map((family) => (
                  <option key={family} value={family}>
                    {t.fonts.families[family]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2 border-t border-line pt-4">
            <label htmlFor={fontFileId} className="type-body-strong text-ink">
              {t.fonts.uploadLabel}
            </label>
            <p className="type-caption text-ink-muted">{t.fonts.uploadHint}</p>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
              <input
                id={fontFileId}
                name="brandFontFile"
                type="file"
                accept=".woff2,font/woff2"
                aria-invalid={fontUploadError ? 'true' : 'false'}
                aria-describedby={fontUploadError ? fontUploadErrId : undefined}
                onChange={handleFontFileChange}
                className={`${INPUT_CLASS} flex-1`}
              />
              <Button
                type="button"
                variant="outline"
                data-action="upload-brand-font"
                disabled={uploadingFont}
                aria-busy={uploadingFont ? 'true' : undefined}
                className="min-h-11 shrink-0"
                onClick={() => void handleUploadSelfHostedFont()}
              >
                {uploadingFont ? t.fonts.uploadingAction : t.fonts.uploadAction}
              </Button>
            </div>

            {fontUploadError ? (
              <p id={fontUploadErrId} role="alert" data-font-upload-error="true" className="type-caption font-medium text-danger">
                {fontUploadError}
                <StorageSupportLink message={fontUploadError} locale={locale} />
              </p>
            ) : null}

            {draft.uploadedFonts.length > 0 ? (
              <div className="space-y-2 pt-2">
                <p className="type-caption font-medium text-ink-muted">{t.fonts.uploadedListHeading}</p>
                <ul className="space-y-1.5">
                  {draft.uploadedFonts.map((asset) => (
                    <li
                      key={asset.shortRef}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 type-caption"
                    >
                      <span className="font-mono text-ink [overflow-wrap:anywhere]">{asset.fileName}</span>
                      <span className="rounded-full bg-ok-soft px-2.5 py-0.5 font-medium text-ok">
                        {t.fonts.uploadedBadge} · {asset.shortRef}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </div>

        {colorsNotSaved ? (
          <p role="alert" data-colors-not-saved className="rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-4 py-3 type-body text-warn">
            {colorsNotSaved}
            {refusedElsewhere ? (
              <>
                {' '}
                {t.feedback.elsewhere}{' '}
                <Link href="/site/theme" className="underline">
                  {t.feedback.elsewhereLink}
                </Link>
              </>
            ) : null}
          </p>
        ) : saveState === 'saved' ? (
          <p role="status" data-brand-receipt="saved" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-4 py-3 type-body text-ok">
            {t.feedback.savedStatus}
          </p>
        ) : null}

        {saveState === 'error' && unconnected ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-warn/35 bg-warn-soft px-4 py-3 type-body text-warn">
            {t.feedback.unconnectedAlert}
          </p>
        ) : saveState === 'error' ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft px-4 py-3"
          >
            <p className="type-body text-danger">{t.feedback.errorAlert}</p>
            <Button
              type="button"
              variant="outline"
              data-action="retry-brand-archive"
              disabled={!contrastGate.passesAa}
              className="min-h-11"
              onClick={() => void submitBrandArchive()}
            >
              {copy.common.retryAction}
            </Button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
          <Button
            type="submit"
            data-action="save-brand-archive"
            disabled={!contrastGate.passesAa || saveState === 'saving'}
            aria-busy={saveState === 'saving' ? 'true' : undefined}
            aria-describedby={!contrastGate.passesAa ? contrastGateId : undefined}
            className="ui-press-primary min-h-11 px-5"
          >
            {saveState === 'saving' ? t.actions.saving : t.actions.save}
          </Button>
        </div>
      </form>
    </section>
  )
}
