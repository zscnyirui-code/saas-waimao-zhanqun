'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import { BrandArchiveCard } from './brand-archive-card'
import { CompanyProfileCard } from './company-profile-card'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { NotificationPrefsCard } from './notification-prefs-card'
import {
  type BrandArchiveDraft,
  type CompanyProfileDraft,
  createInitialBrandArchiveDraft,
  createInitialCompanyProfileDraft,
  createInitialNotifyMatrixRows,
  deriveNotifyRowFromEffective,
  isValidIanaTimeZone,
  type NotifyMatrixRowDraft,
  PROFILE_BRAND_ENDPOINTS,
  PROFILE_BRAND_FONT_FAMILIES,
  PROFILE_NOTIFY_EVENTS,
  type ProfileBrandAccessMode,
  type ProfileBrandFontFamily,
  type ProfileBrandWorkspaceSummary,
  parseEffectivePreferencePayload,
  type QuietHoursDraft,
  redactRawUuids,
  type StoredBrandContrastPair,
  toShortProfileRef,
} from './profile-brand-model'

export interface ProfileBrandWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly workspaceSummary: ProfileBrandWorkspaceSummary
  readonly autoFetch?: boolean
  readonly initialAccessMode?: ProfileBrandAccessMode
  readonly initialCompanyDraft?: Partial<CompanyProfileDraft>
  readonly initialNotifyRows?: readonly NotifyMatrixRowDraft[]
  readonly initialQuietHours?: Partial<QuietHoursDraft>
  readonly initialBrandDraft?: Partial<BrandArchiveDraft>
}

export function ProfileBrandWorkbench({
  locale,
  workspaceSummary,
  autoFetch = true,
  initialAccessMode = 'editable',
  initialCompanyDraft,
  initialNotifyRows,
  initialQuietHours,
  initialBrandDraft,
}: ProfileBrandWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const safeWorkspaceRef = redactRawUuids(workspaceSummary.workspaceShortRef, 'ORG')
  const safeMemberRef = redactRawUuids(workspaceSummary.memberShortRef, 'MBR')

  const [accessMode, setAccessMode] = useState<ProfileBrandAccessMode>(initialAccessMode)
  const [companyDraft, setCompanyDraft] = useState<CompanyProfileDraft>(() => createInitialCompanyProfileDraft(initialCompanyDraft))
  const [notifyRows, setNotifyRows] = useState<NotifyMatrixRowDraft[]>(() => createInitialNotifyMatrixRows(initialNotifyRows))
  const [quietHours, setQuietHours] = useState<QuietHoursDraft>(() => ({
    startHour: initialQuietHours?.startHour ?? 22,
    endHour: initialQuietHours?.endHour ?? 7,
    timeZone: initialQuietHours?.timeZone ?? 'Asia/Shanghai',
  }))
  const [brandDraft, setBrandDraft] = useState<BrandArchiveDraft>(() => createInitialBrandArchiveDraft(initialBrandDraft))
  const [storedContrastPairs, setStoredContrastPairs] = useState<readonly StoredBrandContrastPair[]>([])
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false)
  const [liveAnnouncement, setLiveAnnouncement] = useState('')

  const userEditedCompanyRef = useRef(Boolean(initialCompanyDraft))
  const userEditedNotifyRef = useRef(Boolean(initialNotifyRows || initialQuietHours))
  const userEditedBrandRef = useRef(Boolean(initialBrandDraft))

  const announce = useCallback((text: string) => {
    setLiveAnnouncement(redactRawUuids(text, 'REF'))
  }, [])

  const handleForbiddenDetected = useCallback(() => {
    setAccessMode('forbidden')
  }, [])

  // 当受控或测试模式切换 autoFetch / initialAccessMode / scopeKey 时同步最新干净基线
  useEffect(() => {
    if (!autoFetch && workspaceSummary.scopeKey) {
      setAccessMode(initialAccessMode)
      return
    }
    setAccessMode(initialAccessMode)
  }, [initialAccessMode, autoFetch, workspaceSummary.scopeKey])

  useEffect(() => {
    if (autoFetch || !initialCompanyDraft) return
    setCompanyDraft(createInitialCompanyProfileDraft(initialCompanyDraft))
  }, [autoFetch, initialCompanyDraft])

  useEffect(() => {
    if (autoFetch || !initialQuietHours) return
    setQuietHours({
      startHour: initialQuietHours.startHour ?? 22,
      endHour: initialQuietHours.endHour ?? 7,
      timeZone: initialQuietHours.timeZone ?? 'Asia/Shanghai',
    })
  }, [autoFetch, initialQuietHours])

  useEffect(() => {
    if (autoFetch || !initialBrandDraft) return
    setBrandDraft(createInitialBrandArchiveDraft(initialBrandDraft))
  }, [autoFetch, initialBrandDraft])

  useEffect(() => {
    if (!hasUnsavedEdits || accessMode === 'forbidden') return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [hasUnsavedEdits, accessMode])

  useEffect(() => {
    if (!autoFetch || initialAccessMode === 'forbidden') return
    const controller = new AbortController()
    const { signal } = controller

    const bootstrap = async () => {
      try {
        const [profileRes, factsRes, contrastRes, fontsRes, ...effectiveResList] = await Promise.all([
          fetch(PROFILE_BRAND_ENDPOINTS.companyProfile, { method: 'GET', cache: 'no-store', signal }).catch(() => null),
          fetch(PROFILE_BRAND_ENDPOINTS.numericFacts, { method: 'GET', cache: 'no-store', signal }).catch(() => null),
          fetch(PROFILE_BRAND_ENDPOINTS.brandColorContrast, { method: 'GET', cache: 'no-store', signal }).catch(() => null),
          fetch(PROFILE_BRAND_ENDPOINTS.brandFonts, { method: 'GET', cache: 'no-store', signal }).catch(() => null),
          ...PROFILE_NOTIFY_EVENTS.map((ev) =>
            fetch(`${PROFILE_BRAND_ENDPOINTS.notificationEffective}?eventType=${encodeURIComponent(ev)}`, {
              method: 'GET',
              cache: 'no-store',
              signal,
            }).catch(() => null),
          ),
        ])

        if (signal.aborted) return

        const allResponses = [profileRes, factsRes, contrastRes, fontsRes, ...effectiveResList].filter((item): item is Response => item !== null)
        if (allResponses.some((res) => res.status === 403)) {
          setAccessMode('forbidden')
          return
        }

        if (profileRes?.ok && !userEditedCompanyRef.current) {
          const body: unknown = await profileRes.json().catch(() => null)
          if (body && typeof body === 'object' && 'profile' in body && body.profile && typeof body.profile === 'object') {
            const prof = body.profile as Record<string, unknown>
            const cName = typeof prof.companyName === 'string' ? redactRawUuids(prof.companyName.trim(), 'PRF') : ''
            const regAddr = typeof prof.registeredAddress === 'string' ? redactRawUuids(prof.registeredAddress.trim(), 'PRF') : ''
            const empNum = typeof prof.employeeCount === 'number' && Number.isFinite(prof.employeeCount) ? String(Math.trunc(prof.employeeCount)) : ''
            const yearNum = typeof prof.foundedYear === 'number' && Number.isFinite(prof.foundedYear) ? String(Math.trunc(prof.foundedYear)) : ''
            setCompanyDraft((prev) => ({
              ...prev,
              companyName: prev.companyName || cName,
              registeredAddress: prev.registeredAddress || regAddr,
              employeeCount: prev.employeeCount || empNum,
              foundedYear: prev.foundedYear || yearNum,
            }))
          }
        }

        if (factsRes?.ok && !userEditedCompanyRef.current) {
          const body: unknown = await factsRes.json().catch(() => null)
          if (body && typeof body === 'object' && 'numericFacts' in body && body.numericFacts && typeof body.numericFacts === 'object') {
            const facts = body.numericFacts as Record<string, { n?: unknown } | undefined>
            const empNum = typeof facts.employee_count?.n === 'number' ? String(Math.trunc(facts.employee_count.n)) : undefined
            const yearNum = typeof facts.founded_year?.n === 'number' ? String(Math.trunc(facts.founded_year.n)) : undefined
            setCompanyDraft((prev) => ({
              ...prev,
              employeeCount: prev.employeeCount || empNum || '',
              foundedYear: prev.foundedYear || yearNum || '',
            }))
          }
        }

        if (contrastRes?.ok) {
          const body: unknown = await contrastRes.json().catch(() => null)
          if (body && typeof body === 'object' && 'pairs' in body && Array.isArray((body as Record<string, unknown>).pairs)) {
            const pairs: StoredBrandContrastPair[] = []
            for (const raw of (body as { pairs: unknown[] }).pairs) {
              if (!raw || typeof raw !== 'object') continue
              const rec = raw as Record<string, unknown>
              const status = rec.status === 'pass' || rec.status === 'fail' || rec.status === 'unavailable' ? rec.status : 'unavailable'
              const ratio = typeof rec.ratio === 'number' && Number.isFinite(rec.ratio) ? rec.ratio : null
              if (typeof rec.pair === 'string') {
                pairs.push({ pair: rec.pair, status, ratio })
              }
            }
            setStoredContrastPairs(pairs)
          }
        }

        if (fontsRes?.ok && !userEditedBrandRef.current) {
          const body: unknown = await fontsRes.json().catch(() => null)
          if (body && typeof body === 'object') {
            const rec = body as Record<string, unknown>
            const fontsObj = rec.fonts && typeof rec.fonts === 'object' ? (rec.fonts as Record<string, unknown>) : null
            const headingCandidate = typeof fontsObj?.heading === 'string' ? fontsObj.heading : null
            const bodyCandidate = typeof fontsObj?.body === 'string' ? fontsObj.body : null
            const validHeading =
              headingCandidate && (PROFILE_BRAND_FONT_FAMILIES as readonly string[]).includes(headingCandidate)
                ? (headingCandidate as ProfileBrandFontFamily)
                : null
            const validBody =
              bodyCandidate && (PROFILE_BRAND_FONT_FAMILIES as readonly string[]).includes(bodyCandidate) ? (bodyCandidate as ProfileBrandFontFamily) : null
            const rawUploaded = Array.isArray(rec.uploadedFonts) ? rec.uploadedFonts : []
            const parsedUploaded = rawUploaded
              .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
              .filter((item) => typeof item.fileName === 'string' && /\.woff2$/i.test(item.fileName))
              .map((item) => ({
                shortRef: toShortProfileRef(typeof item.id === 'string' ? item.id : String(item.fileName), 'FNT'),
                fileName: redactRawUuids(String(item.fileName), 'FNT'),
                format: 'woff2' as const,
                byteLength: typeof item.byteLength === 'number' && item.byteLength > 0 ? item.byteLength : 1024,
              }))

            setBrandDraft((prev) => ({
              ...prev,
              headingFont: validHeading ?? prev.headingFont,
              bodyFont: validBody ?? prev.bodyFont,
              uploadedFonts: parsedUploaded.length > 0 ? parsedUploaded : prev.uploadedFonts,
            }))
          }
        }

        if (!userEditedNotifyRef.current) {
          const nextRows: NotifyMatrixRowDraft[] = []
          let primaryQuietStart: number | null = null
          let primaryQuietEnd: number | null = null
          let primaryTz: string | null = null

          for (let i = 0; i < PROFILE_NOTIFY_EVENTS.length; i++) {
            const eventKey = PROFILE_NOTIFY_EVENTS[i]
            if (!eventKey) continue
            const res = effectiveResList[i]
            if (!res?.ok) {
              nextRows.push(deriveNotifyRowFromEffective(eventKey, null))
              continue
            }
            const parsed = parseEffectivePreferencePayload(await res.json().catch(() => null))
            if (!parsed.ok) {
              nextRows.push(deriveNotifyRowFromEffective(eventKey, null))
              continue
            }
            if (eventKey === 'inquiry.received') {
              primaryQuietStart = parsed.value.quietStartMinute
              primaryQuietEnd = parsed.value.quietEndMinute
              primaryTz = parsed.value.timeZone
            }
            nextRows.push(deriveNotifyRowFromEffective(eventKey, parsed.value))
          }

          if (signal.aborted) return
          if (nextRows.length === PROFILE_NOTIFY_EVENTS.length) {
            setNotifyRows(nextRows)
          }
          setQuietHours((prev) => ({
            startHour: primaryQuietStart !== null ? Math.floor(primaryQuietStart / 60) : prev.startHour,
            endHour: primaryQuietEnd !== null ? Math.floor(primaryQuietEnd / 60) : prev.endHour,
            timeZone: primaryTz && isValidIanaTimeZone(primaryTz) ? primaryTz : prev.timeZone,
          }))
        }
      } catch {
        // 单接口异常保持可编辑草稿，不在初始化阶段阻断商户录入
      }
    }

    void bootstrap()
    return () => controller.abort()
  }, [autoFetch, initialAccessMode])

  return (
    <div data-workbench="settings-profile-brand" data-access-state={accessMode} className="w-full min-w-0 space-y-6">
      <p role="status" aria-live="polite" className="sr-only">
        {liveAnnouncement}
      </p>

      {/* 脱敏租户与成员标识栏（绝不暴露 36 位原始 UUID） */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-3 shadow-[var(--shadow-card)]">
        <dl className="flex flex-wrap items-center gap-x-5 gap-y-1.5 type-caption">
          <div className="inline-flex items-center gap-1.5">
            <dt className="text-ink-muted">{copy.workspaceBar.workspaceLabel}:</dt>
            <dd className="font-mono font-medium text-ink">{safeWorkspaceRef}</dd>
          </div>
          <div className="inline-flex items-center gap-1.5">
            <dt className="text-ink-muted">{copy.workspaceBar.memberLabel}:</dt>
            <dd className="font-mono font-medium text-ink">{safeMemberRef}</dd>
          </div>
        </dl>
        <span className="inline-flex items-center rounded-full bg-surface-muted px-3 py-1 type-caption font-medium text-ink-muted">
          {copy.workspaceBar.scopeBadge}
        </span>
      </div>

      {accessMode === 'forbidden' ? (
        <section
          role="status"
          data-forbidden-banner="true"
          className="min-w-0 space-y-2 rounded-[var(--radius-card)] border border-warn/35 bg-warn-soft p-5 shadow-[var(--shadow-card)]"
        >
          <span className="inline-flex items-center rounded-full border border-warn/30 bg-surface px-3 py-0.5 type-caption font-medium text-warn">
            {copy.forbidden.badge}
          </span>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.forbidden.title}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.forbidden.description}</p>
        </section>
      ) : (
        <>
          <CompanyProfileCard
            copy={copy}
            draft={companyDraft}
            onDraftChange={(next) => {
              userEditedCompanyRef.current = true
              setHasUnsavedEdits(true)
              setCompanyDraft(next)
            }}
            onForbiddenDetected={handleForbiddenDetected}
            onAnnounce={announce}
          />

          <NotificationPrefsCard
            copy={copy}
            rows={notifyRows}
            quietHours={quietHours}
            onRowsChange={(next) => {
              userEditedNotifyRef.current = true
              setHasUnsavedEdits(true)
              setNotifyRows(next)
            }}
            onQuietHoursChange={(next) => {
              userEditedNotifyRef.current = true
              setHasUnsavedEdits(true)
              setQuietHours(next)
            }}
            onForbiddenDetected={handleForbiddenDetected}
            onAnnounce={announce}
          />

          <BrandArchiveCard
            copy={copy}
            draft={brandDraft}
            storedContrastPairs={storedContrastPairs}
            onDraftChange={(next) => {
              userEditedBrandRef.current = true
              setHasUnsavedEdits(true)
              setBrandDraft(next)
            }}
            onStoredContrastPairsChange={setStoredContrastPairs}
            onForbiddenDetected={handleForbiddenDetected}
            onAnnounce={announce}
          />
        </>
      )}
    </div>
  )
}
