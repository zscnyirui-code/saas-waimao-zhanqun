'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { ListItem } from '@/components/ui/data-row'
import type en from './en.json'
import { TradePolicies } from './trade-policies'

// 与 #204 的 Incoterms 2020 写入清单一致。已有顺序不能按清单重新排序或静默去重。
const codes = ['EXW', 'FCA', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP', 'FAS', 'FOB', 'CFR', 'CIF'] as const
const schema = z.strictObject({
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  incoterms: z
    .array(z.enum(codes))
    .max(codes.length)
    .refine((items) => new Set(items).size === items.length),
})
type RecordView = z.infer<typeof schema>
type Terms = RecordView['incoterms']
type Change = { expectedRevision: string; incoterms: Terms }
type State =
  | { phase: 'loading' | 'saving' | 'login' | 'forbidden' | 'missing' | 'failed' | 'unknown' | 'conflict' }
  | { phase: 'view'; data: RecordView; saved: boolean }
  | { phase: 'edit'; data: RecordView; draft: Terms }

function same(left: Terms, right: Terms) {
  return left.length === right.length && left.every((code, index) => code === right[index])
}

async function exchange(signal: AbortSignal, change?: Change): Promise<State> {
  const response = await fetch('/api/merchant/company/trade-terms/incoterms', {
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
    ...(change ? { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) } : { method: 'GET' }),
  })
  if (response.status === 401) return { phase: 'login' }
  if (response.status === 403) return { phase: 'forbidden' }
  if (response.status === 404) return { phase: 'missing' }
  if (change && response.status === 409) return { phase: 'conflict' }
  if (response.status !== 200) return { phase: change ? 'unknown' : 'failed' }
  const data = schema.parse(await response.json())
  if (change && (!same(data.incoterms, change.incoterms) || data.revision === change.expectedRevision)) return { phase: 'unknown' }
  return { phase: 'view', data, saved: Boolean(change) }
}

export function Incoterms({ t, canWrite = true }: { t: typeof en; canWrite?: boolean }) {
  const [state, setState] = useState<State>({ phase: 'loading' })
  const pending = useRef<AbortController | null>(null)
  const feedback = useRef<HTMLDivElement>(null)

  // 只在挂载时读取，在显式点击保存时写入。单次操作期间不重复发送；中止不能证明服务端未保存。
  const request = useCallback((change?: Change) => {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setState({ phase: change ? 'saving' : 'loading' })
    const failure: State = { phase: change ? 'unknown' : 'failed' }
    const timeout = window.setTimeout(() => {
      finish(failure)
      controller.abort()
    }, 30_000)
    controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })

    function finish(result: State) {
      if (pending.current !== controller) return
      pending.current = null
      window.clearTimeout(timeout)
      setState(result)
    }
    void exchange(controller.signal, change).then(finish, () => finish(failure))
  }, [])

  useEffect(() => {
    request()
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [request])

  function read() {
    feedback.current?.focus()
    request()
  }

  function toggle(code: Terms[number]) {
    setState((current) => {
      if (current.phase !== 'edit') return current
      const { draft } = current
      return { ...current, draft: draft.includes(code) ? draft.filter((item) => item !== code) : [...draft, code] }
    })
  }

  const selected = state.phase === 'edit' ? state.draft : state.phase === 'view' ? state.data.incoterms : null
  const dirty = state.phase === 'edit' && !same(state.draft, state.data.incoterms)
  const clearing = dirty && selected?.length === 0

  return (
    // 为手机端的键盘焦点留出与 AppShell 一致的固定底栏空间。
    <div
      className="space-y-4 text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <div ref={feedback} tabIndex={-1} className="space-y-2">
        <p className="text-ink-muted">{t.scope}</p>
        <div role="status" className="empty:hidden">
          {(state.phase === 'loading' || state.phase === 'saving') && t[state.phase]}
          {state.phase === 'view' && state.saved && t.saved}
        </div>
        {state.phase !== 'loading' && state.phase !== 'saving' && state.phase !== 'view' && state.phase !== 'edit' && <p role="alert">{t[state.phase]}</p>}
      </div>
      {state.phase === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {state.phase === 'missing' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/facts">{t.createProfile}</a>
        </Button>
      )}
      {(state.phase === 'failed' || state.phase === 'conflict' || state.phase === 'unknown') && (
        <Button type="button" variant="outline" className="min-h-11" onClick={read}>
          {t.reload}
        </Button>
      )}
      {state.phase === 'edit' && (
        <fieldset className="min-w-0 space-y-3" aria-describedby="terms-permission terms-hint">
          <legend className="font-medium">{t.choose}</legend>
          <p id="terms-permission">{t.permission}</p>
          <p id="terms-hint" className="text-ink-muted">
            {t.hint}
          </p>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {codes.map((code) => (
              <label
                key={code}
                className="ui-interactive flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface hover:bg-surface-hover has-checked:border-brand has-checked:bg-brand-soft"
              >
                <input type="checkbox" checked={state.draft.includes(code)} onChange={() => toggle(code)} className="size-4 accent-brand" />
                <span translate="no">{code}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {selected && (
        <div className="space-y-2">
          <h2 className="font-medium">{state.phase === 'edit' ? t.preview : t.current}</h2>
          {selected.length ? (
            <ol className="grid list-decimal grid-cols-2 gap-x-8 gap-y-2 pl-6 marker:text-ink-muted sm:grid-cols-3">
              {selected.map((code) => (
                <li key={code}>
                  <ListItem className="rounded-[var(--radius-control)] bg-surface px-3 py-2" title={<bdi translate="no">{code}</bdi>} />
                </li>
              ))}
            </ol>
          ) : clearing ? (
            <p id="terms-clear" role="status" className="font-medium text-warn">
              {t.clear}
            </p>
          ) : (
            <p>{t.empty}</p>
          )}
        </div>
      )}
      {state.phase === 'view' && (
        <div className="flex flex-wrap gap-3">
          {canWrite ? (
            <Button
              type="button"
              className="min-h-11"
              onClick={() => {
                feedback.current?.focus()
                setState({ phase: 'edit', data: state.data, draft: state.data.incoterms })
              }}
            >
              {t.edit}
            </Button>
          ) : null}
          <Button type="button" variant="outline" className="min-h-11" onClick={read}>
            {t.refresh}
          </Button>
        </div>
      )}
      {state.phase === 'view' && <TradePolicies t={t} />}
      {state.phase === 'edit' && (
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            className="min-h-11"
            disabled={!dirty}
            aria-describedby={clearing ? 'terms-permission terms-clear' : 'terms-permission'}
            onClick={() => {
              if (!dirty) return
              feedback.current?.focus()
              request({ expectedRevision: state.data.revision, incoterms: state.draft })
            }}
          >
            {t.save}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              feedback.current?.focus()
              setState({ phase: 'view', data: state.data, saved: false })
            }}
          >
            {t.cancel}
          </Button>
        </div>
      )}
    </div>
  )
}
