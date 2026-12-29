'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  buildPaymentMethodsPutPayload,
  type CompanyTermFacts,
  type CompanyWorkbenchLocale,
  classifyCompanyHttpError,
  createDraftFromExpectedStory,
  extractCompanyTermFacts,
  extractConfirmedCompanyCertifications,
  type Incoterm2020Code,
  isStoryDraftDirty,
  MOQ_UNIT_OPTIONS,
  type MoqUnitOption,
  mergeStoryDraftOntoLatestBaseline,
  parseIncotermsSnapshotResponse,
  parseNumericFactsResponse,
  parsePaymentMethodsPutResponse,
  parsePendingSyncPagesResponse,
  parseStoryConfirmResponse,
  parseStoryEditBaselineResponse,
  parseTradeTermsResponse,
  resolveEditableStoryLocales,
  type TradeTermsFieldErrorCode,
  type TradeTermsFieldKey,
  validateAndBuildStoryConfirmPayload,
  validateCustomPaymentMethod,
  validateTradeTermsForm,
} from './company-story-tradeterms-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { type NumericFactsLoadState, NumericFactsSyncSection, type PendingSyncLoadState } from './numeric-facts-sync-section'
import { type StoryBaselineLoadState, StoryBaselineSection, type StorySaveFeedbackState } from './story-baseline-section'
import { StoryPagePanel } from './story-page-panel'
import { type CustomPaymentErrorCode, type TradeTermsLoadState, type TradeTermsSaveFeedbackState, TradeTermsSection } from './trade-terms-section'

export interface CompanyStoryTradeTermsWorkbenchProps {
  readonly locale: CompanyWorkbenchLocale
}

export function CompanyStoryTradeTermsWorkbench({ locale }: CompanyStoryTradeTermsWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const mountedRef = useRef<boolean>(true)
  const storyReqSeqRef = useRef<number>(0)
  const tradeReqSeqRef = useRef<number>(0)
  const factsReqSeqRef = useRef<number>(0)
  const syncReqSeqRef = useRef<number>(0)

  const [storyLoadState, setStoryLoadState] = useState<StoryBaselineLoadState>({ status: 'loading' })
  const [storySaveState, setStorySaveState] = useState<StorySaveFeedbackState>({ status: 'idle' })
  const [expectedStory, setExpectedStory] = useState<Record<string, string>>({})
  const [expectedRevision, setExpectedRevision] = useState<string>('')
  const [draftStory, setDraftStory] = useState<Record<string, string>>({})
  const [activeStoryLocale, setActiveStoryLocale] = useState<string>(locale)

  const expectedStoryRef = useRef<Record<string, string>>({})
  const draftStoryRef = useRef<Record<string, string>>({})
  expectedStoryRef.current = expectedStory
  draftStoryRef.current = draftStory

  const [tradeLoadState, setTradeLoadState] = useState<TradeTermsLoadState>({ status: 'loading' })
  const [tradeSaveState, setTradeSaveState] = useState<TradeTermsSaveFeedbackState>({ status: 'idle' })
  const [expectedPaymentMethods, setExpectedPaymentMethods] = useState<readonly string[] | null>(null)
  const [selectedIncoterms, setSelectedIncoterms] = useState<readonly Incoterm2020Code[]>([])
  const [moqText, setMoqText] = useState<string>('')
  const [moqUnit, setMoqUnit] = useState<MoqUnitOption>('pcs')
  const [leadTimeDaysText, setLeadTimeDaysText] = useState<string>('')
  const termFactsRef = useRef<CompanyTermFacts>({})
  const [paymentMethods, setPaymentMethods] = useState<readonly string[]>([])
  const [customPaymentInput, setCustomPaymentInput] = useState<string>('')
  const [tradeFieldErrors, setTradeFieldErrors] = useState<Partial<Record<TradeTermsFieldKey, TradeTermsFieldErrorCode>>>({})
  const [customPaymentError, setCustomPaymentError] = useState<CustomPaymentErrorCode | null>(null)

  const [numericFactsState, setNumericFactsState] = useState<NumericFactsLoadState>({ status: 'loading' })
  const [pendingSyncState, setPendingSyncState] = useState<PendingSyncLoadState>({ status: 'loading' })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadStoryBaseline = useCallback(async (mode: 'initial' | 'reload' | 'merge' = 'initial') => {
    const seq = ++storyReqSeqRef.current
    if (mode === 'initial') {
      setStoryLoadState({ status: 'loading' })
    } else {
      setStoryLoadState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    }
    try {
      const res = await fetch('/api/company/story/edit-baseline', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current || seq !== storyReqSeqRef.current) return
      if (res.status === 404) {
        setStoryLoadState({ status: 'missing_profile' })
        setStorySaveState({ status: 'idle' })
        return
      }
      if (!res.ok) {
        setStoryLoadState({ status: 'degraded', errorKind: classifyCompanyHttpError(res.status) })
        return
      }
      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current || seq !== storyReqSeqRef.current) return
      const parsed = parseStoryEditBaselineResponse(raw)
      if (!parsed) {
        setStoryLoadState({ status: 'degraded', errorKind: 'external_unavailable' })
        return
      }

      if (mode === 'merge') {
        const merged = mergeStoryDraftOntoLatestBaseline({
          previousExpectedStory: expectedStoryRef.current,
          currentDraftStory: draftStoryRef.current,
          latestExpectedStory: parsed.expectedStory,
          latestRevision: parsed.expectedRevision,
        })
        setExpectedStory(merged.expectedStory)
        setExpectedRevision(merged.expectedRevision)
        setDraftStory(merged.draftStory)
        setStoryLoadState({ status: 'ready' })
        setStorySaveState({ status: 'merged_ready', conflictingLocales: merged.conflictingLocales })
      } else {
        const nextDraft = createDraftFromExpectedStory(parsed.expectedStory)
        setExpectedStory(parsed.expectedStory)
        setExpectedRevision(parsed.expectedRevision)
        setDraftStory(nextDraft)
        setStoryLoadState({ status: 'ready' })
        setStorySaveState({ status: 'idle' })
      }
    } catch {
      if (mountedRef.current && seq === storyReqSeqRef.current) {
        setStoryLoadState({ status: 'degraded', errorKind: 'external_unavailable' })
      }
    }
  }, [])

  const loadTradeTerms = useCallback(async (keepMounted = false) => {
    const seq = ++tradeReqSeqRef.current
    if (!keepMounted) {
      setTradeLoadState({ status: 'loading' })
    } else {
      setTradeLoadState((prev) => (prev.status === 'ready' ? prev : { status: 'loading' }))
    }
    try {
      const res = await fetch('/api/company/trade-terms', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current || seq !== tradeReqSeqRef.current) return
      if (!res.ok) {
        setTradeLoadState({ status: 'degraded', errorKind: classifyCompanyHttpError(res.status) })
        return
      }
      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current || seq !== tradeReqSeqRef.current) return
      const parsed = parseTradeTermsResponse(raw)
      if (!parsed) {
        setTradeLoadState({ status: 'degraded', errorKind: 'external_unavailable' })
        return
      }

      setExpectedPaymentMethods(parsed.expectedPaymentMethods)
      setSelectedIncoterms(parsed.incoterms)
      setPaymentMethods(parsed.paymentMethods)
      setTradeFieldErrors({})
      setCustomPaymentError(null)
      setTradeSaveState({ status: 'idle' })
      setTradeLoadState({ status: 'ready', snapshot: parsed })
    } catch {
      if (mountedRef.current && seq === tradeReqSeqRef.current) {
        setTradeLoadState({ status: 'degraded', errorKind: 'external_unavailable' })
      }
    }
  }, [])

  const loadNumericFacts = useCallback(async () => {
    const seq = ++factsReqSeqRef.current
    setNumericFactsState({ status: 'loading' })
    try {
      const [numericRes, companyFactsRes] = await Promise.all([
        fetch('/api/company/numeric-facts', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
        }),
        fetch('/api/merchant/facts?subjectType=COMPANY', {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
        }).catch(() => null),
      ])

      if (!mountedRef.current || seq !== factsReqSeqRef.current) return
      if (!numericRes.ok) {
        setNumericFactsState({ status: 'degraded', errorKind: classifyCompanyHttpError(numericRes.status) })
        return
      }

      const numericRaw: unknown = await numericRes.json().catch(() => null)
      if (!mountedRef.current || seq !== factsReqSeqRef.current) return
      const parsedFacts = parseNumericFactsResponse(numericRaw)
      if (!parsedFacts) {
        setNumericFactsState({ status: 'degraded', errorKind: 'external_unavailable' })
        return
      }

      let certifications: ReturnType<typeof extractConfirmedCompanyCertifications> = []
      if (companyFactsRes?.ok) {
        const companyFactsRaw: unknown = await companyFactsRes.json().catch(() => null)
        certifications = extractConfirmedCompanyCertifications(companyFactsRaw)
        const termFacts = extractCompanyTermFacts(companyFactsRaw)
        termFactsRef.current = termFacts
        if (mountedRef.current && seq === factsReqSeqRef.current) {
          const { moq, leadTimeDays } = termFacts
          if (moq) {
            setMoqText((prev) => prev || String(moq.n))
            const unit = MOQ_UNIT_OPTIONS.find((option) => option === moq.unit)
            if (unit) setMoqUnit(unit)
          }
          if (leadTimeDays) setLeadTimeDaysText((prev) => prev || String(leadTimeDays.n))
        }
      }

      if (!mountedRef.current || seq !== factsReqSeqRef.current) return
      setNumericFactsState({
        status: 'ready',
        facts: parsedFacts,
        certifications,
      })
    } catch {
      if (mountedRef.current && seq === factsReqSeqRef.current) {
        setNumericFactsState({ status: 'degraded', errorKind: 'external_unavailable' })
      }
    }
  }, [])

  const loadPendingSyncPages = useCallback(async (afterCursor: string | null) => {
    const seq = ++syncReqSeqRef.current
    if (afterCursor === null) {
      setPendingSyncState({ status: 'loading' })
    } else {
      setPendingSyncState((prev) => (prev.status === 'ready' ? { ...prev, loadingMore: true } : prev))
    }

    try {
      const endpoint = afterCursor === null ? '/api/company/pending-sync-pages' : `/api/company/pending-sync-pages?after=${encodeURIComponent(afterCursor)}`
      const res = await fetch(endpoint, {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      })
      if (!mountedRef.current || seq !== syncReqSeqRef.current) return
      if (!res.ok) {
        setPendingSyncState({ status: 'degraded', errorKind: classifyCompanyHttpError(res.status) })
        return
      }
      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current || seq !== syncReqSeqRef.current) return
      const batch = parsePendingSyncPagesResponse(raw)
      if (!batch) {
        setPendingSyncState({ status: 'degraded', errorKind: 'external_unavailable' })
        return
      }

      setPendingSyncState((prev) => {
        if (afterCursor !== null && prev.status === 'ready') {
          const existingKeys = new Set(prev.pages.map((p) => `${p.route}:${p.draftVersion}`))
          const appended = [...prev.pages]
          for (const page of batch.pages) {
            const key = `${page.route}:${page.draftVersion}`
            if (!existingKeys.has(key)) {
              existingKeys.add(key)
              appended.push(page)
            }
          }
          return {
            status: 'ready',
            pages: appended,
            nextCursor: batch.nextCursor,
            loadingMore: false,
          }
        }
        return {
          status: 'ready',
          pages: batch.pages,
          nextCursor: batch.nextCursor,
          loadingMore: false,
        }
      })
    } catch {
      if (mountedRef.current && seq === syncReqSeqRef.current) {
        setPendingSyncState({ status: 'degraded', errorKind: 'external_unavailable' })
      }
    }
  }, [])

  useEffect(() => {
    void Promise.allSettled([loadStoryBaseline('initial'), loadTradeTerms(false), loadNumericFacts(), loadPendingSyncPages(null)])
  }, [loadStoryBaseline, loadTradeTerms, loadNumericFacts, loadPendingSyncPages])

  const handleRefreshAll = () => {
    void Promise.allSettled([loadStoryBaseline('reload'), loadTradeTerms(true), loadNumericFacts(), loadPendingSyncPages(null)])
  }

  const editableLocales = resolveEditableStoryLocales(expectedStory, draftStory)
  const storyDirty = isStoryDraftDirty(expectedStory, draftStory)

  const handleChangeStoryText = (targetLocale: string, text: string) => {
    setDraftStory((prev) => ({ ...prev, [targetLocale]: text }))
    setStorySaveState((prev) => (prev.status === 'validation_error' || prev.status === 'confirmed' ? { status: 'idle' } : prev))
  }

  const handleResetStory = () => {
    setDraftStory(createDraftFromExpectedStory(expectedStory))
    setStorySaveState({ status: 'idle' })
  }

  const handleConfirmStory = async () => {
    if (storySaveState.status === 'saving') return
    const check = validateAndBuildStoryConfirmPayload({
      expectedStory,
      draftStory,
      expectedRevision,
    })
    if (!check.ok) {
      if (check.offendingLocale) {
        setActiveStoryLocale(check.offendingLocale)
      }
      setStorySaveState({
        status: 'validation_error',
        errorCode: check.errorCode,
        offendingLocale: check.offendingLocale,
      })
      return
    }

    setStorySaveState({ status: 'saving' })
    try {
      const res = await fetch('/api/company/story/confirm', {
        method: 'POST',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(check.payload),
      })
      if (!mountedRef.current) return
      if (res.status === 409) {
        setStorySaveState({ status: 'conflict' })
        return
      }
      if (!res.ok) {
        setStorySaveState({ status: 'failed', errorKind: classifyCompanyHttpError(res.status) })
        return
      }
      const raw: unknown = await res.json().catch(() => null)
      if (!mountedRef.current) return
      const receipt = parseStoryConfirmResponse(raw)
      if (!receipt) {
        setStorySaveState({ status: 'failed', errorKind: 'external_unavailable' })
        return
      }

      setExpectedStory(check.payload.story)
      setExpectedRevision(receipt.revision)
      setDraftStory(createDraftFromExpectedStory(check.payload.story))
      setStorySaveState({ status: 'confirmed', changed: receipt.changed })
      void loadPendingSyncPages(null)
    } catch {
      if (mountedRef.current) {
        setStorySaveState({ status: 'failed', errorKind: 'external_unavailable' })
      }
    }
  }

  const handleToggleIncoterm = (code: Incoterm2020Code) => {
    setSelectedIncoterms((prev) => (prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code]))
    setTradeFieldErrors((prev) => {
      if (!prev.incoterms) return prev
      const { incoterms: _omitted, ...rest } = prev
      return rest
    })
    setTradeSaveState((prev) => (prev.status === 'saved' ? { status: 'idle' } : prev))
  }

  const handleChangeMoqText = (val: string) => {
    setMoqText(val)
    setTradeFieldErrors((prev) => {
      if (!prev.moq) return prev
      const { moq: _omitted, ...rest } = prev
      return rest
    })
  }

  const handleChangeLeadTimeDays = (val: string) => {
    setLeadTimeDaysText(val)
    setTradeFieldErrors((prev) => {
      if (!prev.leadTimeDays) return prev
      const { leadTimeDays: _omitted, ...rest } = prev
      return rest
    })
  }

  const handleTogglePresetPaymentMethod = (method: string) => {
    setPaymentMethods((prev) => (prev.includes(method) ? prev.filter((item) => item !== method) : [...prev, method]))
    setTradeFieldErrors((prev) => {
      if (!prev.paymentMethods) return prev
      const { paymentMethods: _omitted, ...rest } = prev
      return rest
    })
    setTradeSaveState((prev) => (prev.status === 'saved' ? { status: 'idle' } : prev))
  }

  const handleAddCustomPaymentMethod = () => {
    const check = validateCustomPaymentMethod(customPaymentInput, paymentMethods)
    if (!check.ok) {
      setCustomPaymentError(check.errorCode)
      return
    }
    setPaymentMethods((prev) => [...prev, check.label])
    setCustomPaymentInput('')
    setCustomPaymentError(null)
    setTradeFieldErrors((prev) => {
      if (!prev.paymentMethods) return prev
      const { paymentMethods: _omitted, ...rest } = prev
      return rest
    })
    setTradeSaveState((prev) => (prev.status === 'saved' ? { status: 'idle' } : prev))
  }

  const handleRemovePaymentMethod = (method: string) => {
    setPaymentMethods((prev) => prev.filter((item) => item !== method))
    setTradeSaveState((prev) => (prev.status === 'saved' ? { status: 'idle' } : prev))
  }

  const handleSubmitTradeTerms = async () => {
    if (tradeSaveState.status === 'saving') return
    const validation = validateTradeTermsForm({
      incoterms: selectedIncoterms,
      moqText,
      moqUnit,
      leadTimeDaysText,
      paymentMethods,
    })
    if (!validation.valid) {
      setTradeFieldErrors(validation.errors)
      return
    }

    setTradeFieldErrors({})
    setCustomPaymentError(null)
    setTradeSaveState({ status: 'saving' })

    try {
      const pmPayload = buildPaymentMethodsPutPayload({
        expectedPaymentMethods,
        paymentMethods: validation.normalized.paymentMethods,
      })
      const pmRes = await fetch('/api/company/trade-terms/payment-methods', {
        method: 'PUT',
        mode: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pmPayload),
      })
      if (!mountedRef.current) return
      if (pmRes.status === 409) {
        setTradeSaveState({ status: 'conflict' })
        return
      }
      if (!pmRes.ok) {
        setTradeSaveState({ status: 'failed', errorKind: classifyCompanyHttpError(pmRes.status) })
        return
      }
      const pmRaw: unknown = await pmRes.json().catch(() => null)
      if (!mountedRef.current) return
      const pmReceipt = parsePaymentMethodsPutResponse(pmRaw)
      if (!pmReceipt) {
        setTradeSaveState({ status: 'failed', errorKind: 'external_unavailable' })
        return
      }

      setExpectedPaymentMethods(pmReceipt.paymentMethods)
      setPaymentMethods(pmReceipt.paymentMethods ? [...pmReceipt.paymentMethods] : [])

      let incotermsSynced = false
      const incoGetRes = await fetch('/api/merchant/company/trade-terms/incoterms', {
        method: 'GET',
        mode: 'same-origin',
        cache: 'no-store',
      }).catch(() => null)

      if (incoGetRes?.ok) {
        const incoGetRaw: unknown = await incoGetRes.json().catch(() => null)
        const incoSnap = parseIncotermsSnapshotResponse(incoGetRaw)
        if (incoSnap) {
          const incoPutRes = await fetch('/api/merchant/company/trade-terms/incoterms', {
            method: 'PUT',
            mode: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              expectedRevision: incoSnap.revision,
              incoterms: validation.normalized.incoterms,
            }),
          }).catch(() => null)

          if (!mountedRef.current) return
          if (incoPutRes?.status === 409) {
            setTradeSaveState({ status: 'conflict' })
            return
          }
          if (incoPutRes?.ok) {
            incotermsSynced = true
          }
        }
      }

      // MOQ and lead time are facts: record each changed value as a pending draft the merchant confirms in the fact ledger.
      let draftFacts: 'none' | 'recorded' | 'failed' = 'none'
      const { moq, moqUnit: unit, leadTimeDays } = validation.normalized
      const wanted = [
        { key: 'moq' as const, attributeKey: 'moq', n: moq, unit },
        { key: 'leadTimeDays' as const, attributeKey: 'lead_time_days', n: leadTimeDays, unit: 'days' },
      ]
      // An emptied field writes nothing, so say that the stored value stays.
      const keptTerms = wanted.filter((item) => item.n === null && termFactsRef.current[item.key]).map((item) => item.key)
      for (const item of wanted) {
        const known = termFactsRef.current[item.key]
        if (item.n === null || (known?.n === item.n && known.unit === item.unit)) continue
        const res = await fetch('/api/merchant/facts', {
          method: 'POST',
          mode: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            subjectType: 'COMPANY',
            subjectId: null,
            attributeKey: item.attributeKey,
            value: { t: 'number', n: item.n, unit: item.unit },
          }),
        }).catch(() => null)
        if (!res?.ok) {
          draftFacts = 'failed'
          break
        }
        termFactsRef.current = { ...termFactsRef.current, [item.key]: { n: item.n, unit: item.unit } }
        draftFacts = 'recorded'
      }

      if (!mountedRef.current) return
      setTradeSaveState({ status: 'saved', incotermsSynced, draftFacts, keptTerms })
    } catch {
      if (mountedRef.current) {
        setTradeSaveState({ status: 'failed', errorKind: 'external_unavailable' })
      }
    }
  }

  return (
    <div data-company-story-tradeterms-workbench="" className="mx-auto w-full min-w-0 max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-1.5">
          <h1 className="type-h1 text-ink [overflow-wrap:anywhere]">{copy.pageTitle}</h1>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.pageSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/content"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-4 text-sm font-medium text-ink hover:bg-surface-hover"
          >
            {copy.nav.backToContent}
          </Link>
          <Link
            href="/content/brand"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            {copy.nav.openBrandProfile}
          </Link>
          <Link
            href="/facts"
            className="ui-interactive ui-press-outline inline-flex min-h-11 items-center justify-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 text-sm font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            {copy.nav.openFactsLedger}
          </Link>
          <Button type="button" variant="outline" data-action="refresh-all" className="min-h-11" onClick={handleRefreshAll}>
            {copy.nav.refreshAll}
          </Button>
        </div>
      </header>

      <div className="grid min-w-0 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <StoryBaselineSection
            locale={locale}
            copy={copy}
            loadState={storyLoadState}
            saveState={storySaveState}
            editableLocales={editableLocales}
            activeStoryLocale={activeStoryLocale}
            expectedStory={expectedStory}
            draftStory={draftStory}
            isDirty={storyDirty}
            onSelectStoryLocale={setActiveStoryLocale}
            onChangeStoryText={handleChangeStoryText}
            onResetToBaseline={handleResetStory}
            onConfirmStory={() => void handleConfirmStory()}
            onConflictMerge={() => void loadStoryBaseline('merge')}
            onConflictReload={() => void loadStoryBaseline('reload')}
            onRetryLoad={() => void loadStoryBaseline('reload')}
          />

          <StoryPagePanel copy={copy} revision={expectedRevision} />

          <TradeTermsSection
            copy={copy}
            loadState={tradeLoadState}
            saveState={tradeSaveState}
            selectedIncoterms={selectedIncoterms}
            moqText={moqText}
            moqUnit={moqUnit}
            leadTimeDaysText={leadTimeDaysText}
            paymentMethods={paymentMethods}
            customPaymentInput={customPaymentInput}
            fieldErrors={tradeFieldErrors}
            customPaymentError={customPaymentError}
            onToggleIncoterm={handleToggleIncoterm}
            onChangeMoqText={handleChangeMoqText}
            onChangeMoqUnit={setMoqUnit}
            onChangeLeadTimeDays={handleChangeLeadTimeDays}
            onTogglePresetPaymentMethod={handleTogglePresetPaymentMethod}
            onChangeCustomPaymentInput={(val) => {
              setCustomPaymentInput(val)
              setCustomPaymentError(null)
            }}
            onAddCustomPaymentMethod={handleAddCustomPaymentMethod}
            onRemovePaymentMethod={handleRemovePaymentMethod}
            onSubmitTradeTerms={() => void handleSubmitTradeTerms()}
            onReloadAfterConflict={() => void loadTradeTerms(true)}
            onRetryLoad={() => void loadTradeTerms(false)}
          />
        </div>

        <NumericFactsSyncSection
          locale={locale}
          copy={copy}
          numericFactsState={numericFactsState}
          pendingSyncState={pendingSyncState}
          onRetryNumericFacts={() => void loadNumericFacts()}
          onRetryPendingSync={() => void loadPendingSyncPages(null)}
          onRefreshPendingSync={() => void loadPendingSyncPages(null)}
          onLoadMorePendingSync={() => {
            if (pendingSyncState.status === 'ready' && pendingSyncState.nextCursor !== null) {
              void loadPendingSyncPages(pendingSyncState.nextCursor)
            }
          }}
        />
      </div>
    </div>
  )
}
