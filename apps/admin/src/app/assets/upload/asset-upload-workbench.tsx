'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import Link from 'next/link'
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { SkeletonCard } from '@/components/ui/skeleton'
import { UploadDropzone } from '@/components/ui/upload-dropzone'
import { storageFullFrom, storageFullText } from '@/lib/storage-full'
import { StorageSupportLink } from '@/lib/storage-support-link'
import { cn } from '@/lib/utils'
import { AssetDetailDrawer } from './asset-detail-drawer'
import {
  ASSET_PROVENANCE_TAGS,
  ASSET_UPLOAD_MAX_FILE_BYTES,
  type AssetFolderRecord,
  type AssetProvenanceTag,
  type AssetUploadWorkspaceContext,
  buildAssetUploadWorkspaceContext,
  type CatalogAssetRecord,
  classifyPresignUploadResponse,
  computeContentFingerprint,
  FOLDER_FILTER_ALL,
  FOLDER_FILTER_UNCATEGORIZED,
  filterAssetsByFolder,
  findDuplicateCatalogAsset,
  formatAssetByteSize,
  formatAssetDimensions,
  MERCHANT_ASSETS_ENDPOINT,
  parseCatalogAssetsResponse,
  toSafeEntityRef,
  type UploadQueueEntry,
  type UploadQueueStatus,
  validateFolderName,
  validateUploadCandidateFile,
} from './asset-upload-model'
import enMessages from './messages.en.json'
import zhMessages from './messages.zh-CN.json'

export interface AssetUploadWorkbenchProps {
  readonly locale: EnabledAdminLocale
  readonly initialContext?: AssetUploadWorkspaceContext
  readonly maxFileSizeBytes?: number
  readonly nowIso?: string
}

type CatalogSyncState = 'loading' | 'ready' | 'unauthorized' | 'forbidden' | 'error'
type StorageConnectionState = 'unknown' | 'connected' | 'unconnected'

const PROVENANCE_BADGE_CLASS: Record<AssetProvenanceTag, string> = {
  FACTORY_SHOOT: 'border-ok/30 bg-ok-soft text-ok',
  CERT_SCAN: 'border-brand/30 bg-brand-soft text-brand',
  RENDER_3D: 'border-line-strong bg-surface-muted text-ink',
  AI_COMPOSITE: 'border-warn/35 bg-warn-soft text-warn',
  UNVERIFIED: 'border-line bg-canvas text-ink-muted',
}

const QUEUE_STATUS_BADGE_CLASS: Record<UploadQueueStatus, string> = {
  queued: 'border-line bg-surface-muted text-ink-muted',
  uploading: 'border-brand/30 bg-brand-soft text-brand',
  uploaded: 'border-ok/30 bg-ok-soft text-ok',
  pending_storage: 'border-warn/35 bg-warn-soft text-warn',
  duplicate: 'border-brand/30 bg-brand-soft text-brand',
  reused: 'border-ok/30 bg-ok-soft text-ok',
  failed: 'border-danger/35 bg-danger-soft text-danger',
  rejected: 'border-danger/35 bg-danger-soft text-danger',
}

export function AssetUploadWorkbench({ locale, initialContext, maxFileSizeBytes = ASSET_UPLOAD_MAX_FILE_BYTES, nowIso }: AssetUploadWorkbenchProps) {
  const uiLocale: EnabledAdminLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy = uiLocale === 'en' ? enMessages : zhMessages
  const safeContext = useMemo(() => initialContext ?? buildAssetUploadWorkspaceContext(), [initialContext])

  const targetFolderSelectId = useId()
  const provenanceSelectId = useId()
  const folderFormHeadingId = useId()
  const folderInputId = useId()
  const folderHintId = useId()
  const folderErrorId = useId()

  const isMountedRef = useRef(true)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const detailTriggerRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const lastDetailTriggerRef = useRef<HTMLButtonElement | null>(null)
  const queueSeqRef = useRef(0)

  const [catalogSyncState, setCatalogSyncState] = useState<CatalogSyncState>('loading')
  const [storageConnection, setStorageConnection] = useState<StorageConnectionState>('unknown')
  const [catalogAssets, setCatalogAssets] = useState<CatalogAssetRecord[]>([])
  const [folders, setFolders] = useState<AssetFolderRecord[]>([])
  const [queue, setQueue] = useState<UploadQueueEntry[]>([])

  const [targetFolder, setTargetFolder] = useState<string>('')
  const [defaultProvenance, setDefaultProvenance] = useState<AssetProvenanceTag>('UNVERIFIED')
  const [activeFolderFilter, setActiveFolderFilter] = useState<string>(FOLDER_FILTER_ALL)

  const [folderNameInput, setFolderNameInput] = useState('')
  const [folderTouched, setFolderTouched] = useState(false)
  const [folderSubmitErrorCode, setFolderSubmitErrorCode] = useState<'EMPTY' | 'TOO_LONG' | 'INVALID_CHARS' | 'DUPLICATE' | null>(null)
  const [folderSavedReceipt, setFolderSavedReceipt] = useState<string | null>(null)
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null)

  const [highlightedAssetRef, setHighlightedAssetRef] = useState<string | null>(null)
  const [detailAssetRef, setDetailAssetRef] = useState<string | null>(null)

  const catalogAssetsRef = useRef<CatalogAssetRecord[]>(catalogAssets)
  catalogAssetsRef.current = catalogAssets
  const foldersRef = useRef<AssetFolderRecord[]>(folders)
  foldersRef.current = folders
  const localCreatedFoldersRef = useRef<AssetFolderRecord[]>([])
  const queueRef = useRef<UploadQueueEntry[]>(queue)
  queueRef.current = queue

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  const currentTimestampIso = useCallback(() => nowIso ?? new Date().toISOString(), [nowIso])

  const mergeFoldersWithLocal = useCallback((serverFolders: readonly AssetFolderRecord[], localFolders: readonly AssetFolderRecord[]) => {
    const seen = new Set<string>()
    const combined: AssetFolderRecord[] = []
    for (const item of [...serverFolders, ...localFolders]) {
      const key = item.name.toLowerCase()
      if (!seen.has(key)) {
        seen.add(key)
        combined.push(item)
      }
    }
    foldersRef.current = combined
    setFolders(combined)
  }, [])

  const appendFolders = useCallback((incoming: readonly AssetFolderRecord[]) => {
    setFolders((prev) => {
      const seen = new Set(prev.map((f) => f.name.toLowerCase()))
      const merged = [...prev]
      for (const item of incoming) {
        const key = item.name.toLowerCase()
        if (!seen.has(key)) {
          seen.add(key)
          merged.push(item)
        }
      }
      foldersRef.current = merged
      return merged
    })
  }, [])

  const registerCatalogAsset = useCallback(
    (record: CatalogAssetRecord) => {
      if (!isMountedRef.current) return
      const next = [record, ...catalogAssetsRef.current.filter((item) => item.assetRef !== record.assetRef)]
      catalogAssetsRef.current = next
      setCatalogAssets(next)
      if (record.folderName) {
        appendFolders([
          {
            folderRef: toSafeEntityRef(record.folderName, 'FLD'),
            name: record.folderName,
            createdAt: record.updatedAt || currentTimestampIso(),
          },
        ])
      }
    },
    [appendFolders, currentTimestampIso],
  )

  const updateQueueEntry = useCallback((queueId: string, updater: (prev: UploadQueueEntry) => UploadQueueEntry) => {
    if (!isMountedRef.current) return
    setQueue((prev) => {
      const next = prev.map((entry) => (entry.queueId === queueId ? updater(entry) : entry))
      queueRef.current = next
      return next
    })
  }, [])

  const syncCatalog = useCallback(
    async (signal?: AbortSignal): Promise<StorageConnectionState> => {
      if (!isMountedRef.current) return 'unknown'
      setCatalogSyncState('loading')
      try {
        const response = await fetch(MERCHANT_ASSETS_ENDPOINT, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal,
        })
        if (signal?.aborted || !isMountedRef.current) return 'unknown'
        const payload = await response.json().catch(() => null)
        if (signal?.aborted || !isMountedRef.current) return 'unknown'

        const parsed = parseCatalogAssetsResponse(response.status, payload)
        if (parsed.kind === 'unauthorized') {
          setCatalogSyncState('unauthorized')
          return 'unknown'
        }
        if (parsed.kind === 'forbidden') {
          setCatalogSyncState('forbidden')
          return 'unknown'
        }
        if (parsed.kind === 'error') {
          setCatalogSyncState('error')
          return 'unknown'
        }

        catalogAssetsRef.current = [...parsed.assets]
        setCatalogAssets([...parsed.assets])
        mergeFoldersWithLocal(parsed.folders, localCreatedFoldersRef.current)
        setCatalogSyncState('ready')

        const nextStorageState: StorageConnectionState = parsed.kind === 'storage_unconnected' ? 'unconnected' : 'connected'
        setStorageConnection(nextStorageState)
        return nextStorageState
      } catch {
        if (!signal?.aborted && isMountedRef.current) {
          setCatalogSyncState('error')
        }
        return 'unknown'
      }
    },
    [mergeFoldersWithLocal],
  )

  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换界面语言时重置工作台瞬态目录与回执并重新同步
  useEffect(() => {
    localCreatedFoldersRef.current = []
    foldersRef.current = []
    setFolders([])
    queueRef.current = []
    setQueue([])
    setTargetFolder('')
    setActiveFolderFilter(FOLDER_FILTER_ALL)
    setFolderNameInput('')
    setFolderTouched(false)
    setFolderSubmitErrorCode(null)
    setFolderSavedReceipt(null)
    setStatusFeedback(null)
    setHighlightedAssetRef(null)
    setDetailAssetRef(null)

    const controller = new AbortController()
    void syncCatalog(controller.signal)
    return () => controller.abort()
  }, [syncCatalog, uiLocale])

  const executePresignedTransfer = useCallback(
    async (entry: UploadQueueEntry) => {
      if (!isMountedRef.current) return
      updateQueueEntry(entry.queueId, (prev) => ({
        ...prev,
        status: 'uploading',
        progress: 25,
        errorCode: undefined,
        storageFull: null,
        errorDetail: null,
      }))

      try {
        const presignRes = await fetch(MERCHANT_ASSETS_ENDPOINT, {
          method: 'POST',
          mode: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileName: entry.fileName,
            mimeType: entry.mimeType,
            sizeBytes: entry.sizeBytes,
            fingerprint: entry.fingerprint,
            folderName: entry.folderName,
            provenanceTag: entry.provenanceTag,
          }),
        })
        if (!isMountedRef.current) return

        const payload = await presignRes.json().catch(() => null)
        if (!isMountedRef.current) return

        const classification = classifyPresignUploadResponse(presignRes.status, payload, {
          fileName: entry.fileName,
          mimeType: entry.mimeType,
          mediaKind: entry.mediaKind,
          sizeBytes: entry.sizeBytes,
          fingerprint: entry.fingerprint,
          folderName: entry.folderName,
          provenanceTag: entry.provenanceTag,
          nowIso: currentTimestampIso(),
        })

        if (classification.kind === 'storage_unconnected') {
          setStorageConnection('unconnected')
          updateQueueEntry(entry.queueId, (prev) => ({
            ...prev,
            status: 'pending_storage',
            progress: 0,
            errorCode: undefined,
            storageFull: null,
            errorDetail: null,
          }))
          return
        }

        if (classification.kind === 'duplicate') {
          const fallbackMatch =
            classification.matchedAsset ??
            findDuplicateCatalogAsset({ fileName: entry.fileName, sizeBytes: entry.sizeBytes, fingerprint: entry.fingerprint }, catalogAssetsRef.current)
          if (classification.matchedAsset) {
            registerCatalogAsset(classification.matchedAsset)
          }
          updateQueueEntry(entry.queueId, (prev) => ({
            ...prev,
            status: 'duplicate',
            progress: 0,
            matchedAsset: fallbackMatch,
          }))
          return
        }

        if (classification.kind === 'unauthorized' || classification.kind === 'forbidden') {
          updateQueueEntry(entry.queueId, (prev) => ({
            ...prev,
            status: 'failed',
            progress: 0,
            errorCode: classification.kind === 'unauthorized' ? 'UNAUTHORIZED' : 'FORBIDDEN',
            errorDetail: null,
          }))
          return
        }

        if (classification.kind === 'failed') {
          updateQueueEntry(entry.queueId, (prev) => ({
            ...prev,
            status: 'failed',
            progress: 0,
            errorCode: 'TRANSFER_FAILED',
            errorDetail: classification.errorDetail,
          }))
          return
        }

        let stored = classification.asset
        if (classification.uploadUrl) {
          updateQueueEntry(entry.queueId, (prev) => ({
            ...prev,
            status: 'uploading',
            progress: 65,
          }))

          const putResponse = await fetch(classification.uploadUrl, {
            method: classification.uploadMethod,
            headers: {
              'Content-Type': entry.mimeType,
              ...classification.uploadHeaders,
            },
            body: entry.file,
          })
          if (!isMountedRef.current) return

          if (!putResponse.ok) {
            const refused = (await putResponse.json().catch(() => null)) as { reason?: unknown } | null
            updateQueueEntry(entry.queueId, (prev) => ({
              ...prev,
              status: 'failed',
              progress: 0,
              errorCode: refused?.reason === 'virus_found' ? 'VIRUS_FOUND' : 'TRANSFER_FAILED',
              errorDetail: null,
              storageFull: storageFullFrom(refused),
            }))
            return
          }
          // location data is removed on the server, so the stored file may have another digest than the one chosen
          const saved = (await putResponse.json().catch(() => null)) as { storedSha256?: string } | null
          if (saved?.storedSha256) stored = { ...stored, fingerprint: `sha256-${saved.storedSha256}` }
        }

        setStorageConnection('connected')
        registerCatalogAsset(stored)
        updateQueueEntry(entry.queueId, (prev) => ({
          ...prev,
          status: 'uploaded',
          progress: 100,
          uploadedAssetRef: stored.assetRef,
          errorCode: undefined,
          storageFull: null,
          errorDetail: null,
        }))
      } catch {
        if (!isMountedRef.current) return
        updateQueueEntry(entry.queueId, (prev) => ({
          ...prev,
          status: 'failed',
          progress: 0,
          errorCode: 'TRANSFER_FAILED',
          errorDetail: null,
        }))
      }
    },
    [currentTimestampIso, registerCatalogAsset, updateQueueEntry],
  )

  const handleFilesSelected = useCallback(
    async (fileList: FileList | readonly File[]) => {
      const files = Array.from(fileList)
      if (files.length === 0 || !isMountedRef.current) return
      setStatusFeedback(null)

      const chosenFolder = targetFolder.trim() ? targetFolder.trim() : null
      const chosenProvenance = defaultProvenance

      for (const file of files) {
        if (!isMountedRef.current) return
        queueSeqRef.current += 1
        const queueId = `Q-${String(queueSeqRef.current).padStart(4, '0')}`
        const preflight = validateUploadCandidateFile(file, maxFileSizeBytes)

        if (!preflight.ok) {
          const rejectedEntry: UploadQueueEntry = {
            queueId,
            file,
            fileName: file.name,
            mimeType: file.type || 'application/octet-stream',
            mediaKind: 'IMAGE',
            sizeBytes: Number.isFinite(file.size) && file.size > 0 ? file.size : 0,
            fingerprint: '',
            folderName: chosenFolder,
            provenanceTag: chosenProvenance,
            status: 'rejected',
            progress: 0,
            errorCode: preflight.errorCode,
          }
          setQueue((prev) => {
            const next = [rejectedEntry, ...prev]
            queueRef.current = next
            return next
          })
          continue
        }

        const fingerprint = await computeContentFingerprint(file)
        if (!isMountedRef.current) return

        const existingMatch = findDuplicateCatalogAsset({ fileName: file.name, sizeBytes: file.size, fingerprint }, catalogAssetsRef.current)

        if (existingMatch) {
          const duplicateEntry: UploadQueueEntry = {
            queueId,
            file,
            fileName: file.name,
            mimeType: preflight.normalizedMime,
            mediaKind: preflight.mediaKind,
            sizeBytes: file.size,
            fingerprint,
            folderName: chosenFolder,
            provenanceTag: chosenProvenance,
            status: 'duplicate',
            progress: 0,
            matchedAsset: existingMatch,
          }
          setQueue((prev) => {
            const next = [duplicateEntry, ...prev]
            queueRef.current = next
            return next
          })
          continue
        }

        const activeEntry: UploadQueueEntry = {
          queueId,
          file,
          fileName: file.name,
          mimeType: preflight.normalizedMime,
          mediaKind: preflight.mediaKind,
          sizeBytes: file.size,
          fingerprint,
          folderName: chosenFolder,
          provenanceTag: chosenProvenance,
          status: 'uploading',
          progress: 25,
        }
        setQueue((prev) => {
          const next = [activeEntry, ...prev]
          queueRef.current = next
          return next
        })

        await executePresignedTransfer(activeEntry)
      }
    },
    [defaultProvenance, executePresignedTransfer, maxFileSizeBytes, targetFolder],
  )

  const handleReuseOriginal = useCallback(
    (entry: UploadQueueEntry) => {
      const target =
        entry.matchedAsset ??
        findDuplicateCatalogAsset({ fileName: entry.fileName, sizeBytes: entry.sizeBytes, fingerprint: entry.fingerprint }, catalogAssetsRef.current)
      updateQueueEntry(entry.queueId, (prev) => ({
        ...prev,
        status: 'reused',
        matchedAsset: target ?? prev.matchedAsset,
      }))
      if (target) {
        setHighlightedAssetRef(target.assetRef)
        if (activeFolderFilter !== FOLDER_FILTER_ALL && activeFolderFilter !== (target.folderName ?? FOLDER_FILTER_UNCATEGORIZED)) {
          setActiveFolderFilter(FOLDER_FILTER_ALL)
        }
        setStatusFeedback(copy.queue.reusedReceipt.replace('{name}', target.fileName))
      }
    },
    [activeFolderFilter, copy.queue.reusedReceipt, updateQueueEntry],
  )

  const handleRetrySingleItem = useCallback(
    async (entry: UploadQueueEntry) => {
      const duplicateNow = findDuplicateCatalogAsset(
        { fileName: entry.fileName, sizeBytes: entry.sizeBytes, fingerprint: entry.fingerprint },
        catalogAssetsRef.current,
      )
      if (duplicateNow) {
        updateQueueEntry(entry.queueId, (prev) => ({
          ...prev,
          status: 'duplicate',
          progress: 0,
          matchedAsset: duplicateNow,
          errorCode: undefined,
          storageFull: null,
          errorDetail: null,
        }))
        return
      }
      await executePresignedTransfer(entry)
    },
    [executePresignedTransfer, updateQueueEntry],
  )

  const handleRetryAllRecoverable = useCallback(async () => {
    const candidates = queueRef.current.filter((item) => item.status === 'failed' || item.status === 'pending_storage')
    for (const candidate of candidates) {
      await handleRetrySingleItem(candidate)
    }
  }, [handleRetrySingleItem])

  const handleRecheckStorageAndResume = useCallback(async () => {
    const conn = await syncCatalog()
    if (conn === 'connected') {
      const pendingItems = queueRef.current.filter((item) => item.status === 'pending_storage')
      for (const pending of pendingItems) {
        await handleRetrySingleItem(pending)
      }
    }
  }, [handleRetrySingleItem, syncCatalog])

  const handleClearFinishedQueue = useCallback(() => {
    setQueue((prev) => {
      const next = prev.filter((item) => item.status !== 'uploaded' && item.status !== 'reused')
      queueRef.current = next
      return next
    })
  }, [])

  const existingFolderNames = useMemo(() => folders.map((f) => f.name), [folders])

  const handleCreateFolderSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      const check = validateFolderName(folderNameInput, existingFolderNames)
      if (!check.ok) {
        setFolderTouched(true)
        setFolderSubmitErrorCode(check.errorCode)
        setFolderSavedReceipt(null)
        folderInputRef.current?.focus()
        return
      }

      const newRecord: AssetFolderRecord = {
        folderRef: toSafeEntityRef(check.normalizedName, 'FLD'),
        name: check.normalizedName,
        createdAt: currentTimestampIso(),
      }
      localCreatedFoldersRef.current = [...localCreatedFoldersRef.current, newRecord]
      appendFolders([newRecord])
      setTargetFolder(check.normalizedName)
      setFolderNameInput('')
      setFolderTouched(false)
      setFolderSubmitErrorCode(null)
      setFolderSavedReceipt(copy.folders.savedReceipt.replace('{name}', check.normalizedName))
    },
    [appendFolders, copy.folders.savedReceipt, currentTimestampIso, existingFolderNames, folderNameInput],
  )

  const handleAssignAssetFolder = useCallback(
    (assetRef: string, nextFolderName: string | null) => {
      let movedFileName = ''
      const fingerprint = catalogAssetsRef.current.find((item) => item.assetRef === assetRef)?.fingerprint ?? ''
      // 已存进云端的素材，分组也要存下来；失败时说明
      if (fingerprint.startsWith('sha256-')) {
        void fetch(MERCHANT_ASSETS_ENDPOINT, {
          method: 'PATCH',
          mode: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fingerprint, folderName: nextFolderName }),
        })
          .catch(() => null)
          .then((response) => {
            if (!response?.ok && isMountedRef.current) setStatusFeedback(copy.folders.moveFailed)
          })
      }
      setCatalogAssets((prev) => {
        const next = prev.map((item) => {
          if (item.assetRef !== assetRef) return item
          movedFileName = item.fileName
          return { ...item, folderName: nextFolderName }
        })
        catalogAssetsRef.current = next
        return next
      })
      if (movedFileName) {
        setStatusFeedback(copy.folders.movedReceipt.replace('{name}', movedFileName).replace('{folder}', nextFolderName ?? copy.folders.filterUncategorized))
      }
    },
    [copy.folders.filterUncategorized, copy.folders.moveFailed, copy.folders.movedReceipt],
  )

  const visibleCatalogAssets = useMemo(() => filterAssetsByFolder(catalogAssets, activeFolderFilter), [activeFolderFilter, catalogAssets])

  const activeDetailAsset = useMemo(
    () => (detailAssetRef ? (catalogAssets.find((item) => item.assetRef === detailAssetRef) ?? null) : null),
    [catalogAssets, detailAssetRef],
  )

  const hasRecoverableQueueItems = queue.some((item) => item.status === 'failed' || item.status === 'pending_storage')
  const hasFinishedQueueItems = queue.some((item) => item.status === 'uploaded' || item.status === 'reused')
  const showFolderError = folderSubmitErrorCode !== null
  const folderErrorMessage = folderSubmitErrorCode ? copy.folders.errors[folderSubmitErrorCode] : null

  return (
    <div data-asset-upload-workbench="" className="min-w-0 space-y-6">
      {storageConnection === 'unconnected' ? (
        <section
          role="alert"
          data-storage-connection="unconnected"
          className="space-y-3 rounded-[var(--radius-card)] border border-warn/35 bg-warn-soft p-4 text-ink shadow-[var(--shadow-card)] sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex rounded-[var(--radius-pill)] border border-warn/30 bg-surface px-2.5 py-0.5 text-xs font-semibold text-warn">
                {copy.storageUnconnected.badge}
              </span>
              <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.storageUnconnected.title}</h2>
            </div>
            <Button type="button" variant="outline" data-action="recheck-storage" onClick={() => void handleRecheckStorageAndResume()} className="min-h-11">
              {copy.storageUnconnected.recheckAction}
            </Button>
          </div>
          <p className="type-body text-ink [overflow-wrap:anywhere]">{copy.storageUnconnected.body}</p>
        </section>
      ) : null}

      {catalogSyncState === 'unauthorized' ? (
        <div
          role="alert"
          data-catalog-load-state="unauthorized"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/35 bg-danger-soft p-4 text-ink"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="type-body-strong text-danger">{copy.catalogLoad.unauthorizedTitle}</p>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.catalogLoad.unauthorizedBody}</p>
          </div>
          <Button asChild className="min-h-11">
            <Link href="/login">{copy.catalogLoad.signInAction}</Link>
          </Button>
        </div>
      ) : catalogSyncState === 'forbidden' ? (
        <div
          role="alert"
          data-catalog-load-state="forbidden"
          className="space-y-1 rounded-[var(--radius-card)] border border-danger/35 bg-danger-soft p-4 text-ink"
        >
          <p className="type-body-strong text-danger">{copy.catalogLoad.forbiddenTitle}</p>
          <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.catalogLoad.forbiddenBody}</p>
        </div>
      ) : catalogSyncState === 'error' ? (
        <div
          role="alert"
          data-catalog-load-state="error"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-card)] border border-danger/35 bg-danger-soft p-4 text-ink"
        >
          <div className="min-w-0 flex-1 space-y-1">
            <p className="type-body-strong text-danger">{copy.catalogLoad.errorTitle}</p>
            <p className="type-caption text-ink [overflow-wrap:anywhere]">{copy.catalogLoad.errorBody}</p>
          </div>
          <Button type="button" variant="outline" data-action="retry-catalog" onClick={() => void syncCatalog()} className="min-h-11">
            {copy.catalogLoad.retryAction}
          </Button>
        </div>
      ) : null}

      {statusFeedback ? (
        <p
          role="status"
          aria-live="polite"
          data-workbench-status-feedback=""
          className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok [overflow-wrap:anywhere]"
        >
          {statusFeedback}
        </p>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.intake.sectionTitle}</h2>
              <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.intake.sectionSubtitle}</p>
            </div>
            <span className="inline-flex shrink-0 rounded-[var(--radius-pill)] border border-line bg-canvas px-2.5 py-1 font-mono text-xs text-ink-muted">
              {safeContext.workspaceRef}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <label htmlFor={targetFolderSelectId} className="block text-xs font-medium text-ink">
                {copy.intake.targetFolderLabel}
              </label>
              <select
                id={targetFolderSelectId}
                name="targetFolder"
                data-upload-target-folder=""
                value={targetFolder}
                onChange={(event) => setTargetFolder(event.target.value)}
                className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand"
              >
                <option value="">{copy.intake.uncategorizedOption}</option>
                {folders.map((folder) => (
                  <option key={folder.folderRef} value={folder.name}>
                    {folder.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 space-y-1.5">
              <label htmlFor={provenanceSelectId} className="block text-xs font-medium text-ink">
                {copy.intake.provenanceLabel}
              </label>
              <select
                id={provenanceSelectId}
                name="provenanceTag"
                data-upload-provenance-select=""
                value={defaultProvenance}
                onChange={(event) => setDefaultProvenance(event.target.value as AssetProvenanceTag)}
                className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink hover:border-line-strong focus-visible:border-brand"
              >
                {ASSET_PROVENANCE_TAGS.map((tag) => (
                  <option key={tag} value={tag}>
                    {copy.provenance.labels[tag]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <UploadDropzone
            title={copy.intake.dropzoneTitle}
            hint={copy.intake.dropzoneHint}
            inputLabel={copy.intake.dropzoneInputAria}
            accept=".jpg,.jpeg,.png,.webp,.pdf,.mp4,image/jpeg,image/png,image/webp,application/pdf,video/mp4"
            multiple
            onFilesSelected={(fileList) => void handleFilesSelected(fileList)}
          />
        </section>

        <section className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5">
          <div className="space-y-1">
            <h2 id={folderFormHeadingId} className="type-h3 text-ink [overflow-wrap:anywhere]">
              {copy.folders.sectionTitle}
            </h2>
            <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.folders.sectionSubtitle}</p>
          </div>

          <form noValidate aria-labelledby={folderFormHeadingId} data-folder-create-form="" onSubmit={handleCreateFolderSubmit} className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor={folderInputId} className="block text-xs font-medium text-ink">
                {copy.folders.inputLabel}
              </label>
              <span id={folderHintId} className="block text-xs text-ink-muted [overflow-wrap:anywhere]">
                {copy.folders.inputHint}
              </span>
              <input
                ref={folderInputRef}
                id={folderInputId}
                name="folderName"
                type="text"
                data-folder-name-input=""
                maxLength={48}
                value={folderNameInput}
                placeholder={copy.folders.inputPlaceholder}
                aria-invalid={showFolderError ? 'true' : 'false'}
                aria-describedby={showFolderError ? `${folderHintId} ${folderErrorId}` : folderHintId}
                onChange={(event) => {
                  const nextVal = event.target.value
                  setFolderNameInput(nextVal)
                  if (folderSubmitErrorCode) {
                    setFolderSubmitErrorCode(null)
                  }
                }}
                onBlur={() => {
                  if (folderNameInput.length > 0) {
                    setFolderTouched(true)
                    const check = validateFolderName(folderNameInput, existingFolderNames)
                    if (!check.ok) {
                      setFolderSubmitErrorCode(check.errorCode)
                    }
                  } else if (folderTouched) {
                    setFolderSubmitErrorCode(null)
                  }
                }}
                className={cn(
                  'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border bg-surface px-3 py-2 text-sm text-ink placeholder:text-ink-subtle hover:border-line-strong focus-visible:border-brand',
                  showFolderError ? 'border-danger' : 'border-line',
                )}
              />
              {showFolderError && folderErrorMessage ? (
                <p id={folderErrorId} role="alert" data-folder-error="" className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
                  {folderErrorMessage}
                </p>
              ) : null}
            </div>

            <Button type="submit" data-action="save-folder" className="min-h-11 w-full">
              {copy.folders.saveAction}
            </Button>
          </form>

          {folderSavedReceipt ? (
            <p
              role="status"
              aria-live="polite"
              data-folder-saved-receipt=""
              className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3.5 py-2.5 text-xs font-medium text-ok [overflow-wrap:anywhere]"
            >
              {folderSavedReceipt}
            </p>
          ) : null}
        </section>
      </div>

      <section
        data-upload-queue-section=""
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.queue.sectionTitle}</h2>
          <div className="flex flex-wrap items-center gap-2">
            {hasRecoverableQueueItems ? (
              <Button type="button" variant="outline" data-action="retry-all-failed" onClick={() => void handleRetryAllRecoverable()} className="min-h-11">
                {copy.queue.retryAllFailedAction}
              </Button>
            ) : null}
            {hasFinishedQueueItems ? (
              <Button type="button" variant="outline" data-action="clear-finished-queue" onClick={handleClearFinishedQueue} className="min-h-11">
                {copy.queue.clearFinishedAction}
              </Button>
            ) : null}
          </div>
        </div>

        {queue.length === 0 ? (
          <p className="rounded-[var(--radius-control)] border border-dashed border-line bg-canvas px-4 py-5 text-center text-xs text-ink-muted [overflow-wrap:anywhere]">
            {copy.queue.emptyHint}
          </p>
        ) : (
          <ul data-upload-queue-list="" className="min-w-0 space-y-3">
            {queue.map((entry) => {
              const matched = entry.matchedAsset
              const errMsg = entry.storageFull ? storageFullText(locale, entry.storageFull) : entry.errorCode ? copy.queue.errors[entry.errorCode] : null
              return (
                <li
                  key={entry.queueId}
                  data-queue-item={entry.queueId}
                  data-queue-status={entry.status}
                  className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-canvas p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="type-body-strong text-ink [overflow-wrap:anywhere]">{entry.fileName}</p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                        <span className="tabular-nums">{formatAssetByteSize(entry.sizeBytes)}</span>
                        <span>·</span>
                        <span>
                          {copy.queue.folderBadgePrefix}
                          {entry.folderName ?? copy.folders.filterUncategorized}
                        </span>
                        <span>·</span>
                        <span>{copy.provenance.labels[entry.provenanceTag]}</span>
                      </div>
                    </div>

                    <span
                      data-queue-status-badge={entry.status}
                      className={cn(
                        'inline-flex shrink-0 rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium',
                        QUEUE_STATUS_BADGE_CLASS[entry.status],
                      )}
                    >
                      {copy.queue.statusBadges[entry.status]}
                    </span>
                  </div>

                  {entry.status === 'uploading' ? (
                    <Progress state="active" value={entry.progress} label={copy.queue.progressUploading} />
                  ) : entry.status === 'uploaded' ? (
                    <Progress state="complete" value={100} label={copy.queue.progressUploaded} />
                  ) : entry.status === 'pending_storage' ? (
                    <Progress state="unavailable" label={copy.queue.progressPendingStorage} hint={copy.queue.progressPendingStorageHint} />
                  ) : null}

                  {entry.status === 'duplicate' ? (
                    <div
                      data-duplicate-match={matched?.assetRef ?? 'matched'}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-brand/30 bg-brand-soft p-3 text-xs text-ink"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="font-medium text-brand [overflow-wrap:anywhere]">{copy.queue.duplicateTitle}</p>
                        {matched ? (
                          <p className="text-ink [overflow-wrap:anywhere]">
                            <span className="font-semibold">{matched.fileName}</span> ({formatAssetByteSize(matched.sizeBytes)}) ·{' '}
                            {copy.queue.duplicateSummaryMeta
                              .replace('{ref}', matched.assetRef)
                              .replace('{folder}', matched.folderName ?? copy.folders.filterUncategorized)
                              .replace('{provenance}', copy.provenance.labels[matched.provenanceTag])}
                          </p>
                        ) : null}
                      </div>
                      <Button
                        type="button"
                        data-action="reuse-original"
                        data-queue-id={entry.queueId}
                        onClick={() => handleReuseOriginal(entry)}
                        className="min-h-11"
                      >
                        {copy.queue.reuseOriginalAction}
                      </Button>
                    </div>
                  ) : null}

                  {entry.status === 'reused' && matched ? (
                    <p
                      role="status"
                      data-reused-asset-ref={matched.assetRef}
                      className="rounded-[var(--radius-control)] border border-ok/30 bg-ok-soft px-3 py-2 text-xs font-medium text-ok [overflow-wrap:anywhere]"
                    >
                      {copy.queue.reusedReceipt.replace('{name}', matched.fileName)}
                    </p>
                  ) : null}

                  {(entry.status === 'failed' || entry.status === 'rejected') && errMsg ? (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-danger/35 bg-danger-soft p-3 text-xs text-ink">
                      <p role="alert" className="min-w-0 flex-1 font-medium text-danger [overflow-wrap:anywhere]">
                        {errMsg}
                        <StorageSupportLink message={errMsg} locale={locale} />
                        {entry.errorDetail ? ` (${entry.errorDetail})` : ''}
                      </p>
                      {entry.status === 'failed' ? (
                        <Button
                          type="button"
                          variant="outline"
                          data-action="retry-item"
                          data-queue-id={entry.queueId}
                          onClick={() => void handleRetrySingleItem(entry)}
                          className="min-h-11"
                        >
                          {copy.queue.retryItemAction}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section
        data-catalog-section=""
        className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
      >
        <div className="space-y-1">
          <h2 className="type-h3 text-ink [overflow-wrap:anywhere]">{copy.catalog.sectionTitle}</h2>
          <p className="type-caption text-ink-muted [overflow-wrap:anywhere]">{copy.catalog.sectionSubtitle}</p>
        </div>

        <div role="toolbar" aria-label={copy.folders.filterToolbarAria} data-folder-filter-bar="" className="flex flex-wrap items-center gap-2">
          {[
            { key: FOLDER_FILTER_ALL, label: copy.folders.filterAll },
            { key: FOLDER_FILTER_UNCATEGORIZED, label: copy.folders.filterUncategorized },
            ...folders.map((folder) => ({ key: folder.name, label: folder.name })),
          ].map((filterOpt) => {
            const active = activeFolderFilter === filterOpt.key
            return (
              <button
                key={filterOpt.key}
                type="button"
                data-folder-filter={filterOpt.key}
                aria-pressed={active}
                onClick={() => setActiveFolderFilter(filterOpt.key)}
                className={cn(
                  'ui-interactive inline-flex min-h-11 max-w-full items-center rounded-[var(--radius-pill)] border px-3.5 py-1.5 text-xs font-medium [overflow-wrap:anywhere]',
                  active ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-canvas text-ink-muted hover:bg-surface-hover hover:text-ink',
                )}
              >
                {filterOpt.label}
              </button>
            )
          })}
        </div>

        {catalogSyncState === 'loading' ? (
          <div data-catalog-load-state="loading" aria-busy="true" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <progress aria-label={copy.catalogLoad.loadingLabel} className="sr-only" />
            <SkeletonCard lines={3} label={copy.catalogLoad.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
            <SkeletonCard lines={3} label={copy.catalogLoad.loadingLabel} className="min-w-0 motion-reduce:animate-none" />
          </div>
        ) : visibleCatalogAssets.length === 0 ? (
          <div data-catalog-empty="" className="rounded-[var(--radius-card)] border border-dashed border-line-strong bg-canvas px-5 py-8 text-center">
            <p className="type-body-strong text-ink [overflow-wrap:anywhere]">
              {catalogAssets.length === 0 ? copy.catalog.emptyAllTitle : copy.catalog.emptyFilteredTitle}
            </p>
            <p className="mx-auto mt-1.5 max-w-md type-caption text-ink-muted [overflow-wrap:anywhere]">
              {catalogAssets.length === 0 ? copy.catalog.emptyAllBody : copy.catalog.emptyFilteredBody}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {visibleCatalogAssets.map((asset) => {
              const isHighlighted = highlightedAssetRef === asset.assetRef
              const dimensions = formatAssetDimensions(asset.widthPx, asset.heightPx)
              const assignId = `assign-folder-${asset.assetRef}`
              return (
                <article
                  key={asset.assetRef}
                  data-catalog-asset={asset.assetRef}
                  data-highlighted={isHighlighted ? 'true' : undefined}
                  className={cn(
                    'flex min-w-0 flex-col justify-between gap-3 rounded-[var(--radius-card)] border p-4',
                    isHighlighted ? 'border-brand bg-brand-soft/35' : 'border-line bg-canvas',
                  )}
                >
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 className="type-body-strong text-ink [overflow-wrap:anywhere]">{asset.fileName}</h3>
                        <p className="mt-0.5 font-mono text-xs text-ink-muted">{asset.assetRef}</p>
                      </div>
                      <span
                        data-provenance-badge={asset.provenanceTag}
                        className={cn(
                          'inline-flex shrink-0 rounded-[var(--radius-pill)] border px-2.5 py-0.5 text-xs font-medium',
                          PROVENANCE_BADGE_CLASS[asset.provenanceTag],
                        )}
                      >
                        {copy.provenance.labels[asset.provenanceTag]}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                      <span>{copy.catalog.mediaKinds[asset.mediaKind]}</span>
                      <span>·</span>
                      <span className="tabular-nums">{formatAssetByteSize(asset.sizeBytes)}</span>
                      {dimensions ? (
                        <>
                          <span>·</span>
                          <span className="tabular-nums">{dimensions}</span>
                        </>
                      ) : null}
                      {asset.persistedToCloud ? (
                        <>
                          <span>·</span>
                          <span className="text-ok">{copy.catalog.cloudStoredBadge}</span>
                        </>
                      ) : null}
                    </div>

                    {isHighlighted ? (
                      <span className="inline-flex rounded-[var(--radius-pill)] bg-brand px-2.5 py-0.5 text-xs font-medium text-on-brand">
                        {copy.catalog.highlightedBadge}
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-2 border-t border-line pt-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1">
                      <label htmlFor={assignId} className="sr-only">
                        {copy.folders.assignSelectAria.replace('{name}', asset.fileName)}
                      </label>
                      <select
                        id={assignId}
                        name={`assignFolder_${asset.assetRef}`}
                        data-assign-folder-select={asset.assetRef}
                        value={asset.folderName ?? ''}
                        onChange={(event) => handleAssignAssetFolder(asset.assetRef, event.target.value || null)}
                        className="ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-xs text-ink hover:border-line-strong focus-visible:border-brand"
                      >
                        <option value="">{copy.folders.filterUncategorized}</option>
                        {folders.map((folder) => (
                          <option key={folder.folderRef} value={folder.name}>
                            {folder.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <Button
                      ref={(node) => {
                        detailTriggerRefs.current[asset.assetRef] = node
                      }}
                      type="button"
                      variant="outline"
                      data-action="open-asset-detail"
                      data-asset-ref={asset.assetRef}
                      onClick={() => {
                        lastDetailTriggerRef.current = detailTriggerRefs.current[asset.assetRef] ?? null
                        setDetailAssetRef(asset.assetRef)
                      }}
                      className="min-h-11 w-full sm:w-auto"
                    >
                      {copy.catalog.inspectDetailAction}
                    </Button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </section>

      <AssetDetailDrawer
        open={activeDetailAsset !== null}
        onOpenChange={(open) => {
          if (!open) setDetailAssetRef(null)
        }}
        asset={activeDetailAsset}
        folders={folders}
        copy={copy}
        locale={uiLocale}
        onChangeFolder={handleAssignAssetFolder}
        onReturnFocus={() => {
          lastDetailTriggerRef.current?.focus()
        }}
      />
    </div>
  )
}
