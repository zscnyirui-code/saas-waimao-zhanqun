'use client'

import { inquiryMachine } from '@platform/core/state-machines'
import { useState } from 'react'
import { LIST_PAGE_SIZE, listQuery, pageNumber } from '@/components/list-cap'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export interface InboxTotals {
  readonly total: number
  readonly matched: number
  readonly statusCounts: Readonly<Record<'NEW' | 'QUOTED' | 'NEGOTIATING' | 'WON' | 'SPAM', number>>
}

/** `true`: only the unanswered ones; `'new-messages'`: only those where the buyer wrote after the last reply */
export type InboxNarrow = boolean | 'new-messages'

export function inboxUrl(query: string, status = '', page = 1, unanswered: InboxNarrow = false): string {
  const params = new URLSearchParams()
  if (unanswered) params.set(unanswered === 'new-messages' ? 'newMessages' : 'unanswered', '1')
  if (query) params.set('q', query)
  if (status) params.set('status', status)
  if (page > 1) params.set('page', String(page))
  return params.size ? `/api/merchant/inquiries?${params}` : '/api/merchant/inquiries'
}

const isStoredStatus = (value: string | null): boolean => (inquiryMachine.states as readonly string[]).includes(value ?? '')

/**
 * The inbox lives in the page, so its search and page are kept in the address for a browser reload or back.
 * `status` is the list that filters by one stored status; a caller without that filter leaves it out.
 * `unanswered` is written as `status=unreplied`, the address the home page links to.
 */
export function rememberInbox(query: string, page: number, status?: string, unanswered?: InboxNarrow): void {
  if (!globalThis.window?.history?.replaceState) return
  const url = new URL(window.location.href)
  const keep = status !== undefined && isStoredStatus(status)
  // other values of `status` in an address are not ours to remove
  const drop = status !== undefined && !keep && isStoredStatus(url.searchParams.get('status'))
  const before = url.search
  if (keep) url.searchParams.set('status', status)
  else if (drop) url.searchParams.delete('status')
  if (query) url.searchParams.set('q', query)
  else url.searchParams.delete('q')
  if (page > 1) url.searchParams.set('page', String(page))
  else url.searchParams.delete('page')
  if (unanswered) {
    const [param, value] = unanswered === 'new-messages' ? (['newMessages', 'new-messages'] as const) : (['unanswered', 'unreplied'] as const)
    url.searchParams.delete(param)
    if (url.searchParams.get('status') === value) url.searchParams.delete('status')
    if (url.searchParams.has('status')) url.searchParams.set(param, '1')
    else url.searchParams.set('status', value)
  }
  if (url.search !== before) window.history.replaceState(null, '', url)
}

/** Takes the unanswered filter out of the address when the member removes it */
export function forgetUnanswered(): void {
  if (!globalThis.window?.history?.replaceState) return
  const url = new URL(window.location.href)
  url.searchParams.delete('unanswered')
  url.searchParams.delete('newMessages')
  if (['unreplied', 'new-messages'].includes(url.searchParams.get('status') ?? '')) url.searchParams.delete('status')
  window.history.replaceState(null, '', url)
}

export function rememberedInbox(): { readonly query: string; readonly page: number } | null {
  const params = new URLSearchParams(listQuery())
  if (!params.has('q') && !params.has('page')) return null
  return { query: params.get('q') ?? '', page: pageNumber(params.get('page')) }
}

export function rememberedStatus(): string {
  const value = new URLSearchParams(listQuery()).get('status')
  return value && isStoredStatus(value) ? value : ''
}

// Kept while the app stays loaded, so a page opened directly has none.
let openedFrom = ''

/** Called when an inquiry is opened from the list, before the address changes */
export function rememberInboxAddress(): void {
  openedFrom = window.location.pathname === '/inquiries' ? `/inquiries${window.location.search}` : ''
}

/** Where "back to inquiries" goes: the list the inquiry was opened from, else the plain list */
export function inboxReturnHref(): string {
  return openedFrom || '/inquiries'
}

/** Says that the list holds only unanswered inquiries, or only new buyer messages, and takes that filter off */
export function UnansweredFilter({ locale, onRemove, only }: { readonly locale: string; readonly onRemove: () => void; readonly only?: InboxNarrow }) {
  const en = locale === 'en'
  const name = only === 'new-messages' ? (en ? 'New buyer messages' : '买家新消息') : en ? 'Unanswered' : '未回复'
  return (
    <p data-unanswered-filter="" role="status" className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
      <span>{en ? 'Showing only:' : '当前只显示：'}</span>
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        data-action="remove-unanswered"
        aria-label={en ? `Remove filter: ${name}` : `移除筛选：${name}`}
        onClick={onRemove}
      >
        {name} <span aria-hidden="true">×</span>
      </Button>
    </p>
  )
}

/** Search over every inquiry on the server, and paging when there is more than one page of them */
export function InboxSearch({
  locale,
  shown,
  total,
  matched,
  query,
  page,
  onSearch,
  onPage,
}: {
  readonly locale: string
  readonly shown: number
  readonly total: number
  readonly matched: number
  readonly query: string
  readonly page: number
  readonly onSearch: (query: string) => void
  readonly onPage: (page: number) => void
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
      {query || page > 1 || total > LIST_PAGE_SIZE ? (
        <p className="text-sm text-ink-muted" role="status">
          {query
            ? en
              ? `${count(total)} inquiries match "${query}".`
              : `“${query}”匹配 ${count(total)} 条询盘。`
            : en
              ? `${count(total)} inquiries in all.`
              : `共 ${count(total)} 条询盘。`}{' '}
          {shown ? (en ? `Page ${count(page)}, newest first.` : `第 ${count(page)} 页，从新到旧。`) : en ? 'Nothing on this page.' : '本页没有记录。'}
        </p>
      ) : null}
      {page > 1 || matched > LIST_PAGE_SIZE ? (
        <div className="flex gap-2">
          <Button type="button" variant="outline" className="min-h-11" disabled={page <= 1} onClick={() => onPage(page - 1)} data-action="inbox-newer">
            {en ? 'Newer' : '较新的询盘'}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={!shown || page * LIST_PAGE_SIZE >= matched}
            onClick={() => onPage(page + 1)}
            data-action="inbox-older"
          >
            {en ? 'Older' : '更早的询盘'}
          </Button>
        </div>
      ) : null}
    </search>
  )
}
