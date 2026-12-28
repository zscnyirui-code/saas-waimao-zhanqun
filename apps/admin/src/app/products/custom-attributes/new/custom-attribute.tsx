'use client'

import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { isInternalFact } from '@/lib/fact-evidence-rule'
import type en from './en.json'

const subjects = ['PRODUCT', 'VARIANT'] as const
const initial = { key: '', 'zh-CN': '', en: '', valueType: 'text', unit: '', PRODUCT: true, VARIANT: true, riskLevel: 'MEDIUM', buyerVisible: '' }
// #265 由数据库 gen_random_uuid() 分配 ID，只接受严格匹配的创建回执。
const receipt = z.strictObject({ id: z.uuidv4() })
type Outcome = 'created' | 'conflict' | 'rejected' | 'login' | 'forbidden' | 'unknown'
type Field = 'key' | 'zh-CN' | 'en' | 'unit'
const control =
  'ui-interactive block min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-3 py-2.5 text-base text-ink aria-invalid:border-danger'

// 对齐 #265：空串表示未提供；非空字段保留原值，不用 trim、截断或忽略坏字段代替校验。
function optionalLabel(value: string, limit: number) {
  return value === '' || (value.length <= limit && value.trim().length > 0 && !/[\uD800-\uDFFF<>\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value))
}

async function create(body: string, signal: AbortSignal): Promise<Outcome> {
  const response = await fetch('/api/catalog/custom-attributes', {
    method: 'POST',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal,
  })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status === 409) return 'conflict'
  if (response.status === 400 || response.status === 413 || response.status === 415) return 'rejected'
  if (response.status !== 201) return 'unknown'
  return receipt.safeParse(await response.json()).success ? 'created' : 'unknown'
}

export function CustomAttribute({ t }: { t: typeof en }) {
  const [draft, setDraft] = useState(initial)
  const [errors, setErrors] = useState<Partial<Record<Field, boolean>>>({})
  const [duplicate, setDuplicate] = useState<string | null>(null)
  const [phase, setPhase] = useState<'ready' | 'sending' | Exclude<Outcome, 'conflict'>>('ready')
  const pending = useRef<AbortController | null>(null)
  const feedback = useRef<HTMLDivElement>(null)
  useEffect(
    () => () => {
      pending.current?.abort()
      pending.current = null
    },
    [],
  )

  const conflict = duplicate === draft.key
  const valid = {
    key: /^x_[a-z0-9_]{1,61}$/.test(draft.key),
    'zh-CN': optionalLabel(draft['zh-CN'], 200),
    en: optionalLabel(draft.en, 200),
    unit: optionalLabel(draft.unit, 32),
  }
  const subjectTypes = subjects.filter((key) => draft[key])
  // preset by the rule until the merchant picks
  const shownToBuyers = draft.buyerVisible || (isInternalFact(draft.key, { 'zh-CN': draft['zh-CN'], en: draft.en }) ? 'no' : 'yes')
  const canCreate =
    phase === 'ready' &&
    !conflict &&
    Object.values(valid).every(Boolean) &&
    Boolean(draft['zh-CN'] || draft.en) &&
    subjectTypes.length > 0 &&
    (draft.valueType === 'text' || draft.valueType === 'number') &&
    (draft.riskLevel === 'MEDIUM' || draft.riskLevel === 'HIGH')

  function submit() {
    if (!canCreate || pending.current) return
    const body = JSON.stringify({
      key: draft.key,
      names: { ...(draft['zh-CN'] ? { 'zh-CN': draft['zh-CN'] } : {}), ...(draft.en ? { en: draft.en } : {}) },
      valueType: draft.valueType,
      ...(draft.valueType === 'number' && draft.unit ? { unit: draft.unit } : {}),
      subjectTypes,
      riskLevel: draft.riskLevel,
      ...(draft.buyerVisible ? { buyerVisible: draft.buyerVisible === 'yes' } : {}),
    })
    const controller = new AbortController()
    pending.current = controller
    feedback.current?.focus()
    setPhase('sending')
    const timeout = window.setTimeout(() => {
      finish('unknown')
      controller.abort()
    }, 30_000)
    controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    function finish(result: Outcome) {
      if (pending.current !== controller) return
      pending.current = null
      window.clearTimeout(timeout)
      // 只有明确键冲突时保留草稿供换键。超时或中断可能已写入，不能直接重试。
      if (result === 'conflict') {
        setDuplicate(draft.key)
        setPhase('ready')
        return
      }
      setDraft(initial)
      setDuplicate(null)
      setPhase(result)
    }
    void create(body, controller.signal).then(finish, () => finish('unknown'))
  }

  function input(id: Field, hint: string) {
    const invalid = errors[id] && !valid[id]
    const taken = id === 'key' && conflict
    const message = taken ? t.conflict : invalid ? (id === 'key' ? t.keyError : t.invalid) : null
    return (
      <div className="space-y-1">
        <label htmlFor={id} className="block font-medium">
          {t[id]}
        </label>
        <input
          id={id}
          type="text"
          required={id === 'key'}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          className={control}
          value={draft[id]}
          aria-describedby={hint + (message ? ' ' + id + '-error' : '')}
          aria-invalid={message ? true : undefined}
          onChange={(event) => {
            const value = event.currentTarget.value
            setDraft((old) => ({ ...old, [id]: value }))
            if (errors[id]) setErrors((old) => ({ ...old, [id]: false }))
          }}
          onBlur={() => {
            if (draft[id] && !valid[id] && !errors[id]) setErrors((old) => ({ ...old, [id]: true }))
          }}
        />
        {message && (
          <p role="alert" id={id + '-error'} className="text-sm text-danger">
            {message}
          </p>
        )}
      </div>
    )
  }

  return (
    <div
      className="space-y-4 text-sm max-md:[&_:focus-visible]:scroll-mb-[calc(6rem+env(safe-area-inset-bottom))]"
      onFocusCapture={(event) => event.target.scrollIntoView({ block: 'nearest' })}
    >
      <div tabIndex={-1} ref={feedback} className="space-y-2">
        <p className="text-ink-muted">{t.scope}</p>
        <div role="status" className="empty:hidden">
          {(phase === 'sending' || phase === 'created') && t[phase]}
        </div>
        {phase !== 'ready' && phase !== 'sending' && phase !== 'created' && <p role="alert">{t[phase]}</p>}
      </div>
      {phase === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {phase === 'ready' && (
        <>
          <div className="space-y-1">
            {input('key', 'key-hint')}
            <p className="text-xs text-ink-muted" id="key-hint">
              {t.keyHint}
            </p>
          </div>
          <fieldset className="min-w-0 space-y-3" aria-describedby="names-hint">
            <legend className="font-medium">{t.names}</legend>
            <p className="text-xs text-ink-muted" id="names-hint">
              {t.namesHint}
            </p>
            {input('zh-CN', 'names-hint')}
            {input('en', 'names-hint')}
          </fieldset>
          <div className="space-y-1">
            <label htmlFor="valueType" className="block font-medium">
              {t.valueType}
            </label>
            <select
              id="valueType"
              className={control}
              value={draft.valueType}
              onChange={(event) => {
                const valueType = event.currentTarget.value
                setDraft((old) => ({ ...old, valueType, unit: '' }))
              }}
            >
              <option value="text">{t.text}</option>
              <option value="number">{t.number}</option>
            </select>
          </div>
          {draft.valueType === 'number' && (
            <div className="space-y-1">
              {input('unit', 'unit-hint')}
              <p className="text-xs text-ink-muted" id="unit-hint">
                {t.unitHint}
              </p>
            </div>
          )}
          <fieldset className="min-w-0 space-y-2" aria-describedby="subjects-hint">
            <legend className="font-medium">{t.subjects}</legend>
            <p id="subjects-hint" className="text-xs text-ink-muted">
              {t.subjectHint}
            </p>
            <div className="grid grid-cols-2 gap-2">
              {subjects.map((key) => (
                <label
                  key={key}
                  htmlFor={key}
                  className="ui-interactive flex min-h-11 cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border border-line bg-surface px-3 hover:bg-surface-hover has-checked:border-brand has-checked:bg-brand-soft"
                >
                  <input
                    id={key}
                    type="checkbox"
                    value={key}
                    className="size-4 accent-brand"
                    checked={draft[key]}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked
                      setDraft((old) => ({ ...old, [key]: checked }))
                    }}
                  />
                  {t[key]}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="space-y-1">
            <label htmlFor="riskLevel" className="block font-medium">
              {t.riskLevel}
            </label>
            <p className="text-xs text-ink-muted" id="risk-hint">
              {t.riskHint}
            </p>
            <select
              id="riskLevel"
              className={control}
              aria-describedby="risk-hint"
              value={draft.riskLevel}
              onChange={(event) => {
                const riskLevel = event.currentTarget.value
                setDraft((old) => ({ ...old, riskLevel }))
              }}
            >
              <option value="MEDIUM">{t.MEDIUM}</option>
              <option value="HIGH">{t.HIGH}</option>
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="buyerVisible" className="block font-medium">
              {t.buyerVisible}
            </label>
            <p className="text-xs text-ink-muted" id="buyer-hint">
              {t.buyerHint}
            </p>
            <select
              id="buyerVisible"
              className={control}
              aria-describedby="buyer-hint"
              value={shownToBuyers}
              onChange={(event) => {
                const buyerVisible = event.currentTarget.value
                setDraft((old) => ({ ...old, buyerVisible }))
              }}
            >
              <option value="yes">{t.yes}</option>
              <option value="no">{t.no}</option>
            </select>
          </div>
          <p id="create-permission" className="text-ink-muted">
            {t.permission}
          </p>
          <Button type="button" className="min-h-11" disabled={!canCreate} onClick={submit} aria-describedby="create-permission">
            {t.confirm}
          </Button>
        </>
      )}
    </div>
  )
}
