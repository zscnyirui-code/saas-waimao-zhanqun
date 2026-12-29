'use client'

import Link from 'next/link'
import { type DragEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  type AssetsUploadResult,
  computeFileFingerprint,
  DEFAULT_ASSET_MAX_FILE_BYTES,
  filterAndSortLiveAssets,
  findDuplicateAsset,
  formatDecimalBytes,
  inferAssetGroupFromFile,
  LIVE_ASSET_GROUP_KEYS,
  LIVE_ASSET_SORT_FIELDS,
  LIVE_ASSETS_COPY,
  type LiveAssetGroup,
  type LiveAssetGroupFilterKey,
  type LiveAssetSortField,
  type LiveStorageViewState,
  type LiveWorkbenchAssetItem,
  parseStorageUsagePayload,
  type UploadQueueItem,
  validateAssetFilePreflight,
} from '@/app/assets/assets-live-model'
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { SkeletonCard, SkeletonTable } from '@/components/ui/skeleton'
import { SortableHeader } from '@/components/ui/sortable-header'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import { useTableSort } from '@/components/ui/use-table-sort'
// Figma 7mr9fvY1SlHWP3QUu2ndvK [2:2] · 素材桌面工作台。
// 复用 UploadDropzone、Button、SegmentedControl、SortableHeader、SkeletonCard、SkeletonTable、Breadcrumb、Sheet、DataRow；
// 默认离线模式 100% 兼容既有锁测；开启 liveStorage 时直连 GET /api/merchant/assets/storage-usage（no-store），
// 并提供客户端格式/大小预检、内容指纹与同名同大小去重、一键定位、失败项仅重试与未接对象存储诚实本地预检降级。
import { StorageSupportLink } from '@/lib/storage-support-link'
import {
  ASSET_FILTER_KEYS,
  ASSET_SORT_KEYS,
  ASSET_VIEW_MODES,
  type AssetFilterKey,
  type AssetViewMode,
  CATALOG_COPY,
  type CatalogViewState,
  formatStorageBytes,
  normalizeCatalogLocale,
} from './catalog-data'

export type { AssetsUploadResult, LiveAssetGroup, LiveAssetGroupFilterKey, LiveAssetSortField, LiveWorkbenchAssetItem }

const SKELETON_CARD_SLOTS = ['slot-1', 'slot-2', 'slot-3', 'slot-4', 'slot-5'] as const
const STORAGE_USAGE_ENDPOINT = '/api/merchant/assets/storage-usage'

function formatUpdatedTimestamp(iso: string, locale: 'zh-CN' | 'en'): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'UTC',
  }).format(new Date(ms))
}

export function AssetsDesktopWorkbench({
  locale,
  usageTitle,
  initialState = 'empty',
  usedBytes = 0,
  liveStorage = false,
  maxFileSizeBytes = DEFAULT_ASSET_MAX_FILE_BYTES,
  initialAssets,
  onUploadFile,
  canUpload = true,
}: {
  locale: string
  usageTitle: string
  initialState?: CatalogViewState
  usedBytes?: number
  liveStorage?: boolean
  maxFileSizeBytes?: number
  initialAssets?: readonly LiveWorkbenchAssetItem[]
  onUploadFile?: (file: File, meta: { fingerprint: string; group: LiveAssetGroup; folderName?: string }) => Promise<AssetsUploadResult>
  /** 没有写权限的成员不给上传和建文件夹 */
  canUpload?: boolean
}) {
  const normLocale = normalizeCatalogLocale(locale)
  const copy = CATALOG_COPY[normLocale]
  const a = copy.assets
  const lt = LIVE_ASSETS_COPY[normLocale]

  const folderInputId = useId()
  const targetGroupSelectId = useId()
  const sortSelectId = useId()
  const pickerRef = useRef<HTMLInputElement>(null)
  const seqRef = useRef(0)

  const [viewState, setViewState] = useState<CatalogViewState>(initialState)
  const [activeFilter, setActiveFilter] = useState<AssetFilterKey>('all')
  const [liveGroupFilter, setLiveGroupFilter] = useState<LiveAssetGroupFilterKey>('all')
  const [viewMode, setViewMode] = useState<AssetViewMode>('grid')
  const demoSort = useTableSort({ columns: ASSET_SORT_KEYS, removable: true })
  const liveSort = useTableSort({ columns: LIVE_ASSET_SORT_FIELDS })
  const liveSortField: LiveAssetSortField = liveSort.sortKey ?? 'default'
  const liveSortDir: 'asc' | 'desc' = liveSort.direction === 'desc' ? 'desc' : 'asc'
  const [preferredUploadGroup, setPreferredUploadGroup] = useState<LiveAssetGroup>('product')

  const [liveStorageState, setLiveStorageState] = useState<LiveStorageViewState>({ kind: 'loading' })
  const [storageRefreshSeq, setStorageRefreshSeq] = useState(0)

  const [assets, setAssets] = useState<LiveWorkbenchAssetItem[]>(() => (initialAssets ? [...initialAssets] : []))
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([])
  const [highlightedAssetId, setHighlightedAssetId] = useState<string | null>(null)
  const [selectedAsset, setSelectedAsset] = useState<LiveWorkbenchAssetItem | null>(null)
  const [retryingFailed, setRetryingFailed] = useState(false)

  const [draggingFiles, setDraggingFiles] = useState(false)
  const [selectedFiles, setSelectedFiles] = useState(0)
  const [detailOpen, setDetailOpen] = useState(false)
  const [folderOpen, setFolderOpen] = useState(false)
  const [folderName, setFolderName] = useState('')
  const [createdFolder, setCreatedFolder] = useState<string | null>(null)
  const [savedFolders, setSavedFolders] = useState<string[]>(() => [...new Set((initialAssets ?? []).flatMap((asset) => asset.folderName ?? []))])

  const assetsRef = useRef<LiveWorkbenchAssetItem[]>(assets)
  assetsRef.current = assets
  const queueRef = useRef<UploadQueueItem[]>(uploadQueue)
  queueRef.current = uploadQueue
  const preferredGroupRef = useRef<LiveAssetGroup>(preferredUploadGroup)
  preferredGroupRef.current = preferredUploadGroup
  const createdFolderRef = useRef<string | null>(createdFolder)
  createdFolderRef.current = createdFolder

  useEffect(() => {
    setViewState(initialState)
  }, [initialState])

  useEffect(() => {
    if (initialAssets) {
      setAssets([...initialAssets])
    }
  }, [initialAssets])

  // biome-ignore lint/correctness/useExhaustiveDependencies: storageRefreshSeq 驱动手动刷新与失败重试重新拉取实时存储用量
  useEffect(() => {
    if (!liveStorage) return
    setLiveStorageState({ kind: 'loading' })
    const controller = new AbortController()
    const { signal } = controller

    void (async () => {
      try {
        const res = await fetch(STORAGE_USAGE_ENDPOINT, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal,
        })
        if (signal.aborted) return
        if (res.status === 401) {
          setLiveStorageState({ kind: 'error', reason: 'login' })
          return
        }
        if (res.status === 403) {
          setLiveStorageState({ kind: 'error', reason: 'forbidden' })
          return
        }
        if (res.status !== 200) {
          setLiveStorageState({ kind: 'error', reason: 'unavailable' })
          return
        }
        const parsed = parseStorageUsagePayload(await res.json())
        if (signal.aborted) return
        if (!parsed) {
          setLiveStorageState({ kind: 'error', reason: 'unavailable' })
          return
        }
        setLiveStorageState({ kind: 'ready', data: parsed })
      } catch {
        if (!signal.aborted) {
          setLiveStorageState({ kind: 'error', reason: 'unavailable' })
        }
      }
    })()

    return () => {
      controller.abort()
    }
  }, [liveStorage, storageRefreshSeq])

  const triggerStorageRefresh = useCallback(() => {
    if (!liveStorage) return
    setLiveStorageState({ kind: 'loading' })
    setStorageRefreshSeq((n) => n + 1)
  }, [liveStorage])

  const showFileDrag = (event: DragEvent<HTMLFieldSetElement>) => {
    if (event.dataTransfer?.types?.includes('Files')) setDraggingFiles(true)
  }

  const handleFilesSelected = useCallback(
    async (fileList: FileList) => {
      setSelectedFiles(fileList.length)
      if (!liveStorage) return

      const incoming: File[] = []
      for (let i = 0; i < fileList.length; i += 1) {
        const candidate = fileList[i] ?? fileList.item?.(i)
        if (candidate && typeof candidate.name === 'string') {
          incoming.push(candidate)
        }
      }
      if (incoming.length === 0) return

      const workingAssets = [...assetsRef.current]
      // 整批文件归入选文件时的文件夹
      const folderName = createdFolderRef.current ?? undefined

      for (const file of incoming) {
        seqRef.current += 1
        const queueId = `q-${seqRef.current}`
        const group = inferAssetGroupFromFile(file.name, file.type || '', preferredGroupRef.current)
        const preflight = validateAssetFilePreflight(file, maxFileSizeBytes, lt)

        if (!preflight.ok) {
          const rejectedItem: UploadQueueItem = {
            queueId,
            file,
            fileName: file.name,
            sizeBytes: file.size,
            mimeType: file.type || 'application/octet-stream',
            group,
            fingerprint: '',
            status: 'rejected',
            progress: 0,
            message: preflight.reason,
          }
          setUploadQueue((prev) => [...prev, rejectedItem])
          continue
        }

        const fingerprint = await computeFileFingerprint(file)
        const duplicate = findDuplicateAsset({ name: file.name, sizeBytes: file.size, fingerprint }, workingAssets)

        if (duplicate) {
          const dupItem: UploadQueueItem = {
            queueId,
            file,
            fileName: file.name,
            sizeBytes: file.size,
            mimeType: preflight.normalizedMime,
            group,
            fingerprint,
            status: 'duplicate',
            progress: 0,
            message: lt.duplicateNotice,
            matchedAssetId: duplicate.id,
          }
          setUploadQueue((prev) => [...prev, dupItem])
          continue
        }

        if (!onUploadFile) {
          const stagedAsset: LiveWorkbenchAssetItem = {
            id: `staged-${seqRef.current}`,
            name: file.name,
            group,
            mimeType: preflight.normalizedMime,
            sizeBytes: file.size,
            updatedAt: new Date().toISOString(),
            origin: 'UPLOADED',
            fingerprint,
            folderName: folderName ?? null,
            persistedToCloud: false,
          }
          workingAssets.push(stagedAsset)
          setAssets((prev) => [...prev, stagedAsset])
          const stagedQueueItem: UploadQueueItem = {
            queueId,
            file,
            fileName: file.name,
            sizeBytes: file.size,
            mimeType: preflight.normalizedMime,
            group,
            fingerprint,
            status: 'staged_local',
            progress: 100,
            message: lt.storageUnconnectedNotice,
          }
          setUploadQueue((prev) => [...prev, stagedQueueItem])
          continue
        }

        const uploadingItem: UploadQueueItem = {
          queueId,
          file,
          fileName: file.name,
          sizeBytes: file.size,
          mimeType: preflight.normalizedMime,
          group,
          folderName,
          fingerprint,
          status: 'uploading',
          progress: 40,
          message: lt.uploadInProgressNotice,
        }
        setUploadQueue((prev) => [...prev, uploadingItem])

        try {
          const result = await onUploadFile(file, { fingerprint, group, ...(folderName ? { folderName } : {}) })
          if (result.storageUnconnected) {
            const stagedAsset: LiveWorkbenchAssetItem = {
              id: `staged-${seqRef.current}`,
              name: file.name,
              group,
              mimeType: preflight.normalizedMime,
              sizeBytes: file.size,
              updatedAt: new Date().toISOString(),
              origin: 'UPLOADED',
              fingerprint,
              folderName: folderName ?? null,
              persistedToCloud: false,
            }
            workingAssets.push(stagedAsset)
            setAssets((prev) => [...prev, stagedAsset])
            setUploadQueue((prev) =>
              prev.map((q) => (q.queueId === queueId ? { ...q, status: 'staged_local', progress: 100, message: lt.storageUnconnectedNotice } : q)),
            )
          } else if (result.ok) {
            const persistedAsset: LiveWorkbenchAssetItem = {
              id: result.persistedId ?? `asset-${seqRef.current}`,
              name: file.name,
              group,
              mimeType: preflight.normalizedMime,
              sizeBytes: file.size,
              updatedAt: new Date().toISOString(),
              origin: 'UPLOADED',
              fingerprint,
              folderName: folderName ?? null,
              persistedToCloud: true,
            }
            workingAssets.push(persistedAsset)
            setAssets((prev) => [...prev, persistedAsset])
            setUploadQueue((prev) =>
              prev.map((q) => (q.queueId === queueId ? { ...q, status: 'uploaded', progress: 100, message: lt.uploadSuccessNotice } : q)),
            )
          } else {
            const failReason = result.reason?.trim() || lt.uploadFailedDefault
            setUploadQueue((prev) =>
              prev.map((q) => (q.queueId === queueId ? { ...q, status: result.refused ? 'rejected' : 'failed', progress: 40, message: failReason } : q)),
            )
          }
        } catch {
          setUploadQueue((prev) => prev.map((q) => (q.queueId === queueId ? { ...q, status: 'failed', progress: 40, message: lt.uploadFailedDefault } : q)))
        }
      }
    },
    [liveStorage, lt, maxFileSizeBytes, onUploadFile],
  )

  const handleRetryFailedOnly = useCallback(async () => {
    if (!liveStorage || !onUploadFile || retryingFailed) return
    const failedItems = queueRef.current.filter((item) => item.status === 'failed')
    if (failedItems.length === 0) return

    setRetryingFailed(true)
    try {
      for (const item of failedItems) {
        setUploadQueue((prev) =>
          prev.map((q) => (q.queueId === item.queueId ? { ...q, status: 'uploading', progress: 40, message: lt.uploadInProgressNotice } : q)),
        )
        try {
          const result = await onUploadFile(item.file, {
            fingerprint: item.fingerprint,
            group: item.group,
            ...(item.folderName ? { folderName: item.folderName } : {}),
          })
          // 重试成功的文件若不在按下的文件夹里，回到全部，避免它看不见
          if ((result.ok || result.storageUnconnected) && createdFolderRef.current && createdFolderRef.current !== item.folderName) setCreatedFolder(null)
          if (result.storageUnconnected) {
            seqRef.current += 1
            const stagedAsset: LiveWorkbenchAssetItem = {
              id: `staged-${seqRef.current}`,
              name: item.fileName,
              group: item.group,
              mimeType: item.mimeType,
              sizeBytes: item.sizeBytes,
              updatedAt: new Date().toISOString(),
              origin: 'UPLOADED',
              fingerprint: item.fingerprint,
              folderName: item.folderName ?? null,
              persistedToCloud: false,
            }
            setAssets((prev) => [...prev, stagedAsset])
            setUploadQueue((prev) =>
              prev.map((q) => (q.queueId === item.queueId ? { ...q, status: 'staged_local', progress: 100, message: lt.storageUnconnectedNotice } : q)),
            )
          } else if (result.ok) {
            seqRef.current += 1
            const persistedAsset: LiveWorkbenchAssetItem = {
              id: result.persistedId ?? `asset-${seqRef.current}`,
              name: item.fileName,
              group: item.group,
              mimeType: item.mimeType,
              sizeBytes: item.sizeBytes,
              updatedAt: new Date().toISOString(),
              origin: 'UPLOADED',
              fingerprint: item.fingerprint,
              folderName: item.folderName ?? null,
              persistedToCloud: true,
            }
            setAssets((prev) => [...prev, persistedAsset])
            setUploadQueue((prev) =>
              prev.map((q) => (q.queueId === item.queueId ? { ...q, status: 'uploaded', progress: 100, message: lt.uploadSuccessNotice } : q)),
            )
          } else {
            const failReason = result.reason?.trim() || lt.uploadFailedDefault
            setUploadQueue((prev) =>
              prev.map((q) => (q.queueId === item.queueId ? { ...q, status: result.refused ? 'rejected' : 'failed', progress: 40, message: failReason } : q)),
            )
          }
        } catch {
          setUploadQueue((prev) =>
            prev.map((q) => (q.queueId === item.queueId ? { ...q, status: 'failed', progress: 40, message: lt.uploadFailedDefault } : q)),
          )
        }
      }
    } finally {
      setRetryingFailed(false)
    }
  }, [liveStorage, lt, onUploadFile, retryingFailed])

  const handleLocateOriginal = useCallback(
    (assetId?: string) => {
      if (!assetId) return
      const target = assetsRef.current.find((item) => item.id === assetId)
      if (!target) return
      if (liveGroupFilter !== 'all' && liveGroupFilter !== target.group) {
        setLiveGroupFilter('all')
      }
      if (createdFolderRef.current && createdFolderRef.current !== target.folderName) setCreatedFolder(null)
      setHighlightedAssetId(target.id)
    },
    [liveGroupFilter],
  )

  const visibleLiveAssets = useMemo(
    () => filterAndSortLiveAssets(assets, liveGroupFilter, liveSortField, liveSortDir).filter((asset) => !createdFolder || asset.folderName === createdFolder),
    [assets, liveGroupFilter, liveSortField, liveSortDir, createdFolder],
  )

  const hasFailedUploads = uploadQueue.some((item) => item.status === 'failed')
  const hasUnconnectedLocalStage = uploadQueue.some((item) => item.status === 'staged_local')

  const headerSubtitle = !liveStorage
    ? `${a.subtitlePrefix} ${formatStorageBytes(usedBytes)}${a.subtitleRest}`
    : liveStorageState.kind === 'loading'
      ? lt.subtitleLoading
      : liveStorageState.kind === 'error'
        ? lt.subtitleUnavailable
        : `${a.subtitlePrefix} ${formatDecimalBytes(liveStorageState.data.totalBytes)}${a.subtitleRest}`

  const resolvedAssetCount = liveStorage && liveStorageState.kind === 'ready' ? (liveStorageState.data.assetCount ?? assets.length) : assets.length

  return (
    <div data-catalog-page="assets-workbench" data-catalog-state={viewState} className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h1 className="type-h1 text-ink">{a.title}</h1>
          <p className="type-body text-ink-muted">{headerSubtitle}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline" className="ui-press-outline min-h-11">
            <Link href="/assets/usage">{usageTitle}</Link>
          </Button>
          {canUpload ? (
            <>
              <Button type="button" variant="outline" className="ui-press-outline min-h-11" onClick={() => setFolderOpen(true)}>
                {a.newFolder}
              </Button>
              <Button type="button" variant="default" className="ui-press-primary min-h-11" onClick={() => pickerRef.current?.click()}>
                {a.uploadAsset}
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {/* 实时存储用量三态面板（仅 liveStorage 开启时渲染） */}
      {liveStorage ? (
        liveStorageState.kind === 'loading' ? (
          <section
            data-storage-state="loading"
            aria-label={lt.storageSectionTitle}
            className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <p role="status" className="type-body text-ink-muted">
              {lt.storageLoading}
            </p>
          </section>
        ) : liveStorageState.kind === 'error' ? (
          <section
            data-storage-state="error"
            aria-label={lt.storageSectionTitle}
            className="space-y-3 rounded-[var(--radius-card)] border border-danger bg-danger-soft p-4"
          >
            <p role="alert" className="type-body-strong text-danger">
              {liveStorageState.reason === 'login' ? lt.errorLogin : liveStorageState.reason === 'forbidden' ? lt.errorForbidden : lt.errorUnavailable}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {liveStorageState.reason === 'login' ? (
                <Button asChild variant="outline" className="ui-press-outline min-h-11">
                  <a href="/login">{lt.signInAgain}</a>
                </Button>
              ) : null}
              <Button type="button" variant="outline" data-live-storage-action="retry" className="ui-press-outline min-h-11" onClick={triggerStorageRefresh}>
                {lt.retryStorage}
              </Button>
            </div>
          </section>
        ) : (
          <section
            data-storage-state="ready"
            aria-label={lt.storageSectionTitle}
            className="rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="grid min-w-0 flex-1 grid-cols-1 gap-3 sm:grid-cols-4">
                <div className="min-w-0">
                  <p className="type-caption text-ink-muted">{lt.storageTotalLabel}</p>
                  <p className="type-body-strong tabular-nums text-ink">{formatDecimalBytes(liveStorageState.data.totalBytes)}</p>
                </div>
                <div className="min-w-0">
                  <p className="type-caption text-ink-muted">{lt.storageOriginalLabel}</p>
                  <p className="type-body tabular-nums text-ink">{formatDecimalBytes(liveStorageState.data.assetBytes)}</p>
                </div>
                <div className="min-w-0">
                  <p className="type-caption text-ink-muted">{lt.storageRenditionLabel}</p>
                  <p className="type-body tabular-nums text-ink">{formatDecimalBytes(liveStorageState.data.renditionBytes)}</p>
                </div>
                <div className="min-w-0">
                  <p className="type-caption text-ink-muted">{lt.storageCountLabel}</p>
                  <p data-storage-asset-count={String(resolvedAssetCount)} className="type-body-strong tabular-nums text-ink">
                    {resolvedAssetCount} {lt.storageCountSuffix}
                  </p>
                </div>
              </div>
              <Button type="button" variant="outline" data-live-storage-action="refresh" className="ui-press-outline min-h-11" onClick={triggerStorageRefresh}>
                {lt.refreshStorage}
              </Button>
            </div>
          </section>
        )
      ) : null}

      {/* 上传投放区 — 复用 UploadDropzone 原语 */}
      {canUpload ? (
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
            onFilesSelected={(files) => {
              void handleFilesSelected(files)
            }}
          />
          <p data-upload-limits="" className="mt-1.5 type-caption text-ink-muted">
            {lt.limitsHint.replace('{max}', formatStorageBytes(maxFileSizeBytes))}
          </p>
        </fieldset>
      ) : null}

      {/* 实时模式上传预检、去重、单条进度、失败重试与对象存储未接入诚实提示队列 */}
      {liveStorage && uploadQueue.length > 0 ? (
        <section className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="type-h3 text-ink">{lt.queueTitle}</h2>
            <div className="flex flex-wrap items-center gap-2">
              {hasFailedUploads ? (
                <Button
                  type="button"
                  variant="default"
                  data-upload-action="retry-failed"
                  disabled={retryingFailed}
                  className="ui-press-primary min-h-11"
                  onClick={() => {
                    void handleRetryFailedOnly()
                  }}
                >
                  {lt.retryFailedOnly}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outline"
                className="ui-press-outline min-h-11"
                onClick={() => setUploadQueue((prev) => prev.filter((item) => item.status === 'uploading' || item.status === 'failed'))}
              >
                {lt.clearFinishedQueue}
              </Button>
            </div>
          </div>

          {hasUnconnectedLocalStage ? (
            <p role="status" className="rounded-[var(--radius-control)] border border-warn bg-warn-soft px-3.5 py-2.5 type-caption text-warn">
              {lt.storageUnconnectedNotice}
            </p>
          ) : null}

          <ul className="space-y-2.5">
            {uploadQueue.map((item) => (
              <li
                key={item.queueId}
                data-upload-item={item.fileName}
                data-upload-status={item.status}
                className="space-y-2 rounded-[var(--radius-control)] border border-line bg-canvas p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{item.fileName}</p>
                    <p className="type-caption text-ink-muted">
                      {formatStorageBytes(item.sizeBytes)} · {lt.groups[item.group]}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={
                        item.status === 'failed' || item.status === 'rejected'
                          ? 'rounded-[var(--radius-pill)] bg-danger-soft px-2.5 py-1 type-caption text-danger'
                          : item.status === 'duplicate' || item.status === 'staged_local'
                            ? 'rounded-[var(--radius-pill)] bg-warn-soft px-2.5 py-1 type-caption text-warn'
                            : 'rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-1 type-caption text-ok'
                      }
                    >
                      {lt.statusLabels[item.status]}
                    </span>
                    {item.status === 'duplicate' && item.matchedAssetId ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        data-queue-action="locate"
                        className="ui-press-outline min-h-11"
                        onClick={() => handleLocateOriginal(item.matchedAssetId)}
                      >
                        {lt.locateOriginal}
                      </Button>
                    ) : null}
                  </div>
                </div>
                {item.status === 'uploaded' && item.mimeType.startsWith('image/') ? (
                  <p data-approval-next="" className="type-caption text-ink">
                    {lt.approvalNotice}{' '}
                    <Link href="/assets/direct-upload" className="inline-flex min-h-11 items-center text-brand underline">
                      {lt.approvalLink}
                    </Link>
                  </p>
                ) : null}
                <progress value={item.progress} max={100} aria-label={item.fileName} className="h-2 w-full accent-brand" />
                <p
                  role={item.status === 'failed' || item.status === 'rejected' ? 'alert' : undefined}
                  className={
                    item.status === 'failed' || item.status === 'rejected'
                      ? 'type-caption text-danger'
                      : item.status === 'duplicate' || item.status === 'staged_local'
                        ? 'type-caption text-warn'
                        : 'type-caption text-ink-muted'
                  }
                >
                  {item.message}
                  <StorageSupportLink message={item.message} locale={locale} />
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {liveStorage && savedFolders.length > 0 ? (
        <div className="rounded-[var(--radius-control)] border border-line bg-surface px-3.5 py-2.5 type-caption text-ink-muted">
          <span>{lt.foldersLabel}</span>
          {savedFolders.map((name) => (
            // 按下的文件夹只列出它的文件并接收接下来上传的文件，再按一次回到全部
            <span key={name} className="mr-3 inline-flex items-center gap-1">
              <button
                type="button"
                aria-pressed={createdFolder === name}
                onClick={() => setCreatedFolder((current) => (current === name ? null : name))}
                className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border border-line px-3 text-ink aria-pressed:bg-ink aria-pressed:text-on-brand"
              >
                {name}
              </button>
              <span data-folder-count="" className="tabular-nums">
                ({assets.filter((asset) => asset.folderName === name).length})
              </span>
            </span>
          ))}
        </div>
      ) : null}

      {/* 筛选胶囊、排序与网格/列表切换工具栏 */}
      <div role="toolbar" aria-label={a.toolbarLabel} className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {liveStorage
            ? LIVE_ASSET_GROUP_KEYS.map((key) => {
                const active = liveGroupFilter === key
                return (
                  <button
                    key={key}
                    type="button"
                    data-asset-filter={key}
                    aria-pressed={active}
                    onClick={() => setLiveGroupFilter(key)}
                    className={
                      active
                        ? 'ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-pill)] bg-ink px-3.5 type-caption text-on-brand'
                        : 'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3.5 type-caption text-ink hover:bg-surface-hover'
                    }
                  >
                    {active ? <span aria-hidden="true" className="size-1.5 rounded-full bg-on-brand" /> : null}
                    <span>{lt.groups[key]}</span>
                  </button>
                )
              })
            : ASSET_FILTER_KEYS.map((key) => {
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
                        ? 'ui-interactive inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-pill)] bg-ink px-3 type-caption text-on-brand'
                        : 'ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-pill)] border border-line-strong bg-surface px-3 type-caption text-ink hover:bg-surface-hover'
                    }
                  >
                    {active ? <span aria-hidden="true" className="size-1.5 rounded-full bg-on-brand" /> : null}
                    <span>{a.filters[key]}</span>
                  </button>
                )
              })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {liveStorage ? (
            <>
              <div className="flex items-center gap-2">
                <label htmlFor={targetGroupSelectId} className="type-caption text-ink-muted">
                  {lt.targetGroupLabel}
                </label>
                <select
                  id={targetGroupSelectId}
                  data-upload-group-select="true"
                  value={preferredUploadGroup}
                  onChange={(e) => setPreferredUploadGroup(e.target.value as LiveAssetGroup)}
                  className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                >
                  <option value="product">{lt.groups.product}</option>
                  <option value="factory">{lt.groups.factory}</option>
                  <option value="certificate">{lt.groups.certificate}</option>
                  <option value="video">{lt.groups.video}</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <label htmlFor={sortSelectId} className="type-caption text-ink-muted">
                  {lt.sortFieldLabel}
                </label>
                <select
                  id={sortSelectId}
                  data-asset-sort-select="true"
                  value={liveSortField}
                  onChange={(e) => {
                    const nextField = e.target.value as LiveAssetSortField
                    liveSort.setSort(nextField)
                  }}
                  className="min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                >
                  {LIVE_ASSET_SORT_FIELDS.map((field) => (
                    <option key={field} value={field}>
                      {lt.sortFields[field]}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="outline"
                  data-asset-sort-dir={liveSortDir}
                  className="ui-press-outline min-h-11"
                  onClick={() => liveSort.setSort(liveSortField, liveSortDir === 'asc' ? 'desc' : 'asc')}
                >
                  {liveSortDir === 'asc' ? lt.sortAsc : lt.sortDesc}
                </Button>
              </div>
            </>
          ) : (
            <span className="type-caption text-ink-muted">
              {a.summaryPrefix}：{a.filters[activeFilter]}
            </span>
          )}

          <SegmentedControl value={viewMode} onValueChange={(next) => setViewMode(next as AssetViewMode)} aria-label={a.viewModeLabel}>
            {ASSET_VIEW_MODES.map((mode) => (
              <SegmentedControlItem key={mode} value={mode} className="min-h-11">
                {a.viewModes[mode]}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        </div>
      </div>

      {/* 主展示区：加载骨架 / 出错态 / 实时素材列表与网格 / 离线诚实未接入态 */}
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
          <Button type="button" variant="outline" className="ui-press-outline mt-4 min-h-11" onClick={() => setViewState('empty')}>
            {copy.common.retry}
          </Button>
        </section>
      ) : liveStorage ? (
        viewMode === 'grid' ? (
          visibleLiveAssets.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {visibleLiveAssets.map((asset) => {
                const highlighted = highlightedAssetId === asset.id
                const originKey = asset.origin ?? 'UPLOADED'
                return (
                  <article
                    key={asset.id}
                    data-asset-card={asset.id}
                    data-asset-id={asset.id}
                    data-asset-name={asset.name}
                    data-asset-highlighted={highlighted ? 'true' : undefined}
                    className={
                      highlighted
                        ? 'flex flex-col justify-between gap-3 rounded-[var(--radius-card)] border-2 border-brand bg-brand-soft p-4 shadow-[var(--shadow-card)]'
                        : 'flex flex-col justify-between gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)]'
                    }
                  >
                    <div className="min-w-0 space-y-2">
                      {asset.thumbnailUrl ? (
                        // biome-ignore lint/performance/noImgElement: 素材内容接口需要会话，不走 next/image
                        <img src={asset.thumbnailUrl} alt="" loading="lazy" className="aspect-video w-full rounded-[var(--radius-control)] object-contain" />
                      ) : null}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-[var(--radius-pill)] bg-surface-muted px-2.5 py-0.5 type-caption text-ink">{lt.groups[asset.group]}</span>
                        <span className="rounded-[var(--radius-pill)] bg-info-soft px-2.5 py-0.5 type-caption text-info">{lt.origins[originKey]}</span>
                        {highlighted ? (
                          <span className="rounded-[var(--radius-pill)] bg-brand px-2.5 py-0.5 type-caption text-on-brand">{lt.highlightedBadge}</span>
                        ) : null}
                      </div>
                      <h3 className="type-body-strong text-ink [overflow-wrap:anywhere]">{asset.name}</h3>
                      <p className="type-caption tabular-nums text-ink-muted">
                        {formatStorageBytes(asset.sizeBytes)} · {formatUpdatedTimestamp(asset.updatedAt, normLocale)}
                      </p>
                      <p className="type-caption text-ink-muted">{asset.persistedToCloud === false ? lt.localStagedBadge : lt.cloudPersistedBadge}</p>
                      {asset.scanRefused ? <p className="type-caption text-danger">{lt.scanRefused}</p> : null}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-asset-inspect={asset.id}
                      className="ui-press-outline min-h-11 w-full"
                      onClick={() => {
                        setSelectedAsset(asset)
                        setDetailOpen(true)
                      }}
                    >
                      {lt.viewDetailAction}
                    </Button>
                  </article>
                )
              })}
            </div>
          ) : (
            <section className="rounded-[var(--radius-card)] border border-line bg-surface p-8 text-center shadow-[var(--shadow-card)]">
              <div className="mx-auto max-w-md space-y-2">
                <p className="type-body-strong text-ink">{lt.liveEmptyTitle}</p>
                <p className="type-body text-ink-muted">{lt.liveEmptyBody}</p>
                <div className="pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="ui-press-outline min-h-11"
                    onClick={() => {
                      setSelectedAsset(null)
                      setDetailOpen(true)
                    }}
                  >
                    {a.inspectSpecButton}
                  </Button>
                </div>
              </div>
            </section>
          )
        ) : (
          <section className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-line bg-surface-muted">
                    <SortableHeader
                      sort={liveSortField === 'name' ? liveSortDir : 'none'}
                      onSort={() => liveSort.toggle('name')}
                      className="[&_button]:min-h-11"
                    >
                      {lt.listColumns.name}
                    </SortableHeader>
                    <th scope="col" className="bg-surface-muted px-3 py-2 text-left text-sm font-medium text-ink-muted">
                      {lt.listColumns.group}
                    </th>
                    <th scope="col" className="bg-surface-muted px-3 py-2 text-left text-sm font-medium text-ink-muted">
                      {lt.listColumns.origin}
                    </th>
                    <SortableHeader
                      sort={liveSortField === 'size' ? liveSortDir : 'none'}
                      onSort={() => liveSort.toggle('size')}
                      className="[&_button]:min-h-11"
                    >
                      {lt.listColumns.size}
                    </SortableHeader>
                    <SortableHeader
                      sort={liveSortField === 'updatedAt' ? liveSortDir : 'none'}
                      onSort={() => liveSort.toggle('updatedAt')}
                      className="[&_button]:min-h-11"
                    >
                      {lt.listColumns.updatedAt}
                    </SortableHeader>
                    <th scope="col" className="bg-surface-muted px-3 py-2 text-right text-sm font-medium text-ink-muted">
                      {lt.listColumns.actions}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleLiveAssets.length > 0 ? (
                    visibleLiveAssets.map((asset) => {
                      const highlighted = highlightedAssetId === asset.id
                      const originKey = asset.origin ?? 'UPLOADED'
                      return (
                        <tr
                          key={asset.id}
                          data-asset-row={asset.id}
                          data-asset-id={asset.id}
                          data-asset-name={asset.name}
                          data-asset-highlighted={highlighted ? 'true' : undefined}
                          className={highlighted ? 'border-b border-brand bg-brand-soft' : 'border-b border-line'}
                        >
                          <td className="px-3 py-3 text-sm font-medium text-ink [overflow-wrap:anywhere]">
                            {asset.name}
                            {asset.scanRefused ? <p className="type-caption text-danger">{lt.scanRefused}</p> : null}
                          </td>
                          <td className="px-3 py-3 text-sm text-ink-muted">{lt.groups[asset.group]}</td>
                          <td className="px-3 py-3 text-sm text-ink-muted">{lt.origins[originKey]}</td>
                          <td className="px-3 py-3 text-sm tabular-nums text-ink-muted">{formatStorageBytes(asset.sizeBytes)}</td>
                          <td className="px-3 py-3 text-sm tabular-nums text-ink-muted">{formatUpdatedTimestamp(asset.updatedAt, normLocale)}</td>
                          <td className="px-3 py-3 text-right">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-asset-inspect={asset.id}
                              className="ui-press-outline min-h-11"
                              onClick={() => {
                                setSelectedAsset(asset)
                                setDetailOpen(true)
                              }}
                            >
                              {lt.viewDetailAction}
                            </Button>
                          </td>
                        </tr>
                      )
                    })
                  ) : (
                    <tr>
                      <td colSpan={6} className="px-5 py-10 text-center">
                        <div className="mx-auto max-w-md space-y-2">
                          <p className="type-body-strong text-ink">{lt.liveEmptyTitle}</p>
                          <p className="type-body text-ink-muted">{lt.liveEmptyBody}</p>
                          <div className="pt-1">
                            <Button
                              type="button"
                              variant="outline"
                              className="ui-press-outline min-h-11"
                              onClick={() => {
                                setSelectedAsset(null)
                                setDetailOpen(true)
                              }}
                            >
                              {a.inspectSpecButton}
                            </Button>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )
      ) : viewMode === 'grid' ? (
        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-8 text-center shadow-[var(--shadow-card)]">
          <div className="mx-auto max-w-md space-y-2">
            <p className="type-body-strong text-ink">{a.emptyTitle}</p>
            <p className="type-body text-ink-muted">{a.emptyBody}</p>
            <div className="pt-2">
              <Button type="button" variant="outline" className="ui-press-outline min-h-11" onClick={() => setDetailOpen(true)}>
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
                    <SortableHeader key={colKey} sort={demoSort.dirFor(colKey)} onSort={() => demoSort.toggle(colKey)} className="[&_button]:min-h-11">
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
                        <Button type="button" variant="outline" className="ui-press-outline min-h-11" onClick={() => setDetailOpen(true)}>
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

      {/* 素材详情与来源标注抽屉 */}
      <Sheet open={detailOpen} onOpenChange={setDetailOpen}>
        <SheetContent side="right" closeLabel={copy.common.close} className="w-full max-w-lg gap-4 p-6">
          <Breadcrumb aria-label={a.detailSheet.title}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink href="/assets">{a.title}</BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbPage>{selectedAsset ? selectedAsset.name : a.detailSheet.breadcrumb}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>

          <SheetHeader>
            <SheetTitle className="type-h2 text-ink">{selectedAsset ? selectedAsset.name : a.detailSheet.title}</SheetTitle>
            <SheetDescription className="type-body text-ink-muted">{a.detailSheet.description}</SheetDescription>
          </SheetHeader>

          <div className="space-y-2.5">
            {selectedAsset ? (
              <>
                {selectedAsset.scanRefused ? <p className="type-body text-danger">{lt.scanRefused}</p> : null}
                <DataRow label={lt.detailFields.fileName} value={selectedAsset.name} />
                <DataRow label={lt.detailFields.group} value={lt.groups[selectedAsset.group]} />
                <DataRow label={lt.detailFields.origin} value={lt.origins[selectedAsset.origin ?? 'UPLOADED']} />
                <DataRow label={lt.detailFields.size} value={formatStorageBytes(selectedAsset.sizeBytes)} />
                <DataRow label={lt.detailFields.updatedAt} value={formatUpdatedTimestamp(selectedAsset.updatedAt, normLocale)} />
                <DataRow label={lt.detailFields.folder} value={selectedAsset.folderName || lt.detailFields.noFolder} />
                <DataRow label={lt.detailFields.persistence} value={selectedAsset.persistedToCloud === false ? lt.localStagedBadge : lt.cloudPersistedBadge} />
              </>
            ) : null}
            <DataRow label={a.detailSheet.exifLabel} value={a.detailSheet.exifValue} />
            <DataRow label={a.detailSheet.aiLabel} value={a.detailSheet.aiValue} />
            <DataRow
              label={a.detailSheet.refsLabel}
              value={selectedAsset?.usedCount === undefined ? a.detailSheet.refsValue : String(selectedAsset.usedCount)}
            />
            <DataRow
              label={a.detailSheet.storageLabel}
              value={
                liveStorage
                  ? liveStorageState.kind === 'ready'
                    ? formatDecimalBytes(liveStorageState.data.totalBytes)
                    : lt.subtitleUnavailable
                  : a.detailSheet.storageValue
              }
            />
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
              maxLength={40}
              value={folderName}
              onChange={(e) => setFolderName(e.target.value)}
              placeholder={a.folderSheet.namePlaceholder}
              className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 type-body text-ink placeholder:text-ink-subtle focus-visible:border-brand"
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
                className="ui-press-primary min-h-11"
                disabled={folderName.trim().length === 0 || /[/\\]/.test(folderName)}
                onClick={() => {
                  const trimmed = folderName.trim()
                  setCreatedFolder(trimmed)
                  setSavedFolders((prev) => (prev.includes(trimmed) ? prev : [...prev, trimmed]))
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
