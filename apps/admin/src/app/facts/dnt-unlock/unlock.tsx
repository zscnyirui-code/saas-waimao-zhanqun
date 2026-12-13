'use client'

import { isSiteLocale, SITE_LOCALES } from '@platform/core/locale'
import { useEffect, useId, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { DataRow, ListItem } from '@/components/ui/data-row'
import { Textarea } from '@/components/ui/textarea'
import type inventory from '../dnt/en.json'
import type en from './en.json'

type Copy = typeof inventory & typeof en
type Pair = { sourceLocale: string; targetLocale: string }
const endpoint = '/api/glossary/do-not-translate'
const validText = (value: string) => value.trim().length > 0 && !/[\0\uD800-\uDFFF]/u.test(value)
const batch = z.strictObject({
  items: z.array(z.strictObject({ id: z.guid(), sourceTerm: z.string().refine(validText) })).max(50),
  nextCursor: z.guid().nullable(),
})
const receipt = z.strictObject({ changed: z.boolean() })
type Batch = z.infer<typeof batch>
type Result = Batch | 'idle' | 'loading' | 'failure' | 'saving' | 'saved' | 'unchanged' | 'unknown' | 'rejected' | 'login' | 'forbidden'
type Action = { pair: Pair; previous?: Batch } | { body: string }

async function exchange(action: Action, signal: AbortSignal): Promise<Result> {
  const options = { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal } as const
  if ('body' in action) {
    const response = await fetch(endpoint, {
      ...options,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: action.body,
    })
    if (response.status === 401) return 'login'
    if (response.status === 403) return 'forbidden'
    if ([400, 413, 415].includes(response.status)) return 'rejected'
    if (response.status !== 200) return 'unknown'
    return receipt.parse(await response.json()).changed ? 'saved' : 'unchanged'
  }

  const { pair, previous } = action
  const query = new URLSearchParams(pair)
  if (previous?.nextCursor) query.set('after', previous.nextCursor)
  const response = await fetch(`${endpoint}?${query}`, { ...options, method: 'GET' })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status !== 200) return 'failure'
  const { items, nextCursor } = batch.parse(await response.json())
  // #275 的游标是升序批次的最后一个 UUID；不能从条数猜测下一页。
  if (nextCursor && (items.length !== 50 || nextCursor !== items.at(-1)?.id)) return 'failure'
  let cursor = previous?.nextCursor?.toLowerCase() ?? ''
  const seen = new Set(previous?.items.map((row) => row.sourceTerm))
  for (const { id, sourceTerm } of items) {
    if (id.toLowerCase() <= cursor || seen.has(sourceTerm)) return 'failure'
    cursor = id.toLowerCase()
    seen.add(sourceTerm)
  }
  return { items: [...(previous?.items ?? []), ...items], nextCursor }
}

function text(value: string, locale: string) {
  return (
    <bdi lang={locale} dir="auto" translate="no" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      {value}
    </bdi>
  )
}

function Review({ t, pair, sourceTerm, cancel, submit }: { t: Copy; pair: Pair; sourceTerm: string; cancel: () => void; submit: (body: string) => void }) {
  const [target, setTarget] = useState('')
  const [reviewing, setReviewing] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  // 不裁剪原词或译法。按实际发送的整包 UTF-8 字节数限制，而非 textarea 字符数。
  const encode = (value: string) => JSON.stringify({ ...pair, sourceTerm, locked: false, target: value })
  const body = encode(target)
  const bytes = new TextEncoder()
  const noRoom = bytes.encode(encode('a')).byteLength > 4096
  const error = noRoom ? t.noRoom : bytes.encode(body).byteLength > 4096 ? t.tooLarge : !validText(target) ? t.invalid : undefined

  useEffect(() => {
    if (reviewing) heading.current?.focus()
    else if (noRoom) heading.current?.focus()
    else field.current?.focus()
  }, [reviewing, noRoom])

  return (
    <section className="space-y-3">
      <h2 ref={heading} tabIndex={-1} className="scroll-m-6 font-medium">
        {reviewing ? t.review : t.translation}: {pair.sourceLocale} → {pair.targetLocale}
      </h2>
      <DataRow label={t.sourceTerm} value={text(sourceTerm, pair.sourceLocale)} />
      {reviewing ? (
        <DataRow label={t.translation} value={text(target, pair.targetLocale)} />
      ) : (
        <Textarea
          ref={field}
          lang={pair.targetLocale}
          dir="auto"
          translate="no"
          autoComplete="off"
          spellCheck={false}
          label={t.translation}
          hint={t.help}
          value={target}
          onChange={(event) => setTarget(event.currentTarget.value)}
          error={target || noRoom ? error : undefined}
          disabled={noRoom}
        />
      )}
      <p>{t.scope}</p>
      <p className="text-ink-muted">{t.permission}</p>
      <div className="flex flex-wrap gap-3">
        <Button type="button" variant="outline" className="min-h-11" onClick={cancel}>
          {t.cancel}
        </Button>
        {reviewing ? (
          <Button type="button" className="min-h-11 max-w-full shrink whitespace-normal" disabled={!!error} onClick={() => !error && submit(body)}>
            {t.confirm}
          </Button>
        ) : (
          <Button type="button" className="min-h-11" disabled={!!error} onClick={() => setReviewing(true)}>
            {t.review}
          </Button>
        )}
      </div>
    </section>
  )
}

export function Unlock({ t, locale }: { t: Copy; locale: string }) {
  const [pair, setPair] = useState<Pair>({ sourceLocale: '', targetLocale: '' })
  const [result, setResult] = useState<Result>('idle')
  const [selection, setSelection] = useState<number | null>(null)
  const pending = useRef<AbortController | null>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const prefix = useId()
  const names = new Intl.DisplayNames(locale, { type: 'language' })
  const same = !!pair.sourceLocale && pair.sourceLocale === pair.targetLocale
  const valid = isSiteLocale(pair.sourceLocale) && isSiteLocale(pair.targetLocale) && !same
  const list = typeof result === 'object' ? result : null
  const selected = list && selection !== null ? list.items[selection] : null
  const denied = result === 'login' || result === 'forbidden'

  useEffect(() => () => pending.current?.abort(), [])
  useEffect(() => {
    if (result !== 'idle' && selection === null) feedback.current?.focus()
  }, [result, selection])

  function request(action: Action) {
    if (pending.current || !valid) return
    const controller = new AbortController()
    pending.current = controller
    setSelection(null)
    const writing = 'body' in action
    setResult(writing ? 'saving' : 'loading')
    // 超时或断开不等于写入失败；清除旧清单与草稿，只能由用户重新查询。
    const failed = writing ? 'unknown' : 'failure'
    const timer = window.setTimeout(() => {
      finish(failed)
      controller.abort()
    }, 30_000)
    controller.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true })
    function finish(next: Result) {
      if (pending.current !== controller || controller.signal.aborted) return
      window.clearTimeout(timer)
      pending.current = null
      setResult(next)
    }
    void exchange(action, controller.signal).then(finish, () => finish(failed))
  }

  function picker(key: keyof Pair, label: string) {
    const id = `${prefix}-${key}`
    return (
      <div className="min-w-0">
        <label htmlFor={id} className="block font-medium">
          {label}
        </label>
        <select
          id={id}
          value={pair[key]}
          disabled={result === 'saving'}
          onChange={(event) => {
            pending.current?.abort()
            pending.current = null
            setSelection(null)
            setResult('idle')
            setPair({ ...pair, [key]: event.currentTarget.value })
          }}
          className="ui-interactive mt-1 min-h-11 w-full rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 py-2"
        >
          <option value="">{t.choose}</option>
          {SITE_LOCALES.map((code) => (
            <option key={code} value={code}>
              {names.of(code === 'zh-CN' ? 'zh-Hans' : code === 'zh-TW' ? 'zh-Hant' : code)} ({code})
            </option>
          ))}
        </select>
      </div>
    )
  }

  const notice = typeof result === 'string' && result !== 'idle' ? t[result] : null
  const alert = denied || result === 'rejected' || result === 'unknown' || result === 'failure'
  return (
    <div className="space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-4 text-sm text-ink shadow-[var(--shadow-card)] md:p-5">
      {!denied && (
        <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2">
          <legend className="mb-3">{t.hint}</legend>
          {picker('sourceLocale', t.source)}
          {picker('targetLocale', t.target)}
        </fieldset>
      )}
      {!selected && !denied && result !== 'saving' && (
        <Button type="button" className="min-h-11" disabled={!valid || result === 'loading'} onClick={() => request({ pair })}>
          {result === 'idle' || result === 'loading' ? t.search : t.reload}
        </Button>
      )}
      {!selected && (
        <div ref={feedback} tabIndex={-1} role={alert ? 'alert' : 'status'} className="scroll-m-6 empty:hidden">
          {same ? t.same : notice}
          {list && (list.items.length ? `${t.count} ${list.items.length}` : t.empty)}
        </div>
      )}
      {result === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {selected ? (
        <Review t={t} pair={pair} sourceTerm={selected.sourceTerm} cancel={() => setSelection(null)} submit={(body) => request({ body })} />
      ) : list && list.items.length > 0 ? (
        <>
          <ul className="divide-y divide-line">
            {list.items.map(({ id, sourceTerm }, index) => (
              <li key={id}>
                <ListItem
                  className="px-0"
                  title={text(sourceTerm, pair.sourceLocale)}
                  trailing={
                    <Button type="button" className="min-h-11" variant="outline" onClick={() => setSelection(index)}>
                      {t.select}
                    </Button>
                  }
                />
              </li>
            ))}
          </ul>
          {list.nextCursor && (
            <Button type="button" variant="outline" className="min-h-11" onClick={() => request({ pair, previous: list })}>
              {t.more}
            </Button>
          )}
        </>
      ) : null}
    </div>
  )
}
