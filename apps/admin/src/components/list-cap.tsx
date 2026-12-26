/** Records shown on one page of the inbox, the quote list and the order list */
export const LIST_PAGE_SIZE = 200

/** A page number typed into the address: a whole number from 1 */
export function pageNumber(raw: unknown): number {
  return Math.min(Math.max(Math.trunc(Number(raw)) || 1, 1), 10_000)
}

/** What the address asks a list to show, as the trailing arguments of its loader; empty for the plain first page */
export function listArgs(q: unknown, page: unknown): [search?: string, page?: number] {
  const query = typeof q === 'string' ? q.trim() : ''
  const at = pageNumber(page)
  return query || at > 1 ? [query, at] : []
}

/** The search and page of the address bar, for a reload that must stay on them */
export function listQuery(): string {
  const from = new URLSearchParams(globalThis.window?.location?.search ?? '')
  const to = new URLSearchParams()
  for (const key of ['q', 'page', 'status']) {
    const value = from.get(key)
    if (value) to.set(key, value)
  }
  return to.size ? `?${to}` : ''
}

/** A list longer than one page says so, pages through the rest and searches them on the server. Links and a GET form, no script. */
export function ListCap({
  locale,
  shown,
  total,
  page,
  query,
  action,
  keep = {},
}: {
  readonly locale: string
  readonly shown: number
  readonly total: number
  readonly page: number
  readonly query: string
  readonly action: string
  /** Other parameters of the page that searching and paging must not drop */
  readonly keep?: Readonly<Record<string, string>>
}) {
  if (!query && page === 1 && total <= shown) return null
  const en = locale === 'en'
  const count = (n: number) => n.toLocaleString(en ? 'en-US' : 'zh-CN')
  const from = shown ? (page - 1) * LIST_PAGE_SIZE + 1 : 0
  const to = shown ? from + shown - 1 : 0
  const href = (target: number) => {
    const params = new URLSearchParams(keep)
    if (query) params.set('q', query)
    if (target > 1) params.set('page', String(target))
    return params.size ? `${action}?${params}` : action
  }
  const clear = new URLSearchParams(keep)
  const link = 'ui-interactive inline-flex min-h-11 items-center px-3 text-sm font-medium text-brand underline'
  return (
    <search className="mb-3 block space-y-2" data-list-cap>
      <p className="text-sm text-ink-muted" role="status">
        {en
          ? `${query ? 'Matching records' : 'Records, newest first'}: ${count(from)}-${count(to)} of ${count(total)}.`
          : `${query ? '匹配记录' : '记录（从新到旧）'}：第 ${count(from)}-${count(to)} 条，共 ${count(total)} 条。`}
      </p>
      <form action={action} method="get" className="flex flex-wrap gap-2">
        {Object.entries(keep).map(([name, value]) => (
          <input key={name} type="hidden" name={name} value={value} />
        ))}
        <input
          type="search"
          name="q"
          maxLength={100}
          defaultValue={query}
          aria-label={en ? 'Search all records' : '搜索全部记录'}
          placeholder={en ? 'Search all records' : '搜索全部记录'}
          className="min-h-11 min-w-0 flex-1 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink"
        />
        <button
          type="submit"
          className="ui-interactive min-h-11 rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm font-medium text-ink"
        >
          {en ? 'Search all' : '搜索全部'}
        </button>
        {query ? (
          <a href={clear.size ? `${action}?${clear}` : action} className={link}>
            {en ? 'Clear' : '清除'}
          </a>
        ) : null}
        {page > 1 ? (
          <a href={href(page - 1)} rel="prev" className={link}>
            {en ? 'Newer' : '较新的记录'}
          </a>
        ) : null}
        {shown && to < total ? (
          <a href={href(page + 1)} rel="next" className={link}>
            {en ? 'Older' : '更早的记录'}
          </a>
        ) : null}
      </form>
    </search>
  )
}

/** `%term%` for ILIKE with the wildcards in the term taken literally; null when there is nothing to search */
export function likeTerm(query: string | undefined): string | null {
  const term = query?.trim().slice(0, 100)
  return term ? `%${term.replace(/[\\%_]/g, '\\$&')}%` : null
}
