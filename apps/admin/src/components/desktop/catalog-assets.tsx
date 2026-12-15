'use client'

// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] · D11 素材 (8:1205) 桌面工作台。
// 复用 UploadDropzone、Button、SegmentedControl、SortableHeader、SkeletonCard、SkeletonTable、Breadcrumb、Sheet、DataRow；
// 诚实展示 0 B 存储用量并保留 /assets/usage 逻辑字节数明细入口。
import Link from 'next/link'
import { type DragEvent, useEffect, useId, useRef, useState } from 'react'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader, type SortDirection } from '@/components/ui/sortable-header'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import {
  ASSET_FILTER_KEYS,
  ASSET_SORT_KEYS,
  ASSET_VIEW_MODES,
  type AssetFilterKey,
  type AssetSortKey,
  type AssetViewMode,
  CATALOG_COPY,
  type CatalogViewState,
  cycleSortDirection,
  formatStorageBytes,
  normalizeCatalogLocale,
} from './catalog-data'

const SKELETON_CARD_SLOTS = ['slot-1', 'slot-2', 'slot-3', 'slot-4', 'slot-5'] as const

export function AssetsDesktopWorkbench({
  locale,
  usageTitle,
  initialState = 'empty',
  usedBytes = 0,
}: {
  locale: string
  usageTitle: string
  initialState?: CatalogViewState
  usedBytes?: number
}) {
  const copy = CATALOG_COPY[normalizeCatalogLocale(locale)]
  const a = copy.assets
  const folderInputId = useId()
  const pickerRef = useRef<HTMLInputElement>(null)

  const [viewState, setViewState] = useState<CatalogViewState>(initialState)
  const [activeFilter, setActiveFilter] = useState<AssetFilterKey>('all')
  const [viewMode, setViewMode] = useState<AssetViewMode>('grid')
  const [sortColumn, setSortColumn] = useState<AssetSortKey | null>(null)
  const [sortDir, setSortDir] = useState<SortDirection>('none')

  const [draggingFiles, setDraggingFiles] = useState(false)
  const [selectedFiles, setSelectedFiles] = useState(0)
  const [detailOpen, setDetailOpen] = useState(false)
  const [folderOpen, setFolderOpen] = useState(false)
  const [folderName, setFolderName] = useState('')
  const [createdFolder, setCreatedFolder] = useState<string | null>(null)

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  const showFileDrag = (event: DragEvent<HTMLFieldSetElement>) => {
    if (event.dataTransfer?.types?.includes('Files')) setDraggingFiles(true)
  }

  const handleSort = (column: AssetSortKey) => {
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
    <div data-catalog-page="assets-workbench" data-catalog-state={viewState} className="space-y-5">
      {/* D11 PageHeader (8:1294) */}
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{a.title}</h1>
          <p className="type-body text-ink-muted">
            {a.subtitlePrefix} {formatStorageBytes(usedBytes)}
            {a.subtitleRest}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="ui-press-outline">
            <Link href="/assets/usage">{usageTitle}</Link>
          </Button>
          <Button type="button" variant="outline" className="ui-press-outline" onClick={() => setFolderOpen(true)}>
            {a.newFolder}
          </Button>
          <Button type="button" variant="default" className="ui-press-primary" onClick={() => pickerRef.current?.click()}>
            {a.uploadAsset}
          </Button>
        </div>
      </header>

      {/* D11 上传投放区 — 复用 UploadDropzone 原语 */}
      <fieldset
        aria-label={a.uploadAsset}
        onDragEnter={showFileDrag}
        onDragOver={showFileDrag}
        onDragLeave={({ currentTarget, relatedTarget }) => {
          if (relatedTarget instanceof Node && currentTarget.contains(relatedTarget)) return
          setDraggingFiles(false)
        }}
        onDrop={() => setDraggingFiles(false)}
      >
        <UploadDropzone
          inputRef={pickerRef}
          state={draggingFiles ? 'dragover' : selectedFiles > 0 ? 'done' : 'default'}
          title={a.dropTitle}
          hint={selectedFiles > 0 ? `${a.selectedHint} (${selectedFiles})` : a.dropHint}
          accept="image/*,video/*,.pdf"
          multiple
          onFilesSelected={(files) => setSelectedFiles(files.length)}
        />
      </fieldset>

      {/* D11 筛选胶囊与网格/列表切换工具栏 (8:1302) */}
      <div role="toolbar" aria-label={a.toolbarLabel} className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {ASSET_FILTER_KEYS.map((key) => {
            const active = activeFilter === key
            return (
              <button
                key={key}
                type="button"
                data-asset-filter={key}
                aria-pressed={active}
                onClick={() => setActiveFilter(key)}
                className={
                  active
                    ? 'ui-interactive inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-pill)] bg-ink px-3 type-caption text-on-brand'
                    : 'ui-interactive inline-flex h-8 items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3 type-caption text-ink hover:bg-surface-hover'
                }
              >
                {active ? <span aria-hidden="true" className="size-1.5 rounded-full bg-on-brand" /> : null}
                <span>{a.filters[key]}</span>
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-3">
          <span className="type-caption text-ink-muted">
            {a.summaryPrefix}：{a.filters[activeFilter]}
          </span>
          <SegmentedControl value={viewMode} onValueChange={(next) => setViewMode(next as AssetViewMode)} aria-label={a.viewModeLabel}>
            {ASSET_VIEW_MODES.map((mode) => (
              <SegmentedControlItem key={mode} value={mode}>
                {a.viewModes[mode]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      </div>

      {/* D11 主区：加载骨架 / 出错态 / 网格或列表诚实空态 */}
      {viewState === 'loading' ? (
        viewMode === 'grid' ? (
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
            {SKELETON_CARD_SLOTS.map((slot) => (
              <SkeletonCard key={slot} lines={3} label={copy.common.loadingLabel} />
            ))}
          </div>
        ) : (
          <SkeletonTable rows={5} columns={5} label={copy.common.loadingLabel} />
        )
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
      ) : viewMode === 'grid' ? (
        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-8 text-center shadow-[var(--shadow-card)]">
          <div className="mx-auto max-w-md space-y-2">
            <p className="type-body-strong text-ink">{a.emptyTitle}</p>
            <p className="type-body text-ink-muted">{a.emptyBody}</p>
            <div className="pt-2">
              <Button type="button" variant="outline" className="ui-press-outline" onClick={() => setDetailOpen(true)}>
                {a.inspectSpecButton}
              </Button>
            </div>
          </div>
        </section>
      ) : (
        <section className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line bg-surface-muted">
                  {ASSET_SORT_KEYS.map((colKey) => (
                    <SortableHeader key={colKey} sort={sortColumn === colKey ? sortDir : 'none'} onSort={() => handleSort(colKey)}>
                      {a.columns[colKey]}
                    </SortableHeader>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td colSpan={ASSET_SORT_KEYS.length} className="px-5 py-10 text-center">
                    <div className="mx-auto max-w-md space-y-2">
                      <p className="type-body-strong text-ink">{a.emptyTitle}</p>
                      <p className="type-body text-ink-muted">{a.emptyBody}</p>
                      <div className="pt-1">
                        <Button type="button" variant="outline" className="ui-press-outline" onClick={() => setDetailOpen(true)}>
                          {a.inspectSpecButton}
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

      {/* D11 素材详情抽屉 */}
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} className="w-full max-w-lg gap-4 p-6">
          <Breadcrumb aria-label={a.detailSheet.title}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink href="/assets">{a.title}</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{a.detailSheet.breadcrumb}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{a.detailSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{a.detailSheet.description}</SheetDescription>
          </SheetHeader>

          <div className="space-y-2.5">
            <DataRow label={a.detailSheet.exifLabel} value={a.detailSheet.exifValue} />
            <DataRow label={a.detailSheet.aiLabel} value={a.detailSheet.aiValue} />
            <DataRow label={a.detailSheet.refsLabel} value={a.detailSheet.refsValue} />
            <DataRow label={a.detailSheet.storageLabel} value={a.detailSheet.storageValue} />
          </div>
        </SheetContent>
      </Sheet>

      {/* 新建文件夹抽屉 */}
      <Sheet open={folderOpen} onOpenChange={setFolderOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} className="w-full max-w-md gap-4 p-6">
          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{a.folderSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{a.folderSheet.description}</SheetDescription>
          </SheetHeader>
          <div className="space-y-3">
            <label htmlFor={folderInputId} className="block type-body-strong text-ink">
              {a.folderSheet.nameLabel}
            </label>
            <input
              id={folderInputId}
              type="text"
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              placeholder={a.folderSheet.namePlaceholder}
              className="w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 type-body text-ink placeholder:text-ink-subtle focus-visible:border-brand"
            />
            {createdFolder ? (
              <p role="status" className="type-caption text-ok">
                {a.folderSheet.createdNotice}
                {createdFolder}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="default"
                className="ui-press-primary"
                disabled={folderName.trim().length === 0}
                onClick={() => {
                  setCreatedFolder(folderName.trim())
                  setFolderName('')
                }}
              >
                {a.folderSheet.confirm}
              </Button>
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
