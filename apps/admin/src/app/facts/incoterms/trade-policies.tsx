'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'
import type en from './en.json'

const fields = ['sample_policy', 'warranty', 'after_sales'] as const

// #164 白名单。旧记录可能单项不是文本，不能因此丢掉其他有效条款。
const term = z.unknown().optional()
const schema = z.strictObject({
  tradeTerms: z
    .strictObject({
      incoterms: term,
      ports: term,
      payment_methods: term,
      sample_policy: term,
      warranty: term,
      after_sales: term,
    })
    .nullable(),
})

function policy(value: unknown) {
  if (value === undefined) return { kind: 'absent' } as const
  if (value === null) return { kind: 'nil' } as const
  if (typeof value !== 'string') return { kind: 'invalid' } as const
  if (value === '') return { kind: 'empty' } as const
  return { kind: 'text', text: value } as const
}

type State =
  | { phase: 'closed' | 'loading' | 'missing' | 'login' | 'forbidden' | 'failed' }
  | { phase: 'ready'; rows: { key: (typeof fields)[number]; value: ReturnType<typeof policy> }[] }

async function read(signal: AbortSignal): Promise<State> {
  const response = await fetch('/api/company/trade-terms', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (response.status === 401) return { phase: 'login' }
  if (response.status === 403) return { phase: 'forbidden' }
  if (response.status !== 200) return { phase: 'failed' }
  const { tradeTerms } = schema.parse(await response.json())
  if (tradeTerms === null) return { phase: 'missing' }
  return { phase: 'ready', rows: fields.map((key) => ({ key, value: policy(tradeTerms[key]) })) }
}

export function TradePolicies({ t }: { t: typeof en }) {
  const [state, setState] = useState<State>({ phase: 'closed' })
  const pending = useRef<AbortController | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const open = state.phase !== 'closed'
  const labels = t.policies

  useEffect(() => () => pending.current?.abort(), [])

  function load() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setState({ phase: 'loading' })

    function finish(result: State) {
      if (controller.signal.aborted || pending.current !== controller) return
      pending.current = null
      window.clearTimeout(timeout)
      setState(result)
    }
    const timeout = window.setTimeout(() => {
      finish({ phase: 'failed' })
      controller.abort()
    }, 30_000)
    controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    void read(controller.signal).then(finish, () => finish({ phase: 'failed' }))
  }

  function toggle() {
    if (!open) return load()
    pending.current?.abort()
    pending.current = null
    setState({ phase: 'closed' })
  }

  return (
    <div className="border-t border-line pt-4">
      <h2>
        <Button ref={trigger} type="button" variant="outline" className="min-h-11" aria-expanded={open} aria-controls={id} onClick={toggle}>
          {labels.title}
          <Icon name="chevronRight" className={open ? 'rotate-90' : undefined} />
        </Button>
      </h2>
      <div id={id} hidden={!open} className="mt-3 space-y-2">
        {state.phase === 'loading' && <p role="status">{labels.loading}</p>}
        {state.phase === 'missing' && <p role="status">{t.missing}</p>}
        {(state.phase === 'login' || state.phase === 'forbidden' || state.phase === 'failed') && (
          <p role="alert">{state.phase === 'failed' ? labels.failed : t[state.phase]}</p>
        )}
        {state.phase === 'login' && (
          <Button asChild variant="outline" className="min-h-11">
            <a href="/login">{t.signIn}</a>
          </Button>
        )}
        {state.phase === 'failed' && (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              trigger.current?.focus()
              load()
            }}
          >
            {labels.retry}
          </Button>
        )}
        {state.phase === 'ready' && (
          <dl className="divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface px-4">
            {state.rows.map(({ key, value }) => (
              <div key={key} className="space-y-1 py-3">
                <dt className="font-medium text-ink">{labels[key]}</dt>
                <dd className="[overflow-wrap:anywhere]">
                  {value.kind === 'text' ? (
                    <bdi dir="auto" translate="no" className="whitespace-pre-wrap">
                      {value.text}
                    </bdi>
                  ) : (
                    <span className="text-ink-muted">{labels[value.kind]}</span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  )
}
