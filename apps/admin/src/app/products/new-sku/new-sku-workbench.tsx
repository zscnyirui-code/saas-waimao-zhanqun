'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { unconfirmedSpecsText } from '@/lib/product-listing-refusal'
import { BatchPreflightPanel } from './batch-preflight-panel'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import {
  buildDraftFactInputs,
  type CompletenessMissingItem,
  createEmptyNewSkuDraft,
  evaluateNewSkuCompleteness,
  type IndustryPackCompletenessRule,
  mergeAvailableIndustryPacks,
  type NewSkuDraftInput,
  type NewSkuWorkspaceContext,
  redactUuidRef,
  resolveIndustryPackRule,
  type SourceProofKind,
  sanitizeDisplayText,
} from './new-sku-model'
import { type SelectableProductTarget, TrilingualCopyPanel } from './trilingual-copy-panel'

type WorkbenchSection = 'single' | 'batch' | 'copy'
const WORKBENCH_SECTIONS: readonly WorkbenchSection[] = ['single', 'batch', 'copy'] as const

export interface NewSkuWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext: NewSkuWorkspaceContext
  readonly initialSection?: WorkbenchSection
  /** the product whose texts a link asked for */
  readonly initialProductId?: string
  readonly canEditCopy?: boolean
}

function resolveFieldDomId(fieldKey: string): string {
  if (fieldKey.startsWith('spec:')) {
    return `new-sku-spec-${fieldKey.slice('spec:'.length)}`
  }
  switch (fieldKey) {
    case 'nameZh':
      return 'new-sku-name'
    case 'sku':
      return 'new-sku-code'
    case 'slug':
      return 'new-sku-slug'
    case 'moq':
      return 'new-sku-moq'
    case 'originCountry':
      return 'new-sku-origin'
    case 'sourceProofKind':
      return 'new-sku-source-kind'
    case 'sourceEvidenceRef':
      return 'new-sku-source-ref'
    case 'sourceConfirmed':
      return 'new-sku-source-confirmed'
    case 'hasPrimaryImage':
      return 'new-sku-primary-image'
    case 'primaryMediaAlt':
      return 'new-sku-media-alt'
    case 'datasheetAttached':
      return 'new-sku-datasheet'
    case 'cartonDimensionsMm':
      return 'new-sku-carton-dim'
    case 'grossWeightKg':
      return 'new-sku-gross-weight'
    case 'unitsPerCarton':
      return 'new-sku-units-carton'
    default:
      return 'new-sku-name'
  }
}

export function NewSkuWorkbench({ locale, initialContext, initialSection = 'single', initialProductId, canEditCopy }: NewSkuWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages

  const [activeSection, setActiveSection] = useState<WorkbenchSection>(initialSection)
  const [packOptions, setPackOptions] = useState<readonly IndustryPackCompletenessRule[]>(() => mergeAvailableIndustryPacks(null))
  const [packSyncDegraded, setPackSyncDegraded] = useState(false)
  const [syncTick, setSyncTick] = useState(0)

  const [draft, setDraft] = useState<NewSkuDraftInput>(() => createEmptyNewSkuDraft('lighting'))
  const [createdRawProductId, setCreatedRawProductId] = useState<string | null>(null)
  const [categories, setCategories] = useState<readonly { id: string; nameZh: string }[]>([])
  const [categoryId, setCategoryId] = useState('')
  const [productTargets, setProductTargets] = useState<readonly SelectableProductTarget[]>([])
  const [selectedProductRef, setSelectedProductRef] = useState<string>('')

  const [submittingAction, setSubmittingAction] = useState<'draft' | 'publish' | null>(null)
  const [receiptInfo, setReceiptInfo] = useState<{ mode: 'draft' | 'publish'; productRef: string } | null>(null)
  const [degradedMode, setDegradedMode] = useState<'draft' | 'publish' | null>(null)
  const [submitFailed, setSubmitFailed] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)

  const sectionTabRefs = useRef<Record<WorkbenchSection, HTMLButtonElement | null>>({
    single: null,
    batch: null,
    copy: null,
  })

  const applyPackChange = useCallback((nextPackCode: string) => {
    const rule = resolveIndustryPackRule(nextPackCode)
    setDraft((prev) => {
      const nextSpecs: Record<string, string> = {}
      for (const spec of rule.requiredSpecs) {
        nextSpecs[spec.key] = prev.specs[spec.key] ?? ''
      }
      return {
        ...prev,
        packCode: rule.packCode,
        specs: nextSpecs,
      }
    })
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: syncTick 由用户点击重试同步时递增触发
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setPackSyncDegraded(false)

    void Promise.all([
      fetch('/api/merchant/industry-packs?limit=50', { method: 'GET', cache: 'no-store', signal }).catch(() => null),
      fetch('/api/merchant/industry-pack/upgrade-preview', { method: 'GET', cache: 'no-store', signal }).catch(() => null),
      fetch('/api/merchant/products', { method: 'GET', cache: 'no-store', signal }).catch(() => null),
    ]).then(async ([packsRes, pinRes, productsRes]) => {
      if (signal.aborted) return

      if (packsRes?.ok) {
        const packsData = (await packsRes.json().catch(() => null)) as {
          packs?: ReadonlyArray<{ code: string; names?: { 'zh-CN'?: string; en?: string } }>
        } | null
        setPackOptions(mergeAvailableIndustryPacks(packsData?.packs ?? null))
      } else {
        setPackSyncDegraded(true)
      }

      if (pinRes?.ok) {
        const pinData = (await pinRes.json().catch(() => null)) as { pinned?: { packCode?: string } | null } | null
        const pinnedCode = pinData?.pinned?.packCode
        if (typeof pinnedCode === 'string' && pinnedCode.trim().length > 0) {
          applyPackChange(pinnedCode)
        }
      }

      if (productsRes?.ok) {
        const prodData = (await productsRes.json().catch(() => null)) as {
          categories?: readonly { id: string; nameZh: string }[]
          products?: ReadonlyArray<{ id?: string; sku?: string | null; nameZh?: string }>
        } | null
        const list: SelectableProductTarget[] = []
        for (const item of prodData?.products ?? []) {
          if (typeof item.id !== 'string' || item.id.trim().length === 0) continue
          const productRef = redactUuidRef(item.id, 'PRD')
          list.push({
            productRef,
            rawProductId: item.id,
            skuLabel: item.sku?.trim() || productRef,
            nameLabel: item.nameZh?.trim() || productRef,
          })
        }
        setProductTargets(list)
        setCategories(prodData?.categories ?? [])
        if (list.length > 0) {
          // a product that was asked for and is not listed selects nothing, never another one
          const first = initialProductId ? list.find((item) => item.rawProductId === initialProductId) : list[0]
          setSelectedProductRef((curr) => curr || (first?.productRef ?? ''))
        }
      }
    })

    return () => controller.abort()
  }, [syncTick, applyPackChange, initialProductId])

  const activePackRule = useMemo(() => {
    return packOptions.find((p) => p.packCode === draft.packCode) ?? resolveIndustryPackRule(draft.packCode)
  }, [packOptions, draft.packCode])

  const report = useMemo(() => evaluateNewSkuCompleteness(draft), [draft])

  const updateDraft = (patch: Partial<NewSkuDraftInput>): void => {
    setDraft((prev) => ({ ...prev, ...patch }))
    setDegradedMode(null)
    setSubmitFailed(false)
  }

  const updateSpec = (key: string, value: string): void => {
    setDraft((prev) => ({
      ...prev,
      specs: {
        ...prev.specs,
        [key]: value,
      },
    }))
    setDegradedMode(null)
    setSubmitFailed(false)
  }

  const handleSectionTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    let nextIdx: number | null = null
    if (event.key === 'ArrowRight') nextIdx = (index + 1) % WORKBENCH_SECTIONS.length
    else if (event.key === 'ArrowLeft') nextIdx = (index - 1 + WORKBENCH_SECTIONS.length) % WORKBENCH_SECTIONS.length
    else if (event.key === 'Home') nextIdx = 0
    else if (event.key === 'End') nextIdx = WORKBENCH_SECTIONS.length - 1

    if (nextIdx !== null) {
      event.preventDefault()
      const target = WORKBENCH_SECTIONS[nextIdx] ?? 'single'
      setActiveSection(target)
      sectionTabRefs.current[target]?.focus()
    }
  }

  const focusMissingField = (item: CompletenessMissingItem): void => {
    const domId = resolveFieldDomId(item.fieldKey)
    const el = document.getElementById(domId)
    if (el instanceof HTMLElement) {
      el.focus()
    }
  }

  // sent only where the workspace has categories to choose from
  const categoryField = categories.length > 0 ? { categoryId: categoryId || null } : {}

  const registerCreatedTarget = (rawId: string, sku: string, nameZh: string): string => {
    const productRef = redactUuidRef(rawId, 'PRD')
    setCreatedRawProductId(rawId)
    setProductTargets((prev) => {
      const exists = prev.some((p) => p.rawProductId === rawId)
      if (exists) return prev
      return [
        {
          productRef,
          rawProductId: rawId,
          skuLabel: sku.trim() || productRef,
          nameLabel: nameZh.trim() || productRef,
        },
        ...prev,
      ]
    })
    setSelectedProductRef(productRef)
    return productRef
  }

  // 产品表只存身份与状态：规格、起订量、原产地与包装录成该产品的待确认事实；同一值不重复录。
  const savedFactsRef = useRef(new Set<string>())
  const saveDraftFacts = async (productId: string): Promise<boolean> => {
    for (const { attributeKey, value } of buildDraftFactInputs(draft)) {
      const signature = `${productId}:${attributeKey}:${JSON.stringify(value)}`
      if (savedFactsRef.current.has(signature)) continue
      const res = await fetch('/api/merchant/facts', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subjectType: 'PRODUCT',
          subjectId: productId,
          attributeKey,
          value,
          ...(draft.sourceEvidenceRef.trim() ? { evidenceRef: draft.sourceEvidenceRef.trim() } : {}),
        }),
      })
      // 404/501：这个部署没有事实接口，沿用本页对缺失接口的处理
      if (res.status === 404 || res.status === 501) return true
      if (!res.ok) return false
      savedFactsRef.current.add(signature)
    }
    return true
  }

  const handleSaveDraft = async (): Promise<void> => {
    if (!report.canSaveDraft || submittingAction !== null) return
    setSubmittingAction('draft')
    setReceiptInfo(null)
    setDegradedMode(null)
    setSubmitFailed(false)
    setRefusal(null)

    const payload = {
      nameZh: draft.nameZh.trim(),
      slug: draft.slug.trim(),
      sku: draft.sku.trim() || null,
      modelNo: draft.modelNo.trim() || null,
      ...categoryField,
      status: 'DRAFT' as const,
    }

    try {
      const response = createdRawProductId
        ? await fetch(`/api/merchant/products/${encodeURIComponent(createdRawProductId)}/basic`, {
            method: 'PATCH',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })
        : await fetch('/api/merchant/products', {
            method: 'POST',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          })

      if (response.status === 404 || response.status === 501) {
        setDegradedMode('draft')
        return
      }
      if (!response.ok) {
        setSubmitFailed(true)
        return
      }

      const body = (await response.json().catch(() => ({}))) as { product?: { id?: string } }
      const rawId = body.product?.id ?? createdRawProductId ?? 'draft-local'
      const productRef = registerCreatedTarget(rawId, draft.sku, draft.nameZh)
      if (body.product?.id && !(await saveDraftFacts(body.product.id))) {
        setSubmitFailed(true)
        return
      }
      setReceiptInfo({ mode: 'draft', productRef })
    } catch {
      setSubmitFailed(true)
    } finally {
      setSubmittingAction(null)
    }
  }

  const handlePublishActive = async (): Promise<void> => {
    // 硬门禁：完整度未达行业包门槛或存在阻断项时严禁发出 ACTIVE 请求
    if (!report.canPublishActive || submittingAction !== null) {
      const firstMissing = report.missingItems[0]
      if (firstMissing) focusMissingField(firstMissing)
      return
    }

    setSubmittingAction('publish')
    setReceiptInfo(null)
    setDegradedMode(null)
    setSubmitFailed(false)
    setRefusal(null)

    const payload = {
      nameZh: draft.nameZh.trim(),
      slug: draft.slug.trim(),
      sku: draft.sku.trim() || null,
      modelNo: draft.modelNo.trim() || null,
      ...categoryField,
    }

    try {
      // 先存草稿和规格，再申请上架：没有已确认的规格时服务端拒绝上架，已填的内容不丢
      let rawId = createdRawProductId
      if (!rawId) {
        const created = await fetch('/api/merchant/products', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, status: 'DRAFT' }),
        })
        if (created.status === 404 || created.status === 501) {
          setDegradedMode('publish')
          return
        }
        const body = (await created.json().catch(() => ({}))) as { product?: { id?: string } }
        if (!created.ok || !body.product?.id) {
          setSubmitFailed(true)
          return
        }
        rawId = body.product.id
      }
      const productRef = registerCreatedTarget(rawId, draft.sku, draft.nameZh)
      if (!(await saveDraftFacts(rawId))) {
        setSubmitFailed(true)
        return
      }

      const response = await fetch(`/api/merchant/products/${encodeURIComponent(rawId)}/basic`, {
        method: 'PATCH',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, status: 'ACTIVE' }),
      })
      if (response.status === 404 || response.status === 501) {
        setDegradedMode('publish')
        return
      }
      if (!response.ok) {
        setRefusal(await unconfirmedSpecsText(response, locale, true))
        setSubmitFailed(true)
        return
      }
      setReceiptInfo({ mode: 'publish', productRef })
    } catch {
      setSubmitFailed(true)
    } finally {
      setSubmittingAction(null)
    }
  }

  const resolveMissingTitle = (item: CompletenessMissingItem): string => {
    if (item.fieldKey.startsWith('spec:')) {
      const specKey = item.fieldKey.slice('spec:'.length)
      const found = activePackRule.requiredSpecs.find((s) => s.key === specKey)
      if (found) return locale === 'en' ? found.labelEn : found.labelZh
    }
    return copy.single.reasons[item.reasonCode]
  }

  return (
    <div className="space-y-6">
      {/* 顶部行业包与工作区上下文条（全量脱敏参考号） */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
        <div className="flex min-w-0 flex-wrap items-center gap-3 text-xs text-ink-muted">
          <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 font-mono font-medium text-ink">
            {copy.workspaceBadge}: {initialContext.workspaceRef}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface-muted px-3 py-1 font-mono text-ink-muted">
            {copy.accountBadge}: {initialContext.accountRef}
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-brand-soft px-3 py-1 font-medium text-brand">
            {copy.packBar.thresholdHint}: {activePackRule.threshold} {copy.packBar.pointsUnit}
          </span>
        </div>

        <div className="flex w-full min-w-0 flex-wrap items-center gap-2.5 sm:w-auto">
          <label htmlFor="new-sku-pack-code" className="text-xs font-medium text-ink-muted">
            {copy.packBar.label}
          </label>
          <select
            id="new-sku-pack-code"
            name="packCode"
            value={draft.packCode}
            onChange={(e) => applyPackChange(e.target.value)}
            className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink sm:w-72"
          >
            {packOptions.map((pack) => (
              <option key={pack.packCode} value={pack.packCode}>
                {locale === 'en' ? pack.labelEn : pack.labelZh} ({pack.threshold} {copy.packBar.pointsUnit})
              </option>
            ))}
          </select>
        </div>

        {packSyncDegraded && (
          <div className="flex w-full flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-xs text-ink-muted">
            <span role="status">{copy.packBar.syncDegraded}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => setSyncTick((n) => n + 1)} className="min-h-11">
              {copy.packBar.retrySync}
            </Button>
          </div>
        )}
      </section>

      {/* 工作台顶层三模式标签切换 */}
      <div role="tablist" aria-label={copy.tabs.ariaLabel} className="flex w-full min-w-0 items-center gap-1.5 overflow-x-auto border-b border-line pb-1">
        {WORKBENCH_SECTIONS.map((sec, idx) => {
          const selected = activeSection === sec
          return (
            <button
              key={sec}
              ref={(el) => {
                sectionTabRefs.current[sec] = el
              }}
              id={`workbench-tab-${sec}`}
              type="button"
              role="tab"
              data-workbench-tab={sec}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveSection(sec)}
              onKeyDown={(e) => handleSectionTabKeyDown(e, idx)}
              className={`ui-interactive inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-t-[var(--radius-control)] border-b-2 px-4 py-2 text-sm font-medium whitespace-nowrap ${
                selected ? 'border-brand bg-brand-soft text-brand' : 'border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink'
              }`}
            >
              {copy.tabs[sec]}
            </button>
          )
        })}
      </div>

      {/* 分区 1：单品建档与四维完整度上架门禁 */}
      {activeSection === 'single' && (
        <div role="tabpanel" aria-labelledby="workbench-tab-single" className="min-w-0">
          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
            <form
              aria-labelledby="single-sku-form-heading"
              onSubmit={(e) => {
                e.preventDefault()
                void handlePublishActive()
              }}
              className="min-w-0 space-y-6 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
            >
              <div className="space-y-1">
                <h2 id="single-sku-form-heading" className="text-lg font-bold text-ink">
                  {copy.single.heading}
                </h2>
                <p className="text-sm text-ink-muted">{copy.single.description}</p>
              </div>

              {/* 1. 基础主数据与起订量 */}
              <fieldset className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
                <legend className="px-1 text-sm font-semibold text-ink">{copy.single.basicLegend}</legend>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5 sm:col-span-2">
                    <label htmlFor="new-sku-name" className="block text-sm font-medium text-ink">
                      {copy.single.nameLabel}
                    </label>
                    <input
                      id="new-sku-name"
                      name="nameZh"
                      type="text"
                      required
                      value={draft.nameZh}
                      placeholder={copy.single.namePlaceholder}
                      onChange={(e) => updateDraft({ nameZh: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-code" className="block text-sm font-medium text-ink">
                      {copy.single.skuLabel}
                    </label>
                    <input
                      id="new-sku-code"
                      name="sku"
                      type="text"
                      required
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={draft.sku}
                      placeholder={copy.single.skuPlaceholder}
                      onChange={(e) => updateDraft({ sku: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-model-no" className="block text-sm font-medium text-ink">
                      {copy.single.modelNoLabel}
                    </label>
                    <input
                      id="new-sku-model-no"
                      name="modelNo"
                      type="text"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={draft.modelNo}
                      placeholder={copy.single.modelNoPlaceholder}
                      onChange={(e) => updateDraft({ modelNo: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  {categories.length > 0 && (
                    <div className="space-y-1.5">
                      <label htmlFor="new-sku-category" className="block text-sm font-medium text-ink">
                        {copy.single.categoryLabel}
                      </label>
                      <select
                        id="new-sku-category"
                        name="categoryId"
                        value={categoryId}
                        onChange={(e) => setCategoryId(e.target.value)}
                        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                      >
                        <option value="">{copy.single.noCategory}</option>
                        {categories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.nameZh}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="space-y-1.5 sm:col-span-2">
                    <label htmlFor="new-sku-slug" className="block text-sm font-medium text-ink">
                      {copy.single.slugLabel}
                    </label>
                    <p id="new-sku-slug-hint" className="text-xs text-ink-muted">
                      {copy.single.slugHint}
                    </p>
                    <input
                      id="new-sku-slug"
                      name="slug"
                      type="text"
                      required
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-describedby="new-sku-slug-hint"
                      value={draft.slug}
                      placeholder={copy.single.slugPlaceholder}
                      onChange={(e) => updateDraft({ slug: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-moq" className="block text-sm font-medium text-ink">
                      {copy.single.moqLabel}
                    </label>
                    <input
                      id="new-sku-moq"
                      name="moq"
                      type="text"
                      inputMode="numeric"
                      value={draft.moq}
                      placeholder={copy.single.moqPlaceholder}
                      onChange={(e) => updateDraft({ moq: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-origin" className="block text-sm font-medium text-ink">
                      {copy.single.originLabel}
                    </label>
                    <select
                      id="new-sku-origin"
                      name="originCountry"
                      value={draft.originCountry}
                      onChange={(e) => updateDraft({ originCountry: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                    >
                      <option value="">{copy.origins.placeholder}</option>
                      <option value="CN">{copy.origins.CN}</option>
                      <option value="VN">{copy.origins.VN}</option>
                      <option value="MY">{copy.origins.MY}</option>
                      <option value="SG">{copy.origins.SG}</option>
                      <option value="OTHER">{copy.origins.OTHER}</option>
                    </select>
                  </div>
                </div>
              </fieldset>

              {/* 2. 行业包必填技术规格 */}
              <fieldset className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
                <legend className="px-1 text-sm font-semibold text-ink">{copy.single.specsLegend}</legend>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {activePackRule.requiredSpecs.map((spec) => (
                    <div key={spec.key} className="min-w-0 space-y-1.5">
                      <label htmlFor={`new-sku-spec-${spec.key}`} className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-ink">
                        <span>{locale === 'en' ? spec.labelEn : spec.labelZh}</span>
                        {spec.highRisk && (
                          <span className="rounded-[var(--radius-pill)] bg-warn-soft px-2 py-0.5 text-xs font-medium text-warn">{copy.single.highRiskTag}</span>
                        )}
                      </label>
                      <input
                        id={`new-sku-spec-${spec.key}`}
                        name={`spec_${spec.key}`}
                        data-spec-input={spec.key}
                        type="text"
                        value={draft.specs[spec.key] ?? ''}
                        placeholder={locale === 'en' ? spec.placeholderEn : spec.placeholderZh}
                        onChange={(e) => updateSpec(spec.key, e.target.value)}
                        className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                      />
                    </div>
                  ))}
                </div>
              </fieldset>

              {/* 3. 来源证明与商户核对确认（不使用 ul/ol 包裹 checkbox） */}
              <fieldset className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
                <legend className="px-1 text-sm font-semibold text-ink">{copy.single.sourceLegend}</legend>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-source-kind" className="block text-sm font-medium text-ink">
                      {copy.single.sourceKindLabel}
                    </label>
                    <select
                      id="new-sku-source-kind"
                      name="sourceProofKind"
                      value={draft.sourceProofKind}
                      onChange={(e) => updateDraft({ sourceProofKind: e.target.value as SourceProofKind })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
                    >
                      <option value="NONE">{copy.sourceKinds.NONE}</option>
                      <option value="TEST_REPORT">{copy.sourceKinds.TEST_REPORT}</option>
                      <option value="SPEC_SHEET">{copy.sourceKinds.SPEC_SHEET}</option>
                      <option value="FACTORY_LEDGER">{copy.sourceKinds.FACTORY_LEDGER}</option>
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-source-ref" className="block text-sm font-medium text-ink">
                      {copy.single.sourceRefLabel}
                    </label>
                    <input
                      id="new-sku-source-ref"
                      name="sourceEvidenceRef"
                      type="text"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={draft.sourceEvidenceRef}
                      placeholder={copy.single.sourceRefPlaceholder}
                      onChange={(e) => updateDraft({ sourceEvidenceRef: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>
                </div>

                <div className="flex items-center">
                  <label htmlFor="new-sku-source-confirmed" className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink">
                    <input
                      id="new-sku-source-confirmed"
                      name="sourceConfirmed"
                      type="checkbox"
                      checked={draft.sourceConfirmed}
                      onChange={(e) => updateDraft({ sourceConfirmed: e.target.checked })}
                      className="size-5 shrink-0 rounded border-line-strong"
                    />
                    <span>{copy.single.sourceConfirmedLabel}</span>
                  </label>
                </div>
              </fieldset>

              {/* 4. 主图与工程媒体 */}
              <fieldset className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
                <legend className="px-1 text-sm font-semibold text-ink">{copy.single.mediaLegend}</legend>
                <div className="space-y-3">
                  <div className="flex items-center">
                    <label htmlFor="new-sku-primary-image" className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink">
                      <input
                        id="new-sku-primary-image"
                        name="hasPrimaryImage"
                        type="checkbox"
                        checked={draft.hasPrimaryImage}
                        onChange={(e) => updateDraft({ hasPrimaryImage: e.target.checked })}
                        className="size-5 shrink-0 rounded border-line-strong"
                      />
                      <span>{copy.single.primaryImageLabel}</span>
                    </label>
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-media-alt" className="block text-sm font-medium text-ink">
                      {copy.single.mediaAltLabel}
                    </label>
                    <input
                      id="new-sku-media-alt"
                      name="primaryMediaAlt"
                      type="text"
                      value={draft.primaryMediaAlt}
                      placeholder={copy.single.mediaAltPlaceholder}
                      onChange={(e) => updateDraft({ primaryMediaAlt: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div className="flex items-center">
                    <label htmlFor="new-sku-datasheet" className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-ink">
                      <input
                        id="new-sku-datasheet"
                        name="datasheetAttached"
                        type="checkbox"
                        checked={draft.datasheetAttached}
                        onChange={(e) => updateDraft({ datasheetAttached: e.target.checked })}
                        className="size-5 shrink-0 rounded border-line-strong"
                      />
                      <span>{copy.single.datasheetLabel}</span>
                    </label>
                  </div>
                </div>
              </fieldset>

              {/* 5. 包装与物流参数 */}
              <fieldset className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line p-4">
                <legend className="px-1 text-sm font-semibold text-ink">{copy.single.packagingLegend}</legend>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-carton-dim" className="block text-sm font-medium text-ink">
                      {copy.single.cartonDimLabel}
                    </label>
                    <input
                      id="new-sku-carton-dim"
                      name="cartonDimensionsMm"
                      type="text"
                      value={draft.cartonDimensionsMm}
                      placeholder={copy.single.cartonDimPlaceholder}
                      onChange={(e) => updateDraft({ cartonDimensionsMm: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-gross-weight" className="block text-sm font-medium text-ink">
                      {copy.single.grossWeightLabel}
                    </label>
                    <input
                      id="new-sku-gross-weight"
                      name="grossWeightKg"
                      type="text"
                      inputMode="decimal"
                      value={draft.grossWeightKg}
                      placeholder={copy.single.grossWeightPlaceholder}
                      onChange={(e) => updateDraft({ grossWeightKg: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label htmlFor="new-sku-units-carton" className="block text-sm font-medium text-ink">
                      {copy.single.unitsCartonLabel}
                    </label>
                    <input
                      id="new-sku-units-carton"
                      name="unitsPerCarton"
                      type="text"
                      inputMode="numeric"
                      value={draft.unitsPerCarton}
                      placeholder={copy.single.unitsCartonPlaceholder}
                      onChange={(e) => updateDraft({ unitsPerCarton: e.target.value })}
                      className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
                    />
                  </div>
                </div>
              </fieldset>

              {receiptInfo && (
                <div
                  role="status"
                  data-sku-save-receipt={receiptInfo.mode}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-sm text-ok"
                >
                  <span className="font-medium [overflow-wrap:anywhere]">
                    {receiptInfo.mode === 'publish' ? copy.single.publishedReceipt : copy.single.draftSavedReceipt}
                    {sanitizeDisplayText(receiptInfo.productRef)}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-action="goto-trilingual-copy"
                    onClick={() => setActiveSection('copy')}
                    className="min-h-11"
                  >
                    {copy.single.gotoCopyBtn}
                  </Button>
                </div>
              )}

              {degradedMode && (
                <div
                  role="status"
                  data-api-degraded={degradedMode}
                  className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-sm text-warn"
                >
                  {degradedMode === 'publish' ? copy.single.publishDegradedNotice : copy.single.draftDegradedNotice}
                </div>
              )}

              {submitFailed && (
                <div role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
                  {refusal ?? copy.single.requestFailedNotice}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  data-action="save-draft-sku"
                  disabled={!report.canSaveDraft || submittingAction !== null}
                  aria-busy={submittingAction === 'draft' || undefined}
                  onClick={() => void handleSaveDraft()}
                  className="min-h-11"
                >
                  {submittingAction === 'draft' ? copy.single.savingDraftBtn : copy.single.saveDraftBtn}
                </Button>

                <Button
                  type="submit"
                  data-action="publish-active-sku"
                  disabled={!report.canPublishActive || submittingAction !== null}
                  aria-busy={submittingAction === 'publish' || undefined}
                  className="min-h-11"
                >
                  {submittingAction === 'publish' ? copy.single.publishingActiveBtn : copy.single.publishActiveBtn}
                </Button>
              </div>
            </form>

            {/* 右侧：实时完整度评分卡与逐项缺失修复清单 */}
            <aside
              data-completeness-gate={report.canPublishActive ? 'passed' : 'blocked'}
              className="min-w-0 space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-bold text-ink">{copy.single.scoreCardTitle}</h3>
                <span
                  className={`inline-flex items-center rounded-[var(--radius-pill)] border px-3 py-1 text-xs font-semibold ${
                    report.canPublishActive ? 'border-ok/30 bg-ok-soft text-ok' : 'border-danger/30 bg-danger-soft text-danger'
                  }`}
                >
                  {report.canPublishActive ? copy.single.gatePassedBadge : copy.single.gateBlockedBadge}
                </span>
              </div>

              <div className="rounded-[var(--radius-card)] bg-surface-muted p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-medium text-ink-muted">{copy.single.currentScore}</span>
                  <div className="tabular-nums">
                    <span data-completeness-score="" className="text-3xl font-bold text-ink">
                      {report.score}
                    </span>
                    <span className="text-sm text-ink-muted">
                      {' '}
                      / <span data-completeness-threshold="">{report.threshold}</span> {copy.packBar.pointsUnit}
                    </span>
                  </div>
                </div>
                <progress
                  max={100}
                  value={report.score}
                  aria-label={`${copy.single.currentScore}: ${report.score}`}
                  className="mt-3 h-2.5 w-full overflow-hidden rounded-[var(--radius-pill)]"
                />
                <p className="mt-2.5 text-xs text-ink-muted">{report.canPublishActive ? copy.single.gatePassedDesc : copy.single.gateBlockedDesc}</p>
              </div>

              {/* 四维分项得分明细 */}
              <dl className="space-y-2 text-xs">
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-line px-3 py-2">
                  <dt className="text-ink-muted">{copy.single.dimensions.required_specs}</dt>
                  <dd className="font-semibold tabular-nums text-ink">
                    {report.dimensions.requiredSpecs.earned} / {report.dimensions.requiredSpecs.max}
                  </dd>
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-line px-3 py-2">
                  <dt className="text-ink-muted">{copy.single.dimensions.source_proof}</dt>
                  <dd className="font-semibold tabular-nums text-ink">
                    {report.dimensions.sourceProof.earned} / {report.dimensions.sourceProof.max}
                  </dd>
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-line px-3 py-2">
                  <dt className="text-ink-muted">{copy.single.dimensions.primary_media}</dt>
                  <dd className="font-semibold tabular-nums text-ink">
                    {report.dimensions.primaryMedia.earned} / {report.dimensions.primaryMedia.max}
                  </dd>
                </div>
                <div className="flex items-center justify-between rounded-[var(--radius-control)] border border-line px-3 py-2">
                  <dt className="text-ink-muted">{copy.single.dimensions.packaging_logistics}</dt>
                  <dd className="font-semibold tabular-nums text-ink">
                    {report.dimensions.packagingLogistics.earned} / {report.dimensions.packagingLogistics.max}
                  </dd>
                </div>
              </dl>

              {/* 逐项缺失修复清单 */}
              <div data-missing-checklist="" className="space-y-2.5">
                <h4 className="text-sm font-semibold text-ink">
                  {copy.single.missingHeading} ({report.missingItems.length})
                </h4>
                {report.missingItems.length === 0 ? (
                  <p role="status" className="rounded-[var(--radius-control)] bg-ok-soft p-3 text-xs font-medium text-ok">
                    {copy.single.missingEmpty}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {report.missingItems.map((item) => (
                      <li
                        key={item.id}
                        data-missing-field={item.fieldKey}
                        data-missing-dimension={item.dimension}
                        className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface-muted p-2.5 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink [overflow-wrap:anywhere]">{resolveMissingTitle(item)}</span>
                            {item.hardBlocker && (
                              <span className="rounded-[var(--radius-pill)] bg-danger-soft px-2 py-0.5 text-xs font-medium text-danger">
                                {copy.single.hardBlockerBadge}
                              </span>
                            )}
                          </div>
                          <p className="text-ink-muted">
                            {copy.single.dimensions[item.dimension]} · +{item.pointsImpact} {copy.packBar.pointsUnit}
                          </p>
                        </div>
                        <Button type="button" variant="outline" size="sm" onClick={() => focusMissingField(item)} className="min-h-11">
                          {copy.single.focusFieldBtn}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </aside>
          </div>
        </div>
      )}

      {/* 分区 2：批量预检与异常隔离 */}
      {activeSection === 'batch' && (
        <div role="tabpanel" aria-labelledby="workbench-tab-batch" className="min-w-0">
          <BatchPreflightPanel locale={locale} copy={copy} activePackCode={draft.packCode} />
        </div>
      )}

      {/* 分区 3：三语文案编辑与关联产品文件 */}
      {activeSection === 'copy' && (
        <div role="tabpanel" aria-labelledby="workbench-tab-copy" className="min-w-0">
          <TrilingualCopyPanel
            {...(canEditCopy === undefined ? {} : { canEdit: canEditCopy })}
            copy={copy}
            products={productTargets}
            selectedProductRef={selectedProductRef}
            onSelectProductRef={setSelectedProductRef}
            onMainAssetConfirmedChange={(confirmed) => {
              if (confirmed && !draft.hasPrimaryImage) {
                setDraft((prev) => ({ ...prev, hasPrimaryImage: true }))
              }
            }}
          />
        </div>
      )}
    </div>
  )
}
