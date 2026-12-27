'use client'

import { type FormEvent, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Category } from '@/server/product-category-setting'
import type en from './messages/categories-en.json'

type Copy = typeof en
type Notice = { ok: boolean; text: string } | null
const control = 'ui-interactive mt-1 block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink'

/** Depth-first: each category followed by its subcategories, in the order the server sent them. */
function inTreeOrder(all: readonly Category[], parentId: string | null = null, above = '', depth = 1): { category: Category; path: string; depth: number }[] {
  return all
    .filter((c) => c.parentId === parentId)
    .flatMap((category) => {
      const path = above ? `${above} / ${category.nameZh}` : category.nameZh
      return [{ category, path, depth }, ...inTreeOrder(all, category.id, path, depth + 1)]
    })
}

function Fields({ copy, nameLabel, options, initial }: { copy: Copy; nameLabel: string; options: ReturnType<typeof inTreeOrder>; initial?: Category }) {
  const id = useId()
  return (
    <>
      <div className="min-w-0 flex-1">
        <label htmlFor={`${id}-name`}>{nameLabel}</label>
        <input id={`${id}-name`} name="nameZh" className={control} defaultValue={initial?.nameZh} required maxLength={100} autoComplete="off" />
      </div>
      <div className="min-w-0 flex-1">
        <label htmlFor={`${id}-parent`}>{copy.parent}</label>
        <select id={`${id}-parent`} name="parentId" className={control} defaultValue={initial?.parentId ?? ''}>
          <option value="">{copy.top}</option>
          {options
            .filter((o) => o.category.id !== initial?.id)
            .map((o) => (
              <option key={o.category.id} value={o.category.id}>
                {o.path}
              </option>
            ))}
        </select>
      </div>
    </>
  )
}

export function CategoriesPanel({ copy, initial, canWrite }: { copy: Copy; initial: readonly Category[]; canWrite: boolean }) {
  const [all, setAll] = useState(initial)
  const [editing, setEditing] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [sending, setSending] = useState(false)
  const rows = inTreeOrder(all)

  async function send(event: FormEvent<HTMLFormElement>, id?: string) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const body = { ...(id ? { id } : {}), nameZh: String(data.get('nameZh')), parentId: String(data.get('parentId')) || null }
    setSending(true)
    setNotice(null)
    try {
      const res = await fetch('/api/merchant/products/categories', {
        method: id ? 'PATCH' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = (await res.json()) as { category?: Category; reason?: string }
      const saved = result.category
      if (res.ok && saved) {
        const next = id ? all.map((c) => (c.id === id ? saved : c)) : [...all, saved]
        setAll(next)
        // the product forms on this page offer the same list
        window.dispatchEvent(new CustomEvent('product-categories', { detail: next }))
        if (id) setEditing(null)
        else form.reset()
        setNotice({ ok: true, text: id ? copy.saved : copy.added })
      } else {
        const reason = result.reason
        const refused = reason === 'duplicate_name' || reason === 'loop' || reason === 'too_deep' ? copy[reason] : null
        setNotice({ ok: false, text: refused ?? (res.status === 403 ? copy.forbidden : copy.failed) })
      }
    } catch {
      setNotice({ ok: false, text: copy.failed })
    } finally {
      setSending(false)
    }
  }

  return (
    <section data-product-panel="categories" className="rounded-[var(--radius-card)] border border-line bg-surface p-5 text-sm shadow-[var(--shadow-card)]">
      <h2 className="text-xl font-bold">{copy.title}</h2>
      {canWrite && (
        <form className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void send(event)}>
          <Fields copy={copy} nameLabel={copy.newName} options={rows} />
          <Button type="submit" disabled={sending}>
            {copy.add}
          </Button>
        </form>
      )}
      <p role="status" className="mt-2">
        {notice?.ok ? notice.text : ''}
      </p>
      {notice && !notice.ok && (
        <p role="alert" className="text-danger">
          {notice.text}
        </p>
      )}
      {!rows.length ? (
        <p className="text-ink-muted">{copy.empty}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {rows.map(({ category, depth }) => (
            <li key={category.id} data-category-id={category.id} data-category-depth={depth} className="py-2">
              <div className="flex items-center justify-between gap-3" style={{ paddingInlineStart: `${(depth - 1) * 1.5}rem` }}>
                <span data-category-name="" id={`category-${category.id}`} className="min-w-0 [overflow-wrap:anywhere]">
                  {category.nameZh}
                </span>
                {canWrite && editing !== category.id && (
                  <Button type="button" variant="outline" aria-describedby={`category-${category.id}`} onClick={() => setEditing(category.id)}>
                    {copy.edit}
                  </Button>
                )}
              </div>
              {editing === category.id && (
                <form className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void send(event, category.id)}>
                  <Fields copy={copy} nameLabel={copy.name} options={rows} initial={category} />
                  <Button type="submit" disabled={sending}>
                    {copy.save}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => setEditing(null)}>
                    {copy.cancel}
                  </Button>
                </form>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
