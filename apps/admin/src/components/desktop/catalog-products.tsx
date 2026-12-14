'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] · D09 产品 (8:727) + D24 产品编辑 (26:1777) 完整交互桌面工作台。
// 复用 13 个 Radix 共用原语中的 Breadcrumb、Button、SegmentedControl、MultiSelect、SortableHeader、
// SkeletonTable、Sheet、DataRow、Stepper 与 UploadDropzone；遵循 MWG tabs / dialog / breadcrumbs / single-line-overflow。
import Link from 'next/link'
import { type MouseEvent, useEffect, useRef, useState } from 'react'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { MultiSelect } from '@/components/ui/multi-select'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader, type SortDirection } from '@/components/ui/sortable-header'
import { Stepper, StepperItem } from '@/components/ui/stepper'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import {
  CATALOG_COPY,
  type CatalogCopy,
  type CatalogViewState,
  cycleSortDirection,
  normalizeCatalogLocale,
  PRODUCT_DETAIL_TAB_KEYS,
  PRODUCT_FILTER_KEYS,
  PRODUCT_SORT_KEYS,
  type ProductDetailTabKey,
  type ProductFilterKey,
  type ProductSortKey,
} from './catalog-data'

// 与抽屉同一次打开共用计数；关闭时连同原生输入一起卸载，不把选取视为导入。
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

// 新建入口有两个，不能按标题查找。详情和导入各自保留本次打开它的按钮。
function useDrawerFocus(setOpen: (open: boolean) => void) {
  const opener = useRef<HTMLButtonElement | null>(null)
  function openFrom(event: MouseEvent<HTMLButtonElement>) {
    opener.current = event.currentTarget
    setOpen(true)
  }

  function restoreFocus(event: Event) {
    const button = opener.current
    if (!button) return
    // Radix 退出后才回调；若焦点已转到别处，不抢回。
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

export function ProductsCatalogWorkbench({
  locale,
  attributeEntry,
  initialState = 'empty',
  showBreadcrumb = true,
}: {
  locale: string
  attributeEntry?: { source: 'products' | 'catalog'; label: string }
  initialState?: CatalogViewState
  showBreadcrumb?: boolean
}) {
  const copy = CATALOG_COPY[normalizeCatalogLocale(locale)]
  const p = copy.products

  const [viewState, setViewState] = useState<CatalogViewState>(initialState)
  const [filter, setFilter] = useState<ProductFilterKey>('all')
  const [selectedCategories, setSelectedCategories] = useState<string[]>([])
  const [sortColumn, setSortColumn] = useState<ProductSortKey | null>(null)
  const [sortDir, setSortDir] = useState<SortDirection>('none')

  const [detailOpen, setDetailOpen] = useState(false)
  const [detailTab, setDetailTab] = useState<ProductDetailTabKey>('specs')
  const [importOpen, setImportOpen] = useState(false)
  const detailFocus = useDrawerFocus(setDetailOpen)
  const importFocus = useDrawerFocus(setImportOpen)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const handleSort = (column: ProductSortKey) => {
    if (sortColumn !== column) {
      setSortColumn(column)
      setSortDir('asc')
      return
    }
    const next = cycleSortDirection(sortDir)
    setSortDir(next)
    if (next === 'none') setSortColumn(null)
  }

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
          <Button type="button" variant="outline" className="ui-press-outline" onClick={importFocus.openFrom}>
            {p.batchImport}
          </Button>
          <Button type="button" variant="default" className="ui-press-primary" onClick={detailFocus.openFrom}>
            {p.createProduct}
          </Button>
        </div>
      </header>

      {/* D09 Filters (8:824) — SegmentedControl + MultiSelect */}
      <div role="toolbar" aria-label={p.filtersLabel} className="flex flex-wrap items-center gap-3">
        <SegmentedControl value={filter} onValueChange={(next) => setFilter(next as ProductFilterKey)} aria-label={p.filtersLabel}>
          {PRODUCT_FILTER_KEYS.map((key) => (
            <SegmentedControlItem key={key} value={key}>
              {p.filterTabs[key]}
            </SegmentedControlItem>
          ))}
        </SegmentedControl>

        <MultiSelect
          options={p.categoryOptions}
          value={selectedCategories}
          onChange={setSelectedCategories}
          placeholder={p.categoryFilterPlaceholder}
          searchPlaceholder={p.categorySearchPlaceholder}
          emptyText={p.categoryEmpty}
          aria-label={p.categoryFilterPlaceholder}
          className="w-full sm:w-72"
        />

        <span className="ml-auto type-caption text-ink-muted">{p.summaryTemplate}</span>
      </div>

      {/* D09 主表卡 (8:837) — loading / error / empty 三态 + 7 列 SortableHeader */}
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
                    <SortableHeader key={colKey} sort={sortColumn === colKey ? sortDir : 'none'} onSort={() => handleSort(colKey)}>
                      {p.columns[colKey]}
                    </SortableHeader>
                  ))}
                  <th scope="col" className="bg-surface-muted px-3 py-2.5 text-right type-caption font-medium text-ink-muted">
                    {p.actionColumn}
                  </th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={PRODUCT_SORT_KEYS.length + 1} className="px-5 py-12 text-center">
                    <div className="mx-auto max-w-md space-y-2">
                      <p className="type-body-strong text-ink">{p.emptyTitle}</p>
                      <p className="type-body text-ink-muted">{p.emptyBody}</p>
                      <div className="pt-2">
                        <Button type="button" variant="outline" className="ui-press-outline" onClick={detailFocus.openFrom}>
                          {p.createProduct}
                        </Button>
                      </div>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* D24 产品详情抽屉 (26:1777) */}
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} onCloseAutoFocus={detailFocus.restoreFocus} className="w-full max-w-4xl gap-5 p-6">
          <Breadcrumb aria-label={p.detail.title}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink href="/products">{p.title}</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{p.createProduct}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <SheetHeader className="gap-2">
            <SheetTitle className="type-h2 text-ink">{p.detail.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{p.detail.subtitle}</SheetDescription>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" disabled>
                {p.detail.shareSpec}
              </Button>
              <Button type="button" variant="outline" size="sm" disabled>
                {p.detail.syncSite}
              </Button>
              <Button type="button" variant="default" size="sm" disabled>
                {p.detail.save}
              </Button>
            </div>
          </SheetHeader>

          <div className="overflow-x-auto pb-1">
            <SegmentedControl value={detailTab} onValueChange={(next) => setDetailTab(next as ProductDetailTabKey)} aria-label={p.detail.tabsLabel}>
              {PRODUCT_DETAIL_TAB_KEYS.map((tabKey) => (
                <SegmentedControlItem key={tabKey} value={tabKey} className="whitespace-nowrap">
                  {p.detail.tabs[tabKey]}
                </SegmentedControlItem>
              ))}
            </SegmentedControl>
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
            <section aria-live="polite" aria-atomic="true" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-5">
              {detailTab === 'specs' ? (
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

            <aside className="space-y-4">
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
            <SheetDescription className="type-body text-ink-muted">{p.importSheet.description}</SheetDescription>
          </SheetHeader>
          {importOpen ? <ImportSelection copy={p.importSheet} /> : null}
          <DataRow label={p.importSheet.formatLabel} value={p.importSheet.formatValue} />
        </SheetContent>
      </Sheet>
    </div>
  )
}
