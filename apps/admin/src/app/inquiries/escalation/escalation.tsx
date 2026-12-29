'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import type en from './en.json'

const endpoint = '/api/notifications/inquiry-escalation'
const options = { mode: 'same-origin', cache: 'no-store', redirect: 'error' } as const
const fields = ['remindMinutes', 'escalateMinutes'] as const
const limits = { remindMinutes: 1440, escalateMinutes: 10080 }
const thresholds = z.strictObject({
  remindMinutes: z.number().int().min(1).max(limits.remindMinutes),
  escalateMinutes: z.number().int().min(1).max(limits.escalateMinutes),
})
const receipt = z.strictObject({ changed: z.boolean() })
type Pair = z.infer<typeof thresholds>
type Change = { base: Pair; next: Pair }
type State =
  | { phase: 'loading' | 'saving' | 'failed' | 'precheck' | 'conflict' | 'rejected' | 'unknown' }
  | { phase: 'login' | 'forbidden'; verify?: boolean }
  | { phase: 'view'; data: Pair; notice?: 'saved' | 'unchanged' }
  | { phase: 'edit'; data: Pair }

function same(a: Pair, b: Pair) {
  return fields.every((key) => a[key] === b[key])
}

function denied(response: Response) {
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
}

async function read(signal: AbortSignal) {
  const response = await fetch(endpoint, { ...options, method: 'GET', signal })
  const error = denied(response)
  if (error) return error
  if (response.status !== 200) throw Error('read')
  return thresholds.parse(await response.json())
}

function Editor({ t, base, onSave, onCancel }: { t: typeof en; base: Pair; onSave: (change: Change) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState({ remindMinutes: String(base.remindMinutes), escalateMinutes: String(base.escalateMinutes) })
  const [blurred, setBlurred] = useState<Partial<Record<keyof Pair, boolean>>>({})
  const valid = (key: keyof Pair) => /^[1-9][0-9]{0,4}$/.test(draft[key]) && Number(draft[key]) <= limits[key]
  const next = fields.every(valid) ? { remindMinutes: Number(draft.remindMinutes), escalateMinutes: Number(draft.escalateMinutes) } : null
  // Owner-approved 2026-12-28 (A5): escalation must not be earlier than the reminder.
  const orderInvalid = next !== null && next.escalateMinutes < next.remindMinutes
  const changed = next !== null && !orderInvalid && !same(base, next)
  return (
    <fieldset className="min-w-0 space-y-4" aria-describedby="times-permission times-check">
      <legend className="sr-only">{t.title}</legend>
      <p id="times-permission" className="font-medium">
        {t.permission}
      </p>
      <p id="times-check" className="text-ink-muted">
        {t.check}
      </p>
      {orderInvalid && (
        <p role="alert" className="text-sm text-danger">
          {t.orderInvalid}
        </p>
      )}
      {fields.map((key) => {
        const invalid = blurred[key] && !valid(key)
        return (
          <div key={key} className="space-y-1">
            <label htmlFor={key} className="block font-medium">
              {t[key]}
            </label>
            <p id={key + '-hint'} className="text-xs text-ink-muted">
              {key === 'remindMinutes' ? t.remindRange : t.escalateRange}
            </p>
            <input
              id={key}
              type="text"
              required
              autoComplete="off"
              inputMode="numeric"
              value={draft[key]}
              className="ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base tabular-nums text-ink aria-invalid:border-danger"
              aria-invalid={invalid || undefined}
              aria-describedby={key + '-hint' + (invalid ? ' ' + key + '-error' : '')}
              onChange={(event) => {
                const text = event.currentTarget.value
                setDraft((current) => ({ ...current, [key]: text }))
                if (blurred[key]) setBlurred((current) => ({ ...current, [key]: false }))
              }}
              onBlur={() => {
                if (!valid(key) && !blurred[key]) setBlurred((current) => ({ ...current, [key]: true }))
              }}
            />
            {invalid && (
              <p id={key + '-error'} role="alert" className="text-sm text-danger">
                {t.invalid}
              </p>
            )}
          </div>
        )
      })}
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          className="min-h-11"
          aria-describedby="times-permission times-check"
          disabled={!changed}
          onClick={() => {
            if (next && changed) onSave({ base, next })
          }}
        >
          {t.save}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={onCancel}>
          {t.cancel}
        </Button>
      </div>
    </fieldset>
  )
}

function formatReminderEnabledReceipt(remindMinutes: number, isEn: boolean): string {
  if (remindMinutes % 60 === 0) {
    const hours = remindMinutes / 60
    return isEn ? `${hours}-hour reminder enabled` : `${hours} 小时提醒已启用`
  }
  return isEn ? `${remindMinutes}-minute reminder enabled` : `${remindMinutes} 分钟提醒已启用`
}

export function Escalation({ t }: { t: typeof en }) {
  const [state, setState] = useState<State>({ phase: 'loading' })
  const feedback = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController | null>(null)
  const isEn = /^[A-Za-z]/.test(t.title)

  const request = useCallback((change?: Change) => {
    if (pending.current) return
    const controller = new AbortController()
    const { signal } = controller
    pending.current = controller
    setState({ phase: change ? 'saving' : 'loading' })
    let failure: State = { phase: change ? 'precheck' : 'failed' }
    const timeout = window.setTimeout(() => {
      finish(failure)
      controller.abort()
    }, 30_000)
    signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })

    function finish(result: State) {
      if (pending.current !== controller) return
      window.clearTimeout(timeout)
      pending.current = null
      setState(result)
    }
    async function perform(): Promise<State> {
      const latest = await read(signal)
      if (typeof latest === 'string') return { phase: latest }
      if (!change) return { phase: 'view', data: latest }
      // #267 不支持条件写。复读只拦截已能观察到的变化，不能作为权限判断或并发保证。
      if (!same(latest, change.base)) return { phase: 'conflict' }
      if (signal.aborted) return failure
      // POST 开始后，超时或中断不能说明服务端未保存。不得重放。
      failure = { phase: 'unknown' }
      const response = await fetch(endpoint, {
        ...options,
        signal,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(change.next),
      })
      const error = denied(response)
      if (error) return { phase: error }
      if (response.status === 409) return { phase: 'conflict' }
      if (response.status === 400) return { phase: 'rejected' }
      if (response.status !== 200) return failure
      const { changed } = receipt.parse(await response.json())
      if (signal.aborted) return failure
      const current = await read(signal)
      if (typeof current === 'string') return { phase: current, verify: true }
      if (!same(current, change.next)) return failure
      return { phase: 'view', data: current, notice: changed ? 'saved' : 'unchanged' }
    }
    void perform().then(finish, () => finish(failure))
  }, [])

  useEffect(() => {
    void isEn
    request()
    return () => {
      pending.current?.abort()
      pending.current = null
    }
  }, [request, isEn])

  function update(change?: Change) {
    feedback.current?.focus()
    request(change)
  }

  const busy = state.phase === 'loading' || state.phase === 'saving'
  return (
    <div
      className="space-y-4 text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <div ref={feedback} tabIndex={-1} className="space-y-2">
        <p className="text-ink-muted">{t.scope}</p>
        <p className="text-ink-muted">{t.cadence}</p>
        <div role="status" className="empty:hidden">
          {busy && t[state.phase]}
          {state.phase === 'view' && state.notice && t[state.notice]}
        </div>
        {state.phase === 'view' && state.notice === 'saved' ? (
          <p data-escalation-enabled-receipt="" className="inline-flex rounded-[var(--radius-pill)] bg-ok-soft px-2.5 py-0.5 text-xs font-medium text-ok">
            {formatReminderEnabledReceipt(state.data.remindMinutes, isEn)}
          </p>
        ) : null}
        {!busy && state.phase !== 'view' && state.phase !== 'edit' && (
          <p role="alert">
            {t[state.phase]}
            {(state.phase === 'login' || state.phase === 'forbidden') && state.verify && <span className="block">{t.verify}</span>}
          </p>
        )}
      </div>
      {state.phase === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {!busy && state.phase !== 'view' && state.phase !== 'edit' && state.phase !== 'login' && state.phase !== 'forbidden' && (
        <Button type="button" variant="outline" className="min-h-11" onClick={() => update()}>
          {t.reload}
        </Button>
      )}
      {state.phase === 'view' && (
        <>
          <div className="space-y-2 tabular-nums">
            {fields.map((key) => (
              <DataRow key={key} label={t[key]} value={state.data[key]} />
            ))}
          </div>
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              className="min-h-11"
              onClick={() => {
                feedback.current?.focus()
                setState({ phase: 'edit', data: state.data })
              }}
            >
              {t.edit}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => update()}>
              {t.refresh}
            </Button>
          </div>
        </>
      )}
      {state.phase === 'edit' && (
        <Editor
          t={t}
          base={state.data}
          onSave={update}
          onCancel={() => {
            feedback.current?.focus()
            setState({ phase: 'view', data: state.data })
          }}
        />
      )}
    </div>
  )
}
