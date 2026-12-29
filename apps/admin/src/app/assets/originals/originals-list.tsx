'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { AssetUse } from '@/server/asset-uses'
import type { MissingEvidenceFact, OriginalFile } from '@/server/source-originals'
import { AssetUsesList, keptForVersions } from '../asset-uses-list'
import { originalUrl } from '../file-urls'
import type en from './messages.en.json'

interface Pending {
  readonly file: OriginalFile
  readonly affected: readonly MissingEvidenceFact[]
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)
const endpoint = (file: OriginalFile) => originalUrl(file.id)

export function OriginalsList({
  copy,
  files,
  canDelete,
  locale = 'zh-CN',
}: {
  copy: typeof en
  files: readonly OriginalFile[]
  canDelete: boolean
  locale?: string
}) {
  const router = useRouter()
  const dialog = useRef<HTMLDialogElement>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [uses, setUses] = useState<readonly AssetUse[]>([])

  async function ask(file: OriginalFile) {
    setError(null)
    setUses([])
    setBusy(true)
    const res = await fetch(endpoint(file), { mode: 'same-origin', cache: 'no-store' }).catch(() => null)
    setBusy(false)
    if (!res?.ok) return setError(res?.status === 403 ? copy.readOnly : copy.failed)
    setPending({ file, affected: ((await res.json()) as { affected: MissingEvidenceFact[] }).affected })
    dialog.current?.showModal()
  }

  async function remove() {
    if (!pending) return
    setBusy(true)
    const res = await fetch(endpoint(pending.file), {
      method: 'DELETE',
      mode: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }).catch(() => null)
    setBusy(false)
    dialog.current?.close()
    if (res?.status === 409) {
      const body = (await res.json().catch(() => null)) as { reason?: string; uses?: AssetUse[] } | null
      setUses(body?.uses ?? [])
      const refused = body?.reason === 'refused_logo_in_use'
      return setError(keptForVersions(body?.uses ?? [], locale) ?? (refused ? copy.refusedLogoInUse : copy.inUse))
    }
    if (!res?.ok) return setError(res?.status === 403 ? copy.readOnly : copy.failed)
    router.refresh()
  }

  return (
    <section className="space-y-3">
      {canDelete ? null : <p className="text-sm text-ink-muted">{copy.readOnly}</p>}
      {error ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
      <AssetUsesList uses={uses} locale={locale} />
      {files.length === 0 ? (
        <p className="text-sm text-ink-muted">{copy.empty}</p>
      ) : (
        <ul className="space-y-2">
          {files.map((file) => (
            <li
              key={file.id}
              data-original={file.fileName}
              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-control)] border border-line bg-surface p-3"
            >
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <p className="text-sm font-semibold text-ink">{file.fileName}</p>
                <p className="text-xs text-ink-muted">
                  {size(file.sizeBytes)} · {copy.uploaded.replace('{date}', file.createdAtIso.slice(0, 10))}
                </p>
              </div>
              {canDelete ? (
                <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => void ask(file)}>
                  {copy.delete}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <dialog
        ref={dialog}
        aria-labelledby="delete-original-title"
        className="m-auto max-h-[85dvh] w-[min(32rem,calc(100vw-2rem))] overflow-y-auto rounded-[var(--radius-card)] border border-line bg-surface p-5 text-ink backdrop:bg-black/40"
      >
        {pending ? (
          <div className="space-y-3 [overflow-wrap:anywhere]">
            <h2 id="delete-original-title" className="type-h2 text-ink">
              {copy.confirmTitle.replace('{name}', pending.file.fileName)}
            </h2>
            <p className="text-sm">{pending.affected.length > 0 ? copy.impact : copy.noImpact}</p>
            <ul data-delete-impact="" className="space-y-2 text-sm">
              {pending.affected.map((fact) => (
                <li key={fact.id}>
                  <p className="font-medium">
                    {fact.product ? copy.product.replace('{name}', fact.product) : copy.company} · {fact.attributeKey}: {fact.value}
                  </p>
                  <p className="text-ink-muted">{fact.pages.length > 0 ? copy.affectedPages.replace('{pages}', fact.pages.join(', ')) : copy.noPages}</p>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" className="min-h-11" onClick={() => dialog.current?.close()}>
                {copy.cancel}
              </Button>
              <Button type="button" className="min-h-11" disabled={busy} onClick={() => void remove()}>
                {copy.confirm}
              </Button>
            </div>
          </div>
        ) : null}
      </dialog>
    </section>
  )
}
