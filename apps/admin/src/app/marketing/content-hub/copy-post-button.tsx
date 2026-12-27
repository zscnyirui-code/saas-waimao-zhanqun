'use client'

import { useEffect, useRef, useState } from 'react'

export function CopyPostButton(props: { readonly text: string; readonly copyLabel: string; readonly copiedLabel: string; readonly failedLabel: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [])

  const handleCopy = async () => {
    if (timerRef.current) clearTimeout(timerRef.current)
    let ok = false
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(props.text)
        ok = true
      }
    } catch {
      ok = false
    }
    if (!ok && typeof document !== 'undefined') {
      try {
        const area = document.createElement('textarea')
        area.value = props.text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        ok = document.execCommand('copy')
        document.body.removeChild(area)
      } catch {
        ok = false
      }
    }
    setState(ok ? 'copied' : 'failed')
    timerRef.current = setTimeout(() => setState('idle'), 2000)
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={handleCopy}
        className="ui-interactive inline-flex min-h-9 items-center rounded-[var(--radius-control)] border border-line-strong bg-surface px-2.5 text-xs font-medium text-ink hover:bg-surface-hover"
      >
        {state === 'copied' ? props.copiedLabel : state === 'failed' ? props.failedLabel : props.copyLabel}
      </button>
      <span role="status" aria-live="polite" className="sr-only">
        {state === 'copied' ? props.copiedLabel : state === 'failed' ? props.failedLabel : ''}
      </span>
    </span>
  )
}
