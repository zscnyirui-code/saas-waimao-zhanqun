'use client'

import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'
import { onboardingSessionReceiptSchema, type UnsavedSave, useOnboardingStep1Session } from './onboarding-step1-context'

const CONFIRM_TIMEOUT_MS = 15_000
const PACK_CODE_RE = /^[a-z][a-z0-9_]{1,39}$/
const BUSINESS_TYPE_KEYS = ['oem', 'hybrid', 'brand'] as const
type BusinessTypeKey = (typeof BUSINESS_TYPE_KEYS)[number]

const packCodeSchema = z.string().regex(PACK_CODE_RE)
const nonBlankTextSchema = z.string().regex(/[^ ]/)
const directoryPageSchema = z.object({
  packs: z.array(z.object({ code: packCodeSchema, names: z.object({ en: nonBlankTextSchema, 'zh-CN': nonBlankTextSchema }) })).max(20),
  nextCursor: packCodeSchema.nullable(),
})
const confirmReceiptSchema = z.strictObject({
  changed: z.boolean(),
})

type PublishedPackItem = z.infer<typeof directoryPageSchema>['packs'][number]

type AlertReason =
  | 'missing-session'
  | 'missing-selection'
  | 'login'
  | 'forbidden'
  | 'not-found'
  | 'conflict'
  | 'precondition'
  | 'invalid-receipt'
  | 'timeout'
  | 'failed'

type ConfirmState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'dirty' }
  | { readonly phase: 'saving' }
  | { readonly phase: 'saved'; readonly sessionId: string; readonly industryCode: string; readonly businessType: BusinessTypeKey }
  | { readonly phase: 'error'; readonly reason: AlertReason }

function parseDirectoryPage(raw: unknown, after: string | null) {
  const result = directoryPageSchema.parse(raw)
  let last = after ?? ''
  for (const pack of result.packs) {
    if (pack.code <= last) throw new Error('Invalid directory order')
    last = pack.code
  }
  if (result.nextCursor !== null && (result.packs.length !== 20 || result.nextCursor !== last)) {
    throw new Error('Invalid directory cursor')
  }
  return result
}

export function OnboardingIndustryConfirm({
  locale,
  onContinue,
  unsaved,
  stored = false,
}: {
  readonly locale: 'en' | 'zh-CN'
  readonly onContinue: () => void
  readonly unsaved?: UnsavedSave
  /** the server already holds the industry and business type; neither can be confirmed a second time */
  readonly stored?: boolean
}) {
  const copy = (locale === 'en' ? en : zhCN).l09
  const t = copy.confirm
  const step1Session = useOnboardingStep1Session()
  const activeSession = step1Session?.session ?? null

  const [packs, setPacks] = useState<PublishedPackItem[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [packsLoaded, setPacksLoaded] = useState(false)
  const [loadingPacks, setLoadingPacks] = useState(false)

  const [selectedIndustryCode, setSelectedIndustryCode] = useState('')
  const [selectedBusinessType, setSelectedBusinessType] = useState<BusinessTypeKey | ''>('')
  const [confirmState, setConfirmState] = useState<ConfirmState>({ phase: 'idle' })

  const packPendingRef = useRef<AbortController | null>(null)
  const savePendingRef = useRef<AbortController | null>(null)
  const latestSelectionRef = useRef({ industryCode: '', businessType: '' })

  useEffect(() => {
    latestSelectionRef.current = { industryCode: selectedIndustryCode, businessType: selectedBusinessType }
  }, [selectedIndustryCode, selectedBusinessType])

  useEffect(
    () => () => {
      packPendingRef.current?.abort()
      savePendingRef.current?.abort()
    },
    [],
  )

  const isBusy = loadingPacks || confirmState.phase === 'saving'

  function handleSelectIndustry(code: string) {
    setSelectedIndustryCode(code)
    setConfirmState((prev) => (prev.phase === 'idle' ? prev : { phase: 'dirty' }))
  }

  function handleSelectBusinessType(model: BusinessTypeKey) {
    setSelectedBusinessType(model)
    setConfirmState((prev) => (prev.phase === 'idle' ? prev : { phase: 'dirty' }))
  }

  /** true once the options are on screen */
  async function loadPublishedPacks(after: string | null): Promise<boolean> {
    if (packPendingRef.current || savePendingRef.current) return false
    const controller = new AbortController()
    const { signal } = controller
    packPendingRef.current = controller
    setLoadingPacks(true)
    if (confirmState.phase === 'error') setConfirmState({ phase: 'dirty' })

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, CONFIRM_TIMEOUT_MS)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })

    try {
      const query = new URLSearchParams({ limit: '20' })
      if (after !== null) query.set('after', after)
      const response = await fetch(`/api/merchant/industry-packs?${query}`, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      })
      if (signal.aborted) {
        if (timedOut) setConfirmState({ phase: 'error', reason: 'timeout' })
        return false
      }
      if (response.status === 401) {
        setConfirmState({ phase: 'error', reason: 'login' })
        return false
      }
      if (response.status === 403) {
        setConfirmState({ phase: 'error', reason: 'forbidden' })
        return false
      }
      if (response.status !== 200) {
        setConfirmState({ phase: 'error', reason: 'failed' })
        return false
      }
      const parsed = parseDirectoryPage(await response.json(), after)
      if (signal.aborted) return false
      setPacks((prev) => {
        if (after === null) return parsed.packs
        const existing = new Set(prev.map((p) => p.code))
        return [...prev, ...parsed.packs.filter((p) => !existing.has(p.code))]
      })
      setNextCursor(parsed.nextCursor)
      setPacksLoaded(true)
      return true
    } catch {
      if (timedOut) setConfirmState({ phase: 'error', reason: 'timeout' })
      else if (!signal.aborted) setConfirmState({ phase: 'error', reason: 'failed' })
      return false
    } finally {
      clearTimeout(timer)
      if (packPendingRef.current === controller) packPendingRef.current = null
      setLoadingPacks(false)
    }
  }

  async function handleConfirmSubmit(): Promise<boolean> {
    if (savePendingRef.current || packPendingRef.current) return false

    if (!activeSession || activeSession.status !== 'IN_PROGRESS') {
      setConfirmState({ phase: 'error', reason: 'missing-session' })
      return false
    }

    const hasValidPack = PACK_CODE_RE.test(selectedIndustryCode) && packs.some((pack) => pack.code === selectedIndustryCode)
    const hasValidModel = selectedBusinessType !== '' && BUSINESS_TYPE_KEYS.includes(selectedBusinessType)

    if (!hasValidPack || !hasValidModel) {
      // options that did not load keep their own message: there is nothing to choose from yet
      if (!packsLoaded && !(await loadPublishedPacks(null))) return false
      setConfirmState({ phase: 'error', reason: 'missing-selection' })
      return false
    }

    const targetSessionId = activeSession.id
    const targetIndustryCode = selectedIndustryCode
    const targetBusinessType = selectedBusinessType

    const controller = new AbortController()
    const { signal } = controller
    savePendingRef.current = controller
    setConfirmState({ phase: 'saving' })

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, CONFIRM_TIMEOUT_MS)
    signal.addEventListener('abort', () => clearTimeout(timer), { once: true })

    try {
      const confirmRes = await fetch('/api/onboarding/industry', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: targetSessionId,
          industryCode: targetIndustryCode,
          businessType: targetBusinessType,
        }),
        signal,
      })
      if (signal.aborted) {
        if (timedOut) setConfirmState({ phase: 'error', reason: 'timeout' })
        return false
      }

      if (confirmRes.status === 401) {
        setConfirmState({ phase: 'error', reason: 'login' })
        return false
      }
      if (confirmRes.status === 403) {
        setConfirmState({ phase: 'error', reason: 'forbidden' })
        return false
      }
      if (confirmRes.status === 404) {
        setConfirmState({ phase: 'error', reason: 'not-found' })
        return false
      }
      if (confirmRes.status === 409) {
        setConfirmState({ phase: 'error', reason: 'conflict' })
        return false
      }
      if (confirmRes.status === 412) {
        setConfirmState({ phase: 'error', reason: 'precondition' })
        return false
      }
      if (confirmRes.status !== 200) {
        setConfirmState({ phase: 'error', reason: 'failed' })
        return false
      }

      const confirmParsed = confirmReceiptSchema.safeParse(await confirmRes.json().catch(() => null))
      if (!confirmParsed.success) {
        setConfirmState({ phase: 'error', reason: 'invalid-receipt' })
        return false
      }

      // 复核同源开通会话回执：必须属于同一 sessionId 且服务端已推进到 MARKETS
      const sessionRes = await fetch('/api/onboarding/session', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      })
      if (signal.aborted) {
        if (timedOut) setConfirmState({ phase: 'error', reason: 'timeout' })
        return false
      }
      if (sessionRes.status === 401) {
        setConfirmState({ phase: 'error', reason: 'login' })
        return false
      }
      if (sessionRes.status === 403) {
        setConfirmState({ phase: 'error', reason: 'forbidden' })
        return false
      }
      if (sessionRes.status !== 200) {
        setConfirmState({ phase: 'error', reason: 'invalid-receipt' })
        return false
      }

      const sessionParsed = onboardingSessionReceiptSchema.safeParse(await sessionRes.json().catch(() => null))
      if (!sessionParsed.success) {
        setConfirmState({ phase: 'error', reason: 'invalid-receipt' })
        return false
      }

      const verified = sessionParsed.data.session
      if (
        verified.id !== targetSessionId ||
        verified.status !== 'IN_PROGRESS' ||
        verified.currentStep !== 'MARKETS' ||
        !verified.completedSteps.includes('INDUSTRY')
      ) {
        setConfirmState({ phase: 'error', reason: 'invalid-receipt' })
        return false
      }

      step1Session?.setSession(verified)

      if (latestSelectionRef.current.industryCode !== targetIndustryCode || latestSelectionRef.current.businessType !== targetBusinessType) {
        setConfirmState({ phase: 'dirty' })
        return false
      }

      setConfirmState({
        phase: 'saved',
        sessionId: targetSessionId,
        industryCode: targetIndustryCode,
        businessType: targetBusinessType,
      })
      return true
    } catch {
      if (timedOut) setConfirmState({ phase: 'error', reason: 'timeout' })
      else if (!signal.aborted) setConfirmState({ phase: 'error', reason: 'failed' })
      return false
    } finally {
      clearTimeout(timer)
      if (savePendingRef.current === controller) savePendingRef.current = null
    }
  }

  const isSavedAndCurrent =
    confirmState.phase === 'saved' &&
    activeSession?.id === confirmState.sessionId &&
    selectedIndustryCode === confirmState.industryCode &&
    selectedBusinessType === confirmState.businessType

  const isResumedAtMarkets =
    confirmState.phase === 'idle' &&
    activeSession !== null &&
    activeSession.status === 'IN_PROGRESS' &&
    activeSession.currentStep === 'MARKETS' &&
    activeSession.completedSteps.includes('INDUSTRY')

  const canContinue = isSavedAndCurrent || isResumedAtMarkets

  // Read by the wizard's Next button: the save to run first while a choice here is not stored
  useEffect(() => {
    const chosen = selectedIndustryCode !== '' || selectedBusinessType !== ''
    if (unsaved) unsaved.current = () => (chosen && !isSavedAndCurrent ? handleConfirmSubmit() : Promise.resolve(true))
    return () => {
      if (unsaved) unsaved.current = null
    }
  })

  const proceed = canContinue ? (
    <Button type="button" variant="outline" data-onboarding-confirm-action="continue" className="min-h-11 max-w-full whitespace-normal" onClick={onContinue}>
      {t.proceed}
    </Button>
  ) : null

  if (stored) return proceed ? <div data-onboarding-industry-confirm="">{proceed}</div> : null

  return (
    <div data-onboarding-industry-confirm="" className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 text-sm text-ink">
      <div className="space-y-1">
        <p className="font-medium text-ink">{t.heading}</p>
        <p className="text-xs text-ink-muted">{t.help}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          type="button"
          variant="outline"
          data-onboarding-confirm-action="load-packs"
          className="min-h-11 max-w-full whitespace-normal"
          aria-busy={loadingPacks}
          aria-disabled={isBusy || undefined}
          onClick={() => void loadPublishedPacks(null)}
        >
          {t.loadPacks}
        </Button>
        {nextCursor !== null ? (
          <Button
            type="button"
            variant="outline"
            data-onboarding-confirm-action="load-more-packs"
            className="min-h-11 max-w-full whitespace-normal"
            aria-busy={loadingPacks}
            aria-disabled={isBusy || undefined}
            onClick={() => void loadPublishedPacks(nextCursor)}
          >
            {t.loadMorePacks}
          </Button>
        ) : null}
      </div>

      {packsLoaded ? (
        packs.length > 0 ? (
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-ink">{t.packLegend}</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {packs.map((pack) => (
                <label
                  key={pack.code}
                  className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                >
                  <input
                    type="radio"
                    name="onboarding-published-industry"
                    value={pack.code}
                    checked={selectedIndustryCode === pack.code}
                    disabled={isBusy}
                    onChange={() => handleSelectIndustry(pack.code)}
                    className="size-4 accent-brand"
                  />
                  <bdi lang={locale} dir="auto" translate="no">
                    {pack.names[locale]}
                  </bdi>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="text-xs text-ink-muted">{t.emptyPacks}</p>
        )
      ) : null}

      <fieldset className="space-y-2">
        <legend className="text-xs font-medium text-ink">{t.businessTypeLegend}</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {BUSINESS_TYPE_KEYS.map((key) => (
            <label
              key={key}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
            >
              <input
                type="radio"
                name="onboarding-business-type"
                value={key}
                checked={selectedBusinessType === key}
                disabled={isBusy}
                onChange={() => handleSelectBusinessType(key)}
                className="size-4 accent-brand"
              />
              <span>{copy.models[key]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          type="button"
          data-onboarding-confirm-action="submit"
          className="min-h-11 max-w-full whitespace-normal"
          aria-busy={confirmState.phase === 'saving'}
          aria-disabled={isBusy || undefined}
          onClick={() => void handleConfirmSubmit()}
        >
          {t.submit}
        </Button>
        {proceed}
      </div>

      {loadingPacks || confirmState.phase === 'saving' ? (
        <p role="status" data-onboarding-confirm-status="loading" className="text-xs text-ink-muted">
          {loadingPacks ? t.loadingPacks : t.saving}
        </p>
      ) : null}

      {isSavedAndCurrent ? (
        <p
          role="status"
          data-onboarding-confirm-status="saved"
          className="rounded-[var(--radius-control)] border border-ok bg-ok-soft px-3 py-2 text-xs font-medium text-ok"
        >
          {t.saved}
        </p>
      ) : null}

      {confirmState.phase === 'error' ? (
        <p
          role="alert"
          data-onboarding-confirm-alert={confirmState.reason}
          className="rounded-[var(--radius-control)] border border-danger px-3 py-2 text-xs text-danger"
        >
          {confirmState.reason === 'login' ? (
            <a className="inline-flex min-h-11 items-center text-brand underline" href="/login">
              {t.errors.login}
            </a>
          ) : (
            t.errors[confirmState.reason]
          )}
        </p>
      ) : null}
    </div>
  )
}
