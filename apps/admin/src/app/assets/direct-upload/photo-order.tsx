'use client'

import { type MouseEvent, useCallback, useEffect, useRef, useState } from 'react'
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

/** 产品页照片的顺序：第一张是主图。上移、下移、移除、添加都立即保存。产品抽屉和素材页共用。 */
export function PhotoOrder(props: {
  readonly text: typeof zhMessages.slotGuard.photos
  readonly productId: string
  /** 可以加进来的照片；多于一张时收在折叠列表里 */
  readonly addIds: readonly string[]
  /** 当前主图：别处改了主图就重新读取顺序 */
  readonly mainId: string | null
  readonly unscannedIds?: readonly string[]
  readonly readOnly?: boolean
  readonly onSaved: (ids: readonly string[]) => void
}) {
  const { text, productId, mainId } = props
  const [ids, setIds] = useState<readonly string[] | null>(null)
  const [state, setState] = useState<'idle' | 'busy' | 'saved' | 'failed' | 'deleted'>('idle')
  // 保存后列表重排，键盘焦点要回到按过的按钮；按钮没了就回到面板
  const root = useRef<HTMLDivElement>(null)
  const pressed = useRef<HTMLButtonElement | null>(null)

  // biome-ignore lint/correctness/useExhaustiveDependencies: mainId 变化时重新读取
  const load = useCallback(() => {
    fetchPhotoIds(productId)
      .then(setIds)
      .catch(() => setState('failed'))
  }, [productId, mainId])
  useEffect(load, [load])
  useEffect(() => {
    const button = pressed.current
    if (!button || !ids) return
    pressed.current = null
    if (button.isConnected) button.focus()
    else root.current?.focus()
  }, [ids])

  async function save(next: readonly string[], event: MouseEvent<HTMLButtonElement>) {
    if (state === 'busy') return
    const button = event.currentTarget
    setState('busy')
    const res = await fetch(`/api/merchant/products/${productId}/basic`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ photoAssetIds: next }),
    }).catch(() => null)
    const gone = res && !res.ok && ((await res.json().catch(() => null)) as { reason?: string } | null)?.reason === 'picture_deleted'
    setState(res?.ok ? 'saved' : gone ? 'deleted' : 'failed')
    if (!res?.ok) return
    pressed.current = button
    setIds(next)
    props.onSaved(next)
  }

  if (ids === null) return state === 'failed' ? <p className="text-danger">{text.failed}</p> : null

  const move = (index: number, step: -1 | 1, event: MouseEvent<HTMLButtonElement>) => {
    if (index + step < 0 || index + step >= ids.length) return
    const next = [...ids]
    next.splice(index + step, 0, ...next.splice(index, 1))
    void save(next, event)
  }
  const busy = state === 'busy'
  const addable = ids.length < MAX_PHOTOS ? props.addIds.filter((id) => !ids.includes(id)) : []
  // 不用 disabled：按钮一旦禁用，键盘焦点就丢了
  const buttonClass = 'min-h-11 aria-disabled:opacity-50'
  const thumbnail = (id: string, alt: string) => (
    // biome-ignore lint/performance/noImgElement: 素材内容接口需要会话，不走 next/image
    <img
      src={`/api/merchant/assets/${id.replaceAll('-', '')}/content`}
      alt={alt}
      width={64}
      height={64}
      loading="lazy"
      className="size-16 shrink-0 rounded-[var(--radius-control)] border border-line object-cover"
    />
  )

  return (
    <div ref={root} tabIndex={-1} data-photo-order="" className="min-w-0 space-y-2 text-sm">
      <p className="font-medium text-ink">{text.title}</p>
      <p className="text-ink-muted">{text.hint}</p>
      {/* a new tab: this list also sits inside the product form, whose unsaved fields must survive */}
      <a
        href="/assets/direct-upload"
        target="_blank"
        rel="noopener"
        data-photo-approve-link=""
        className="inline-flex min-h-11 items-center text-brand underline"
      >
        {text.approveLink} {text.approveNewTab}
      </a>
      <ol className="space-y-2">
        {ids.map((id, index) => {
          const position = String(index + 1)
          return (
            <li key={id} data-photo={id} className="flex flex-wrap items-center gap-2">
              {thumbnail(id, text.photoAlt.replace('{n}', position))}
              <span className="min-w-12 tabular-nums">{index === 0 ? text.main : position}</span>
              {props.readOnly ? null : (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    data-photo-up=""
                    aria-label={text.upLabel.replace('{n}', position)}
                    aria-disabled={busy || index === 0}
                    onClick={(e) => move(index, -1, e)}
                    className={buttonClass}
                  >
                    {text.up}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    data-photo-down=""
                    aria-label={text.downLabel.replace('{n}', position)}
                    aria-disabled={busy || index === ids.length - 1}
                    onClick={(e) => move(index, 1, e)}
                    className={buttonClass}
                  >
                    {text.down}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    data-photo-remove=""
                    aria-label={text.removeLabel.replace('{n}', position)}
                    aria-disabled={busy}
                    onClick={(e) =>
                      void save(
                        ids.filter((other) => other !== id),
                        e,
                      )
                    }
                    className={buttonClass}
                  >
                    {text.remove}
                  </Button>
                </>
              )}
              {props.unscannedIds?.includes(id) ? <p className="w-full text-ink-muted">{text.pending}</p> : null}
            </li>
          )
        })}
      </ol>
      {props.readOnly || addable.length === 0 ? null : addable.length === 1 && props.addIds.length === 1 ? (
        <Button
          type="button"
          variant="outline"
          data-photo-add={addable[0]}
          aria-disabled={busy}
          onClick={(e) => void save([...ids, ...addable], e)}
          className={`h-auto ${buttonClass}`}
        >
          {thumbnail(addable[0] as string, '')}
          {text.add}
        </Button>
      ) : (
        <details>
          <summary className="min-h-11 cursor-pointer py-3 font-medium text-brand">{text.addMore}</summary>
          <div className="flex max-h-48 flex-wrap gap-2 overflow-y-auto p-1">
            {addable.map((id, index) => (
              <button
                key={id}
                type="button"
                data-photo-add={id}
                aria-label={text.addNumbered.replace('{n}', String(index + 1))}
                aria-disabled={busy}
                onClick={(e) => void save([...ids, id], e)}
                className="rounded-[var(--radius-control)] focus-visible:outline-2 focus-visible:outline-brand"
              >
                {thumbnail(id, '')}
              </button>
            ))}
          </div>
        </details>
      )}
      <output className={`block ${state === 'failed' || state === 'deleted' ? 'text-danger' : 'text-ok'}`}>
        {state === 'saved' ? text.saved : state === 'failed' ? text.failed : state === 'deleted' ? text.deleted : ''}
      </output>
    </div>
  )
}
