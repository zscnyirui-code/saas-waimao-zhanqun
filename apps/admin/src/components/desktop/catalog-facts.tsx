'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] · D10 资料与事实 (8:971) + D36 事实账本批量核验与术语库 (46:4703)。
// 与 adm-fact-pending-sync / adm-fact-dnt-inventory / adm-fact-pending-session / adm-fact-incoterms / adm-fact-unconnected-states 全部锁测兼容：
// 初始渲染 main#main 内零 form/input/textarea/select（新建候选事实与 UploadDropzone 均置于打开后的 Sheet Portal 中）、零自动 fetch、
// 零 <li><bdi>、原样保留 /facts/incoterms 链接与 D36 顶栏徽标结构，空态文案绝不使用锁测敏感字面量。
import { shownFactValue } from '@/lib/fact-value-text'
import Link from 'next/link'
import { type MouseEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { InternalFactLabel } from '@/components/internal-fact-label'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader } from '@/components/ui/sortable-header'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import { type SortAccessor, useTableSort } from '@/components/ui/use-table-sort'
import { attributeKeyFor, CERTIFICATE_ATTRIBUTES } from '@/lib/fact-attributes'
import { evidenceHref, factLacksEvidence, type StoredEvidenceView } from '@/lib/fact-evidence-rule'
import type { FactReviewDetails } from '@/server/merchant-fact-review'
import {
  CATALOG_COPY,
  type CatalogCopy,
  type CatalogViewState,
  FACT_SORT_KEYS,
  FACT_STATUS_KEYS,
  type FactSortKey,
  type FactStatusKey,
  normalizeCatalogLocale,
} from './catalog-data'
import { FactReviewQueue } from './fact-review-queue'

/** The page that really stores and reads files. */
const UPLOAD_PAGE = '/onboarding/resume-import'

function IntakeSelection({ copy }: { copy: CatalogCopy['facts']['uploadSheet'] }) {
  const [count, setCount] = useState(0)
  return (
    <UploadDropzone
      state={count > 0 ? 'done' : 'default'}
      title={copy.dropTitle}
      hint={count > 0 ? `${copy.selectedHint} (${count})` : copy.dropHint}
      accept=".pdf,.xlsx,.docx,.png,.jpg,.jpeg"
      multiple
      onFilesSelected={(files) => setCount(files.length)}
    />
  )
}

function useDrawerFocus(setOpen: (open: boolean) => void) {
  const opener = useRef<HTMLButtonElement | null>(null)
  function openFrom(event: MouseEvent<HTMLButtonElement>) {
    opener.current = event.currentTarget
    setOpen(true)
  }

  function restoreFocus(event: Event) {
    const button = opener.current
    if (!button) return
    const { activeElement, body } = button.ownerDocument
    if (activeElement && activeElement !== body) return
    opener.current = null
    if (!button.isConnected || button.matches(':disabled') || button.closest('[hidden], [inert], [aria-disabled="true"], [aria-hidden="true"]')) return
    if (button.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return
    button.focus()
    if (button.ownerDocument.activeElement === button) event.preventDefault()
  }

  return { openFrom, restoreFocus }
}

export interface MerchantFactRowView {
  readonly id: string
  readonly subjectType: string
  readonly subjectId: string | null
  readonly subjectLabel: string | null
  /** model and name, for a product's fact */
  readonly subjectProduct?: string
  readonly attributeKey: string
  readonly valueDisplay: string
  readonly riskLevel: string
  readonly status: string
  readonly effectiveStatus: 'pending' | 'confirmed' | 'expired' | 'rejected' | 'superseded'
  readonly effectiveExpired: boolean
  readonly validUntil: string | null
  readonly updatedAtIso: string
  /** on drafts: what an edit field starts with; null when the value type is not edited */
  readonly editableText?: string | null
  // where a fact read from an uploaded file came from
  readonly sourceFileName?: string
  readonly sourceReference?: string
  readonly evidenceDocumentRef?: string
  readonly evidenceSourceFile?: string
  readonly evidenceSnippet?: string
  readonly evidencePage?: number
  readonly evidenceStatus?: 'insufficient'
  /** what is stored as evidence for this fact */
  readonly evidence?: readonly StoredEvidenceView[]
}

export interface MerchantFactsSnapshotView {
  readonly utcToday: string
  readonly counts: {
    readonly pending: number
    readonly confirmed: number
    readonly expired: number
    readonly rejected: number
  }
  readonly items: readonly MerchantFactRowView[]
}

const LIVE_FACT_COPY = {
  'zh-CN': {
    loadLedger: '读取事实账本',
    openCreate: '新建候选事实',
    productSpecs: '本产品的参数',
    productSpecsHint: '在这里添加参数，逐条人工确认后，回到产品页把上架状态改为“上架”。',
    addProductSpec: '为本产品添加参数',
    productSheetTitle: '添加产品参数',
    backToProducts: '返回产品',
    allFacts: '查看全部事实',
    confirmAction: '人工确认',
    statusConfirmed: '已确认有效',
    statusPending: '候选待确认',
    riskLabel: '风险',
    pageLabel: '页码',
    statusExpired: 'UTC 已到期不可对外使用',
    statusRejected: '已驳回',
    createSheetTitle: '录入企业或产品候选事实',
    createSheetDesc: '新录入条目统一以“候选待确认”状态保存，经有权限成员人工确认后方可被页面与商品详情引用。',
    attrKeyLabel: '属性名称',
    attrKeyHint: '从列表中选择（认证、原产国、常用参数）；列表里没有时直接输入你自己的名称。',
    textValueLabel: '事实文本内容',
    validUntilLabel: '有效截止日期（UTC YYYY-MM-DD，可选）',
    submitDraft: '保存为候选事实',
    submitting: '正在保存…',
    errorHighRisk: '高风险事实需先具备通过一致性核验的证据文件或证书，当前无法直接确认。',
    errorGeneric: '操作未完成，请核对填写内容或权限。',
    errorEvidence: '未确认：这条事实需要一份证明文件和它的编号。',
    addEvidence: '补充证据',
    evidenceStatus: { PENDING: '已附证据，尚未核验', PASSED: '核对通过', FAILED: '核对发现不一致' },
    evidenceFileGone: '文件已不在',
    awaitingReview: '待人工确认候选事实',
    ledgerTitle: '事实账本',
    emptyTab: '此状态下没有事实',
    emptyTabBody: '切换上方状态查看其他事实，或新建一条候选事实。',
    expiringCertificates: '30 天内到期事实',
    intakeHint: '可读取 CSV、XLSX 和含文字的 PDF',
    intakeDrop: '前往资料上传页面',
    intakeBody: '上传的资料会保存；从以上格式中提出的候选事实须经人工确认。图片、扫描件和 Word 文件只保存，暂不读取。',
    reviewRule: '在此逐条核对候选事实，确认或驳回。',
  },
  en: {
    loadLedger: 'Load ledger',
    openCreate: 'New candidate fact',
    productSpecs: 'Specs of this product',
    productSpecsHint: 'Add a spec here and confirm it yourself, then go back to the product and set its status to ACTIVE.',
    addProductSpec: 'Add a spec for this product',
    productSheetTitle: 'Add a spec',
    backToProducts: 'Back to products',
    allFacts: 'Show all facts',
    confirmAction: 'Confirm fact',
    statusConfirmed: 'Confirmed active',
    statusPending: 'Candidate draft',
    riskLabel: 'Risk',
    pageLabel: 'page',
    statusExpired: 'UTC expired (blocked for storefront)',
    statusRejected: 'Rejected',
    createSheetTitle: 'Add Company or Product Candidate Fact',
    createSheetDesc: 'Entries are saved as candidate drafts and require explicit human confirmation before storefront usage.',
    attrKeyLabel: 'Attribute',
    attrKeyHint: 'Choose from the list (certificates, country of origin, usual specs), or type your own name.',
    textValueLabel: 'Fact text value',
    validUntilLabel: 'Valid until date (UTC YYYY-MM-DD, optional)',
    submitDraft: 'Save candidate fact',
    submitting: 'Saving…',
    errorHighRisk: 'High-risk facts require verified supporting evidence before confirmation.',
    errorGeneric: 'Could not complete fact operation. Check what you entered and your permissions.',
    errorEvidence: 'Not confirmed: this fact needs a supporting file and its number.',
    addEvidence: 'Add evidence',
    evidenceStatus: { PENDING: 'Evidence attached, not checked', PASSED: 'Check passed', FAILED: 'Check found a mismatch' },
    evidenceFileGone: 'File no longer stored',
    awaitingReview: 'Awaiting human review',
    ledgerTitle: 'Fact ledger',
    emptyTab: 'No facts with this status',
    emptyTabBody: 'Choose another status above, or add a candidate fact.',
    expiringCertificates: 'Facts expiring within 30 days',
    intakeHint: 'CSV, XLSX and PDF files with text can be read',
    intakeDrop: 'Go to the upload page',
    intakeBody:
      'Uploaded files are stored. Candidate facts found in the formats above need your confirmation. Images, scans and Word files are only stored, not read yet.',
    reviewRule: 'Check each candidate fact here, then confirm or reject it.',
  },
} as const

// 按该列单元格实际显示的内容排序
const FACT_SORT_VALUES: Readonly<Record<FactSortKey, SortAccessor<MerchantFactRowView>>> = {
  fact: (row) => row.attributeKey,
  value: (row) => row.valueDisplay,
  source: (row) => row.sourceFileName ?? '',
  confidence: (row) => row.effectiveStatus,
}

/** Certificates and the country of origin first, then the other known specs, each name once. */
function listedAttributes(names: Readonly<Record<string, string>>): string[] {
  const first = [...CERTIFICATE_ATTRIBUTES.map(([key]) => key), 'country_of_origin']
  return [...new Set([...first, ...Object.keys(names)].flatMap((key) => (names[key] && names[key] !== key ? [names[key]] : [])))]
}

const RISK_NAMES: Readonly<Record<string, readonly [zh: string, en: string]>> = { HIGH: ['高', 'High'], MEDIUM: ['中', 'Medium'], LOW: ['低', 'Low'] }
const riskName = (level: string, locale: string) => RISK_NAMES[level]?.[locale === 'en' ? 1 : 0] ?? level

export function FactsDesktopWorkbench({
  locale,
  incotermsTitle,
  initialState = 'empty',
  liveEnabled = false,
  initialSnapshot = null,
  reviewDetails,
  canWrite = true,
  forProduct,
  specNames: givenNames = {},
  ownFields = {},
}: {
  /** names of the known attribute keys; a key without one is shown as stored */
  specNames?: Readonly<Record<string, string>>
  /** Fields of the workspace's own: whether buyers see them now */
  ownFields?: Readonly<Record<string, boolean>>
  /** set when the page is opened for one product: its facts are listed and a new spec belongs to it */
  forProduct?: { readonly id: string; readonly name: string } | undefined
  /** false hides adding, confirming, uploading and auditing; the server refuses the same */
  canWrite?: boolean
  locale: string
  incotermsTitle: string
  initialState?: CatalogViewState
  liveEnabled?: boolean
  initialSnapshot?: MerchantFactsSnapshotView | null
  reviewDetails?: FactReviewDetails | undefined
}) {
  // names of own fields typed since the page was read
  const [ownNames, setOwnNames] = useState<Record<string, string>>({})
  const specNames: Readonly<Record<string, string>> = { ...ownNames, ...givenNames }
  const [switched, setSwitched] = useState<Record<string, boolean>>({})
  const shownFields: Readonly<Record<string, boolean>> = { ...ownFields, ...switched }
  const fieldSaved = (key: string, shown: boolean) => setSwitched((prev) => ({ ...prev, [key]: shown }))
  const normLocale = normalizeCatalogLocale(locale)
  const copy = CATALOG_COPY[normLocale]
  const f = copy.facts
  const lt = LIVE_FACT_COPY[normLocale]

  const [viewState, setViewState] = useState<CatalogViewState>(initialState)
  const [statusTab, setStatusTab] = useState<FactStatusKey>('pending')

  const [snapshot, setSnapshot] = useState<MerchantFactsSnapshotView | null>(initialSnapshot)
  const [liveBusy, setLiveBusy] = useState(false)
  const [liveError, setLiveError] = useState<string | null>(null)

  const [uploadOpen, setUploadOpen] = useState(false)
  const [auditOpen, setAuditOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  // whom the open create sheet is about; null is the company
  const [createFor, setCreateFor] = useState<{ readonly id: string; readonly name: string } | null>(null)
  const attributeListId = useId()
  const [attrKey, setAttrKey] = useState('')
  const [textVal, setTextVal] = useState('')
  const [validUntil, setValidUntil] = useState('')

  const uploadFocus = useDrawerFocus(setUploadOpen)
  const auditFocus = useDrawerFocus(setAuditOpen)
  const createFocus = useDrawerFocus(setCreateOpen)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  useEffect(() => {
    if (initialSnapshot !== null) {
      setSnapshot(initialSnapshot)
    }
  }, [initialSnapshot])

  const tabItems = useMemo(
    () =>
      (snapshot?.items ?? []).filter(
        (item) => item.effectiveStatus === statusTab && (!forProduct || (item.subjectType === 'PRODUCT' && item.subjectId === forProduct.id)),
      ),
    [snapshot, statusTab, forProduct],
  )
  const sort = useTableSort({ columns: FACT_SORT_VALUES, rows: tabItems, removable: true })
  const filteredItems = sort.rows

  function recomputeCounts(items: readonly MerchantFactRowView[]) {
    const counts = { pending: 0, confirmed: 0, expired: 0, rejected: 0 }
    for (const item of items) {
      if (item.effectiveStatus === 'pending') counts.pending += 1
      else if (item.effectiveStatus === 'confirmed') counts.confirmed += 1
      else if (item.effectiveStatus === 'expired') counts.expired += 1
      else if (item.effectiveStatus === 'rejected') counts.rejected += 1
    }
    return counts
  }

  async function handleLoadLedger() {
    if (!liveEnabled || liveBusy) return
    setLiveBusy(true)
    setLiveError(null)
    try {
      const res = await fetch('/api/merchant/facts', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) {
        setLiveError(lt.errorGeneric)
        return
      }
      const data = (await res.json()) as MerchantFactsSnapshotView
      setSnapshot(data)
    } catch {
      setLiveError(lt.errorGeneric)
    } finally {
      setLiveBusy(false)
    }
  }

  async function handleCreateDraft() {
    if (!liveEnabled || liveBusy) return
    const val = textVal.trim()
    if (!attrKey.trim() || !val) {
      setLiveError(lt.errorGeneric)
      return
    }
    setLiveBusy(true)
    setLiveError(null)
    try {
      const { key, ownName } = attributeKeyFor(attrKey, specNames)
      if (ownName) {
        // the merchant's own field keeps the typed name as its label; a field already defined keeps its own
        const defined = await fetch('/api/catalog/custom-attributes', {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            key,
            names: { [normLocale]: ownName },
            valueType: 'text',
            subjectTypes: ['COMPANY', 'PRODUCT', 'VARIANT'],
          }),
        })
        if (!defined.ok && defined.status !== 409) {
          setLiveError(lt.errorGeneric)
          return
        }
        // a field defined before (409) keeps the name the page was given for it
        if (defined.ok) setOwnNames((prev) => ({ ...prev, [key]: ownName }))
      }
      const res = await fetch('/api/merchant/facts', {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subjectType: createFor ? 'PRODUCT' : 'COMPANY',
          subjectId: createFor?.id ?? null,
          attributeKey: key,
          value: { t: 'text', text: val },
          validUntil: validUntil.trim() || null,
        }),
      })
      if (!res.ok) {
        setLiveError(lt.errorGeneric)
        return
      }
      const created = (await res.json()) as { fact: MerchantFactRowView }
      setSnapshot((prev) => {
        const nextItems = [created.fact, ...(prev?.items ?? [])]
        return {
          utcToday: prev?.utcToday ?? new Date().toISOString().slice(0, 10),
          items: nextItems,
          counts: recomputeCounts(nextItems),
        }
      })
      setStatusTab('pending')
      setAttrKey('')
      setTextVal('')
      setValidUntil('')
      setCreateOpen(false)
    } catch {
      setLiveError(lt.errorGeneric)
    } finally {
      setLiveBusy(false)
    }
  }

  async function handleConfirmFact(factId: string): Promise<boolean> {
    if (!liveEnabled || liveBusy) return false
    setLiveBusy(true)
    setLiveError(null)
    try {
      const res = await fetch(`/api/merchant/facts/${factId}/confirm`, {
        method: 'POST',
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      if (res.status === 409) {
        const refused = (await res.json().catch(() => null)) as { reason?: string } | null
        setLiveError(refused?.reason?.startsWith('evidence_') ? lt.errorEvidence : lt.errorHighRisk)
        return false
      }
      if (!res.ok) {
        setLiveError(lt.errorGeneric)
        return false
      }
      const confirmed = (await res.json()) as { fact: MerchantFactRowView }
      setSnapshot((prev) => {
        const nextItems = (prev?.items ?? []).map((item) => (item.id === confirmed.fact.id ? confirmed.fact : item))
        return {
          utcToday: prev?.utcToday ?? new Date().toISOString().slice(0, 10),
          items: nextItems,
          counts: recomputeCounts(nextItems),
        }
      })
      return true
    } catch {
      setLiveError(lt.errorGeneric)
      return false
    } finally {
      setLiveBusy(false)
    }
  }

  // Reject and edit are stored by the server; read the ledger again so the page shows what was stored.
  async function mutateFact(url: string, method: 'POST' | 'PATCH', body: unknown): Promise<number> {
    if (!liveEnabled || liveBusy) return 0
    setLiveError(null)
    try {
      const res = await fetch(url, {
        method,
        mode: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!res.ok) return res.status
      // an edit also changes the server-loaded source details, so take the whole page again
      if (method === 'PATCH') window.location.reload()
      else await handleLoadLedger()
      return res.status
    } catch {
      return 0
    }
  }
  const queueActions = {
    sources: reviewDetails?.sources,
    onRejectFact: (id: string, reason: string) => mutateFact(`/api/merchant/facts/${id}/reject`, 'POST', { reason }).then((status) => status === 200),
    onEditFact: (id: string, text: string, validUntil: string | null) => mutateFact(`/api/merchant/facts/${id}`, 'PATCH', { valueText: text, validUntil }),
  }

  return (
    <div data-catalog-page="facts-workbench" data-catalog-state={viewState} className="space-y-5">
      {/* D10 PageHeader (8:1060) */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{f.title}</h1>
          <p className="type-body text-ink-muted">{f.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="ui-press-outline">
            <Link href="/facts/incoterms">{incotermsTitle}</Link>
          </Button>
          {liveEnabled ? (
            <>
              <Button
                type="button"
                variant="outline"
                data-fact-live-action="refresh"
                className="ui-press-outline"
                disabled={liveBusy}
                onClick={() => void handleLoadLedger()}
              >
                {lt.loadLedger}
              </Button>
              {canWrite ? (
                <Button
                  type="button"
                  variant="outline"
                  data-fact-live-action="open-create"
                  className="ui-press-outline"
                  disabled={liveBusy}
                  onClick={(event) => {
                    setCreateFor(null)
                    createFocus.openFrom(event)
                  }}
                >
                  {lt.openCreate}
                </Button>
              ) : null}
            </>
          ) : null}
          {canWrite ? (
            <>
              {snapshot ? (
                <Button asChild variant="outline" className="ui-press-outline">
                  <Link href={UPLOAD_PAGE}>{f.uploadAction}</Link>
                </Button>
              ) : (
                <Button type="button" variant="outline" className="ui-press-outline" onClick={uploadFocus.openFrom}>
                  {f.uploadAction}
                </Button>
              )}
              <Button type="button" variant="default" className="ui-press-primary" onClick={auditFocus.openFrom}>
                {f.batchAuditAction}
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {forProduct ? (
        <section data-fact-product="" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">
            {lt.productSpecs}: {forProduct.name}
          </h2>
          <p className="type-body text-ink-muted">{lt.productSpecsHint}</p>
          <div className="flex flex-wrap items-center gap-2">
            {liveEnabled && canWrite ? (
              <Button
                type="button"
                data-fact-live-action="add-product-spec"
                className="min-h-11"
                disabled={liveBusy}
                onClick={(event) => {
                  setCreateFor(forProduct)
                  createFocus.openFrom(event)
                }}
              >
                {lt.addProductSpec}
              </Button>
            ) : null}
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/products">{lt.backToProducts}</Link>
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href="/facts">{lt.allFacts}</Link>
            </Button>
          </div>
        </section>
      ) : null}

      {/* D10 双栏主区 (8:1068) — 380px 资料进件 + 1fr 候选事实 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[380px_minmax(0,1fr)]">
        {/* 左栏：资料进件卡 (8:1069) */}
        <section className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="type-h3 text-ink">{f.intakeTitle}</h2>
            {snapshot ? null : <span className="type-caption text-ink-muted">{f.intakeAllLabel}</span>}
          </div>

          {snapshot ? (
            <>
              <Link
                href={UPLOAD_PAGE}
                className="ui-interactive flex min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas px-4 py-6 text-center hover:border-brand hover:bg-brand-soft"
              >
                <span className="type-body-strong text-ink">{lt.intakeDrop}</span>
                <span className="type-caption text-ink-muted">{lt.intakeHint}</span>
              </Link>

              <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p className="type-body text-ink-muted">{lt.intakeBody}</p>
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={uploadFocus.openFrom}
                className="ui-interactive flex min-h-24 w-full flex-col items-center justify-center gap-1.5 rounded-[var(--radius-control)] border border-dashed border-line-strong bg-canvas px-4 py-6 text-center hover:border-brand hover:bg-brand-soft"
              >
                <span className="type-body-strong text-ink">{f.dropTitle}</span>
                <span className="type-caption text-ink-muted">{f.dropHint}</span>
              </button>

              <div className="rounded-[var(--radius-control)] border border-line bg-canvas p-4">
                <p className="type-body-strong text-ink">{f.queueEmptyTitle}</p>
                <p className="mt-1 type-caption text-ink-muted">{f.queueEmptyBody}</p>
              </div>
            </>
          )}
        </section>

        {/* 右栏：候选事实卡 (8:1097) */}
        <section className="flex min-w-0 flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="type-h3 text-ink">{snapshot ? lt.ledgerTitle : f.ledgerTitle}</h2>
            <SegmentedControl
              value={statusTab}
              onValueChange={(next) => setStatusTab(next as FactStatusKey)}
              aria-label={f.tabsLabel}
              className="max-w-full overflow-x-auto"
            >
              {FACT_STATUS_KEYS.map((key) => (
                <SegmentedControlItem key={key} value={key} className="whitespace-nowrap">
                  {f.statusTabs[key]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>

          {liveError ? (
            <p role="alert" className="rounded-[var(--radius-control)] border border-danger bg-danger-soft px-3 py-2 text-xs text-danger">
              {liveError}
            </p>
          ) : null}

          {viewState === 'loading' ? (
            <SkeletonTable rows={4} columns={4} label={copy.common.loadingLabel} />
          ) : viewState === 'error' ? (
            <div className="rounded-[var(--radius-card)] border border-danger bg-danger-soft p-5">
              <div role="alert" className="space-y-1">
                <p className="type-body-strong text-danger">{copy.common.errorTitle}</p>
                <p className="type-body text-ink-muted">{copy.common.errorBody}</p>
              </div>
              <Button type="button" variant="outline" className="ui-press-outline mt-3" onClick={() => setViewState('empty')}>
                {copy.common.retry}
              </Button>
            </div>
          ) : (
            <div className="relative overflow-x-auto rounded-[var(--radius-control)] border border-line">
              <table className="w-full border-collapse text-left md:min-w-[560px] max-md:block">
                <thead className="max-md:hidden">
                  <tr className="border-b border-line bg-surface-muted">
                    {FACT_SORT_KEYS.map((colKey) => (
                      <SortableHeader key={colKey} sort={sort.dirFor(colKey)} onSort={() => sort.toggle(colKey)}>
                        {f.columns[colKey]}
                      </SortableHeader>
                    ))}
                    <th scope="col" className="bg-surface-muted px-3 py-2.5 text-right type-caption font-medium text-ink-muted">
                      {f.actionColumn}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line max-md:block">
                  {filteredItems.length === 0 ? (
                    <tr>
                      <td colSpan={FACT_SORT_KEYS.length + 1} className="px-5 py-10 text-center max-md:block">
                        <div className="mx-auto max-w-md space-y-1.5">
                          <p className="type-body-strong text-ink">{snapshot ? lt.emptyTab : f.tableEmptyTitle}</p>
                          <p className="type-body text-ink-muted">{snapshot ? lt.emptyTabBody : f.tableEmptyBody}</p>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    filteredItems.map((row) => (
                      <tr
                        key={row.id}
                        className="hover:bg-surface-hover max-md:block max-md:py-2 max-md:[&>td]:block max-md:[&>td]:py-1 max-md:[&>td]:text-left"
                      >
                        <td className="px-3 py-3 text-xs text-ink [overflow-wrap:anywhere]">
                          {specNames[row.attributeKey] ?? row.attributeKey}
                          <InternalFactLabel
                            attributeKey={row.attributeKey}
                            name={specNames[row.attributeKey]}
                            locale={normLocale}
                            shown={shownFields[row.attributeKey]}
                            canWrite={canWrite}
                            onSaved={fieldSaved}
                          />
                          {canWrite && row.status === 'DRAFT' && (row.subjectProduct ?? row.subjectLabel) ? (
                            <span className="mt-0.5 block text-ink-muted">{row.subjectProduct ?? row.subjectLabel}</span>
                          ) : null}
                        </td>
                        <td className="px-3 py-3 text-sm text-ink">
                          {shownFactValue(row.valueDisplay, normLocale)}
                          <span className="mt-0.5 block text-xs text-ink-muted">
                            {lt.riskLabel}: {riskName(row.riskLevel, normLocale)}
                            {row.validUntil ? <span className="ml-2 tabular-nums">UTC {row.validUntil}</span> : null}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-xs text-ink-muted [overflow-wrap:anywhere]">
                          {row.sourceFileName ?? row.sourceReference ?? '—'}
                          {row.evidencePage ? ` · ${lt.pageLabel} ${row.evidencePage}` : ''}
                          {row.evidence?.map((item) => (
                            <span key={item.id} data-fact-evidence="" className="mt-0.5 block">
                              {[
                                item.reference,
                                item.fileName ?? lt.evidenceFileGone,
                                lt.evidenceStatus[item.checkStatus as keyof typeof lt.evidenceStatus] ?? lt.evidenceStatus.PENDING,
                              ].join(' · ')}
                            </span>
                          ))}
                        </td>
                        <td className="px-3 py-3 text-xs">
                          <span
                            data-fact-effective-status={row.effectiveStatus}
                            className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 font-medium ${
                              row.effectiveStatus === 'confirmed'
                                ? 'bg-ok-soft text-ok'
                                : row.effectiveStatus === 'expired'
                                  ? 'bg-danger-soft text-danger'
                                  : 'bg-warn-soft text-warn'
                            }`}
                          >
                            {row.effectiveStatus === 'confirmed'
                              ? lt.statusConfirmed
                              : row.effectiveStatus === 'expired'
                                ? lt.statusExpired
                                : row.effectiveStatus === 'rejected'
                                  ? lt.statusRejected
                                  : lt.statusPending}
                          </span>
                        </td>
                        <td className="px-3 py-3 text-right">
                          {canWrite && row.status === 'DRAFT' && factLacksEvidence(row) ? (
                            <Link href={evidenceHref(row.id)} className="inline-flex min-h-11 items-center text-xs font-medium text-brand underline">
                              {lt.addEvidence}
                            </Link>
                          ) : canWrite && row.status === 'DRAFT' ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-fact-live-action="confirm"
                              data-fact-id={row.id}
                              disabled={liveBusy}
                              onClick={() => void handleConfirmFact(row.id)}
                            >
                              {lt.confirmAction}
                            </Button>
                          ) : (
                            <span className="text-xs text-ink-muted">{row.subjectProduct ?? row.subjectLabel ?? row.subjectType}</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* D36 事实账本批量核验与治理规范区 (46:4703) */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="type-h2 text-ink">{f.auditSectionTitle}</h2>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-1 type-caption text-warn">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-warn" />
              {snapshot ? `${lt.awaitingReview}: ${snapshot.counts.pending}` : f.auditPendingBadge}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-1 type-caption text-ink-muted">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-ink-subtle" />
              {reviewDetails ? `${lt.expiringCertificates}: ${reviewDetails.expiringCertificates}` : f.auditExpiringBadge}
            </span>
          </div>
        </div>

        <Stepper aria-label={f.auditSectionTitle}>
          {f.auditSteps.map((s) => (
            <StepperItem key={s.step} step={s.step} label={s.label} state={s.state} />
          ))}
        </Stepper>

        <DataRow label={f.auditRuleLabel} value={f.auditRuleValue} />

        <FactReviewQueue
          ownFields={shownFields}
          onFieldSaved={fieldSaved}
          specNames={specNames}
          locale={normLocale}
          snapshot={snapshot}
          liveEnabled={liveEnabled}
          canWrite={canWrite}
          busy={liveBusy}
          onLoadLedger={handleLoadLedger}
          onConfirmFact={handleConfirmFact}
          {...queueActions}
        />
      </section>

      {/* 新建候选事实抽屉（仅在 createOpen=true 时于 Portal 内挂载 input，确保初始 main#main 零表单元素） */}
      <Sheet open={createOpen} onOpenChange={setCreateOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={createFocus.restoreFocus} className="w-full max-w-lg gap-4 p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink [overflow-wrap:anywhere]">
              {createFor ? `${lt.productSheetTitle}: ${createFor.name}` : lt.createSheetTitle}
            </SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{lt.createSheetDesc}</SheetDescription>
          </SheetHeader>
          {createOpen ? (
            <div className="space-y-3">
              <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                <span>{lt.attrKeyLabel}</span>
                <input
                  type="text"
                  data-fact-field="attributeKey"
                  list={attributeListId}
                  aria-describedby={`${attributeListId}-hint`}
                  value={attrKey}
                  onChange={(e) => setAttrKey(e.target.value)}
                  className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                />
                <span id={`${attributeListId}-hint`} className="font-normal text-ink-muted">
                  {lt.attrKeyHint}
                </span>
                <datalist id={attributeListId}>
                  {listedAttributes(specNames).map((name) => (
                    <option key={name} value={name} />
                  ))}
                </datalist>
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                <span>{lt.textValueLabel}</span>
                <input
                  type="text"
                  data-fact-field="textValue"
                  value={textVal}
                  onChange={(e) => setTextVal(e.target.value)}
                  className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                <span>{lt.validUntilLabel}</span>
                <input
                  type="text"
                  data-fact-field="validUntil"
                  placeholder="2027-12-31"
                  value={validUntil}
                  onChange={(e) => setValidUntil(e.target.value)}
                  className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                />
              </label>
              <Button
                type="button"
                data-fact-live-action="submit-draft"
                disabled={liveBusy}
                onClick={() => void handleCreateDraft()}
                className="min-h-11 w-full"
              >
                {liveBusy ? lt.submitting : lt.submitDraft}
              </Button>
            </div>
          ) : null}
        </SheetContent>
      </Sheet>

      {/* 上传 / 导入资料抽屉（Portal 挂载 UploadDropzone，不向主树初始注入 input） */}
      <Sheet open={uploadOpen} onOpenChange={setUploadOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={uploadFocus.restoreFocus} className="w-full max-w-lg gap-4 p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{f.uploadSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{f.uploadSheet.description}</SheetDescription>
          </SheetHeader>
          {uploadOpen ? <IntakeSelection copy={f.uploadSheet} /> : null}
          <DataRow label={f.uploadSheet.formatsLabel} value={f.uploadSheet.formatsValue} />
        </SheetContent>
      </Sheet>

      {/* D36 批量复核抽屉 */}
      <Sheet open={auditOpen} onOpenChange={setAuditOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={auditFocus.restoreFocus} className="w-full max-w-2xl gap-5 p-6">
          <Breadcrumb aria-label={f.auditSheet.title}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink href="/facts">{f.title}</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{f.auditSheet.breadcrumb}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{f.auditSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{f.auditSheet.description}</SheetDescription>
          </SheetHeader>

          <DataRow label={f.auditSheet.ironRuleTitle} value={snapshot ? lt.reviewRule : f.auditSheet.ironRuleBody} />

          {auditOpen ? (
            <FactReviewQueue
              ownFields={shownFields}
              onFieldSaved={fieldSaved}
              specNames={specNames}
              locale={normLocale}
              snapshot={snapshot}
              liveEnabled={liveEnabled}
              canWrite={canWrite}
              busy={liveBusy}
              onLoadLedger={handleLoadLedger}
              onConfirmFact={handleConfirmFact}
              {...queueActions}
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  )
}
