'use client'

import { useTranslations } from 'next-intl'
import { useEffect, useState } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import type zhCN from './messages/zh-CN.json'

// 只读服务端给出的渠道与十进制计数，不换算成本地日、不重排或补齐缺失的渠道。
const source = z.strictObject({
  channel: z.enum(['DIRECT', 'ORGANIC_SEARCH', 'PAID', 'SOCIAL', 'EMAIL', 'REFERRAL', 'OTHER']),
  views: z.string().regex(/^(0|[1-9][0-9]*)$/),
})
const responseSchema = z.strictObject({
  sources: z
    .array(source)
    .max(7)
    .refine((rows) => new Set(rows.map((row) => row.channel)).size === rows.length),
})
type Result = 'loading' | 'unauthenticated' | 'forbidden' | 'failed' | z.infer<typeof source>[]

async function readSources(signal: AbortSignal): Promise<Result> {
  const response = await fetch('/api/analytics/traffic-sources', { cache: 'no-store', mode: 'same-origin', redirect: 'error', signal })
  if (response.status === 401) return 'unauthenticated'
  if (response.status === 403) return 'forbidden'
  if (response.status !== 200) return 'failed'
  const parsed = responseSchema.safeParse(await response.json())
  return parsed.success ? parsed.data.sources : 'failed'
}

export function TrafficSources({ copy }: { copy: typeof zhCN }) {
  const t = useTranslations()
  const [result, setResult] = useState<Result>('loading')

  useEffect(() => {
    if (result !== 'loading') return
    const controller = new AbortController()
    const { signal } = controller
    void readSources(signal).then(
      (rows) => {
        if (!signal.aborted) setResult(rows)
      },
      () => {
        if (!signal.aborted) setResult('failed')
      },
    )
    return () => controller.abort()
  }, [result])

  if (result === 'loading' || result.length === 0) {
    return (
      <p role="status" className="mt-5 text-sm text-ink-muted">
        {result === 'loading' ? t('common.loading') : copy.empty}
      </p>
    )
  }
  if (typeof result === 'string') {
    return (
      <div className="mt-5 space-y-3 text-sm">
        <p role="alert">{copy[result]}</p>
        {result === 'unauthenticated' && (
          <Button asChild variant="outline">
            <a href="/login">{t('auth.signIn')}</a>
          </Button>
        )}
        {result === 'failed' && (
          <Button type="button" variant="outline" onClick={() => setResult('loading')}>
            {t('common.retry')}
          </Button>
        )}
      </div>
    )
  }

  return (
    <table className="mt-4 w-full table-fixed text-sm">
      <caption className="sr-only">{copy.title}</caption>
      <thead className="text-ink-muted">
        <tr>
          <th scope="col" className="w-2/5 py-2 text-left font-medium">
            {copy.channel}
          </th>
          <th scope="col" className="py-2 text-right font-medium">
            {copy.views}
          </th>
        </tr>
      </thead>
      <tbody>
        {result.map(({ channel, views }) => (
          <tr key={channel} className="border-t border-line">
            <th scope="row" className="py-3 pr-2 text-left font-normal">
              {copy.channels[channel]}
            </th>
            <td className="py-3 text-right font-medium tabular-nums [overflow-wrap:anywhere]">{views}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
