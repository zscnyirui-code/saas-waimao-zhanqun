'use client'

import type { EnabledAdminLocale } from '@platform/i18n'
import { type FormEvent, useCallback, useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import en from './variant-manage.en.json'
import zh from './variant-manage.zh-CN.json'

export interface VariantManageFormProps {
  readonly locale: EnabledAdminLocale
  readonly apiProductId: string
  /** 型号有变化后让页面重新读取 */
  readonly onChanged: () => Promise<void>
}

interface StoredVariant {
  readonly id: string
  readonly modelNo: string
  readonly sku: string | null
  readonly optionValues: Readonly<Record<string, unknown>> | null
}

/** `power_w=200` 一行一项；写错返回 null */
function parseOptions(text: string): Record<string, string> | null {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const match = /^\s*([a-z][a-z0-9_]{1,63})\s*=\s*(\S.*?)\s*$/.exec(line)
    if (!match?.[1] || !match[2]) return null
    out[match[1]] = match[2]
  }
  return out
}

const FIELD = 'min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-canvas px-3 py-2 font-mono text-sm text-ink'

export function VariantManageForm({ locale, apiProductId, onChanged }: VariantManageFormProps) {
  const copy = locale === 'en' ? en : zh
  const baseId = useId()
  const base = `/api/merchant/products/${encodeURIComponent(apiProductId)}`
  const [canEdit, setCanEdit] = useState(false)
  const [variants, setVariants] = useState<readonly StoredVariant[]>([])
  const [selected, setSelected] = useState(-1)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<'none' | 'options' | 'failed'>('none')
  const [confirming, setConfirming] = useState(false)
  const [formVersion, setFormVersion] = useState(0)

  const load = useCallback(async () => {
    try {
      // 价格接口顺带给出本账号能否改产品
      const access = await fetch(`${base}/pricing`, { cache: 'no-store' })
      if (!access.ok || ((await access.json()) as { canEdit?: boolean }).canEdit !== true) return
      const all: StoredVariant[] = []
      let after: string | null = null
      do {
        const res: Response = await fetch(`${base}/variants${after ? `?after=${encodeURIComponent(after)}` : ''}`, { cache: 'no-store' })
        if (!res.ok) return
        const page = (await res.json()) as { items: StoredVariant[]; nextCursor: string | null }
        all.push(...page.items)
        after = page.nextCursor
      } while (after)
      setVariants(all)
      setCanEdit(true)
    } catch {
      // 读不到就不显示表单；页面上方的同步状态负责提示
    }
  }, [base])

  useEffect(() => {
    void load()
  }, [load])

  const current = variants[selected]

  function pick(index: number) {
    setSelected(index)
    setConfirming(false)
    setProblem('none')
  }

  async function mutate(path: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown) {
    setBusy(true)
    let ok = false
    try {
      const res = await fetch(`${base}/variants${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      ok = res.ok
    } catch {
      ok = false
    }
    if (ok) {
      await load()
      await onChanged()
      pick(-1)
      setFormVersion((v) => v + 1)
    } else {
      setProblem('failed')
    }
    setBusy(false)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const optionValues = parseOptions(String(data.get('options') ?? ''))
    if (!optionValues) {
      setProblem('options')
      return
    }
    const body = { modelNo: String(data.get('modelNo') ?? '').trim(), sku: String(data.get('sku') ?? '').trim() || null, optionValues }
    await (current ? mutate(`/${current.id}`, 'PATCH', body) : mutate('', 'POST', body))
  }

  if (!canEdit) return null
  const optionText = Object.entries(current?.optionValues ?? {})
    .map(([key, value]) => `${key}=${String(value)}`)
    .join('\n')

  return (
    <section
      data-variant-manage=""
      aria-labelledby={`${baseId}-heading`}
      className="min-w-0 space-y-3 rounded-[var(--radius-card)] border border-line bg-surface p-4 shadow-[var(--shadow-card)] sm:p-5"
    >
      <h2 id={`${baseId}-heading`} className="type-h2 text-ink">
        {copy.heading}
      </h2>
      <div className="min-w-0 space-y-1">
        <label htmlFor={`${baseId}-pick`} className="block text-xs font-medium text-ink-muted">
          {copy.pick}
        </label>
        <select id={`${baseId}-pick`} name="variant" value={selected} onChange={(e) => pick(Number(e.target.value))} className={FIELD}>
          <option value={-1}>{copy.newVariant}</option>
          {variants.map((v, index) => (
            <option key={v.id} value={index}>
              {v.sku ? `${v.modelNo} · ${v.sku}` : v.modelNo}
            </option>
          ))}
        </select>
      </div>
      <form key={`${selected}-${formVersion}`} onSubmit={(event) => void handleSubmit(event)} className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="min-w-0 space-y-1">
          <label htmlFor={`${baseId}-model`} className="block text-xs font-medium text-ink-muted">
            {copy.modelNo}
          </label>
          <input id={`${baseId}-model`} name="modelNo" required maxLength={100} autoComplete="off" defaultValue={current?.modelNo ?? ''} className={FIELD} />
        </div>
        <div className="min-w-0 space-y-1">
          <label htmlFor={`${baseId}-sku`} className="block text-xs font-medium text-ink-muted">
            {copy.sku}
          </label>
          <input id={`${baseId}-sku`} name="sku" maxLength={100} autoComplete="off" defaultValue={current?.sku ?? ''} className={FIELD} />
        </div>
        <div className="min-w-0 space-y-1 sm:col-span-2">
          <label htmlFor={`${baseId}-options`} className="block text-xs font-medium text-ink-muted">
            {copy.options}
          </label>
          <textarea id={`${baseId}-options`} name="options" rows={3} defaultValue={optionText} placeholder={'power_w=200\nplug_type=EU'} className={FIELD} />
        </div>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" variant="default" data-action="save-variant" disabled={busy} className="min-h-11 whitespace-normal">
            {current ? copy.save : copy.add}
          </Button>
          {!current ? null : confirming ? (
            <Button
              type="button"
              variant="outline"
              data-action="confirm-delete-variant"
              disabled={busy}
              onClick={() => void mutate(`/${current.id}`, 'DELETE', {})}
              className="min-h-11 whitespace-normal"
            >
              {copy.confirmDelete} {current.modelNo}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              data-action="delete-variant"
              disabled={busy}
              onClick={() => setConfirming(true)}
              className="min-h-11 whitespace-normal"
            >
              {copy.delete} {current.modelNo}
            </Button>
          )}
        </div>
      </form>
      {problem === 'none' ? null : (
        <p role="alert" className="text-xs font-medium text-danger [overflow-wrap:anywhere]">
          {problem === 'options' ? copy.optionsInvalid : copy.failed}
        </p>
      )}
    </section>
  )
}
