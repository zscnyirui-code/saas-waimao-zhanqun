'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Image from 'next/image'
import { type ChangeEvent, type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useDropzone } from 'react-dropzone'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { SkeletonCard } from '@/components/ui/skeleton'
import { type StorageFull, storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import { cn } from '@/lib/utils'
import { AssetAltEditDialog } from './asset-alt-edit-dialog'
import {
  type ActorAssetUploadAccess,
  DEFAULT_DIRECT_UPLOAD_MAX_BYTES,
  DIRECT_ASSET_GROUPS,
  DIRECT_ASSET_ORIGIN_KINDS,
  DIRECT_ASSET_UPLOAD_ENDPOINTS,
  type DirectAssetGroup,
  type DirectAssetOriginKind,
  type DirectFilePreflightErrorCode,
  type DirectUploadQueueState,
  evaluateAssetActorAccess,
  evaluateDirectAssetSlotBinding,
  filterDirectCatalogAssets,
  formatAssetBytes,
  type NormalizedDirectCatalogAsset,
  normalizeAssetsCatalogPayload,
  normalizePresignedUploadResponse,
  type OpenAltLocale,
  selectRetryableQueueIds,
  TARGET_BINDING_SLOTS,
  type TargetBindingSlot,
  validateDirectUploadFile,
} from './asset-direct-upload-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'
import { fetchSlotProducts, SaveMainPhoto, type SlotProduct } from './slot-save'

const DIRECT_UPLOAD_ACCEPT = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'application/pdf': ['.pdf'],
}

export interface AssetDirectUploadWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialCatalogPayload?: unknown
  readonly autoFetch?: boolean
  readonly maxFileSizeBytes?: number
  readonly viewportMode?: 'auto' | 'desktop' | 'mobile'
}

interface DirectUploadQueueItem {
  readonly queueId: string
  readonly file: File
  readonly fileName: string
  readonly mimeType: string
  readonly sizeBytes: number
  readonly group: DirectAssetGroup
  readonly originKind: DirectAssetOriginKind
  readonly status: DirectUploadQueueState
  readonly progress: number
  readonly preflightError?: DirectFilePreflightErrorCode
  readonly ingestedAsset?: NormalizedDirectCatalogAsset
  /** 服务器说这份内容早已在库里 */
  readonly duplicate?: 'kept' | 'marked_ai'
  readonly inUseConflict?: boolean
  readonly virusFound?: boolean
  readonly storageFull?: StorageFull | null
}

type SlotGuardBannerState =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'blocked'
      readonly assetFileName: string
      readonly assetShortRef: string
      readonly targetSlot: TargetBindingSlot
      readonly blockReason: 'ai_generated_forbidden' | 'non_factual_forbidden'
    }
  | {
      readonly kind: 'bound'
      readonly assetId: string
      readonly assetFileName: string
      readonly assetShortRef: string
      readonly targetSlot: TargetBindingSlot
    }

function formatTemplate(template: string, vars: Readonly<Record<string, string | number>>): string {
  let out = template
  for (const [key, value] of Object.entries(vars)) {
    out = out.replaceAll(`{${key}}`, String(value))
  }
  return out
}

async function safeReadJson(res: Response): Promise<unknown> {
  try {
    return await res.json()
  } catch {
    return null
  }
}

/** The library's own id; a placeholder for a file the server gave none has no page to link to. */
const ASSET_ID_RE = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i

function originBadgeClass(originKind: DirectAssetOriginKind): string {
  if (originKind === 'ai_generated') return 'border-warn/40 bg-warn-soft text-warn'
  if (originKind === 'licensed_stock') return 'border-line bg-surface-muted text-ink-muted'
  return 'border-ok/30 bg-ok-soft text-ok'
}

function queueStateBadgeClass(state: DirectUploadQueueState): string {
  if (state === 'ingested') return 'border-ok/30 bg-ok-soft text-ok'
  if (state === 'uploading') return 'border-brand/30 bg-brand-soft text-brand'
  if (state === 'failed' || state === 'rejected') return 'border-danger/35 bg-danger-soft text-danger'
  return 'border-line bg-surface-muted text-ink-muted'
}

const isFont = (asset: { readonly mimeType: string }) => asset.mimeType.startsWith('font/')

export function AssetDirectUploadWorkbench({
  locale,
  initialCatalogPayload,
  autoFetch,
  maxFileSizeBytes = DEFAULT_DIRECT_UPLOAD_MAX_BYTES,
  viewportMode = 'auto',
}: AssetDirectUploadWorkbenchProps) {
  const copy = locale === 'en' ? enMessages : zhMessages
  const baseId = useId()
  const uploadFormHeadingId = `${baseId}-upload-form-heading`
  const groupSelectId = `${baseId}-upload-group`
  const originSelectId = `${baseId}-upload-origin`
  const fileInputId = `${baseId}-direct-file-input`
  const fileHintId = `${baseId}-direct-file-hint`
  const slotSelectId = `${baseId}-target-slot-select`
  const filterFormHeadingId = `${baseId}-filter-form-heading`
  const searchInputId = `${baseId}-catalog-search`
  const groupFilterSelectId = `${baseId}-catalog-group-filter`

  const shouldAutoFetch = autoFetch ?? initialCatalogPayload === undefined
  const initialOutcome = useMemo(
    () => (initialCatalogPayload !== undefined ? normalizeAssetsCatalogPayload(initialCatalogPayload, 200) : null),
    [initialCatalogPayload],
  )

  const [catalogPhase, setCatalogPhase] = useState<'loading' | 'ready' | 'unconnected' | 'error'>(() => {
    if (initialOutcome) {
      return initialOutcome.kind === 'unconnected' ? 'unconnected' : 'ready'
    }
    return shouldAutoFetch ? 'loading' : 'ready'
  })

  const [catalogAssets, setCatalogAssets] = useState<readonly NormalizedDirectCatalogAsset[]>(() =>
    initialOutcome?.kind === 'ready' ? initialOutcome.assets : [],
  )
  const [baseAccess, setBaseAccess] = useState<ActorAssetUploadAccess>(() =>
    initialOutcome?.kind === 'ready' ? initialOutcome.access : evaluateAssetActorAccess({ actorRole: 'owner' }),
  )
  const [forbidden403, setForbidden403] = useState(false)

  const access = useMemo<ActorAssetUploadAccess>(
    () => (forbidden403 ? evaluateAssetActorAccess({ actorRole: baseAccess.actorRole, forbidden403: true }) : baseAccess),
    [baseAccess, forbidden403],
  )

  // 上传选项与队列状态
  const [selectedGroup, setSelectedGroup] = useState<DirectAssetGroup>('product')
  const [selectedOrigin, setSelectedOrigin] = useState<DirectAssetOriginKind>('uploaded')
  const [queue, setQueue] = useState<readonly DirectUploadQueueItem[]>([])
  const [uploadServiceUnconnected, setUploadServiceUnconnected] = useState(false)

  // 实拍槽位绑定守卫状态
  const [targetSlot, setTargetSlot] = useState<TargetBindingSlot>('product_main_photo')
  const [slotGuardBanner, setSlotGuardBanner] = useState<SlotGuardBannerState>({ kind: 'none' })

  // 产品列表：选主图保存到哪个产品，目录卡片上显示谁在用
  const [products, setProducts] = useState<readonly SlotProduct[]>([])
  const loadProducts = useCallback(() => {
    void fetchSlotProducts()
      .then(setProducts)
      .catch(() => setProducts([]))
  }, [])
  useEffect(() => {
    if (shouldAutoFetch) loadProducts()
  }, [shouldAutoFetch, loadProducts])

  // 目录筛选状态
  const [groupFilter, setGroupFilter] = useState<'all' | DirectAssetGroup>('all')
  const [searchQuery, setSearchQuery] = useState('')

  // 多语种替代文本原生 <dialog> 状态
  const [editingAltAsset, setEditingAltAsset] = useState<NormalizedDirectCatalogAsset | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const queueSeqRef = useRef(0)
  const queueRef = useRef<readonly DirectUploadQueueItem[]>(queue)
  const catalogReqSeqRef = useRef(0)

  queueRef.current = queue

  useEffect(() => {
    if (initialCatalogPayload !== undefined) {
      const outcome = normalizeAssetsCatalogPayload(initialCatalogPayload, 200)
      if (outcome.kind === 'unconnected') {
        setCatalogPhase('unconnected')
      } else {
        setCatalogAssets(outcome.assets)
        setBaseAccess(outcome.access)
        setCatalogPhase('ready')
      }
    }
  }, [initialCatalogPayload])

  const fetchCatalogAssets = useCallback(async (opts?: { readonly silent?: boolean }) => {
    if (typeof fetch !== 'function') {
      setCatalogPhase('unconnected')
      return
    }
    const seq = ++catalogReqSeqRef.current
    if (!opts?.silent) {
      setCatalogPhase('loading')
    }
    try {
      const res = await fetch(DIRECT_ASSET_UPLOAD_ENDPOINTS.assetsList, {
        method: 'GET',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      })
      if (seq !== catalogReqSeqRef.current) return

      if (res.status === 404 || res.status === 501) {
        setCatalogPhase('unconnected')
        return
      }

      const payload = await safeReadJson(res)
      if (seq !== catalogReqSeqRef.current) return

      if (res.status === 403) {
        setForbidden403(true)
        const outcome403 = normalizeAssetsCatalogPayload(payload ?? { assets: [] }, 403)
        if (outcome403.kind === 'ready') {
          setCatalogAssets(outcome403.assets)
          setBaseAccess(outcome403.access)
        }
        setCatalogPhase('ready')
        return
      }

      if (!res.ok) {
        setCatalogPhase('error')
        return
      }

      const outcome = normalizeAssetsCatalogPayload(payload, res.status)
      if (outcome.kind === 'unconnected') {
        setCatalogPhase('unconnected')
        return
      }

      setCatalogAssets(outcome.assets)
      setBaseAccess(outcome.access)
      setCatalogPhase('ready')
    } catch {
      if (seq !== catalogReqSeqRef.current) return
      setCatalogPhase('error')
    }
  }, [])

  useEffect(() => {
    if (shouldAutoFetch) {
      void fetchCatalogAssets()
    }
  }, [shouldAutoFetch, fetchCatalogAssets])

  const updateQueueItem = useCallback((queueId: string, patch: Partial<DirectUploadQueueItem>) => {
    setQueue((prev) => prev.map((entry) => (entry.queueId === queueId ? { ...entry, ...patch } : entry)))
  }, [])

  const executeSingleUpload = useCallback(
    async (item: DirectUploadQueueItem): Promise<boolean> => {
      if (typeof fetch !== 'function') {
        updateQueueItem(item.queueId, { status: 'failed', progress: 0 })
        return false
      }

      updateQueueItem(item.queueId, { status: 'uploading', progress: 25, duplicate: undefined, inUseConflict: false, virusFound: false, storageFull: null })
      let duplicate: DirectUploadQueueItem['duplicate']
      let storedId: string | undefined

      try {
        const createRes = await fetch(DIRECT_ASSET_UPLOAD_ENDPOINTS.createUpload, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify({
            fileName: item.fileName,
            mimeType: item.mimeType,
            sizeBytes: item.sizeBytes,
            group: item.group,
            originKind: item.originKind,
          }),
        })

        if (createRes.status === 403) {
          setForbidden403(true)
          updateQueueItem(item.queueId, { status: 'failed', progress: 0 })
          return false
        }

        if (createRes.status === 404 || createRes.status === 501) {
          setUploadServiceUnconnected(true)
          updateQueueItem(item.queueId, { status: 'failed', progress: 0 })
          return false
        }

        if (!createRes.ok) {
          updateQueueItem(item.queueId, { status: 'failed', progress: 0 })
          return false
        }

        const createPayload = await safeReadJson(createRes)
        const presigned = normalizePresignedUploadResponse(createPayload, {
          fileName: item.fileName,
          mimeType: item.mimeType,
          sizeBytes: item.sizeBytes,
          group: item.group,
          originKind: item.originKind,
        })

        if (presigned.uploadUrl) {
          updateQueueItem(item.queueId, { status: 'uploading', progress: 65 })
          const putRes = await fetch(presigned.uploadUrl, {
            method: presigned.uploadMethod,
            headers: presigned.uploadHeaders,
            body: item.file,
          })
          if (!putRes.ok) {
            const refused = (await safeReadJson(putRes)) as { reason?: unknown } | null
            updateQueueItem(item.queueId, {
              status: 'failed',
              progress: 0,
              inUseConflict: putRes.status === 409,
              virusFound: refused?.reason === 'virus_found',
              storageFull: storageFullFrom(refused),
            })
            return false
          }
          const stored = (await safeReadJson(putRes)) as { duplicate?: boolean; markedAi?: boolean; assetId?: unknown } | null
          if (typeof stored?.assetId === 'string') storedId = stored.assetId
          if (stored?.duplicate) duplicate = stored.markedAi ? 'marked_ai' : 'kept'
        }

        if (presigned.completeUrl) {
          updateQueueItem(item.queueId, { status: 'uploading', progress: 88 })
          const completeRes = await fetch(presigned.completeUrl, {
            method: 'POST',
            headers: { accept: 'application/json' },
          })
          if (!completeRes.ok) {
            updateQueueItem(item.queueId, { status: 'failed', progress: 0 })
            return false
          }
        }

        setUploadServiceUnconnected(false)
        updateQueueItem(item.queueId, {
          status: 'ingested',
          progress: 100,
          ingestedAsset: storedId ? { ...presigned.asset, id: storedId } : presigned.asset,
          duplicate,
        })
        return true
      } catch {
        updateQueueItem(item.queueId, { status: 'failed', progress: 0 })
        return false
      }
    },
    [updateQueueItem],
  )

  const enqueueAndUploadFiles = useCallback(
    async (incomingFiles: readonly File[]) => {
      if (!access.canUploadAssets || incomingFiles.length === 0) return

      const newItems: DirectUploadQueueItem[] = []
      const readyToTransfer: DirectUploadQueueItem[] = []

      for (const file of incomingFiles) {
        const seq = ++queueSeqRef.current
        const queueId = `upl-${seq}`
        const preflight = validateDirectUploadFile(file, maxFileSizeBytes)
        // 服务器不收 SVG（可带脚本、无法按字节核对），在浏览器端就拦下
        const check: typeof preflight =
          preflight.ok && preflight.normalizedMime === 'image/svg+xml'
            ? { ok: false, errorCode: 'DISALLOWED_FILE_TYPE', maxBytes: maxFileSizeBytes }
            : preflight

        if (!check.ok) {
          newItems.push({
            queueId,
            file,
            fileName: file.name || 'unnamed-file',
            mimeType: file.type || 'application/octet-stream',
            sizeBytes: Number.isFinite(file.size) ? Math.max(0, file.size) : 0,
            group: selectedGroup,
            originKind: selectedOrigin,
            status: 'rejected',
            progress: 0,
            preflightError: check.errorCode,
          })
        } else {
          const validEntry: DirectUploadQueueItem = {
            queueId,
            file,
            fileName: file.name,
            mimeType: check.normalizedMime,
            sizeBytes: file.size,
            group: check.normalizedMime === 'application/pdf' ? 'certificate' : selectedGroup,
            originKind: selectedOrigin,
            status: 'queued',
            progress: 0,
          }
          newItems.push(validEntry)
          readyToTransfer.push(validEntry)
        }
      }

      setQueue((prev) => [...newItems, ...prev])

      // 若全部被客户端预检拦截，绝不发起任何网络请求！
      if (readyToTransfer.length === 0) {
        return
      }

      let anyIngested = false
      for (const entry of readyToTransfer) {
        const ok = await executeSingleUpload(entry)
        if (ok) anyIngested = true
      }

      if (anyIngested) {
        await fetchCatalogAssets({ silent: true })
      }
    },
    [access.canUploadAssets, executeSingleUpload, fetchCatalogAssets, maxFileSizeBytes, selectedGroup, selectedOrigin],
  )

  const handleRetryQueue = useCallback(
    async (targetQueueId?: string) => {
      if (!access.canUploadAssets) return
      const retryIds = selectRetryableQueueIds(queueRef.current, targetQueueId)
      if (retryIds.length === 0) return

      const idSet = new Set(retryIds)
      const targets = queueRef.current.filter((item) => idSet.has(item.queueId) && item.status === 'failed')
      if (targets.length === 0) return

      let anyIngested = false
      for (const entry of targets) {
        const ok = await executeSingleUpload(entry)
        if (ok) anyIngested = true
      }

      if (anyIngested) {
        await fetchCatalogAssets({ silent: true })
      }
    },
    [access.canUploadAssets, executeSingleUpload, fetchCatalogAssets],
  )

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = Array.from(event.currentTarget.files ?? [])
    try {
      event.currentTarget.value = ''
    } catch {
      // 测试环境中 files 可能通过只读描述符注入，忽略重置异常
    }
    void enqueueAndUploadFiles(selected)
  }

  // 拖放与粘贴交给 react-dropzone；拖入时按类型预告拒收，落下的文件仍全部走下面的客户端预检和既有拒收说明。
  const {
    getRootProps,
    isDragActive: dragActive,
    isDragReject: dragRejected,
  } = useDropzone({
    accept: DIRECT_UPLOAD_ACCEPT,
    noClick: true,
    noKeyboard: true,
    disabled: !access.canUploadAssets,
    onDrop: (accepted, rejected) => {
      void enqueueAndUploadFiles([...accepted, ...rejected.map((entry) => entry.file)])
    },
  })

  const handleBindAssetToSlot = (asset: NormalizedDirectCatalogAsset) => {
    if (!access.canBindSlots) return
    const decision = evaluateDirectAssetSlotBinding({
      asset,
      targetSlot,
      locale,
    })

    if (!decision.allowed) {
      setSlotGuardBanner({
        kind: 'blocked',
        assetFileName: asset.fileName,
        assetShortRef: decision.assetShortRef,
        targetSlot,
        blockReason: decision.blockReason,
      })
      return
    }

    setSlotGuardBanner({
      kind: 'bound',
      assetId: asset.id,
      assetFileName: asset.fileName,
      assetShortRef: decision.assetShortRef,
      targetSlot,
    })
  }

  const handleAltSaved = useCallback((assetId: string, savedLocale: OpenAltLocale) => {
    setCatalogAssets((prev) =>
      prev.map((item) => {
        if (item.id !== assetId) return item
        if (item.altLocalesFilled.includes(savedLocale)) return item
        return {
          ...item,
          altLocalesFilled: [...item.altLocalesFilled, savedLocale],
        }
      }),
    )
  }, [])

  const filteredAssets = useMemo(
    () => filterDirectCatalogAssets(catalogAssets, { group: groupFilter, query: searchQuery }),
    [catalogAssets, groupFilter, searchQuery],
  )

  const rejectedItems = useMemo(() => queue.filter((item) => item.status === 'rejected'), [queue])
  const queueStats = useMemo(() => {
    let ingested = 0
    let uploading = 0
    let failed = 0
    for (const item of queue) {
      if (item.status === 'ingested') ingested += 1
      else if (item.status === 'uploading' || item.status === 'queued') uploading += 1
      else if (item.status === 'failed') failed += 1
    }
    return { total: queue.length, ingested, uploading, failed }
  }, [queue])

  const maxFormatted = formatAssetBytes(maxFileSizeBytes)
  const isFactualTargetSlot = targetSlot === 'product_main_photo' || targetSlot === 'factory_workshop_photo'

  const gridColsClass =
    viewportMode === 'mobile'
      ? 'grid-cols-1'
      : viewportMode === 'desktop'
        ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
        : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'

  return (
    <div data-direct-upload-workbench="true" data-viewport-mode={viewportMode} className="min-w-0 space-y-6">
      {access.isReadOnly ? (
        <section
          data-readonly-banner="true"
          aria-label={copy.readonly.title}
          className="rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]"
        >
          <div className="space-y-1.5 [overflow-wrap:anywhere]">
            <span className="inline-flex rounded-full border border-line bg-surface-muted px-2.5 py-0.5 text-xs font-medium text-ink-muted">
              {copy.readonly.badge}
            </span>
            <h2 className="type-h2 text-ink">{copy.readonly.title}</h2>
            <p className="type-body text-ink-muted">{copy.readonly.description}</p>
          </div>
        </section>
      ) : (
        <>
          {/* 1. 签名直传与客户端预检面板 */}
          <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="space-y-1 [overflow-wrap:anywhere]">
              <h2 id={uploadFormHeadingId} className="type-h2 text-ink">
                {copy.uploader.sectionTitle}
              </h2>
              <p className="type-body text-ink-muted">{copy.uploader.sectionDescription}</p>
            </div>

            <form
              method="POST"
              action={DIRECT_ASSET_UPLOAD_ENDPOINTS.createUpload}
              aria-labelledby={uploadFormHeadingId}
              noValidate
              onSubmit={(event: FormEvent<HTMLFormElement>) => {
                event.preventDefault()
                fileInputRef.current?.click()
              }}
              className="space-y-4"
            >
              <div className={cn('grid min-w-0 gap-4', viewportMode === 'mobile' ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}>
                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={groupSelectId} className="block text-sm font-medium text-ink">
                    {copy.uploader.groupLabel}
                  </label>
                  <select
                    id={groupSelectId}
                    name="assetGroup"
                    value={selectedGroup}
                    aria-invalid="false"
                    onChange={(event) => setSelectedGroup(event.target.value as DirectAssetGroup)}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {DIRECT_ASSET_GROUPS.map((grp) => (
                      <option key={grp} value={grp}>
                        {copy.groups[grp]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="min-w-0 space-y-1.5">
                  <label htmlFor={originSelectId} className="block text-sm font-medium text-ink">
                    {copy.uploader.originLabel}
                  </label>
                  <select
                    id={originSelectId}
                    name="assetOrigin"
                    value={selectedOrigin}
                    aria-invalid="false"
                    onChange={(event) => setSelectedOrigin(event.target.value as DirectAssetOriginKind)}
                    className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
                  >
                    {DIRECT_ASSET_ORIGIN_KINDS.map((orig) => (
                      <option key={orig} value={orig}>
                        {copy.origins[orig]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label
                {...getRootProps()}
                htmlFor={fileInputId}
                data-drag-state={dragRejected ? 'reject' : dragActive ? 'accept' : 'idle'}
                className={cn(
                  'flex min-h-11 cursor-pointer flex-col items-center justify-center gap-3 rounded-[var(--radius-card)] border border-dashed p-6 text-center motion-reduce:transition-none',
                  dragRejected ? 'border-danger bg-danger-soft' : dragActive ? 'border-brand bg-brand-soft' : 'border-line-strong bg-canvas',
                )}
              >
                <span className="sr-only">{copy.uploader.fileInputLabel}</span>
                <input
                  ref={fileInputRef}
                  id={fileInputId}
                  name="assetFiles"
                  type="file"
                  multiple
                  accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
                  data-direct-upload-input="true"
                  aria-invalid={rejectedItems.length > 0 ? 'true' : 'false'}
                  aria-describedby={fileHintId}
                  onChange={handleFileInputChange}
                  className="sr-only"
                />

                <Button
                  type="button"
                  variant="default"
                  data-upload-action="pick-files"
                  onClick={() => fileInputRef.current?.click()}
                  className="ui-press-primary min-h-11"
                >
                  {copy.uploader.selectFilesAction}
                </Button>

                <span className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
                  {dragRejected ? copy.uploader.dropzoneRejected : dragActive ? copy.uploader.dropzoneActive : copy.uploader.dropzoneIdle}
                </span>
                <span id={fileHintId} className="text-xs text-ink-muted [overflow-wrap:anywhere]">
                  {formatTemplate(copy.uploader.fileInputHint, { maxSize: maxFormatted })}
                </span>
              </label>
            </form>

            {rejectedItems.length > 0 ? (
              <div
                role="alert"
                data-preflight-alert="true"
                className="space-y-2 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-4 text-sm text-ink"
              >
                <div className="flex items-start gap-2.5">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                    <Icon name="alertTriangle" size={18} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                    <p className="font-semibold text-danger">{copy.uploader.preflightAlertTitle}</p>
                    <ul className="list-disc space-y-1 pl-5 text-xs text-ink-muted">
                      {rejectedItems.map((rej) => (
                        <li key={rej.queueId}>
                          <span className="font-medium text-ink">{rej.fileName}</span>:{' '}
                          {rej.preflightError ? formatTemplate(copy.uploader.validation[rej.preflightError], { maxSize: maxFormatted }) : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              </div>
            ) : null}

            {uploadServiceUnconnected ? (
              <div role="status" className="rounded-[var(--radius-control)] border border-warn/40 bg-warn-soft p-3.5 text-sm text-ink">
                {copy.uploader.uploadServiceUnconnected}
              </div>
            ) : null}

            {queue.length > 0 ? (
              <div data-upload-queue="true" className="space-y-3 border-t border-line pt-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <h3 className="text-sm font-semibold text-ink">{copy.queue.title}</h3>
                    <p className="text-xs text-ink-muted">{formatTemplate(copy.queue.summary, queueStats)}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {queueStats.failed > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-queue-action="retry-all-failed"
                        onClick={() => {
                          void handleRetryQueue()
                        }}
                        className="ui-press-outline min-h-11"
                      >
                        {copy.queue.retryAllFailedAction}
                      </Button>
                    ) : null}
                    {queueStats.ingested > 0 || rejectedItems.length > 0 ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-queue-action="clear-finished"
                        onClick={() => {
                          setQueue((prev) => prev.filter((item) => item.status !== 'ingested' && item.status !== 'rejected'))
                        }}
                        className="ui-press-outline min-h-11"
                      >
                        {copy.queue.clearCompletedAction}
                      </Button>
                    ) : null}
                  </div>
                </div>

                <ul className="space-y-2.5">
                  {queue.map((entry) => (
                    <li
                      key={entry.queueId}
                      data-queue-item={entry.queueId}
                      data-queue-status={entry.status}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-line bg-canvas p-3.5"
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        {entry.status === 'ingested' && entry.ingestedAsset?.thumbnailUrl ? (
                          <Image
                            unoptimized
                            src={entry.ingestedAsset.thumbnailUrl}
                            alt={entry.fileName}
                            width={48}
                            height={48}
                            className="size-12 shrink-0 rounded-[var(--radius-control)] border border-line object-cover"
                          />
                        ) : null}
                        <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium text-ink">{entry.fileName}</span>
                            <span className="font-mono text-xs text-ink-muted">{formatAssetBytes(entry.sizeBytes)}</span>
                            <span className={cn('rounded-full border px-2 py-0.5 text-xs font-medium', queueStateBadgeClass(entry.status))}>
                              {copy.queue.states[entry.status]}
                            </span>
                            <span className={cn('rounded-full border px-2 py-0.5 text-xs font-medium', originBadgeClass(entry.originKind))}>
                              {copy.origins[entry.originKind]}
                            </span>
                          </div>

                          {entry.status === 'uploading' || entry.status === 'queued' ? (
                            <progress
                              value={entry.progress}
                              max={100}
                              aria-label={formatTemplate(copy.queue.progressAriaLabel, { fileName: entry.fileName })}
                              className="h-2 w-full overflow-hidden rounded-full"
                            />
                          ) : null}

                          {entry.status === 'ingested' && entry.ingestedAsset ? (
                            <p data-upload-duplicate={entry.duplicate} className={cn('text-xs', entry.duplicate ? 'text-warn' : 'text-ok')}>
                              {entry.duplicate === 'marked_ai'
                                ? copy.queue.duplicateMarkedAi
                                : entry.duplicate === 'kept'
                                  ? copy.queue.duplicateKept
                                  : formatTemplate(copy.queue.ingestedMeta, { shortRef: entry.ingestedAsset.shortRef })}
                            </p>
                          ) : null}

                          {entry.status === 'ingested' && entry.ingestedAsset?.isImage && ASSET_ID_RE.test(entry.ingestedAsset.id) ? (
                            <p data-approval-next="" className="text-xs text-ink">
                              {copy.queue.approvalNotice}{' '}
                              <a
                                href={`/assets/photo/${entry.ingestedAsset.id.replaceAll('-', '')}`}
                                className="inline-flex min-h-11 items-center text-brand underline"
                              >
                                {copy.catalog.publicUseAction}
                              </a>
                            </p>
                          ) : null}

                          {entry.status === 'failed' ? (
                            <p className="text-xs text-danger">
                              {entry.storageFull
                                ? storageFullText(locale, entry.storageFull)
                                : entry.virusFound
                                  ? copy.queue.virusFound
                                  : entry.inUseConflict
                                    ? copy.queue.inUseConflict
                                    : copy.queue.failedReason}
                              {entry.storageFull ? <StorageSupportLink message={storageFullText(locale, entry.storageFull)} locale={locale} /> : null}
                            </p>
                          ) : null}

                          {entry.status === 'rejected' && entry.preflightError ? (
                            <p className="text-xs text-danger">{formatTemplate(copy.uploader.validation[entry.preflightError], { maxSize: maxFormatted })}</p>
                          ) : null}
                        </div>
                      </div>

                      {entry.status === 'failed' ? (
                        <Button
                          type="button"
                          variant="outline"
                          data-queue-action="retry-item"
                          onClick={() => {
                            void handleRetryQueue(entry.queueId)
                          }}
                          className="ui-press-outline min-h-11 shrink-0"
                        >
                          {copy.queue.retrySingleAction}
                        </Button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </section>

          {/* 2. 实拍图槽位硬边界守卫核验栏 */}
          <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
                <h2 className="type-h2 text-ink">{copy.slotGuard.sectionTitle}</h2>
                <p className="type-body text-ink-muted">{copy.slotGuard.sectionDescription}</p>
              </div>
              <span
                className={cn(
                  'inline-flex shrink-0 rounded-full border px-3 py-1 text-xs font-medium',
                  isFactualTargetSlot ? 'border-brand/30 bg-brand-soft text-brand' : 'border-line bg-surface-muted text-ink-muted',
                )}
              >
                {isFactualTargetSlot ? copy.slotGuard.factualRuleBadge : copy.slotGuard.ambientRuleBadge}
              </span>
            </div>

            <div className="max-w-xl space-y-1.5">
              <label htmlFor={slotSelectId} className="block text-sm font-medium text-ink">
                {copy.slotGuard.targetSlotLabel}
              </label>
              <select
                id={slotSelectId}
                name="targetBindingSlot"
                data-slot-target-select="true"
                value={targetSlot}
                aria-invalid="false"
                onChange={(event) => {
                  setTargetSlot(event.target.value as TargetBindingSlot)
                  setSlotGuardBanner({ kind: 'none' })
                }}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                {TARGET_BINDING_SLOTS.filter((slot) => slot !== 'ambient_banner_scene').map((slot) => (
                  <option key={slot} value={slot}>
                    {copy.slotGuard.slots[slot]}
                  </option>
                ))}
              </select>
            </div>

            {slotGuardBanner.kind === 'blocked' ? (
              <div
                role="alert"
                data-slot-guard="blocked-factual-slot"
                className="space-y-1.5 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-4 text-sm text-ink [overflow-wrap:anywhere]"
              >
                <div className="flex items-start gap-2.5">
                  <span aria-hidden="true" className="mt-0.5 shrink-0 text-danger">
                    <Icon name="alertTriangle" size={18} />
                  </span>
                  <div className="min-w-0 space-y-1">
                    <p className="font-semibold text-danger">{copy.slotGuard.blockedTitle}</p>
                    <p className="text-ink-muted">
                      {formatTemplate(
                        slotGuardBanner.blockReason === 'ai_generated_forbidden' ? copy.slotGuard.blockedAiDetail : copy.slotGuard.blockedStockDetail,
                        {
                          fileName: slotGuardBanner.assetFileName,
                          shortRef: slotGuardBanner.assetShortRef,
                          slotName: copy.slotGuard.slots[slotGuardBanner.targetSlot],
                        },
                      )}
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            {slotGuardBanner.kind === 'bound' ? (
              <div
                role="status"
                data-slot-guard="bound-ok"
                className="space-y-1 rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft p-4 text-sm text-ink [overflow-wrap:anywhere]"
              >
                <p className="font-semibold text-ok">{copy.slotGuard.boundTitle}</p>
                <p className="text-ink-muted">
                  {formatTemplate(copy.slotGuard.boundDetail, {
                    fileName: slotGuardBanner.assetFileName,
                    shortRef: slotGuardBanner.assetShortRef,
                    slotName: copy.slotGuard.slots[slotGuardBanner.targetSlot],
                  })}
                </p>
                {slotGuardBanner.targetSlot === 'product_main_photo' ? (
                  <SaveMainPhoto
                    key={slotGuardBanner.assetId}
                    copy={copy}
                    assetId={slotGuardBanner.assetId}
                    fileName={slotGuardBanner.assetFileName}
                    products={products}
                    onSaved={loadProducts}
                  />
                ) : (
                  <p className="text-ink-muted">{copy.slotGuard.notStored}</p>
                )}
              </div>
            ) : null}
          </section>
        </>
      )}

      {/* 3. 已入库持久化素材目录网格 */}
      <section className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)]">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
            <h2 className="type-h2 text-ink">{copy.catalog.sectionTitle}</h2>
            <p className="type-body text-ink-muted">{copy.catalog.sectionDescription}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            data-catalog-action="refresh"
            onClick={() => {
              void fetchCatalogAssets()
            }}
            className="ui-press-outline min-h-11"
          >
            {copy.catalog.refreshAction}
          </Button>
        </div>

        {catalogPhase === 'ready' && catalogAssets.length > 0 ? (
          <form
            method="GET"
            action={DIRECT_ASSET_UPLOAD_ENDPOINTS.assetsList}
            aria-labelledby={filterFormHeadingId}
            noValidate
            onSubmit={(event) => event.preventDefault()}
            className={cn('grid min-w-0 gap-3', viewportMode === 'mobile' ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}
          >
            <span id={filterFormHeadingId} className="sr-only">
              {copy.catalog.filterFormLabel}
            </span>

            <div className="min-w-0 space-y-1">
              <label htmlFor={searchInputId} className="block text-xs font-medium text-ink-muted">
                {copy.catalog.searchLabel}
              </label>
              <input
                id={searchInputId}
                name="q"
                type="search"
                value={searchQuery}
                aria-invalid="false"
                placeholder={copy.catalog.searchPlaceholder}
                onChange={(event) => setSearchQuery(event.target.value)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle"
              />
            </div>

            <div className="min-w-0 space-y-1">
              <label htmlFor={groupFilterSelectId} className="block text-xs font-medium text-ink-muted">
                {copy.catalog.groupFilterLabel}
              </label>
              <select
                id={groupFilterSelectId}
                name="groupFilter"
                value={groupFilter}
                aria-invalid="false"
                onChange={(event) => setGroupFilter(event.target.value as 'all' | DirectAssetGroup)}
                className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
              >
                <option value="all">{copy.groups.all}</option>
                {DIRECT_ASSET_GROUPS.map((grp) => (
                  <option key={grp} value={grp}>
                    {copy.groups[grp]}
                  </option>
                ))}
              </select>
            </div>
          </form>
        ) : null}

        {catalogPhase === 'loading' ? (
          <div data-catalog-state="loading" aria-busy="true" className={cn('grid min-w-0 gap-4', gridColsClass)}>
            <SkeletonCard lines={3} label={copy.catalog.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={3} label={copy.catalog.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={3} label={copy.catalog.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          </div>
        ) : catalogPhase === 'unconnected' ? (
          <div data-catalog-state="unconnected" className="space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-6">
            <span className="inline-flex rounded-full border border-warn/40 bg-warn-soft px-2.5 py-0.5 text-xs font-medium text-warn">
              {copy.catalog.unconnectedBadge}
            </span>
            <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.catalog.unconnectedTitle}</h3>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.catalog.unconnectedDescription}</p>
            <div>
              <Button
                type="button"
                variant="outline"
                data-catalog-action="retry"
                onClick={() => {
                  void fetchCatalogAssets()
                }}
                className="ui-press-outline min-h-11"
              >
                {copy.catalog.retryAction}
              </Button>
            </div>
          </div>
        ) : catalogPhase === 'error' ? (
          <div role="alert" data-catalog-state="error" className="space-y-3 rounded-[var(--radius-card)] border border-danger/35 bg-danger-soft p-6">
            <h3 className="type-h3 text-danger [overflow-wrap:anywhere]">{copy.catalog.errorTitle}</h3>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.catalog.errorDescription}</p>
            <div>
              <Button
                type="button"
                variant="outline"
                data-catalog-action="retry"
                onClick={() => {
                  void fetchCatalogAssets()
                }}
                className="ui-press-outline min-h-11"
              >
                {copy.catalog.retryAction}
              </Button>
            </div>
          </div>
        ) : catalogAssets.length === 0 ? (
          <div data-catalog-state="empty" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-canvas p-6 text-center">
            <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.catalog.emptyTitle}</h3>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.catalog.emptyDescription}</p>
          </div>
        ) : filteredAssets.length === 0 ? (
          <div data-catalog-state="filtered-empty" className="space-y-2 rounded-[var(--radius-card)] border border-line bg-canvas p-6 text-center">
            <h3 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.catalog.filteredEmptyTitle}</h3>
            <p className="type-body text-ink-muted [overflow-wrap:anywhere]">{copy.catalog.filteredEmptyDescription}</p>
          </div>
        ) : (
          <div data-catalog-state="ready" data-catalog-grid="true" className={cn('grid min-w-0 gap-4', gridColsClass)}>
            {filteredAssets.map((asset) => (
              <article
                key={asset.shortRef}
                data-catalog-asset-card="true"
                data-asset-ref={asset.shortRef}
                className="flex min-w-0 flex-col justify-between overflow-hidden rounded-[var(--radius-card)] border border-line bg-canvas"
              >
                <div className="min-w-0">
                  <div className="relative flex h-44 w-full items-center justify-center overflow-hidden border-b border-line bg-surface-muted">
                    {asset.isImage && asset.thumbnailUrl ? (
                      <Image unoptimized src={asset.thumbnailUrl} alt={asset.fileName} width={480} height={176} className="h-full w-full object-cover" />
                    ) : (
                      <span className="rounded-full border border-line bg-surface px-3 py-1 text-xs font-medium text-ink-muted">
                        {isFont(asset)
                          ? copy.catalog.fontPreviewBadge
                          : asset.mimeType === 'application/pdf'
                            ? copy.catalog.pdfPreviewBadge
                            : asset.mimeType === 'image/svg+xml'
                              ? copy.catalog.vectorPreviewBadge
                              : copy.catalog.imageFallbackBadge}
                      </span>
                    )}
                    {/* only a picture can be a photo; what was declared AI or licensed still says so */}
                    {asset.isImage || asset.originKind !== 'uploaded' ? (
                      <span
                        data-origin-badge={asset.originKind}
                        className={cn(
                          'absolute left-2.5 top-2.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold shadow-sm',
                          originBadgeClass(asset.originKind),
                        )}
                      >
                        {copy.origins[asset.originKind]}
                      </span>
                    ) : null}
                  </div>

                  <div className="min-w-0 space-y-2 p-4 [overflow-wrap:anywhere]">
                    <div className="space-y-0.5">
                      <h3 className="text-sm font-semibold text-ink [overflow-wrap:anywhere]">{asset.fileName}</h3>
                      <p className="font-mono text-xs text-ink-muted">
                        {asset.shortRef} · {formatAssetBytes(asset.sizeBytes)}
                        {isFont(asset) ? '' : ` · ${copy.groups[asset.group]}`}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                      {asset.widthPx && asset.heightPx ? (
                        <span className="rounded border border-line bg-surface px-2 py-0.5 font-mono">
                          {formatTemplate(copy.catalog.dimensionsLabel, { width: asset.widthPx, height: asset.heightPx })}
                        </span>
                      ) : null}
                      {asset.usedCount !== null ? (
                        <span className="rounded border border-line bg-surface px-2 py-0.5">
                          {asset.usedCount > 0 ? formatTemplate(copy.catalog.usedCountLabel, { count: asset.usedCount }) : copy.catalog.unusedLabel}
                        </span>
                      ) : null}
                    </div>

                    {asset.updatedAtUtc ? (
                      <p className="text-xs text-ink-subtle">
                        {copy.catalog.updatedAtPrefix}
                        {asset.updatedAtUtc}
                      </p>
                    ) : null}

                    {products.some((product) => product.mainAssetId === asset.id) ? (
                      <p data-main-photo-of="" className="text-xs font-medium text-ink [overflow-wrap:anywhere]">
                        {formatTemplate(copy.catalog.mainPhotoOf, {
                          names: products
                            .filter((product) => product.mainAssetId === asset.id)
                            .map((product) => product.name)
                            .join(', '),
                        })}
                      </p>
                    ) : null}

                    {isFont(asset) ? null : (
                      <p className="text-xs text-ink-muted">
                        {asset.altLocalesFilled.length > 0
                          ? `${copy.catalog.altCoveragePrefix}${asset.altLocalesFilled.join(', ')}`
                          : copy.catalog.altCoverageNone}
                      </p>
                    )}
                  </div>
                </div>

                {!access.isReadOnly ? (
                  <div className="flex flex-wrap items-center gap-2 border-t border-line bg-surface p-3">
                    {asset.widthPx ? (
                      <Button asChild variant="outline" className="ui-press-outline min-h-11 flex-auto whitespace-normal">
                        <a href={`/assets/photo/${asset.id.replaceAll('-', '')}`}>{copy.catalog.publicUseAction}</a>
                      </Button>
                    ) : null}
                    {access.canEditAlt && !isFont(asset) ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-asset-action="edit-alt"
                        onClick={() => setEditingAltAsset(asset)}
                        className="ui-press-outline min-h-11 flex-auto whitespace-normal"
                      >
                        {copy.catalog.editAltAction}
                      </Button>
                    ) : null}
                    {access.canBindSlots && asset.isImage ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-asset-action="bind-slot"
                        onClick={() => handleBindAssetToSlot(asset)}
                        className="ui-press-outline min-h-11 flex-auto whitespace-normal"
                      >
                        {copy.catalog.bindSlotAction}
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>

      {access.canEditAlt ? (
        <AssetAltEditDialog
          open={editingAltAsset !== null}
          asset={editingAltAsset}
          copy={copy}
          viewportMode={viewportMode}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setEditingAltAsset(null)
          }}
          onAltSaved={(assetId, savedLocale) => {
            handleAltSaved(assetId, savedLocale)
          }}
          onForbidden403={() => {
            setForbidden403(true)
            setEditingAltAsset(null)
          }}
        />
      ) : null}
    </div>
  )
}
