'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { OneTimeCodeInput } from '@/components/ui/one-time-code-input'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import { unconfirmedSpecsText } from '@/lib/product-listing-refusal'
import { cn } from '@/lib/utils'
import {
  type CreateProductErrorCode,
  DEFAULT_PII_REDACTION_ENABLED,
  EXPORT_DATASET_SCOPES,
  EXPORT_FILE_FORMATS,
  type ExportDatasetScope,
  type ExportFileFormat,
  type ExportSpamProductSnapshotInput,
  type ExportValidationErrorCode,
  evaluateProductLifecycleTransition,
  type LifecycleConfirmErrorCode,
  type NormalizedExportSpamProductSnapshot,
  type NormalizedProductLifecycleItem,
  type NormalizedSpamCandidateInquiry,
  normalizeExportSpamProductSnapshot,
  normalizeProductLifecycleItem,
  type ProductLifecycleAction,
  type ProductLifecycleItemInput,
  type ProductLifecycleStatus,
  SPAM_DISPOSITION_MODES,
  SPAM_REASON_CODES,
  type SpamCandidateInquiryInput,
  type SpamDispositionMode,
  type SpamReasonCode,
  type SpamValidationErrorCode,
  slugifyProductKey,
  toShortEntityRef,
  validateCreateProductInput,
  validateExportRequestInput,
  validateOx01TotpCode,
  validateProductLifecycleConfirmInput,
  validateSpamActionInput,
} from './export-spam-product-model'
import { ExportSpamProductOverlay } from './export-spam-product-overlay'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface ExportSpamProductWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly autoFetch?: boolean
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
  readonly initialSnapshot?: ExportSpamProductSnapshotInput
  readonly verifyTotpCode?: (totpCode: string) => boolean | Promise<boolean>
  /** Dataset preselected when another page links here. */
  readonly defaultScope?: ExportDatasetScope
}

type WorkbenchLoadState = 'loading' | 'ready' | 'error' | 'forbidden'

interface PendingExportIntent {
  readonly scope: ExportDatasetScope
  readonly format: ExportFileFormat
  readonly piiRedacted: boolean
}

interface ExportSubmittedReceipt {
  readonly receiptRef: string
  readonly scope: ExportDatasetScope
  readonly format: ExportFileFormat
  readonly piiRedacted: boolean
  readonly recordCount: number
}

interface SpamSubmittedReceipt {
  readonly receiptRef: string
  readonly inquiryRawId: string
  readonly inquiryShortRef: string
  readonly mode: SpamDispositionMode
  readonly blockTarget: string | null
  readonly undoAvailable: boolean
}

interface ProductSubmittedReceipt {
  readonly receiptRef: string
  readonly productShortRef: string
  readonly productName: string
  readonly actionLabel: string
}

/** Saves the returned file; the byte order mark keeps non-Latin text readable in spreadsheets. */
function downloadExport(content: string, intent: PendingExportIntent): void {
  if (typeof URL.createObjectURL !== 'function') return
  const csv = intent.format === 'CSV'
  const url = URL.createObjectURL(new Blob([csv ? `\uFEFF${content}` : content], { type: csv ? 'text/csv' : 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${intent.scope.toLowerCase()}-${new Date().toISOString().slice(0, 10)}.${csv ? 'csv' : 'json'}`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ExportSpamProductWorkbench({
  locale,
  autoFetch,
  viewportMode = 'auto',
  initialSnapshot,
  verifyTotpCode,
  defaultScope = 'CUSTOMERS_CONTACTS',
}: ExportSpamProductWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const shouldAutoFetch = autoFetch ?? initialSnapshot === undefined
  const baseId = useId()

  const [loadState, setLoadState] = useState<WorkbenchLoadState>(() => (shouldAutoFetch && !initialSnapshot ? 'loading' : 'ready'))
  const [snapshot, setSnapshot] = useState<NormalizedExportSpamProductSnapshot>(() => normalizeExportSpamProductSnapshot(initialSnapshot))

  const prevInitialSnapshotRef = useRef<ExportSpamProductSnapshotInput | undefined>(initialSnapshot)
  if (prevInitialSnapshotRef.current !== initialSnapshot && initialSnapshot !== undefined) {
    prevInitialSnapshotRef.current = initialSnapshot
    setSnapshot(normalizeExportSpamProductSnapshot(initialSnapshot))
    if (loadState !== 'ready') {
      setLoadState('ready')
    }
  }

  // OT07 客户/数据导出隐私脱敏确认弹窗状态
  const [exportDialogOpen, setExportDialogOpen] = useState(false)
  const [exportScope, setExportScope] = useState<ExportDatasetScope>(defaultScope)
  const [exportFormat, setExportFormat] = useState<ExportFileFormat>('CSV')
  const [piiRedacted, setPiiRedacted] = useState<boolean>(DEFAULT_PII_REDACTION_ENABLED)
  const [unmaskedComplianceConfirmed, setUnmaskedComplianceConfirmed] = useState(false)
  const [exportError, setExportError] = useState<ExportValidationErrorCode | null>(null)
  const [exportReceipt, setExportReceipt] = useState<ExportSubmittedReceipt | null>(null)
  const [exportUnconnectedNotice, setExportUnconnectedNotice] = useState(false)
  const [exportRuntimeForbidden, setExportRuntimeForbidden] = useState(false)

  // OX01 6 位动态码再验证弹窗状态
  const [pendingExportIntent, setPendingExportIntent] = useState<PendingExportIntent | null>(null)
  const [stepUpState, setStepUpState] = useState<'PENDING' | 'REJECTED'>('PENDING')
  const [totpCode, setTotpCode] = useState('')
  const [stepUpProblem, setStepUpProblem] = useState<'notEnrolled' | 'locked' | 'tooLarge' | 'failed' | null>(null)
  const [spamProblem, setSpamProblem] = useState<'noAddress' | 'gone' | 'failed' | 'undoFailed' | null>(null)
  const [stepUpSubmitting, setStepUpSubmitting] = useState(false)

  // OT08 垃圾询盘标记与来源拉黑确认弹窗状态
  const [spamTarget, setSpamTarget] = useState<NormalizedSpamCandidateInquiry | null>(null)
  const [spamMode, setSpamMode] = useState<SpamDispositionMode>('ARCHIVE_ONLY')
  const [spamReason, setSpamReason] = useState<SpamReasonCode>('UNSOLICITED_SEO_AD')
  const [spamNote, setSpamNote] = useState('')
  const [permanentBlockConfirmed, setPermanentBlockConfirmed] = useState(false)
  const [spamErrors, setSpamErrors] = useState<Partial<Record<'inquiry' | 'mode' | 'reason' | 'permanentConfirm', SpamValidationErrorCode>>>({})
  const [spamSubmitting, setSpamSubmitting] = useState(false)
  const [spamReceipt, setSpamReceipt] = useState<SpamSubmittedReceipt | null>(null)
  const [spamRestoredNotice, setSpamRestoredNotice] = useState(false)
  const [spamUnconnectedNotice, setSpamUnconnectedNotice] = useState(false)

  // OT11 新建产品弹窗状态
  const [createProductOpen, setCreateProductOpen] = useState(false)
  const [newProductNameZh, setNewProductNameZh] = useState('')
  const [newProductSlug, setNewProductSlug] = useState('')
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false)
  const [newProductModelNo, setNewProductModelNo] = useState('')
  const [newProductSku, setNewProductSku] = useState('')
  const [newProductCategoryId, setNewProductCategoryId] = useState('')
  const [createProductErrors, setCreateProductErrors] = useState<Partial<Record<'nameZh' | 'slug' | 'modelNo' | 'submit', CreateProductErrorCode>>>({})
  const [createProductSubmitting, setCreateProductSubmitting] = useState(false)

  // 商品上架 / 下架 / 归档 / 删除生命周期状态确认弹窗
  const [lifecycleTarget, setLifecycleTarget] = useState<{
    readonly product: NormalizedProductLifecycleItem
    readonly action: ProductLifecycleAction
  } | null>(null)
  const [confirmProductPhrase, setConfirmProductPhrase] = useState('')
  const [acknowledgeProductImpact, setAcknowledgeProductImpact] = useState(false)
  const [lifecycleRefusal, setLifecycleRefusal] = useState<string | null>(null)
  const [lifecycleErrors, setLifecycleErrors] = useState<
    Partial<Record<'product' | 'transition' | 'phrase' | 'impactAck' | 'submit', LifecycleConfirmErrorCode>>
  >({})
  const [lifecycleSubmitting, setLifecycleSubmitting] = useState(false)
  const [productReceipt, setProductReceipt] = useState<ProductSubmittedReceipt | null>(null)
  const [productDeleteUnconnected, setProductDeleteUnconnected] = useState(false)

  const loadLedger = useCallback(async () => {
    setLoadState('loading')
    try {
      const [inquiriesRes, productsRes] = await Promise.all([
        fetch('/api/merchant/inquiries', { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' }),
        fetch('/api/merchant/products', { method: 'GET', headers: { Accept: 'application/json' }, cache: 'no-store' }),
      ])

      if (inquiriesRes.status === 403 || productsRes.status === 403) {
        setLoadState('forbidden')
        return
      }
      if (inquiriesRes.status >= 500 || productsRes.status >= 500) {
        setLoadState('error')
        return
      }

      const inqJson = inquiriesRes.ok ? ((await inquiriesRes.json()) as { items?: readonly SpamCandidateInquiryInput[] }) : { items: [] }
      const prodJson = productsRes.ok ? ((await productsRes.json()) as { items?: readonly ProductLifecycleItemInput[] }) : { items: [] }

      setSnapshot(
        normalizeExportSpamProductSnapshot({
          exportAllowed: true,
          inquiries: inqJson.items ?? [],
          products: prodJson.items ?? [],
        }),
      )
      setLoadState('ready')
    } catch {
      setLoadState('error')
    }
  }, [])

  useEffect(() => {
    if (shouldAutoFetch && initialSnapshot === undefined) {
      void loadLedger()
    }
  }, [shouldAutoFetch, initialSnapshot, loadLedger])

  const openExportDialog = () => {
    setExportScope(defaultScope)
    setExportFormat('CSV')
    setPiiRedacted(DEFAULT_PII_REDACTION_ENABLED)
    setUnmaskedComplianceConfirmed(false)
    setExportError(null)
    setExportRuntimeForbidden(false)
    setExportDialogOpen(true)
  }

  const handleProceedExportStepUp = () => {
    const check = validateExportRequestInput({
      exportAllowed: snapshot.exportAllowed && !exportRuntimeForbidden,
      scope: exportScope,
      format: exportFormat,
      piiRedacted,
      unmaskedComplianceConfirmed,
    })
    if (!check.ok) {
      setExportError(check.errorCode)
      return
    }
    setExportError(null)
    setExportDialogOpen(false)
    setTotpCode('')
    setStepUpState('PENDING')
    setStepUpProblem(null)
    setPendingExportIntent({
      scope: check.scope,
      format: check.format,
      piiRedacted: check.piiRedacted,
    })
  }

  const handleVerifyExportStepUp = async () => {
    if (!pendingExportIntent || stepUpSubmitting) return
    const formatCheck = validateOx01TotpCode(totpCode)
    if (!formatCheck.ok) {
      setStepUpState('REJECTED')
      return
    }
    if (verifyTotpCode) {
      const passed = await verifyTotpCode(formatCheck.code)
      if (!passed) {
        setStepUpState('REJECTED')
        return
      }
    }

    setStepUpSubmitting(true)
    setStepUpProblem(null)
    try {
      const res = await fetch('/api/exports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-Step-Up-Code': formatCheck.code,
        },
        body: JSON.stringify({
          scope: pendingExportIntent.scope,
          format: pendingExportIntent.format,
          piiRedacted: pendingExportIntent.piiRedacted,
        }),
      })

      if (res.status === 401) {
        setStepUpState('REJECTED')
        return
      }

      if (res.status === 403) {
        setPendingExportIntent(null)
        setExportRuntimeForbidden(true)
        setSnapshot((prev) => ({ ...prev, exportAllowed: false }))
        return
      }

      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setPendingExportIntent(null)
        setExportReceipt(null)
        setExportUnconnectedNotice(true)
        setSnapshot((prev) => ({ ...prev, exportBackendConnected: false }))
        return
      }

      if (!res.ok) {
        setStepUpProblem(res.status === 412 ? 'notEnrolled' : res.status === 429 ? 'locked' : res.status === 409 ? 'tooLarge' : 'failed')
        return
      }

      const payload = (await res.json()) as {
        exportJob?: { id?: string; recordCount?: number }
        content?: string
      }
      if (typeof payload.content === 'string') downloadExport(payload.content, pendingExportIntent)
      const matchedDataset = snapshot.datasets.find((d) => d.scope === pendingExportIntent.scope)
      const receiptRef = toShortEntityRef(payload.exportJob?.id ?? `${pendingExportIntent.scope}-${Date.now()}`, 'EXP')

      setExportUnconnectedNotice(false)
      setExportReceipt({
        receiptRef,
        scope: pendingExportIntent.scope,
        format: pendingExportIntent.format,
        piiRedacted: pendingExportIntent.piiRedacted,
        recordCount: payload.exportJob?.recordCount ?? matchedDataset?.recordCount ?? 0,
      })
      setPendingExportIntent(null)
    } catch {
      setStepUpProblem('failed')
    } finally {
      setStepUpSubmitting(false)
    }
  }

  const openSpamDialog = (inquiry: NormalizedSpamCandidateInquiry) => {
    setSpamTarget(inquiry)
    setSpamMode('ARCHIVE_ONLY')
    setSpamReason('UNSOLICITED_SEO_AD')
    setSpamNote('')
    setPermanentBlockConfirmed(false)
    setSpamErrors({})
    setSpamProblem(null)
    setSpamRestoredNotice(false)
  }

  const handleConfirmSpamSubmit = async () => {
    if (!spamTarget || spamSubmitting) return
    const check = validateSpamActionInput({
      inquiry: spamTarget,
      mode: spamMode,
      reasonCode: spamReason,
      permanentBlockConfirmed,
      note: spamNote,
    })
    if (!check.ok) {
      setSpamErrors(check.errors)
      return
    }
    setSpamErrors({})
    setSpamProblem(null)
    setSpamSubmitting(true)
    try {
      const res = await fetch(`/api/merchant/inquiries/${spamTarget.rawId}/spam`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          mode: check.mode,
          reasonCode: check.reasonCode,
          blockTarget: check.blockTarget,
          note: check.cleanNote,
        }),
      })

      if (res.status === 404 || res.status === 501 || res.status === 503) {
        setSpamTarget(null)
        setSpamReceipt(null)
        setSpamUnconnectedNotice(true)
        setSnapshot((prev) => ({ ...prev, spamBackendConnected: false }))
        return
      }

      if (!res.ok) {
        setSpamProblem(res.status === 409 ? 'noAddress' : res.status === 403 ? 'gone' : 'failed')
        return
      }

      const payload = (await res.json()) as {
        spamAction?: { id?: string; undoAvailable?: boolean }
      }
      const target = spamTarget
      setSpamTarget(null)
      setSpamUnconnectedNotice(false)
      setSnapshot((prev) => ({
        ...prev,
        inquiries: prev.inquiries.map((item) => (item.rawId === target.rawId ? { ...item, status: 'SPAM', markedSpam: true, appliedMode: check.mode } : item)),
      }))
      setSpamReceipt({
        receiptRef: toShortEntityRef(payload.spamAction?.id ?? `${target.shortRef}-spam`, 'BLK'),
        inquiryRawId: target.rawId,
        inquiryShortRef: target.shortRef,
        mode: check.mode,
        blockTarget: check.blockTarget,
        undoAvailable: payload.spamAction?.undoAvailable ?? true,
      })
    } finally {
      setSpamSubmitting(false)
    }
  }

  const handleUndoSpamMark = async () => {
    if (!spamReceipt || spamSubmitting) return
    setSpamSubmitting(true)
    try {
      const res = await fetch(`/api/merchant/inquiries/${spamReceipt.inquiryRawId}/spam/undo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
      })
      if (res.ok) {
        const targetRawId = spamReceipt.inquiryRawId
        setSnapshot((prev) => ({
          ...prev,
          inquiries: prev.inquiries.map((item) => (item.rawId === targetRawId ? { ...item, status: 'NEW', markedSpam: false, appliedMode: null } : item)),
        }))
        setSpamReceipt(null)
        setSpamRestoredNotice(true)
      } else {
        setSpamProblem('undoFailed')
      }
    } finally {
      setSpamSubmitting(false)
    }
  }

  const openCreateProductDialog = () => {
    setNewProductNameZh('')
    setNewProductSlug('')
    setSlugManuallyEdited(false)
    setNewProductModelNo('')
    setNewProductSku('')
    setNewProductCategoryId(snapshot.categories[0]?.rawId ?? '')
    setCreateProductErrors({})
    setCreateProductOpen(true)
  }

  const handleSubmitCreateProduct = async () => {
    if (createProductSubmitting) return
    const check = validateCreateProductInput({
      nameZh: newProductNameZh,
      slug: newProductSlug,
      modelNo: newProductModelNo,
      sku: newProductSku,
      categoryId: newProductCategoryId || null,
    })
    if (!check.ok) {
      setCreateProductErrors(check.errors)
      return
    }
    setCreateProductErrors({})
    setCreateProductSubmitting(true)
    try {
      const bodyPayload: Record<string, unknown> = {
        nameZh: check.nameZh,
        slug: check.slug,
        modelNo: check.modelNo,
        status: 'DRAFT',
      }
      if (check.sku) bodyPayload.sku = check.sku
      if (check.categoryId) bodyPayload.categoryId = check.categoryId

      const res = await fetch('/api/merchant/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(bodyPayload),
      })
      if (!res.ok) {
        setCreateProductErrors({ submit: 'SUBMIT_FAILED' })
        return
      }
      const data = (await res.json()) as { product?: Partial<ProductLifecycleItemInput> & { id?: string } }
      const matchedCat = snapshot.categories.find((c) => c.rawId === check.categoryId)
      const createdItem = normalizeProductLifecycleItem({
        id: data.product?.id ?? `PRD-${Date.now()}`,
        nameZh: data.product?.nameZh ?? check.nameZh,
        nameEn: check.nameZh,
        slug: data.product?.slug ?? check.slug,
        sku: data.product?.sku ?? check.sku,
        modelNo: data.product?.modelNo ?? check.modelNo,
        categoryLabel: locale === 'en' ? matchedCat?.labelEn : matchedCat?.labelZh,
        status: 'DRAFT',
        linkedQuoteCount: 0,
        activeInquiryCount: 0,
        confirmedFactCount: 0,
        updatedAtIso: data.product?.updatedAtIso ?? new Date().toISOString(),
      })

      setSnapshot((prev) => ({
        ...prev,
        products: [...prev.products, createdItem],
      }))
      setProductReceipt({
        receiptRef: toShortEntityRef(createdItem.rawId, 'RCP'),
        productShortRef: createdItem.shortRef,
        productName: locale === 'en' ? createdItem.nameEn : createdItem.nameZh,
        actionLabel: copy.productSection.createBtn,
      })
      setCreateProductOpen(false)
    } catch {
      setCreateProductErrors({ submit: 'SUBMIT_FAILED' })
    } finally {
      setCreateProductSubmitting(false)
    }
  }

  const openProductLifecycleDialog = (product: NormalizedProductLifecycleItem, action: ProductLifecycleAction) => {
    setLifecycleTarget({ product, action })
    setConfirmProductPhrase('')
    setAcknowledgeProductImpact(false)
    setLifecycleErrors({})
  }

  const handleConfirmProductLifecycle = async () => {
    if (!lifecycleTarget || lifecycleSubmitting) return
    const { product, action } = lifecycleTarget
    const check = validateProductLifecycleConfirmInput({
      product,
      action,
      typedPhrase: confirmProductPhrase,
      impactAcknowledged: acknowledgeProductImpact,
    })
    if (!check.ok) {
      setLifecycleErrors(check.errors)
      return
    }
    setLifecycleErrors({})
    setLifecycleRefusal(null)
    setLifecycleSubmitting(true)
    try {
      if (action === 'DELETE') {
        let res = await fetch(`/api/merchant/products/${product.rawId}`, {
          method: 'DELETE',
          headers: { Accept: 'application/json' },
        })
        if (res.status === 405) {
          res = await fetch(`/api/merchant/products/${product.rawId}/basic`, {
            method: 'DELETE',
            headers: { Accept: 'application/json' },
          })
        }
        if (res.status === 404 || res.status === 405 || res.status === 501 || res.status === 503) {
          setLifecycleTarget(null)
          setProductDeleteUnconnected(true)
          setSnapshot((prev) => ({ ...prev, productDeleteConnected: false }))
          return
        }
        if (!res.ok) {
          setLifecycleErrors({ submit: res.status === 403 ? 'FORBIDDEN' : 'SUBMIT_FAILED' })
          return
        }
        setProductDeleteUnconnected(false)
        setSnapshot((prev) => ({
          ...prev,
          products: prev.products.filter((item) => item.rawId !== product.rawId),
        }))
        setProductReceipt({
          receiptRef: toShortEntityRef(`${product.rawId}-del`, 'RCP'),
          productShortRef: product.shortRef,
          productName: locale === 'en' ? product.nameEn : product.nameZh,
          actionLabel: copy.productSection.actions.DELETE,
        })
        setLifecycleTarget(null)
        return
      }

      const nextStatus: ProductLifecycleStatus = action === 'PUBLISH' ? 'ACTIVE' : action === 'UNPUBLISH' ? 'DRAFT' : 'DISCONTINUED'

      const res = await fetch(`/api/merchant/products/${product.rawId}/basic`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      })
      if (!res.ok) {
        setLifecycleRefusal(await unconfirmedSpecsText(res, locale))
        setLifecycleErrors({ submit: res.status === 403 ? 'FORBIDDEN' : 'SUBMIT_FAILED' })
        return
      }

      setSnapshot((prev) => ({
        ...prev,
        products: prev.products.map((item) => (item.rawId === product.rawId ? { ...item, status: nextStatus } : item)),
      }))
      setProductReceipt({
        receiptRef: toShortEntityRef(`${product.rawId}-${action}`, 'RCP'),
        productShortRef: product.shortRef,
        productName: locale === 'en' ? product.nameEn : product.nameZh,
        actionLabel: copy.productSection.actions[action],
      })
      setLifecycleTarget(null)
    } catch {
      setLifecycleErrors({ submit: 'SUBMIT_FAILED' })
    } finally {
      setLifecycleSubmitting(false)
    }
  }

  if (loadState === 'loading') {
    return (
      <section data-workbench-state="loading" aria-busy="true" className="space-y-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <SkeletonCard lines={3} label={copy.states.loadingTitle} />
          <SkeletonCard lines={3} label={copy.states.loadingTitle} />
          <SkeletonCard lines={3} label={copy.states.loadingTitle} />
        </div>
        <SkeletonTable rows={3} columns={4} label={copy.states.loadingDescription} />
      </section>
    )
  }

  if (loadState === 'forbidden') {
    return (
      <section
        data-workbench-state="forbidden"
        role="alert"
        className="rounded-[var(--radius-card)] border border-warn/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-warn-soft text-warn">
            <Icon name="alertTriangle" size={20} />
          </span>
          <div className="min-w-0 space-y-1.5">
            <span className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{copy.states.forbiddenBadge}</span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.forbiddenTitle}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.forbiddenDescription}</p>
          </div>
        </div>
      </section>
    )
  }

  if (loadState === 'error') {
    return (
      <section
        data-workbench-state="error"
        role="alert"
        className="space-y-4 rounded-[var(--radius-card)] border border-danger/30 bg-surface p-6 shadow-[var(--shadow-card)]"
      >
        <div className="flex items-start gap-3">
          <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
            <Icon name="alertTriangle" size={20} />
          </span>
          <div className="min-w-0 space-y-1">
            <span className="inline-flex rounded-full bg-danger-soft px-2.5 py-0.5 text-xs font-medium text-danger">{copy.states.errorBadge}</span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.states.errorTitle}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.states.errorDescription}</p>
          </div>
        </div>
        <div>
          <Button type="button" variant="default" data-action="retry-workbench-load" onClick={() => void loadLedger()} className="min-h-11">
            {copy.states.retryLoad}
          </Button>
        </div>
      </section>
    )
  }

  // the server gives no export counts or samples, so only a caller-supplied dataset summary is shown
  const hasDatasetFigures = Boolean(initialSnapshot?.datasets?.length)
  const activeDataset = hasDatasetFigures ? (snapshot.datasets.find((d) => d.scope === exportScope) ?? snapshot.datasets[0]) : undefined
  const currentLifecycleEval = lifecycleTarget ? evaluateProductLifecycleTransition(lifecycleTarget.product, lifecycleTarget.action) : null
  const isLifecycleReadyToSubmit = lifecycleTarget
    ? validateProductLifecycleConfirmInput({
        product: lifecycleTarget.product,
        action: lifecycleTarget.action,
        typedPhrase: confirmProductPhrase,
        impactAcknowledged: acknowledgeProductImpact,
      }).ok
    : false

  return (
    <div data-workbench-state="ready" className="min-w-0 space-y-6">
      {/* 1. OT07 客户与经营数据隐私脱敏导出区块 */}
      <section
        data-section="export-privacy-card"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.exportSection.badge}</span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.exportSection.title}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.exportSection.subtitle}</p>
          </div>
          <Button type="button" variant="default" data-action="open-export-dialog" onClick={openExportDialog} className="min-h-11">
            {copy.exportSection.openBtn}
          </Button>
        </div>

        {!snapshot.exportAllowed || exportRuntimeForbidden ? (
          <div role="status" className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3.5 text-sm text-warn">
            {copy.exportSection.forbiddenNotice}
          </div>
        ) : null}

        {exportUnconnectedNotice || !snapshot.exportBackendConnected ? (
          <div
            data-export-honest-state="unconnected"
            role="status"
            className="space-y-1 rounded-[var(--radius-control)] border border-line-strong bg-canvas p-4"
          >
            <span className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{copy.exportSection.unconnectedBadge}</span>
            <p className="type-body-strong text-ink">{copy.exportSection.unconnectedTitle}</p>
            <p className="type-caption text-ink-muted">{copy.exportSection.unconnectedDescription}</p>
          </div>
        ) : null}

        {exportReceipt ? (
          <div
            data-section="export-receipt"
            role="status"
            aria-live="polite"
            className="space-y-3 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4"
          >
            <div className="flex items-center gap-2 text-ok">
              <Icon name="check" size={16} />
              <p className="type-body-strong">{copy.exportSection.receiptTitle}</p>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
              <DataRow label={copy.exportSection.receiptRefLabel} value={exportReceipt.receiptRef} />
              <DataRow label={copy.exportSection.receiptScopeLabel} value={copy.exportSection.scopes[exportReceipt.scope]} />
              <DataRow label={copy.exportSection.receiptFormatLabel} value={exportReceipt.format} />
              <DataRow
                label={copy.exportSection.receiptPrivacyLabel}
                value={exportReceipt.piiRedacted ? copy.exportSection.receiptMaskedTag : copy.exportSection.receiptUnmaskedTag}
              />
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {snapshot.datasets.map((dataset) => (
            <div key={dataset.scope} className="min-w-0 space-y-1.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{copy.exportSection.scopes[dataset.scope]}</p>
              {hasDatasetFigures ? (
                <>
                  <p className="type-caption text-ink-muted">
                    {copy.exportSection.recordCountLabel}: <span className="font-medium text-ink">{dataset.recordCount}</span>
                  </p>
                  <p className="type-caption text-ink-muted">
                    {copy.exportSection.piiFieldsLabel}: <span className="font-medium text-ink">{dataset.piiFieldCount}</span>
                  </p>
                </>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      {/* 2. OT08 垃圾询盘标记与来源拉黑区块 */}
      <section
        data-section="spam-quarantine-card"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="min-w-0 space-y-1">
          <span className="inline-flex rounded-full bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">{copy.spamSection.badge}</span>
          <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.spamSection.title}</h2>
          <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.spamSection.subtitle}</p>
        </div>

        {spamUnconnectedNotice || !snapshot.spamBackendConnected ? (
          <div data-spam-honest-state="unconnected" role="status" className="space-y-1 rounded-[var(--radius-control)] border border-line-strong bg-canvas p-4">
            <span className="inline-flex rounded-full bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">{copy.spamSection.unconnectedBadge}</span>
            <p className="type-body-strong text-ink">{copy.spamSection.unconnectedTitle}</p>
            <p className="type-caption text-ink-muted">{copy.spamSection.unconnectedDescription}</p>
          </div>
        ) : null}

        {spamRestoredNotice ? (
          <div role="status" aria-live="polite" className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-sm text-ok">
            {copy.spamSection.restoredNotice}
          </div>
        ) : null}

        {spamProblem === 'undoFailed' ? (
          <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
            {copy.spamDialog.problems.undoFailed}
          </p>
        ) : null}

        {spamReceipt ? (
          <div
            data-section="spam-receipt"
            role="status"
            aria-live="polite"
            className="space-y-3 rounded-[var(--radius-control)] border border-line-strong bg-canvas p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-ink">
                <Icon name="check" size={16} />
                <p className="type-body-strong">
                  {copy.spamSection.receiptTitle} ({spamReceipt.inquiryShortRef})
                </p>
              </div>
              {spamReceipt.undoAvailable ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-action="undo-spam-mark"
                  disabled={spamSubmitting}
                  onClick={() => void handleUndoSpamMark()}
                  className="min-h-11"
                >
                  {copy.spamSection.undoBtn}
                </Button>
              ) : null}
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <DataRow label={copy.spamSection.receiptRefLabel} value={spamReceipt.receiptRef} />
              <DataRow label={copy.spamSection.receiptModeLabel} value={copy.spamDialog.modes[spamReceipt.mode].title} />
              <DataRow label={copy.spamSection.receiptTargetLabel} value={spamReceipt.blockTarget ?? copy.spamSection.receiptTargetNone} />
            </div>
          </div>
        ) : null}

        {snapshot.inquiries.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas p-6 text-center text-sm text-ink-muted">
            {copy.spamSection.emptyHonest}
          </p>
        ) : (
          <div className="space-y-3">
            {snapshot.inquiries.map((inq) => (
              <div
                key={inq.rawId}
                data-inquiry-ref={inq.shortRef}
                className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-medium text-ink-muted">{inq.shortRef}</span>
                    <span className="type-body-strong text-ink [overflow-wrap:anywhere]">{inq.buyerDisplay}</span>
                    <span className="text-xs text-ink-muted">({inq.companyDisplay})</span>
                    <span
                      className={cn(
                        'inline-flex rounded-full px-2 py-0.5 text-xs font-medium',
                        inq.markedSpam ? 'bg-danger-soft text-danger' : 'bg-info-soft text-info',
                      )}
                    >
                      {inq.markedSpam
                        ? inq.appliedMode && inq.appliedMode !== 'ARCHIVE_ONLY'
                          ? copy.spamSection.statusSpamBlocked
                          : copy.spamSection.statusSpamArchived
                        : copy.spamSection.statusNormal}
                    </span>
                  </div>
                  <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                    {inq.senderEmail ?? copy.spamDialog.senderUnavailable} · {inq.countryDisplay} · {inq.receivedAtDisplay}
                  </p>
                  <p className="type-body text-ink [overflow-wrap:anywhere]">{inq.messagePreview}</p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" data-action="open-spam-dialog" onClick={() => openSpamDialog(inq)} className="min-h-11">
                    {copy.spamSection.openSpamBtn}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. OT11 新建产品与商品上架 / 下架 / 归档 / 删除生命周期管控区块 */}
      <section
        data-section="product-lifecycle-list"
        className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <span className="inline-flex rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-medium text-brand">{copy.productSection.badge}</span>
            <h2 className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.productSection.title}</h2>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.productSection.subtitle}</p>
          </div>
          <Button type="button" variant="default" data-action="open-create-product-dialog" onClick={openCreateProductDialog} className="min-h-11">
            {copy.productSection.createBtn}
          </Button>
        </div>

        {productDeleteUnconnected || !snapshot.productDeleteConnected ? (
          <div
            data-product-delete-honest="unconnected"
            role="status"
            className="space-y-1 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-4"
          >
            <span className="inline-flex rounded-full bg-surface px-2.5 py-0.5 text-xs font-medium text-warn">
              {copy.productSection.deleteUnconnectedBadge}
            </span>
            <p className="type-body-strong text-ink">{copy.productSection.deleteUnconnectedTitle}</p>
            <p className="type-caption text-ink-muted">{copy.productSection.deleteUnconnectedDescription}</p>
          </div>
        ) : null}

        {productReceipt ? (
          <div
            data-section="product-lifecycle-receipt"
            role="status"
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-3.5 text-sm text-ok"
          >
            <span className="font-medium">
              {copy.productSection.receiptTitle}: {productReceipt.productName} ({productReceipt.actionLabel})
            </span>
            <span className="font-mono text-xs">
              {copy.productSection.receiptRefLabel}: {productReceipt.receiptRef}
            </span>
          </div>
        ) : null}

        {snapshot.products.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas p-6 text-center text-sm text-ink-muted">
            {copy.productSection.emptyHonest}
          </p>
        ) : (
          <div className="space-y-3">
            {snapshot.products.map((prod) => {
              const displayName = locale === 'en' ? prod.nameEn : prod.nameZh
              return (
                <div
                  key={prod.rawId}
                  data-product-ref={prod.shortRef}
                  data-product-status={prod.status}
                  className="space-y-3 rounded-[var(--radius-control)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs text-ink-muted">{prod.shortRef}</span>
                        <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{displayName}</h3>
                        <span
                          className={cn(
                            'inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium',
                            prod.status === 'ACTIVE'
                              ? 'bg-ok-soft text-ok'
                              : prod.status === 'DISCONTINUED'
                                ? 'bg-warn-soft text-warn'
                                : 'bg-surface-muted text-ink-muted',
                          )}
                        >
                          {copy.productSection.statuses[prod.status]}
                        </span>
                      </div>
                      <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">
                        {copy.productSection.metrics.skuLabel}: <span className="font-mono text-ink">{prod.confirmToken}</span> ·{' '}
                        {copy.productSection.metrics.modelLabel}: {prod.modelNo} · /{prod.slug}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {prod.status !== 'ACTIVE' ? (
                        <Button
                          type="button"
                          variant="default"
                          size="sm"
                          data-action="open-product-lifecycle-dialog"
                          data-lifecycle-action="PUBLISH"
                          onClick={() => openProductLifecycleDialog(prod, 'PUBLISH')}
                          className="min-h-11"
                        >
                          {copy.productSection.actions.PUBLISH}
                        </Button>
                      ) : null}

                      {prod.status === 'ACTIVE' ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-action="open-product-lifecycle-dialog"
                          data-lifecycle-action="UNPUBLISH"
                          onClick={() => openProductLifecycleDialog(prod, 'UNPUBLISH')}
                          className="min-h-11"
                        >
                          {copy.productSection.actions.UNPUBLISH}
                        </Button>
                      ) : null}

                      {prod.status !== 'DISCONTINUED' ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-action="open-product-lifecycle-dialog"
                          data-lifecycle-action="ARCHIVE"
                          onClick={() => openProductLifecycleDialog(prod, 'ARCHIVE')}
                          className="min-h-11"
                        >
                          {copy.productSection.actions.ARCHIVE}
                        </Button>
                      ) : null}

                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        data-action="open-product-lifecycle-dialog"
                        data-lifecycle-action="DELETE"
                        onClick={() => openProductLifecycleDialog(prod, 'DELETE')}
                        className="min-h-11"
                      >
                        {copy.productSection.actions.DELETE}
                      </Button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <DataRow label={copy.productSection.metrics.quotesLabel} value={String(prod.linkedQuoteCount)} />
                    <DataRow label={copy.productSection.metrics.inquiriesLabel} value={String(prod.activeInquiryCount)} />
                    <DataRow label={copy.productSection.metrics.factsLabel} value={String(prod.confirmedFactCount)} />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* 弹窗 1：OT07 客户与数据导出隐私脱敏确认弹窗 */}
      <ExportSpamProductOverlay
        id="data-export-privacy-dialog"
        open={exportDialogOpen}
        onOpenChange={setExportDialogOpen}
        title={copy.exportDialog.title}
        description={copy.exportDialog.description}
        closeLabel={copy.exportDialog.closeLabel}
        viewportMode={viewportMode}
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setExportDialogOpen(false)} className="min-h-11">
              {copy.exportDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              variant="default"
              data-action="proceed-export-stepup"
              disabled={!snapshot.exportAllowed || exportRuntimeForbidden}
              onClick={handleProceedExportStepUp}
              className="min-h-11"
            >
              {copy.exportDialog.proceedStepUpBtn}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {!snapshot.exportAllowed || exportRuntimeForbidden ? (
            <div
              data-export-forbidden="true"
              role="alert"
              className="space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger"
            >
              <p className="font-semibold">{copy.exportDialog.forbiddenAlertTitle}</p>
              <p>{copy.exportDialog.forbiddenAlertBody}</p>
            </div>
          ) : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-export-scope`} className="block text-sm font-medium text-ink">
                {copy.exportDialog.scopeFieldLabel}
              </label>
              <select
                id={`${baseId}-export-scope`}
                name="exportScope"
                aria-invalid="false"
                value={exportScope}
                onChange={(e) => setExportScope(e.target.value as ExportDatasetScope)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                {EXPORT_DATASET_SCOPES.map((sc) => (
                  <option key={sc} value={sc}>
                    {copy.exportSection.scopes[sc]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-export-format`} className="block text-sm font-medium text-ink">
                {copy.exportDialog.formatFieldLabel}
              </label>
              <select
                id={`${baseId}-export-format`}
                name="exportFormat"
                aria-invalid="false"
                value={exportFormat}
                onChange={(e) => setExportFormat(e.target.value as ExportFileFormat)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                {EXPORT_FILE_FORMATS.map((fmt) => (
                  <option key={fmt} value={fmt}>
                    {copy.exportSection.formats[fmt]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2 rounded-[var(--radius-control)] border border-line-strong bg-canvas p-3.5">
            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm font-medium text-ink">
              <input
                type="checkbox"
                name="piiRedacted"
                checked={piiRedacted}
                onChange={(e) => {
                  setPiiRedacted(e.target.checked)
                  if (e.target.checked) setExportError(null)
                }}
                className="mt-1 size-4 shrink-0"
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">{copy.exportDialog.piiToggleLabel}</span>
            </label>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.exportDialog.piiToggleHint}</p>

            {activeDataset ? (
              <div
                data-export-pii-preview={piiRedacted ? 'masked' : 'plaintext'}
                className="mt-2 grid grid-cols-1 gap-2 border-t border-line pt-2.5 sm:grid-cols-2"
              >
                <DataRow label={copy.exportDialog.previewEmailLabel} value={piiRedacted ? activeDataset.maskedSampleEmail : activeDataset.rawSampleEmail} />
                <DataRow label={copy.exportDialog.previewPhoneLabel} value={piiRedacted ? activeDataset.maskedSamplePhone : activeDataset.rawSamplePhone} />
              </div>
            ) : null}
          </div>

          {!piiRedacted ? (
            <div className="space-y-2 rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-3.5">
              <p className="text-sm font-semibold text-warn [overflow-wrap:anywhere]">{copy.exportDialog.unmaskedWarningTitle}</p>
              <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm text-ink">
                <input
                  type="checkbox"
                  name="unmaskedComplianceConfirmed"
                  checked={unmaskedComplianceConfirmed}
                  onChange={(e) => {
                    setUnmaskedComplianceConfirmed(e.target.checked)
                    if (e.target.checked) setExportError(null)
                  }}
                  className="mt-1 size-4 shrink-0"
                />
                <span className="min-w-0 [overflow-wrap:anywhere]">{copy.exportDialog.unmaskedAckLabel}</span>
              </label>
            </div>
          ) : null}

          <div className="space-y-1.5 rounded-[var(--radius-control)] border border-line bg-surface-muted p-3.5 text-xs text-ink-muted">
            <p className="font-semibold text-ink">{copy.exportDialog.complianceBoxTitle}</p>
            <ul className="list-disc space-y-1 pl-4">
              <li>{copy.exportDialog.complianceBullet1}</li>
              <li>{copy.exportDialog.complianceBullet2}</li>
            </ul>
          </div>

          {exportError ? (
            <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
              {copy.exportDialog.errors[exportError]}
            </p>
          ) : null}
        </div>
      </ExportSpamProductOverlay>

      {/* 弹窗 2：OX01 6 位动态码再验证弹窗 */}
      <ExportSpamProductOverlay
        id="dialogs-stepup-dialog"
        open={pendingExportIntent !== null}
        onOpenChange={(open) => {
          if (!open && !stepUpSubmitting) setPendingExportIntent(null)
        }}
        title={copy.stepUpDialog.title}
        description={copy.stepUpDialog.description}
        closeLabel={copy.stepUpDialog.closeLabel}
        preventDismiss={stepUpSubmitting}
        viewportMode={viewportMode}
        dataAttributes={{ 'data-stepup-state': stepUpState }}
        footer={
          <>
            <Button type="button" variant="outline" disabled={stepUpSubmitting} onClick={() => setPendingExportIntent(null)} className="min-h-11">
              {copy.stepUpDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              variant="default"
              data-action="verify-stepup-submit"
              disabled={stepUpSubmitting}
              onClick={() => void handleVerifyExportStepUp()}
              className="min-h-11"
            >
              {stepUpSubmitting ? copy.stepUpDialog.submittingBtn : copy.stepUpDialog.verifySubmitBtn}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={`${baseId}-totp-code`} className="block text-sm font-medium text-ink">
              {copy.stepUpDialog.codeLabel}
            </label>
            <OneTimeCodeInput
              id={`${baseId}-totp-code`}
              name="totpCode"
              autoComplete="one-time-code"
              aria-invalid={stepUpState === 'REJECTED' ? 'true' : 'false'}
              placeholder={copy.stepUpDialog.codePlaceholder}
              value={totpCode}
              onChange={(next) => {
                setTotpCode(next)
                if (stepUpState === 'REJECTED') setStepUpState('PENDING')
              }}
            />
          </div>

          {stepUpProblem ? (
            <p
              role="alert"
              data-stepup-problem={stepUpProblem}
              className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 text-sm text-warn"
            >
              {copy.stepUpDialog.problems[stepUpProblem]}
            </p>
          ) : null}

          {stepUpState === 'REJECTED' ? (
            <div role="alert" className="space-y-1 rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3.5 text-sm text-danger">
              <p className="font-semibold">{copy.stepUpDialog.rejectedTitle}</p>
              <p>{copy.stepUpDialog.rejectedBody}</p>
            </div>
          ) : null}
        </div>
      </ExportSpamProductOverlay>

      {/* 弹窗 3：OT08 垃圾询盘标记与拉黑确认弹窗 */}
      <ExportSpamProductOverlay
        id="inquiry-spam-block-dialog"
        open={spamTarget !== null}
        onOpenChange={(open) => {
          if (!open && !spamSubmitting) setSpamTarget(null)
        }}
        title={copy.spamDialog.title}
        description={copy.spamDialog.description}
        closeLabel={copy.spamDialog.closeLabel}
        preventDismiss={spamSubmitting}
        viewportMode={viewportMode}
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              data-action="cancel-spam-dialog"
              disabled={spamSubmitting}
              onClick={() => setSpamTarget(null)}
              className="min-h-11"
            >
              {copy.spamDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              variant={spamMode === 'ARCHIVE_ONLY' ? 'default' : 'danger'}
              data-action="confirm-spam-submit"
              disabled={spamSubmitting}
              onClick={() => void handleConfirmSpamSubmit()}
              className="min-h-11"
            >
              {spamSubmitting
                ? copy.spamDialog.submittingBtn
                : spamMode === 'ARCHIVE_ONLY'
                  ? copy.spamDialog.confirmArchiveBtn
                  : copy.spamDialog.confirmBlockBtn}
            </Button>
          </>
        }
      >
        {spamTarget ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <DataRow label={copy.spamDialog.targetInquiryLabel} value={`${spamTarget.shortRef} · ${spamTarget.buyerDisplay}`} />
              <DataRow label={copy.spamDialog.senderEmailLabel} value={spamTarget.senderEmail ?? copy.spamDialog.senderUnavailable} />
              <DataRow label={copy.spamDialog.senderDomainLabel} value={spamTarget.senderDomain ?? copy.spamDialog.senderUnavailable} />
            </div>

            {spamProblem && spamProblem !== 'undoFailed' ? (
              <p
                role="alert"
                data-spam-problem={spamProblem}
                className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft p-3 text-sm text-warn"
              >
                {copy.spamDialog.problems[spamProblem]}
              </p>
            ) : null}

            <fieldset className="space-y-2">
              <legend className="text-sm font-medium text-ink">{copy.spamDialog.modeLegend}</legend>
              <div className="space-y-2">
                {SPAM_DISPOSITION_MODES.map((modeKey) => {
                  const isSelected = spamMode === modeKey
                  const isDestructiveBlock = modeKey !== 'ARCHIVE_ONLY'
                  const targetHint =
                    modeKey === 'BLOCK_SENDER_EMAIL' ? spamTarget.senderEmail : modeKey === 'BLOCK_SENDER_DOMAIN' ? spamTarget.senderDomain : null

                  return (
                    <label
                      key={modeKey}
                      className={cn(
                        'flex min-h-11 cursor-pointer items-start gap-3 rounded-[var(--radius-control)] border p-3.5',
                        isSelected
                          ? isDestructiveBlock
                            ? 'border-danger bg-danger-soft'
                            : 'border-brand bg-brand-soft'
                          : 'border-line bg-canvas hover:bg-surface-hover',
                      )}
                    >
                      <input
                        type="radio"
                        name="spamDispositionMode"
                        value={modeKey}
                        checked={isSelected}
                        onChange={() => {
                          setSpamMode(modeKey)
                          setPermanentBlockConfirmed(false)
                          setSpamErrors({})
                        }}
                        className="mt-1 size-4 shrink-0"
                      />
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">
                          {copy.spamDialog.modes[modeKey].title}
                          {targetHint ? <span className="ml-1.5 font-mono text-xs text-ink-muted">({targetHint})</span> : null}
                        </p>
                        <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.spamDialog.modes[modeKey].description}</p>
                      </div>
                    </label>
                  )
                })}
              </div>
            </fieldset>

            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-spam-reason`} className="block text-sm font-medium text-ink">
                {copy.spamDialog.reasonLabel}
              </label>
              <select
                id={`${baseId}-spam-reason`}
                name="spamReasonCode"
                aria-invalid="false"
                value={spamReason}
                onChange={(e) => setSpamReason(e.target.value as SpamReasonCode)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                {SPAM_REASON_CODES.map((rc) => (
                  <option key={rc} value={rc}>
                    {copy.spamDialog.reasons[rc]}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-spam-note`} className="block text-sm font-medium text-ink">
                {copy.spamDialog.noteLabel}
              </label>
              <textarea
                id={`${baseId}-spam-note`}
                name="spamAuditNote"
                rows={2}
                aria-invalid="false"
                placeholder={copy.spamDialog.notePlaceholder}
                value={spamNote}
                onChange={(e) => setSpamNote(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              />
            </div>

            {spamMode !== 'ARCHIVE_ONLY' ? (
              <div className="space-y-2 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-3.5">
                <p className="text-sm font-semibold text-danger">{copy.spamDialog.permanentWarningTitle}</p>
                <label className="flex min-h-11 cursor-pointer items-start gap-2.5 text-sm text-ink">
                  <input
                    type="checkbox"
                    name="permanentBlockConfirmed"
                    checked={permanentBlockConfirmed}
                    onChange={(e) => {
                      setPermanentBlockConfirmed(e.target.checked)
                      if (e.target.checked) setSpamErrors({})
                    }}
                    className="mt-1 size-4 shrink-0"
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{copy.spamDialog.permanentAckLabel}</span>
                </label>
              </div>
            ) : null}

            {spamErrors.mode || spamErrors.permanentConfirm || spamErrors.inquiry ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
                {copy.spamDialog.errors[spamErrors.mode ?? spamErrors.permanentConfirm ?? spamErrors.inquiry ?? 'INQUIRY_REQUIRED']}
              </p>
            ) : null}
          </div>
        ) : null}
      </ExportSpamProductOverlay>

      {/* 弹窗 4：OT11 新建产品弹窗 */}
      <ExportSpamProductOverlay
        id="create-product-dialog"
        open={createProductOpen}
        onOpenChange={(open) => {
          if (!open && !createProductSubmitting) setCreateProductOpen(false)
        }}
        title={copy.createProductDialog.title}
        description={copy.createProductDialog.description}
        closeLabel={copy.createProductDialog.closeLabel}
        preventDismiss={createProductSubmitting}
        viewportMode={viewportMode}
        footer={
          <>
            <Button type="button" variant="outline" disabled={createProductSubmitting} onClick={() => setCreateProductOpen(false)} className="min-h-11">
              {copy.createProductDialog.cancelBtn}
            </Button>
            <Button
              type="button"
              variant="default"
              data-action="submit-create-product"
              disabled={createProductSubmitting}
              onClick={() => void handleSubmitCreateProduct()}
              className="min-h-11"
            >
              {createProductSubmitting ? copy.createProductDialog.submittingBtn : copy.createProductDialog.submitBtn}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={`${baseId}-prod-name`} className="block text-sm font-medium text-ink">
              {copy.createProductDialog.nameLabel}
            </label>
            <input
              id={`${baseId}-prod-name`}
              name="productNameZh"
              type="text"
              aria-invalid={createProductErrors.nameZh ? 'true' : 'false'}
              placeholder={copy.createProductDialog.namePlaceholder}
              value={newProductNameZh}
              onChange={(e) => {
                const val = e.target.value
                setNewProductNameZh(val)
                if (!slugManuallyEdited) {
                  const autoSlug = slugifyProductKey(val)
                  if (autoSlug) setNewProductSlug(autoSlug)
                }
              }}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-prod-slug`} className="block text-sm font-medium text-ink">
                {copy.createProductDialog.slugLabel}
              </label>
              <input
                id={`${baseId}-prod-slug`}
                name="productSlug"
                type="text"
                aria-invalid={createProductErrors.slug ? 'true' : 'false'}
                placeholder={copy.createProductDialog.slugPlaceholder}
                value={newProductSlug}
                onChange={(e) => {
                  setSlugManuallyEdited(true)
                  setNewProductSlug(e.target.value)
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-prod-model`} className="block text-sm font-medium text-ink">
                {copy.createProductDialog.modelLabel}
              </label>
              <input
                id={`${baseId}-prod-model`}
                name="productModelNo"
                type="text"
                aria-invalid={createProductErrors.modelNo ? 'true' : 'false'}
                placeholder={copy.createProductDialog.modelPlaceholder}
                value={newProductModelNo}
                onChange={(e) => setNewProductModelNo(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-prod-sku`} className="block text-sm font-medium text-ink">
                {copy.createProductDialog.skuLabel}
              </label>
              <input
                id={`${baseId}-prod-sku`}
                name="productSku"
                type="text"
                aria-invalid="false"
                placeholder={copy.createProductDialog.skuPlaceholder}
                value={newProductSku}
                onChange={(e) => setNewProductSku(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor={`${baseId}-prod-category`} className="block text-sm font-medium text-ink">
                {copy.createProductDialog.categoryLabel}
              </label>
              <select
                id={`${baseId}-prod-category`}
                name="productCategoryId"
                aria-invalid="false"
                value={newProductCategoryId}
                onChange={(e) => setNewProductCategoryId(e.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 text-sm text-ink"
              >
                <option value="">{copy.createProductDialog.categoryUncategorized}</option>
                {snapshot.categories.map((cat) => (
                  <option key={cat.rawId} value={cat.rawId}>
                    {locale === 'en' ? cat.labelEn : cat.labelZh}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {createProductErrors.nameZh || createProductErrors.slug || createProductErrors.modelNo || createProductErrors.submit ? (
            <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
              {
                copy.createProductDialog.errors[
                  createProductErrors.nameZh ?? createProductErrors.slug ?? createProductErrors.modelNo ?? createProductErrors.submit ?? 'NAME_REQUIRED'
                ]
              }
            </p>
          ) : null}
        </div>
      </ExportSpamProductOverlay>

      {/* 弹窗 5：产品上架 / 下架 / 归档 / 删除生命周期高危确认弹窗 */}
      <ExportSpamProductOverlay
        id="product-lifecycle-confirm-dialog"
        open={lifecycleTarget !== null}
        onOpenChange={(open) => {
          if (!open && !lifecycleSubmitting) setLifecycleTarget(null)
        }}
        title={lifecycleTarget ? copy.lifecycleDialog.actions[lifecycleTarget.action].title : ''}
        description={lifecycleTarget ? copy.lifecycleDialog.actions[lifecycleTarget.action].description : ''}
        closeLabel={copy.lifecycleDialog.closeLabel}
        preventDismiss={lifecycleSubmitting}
        viewportMode={viewportMode}
        dataAttributes={{
          'data-lifecycle-action': lifecycleTarget?.action,
        }}
        footer={
          lifecycleTarget ? (
            <>
              <Button type="button" variant="outline" disabled={lifecycleSubmitting} onClick={() => setLifecycleTarget(null)} className="min-h-11">
                {copy.lifecycleDialog.cancelBtn}
              </Button>
              <Button
                type="button"
                variant={currentLifecycleEval?.isHighRisk ? 'danger' : 'default'}
                data-action="confirm-product-lifecycle"
                disabled={lifecycleSubmitting || !isLifecycleReadyToSubmit}
                onClick={() => void handleConfirmProductLifecycle()}
                className="min-h-11"
              >
                {lifecycleSubmitting ? copy.lifecycleDialog.submittingBtn : copy.lifecycleDialog.actions[lifecycleTarget.action].confirmBtn}
              </Button>
            </>
          ) : null
        }
      >
        {lifecycleTarget && currentLifecycleEval ? (
          <div className="space-y-4">
            <div data-product-impact-summary="" className="space-y-2.5 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5">
              <p className="text-sm font-semibold text-ink">
                {copy.lifecycleDialog.impactTitle}:{' '}
                <span className="font-normal text-ink-muted">
                  {locale === 'en' ? lifecycleTarget.product.nameEn : lifecycleTarget.product.nameZh} ({lifecycleTarget.product.shortRef})
                </span>
              </p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <DataRow label={copy.lifecycleDialog.impactQuotesLabel} value={String(lifecycleTarget.product.linkedQuoteCount)} />
                <DataRow label={copy.lifecycleDialog.impactInquiriesLabel} value={String(lifecycleTarget.product.activeInquiryCount)} />
                <DataRow label={copy.lifecycleDialog.impactFactsLabel} value={String(lifecycleTarget.product.confirmedFactCount)} />
              </div>
              {currentLifecycleEval.hasActiveDependencies && currentLifecycleEval.isHighRisk ? (
                <p className="rounded-[var(--radius-control)] bg-warn-soft p-2.5 text-xs font-medium text-warn">{copy.lifecycleDialog.activeDependencyAlert}</p>
              ) : null}
            </div>

            {currentLifecycleEval.isIrreversible ? (
              <div
                data-irreversible-warning="true"
                className="space-y-1 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-3.5 text-sm text-danger"
              >
                <p className="font-semibold">{copy.lifecycleDialog.irreversibleWarningTitle}</p>
                <p className="text-xs leading-relaxed">{copy.lifecycleDialog.irreversibleWarningBody}</p>
              </div>
            ) : null}

            {currentLifecycleEval.requiresPhraseMatch ? (
              <div className="space-y-2 rounded-[var(--radius-control)] border border-line-strong bg-surface p-3.5">
                <label htmlFor={`${baseId}-confirm-phrase`} className="block text-sm font-medium text-ink">
                  {copy.lifecycleDialog.phraseInputLabel}
                </label>
                <p className="type-caption text-ink-muted">
                  {copy.lifecycleDialog.phraseExpectedPrefix}: <code className="font-mono font-semibold text-ink">{lifecycleTarget.product.confirmToken}</code>
                </p>
                <input
                  id={`${baseId}-confirm-phrase`}
                  name="confirmProductPhrase"
                  type="text"
                  autoComplete="off"
                  aria-invalid={lifecycleErrors.phrase ? 'true' : 'false'}
                  value={confirmProductPhrase}
                  onChange={(e) => setConfirmProductPhrase(e.target.value)}
                  className="min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2 font-mono text-sm text-ink"
                />

                <label className="flex min-h-11 cursor-pointer items-start gap-2.5 pt-1 text-sm text-ink">
                  <input
                    type="checkbox"
                    name="acknowledgeProductImpact"
                    checked={acknowledgeProductImpact}
                    onChange={(e) => setAcknowledgeProductImpact(e.target.checked)}
                    className="mt-1 size-4 shrink-0"
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{copy.lifecycleDialog.impactAckLabel}</span>
                </label>
              </div>
            ) : null}

            {lifecycleErrors.phrase || lifecycleErrors.impactAck || lifecycleErrors.transition || lifecycleErrors.submit ? (
              <p role="alert" className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft p-3 text-sm font-medium text-danger">
                {(lifecycleErrors.submit && lifecycleRefusal) ||
                  copy.lifecycleDialog.errors[
                    lifecycleErrors.phrase ?? lifecycleErrors.impactAck ?? lifecycleErrors.transition ?? lifecycleErrors.submit ?? 'PRODUCT_REQUIRED'
                  ]}
              </p>
            ) : null}
          </div>
        ) : null}
      </ExportSpamProductOverlay>
    </div>
  )
}
