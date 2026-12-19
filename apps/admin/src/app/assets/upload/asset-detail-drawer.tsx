'use client'

import { Dialog as DialogPrimitive } from 'radix-ui'
import { useId } from 'react'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import { cn } from '@/lib/utils'
import {
  type AssetFolderRecord,
  type AssetProvenanceTag,
  type AssetUploadMessages,
  type CatalogAssetRecord,
  formatAssetByteSize,
  formatAssetDimensions,
  formatFingerprintPreview,
  isRealProductEligibleProvenance,
} from './asset-upload-model'

export interface AssetDetailDrawerProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly asset: CatalogAssetRecord | null
  readonly folders: readonly AssetFolderRecord[]
  readonly copy: AssetUploadMessages
  readonly locale: 'zh-CN' | 'en'
  readonly onChangeFolder: (assetRef: string, nextFolderName: string | null) => void
  readonly onReturnFocus?: () => void
}

const PROVENANCE_TONE_CLASS: Record<AssetProvenanceTag, string> = {
  FACTORY_SHOOT: 'border-ok/30 bg-ok-soft text-ok',
  CERT_SCAN: 'border-brand/30 bg-brand-soft text-brand',
  RENDER_3D: 'border-line-strong bg-surface-muted text-ink',
  AI_COMPOSITE: 'border-warn/35 bg-warn-soft text-warn',
  UNVERIFIED: 'border-line-strong bg-canvas text-ink-muted',
}

function formatUpdatedTime(iso: string, locale: 'zh-CN' | 'en'): string {
  if (!iso) return '—'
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

export function AssetDetailDrawer({ open, onOpenChange, asset, folders, copy, locale, onChangeFolder, onReturnFocus }: AssetDetailDrawerProps) {
  const folderSelectId = useId()

  const realEligible = asset ? isRealProductEligibleProvenance(asset.provenanceTag) : false
  const dimensionsText = asset ? (formatAssetDimensions(asset.widthPx, asset.heightPx) ?? copy.detail.fields.dimensionsUnavailable) : ''
  const digestText = asset ? (formatFingerprintPreview(asset.fingerprint) ?? copy.detail.fields.fingerprintUnavailable) : ''

  return (
    <DialogPrimitive.Root open={open && asset !== null} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="asset-detail-overlay"
          className="fixed inset-0 z-50 bg-scrim motion-safe:data-[state=closed]:animate-[adm-fade-out_var(--motion-overlay-exit)_var(--motion-ease-exit)] motion-safe:data-[state=open]:animate-[adm-fade-in_var(--motion-overlay-enter)_var(--motion-ease-enter)]"
        />
        <DialogPrimitive.Content
          data-asset-detail-drawer=""
          onCloseAutoFocus={(event) => {
            if (onReturnFocus) {
              event.preventDefault()
              onReturnFocus()
            }
          }}
          className={cn(
            'fixed inset-y-0 right-0 z-50 flex h-full w-full flex-col border-l border-line bg-surface p-0 text-ink shadow-[var(--shadow-floating)] sm:max-w-lg',
            'max-sm:inset-x-0 max-sm:bottom-0 max-sm:top-auto max-sm:h-auto max-sm:max-h-[88dvh] max-sm:rounded-t-[var(--radius-card)] max-sm:border-l-0 max-sm:border-t',
            'motion-safe:data-[state=closed]:animate-[adm-slide-out-right_var(--motion-overlay-exit)_var(--motion-ease-exit)] motion-safe:data-[state=open]:animate-[adm-slide-in-right_var(--motion-overlay-enter)_var(--motion-ease-enter)]',
          )}
        >
          {asset ? (
            <>
              <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
                <div className="min-w-0 space-y-1">
                  <DialogPrimitive.Title className="type-h2 text-ink [overflow-wrap:anywhere]">{copy.detail.drawerTitle}</DialogPrimitive.Title>
                  <DialogPrimitive.Description className="type-body text-ink-muted [overflow-wrap:anywhere]">
                    {copy.detail.drawerSubtitle}
                  </DialogPrimitive.Description>
                </div>
                <DialogPrimitive.Close
                  type="button"
                  data-action="close-asset-detail"
                  aria-label={copy.detail.closeAria}
                  className="ui-interactive inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[var(--radius-control)] border border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink"
                >
                  <Icon name="x" size={18} />
                </DialogPrimitive.Close>
              </div>

              <div className="min-w-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
                <section
                  data-detail-provenance={asset.provenanceTag}
                  className={cn('space-y-2 rounded-[var(--radius-card)] border p-4', PROVENANCE_TONE_CLASS[asset.provenanceTag])}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="type-caption font-medium text-ink-muted">{copy.detail.provenanceHeading}</span>
                    <span
                      data-detail-provenance-badge={asset.provenanceTag}
                      className="inline-flex rounded-[var(--radius-pill)] border border-current/25 bg-surface px-2.5 py-0.5 text-xs font-semibold text-current"
                    >
                      {copy.provenance.labels[asset.provenanceTag]}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-ink [overflow-wrap:anywhere]">{copy.provenance.descriptions[asset.provenanceTag]}</p>
                  <p className={cn('text-xs font-medium [overflow-wrap:anywhere]', realEligible ? 'text-ok' : 'text-warn')}>
                    {realEligible ? copy.provenance.realSlotEligible : copy.provenance.realSlotRestricted}
                  </p>
                </section>

                <div className="space-y-2">
                  <DataRow label={copy.detail.fields.assetRef} value={<span className="font-mono">{asset.assetRef}</span>} />
                  <DataRow label={copy.detail.fields.fileName} value={asset.fileName} />
                  <DataRow label={copy.detail.fields.mediaType} value={`${copy.catalog.mediaKinds[asset.mediaKind]} · ${asset.mimeType}`} />
                  <DataRow label={copy.detail.fields.dimensions} value={dimensionsText} />
                  <DataRow label={copy.detail.fields.fileSize} value={formatAssetByteSize(asset.sizeBytes)} />
                  <DataRow label={copy.detail.fields.folder} value={asset.folderName ?? copy.folders.filterUncategorized} />
                  <DataRow label={copy.detail.fields.fingerprint} value={<span className="font-mono">{digestText}</span>} />
                  <DataRow label={copy.detail.fields.updatedAt} value={formatUpdatedTime(asset.updatedAt, locale)} />
                  <DataRow
                    label={copy.detail.fields.storageStatus}
                    value={asset.persistedToCloud ? copy.detail.fields.storageCloud : copy.detail.fields.storageLocalOnly}
                  />
                </div>

                <div className="space-y-1.5 rounded-[var(--radius-card)] border border-line bg-surface p-4">
                  <label htmlFor={folderSelectId} className="block text-sm font-medium text-ink">
                    {copy.detail.folderEditLabel}
                  </label>
                  <select
                    id={folderSelectId}
                    name="detailFolder"
                    data-detail-folder-select=""
                    value={asset.folderName ?? ''}
                    onChange={(event) => onChangeFolder(asset.assetRef, event.target.value || null)}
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
              </div>

              <div className="flex items-center justify-end border-t border-line bg-canvas px-5 py-3.5">
                <Button
                  type="button"
                  variant="outline"
                  data-action="close-asset-detail-footer"
                  onClick={() => onOpenChange(false)}
                  className="min-h-11 w-full sm:w-auto"
                >
                  {copy.detail.closeAction}
                </Button>
              </div>
            </>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
