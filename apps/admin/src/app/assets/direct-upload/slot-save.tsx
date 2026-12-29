'use client'

import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import type zhMessages from './messages.zh-CN.json'
import { PhotoOrder } from './photo-order'

export interface SlotProduct {
  readonly id: string
  readonly name: string
  readonly mainAssetId: string | null
}

/** 产品列表接口的行；读不到就当没有产品 */
export async function fetchSlotProducts(): Promise<SlotProduct[]> {
  const res = await fetch('/api/merchant/products', { method: 'GET', cache: 'no-store', headers: { accept: 'application/json' } })
  if (!res.ok) return []
  const body = (await res.json()) as { products?: { id: string; nameZh: string; modelNo: string | null; mainAssetId: string | null }[] }
  return (body.products ?? []).map((p) => ({ id: p.id, name: [p.modelNo, p.nameZh].filter(Boolean).join(' · '), mainAssetId: p.mainAssetId }))
}

/** 把通过来源校验的照片存成某个产品的主图：和产品页用的是同一个保存接口。 */
export function SaveMainPhoto(props: {
  readonly copy: typeof zhMessages
  readonly assetId: string
  readonly fileName: string
  readonly products: readonly SlotProduct[]
  readonly onSaved: () => void
}) {
  const { copy, products } = props
  const id = useId()
  const [productId, setProductId] = useState('')
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'failed' | 'deleted'>('idle')
  const chosen = products.find((p) => p.id === productId)

  async function save() {
    setState('busy')
    const res = await fetch(`/api/merchant/products/${productId}/basic`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mainAssetId: props.assetId }),
    }).catch(() => null)
    const gone = res && !res.ok && ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason === 'picture_deleted'
    setState(res?.ok ? 'saved' : gone ? 'deleted' : 'failed')
    if (res?.ok) props.onSaved()
  }

  if (products.length === 0) return <p className="text-ink-muted">{copy.slotGuard.noProducts}</p>

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block font-medium text-ink">
        {copy.slotGuard.productLabel}
      </label>
      <div className="flex flex-wrap gap-2">
        <select
          id={id}
          name="slotProduct"
          value={productId}
          onChange={(event) => {
            setProductId(event.target.value)
            setState('idle')
          }}
          className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 py-2 text-sm text-ink"
        >
          <option value="">{copy.slotGuard.productPlaceholder}</option>
          {products.map((product) => (
            <option key={product.id} value={product.id}>
              {product.name}
            </option>
          ))}
        </select>
        <Button type="button" variant="outline" data-slot-save="" disabled={!chosen || state === 'busy'} onClick={() => void save()} className="min-h-11">
          {copy.slotGuard.saveMainAction}
        </Button>
      </div>
      {state === 'saved' && chosen ? (
        <p data-slot-saved="" className="font-semibold text-ok">
          {copy.slotGuard.savedMain.replace('{fileName}', props.fileName).replace('{product}', chosen.name)}
        </p>
      ) : null}
      {state === 'deleted' ? <p className="text-danger">{copy.slotGuard.pictureDeleted}</p> : null}
      {state === 'failed' ? <p className="text-danger">{copy.slotGuard.saveFailed}</p> : null}
      {chosen ? (
        <PhotoOrder
          key={chosen.id}
          text={copy.slotGuard.photos}
          productId={chosen.id}
          addIds={[props.assetId]}
          mainId={chosen.mainAssetId}
          onSaved={props.onSaved}
        />
      ) : null}
    </div>
  )
}
