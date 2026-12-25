'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export interface InboxTotals {
  readonly total: number
  readonly statusCounts: Readonly<Record<'NEW' | 'QUOTED' | 'NEGOTIATING' | 'WON' | 'SPAM', number>>
}

export function inboxUrl(query: string, status = ''): string {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  if (status) params.set('status', status)
  return params.size ? `/api/merchant/inquiries?${params}` : '/api/merchant/inquiries'
}

/** Search over every inquiry on the server, and the notice that the inbox holds only the newest ones */
export function InboxSearch({
  locale,
  shown,
  total,
  query,
  onSearch,
}: {
  readonly locale: string
  readonly shown: number
  readonly total: number
  readonly query: string
  readonly onSearch: (query: string) => void
}) {
  const en = locale === 'en'
  const [term, setTerm] = useState(query)
  const count = (n: number) => n.toLocaleString(en ? 'en-US' : 'zh-CN')
  return (
    <search className="block space-y-2" data-inbox-search>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          onSearch(term.trim())
        }}
      >
        <Input
          type="search"
          maxLength={100}
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          aria-label={en ? 'Search all inquiries' : '搜索全部询盘'}
          placeholder={en ? 'Search all inquiries' : '搜索全部询盘'}
          className="min-h-11 min-w-0 flex-1"
        />
        <Button type="submit" variant="outline" className="min-h-11">
          {en ? 'Search all' : '搜索全部'}
        </Button>
      </form>
      {query || total > shown ? (
        <p className="text-sm text-ink-muted" role="status">
          {query
            ? en
              ? `${count(total)} inquiries match "${query}". Showing ${count(shown)}.`
              : `“${query}”匹配 ${count(total)} 条询盘，显示 ${count(shown)} 条。`
            : en
              ? `Showing the newest ${count(shown)} of ${count(total)}. Search to find older inquiries.`
              : `仅显示最新的 ${count(shown)} 条，共 ${count(total)} 条。更早的询盘请用搜索查找。`}
        </p>
      ) : null}
    </search>
  )
}
