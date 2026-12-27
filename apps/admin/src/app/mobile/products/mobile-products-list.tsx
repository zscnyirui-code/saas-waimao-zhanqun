'use client'

// M11 手机产品列表：本工作区的产品，按名称/型号/SKU 搜索、按状态筛选，快速改名称、型号与状态（落库，刷新后保留）。
import Link from 'next/link'
import { type FormEvent, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { unconfirmedSpecsText } from '@/lib/product-listing-refusal'
import en from './messages/en.json'
import zhCN from './messages/zh-CN.json'

const STATUSES = ['DRAFT', 'ACTIVE', 'DISCONTINUED'] as const

export interface MobileProductItem {
  id: string
  nameZh: string
  modelNo: string | null
  sku: string | null
  status: string
}

export function MobileProductsList({
  locale,
  products,
  canWrite = true,
}: {
  locale: string
  products: MobileProductItem[] | 'forbidden'
  /** false hides edit; the server refuses the same */
  canWrite?: boolean
}) {
  const copy = (locale === 'en' ? en : zhCN).list
  const [items, setItems] = useState(products === 'forbidden' ? [] : products)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('ALL')
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ id: string; ok: boolean; text: string } | null>(null)

  const needle = query.trim().toLowerCase()
  const shown = items.filter((p) => (filter === 'ALL' || p.status === filter) && [p.nameZh, p.modelNo, p.sku].some((v) => v?.toLowerCase().includes(needle)))
  const statusLabel = (status: string) => copy.status[status as keyof typeof copy.status] ?? status

  async function save(event: FormEvent<HTMLFormElement>, id: string) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setNotice(null)
    try {
      const res = await fetch(`/api/merchant/products/${id}/basic`, {
        method: 'PATCH',
        mode: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          nameZh: String(form.get('nameZh')).trim(),
          modelNo: String(form.get('modelNo')).trim() || null,
          status: String(form.get('status')),
        }),
      })
      if (!res.ok) {
        setNotice({ id, ok: false, text: res.status === 403 ? copy.saveForbidden : ((await unconfirmedSpecsText(res, locale)) ?? copy.saveFailed) })
        return
      }
      const { product } = (await res.json()) as { product: MobileProductItem }
      setItems((prev) => prev.map((p) => (p.id === id ? product : p)))
      setEditing(null)
      setNotice({ id, ok: true, text: copy.saved })
    } catch {
      setNotice({ id, ok: false, text: copy.saveFailed })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div data-mobile-products="" className="mx-auto w-full max-w-2xl space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link
            href="/more"
            className="ui-interactive inline-flex min-h-11 items-center rounded-[var(--radius-control)] border border-line bg-surface px-2.5 text-xs font-medium text-ink-muted hover:bg-surface-hover hover:text-ink"
          >
            ‹ {copy.back}
          </Link>
          <h1 className="text-xl font-bold text-ink">{copy.title}</h1>
        </div>
        <Link href="/products" className="ui-interactive inline-flex min-h-11 items-center text-xs font-medium text-brand hover:text-brand-strong">
          {copy.desktop}
        </Link>
      </div>

      {products === 'forbidden' ? (
        <p role="alert" className="rounded-[var(--radius-control)] bg-danger-soft px-3.5 py-3 text-sm text-danger">
          {copy.forbidden}
        </p>
      ) : (
        <>
          <Input
            type="search"
            aria-label={copy.search}
            placeholder={copy.search}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-h-11"
          />
          {/* biome-ignore lint/a11y/useSemanticElements: 状态筛选是按钮组而非表单字段集 */}
          <div role="group" aria-label={copy.filter} className="flex gap-1 overflow-x-auto">
            {['ALL', ...STATUSES].map((key) => (
              <Button
                key={key}
                type="button"
                variant="outline"
                size="sm"
                aria-pressed={filter === key}
                className="aria-pressed:border-brand aria-pressed:text-brand"
                onClick={() => setFilter(key)}
              >
                {key === 'ALL' ? copy.all : statusLabel(key)}
              </Button>
            ))}
          </div>
          {shown.length === 0 ? (
            <p role="status" className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink-muted">
              {copy.noMatch}
            </p>
          ) : (
            <ul className="space-y-2">
              {shown.map((p) => (
                <li key={p.id} data-product-row="" className="rounded-[var(--radius-card)] border border-line bg-surface p-3.5 shadow-[var(--shadow-card)]">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <p className="text-sm font-medium text-ink">{p.nameZh}</p>
                      <p className="text-xs text-ink-muted">{[p.modelNo, p.sku, statusLabel(p.status)].filter(Boolean).join(' · ')}</p>
                    </div>
                    {canWrite ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-expanded={editing === p.id}
                        onClick={() => {
                          setEditing(editing === p.id ? null : p.id)
                          setNotice(null)
                        }}
                      >
                        {editing === p.id ? copy.cancel : copy.edit}
                      </Button>
                    ) : null}
                  </div>
                  {editing === p.id ? (
                    <form onSubmit={(e) => save(e, p.id)} className="mt-3 space-y-2">
                      <Input name="nameZh" label={copy.name} required maxLength={200} defaultValue={p.nameZh} />
                      <Input name="modelNo" label={copy.model} maxLength={120} defaultValue={p.modelNo ?? ''} />
                      <label className="block text-xs font-medium text-ink-muted">
                        {copy.statusLabel}
                        <select
                          name="status"
                          defaultValue={p.status}
                          className="mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-canvas px-3 text-sm text-ink"
                        >
                          {STATUSES.map((key) => (
                            <option key={key} value={key}>
                              {statusLabel(key)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <Button type="submit" disabled={busy} className="w-full">
                        {busy ? copy.saving : copy.save}
                      </Button>
                    </form>
                  ) : null}
                  {notice?.id === p.id ? (
                    <p role={notice.ok ? 'status' : 'alert'} className={`mt-2 text-xs ${notice.ok ? 'text-ok' : 'text-danger'}`}>
                      {notice.text}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}
