'use client'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { type FormEvent, useState, useTransition } from 'react'
import { Button } from '@/components/ui/button'
import type { OrderRow } from '@/server/order-tracking'
import type en from './messages.en.json'

type Row = OrderRow & { total: string; outstanding: string | null }

const inputClass = 'min-h-11 w-full min-w-0 rounded-[var(--radius-card)] border border-line bg-canvas px-3 text-ink'

export function OrderList({ orders, canWrite, copy }: { orders: Row[]; canWrite: boolean; copy: typeof en }) {
  const router = useRouter()
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [refreshing, startRefresh] = useTransition()

  async function post(quoteId: string, url: string, body: unknown) {
    setBusy(quoteId)
    setFailed(null)
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    if (!res?.ok) setFailed(quoteId)
    startRefresh(() => router.refresh())
    setBusy(null)
  }

  function ship(event: FormEvent<HTMLFormElement>, order: Row) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const carrier = String(form.get('carrier') ?? '').trim()
    void post(order.quoteId, `/api/merchant/orders/${order.orderId}`, {
      action: 'ship',
      trackingNumber: String(form.get('trackingNumber') ?? '').trim(),
      ...(carrier ? { carrier } : {}),
      ...(form.get('acknowledgeUnpaid') ? { acknowledgeUnpaid: true } : {}),
    })
  }

  function cancel(event: FormEvent<HTMLFormElement>, order: Row) {
    event.preventDefault()
    const reason = String(new FormData(event.currentTarget).get('cancelReason') ?? '').trim()
    if (reason) void post(order.quoteId, `/api/merchant/orders/${order.orderId}`, { action: 'cancel', reason })
  }

  if (orders.length === 0) return <p className="type-body text-ink-muted">{copy.empty}</p>

  return (
    <ul className="space-y-4">
      {orders.map((order) => {
        const pending = busy !== null || refreshing
        const beforeShipping = order.status === 'ACCEPTED' || order.status === 'IN_PRODUCTION'
        return (
          <li
            key={order.quoteId}
            data-order-quote={order.quoteNumber}
            className="space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 [overflow-wrap:anywhere]"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="type-h2 text-ink">{order.quoteNumber}</h2>
              <span data-order-status={order.status} className="font-medium text-ink">
                {copy.status[order.status]}
              </span>
            </div>
            <p className="type-body text-ink-muted">
              {order.customer ? `${order.customer} · ` : ''}
              {copy.total} {order.total}
            </p>
            {order.trackingNumber ? (
              <p className="type-body text-ink">
                {copy.tracking}: {order.trackingNumber}
                {order.carrier ? ` · ${order.carrier}` : ''}
              </p>
            ) : null}
            {order.status === 'CANCELLED' ? (
              <p className="type-body text-ink-muted">{copy.cancelledNote}</p>
            ) : order.outstanding ? (
              <p data-balance-due className="type-body font-medium text-ink">
                {(beforeShipping ? copy.balanceDue : copy.balanceDueAfter).replace('{amount}', order.outstanding)}{' '}
                <Link href="/quotes" className="text-brand underline">
                  {copy.viewPayments}
                </Link>
              </p>
            ) : (
              <p className="type-body text-ink-muted">{copy.paid}</p>
            )}
            {canWrite && order.status === 'ACCEPTED' ? (
              <Button className="min-h-11" disabled={pending} onClick={() => void post(order.quoteId, '/api/merchant/orders', { quoteId: order.quoteId })}>
                {busy === order.quoteId ? copy.saving : copy.create}
              </Button>
            ) : null}
            {canWrite && order.status === 'IN_PRODUCTION' ? (
              <form className="space-y-3" onSubmit={(event) => ship(event, order)}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="space-y-1 type-body text-ink">
                    <span>{copy.tracking}</span>
                    <input
                      className={inputClass}
                      name="trackingNumber"
                      required
                      pattern="[A-Za-z0-9][A-Za-z0-9 ._\/\-]{2,63}"
                      title={copy.trackingHint}
                      autoComplete="off"
                    />
                  </label>
                  <label className="space-y-1 type-body text-ink">
                    <span>{copy.carrier}</span>
                    <input className={inputClass} name="carrier" maxLength={100} autoComplete="off" />
                  </label>
                </div>
                {order.outstanding ? (
                  <label className="flex min-h-11 items-center gap-2 type-body text-ink">
                    <input type="checkbox" name="acknowledgeUnpaid" required className="size-5 shrink-0" />
                    <span>{copy.acknowledge}</span>
                  </label>
                ) : null}
                <Button type="submit" className="min-h-11" disabled={pending}>
                  {busy === order.quoteId ? copy.saving : copy.ship}
                </Button>
              </form>
            ) : null}
            {canWrite && order.status === 'IN_PRODUCTION' ? (
              <details>
                <summary className="min-h-11 cursor-pointer py-2.5 type-body text-ink underline">{copy.cancel}</summary>
                <form className="space-y-3" onSubmit={(event) => cancel(event, order)}>
                  <p className="type-body text-ink-muted">{copy.cancelledNote}</p>
                  <label className="block space-y-1 type-body text-ink">
                    <span>{copy.cancelReason}</span>
                    <textarea className={`${inputClass} py-2`} name="cancelReason" rows={2} required maxLength={1000} />
                  </label>
                  <Button type="submit" variant="outline" className="min-h-11" disabled={pending}>
                    {busy === order.quoteId ? copy.saving : copy.cancel}
                  </Button>
                </form>
              </details>
            ) : null}
            {canWrite && order.status === 'SHIPPED' ? (
              <Button
                className="min-h-11"
                disabled={pending}
                onClick={() => void post(order.quoteId, `/api/merchant/orders/${order.orderId}`, { action: 'complete' })}
              >
                {busy === order.quoteId ? copy.saving : copy.complete}
              </Button>
            ) : null}
            {failed === order.quoteId ? (
              <p role="alert" className="type-body text-ink">
                {copy.failed}
              </p>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
