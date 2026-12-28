'use client'

// Says on the merchant's own screens whether buyers see a fact, and lets a field of their own be switched.
import { useState } from 'react'
import { isInternalCostKey } from '@/lib/fact-evidence-rule'

const COPY = {
  en: {
    internal: 'Internal, not shown to buyers',
    shown: 'Shown to buyers',
    yes: 'Yes',
    no: 'No',
    saved: 'Saved. A published site changes when you publish again.',
    failed: 'Not saved. Try again.',
  },
  'zh-CN': {
    internal: '内部信息，不对买家显示',
    shown: '对买家显示',
    yes: '是',
    no: '否',
    saved: '已保存。已发布的网站要重新发布后才会改变。',
    failed: '没有保存，请重试。',
  },
}

export function InternalFactLabel({
  attributeKey,
  name,
  locale,
  shown,
  canWrite = false,
  onSaved,
}: {
  attributeKey: string
  name?: string | undefined
  locale: string
  /** For a field of the merchant's own: what applies now. Undefined: a fact without a definition, by the rule. */
  shown?: boolean | undefined
  canWrite?: boolean | undefined
  onSaved?: ((attributeKey: string, shown: boolean) => void) | undefined
}) {
  const t = COPY[locale === 'en' ? 'en' : 'zh-CN']
  const [state, setState] = useState<'ready' | 'saving' | 'saved' | 'failed'>('ready')
  const internal = shown === undefined ? isInternalCostKey(attributeKey) || isInternalCostKey(name ?? '') : !shown

  async function save(next: boolean) {
    setState('saving')
    const res = await fetch('/api/catalog/custom-attributes', {
      method: 'PATCH',
      mode: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: attributeKey, buyerVisible: next }),
    }).catch(() => null)
    setState(res?.ok ? 'saved' : 'failed')
    if (res?.ok) onSaved?.(attributeKey, next)
  }

  return (
    <>
      {internal && (
        <span data-internal-fact="" className="mt-0.5 block text-xs font-medium text-warn">
          {t.internal}
        </span>
      )}
      {shown !== undefined && canWrite && (
        <label className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
          {t.shown}
          <select
            className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line-strong bg-surface px-2 text-base text-ink md:min-h-9 md:text-xs"
            value={shown ? 'yes' : 'no'}
            disabled={state === 'saving'}
            onChange={(event) => void save(event.currentTarget.value === 'yes')}
          >
            <option value="yes">{t.yes}</option>
            <option value="no">{t.no}</option>
          </select>
        </label>
      )}
      <span role="status" className="block text-xs text-ink-muted empty:hidden">
        {state === 'saved' ? t.saved : state === 'failed' ? t.failed : ''}
      </span>
    </>
  )
}
