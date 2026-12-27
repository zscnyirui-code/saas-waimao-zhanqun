'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import type messages from './messages.en.json'
import type { ProductHistory, ProductHistoryChange } from './product-content-model'

interface Props {
  readonly locale: EnabledAdminLocale
  readonly productId: string
  readonly history: ProductHistory
  readonly readOnly: boolean
  readonly copy: typeof messages.history
}

/** B4-13：较早版本与现状的差异，以及确认后恢复（服务端生成新版本）。 */
export function ProductVersionHistory({ locale, productId, history, readOnly, copy }: Props) {
  const [target, setTarget] = useState<number | null>(null)
  const label = (change: ProductHistoryChange) => `${copy.fields[change.field]}${change.locale ? ` (${change.locale})` : ''}`

  const restore = async () => {
    const res = await fetch(`/api/merchant/products/${encodeURIComponent(productId)}/revisions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision: target, expectedRevision: history.latest }),
    })
    if (!res.ok) throw new Error(res.status === 409 ? copy.conflict : res.status === 403 ? copy.forbidden : copy.failed)
    // 整页重读，页面上的名称、差异和版本号都以库里为准
    window.location.reload()
  }

  return (
    <section data-version-history="" className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 sm:p-5">
      <h2 className="type-h2 text-ink">{copy.title}</h2>
      <p className="type-caption text-ink-muted">{copy.description}</p>
      {history.earlier.length === 0 ? <p className="text-sm text-ink-muted">{copy.empty}</p> : null}
      <ol className="max-h-[32rem] space-y-2 overflow-y-auto">
        {history.earlier.map((item) => (
          <li key={item.revision} data-revision={item.revision} className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-ink">
                {copy.version} v{item.revision} · <time dateTime={item.savedAtIso}>{`${item.savedAtIso.slice(0, 16).replace('T', ' ')} UTC`}</time>
                {item.restoredFrom === null ? '' : ` · ${copy.restoredFrom} v${item.restoredFrom}`}
              </p>
              {item.changes.length > 0 ? (
                <Button type="button" variant="outline" className="min-h-11" disabled={readOnly} onClick={() => setTarget(item.revision)}>
                  {copy.restore}
                </Button>
              ) : (
                <span className="text-sm text-ink-muted">{copy.same}</span>
              )}
            </div>
            {item.changes.length > 0 ? (
              <dl className="space-y-1 text-sm">
                {item.changes.map((change) => (
                  <div key={`${change.field}-${change.locale}`} className="flex min-w-0 flex-wrap gap-x-2">
                    <dt className="text-ink-muted">{label(change)}</dt>
                    <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">{change.value || copy.blank}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </li>
        ))}
      </ol>
      <ConfirmDialog
        locale={locale}
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null)
        }}
        title={`${copy.dialogTitle} v${target ?? ''}`}
        description={copy.description}
        confirmLabel={copy.confirm}
        cancelLabel={copy.cancel}
        onConfirm={restore}
      />
    </section>
  )
}
