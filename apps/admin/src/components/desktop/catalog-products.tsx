'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] · D09 产品 (8:727) + D24 产品编辑 (26:1777) 完整交互桌面工作台。
// 复用 13 个 Radix 共用原语中的 Breadcrumb、Button、SegmentedControl、MultiSelect、SortableHeader、
// SkeletonTable、Sheet、DataRow、Stepper 与 UploadDropzone；遵循 MWG tabs / dialog / copy-button / accessibility。
// 当 liveEnabled=false（默认单测挂载）时保持原样未连接抽屉态以兼容既有锁测；
// 当 liveEnabled=true（真实 /products 与 /products/catalog 页面）时接入真实 PostgreSQL 商品、已确认规格复制分享与站点同步入口。
import Link from 'next/link'
import { type MouseEvent, useEffect, useMemo, useRef, useState } from 'react'
import photoEn from '@/app/assets/direct-upload/messages.en.json'
import photoZh from '@/app/assets/direct-upload/messages.zh-CN.json'
import { PhotoOrder } from '@/app/assets/direct-upload/photo-order'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { MultiSelect } from '@/components/ui/multi-select'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader } from '@/components/ui/sortable-header'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import { type SortAccessor, useTableSort } from '@/components/ui/use-table-sort'
import { unconfirmedSpecsText } from '@/lib/product-listing-refusal'
import {
  CATALOG_COPY,
  type CatalogCopy,
  type CatalogViewState,
  normalizeCatalogLocale,
  PRODUCT_DETAIL_TAB_KEYS,
  PRODUCT_FILTER_KEYS,
  PRODUCT_SORT_KEYS,
  type ProductDetailTabKey,
  type ProductFilterKey,
  type ProductSortKey,
} from './catalog-data'
import { getProductContentStateCopy, PRODUCT_CONTENT_STATE_KINDS, type ProductContentStateKind } from './products-content-messages'
import { type ProductContentStateData, ProductsContentStatePanel } from './products-content-states'

const CT_MOUNT_COPY = {
  'zh-CN': {
    summaryTitle: '产品内容工作台边界与状态视图',
    summaryHint: '按需展开查看变体来源核验、包装字段、价格过期/不公开与版本对比规则，默认折叠不增加首屏请求。',
    expandLabel: '展开查看',
    collapseLabel: '收起',
    stateGroupLabel: '产品内容状态切换',
    pendingSku: '未选择型号',
    pendingCandidate: '待补充候选型号',
    pendingUnverified: '规格参数与原产地待绑定原件',
    cartonSavedSummary: '已记录本地单位与缺项说明，等待原件绑定',
    publicUnpublishedResult: '保持草稿状态，未同步至买家站',
    nextAttachSource: '补充可核验原件后再提交复核',
    currentVersionLabel: '当前草稿',
    previousVersionLabel: '上一记录',
    currentVersionSummary: '已确认参数与多语文案以当前台账为准',
    previousVersionSummary: '历史快照保持只读，不覆盖既往报价证据',
    keptCandidate: '已保留为未公开候选，不影响已发布主型号。',
    viewedThreshold: '批量导入与变体发布须逐型号绑定可核验来源文件。',
    savedPackagingDraft: '已切换至包装草稿保留视图；仅记录字段与缺项，未对外发布。',
    attachSourceHint: '请在事实与资料库绑定可核验原件后再提交公开复核。',
    addPriceEvidenceHint: '补充有效价格来源与有效期前，买家侧维持询价展示。',
    restorePreviewHint: '恢复历史版本将创建新草稿，不会覆盖已有发布记录或报价快照。',
    specSheetHint: '规格书仅汇总已确认参数，待核实字段不会写入公开输出。',
  },
  en: {
    summaryTitle: 'Product Content Governance & State Views',
    summaryHint:
      'Expand on demand to inspect variant source verification, packaging fields, expired or private pricing, and version comparison without extra initial requests.',
    expandLabel: 'Expand',
    collapseLabel: 'Collapse',
    stateGroupLabel: 'Product content states',
    pendingSku: 'No SKU selected',
    pendingCandidate: 'Candidate model pending',
    pendingUnverified: 'Specifications and origin awaiting source files',
    cartonSavedSummary: 'Units and missing fields recorded locally pending source binding',
    publicUnpublishedResult: 'Remains in draft and hidden from buyer pages',
    nextAttachSource: 'Attach verifiable source files before submitting for review',
    currentVersionLabel: 'Current draft',
    previousVersionLabel: 'Prior snapshot',
    currentVersionSummary: 'Confirmed specs and localized copy follow the active ledger',
    previousVersionSummary: 'Historical snapshots stay read-only without altering prior quote evidence',
    keptCandidate: 'Kept as an unpublished candidate without affecting the published model.',
    viewedThreshold: 'Batch import and variant publishing require verifiable source files per SKU.',
    savedPackagingDraft: 'Switched to packaging draft recorded view; fields remain unpublished.',
    attachSourceHint: 'Attach verifiable source files in the fact ledger before public review.',
    addPriceEvidenceHint: 'Buyers continue seeing a quote prompt until valid pricing evidence is added.',
    restorePreviewHint: 'Restoring an earlier version creates a new draft without overwriting published snapshots.',
    specSheetHint: 'Spec sheets include confirmed specs only; unverified fields stay excluded.',
  },
} as const

function buildProductContentStateData(product: MerchantProductRowView | null, kind: ProductContentStateKind, locale: 'zh-CN' | 'en'): ProductContentStateData {
  const c = CT_MOUNT_COPY[locale]
  const sku = product?.sku ?? product?.modelNo ?? product?.slug ?? c.pendingSku

  switch (kind) {
    case 'variant_source_required':
      return {
        kind,
        seriesSku: sku,
        candidateVariantLabel: product?.modelNo ?? c.pendingCandidate,
        unverifiedFields: c.pendingUnverified,
      }
    case 'packaging_fields': {
      const tp = product?.tradePackaging
      const cartonLoad =
        tp?.unitsPerCarton && tp?.moq
          ? `${tp.unitsPerCarton} pcs/ctn · MOQ ${tp.moq}`
          : tp?.unitsPerCarton
            ? `${tp.unitsPerCarton} pcs/ctn`
            : tp?.moq
              ? `MOQ ${tp.moq}`
              : null
      return {
        kind,
        sku,
        dimensionsMm: tp?.cartonDimensionsMm ?? null,
        weightsKg: tp?.grossWeightKg ?? null,
        cartonLoad,
        hsAndOrigin: tp?.originCountry ?? null,
      }
    }
    case 'packaging_saved': {
      const tp = product?.tradePackaging
      const recordedParts = [
        tp?.moq ? `MOQ ${tp.moq}` : null,
        tp?.cartonDimensionsMm ? `${tp.cartonDimensionsMm} mm` : null,
        tp?.grossWeightKg ? `${tp.grossWeightKg} kg` : null,
        tp?.unitsPerCarton ? `${tp.unitsPerCarton} pcs/ctn` : null,
      ].filter((part): part is string => Boolean(part))
      return {
        kind,
        sku,
        cartonRecordSummary: recordedParts.length > 0 ? recordedParts.join(' · ') : c.cartonSavedSummary,
        publicResultSummary: c.publicUnpublishedResult,
        nextStepHint: c.nextAttachSource,
      }
    }
    case 'price_expired':
      return {
        kind,
        sku,
        expiredAtIso: product?.updatedAtIso,
      }
    case 'price_private':
      return {
        kind,
        sku,
      }
    case 'version_compare':
      return {
        kind,
        sku,
        currentVersion: product ? `v${Math.max(1, product.revisionCount)}` : c.currentVersionLabel,
        currentSummary: c.currentVersionSummary,
        previousVersion: product && product.revisionCount > 1 ? `v${product.revisionCount - 1}` : c.previousVersionLabel,
        previousSummary: c.previousVersionSummary,
      }
  }
}

function ImportSelection({ copy }: { copy: CatalogCopy['products']['importSheet'] }) {
  const [count, setCount] = useState(0)
  return (
    <UploadDropzone
      state={count > 0 ? 'done' : 'default'}
      title={copy.dropTitle}
      hint={count > 0 ? `${copy.selectedHint} (${count})` : copy.dropHint}
      accept=".xlsx,.csv"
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

export interface ConfirmedProductSpecItemView {
  readonly key: string
  readonly label?: string
  readonly value: string
  readonly status?: 'CONFIRMED' | 'DRAFT' | 'PENDING' | 'EXPIRED' | 'REJECTED'
}

export interface MerchantProductTradePackagingView {
  readonly moq: string | null
  readonly cartonDimensionsMm: string | null
  readonly grossWeightKg: string | null
  readonly unitsPerCarton: string | null
  readonly originCountry: string | null
}

export interface MerchantProductRowView {
  readonly id: string
  readonly categoryId: string | null
  readonly categoryNameZh: string | null
  readonly sku: string | null
  readonly modelNo: string | null
  readonly nameZh: string
  readonly slug: string
  readonly status: string
  readonly priceDisplay: string
  readonly confirmedFactCount: number
  readonly expiredFactCount: number
  readonly mainAssetId: string | null
  readonly localesWithCopy: readonly string[]
  /** 已保存的英文文案：编辑抽屉的回填值与保存基线 */
  readonly enCopy?: EnCopySnapshot | null
  readonly revisionCount: number
  readonly updatedAtIso: string
  readonly confirmedSpecs?: readonly ConfirmedProductSpecItemView[]
  readonly tradePackaging?: MerchantProductTradePackagingView
  readonly tradeConfirmed?: MerchantProductTradePackagingView
}

export interface MerchantProductsSnapshotView {
  readonly products: readonly MerchantProductRowView[]
  readonly categories: ReadonlyArray<{ readonly id: string; readonly nameZh: string; readonly slug: string }>
  readonly uploadedImageAssets: ReadonlyArray<{ readonly id: string; readonly storageKey: string }>
  readonly canWrite?: boolean
  readonly unscannedAssetIds?: readonly string[]
}
const ZH_STATUS_NAMES: Readonly<Record<string, string>> = { DRAFT: '草稿', ACTIVE: '上架', DISCONTINUED: '停产' }
/** The stored status in Chinese; English shows the stored word, which reads as English. */
const statusName = (status: string, locale: string) => (locale === 'en' ? status : (ZH_STATUS_NAMES[status] ?? status))

const LIVE_PRODUCT_COPY = {
  'zh-CN': {
    loadProducts: '同步产品库',
    batchImportBody: '批量导入在新建 SKU 页进行：粘贴表格文本，逐行预检后发布合格条目。',
    openBatchImportCta: '打开批量预检与导入',
    editRow: '编辑',
    aiText: 'AI 文案与翻译',
    viewRow: '查看',
    nameZhLabel: '产品中文名称',
    slugLabel: '网址标识 (slug)',
    skuLabel: 'SKU 编码',
    modelNoLabel: '型号',
    categoryLabel: '分类',
    noCategory: '不分类',
    moqLabel: '最小起订量 (MOQ)',
    cartonDimensionsLabel: '外箱尺寸 (mm)',
    grossWeightLabel: '整箱毛重 (kg)',
    tradePendingNotice: '以下数值等待您确认。公开网站只显示已确认的数值：请到“事实账本”确认后重新发布。',
    tradeConfirmedValue: '已确认：',
    tradeNoConfirmedValue: '尚无已确认值，公开网站不显示',
    statusLabel: '上架状态',
    copyTitleEnLabel: '英文展示标题 (en)',
    copyDescEnLabel: '英文产品简介 (en)',
    saveAction: '保存产品与文案',
    savingAction: '正在保存…',
    savedNotice: '产品资料已保存。',
    errorNotice: '保存未完成，请核对必填字段（slug 仅限小写字母、数字与连字符）或权限。',
    nameRequired: '请填写产品名称。',
    slugRequired: '请填写网址标识（小写字母、数字与连字符）：当前名称无法自动生成。',
    titleRequiredNotice: '请先填写英文标题，才能保存文案。尚未保存任何内容。',
    copyNotSavedNotice: '产品其他资料已保存，但英文文案未保存。请重新打开该产品后再试。',
    photoLabel: '产品主图',
    photoHint: '从素材库中已上传的实拍图片里选择，保存后生效。',
    photoNone: '尚未设置主图。',
    photoEmpty: '素材库里还没有可选的实拍图片。',
    photoRemove: '移除主图',
    confirmedSpecsLabel: '已确认有效参数',
    specSummaryHeading: '已确认产品规格摘要',
    specProductField: '产品名称',
    specSlugField: '产品路径',
    specSkuField: 'SKU 编码',
    specModelField: '产品型号',
    specCategoryField: '所属分类',
    specConfirmedCountField: '已确认事实参数数',
    specLocalesField: '已就绪语种文案',
    specExcludedExpiredField: '已排除过期事实项',
    specGuardFooter: '说明：仅摘录已保存且经人工确认的事实账本记录，未确认草稿或过期参数均已排除。',
    specCopiedReceipt: '已复制已确认产品规格摘要到剪贴板（未保存或未确认字段已自动排除）。',
    specCopyFailedReceipt: '剪贴板访问受限，未能自动复制；你可直接选中下方已确认规格摘要手动复制。',
    specBlockedReceipt: '当前产品尚无已确认事实参数（或尚未保存入库），已拒绝复制未核实字段。请先前往资料与事实完成人工确认。',
    goToFactsCta: '前往资料与事实核验参数',
    drawerSubtitle: '参数只能引用已确认的事实。保存后写入本工作区的产品目录。',
    editTitle: '编辑产品',
    duplicateNotice: '未保存：本工作区已有产品使用了这个网址标识 (slug) 或 SKU 编码，请换一个。',
    specsCta: '为本产品添加或确认参数',
    syncPanelTitle: '站点编辑器与发布台同步入口',
    syncPanelHint: '保存产品资料后不会静默改写线上买家站；请前往可视化编辑器编排区块，并在站点发布台执行质检与静态编译上线。',
    syncPanelIncompleteHint: '提示：当前产品尚未绑定已确认事实参数，上线质检门禁将阻断未核实产品公开展示。',
    openSiteEditorCta: '前往站点编辑器编排产品',
    openReleaseConsoleCta: '前往站点发布台编译上线',
  },
  en: {
    loadProducts: 'Sync catalog',
    batchImportBody: 'Batch import runs on the New SKU page: paste spreadsheet rows, preflight each one, then publish the qualified entries.',
    openBatchImportCta: 'Open batch preflight & import',
    editRow: 'Edit',
    aiText: 'AI text and translation',
    viewRow: 'View',
    nameZhLabel: 'Product Internal Name',
    slugLabel: 'URL Slug',
    skuLabel: 'SKU Code',
    modelNoLabel: 'Model No.',
    categoryLabel: 'Category',
    noCategory: 'No category',
    moqLabel: 'Minimum Order Qty (MOQ)',
    cartonDimensionsLabel: 'Carton Size (mm)',
    grossWeightLabel: 'Gross Weight (kg)',
    tradePendingNotice: 'These values are waiting for your confirmation. The public site shows only confirmed values: confirm under Facts, then publish again.',
    tradeConfirmedValue: 'confirmed: ',
    tradeNoConfirmedValue: 'no confirmed value yet, not shown publicly',
    statusLabel: 'Listing Status',
    copyTitleEnLabel: 'English Storefront Title (en)',
    copyDescEnLabel: 'English Description (en)',
    saveAction: 'Save product & copy',
    savingAction: 'Saving…',
    savedNotice: 'Product and copy saved.',
    errorNotice: 'Could not save product. Verify required fields (lowercase slug) and permissions.',
    nameRequired: 'Enter the product name.',
    slugRequired: 'Enter a URL slug (lowercase letters, numbers and hyphens): none can be made from the name.',
    titleRequiredNotice: 'Enter an English title to save the copy. Nothing was saved yet.',
    copyNotSavedNotice: 'The other product details were saved, but the English copy was not. Reopen the product and try again.',
    photoLabel: 'Main photo',
    photoHint: 'Pick from the uploaded photos in your asset library. It applies when you save.',
    photoNone: 'No main photo yet.',
    photoEmpty: 'There are no uploaded photos in the asset library yet.',
    photoRemove: 'Remove photo',
    confirmedSpecsLabel: 'Confirmed valid specs',
    specSummaryHeading: 'Confirmed Product Specification Summary',
    specProductField: 'Product',
    specSlugField: 'Catalog Slug',
    specSkuField: 'SKU',
    specModelField: 'Model No.',
    specCategoryField: 'Category',
    specConfirmedCountField: 'Confirmed Fact Parameters',
    specLocalesField: 'Confirmed Copy Locales',
    specExcludedExpiredField: 'Excluded Expired Facts',
    specGuardFooter: 'Provenance note: Includes saved, human-confirmed ledger facts only; unsaved or unverified parameters are excluded.',
    specCopiedReceipt: 'Copied confirmed product specification summary to clipboard (unsaved and unverified fields excluded).',
    specCopyFailedReceipt: 'Clipboard write was blocked by the browser. Select and copy the confirmed specification summary below.',
    specBlockedReceipt: 'No confirmed fact parameters are bound to this product yet; copying unverified draft fields is blocked.',
    goToFactsCta: 'Confirm specs in Facts & Ledger',
    drawerSubtitle: 'Parameters may reference confirmed ledger facts only. Saving writes to this workspace catalog.',
    editTitle: 'Edit product',
    duplicateNotice: 'Not saved: another product in this workspace already uses this URL slug or SKU. Choose a different one.',
    specsCta: 'Add or confirm specs for this product',
    syncPanelTitle: 'Site Editor & Release Console Sync',
    syncPanelHint:
      'Catalog updates never silently mutate your live storefront. Arrange product blocks in Site Editor, then run QA and publish in Release Console.',
    syncPanelIncompleteHint: 'Note: This product currently has 0 confirmed facts and will be held back by the release QA gate until verified.',
    openSiteEditorCta: 'Open in Site Editor',
    openReleaseConsoleCta: 'Open Release Console',
  },
} as const

function buildConfirmedProductSpecSummary(product: MerchantProductRowView, locale: 'zh-CN' | 'en'): string {
  const lt = LIVE_PRODUCT_COPY[locale]
  const lines: string[] = [`[${lt.specSummaryHeading}]`, `${lt.specProductField}: ${product.nameZh}`, `${lt.specSlugField}: /products/${product.slug}`]
  if (product.sku && product.sku.trim().length > 0) {
    lines.push(`${lt.specSkuField}: ${product.sku.trim()}`)
  }
  if (product.modelNo && product.modelNo.trim().length > 0) {
    lines.push(`${lt.specModelField}: ${product.modelNo.trim()}`)
  }
  if (product.categoryNameZh && product.categoryNameZh.trim().length > 0) {
    lines.push(`${lt.specCategoryField}: ${product.categoryNameZh.trim()}`)
  }
  lines.push(`${lt.specConfirmedCountField}: ${product.confirmedFactCount}`)
  if (product.localesWithCopy.length > 0) {
    lines.push(`${lt.specLocalesField}: ${product.localesWithCopy.join(', ')}`)
  }
  if (product.confirmedSpecs && product.confirmedSpecs.length > 0) {
    for (const item of product.confirmedSpecs) {
      if ((item.status === undefined || item.status === 'CONFIRMED') && item.value.trim().length > 0) {
        lines.push(`- ${item.label ?? item.key}: ${item.value.trim()}`)
      }
    }
  }
  if (product.expiredFactCount > 0) {
    lines.push(`${lt.specExcludedExpiredField}: ${product.expiredFactCount}`)
  }
  lines.push(lt.specGuardFooter)
  return lines.join('\n')
}

const assetContentSrc = (assetId: string) => `/api/merchant/assets/${assetId.replaceAll('-', '')}/content`

interface EnCopySnapshot {
  readonly locale: 'en'
  readonly title: string
  readonly description: string | null
  readonly sellingPoints: readonly string[]
  readonly applications: readonly string[]
}

interface SpecShareFeedback {
  readonly status: 'copied' | 'copy_failed' | 'blocked'
  readonly message: string
  readonly summary: string | null
}

// 按该列单元格实际显示的内容排序
const PRODUCT_SORT_VALUES: Readonly<Record<ProductSortKey, SortAccessor<MerchantProductRowView>>> = {
  product: (row) => row.nameZh,
  sku: (row) => row.sku ?? row.modelNo ?? '',
  category: (row) => row.categoryNameZh ?? '',
  completeness: (row) => row.confirmedFactCount,
  certification: (row) => row.localesWithCopy.join(', '),
  price: (row) => row.status,
  site: (row) => row.updatedAtIso,
}

/** A URL slug from the first of these texts that has Latin letters or digits. */
const slugFrom = (...texts: readonly string[]) =>
  texts
    .map((text) =>
      text
        .normalize('NFKD')
        .toLowerCase()
        .replace(/\p{M}/gu, '')
        .replace(/[^a-z0-9]+/g, '-')
        .slice(0, 64)
        .replace(/^-+|-+$/g, ''),
    )
    .find(Boolean) ?? ''

const aiTextHref = (productId: string) => `/products/new-sku?tab=copy&product=${encodeURIComponent(productId)}`

export function ProductsCatalogWorkbench({
  locale,
  attributeEntry,
  initialState = 'empty',
  showBreadcrumb = true,
  liveEnabled = false,
  initialSnapshot = null,
  canWrite = true,
}: {
  /** false hides adding and importing; the server refuses the same */
  canWrite?: boolean
  locale: string
  attributeEntry?: { source: 'products' | 'catalog'; label: string }
  initialState?: CatalogViewState
  showBreadcrumb?: boolean
  liveEnabled?: boolean
  initialSnapshot?: MerchantProductsSnapshotView | null
}) {
  const normLocale = normalizeCatalogLocale(locale)
  const copy = CATALOG_COPY[normLocale]
  const p = copy.products
  const lt = LIVE_PRODUCT_COPY[normLocale]

  const [viewState, setViewState] = useState<CatalogViewState>(initialState)
  const [filter, setFilter] = useState<ProductFilterKey>('all')
  const [selectedCategories, setSelectedCategories] = useState<string[]>([])

  const [snapshot, setSnapshot] = useState<MerchantProductsSnapshotView | null>(initialSnapshot)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [formNameZh, setFormNameZh] = useState('')
  const [formSlug, setFormSlug] = useState('')
  const [missing, setMissing] = useState({ name: false, slug: false })
  const [formSku, setFormSku] = useState('')
  const [formModelNo, setFormModelNo] = useState('')
  const [formCategoryId, setFormCategoryId] = useState('')
  const [formMoq, setFormMoq] = useState('')
  const [formCartonDimensionsMm, setFormCartonDimensionsMm] = useState('')
  const [formGrossWeightKg, setFormGrossWeightKg] = useState('')
  const [formStatus, setFormStatus] = useState<'DRAFT' | 'ACTIVE' | 'DISCONTINUED'>('DRAFT')
  const [formPhotoId, setFormPhotoId] = useState<string | null>(null)
  const [formCopyTitleEn, setFormCopyTitleEn] = useState('')
  const [formCopyDescEn, setFormCopyDescEn] = useState('')
  const [liveBusy, setLiveBusy] = useState(false)
  const [liveFeedback, setLiveFeedback] = useState<{ kind: 'ok' | 'err'; text: string; specsFor?: string } | null>(null)
  const [specShareFeedback, setSpecShareFeedback] = useState<SpecShareFeedback | null>(null)
  const [syncPanelOpen, setSyncPanelOpen] = useState(false)
  const lastAnnouncedSpecRef = useRef('')

  const [detailOpen, setDetailOpen] = useState(false)
  const [detailTab, setDetailTab] = useState<ProductDetailTabKey>('specs')
  const [importOpen, setImportOpen] = useState(false)
  const [contentStatesOpen, setContentStatesOpen] = useState(false)
  const [contentStateKind, setContentStateKind] = useState<ProductContentStateKind>('variant_source_required')
  const [contentStateFeedback, setContentStateFeedback] = useState<string | null>(null)
  const ctMountCopy = CT_MOUNT_COPY[normLocale]
  const contentCopy = getProductContentStateCopy(normLocale)
  const detailFocus = useDrawerFocus(setDetailOpen)
  const importFocus = useDrawerFocus(setImportOpen)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  useEffect(() => {
    if (initialSnapshot !== null) {
      setSnapshot(initialSnapshot)
    }
  }, [initialSnapshot])

  // A category added in the panel below the list can be chosen at once
  useEffect(() => {
    const update = (event: Event) => {
      const categories = (event as CustomEvent<MerchantProductsSnapshotView['categories']>).detail
      setSnapshot((prev) => (prev ? { ...prev, categories } : prev))
    }
    window.addEventListener('product-categories', update)
    return () => window.removeEventListener('product-categories', update)
  }, [])
  const products = snapshot?.products ?? []

  const activeEditingProduct = useMemo(() => {
    if (!editingId) return null
    return products.find((item) => item.id === editingId) ?? null
  }, [editingId, products])
  // trade values the server holds as drafts: saved, but not what the public site shows
  const tradePending = (
    [
      ['moq', 'moqLabel'],
      ['cartonDimensionsMm', 'cartonDimensionsLabel'],
      ['grossWeightKg', 'grossWeightLabel'],
    ] as const
  ).flatMap(([key, label]) => {
    const value = activeEditingProduct?.tradePackaging?.[key]
    const confirmed = activeEditingProduct?.tradeConfirmed?.[key] ?? null
    return value && value !== confirmed ? [{ label, value, confirmed }] : []
  })

  const categoryOptions = useMemo(() => {
    if (liveEnabled && snapshot && snapshot.categories.length > 0) {
      return snapshot.categories.map((c) => ({ value: c.id, label: c.nameZh }))
    }
    return p.categoryOptions
  }, [liveEnabled, snapshot, p.categoryOptions])

  const filteredProducts = useMemo(() => {
    let list = [...products]
    if (selectedCategories.length > 0) {
      list = list.filter((item) => item.categoryId !== null && selectedCategories.includes(item.categoryId))
    }
    if (filter === 'incomplete') {
      list = list.filter((item) => item.confirmedFactCount === 0 || item.localesWithCopy.length === 0)
    } else if (filter === 'expiring') {
      list = list.filter((item) => item.expiredFactCount > 0)
    }
    return list
  }, [products, selectedCategories, filter])
  const sort = useTableSort({ columns: PRODUCT_SORT_VALUES, rows: filteredProducts, removable: true })
  const visibleProducts = sort.rows

  // 词条里的占位 0 换成本租户的实际条数（筛选页签与当前视图）
  const tabCounts: Record<ProductFilterKey, number> = {
    all: products.length,
    incomplete: products.filter((item) => item.confirmedFactCount === 0 || item.localesWithCopy.length === 0).length,
    expiring: products.filter((item) => item.expiredFactCount > 0).length,
  }
  const withCount = (label: string, count: number) => label.replace(/\b0\b/, String(count))

  function resetDrawerPanels() {
    setSpecShareFeedback(null)
    setSyncPanelOpen(false)
  }

  function handleOpenCreate(event: MouseEvent<HTMLButtonElement>) {
    if (liveEnabled) {
      setEditingId(null)
      setFormNameZh('')
      setFormSlug('')
      setFormSku('')
      setFormModelNo('')
      setFormCategoryId('')
      setFormMoq('')
      setFormCartonDimensionsMm('')
      setFormGrossWeightKg('')
      setFormStatus('DRAFT')
      setFormPhotoId(null)
      setFormCopyTitleEn('')
      setFormCopyDescEn('')
      setLiveFeedback(null)
      setMissing({ name: false, slug: false })
      resetDrawerPanels()
    }
    detailFocus.openFrom(event)
  }

  function handleOpenEdit(row: MerchantProductRowView, event: MouseEvent<HTMLButtonElement>) {
    setEditingId(row.id)
    setFormNameZh(row.nameZh)
    setFormSlug(row.slug)
    setFormSku(row.sku ?? '')
    setFormModelNo(row.modelNo ?? '')
    setFormCategoryId(row.categoryId ?? '')
    setFormMoq(row.tradePackaging?.moq ?? '')
    setFormCartonDimensionsMm(row.tradePackaging?.cartonDimensionsMm ?? '')
    setFormGrossWeightKg(row.tradePackaging?.grossWeightKg ?? '')
    setFormPhotoId(row.mainAssetId)
    setFormStatus(row.status === 'ACTIVE' || row.status === 'DISCONTINUED' ? row.status : 'DRAFT')
    setFormCopyTitleEn(row.enCopy?.title ?? '')
    setFormCopyDescEn(row.enCopy?.description ?? '')
    setLiveFeedback(null)
    setMissing({ name: false, slug: false })
    resetDrawerPanels()
    detailFocus.openFrom(event)
  }

  async function handleShareConfirmedSpecs() {
    if (!liveEnabled) return

    const hasConfirmedSpecs =
      activeEditingProduct !== null &&
      (activeEditingProduct.confirmedFactCount > 0 ||
        (activeEditingProduct.confirmedSpecs?.some((s) => (s.status === undefined || s.status === 'CONFIRMED') && s.value.trim().length > 0) ?? false))

    if (!activeEditingProduct || !hasConfirmedSpecs) {
      setSpecShareFeedback({
        status: 'blocked',
        message: lt.specBlockedReceipt,
        summary: null,
      })
      return
    }

    const summary = buildConfirmedProductSpecSummary(activeEditingProduct, normLocale)
    let copied = false
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(summary)
        copied = true
      }
    } catch {
      copied = false
    }

    if (copied) {
      // 遵循 mwg: copy-button（VoiceOver 连续相同文本播报去重处理，且不禁用复制按钮）
      let msg: string = lt.specCopiedReceipt
      if (msg === lastAnnouncedSpecRef.current) {
        msg = `${msg}\u00A0`
      }
      lastAnnouncedSpecRef.current = msg
      setSpecShareFeedback({
        status: 'copied',
        message: msg,
        summary,
      })
    } else {
      setSpecShareFeedback({
        status: 'copy_failed',
        message: lt.specCopyFailedReceipt,
        summary,
      })
    }
  }

  async function handleLoadSnapshot() {
    if (!liveEnabled || liveBusy) return
    setLiveBusy(true)
    setLiveFeedback(null)
    try {
      const res = await fetch('/api/merchant/products', { method: 'GET', mode: 'same-origin', cache: 'no-store' })
      if (!res.ok) {
        setLiveFeedback({ kind: 'err', text: lt.errorNotice })
        return
      }
      const data = (await res.json()) as MerchantProductsSnapshotView
      setSnapshot(data)
    } catch {
      setLiveFeedback({ kind: 'err', text: lt.errorNotice })
    } finally {
      setLiveBusy(false)
    }
  }

  async function handleSaveLiveProduct() {
    if (!liveEnabled || liveBusy) return
    const trimmedName = formNameZh.trim()
    // an empty slug is made from what is already typed, and shown in its field
    const trimmedSlug = formSlug.trim() || slugFrom(formCopyTitleEn, formNameZh, formModelNo, formSku)
    setMissing({ name: !trimmedName, slug: !trimmedSlug })
    if (!trimmedName || !trimmedSlug) {
      setLiveFeedback({ kind: 'err', text: !trimmedName ? lt.nameRequired : lt.slugRequired })
      return
    }
    setFormSlug(trimmedSlug)
    // 没有标题的文案存不了，发任何请求之前先提示
    if (!formCopyTitleEn.trim() && (formCopyDescEn.trim() || (editingId && activeEditingProduct?.enCopy))) {
      setLiveFeedback({ kind: 'err', text: lt.titleRequiredNotice })
      return
    }

    setLiveBusy(true)
    setLiveFeedback(null)
    // 主图与贸易包装字段只在新增非空或编辑发生变更时才发送，避免无关请求改动其他字段
    const photo = formPhotoId !== (activeEditingProduct?.mainAssetId ?? null) ? { mainAssetId: formPhotoId } : {}
    const trimmedMoq = formMoq.trim()
    const trimmedCarton = formCartonDimensionsMm.trim()
    const trimmedWeight = formGrossWeightKg.trim()
    const baseTrade = activeEditingProduct?.tradePackaging
    const createTradeFields = {
      ...(trimmedMoq ? { moq: trimmedMoq } : {}),
      ...(trimmedCarton ? { cartonDimensionsMm: trimmedCarton } : {}),
      ...(trimmedWeight ? { grossWeightKg: trimmedWeight } : {}),
    }
    const patchTradeFields =
      editingId !== null
        ? {
            ...(trimmedMoq !== (baseTrade?.moq ?? '') ? { moq: trimmedMoq || null } : {}),
            ...(trimmedCarton !== (baseTrade?.cartonDimensionsMm ?? '') ? { cartonDimensionsMm: trimmedCarton || null } : {}),
            ...(trimmedWeight !== (baseTrade?.grossWeightKg ?? '') ? { grossWeightKg: trimmedWeight || null } : {}),
          }
        : {}
    try {
      let targetId = editingId
      let latestRow: MerchantProductRowView | null = null
      // Keep every stored state at once: a later step may fail, and the next save has to update this product
      const keep = (row: MerchantProductRowView) => {
        latestRow = row
        setEditingId(row.id)
        setSnapshot((prev) => {
          const base = prev ?? { products: [], categories: [], uploadedImageAssets: [] }
          const exists = base.products.some((x) => x.id === row.id)
          return { ...base, products: exists ? base.products.map((x) => (x.id === row.id ? row : x)) : [row, ...base.products] }
        })
      }

      if (!targetId) {
        const createRes = await fetch('/api/merchant/products', {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            nameZh: trimmedName,
            slug: trimmedSlug,
            sku: formSku.trim() || null,
            modelNo: formModelNo.trim() || null,
            ...(formCategoryId ? { categoryId: formCategoryId } : {}),
            status: 'DRAFT',
            priceDisplay: 'INQUIRY',
            ...createTradeFields,
          }),
        })
        if (!createRes.ok) {
          setLiveFeedback({ kind: 'err', text: createRes.status === 409 ? lt.duplicateNotice : lt.errorNotice })
          return
        }
        const created = (await createRes.json()) as { product: MerchantProductRowView }
        targetId = created.product.id
        keep(created.product)
      }

      // 内容有变化才写文案；服务端在一个事务里写入，上架状态不动
      const baseline = editingId ? (activeEditingProduct?.enCopy ?? null) : null
      const title = formCopyTitleEn.trim()
      const description = formCopyDescEn.trim() || null
      let copyFailed = false
      if (title && targetId && (title !== baseline?.title || description !== baseline.description)) {
        const next: EnCopySnapshot = {
          locale: 'en',
          title,
          description,
          sellingPoints: baseline?.sellingPoints ?? [],
          applications: baseline?.applications ?? [],
        }
        const copyRes = await fetch(`/api/merchant/products/${targetId}/copy/en`, {
          method: 'PUT',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expected: baseline, next, keepListed: true }),
        })
        copyFailed = !copyRes.ok
        const stored = latestRow ?? activeEditingProduct
        if (copyRes.ok && stored) keep({ ...stored, enCopy: next })
      }

      let refusal: string | null = null

      if (targetId && (editingId !== null || formStatus !== 'DRAFT' || formCopyTitleEn.trim() || formPhotoId !== null)) {
        const patch = (status?: string) =>
          fetch(`/api/merchant/products/${targetId}/basic`, {
            method: 'PATCH',
            mode: 'same-origin',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              nameZh: trimmedName,
              slug: trimmedSlug,
              sku: formSku.trim() || null,
              modelNo: formModelNo.trim() || null,
              ...(editingId !== null && formCategoryId !== (activeEditingProduct?.categoryId ?? '') ? { categoryId: formCategoryId || null } : {}),
              status,
              ...photo,
              ...patchTradeFields,
            }),
          })
        let patchRes = await patch(formStatus)
        if (patchRes.status === 409) {
          const draft = (latestRow ?? activeEditingProduct)?.status === 'DRAFT'
          refusal = await unconfirmedSpecsText(patchRes.clone(), locale, draft ? true : 'kept')
          // refused only for going live: store everything else and leave the status as it is
          if (refusal) patchRes = await patch()
        }
        if (!patchRes.ok) {
          setLiveFeedback({ kind: 'err', text: patchRes.status === 409 ? lt.duplicateNotice : lt.errorNotice })
          return
        }
        const patched = (await patchRes.json()) as { product: MerchantProductRowView }
        keep(patched.product)
        if (refusal) setFormStatus(patched.product.status as 'DRAFT' | 'ACTIVE' | 'DISCONTINUED')
      }

      if (refusal && targetId) {
        setLiveFeedback({ kind: 'err', text: copyFailed ? `${refusal} ${lt.copyNotSavedNotice}` : refusal, specsFor: targetId })
      } else if (latestRow) {
        setLiveFeedback(copyFailed ? { kind: 'err', text: lt.copyNotSavedNotice } : { kind: 'ok', text: lt.savedNotice })
      }
    } catch {
      setLiveFeedback({ kind: 'err', text: lt.errorNotice })
    } finally {
      setLiveBusy(false)
    }
  }

  const editorSyncHref = activeEditingProduct ? `/editor?product=${encodeURIComponent(activeEditingProduct.slug)}` : '/editor'
  const releasesSyncHref = activeEditingProduct ? `/site/releases?product=${encodeURIComponent(activeEditingProduct.slug)}` : '/site/releases'

  return (
    <div data-catalog-page="products-workbench" data-catalog-state={viewState} className="space-y-5">
      {showBreadcrumb ? (
        <Breadcrumb aria-label={p.catalogTitle}>
          <BreadcrumbList>
            <BreadcrumbItem>
              <BreadcrumbLink href="/">{copy.common.home}</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbLink href="/products">{p.title}</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage>{p.catalogBreadcrumb}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      ) : null}

      {/* D09 PageHeader (8:816) */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48 space-y-1">
          <h1 className="type-h1 text-ink">{p.title}</h1>
          <p className="type-body text-ink-muted">{p.subtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {attributeEntry ? (
            <Button asChild variant="outline" className="min-h-11 max-w-full scroll-my-24 whitespace-normal">
              <Link href={`/products/custom-attributes/new?from=${attributeEntry.source}`} prefetch={false}>
                {attributeEntry.label}
              </Link>
            </Button>
          ) : null}
          {liveEnabled ? (
            <Button
              type="button"
              variant="outline"
              data-product-live-action="refresh"
              className="ui-press-outline"
              disabled={liveBusy}
              onClick={() => void handleLoadSnapshot()}
            >
              {lt.loadProducts}
            </Button>
          ) : null}
          {canWrite ? (
            <>
              <Button type="button" variant="outline" className="ui-press-outline" onClick={importFocus.openFrom}>
                {p.batchImport}
              </Button>
              <Button type="button" variant="default" className="ui-press-primary" disabled={liveBusy} onClick={handleOpenCreate}>
                {p.createProduct}
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {/* D09 Filters (8:824) — SegmentedControl + MultiSelect */}
      <div role="toolbar" aria-label={p.filtersLabel} className="flex flex-wrap items-center gap-3">
        <SegmentedControl value={filter} onValueChange={(next) => setFilter(next as ProductFilterKey)} aria-label={p.filtersLabel}>
          {PRODUCT_FILTER_KEYS.map((key) => (
            <SegmentedControlItem key={key} value={key}>
              {withCount(p.filterTabs[key], tabCounts[key])}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>

        <MultiSelect
          options={categoryOptions}
          value={selectedCategories}
          onChange={setSelectedCategories}
          placeholder={p.categoryFilterPlaceholder}
          searchPlaceholder={p.categorySearchPlaceholder}
          emptyText={p.categoryEmpty}
          aria-label={p.categoryFilterPlaceholder}
          className="w-full sm:w-72"
        />

        <span className="ml-auto type-caption text-ink-muted">{withCount(p.summaryTemplate, visibleProducts.length)}</span>
      </div>

      {/* D09 主表卡 (8:837) — loading / error / empty-or-rows */}
      {viewState === 'loading' ? (
        <SkeletonTable rows={5} columns={7} label={copy.common.loadingLabel} />
      ) : viewState === 'error' ? (
        <section className="rounded-[var(--radius-card)] border border-danger bg-danger-soft p-5">
          <div role="alert" className="space-y-1">
            <h2 className="type-h3 text-danger">{copy.common.errorTitle}</h2>
            <p className="type-body text-ink-muted">{copy.common.errorBody}</p>
          </div>
          <Button type="button" variant="outline" className="ui-press-outline mt-4" onClick={() => setViewState('empty')}>
            {copy.common.retry}
          </Button>
        </section>
      ) : (
        <section className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[780px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-surface-muted">
                  {PRODUCT_SORT_KEYS.map((colKey) => (
                    <SortableHeader key={colKey} sort={sort.dirFor(colKey)} onSort={() => sort.toggle(colKey)}>
                      {p.columns[colKey]}
                    </SortableHeader>
                  ))}
                  <th scope="col" className="bg-surface-muted px-3 py-2.5 text-right type-caption font-medium text-ink-muted">
                    {p.actionColumn}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visibleProducts.length === 0 ? (
                  <tr>
                    <td colSpan={PRODUCT_SORT_KEYS.length + 1} className="px-5 py-12 text-center">
                      <div className="mx-auto max-w-md space-y-2">
                        <p className="type-body-strong text-ink">{p.emptyTitle}</p>
                        <p className="type-body text-ink-muted">{p.emptyBody}</p>
                        {canWrite ? (
                          <div className="pt-2">
                            <Button type="button" variant="outline" className="ui-press-outline" disabled={liveBusy} onClick={handleOpenCreate}>
                              {p.createProduct}
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ) : (
                  visibleProducts.map((row) => (
                    <tr key={row.id} id={`product-${row.id.replaceAll('-', '')}`} className="scroll-mt-24 target:bg-brand-soft hover:bg-surface-hover">
                      <td className="px-3 py-3 text-sm font-medium text-ink">
                        <span className="flex items-center gap-2">
                          {row.mainAssetId ? (
                            <img
                              src={assetContentSrc(row.mainAssetId)}
                              alt=""
                              width={40}
                              height={40}
                              loading="lazy"
                              className="size-10 shrink-0 rounded-[var(--radius-control)] border border-line object-cover"
                            />
                          ) : null}
                          {/* On a phone the last column is off screen, so the name opens the product too */}
                          <button
                            type="button"
                            className="text-left max-md:min-h-11 max-md:text-brand max-md:underline"
                            disabled={liveBusy}
                            onClick={(e) => handleOpenEdit(row, e)}
                          >
                            {row.nameZh}
                          </button>
                        </span>
                      </td>
                      <td className="px-3 py-3 text-sm text-ink-muted">{row.sku ?? row.modelNo ?? '—'}</td>
                      <td className="px-3 py-3 text-sm text-ink-muted">{row.categoryNameZh ?? '—'}</td>
                      <td className="px-3 py-3 text-sm tabular-nums text-ink-muted">
                        {lt.confirmedSpecsLabel}: {row.confirmedFactCount}
                      </td>
                      <td className="px-3 py-3 text-sm text-ink-muted">{row.localesWithCopy.join(', ') || '—'}</td>
                      <td className="px-3 py-3 text-sm">
                        <span
                          className={`inline-flex rounded-[var(--radius-pill)] px-2.5 py-0.5 text-xs font-medium ${
                            row.status === 'ACTIVE' ? 'bg-ok-soft text-ok' : 'bg-surface-muted text-ink-muted'
                          }`}
                        >
                          {statusName(row.status, normLocale)}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-xs tabular-nums text-ink-muted">{row.updatedAtIso.slice(0, 10)}</td>
                      <td className="px-3 py-3 text-right">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          data-product-live-action="edit"
                          data-product-id={row.id}
                          disabled={liveBusy}
                          onClick={(e) => handleOpenEdit(row, e)}
                        >
                          {canWrite ? lt.editRow : lt.viewRow}
                        </Button>
                        {canWrite ? (
                          <Link
                            href={aiTextHref(row.id)}
                            data-product-ai-link=""
                            className="inline-flex min-h-11 items-center px-2 text-xs font-medium text-brand underline"
                          >
                            {lt.aiText}
                          </Link>
                        ) : null}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 按需折叠挂载商户内容工作台 6 态面板（mwg: accordion / content-first-noise-reduction） */}
      <details
        data-ct-content-states-disclosure=""
        open={contentStatesOpen}
        onToggle={(event) => setContentStatesOpen(event.currentTarget.open)}
        className="rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]"
      >
        <summary className="ui-interactive flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-ink hover:bg-surface-hover sm:px-5">
          <span className="min-w-0 flex-1 space-y-0.5">
            <span className="type-body-strong block text-ink [overflow-wrap:anywhere]">{ctMountCopy.summaryTitle}</span>
            <span className="type-caption block text-ink-muted [overflow-wrap:anywhere]">{ctMountCopy.summaryHint}</span>
          </span>
          <span className="type-caption shrink-0 rounded-[var(--radius-pill)] border border-line bg-surface-muted px-2.5 py-1 font-medium text-ink-muted">
            {contentStatesOpen ? ctMountCopy.collapseLabel : ctMountCopy.expandLabel}
          </span>
        </summary>
        {contentStatesOpen ? (
          <div data-ct-content-states-body="" className="space-y-4 border-t border-line p-4 sm:p-5">
            <fieldset className="flex flex-wrap items-center gap-2 border-0 p-0">
              <legend className="sr-only">{ctMountCopy.stateGroupLabel}</legend>
              {PRODUCT_CONTENT_STATE_KINDS.map((kind) => {
                const active = contentStateKind === kind
                return (
                  <button
                    key={kind}
                    type="button"
                    data-ct-state-option={kind}
                    aria-pressed={active}
                    onClick={() => {
                      setContentStateKind(kind)
                      setContentStateFeedback(null)
                    }}
                    className={`ui-interactive inline-flex min-h-11 max-w-full items-center rounded-[var(--radius-pill)] border px-3 py-1.5 text-left type-caption font-medium whitespace-normal ${
                      active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover hover:text-ink'
                    }`}
                  >
                    {contentCopy.states[kind].title}
                  </button>
                )
              })}
            </fieldset>

            <ProductsContentStatePanel
              locale={normLocale}
              data={buildProductContentStateData(visibleProducts[0] ?? products[0] ?? null, contentStateKind, normLocale)}
              onKeepCandidate={() => setContentStateFeedback(ctMountCopy.keptCandidate)}
              onViewBatchThreshold={() => setContentStateFeedback(ctMountCopy.viewedThreshold)}
              onSaveDraft={() => {
                setContentStateKind('packaging_saved')
                setContentStateFeedback(ctMountCopy.savedPackagingDraft)
              }}
              onBackToSpecs={() => {
                setContentStateKind('variant_source_required')
                setContentStateFeedback(null)
              }}
              onBackToProduct={() => {
                setContentStatesOpen(false)
                setContentStateFeedback(null)
              }}
              onAttachSource={() => setContentStateFeedback(ctMountCopy.attachSourceHint)}
              onAddPriceEvidence={() => setContentStateFeedback(ctMountCopy.addPriceEvidenceHint)}
              onBackToPricing={() => {
                setContentStateKind('price_private')
                setContentStateFeedback(null)
              }}
              onCompareVersions={() => {
                setContentStateKind('version_compare')
                setContentStateFeedback(null)
              }}
              onPreviewRestore={() => setContentStateFeedback(ctMountCopy.restorePreviewHint)}
              onPreviewSpecSheet={() => setContentStateFeedback(ctMountCopy.specSheetHint)}
            />

            {contentStateFeedback ? (
              <p
                role="status"
                aria-live="polite"
                data-ct-feedback=""
                className="type-caption rounded-[var(--radius-control)] border border-line bg-canvas px-3.5 py-2.5 text-ink-muted"
              >
                {contentStateFeedback}
              </p>
            ) : null}
          </div>
        ) : null}
      </details>

      {/* D24 产品详情抽屉 (26:1777) */}
      <Sheet
        open={detailOpen}
        onOpenChange={(next) => {
          setDetailOpen(next)
          if (!next) resetDrawerPanels()
        }}
      >
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={detailFocus.restoreFocus} className="w-full max-w-4xl gap-5 p-6">
          <Breadcrumb aria-label={p.detail.title}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink href="/products">{p.title}</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{activeEditingProduct ? activeEditingProduct.nameZh : p.createProduct}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <SheetHeader className="gap-2">
            <SheetTitle className="type-h2 text-ink">{liveEnabled && editingId ? lt.editTitle : p.detail.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{liveEnabled ? lt.drawerSubtitle : p.detail.subtitle}</SheetDescription>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {liveEnabled ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-h-11"
                    data-product-live-action="share-spec"
                    onClick={() => void handleShareConfirmedSpecs()}
                  >
                    {p.detail.shareSpec}
                  </Button>
                  {canWrite ? (
                    <>
                      <Button
                        type="button"
                        variant={syncPanelOpen ? 'default' : 'outline'}
                        size="sm"
                        className="min-h-11"
                        aria-pressed={syncPanelOpen}
                        data-product-live-action="sync-site"
                        onClick={() => setSyncPanelOpen((v) => !v)}
                      >
                        {p.detail.syncSite}
                      </Button>
                      <Button
                        type="button"
                        variant="default"
                        size="sm"
                        className="min-h-11"
                        data-product-live-action="save"
                        disabled={liveBusy}
                        onClick={() => void handleSaveLiveProduct()}
                      >
                        {liveBusy ? lt.savingAction : lt.saveAction}
                      </Button>
                    </>
                  ) : null}
                </>
              ) : (
                <>
                  <Button type="button" variant="outline" size="sm" disabled>
                    {p.detail.shareSpec}
                  </Button>
                  <Button type="button" variant="outline" size="sm" disabled>
                    {p.detail.syncSite}
                  </Button>
                  <Button type="button" variant="default" size="sm" disabled>
                    {p.detail.save}
                  </Button>
                </>
              )}
            </div>

            {/* 已确认规格摘要复制/阻断回执（置于按钮外部，使用 div 保持 Sheet 内唯一主 section 约束） */}
            {liveEnabled && specShareFeedback ? (
              <div className="mt-2 space-y-2 rounded-[var(--radius-card)] border border-line bg-canvas p-3.5">
                {specShareFeedback.status === 'copied' ? (
                  <p
                    role="status"
                    aria-live="polite"
                    data-product-spec-share-receipt="copied"
                    className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 py-2 text-xs text-ok"
                  >
                    {specShareFeedback.message}
                  </p>
                ) : specShareFeedback.status === 'copy_failed' ? (
                  <p
                    role="alert"
                    data-product-spec-share-receipt="copy_failed"
                    className="rounded-[var(--radius-control)] border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger"
                  >
                    {specShareFeedback.message}
                  </p>
                ) : (
                  <div
                    role="status"
                    aria-live="polite"
                    data-product-spec-share-receipt="blocked"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-xs text-warn"
                  >
                    <span>{specShareFeedback.message}</span>
                    <Link
                      href="/facts"
                      data-product-facts-link=""
                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 font-medium text-brand hover:bg-surface-hover"
                    >
                      {lt.goToFactsCta}
                    </Link>
                  </div>
                )}

                {specShareFeedback.summary ? (
                  <pre
                    data-product-spec-summary=""
                    className="overflow-x-auto rounded-[var(--radius-control)] border border-line bg-surface p-3 text-xs whitespace-pre-wrap text-ink"
                  >
                    <code>{specShareFeedback.summary}</code>
                  </pre>
                ) : null}
              </div>
            ) : null}

            {/* 跳转站点编辑器与站点发布台同步面板 */}
            {liveEnabled && syncPanelOpen ? (
              <div
                data-product-sync-panel=""
                role="status"
                aria-live="polite"
                className="mt-2 space-y-2.5 rounded-[var(--radius-card)] border border-line bg-canvas p-3.5"
              >
                <p className="type-body-strong text-ink">{lt.syncPanelTitle}</p>
                <p className="type-caption text-ink-muted">{lt.syncPanelHint}</p>
                {!activeEditingProduct || activeEditingProduct.confirmedFactCount === 0 ? (
                  <p className="type-caption text-warn">{lt.syncPanelIncompleteHint}</p>
                ) : null}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Link
                    href={editorSyncHref}
                    data-product-sync-link="editor"
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2 text-xs font-medium text-brand hover:bg-surface-hover"
                  >
                    {lt.openSiteEditorCta}
                  </Link>
                  <Link
                    href={releasesSyncHref}
                    data-product-sync-link="releases"
                    className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-brand bg-brand px-3.5 py-2 text-xs font-medium text-on-brand hover:opacity-95"
                  >
                    {lt.openReleaseConsoleCta}
                  </Link>
                </div>
              </div>
            ) : null}
          </SheetHeader>

          {/* 分段与右栏只属于未接数据的画框；实时表单没有分区内容可切换 */}
          <div hidden={liveEnabled} className="overflow-x-auto pb-1">
            <SegmentedControl value={detailTab} onValueChange={(next) => setDetailTab(next as ProductDetailTabKey)} aria-label={p.detail.tabsLabel}>
              {PRODUCT_DETAIL_TAB_KEYS.map((tabKey) => (
                <SegmentedControlItem key={tabKey} value={tabKey} className="whitespace-nowrap">
                  {p.detail.tabs[tabKey]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>

          <div className={liveEnabled ? 'grid gap-4' : 'grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]'}>
            <section aria-live="polite" aria-atomic="true" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-5">
              {liveEnabled ? (
                <fieldset data-product-live-form="" disabled={!canWrite} className="min-w-0 space-y-3">
                  {canWrite && editingId ? (
                    <Link
                      href={aiTextHref(editingId)}
                      data-product-ai-link=""
                      className="inline-flex min-h-11 items-center text-sm font-medium text-brand underline"
                    >
                      {lt.aiText}
                    </Link>
                  ) : null}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.nameZhLabel}</span>
                      <input
                        type="text"
                        data-product-field="nameZh"
                        value={formNameZh}
                        onChange={(e) => setFormNameZh(e.target.value)}
                        aria-invalid={missing.name && !formNameZh.trim()}
                        className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                      />
                      {missing.name && !formNameZh.trim() ? <span className="text-danger">{lt.nameRequired}</span> : null}
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.slugLabel}</span>
                      <input
                        type="text"
                        data-product-field="slug"
                        value={formSlug}
                        onChange={(e) => setFormSlug(e.target.value)}
                        aria-invalid={missing.slug && !formSlug.trim()}
                        className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink aria-invalid:border-danger"
                      />
                      {missing.slug && !formSlug.trim() ? <span className="text-danger">{lt.slugRequired}</span> : null}
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.skuLabel}</span>
                      <input
                        type="text"
                        data-product-field="sku"
                        value={formSku}
                        onChange={(e) => setFormSku(e.target.value)}
                        className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.modelNoLabel}</span>
                      <input
                        type="text"
                        data-product-field="modelNo"
                        value={formModelNo}
                        onChange={(e) => setFormModelNo(e.target.value)}
                        className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      />
                    </label>
                    {snapshot?.categories.length ? (
                      <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                        <span>{lt.categoryLabel}</span>
                        <select
                          data-product-field="category"
                          value={formCategoryId}
                          onChange={(e) => setFormCategoryId(e.target.value)}
                          className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                        >
                          <option value="">{lt.noCategory}</option>
                          {snapshot.categories.map((category) => (
                            <option key={category.id} value={category.id}>
                              {category.nameZh}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.copyTitleEnLabel}</span>
                      <input
                        type="text"
                        data-product-field="copyTitleEn"
                        value={formCopyTitleEn}
                        onChange={(e) => setFormCopyTitleEn(e.target.value)}
                        className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.statusLabel}</span>
                      <select
                        data-product-field="status"
                        value={formStatus}
                        onChange={(e) => setFormStatus(e.target.value as 'DRAFT' | 'ACTIVE' | 'DISCONTINUED')}
                        className="min-h-10 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      >
                        <option value="DRAFT">{statusName('DRAFT', normLocale)}</option>
                        <option value="ACTIVE">{statusName('ACTIVE', normLocale)}</option>
                        <option value="DISCONTINUED">{statusName('DISCONTINUED', normLocale)}</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.moqLabel}</span>
                      <input
                        type="text"
                        inputMode="numeric"
                        data-product-field="moq"
                        value={formMoq}
                        onChange={(e) => setFormMoq(e.target.value)}
                        className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.cartonDimensionsLabel}</span>
                      <input
                        type="text"
                        data-product-field="cartonDimensionsMm"
                        value={formCartonDimensionsMm}
                        onChange={(e) => setFormCartonDimensionsMm(e.target.value)}
                        className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                      <span>{lt.grossWeightLabel}</span>
                      <input
                        type="text"
                        inputMode="decimal"
                        data-product-field="grossWeightKg"
                        value={formGrossWeightKg}
                        onChange={(e) => setFormGrossWeightKg(e.target.value)}
                        className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
                      />
                    </label>
                  </div>

                  {editingId && tradePending.length > 0 ? (
                    <div
                      data-product-trade-pending=""
                      className="space-y-2 rounded-[var(--radius-control)] border border-warn bg-warn-soft p-3 text-xs text-ink"
                    >
                      <p>{lt.tradePendingNotice}</p>
                      <ul className="space-y-1 [overflow-wrap:anywhere]">
                        {tradePending.map((item) => (
                          <li key={item.label}>
                            {lt[item.label]}: {item.value} ({item.confirmed ? `${lt.tradeConfirmedValue}${item.confirmed}` : lt.tradeNoConfirmedValue})
                          </li>
                        ))}
                      </ul>
                      <Link
                        href={`/facts?product=${editingId}`}
                        data-product-pending-link=""
                        className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 font-medium text-brand hover:bg-surface-hover"
                      >
                        {lt.specsCta}
                      </Link>
                    </div>
                  ) : null}

                  <fieldset disabled={liveBusy} className="space-y-2 rounded-[var(--radius-control)] border border-line p-3">
                    <legend className="px-1 text-xs font-medium text-ink">{lt.photoLabel}</legend>
                    <p className="text-xs text-ink-muted">{lt.photoHint}</p>
                    <div data-product-photo="current" className="flex flex-wrap items-center gap-3">
                      {formPhotoId ? (
                        <>
                          <img
                            src={assetContentSrc(formPhotoId)}
                            alt={lt.photoLabel}
                            width={96}
                            height={96}
                            className="size-24 rounded-[var(--radius-control)] border border-line object-cover"
                          />
                          {canWrite ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="min-h-11"
                              data-product-live-action="remove-photo"
                              onClick={() => setFormPhotoId(null)}
                            >
                              {lt.photoRemove}
                            </Button>
                          ) : null}
                        </>
                      ) : (
                        <p className="text-xs text-ink-muted">{lt.photoNone}</p>
                      )}
                    </div>
                    {snapshot?.uploadedImageAssets.length ? (
                      <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto p-1">
                        {snapshot.uploadedImageAssets.map((asset) => (
                          <label
                            key={asset.id}
                            className="relative cursor-pointer rounded-[var(--radius-control)] border-2 border-transparent has-checked:border-brand has-focus-visible:outline-2 has-focus-visible:outline-brand"
                          >
                            <input
                              type="radio"
                              name="product-photo"
                              className="absolute inset-0 cursor-pointer opacity-0"
                              aria-label={asset.storageKey.split('/').at(-1)}
                              data-product-photo-option={asset.id}
                              checked={formPhotoId === asset.id}
                              onChange={() => setFormPhotoId(asset.id)}
                            />
                            <img
                              src={assetContentSrc(asset.id)}
                              alt=""
                              width={64}
                              height={64}
                              loading="lazy"
                              className="pointer-events-none size-16 rounded-[var(--radius-control)] object-cover"
                            />
                          </label>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-ink-muted">{lt.photoEmpty}</p>
                    )}
                    {/* 素材库空且没有主图时没有可排的照片，不发请求 */}
                    {activeEditingProduct && (activeEditingProduct.mainAssetId || snapshot?.uploadedImageAssets.length) ? (
                      <PhotoOrder
                        key={activeEditingProduct.id}
                        text={(locale === 'en' ? photoEn : photoZh).slotGuard.photos}
                        productId={activeEditingProduct.id}
                        addIds={snapshot?.uploadedImageAssets.map((a) => a.id) ?? []}
                        mainId={activeEditingProduct.mainAssetId}
                        unscannedIds={snapshot?.unscannedAssetIds}
                        readOnly={snapshot?.canWrite === false}
                        onSaved={(ids) => {
                          const mainAssetId = ids[0] ?? null
                          setFormPhotoId(mainAssetId)
                          setSnapshot(
                            (prev) =>
                              prev && {
                                ...prev,
                                products: prev.products.map((row) => (row.id === activeEditingProduct.id ? { ...row, mainAssetId } : row)),
                              },
                          )
                        }}
                      />
                    ) : null}
                  </fieldset>

                  <label className="flex flex-col gap-1 text-xs font-medium text-ink">
                    <span>{lt.copyDescEnLabel}</span>
                    <textarea
                      rows={3}
                      data-product-field="copyDescEn"
                      value={formCopyDescEn}
                      onChange={(e) => setFormCopyDescEn(e.target.value)}
                      className="rounded-[var(--radius-control)] border border-line bg-surface p-3 text-sm text-ink"
                    />
                  </label>

                  {liveFeedback ? (
                    <p
                      role={liveFeedback.kind === 'err' ? 'alert' : 'status'}
                      className={`rounded-[var(--radius-control)] border px-3 py-2 text-xs ${
                        liveFeedback.kind === 'ok' ? 'border-ok bg-ok-soft text-ok' : 'border-danger bg-danger-soft text-danger'
                      }`}
                    >
                      {liveFeedback.text}
                    </p>
                  ) : null}
                  {liveFeedback?.specsFor ? (
                    <Link
                      href={`/facts?product=${liveFeedback.specsFor}`}
                      data-product-specs-link=""
                      className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-3 py-1.5 text-xs font-medium text-brand hover:bg-surface-hover"
                    >
                      {lt.specsCta}
                    </Link>
                  ) : null}
                </fieldset>
              ) : detailTab === 'specs' ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="type-h3 text-ink">{p.detail.paramsTitle}</h3>
                    <span className="type-caption text-brand">{p.detail.addFromLedger}</span>
                  </div>
                  <DataRow label={p.detail.paramsEmptyLabel} value={p.detail.paramsEmptyValue} />
                  <DataRow label={p.detail.factRuleLabel} value={p.detail.factRuleValue} />
                </>
              ) : (
                <>
                  <h3 className="type-h3 text-ink">{p.detail.tabs[detailTab]}</h3>
                  <p className="type-body text-ink-muted">{p.detail.sectionUnavailable}</p>
                </>
              )}
            </section>

            <aside hidden={liveEnabled} className="space-y-4">
              <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{p.detail.completenessTitle}</h3>
                <Stepper aria-label={p.detail.completenessTitle}>
                  {p.detail.completenessSteps.map((s) => (
                    <StepperItem key={s.step} step={s.step} label={s.label} state={s.state} />
                  ))}
                </Stepper>
              </section>
              <section className="space-y-1.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{p.detail.referencesTitle}</h3>
                <p className="type-body text-ink-muted">{p.detail.referencesEmpty}</p>
              </section>
              <section className="space-y-1.5 rounded-[var(--radius-card)] border border-line bg-canvas p-4">
                <h3 className="type-h3 text-ink">{p.detail.versionsTitle}</h3>
                <p className="type-body text-ink-muted">{p.detail.versionsEmpty}</p>
              </section>
            </aside>
          </div>
        </SheetContent>
      </Sheet>

      {/* 批量导入抽屉：复用 UploadDropzone */}
      <Sheet open={importOpen} onOpenChange={setImportOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={importFocus.restoreFocus} className="w-full max-w-lg gap-4 p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{p.importSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{liveEnabled ? lt.batchImportBody : p.importSheet.description}</SheetDescription>
          </SheetHeader>
          {liveEnabled ? (
            <Button asChild variant="default" className="min-h-11 whitespace-normal">
              <Link href="/products/new-sku?tab=batch" data-product-batch-link="">
                {lt.openBatchImportCta}
              </Link>
            </Button>
          ) : (
            <>
              {importOpen ? <ImportSelection copy={p.importSheet} /> : null}
              <DataRow label={p.importSheet.formatLabel} value={p.importSheet.formatValue} />
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}
