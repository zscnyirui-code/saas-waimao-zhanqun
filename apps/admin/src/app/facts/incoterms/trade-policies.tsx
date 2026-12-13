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

type Panel = 'policies' | 'ports'
type State =
  | { phase: 'absent' | 'invalid' | 'empty' }
  | { phase: 'ports'; entries: { position: number; text: string }[] }
  | { phase: 'closed' | 'loading' | 'missing' | 'login' | 'forbidden' | 'failed' }
  | { phase: 'ready'; rows: { key: (typeof fields)[number]; value: ReturnType<typeof policy> }[] }

async function read(panel: Panel, signal: AbortSignal): Promise<State> {
  const response = await fetch('/api/company/trade-terms', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (response.status === 401) return { phase: 'login' }
  if (response.status === 403) return { phase: 'forbidden' }
  if (response.status !== 200) return { phase: 'failed' }
  const { tradeTerms } = schema.parse(await response.json())
  if (tradeTerms === null) return { phase: 'missing' }
  if (panel === 'ports') {
    // #240：缺键表示未设置，显式 [] 是已存空列表；历史非文本项不能冒充完整列表。
    if (tradeTerms.ports === undefined) return { phase: 'absent' }
    const parsed = z.array(z.string()).safeParse(tradeTerms.ports)
    if (!parsed.success) return { phase: 'invalid' }
    if (!parsed.data.length) return { phase: 'empty' }
    return { phase: 'ports', entries: parsed.data.map((text, position) => ({ position, text })) }
  }
  return { phase: 'ready', rows: fields.map((key) => ({ key, value: policy(tradeTerms[key]) })) }
}

export function TradePolicies({ t }: { t: typeof en }) {
  // 每次展开只保留本次主动读取的分组，切换时撤下旧内容，不能跨分组沿用同一份响应。
  const [active, setActive] = useState<{ panel: Panel; state: State } | null>(null)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => pending.current?.abort(), [])

  function load(panel: Panel) {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setActive({ panel, state: { phase: 'loading' } })

    function finish(result: State) {
      if (controller.signal.aborted || pending.current !== controller) return
      pending.current = null
      window.clearTimeout(timeout)
      setActive({ panel, state: result })
    }
    const timeout = window.setTimeout(() => {
      finish({ phase: 'failed' })
      controller.abort()
    }, 30_000)
    controller.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true })
    void read(panel, controller.signal).then(finish, () => finish({ phase: 'failed' }))
  }

  function toggle(panel: Panel) {
    if (!active) return load(panel)
    pending.current?.abort()
    pending.current = null
    if (active.panel === panel) setActive(null)
    else load(panel)
  }

  return (['policies', 'ports'] as const).map((panel) => (
    <Disclosure
      key={panel}
      t={t}
      panel={panel}
      state={active?.panel === panel ? active.state : { phase: 'closed' }}
      toggle={() => toggle(panel)}
      load={() => load(panel)}
    />
  ))
}

function Disclosure({ t, panel, state, toggle, load }: { t: typeof en; panel: Panel; state: State; toggle: () => void; load: () => void }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const id = useId()
  const open = state.phase !== 'closed'
  const labels = t[panel]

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
        {(state.phase === 'absent' || state.phase === 'empty') && <p role="status">{t.ports[state.phase]}</p>}
        {state.phase === 'invalid' && <p role="alert">{t.ports.invalid}</p>}
        {state.phase === 'ports' && (
          <ul className="list-disc divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface pl-8 pr-4 marker:text-ink-muted">
            {state.entries.map(({ position, text }) => (
              <li key={position} className="py-3 [overflow-wrap:anywhere]">
                <bdi dir="auto" translate="no" className="whitespace-pre-wrap">
                  {text}
                </bdi>
                {!text.trim() && <span className="text-ink-muted">{t.ports.blank}</span>}
              </li>
            ))}
          </ul>
        )}
        {state.phase === 'ready' && (
          <dl className="divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface px-4">
            {state.rows.map(({ key, value }) => (
              <div key={key} className="space-y-1 py-3">
                <dt className="font-medium text-ink">{t.policies[key]}</dt>
                <dd className="[overflow-wrap:anywhere]">
                  {value.kind === 'text' ? (
                    <bdi dir="auto" translate="no" className="whitespace-pre-wrap">
                      {value.text}
                    </bdi>
                  ) : (
                    <span className="text-ink-muted">{t.policies[value.kind]}</span>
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
