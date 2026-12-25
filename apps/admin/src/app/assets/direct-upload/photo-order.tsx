'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import type zhMessages from './messages.zh-CN.json'

const MAX_PHOTOS = 6

interface Link {
  readonly assetId: string
  readonly variantId: string | null
  readonly role: string
  readonly confirmed: boolean
}

/** 产品已确认的照片，主图在前、其余按保存的顺序（接口本身按 sort_order 返回） */
async function fetchPhotoIds(productId: string): Promise<string[]> {
  const links: Link[] = []
  let after: string | null = null
  do {
    const res: Response = await fetch(`/api/merchant/products/${productId}/assets${after ? `?after=${after}` : ''}`, { cache: 'no-store' })
    if (!res.ok) throw new Error('load failed')
    const body = (await res.json()) as { items: Link[]; nextCursor: string | null }
    links.push(...body.items)
    after = body.nextCursor
  } while (after)
  const own = links.filter((l) => l.variantId === null && l.confirmed)
  return [...own.filter((l) => l.role === 'MAIN'), ...own.filter((l) => l.role === 'GALLERY')].map((l) => l.assetId)
}

/** 产品页照片的顺序：第一张是主图。上移、下移、移除都立即保存。 */
export function PhotoOrder(props: { readonly copy: typeof zhMessages; readonly productId: string; readonly assetId: string; readonly onSaved: () => void }) {
  const { copy, productId, assetId } = props
  const text = copy.slotGuard.photos
  const [ids, setIds] = useState<readonly string[] | null>(null)
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'failed'>('idle')

  const load = useCallback(() => {
    fetchPhotoIds(productId)
      .then(setIds)
      .catch(() => setState('failed'))
  }, [productId])
  useEffect(load, [load])

  async function save(next: readonly string[]) {
    setState('busy')
    const res = await fetch(`/api/merchant/products/${productId}/basic`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ photoAssetIds: next }),
    }).catch(() => null)
    setState(res?.ok ? 'saved' : 'failed')
    if (!res?.ok) return
    setIds(next)
    props.onSaved()
  }

  if (ids === null) return state === 'failed' ? <p className="text-danger">{text.failed}</p> : null

  const move = (index: number, step: -1 | 1) => {
    const next = [...ids]
    next.splice(index + step, 0, ...next.splice(index, 1))
    void save(next)
  }
  const busy = state === 'busy'

  return (
    <div data-photo-order="" className="space-y-2">
      <p className="font-medium text-ink">{text.title}</p>
      <p className="text-ink-muted">{text.hint}</p>
      <ol className="space-y-2">
        {ids.map((id, index) => {
          const position = String(index + 1)
          return (
            <li key={id} data-photo={id} className="flex flex-wrap items-center gap-2">
              {/* biome-ignore lint/performance/noImgElement: 素材内容接口需要会话，不走 next/image */}
              <img
                src={`/api/merchant/assets/${id.replaceAll('-', '')}/content`}
                alt={text.photoAlt.replace('{n}', position)}
                width={64}
                height={64}
                className="h-16 w-16 rounded-[var(--radius-control)] border border-line object-cover"
              />
              <span className="min-w-12 tabular-nums">{index === 0 ? text.main : position}</span>
              <Button
                type="button"
                variant="outline"
                data-photo-up=""
                aria-label={text.upLabel.replace('{n}', position)}
                disabled={busy || index === 0}
                onClick={() => move(index, -1)}
                className="min-h-11"
              >
                {text.up}
              </Button>
              <Button
                type="button"
                variant="outline"
                data-photo-down=""
                aria-label={text.downLabel.replace('{n}', position)}
                disabled={busy || index === ids.length - 1}
                onClick={() => move(index, 1)}
                className="min-h-11"
              >
                {text.down}
              </Button>
              <Button
                type="button"
                variant="outline"
                data-photo-remove=""
                aria-label={text.removeLabel.replace('{n}', position)}
                disabled={busy}
                onClick={() => void save(ids.filter((other) => other !== id))}
                className="min-h-11"
              >
                {text.remove}
              </Button>
            </li>
          )
        })}
      </ol>
      {!ids.includes(assetId) && ids.length < MAX_PHOTOS ? (
        <Button type="button" variant="outline" data-photo-add="" disabled={busy} onClick={() => void save([...ids, assetId])} className="min-h-11">
          {text.add}
        </Button>
      ) : null}
      <p role="status" className={state === 'failed' ? 'text-danger' : 'text-ok'}>
        {state === 'saved' ? text.saved : state === 'failed' ? text.failed : ''}
      </p>
    </div>
  )
}
