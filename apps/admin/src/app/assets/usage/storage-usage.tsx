'use client'

import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { DataRow } from '@/components/ui/data-row'
import type zhCN from './zh-CN.json'

// PR 457 的字节数可能超过 bigint；仅显示完整原串，不在浏览器求和或换算。
const bytes = z.string().regex(/^(0|[1-9][0-9]*)$/)
const usage = z.strictObject({ assetBytes: bytes, renditionBytes: bytes, totalBytes: bytes })
type Result = z.infer<typeof usage> | 'loading' | 'login' | 'forbidden' | 'unavailable'

async function readUsage(signal: AbortSignal): Promise<Result> {
  const response = await fetch('/api/merchant/assets/storage-usage', { mode: 'same-origin', cache: 'no-store', redirect: 'error', signal })
  if (response.status === 401) return 'login'
  if (response.status === 403) return 'forbidden'
  if (response.status !== 200) return 'unavailable'
  const parsed = usage.safeParse(await response.json())
  return parsed.success ? parsed.data : 'unavailable'
}

export function StorageUsage({ t }: { t: typeof zhCN }) {
  const [result, setResult] = useState<Result>('loading')
  const loading = result === 'loading'
  const action = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!loading) return
    const controller = new AbortController()
    const { signal } = controller
    const timeout = window.setTimeout(() => {
      controller.abort()
      setResult('unavailable')
    }, 30_000)
    void readUsage(signal).then(
      (next) => {
        if (signal.aborted) return
        // 仅当刷新控件即将消失且用户未移开焦点时，才将焦点移到反馈区。
        if ((next === 'login' || next === 'forbidden') && action.current === document.activeElement) feedback.current?.focus()
        setResult(next)
      },
      () => {
        if (!signal.aborted) setResult('unavailable')
      },
    )
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [loading])

  return (
    <section aria-labelledby="usage-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="usage-heading" className="text-base font-medium">
          {t.unit}
        </h2>
        {result !== 'login' && result !== 'forbidden' && (
          <Button
            ref={action}
            type="button"
            variant="outline"
            className="min-h-11"
            aria-disabled={loading}
            onClick={loading ? undefined : () => setResult('loading')}
          >
            {result === 'unavailable' ? t.retry : t.refresh}
          </Button>
        )}
      </div>
      <p className="text-sm text-ink-muted">{t.scope}</p>
      <div ref={feedback} tabIndex={-1}>
        <div role="status" className="space-y-2 tabular-nums [overflow-wrap:anywhere]">
          {loading && <p className="text-sm text-ink-muted">{t.loading}</p>}
          {typeof result === 'object' && (
            <>
              <DataRow label={t.assets} value={result.assetBytes} />
              <DataRow label={t.renditions} value={result.renditionBytes} />
              <DataRow label={t.total} value={result.totalBytes} />
            </>
          )}
        </div>
        {typeof result === 'string' && !loading && (
          <p role="alert" className="text-sm">
            {t[result]}
          </p>
        )}
      </div>
      {result === 'login' && (
        <Button asChild variant="outline" className="min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
    </section>
  )
}
