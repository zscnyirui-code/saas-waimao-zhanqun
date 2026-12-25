/** A list that holds only its newest records says so, and searches the rest on the server. Plain GET form, no script. */
export function ListCap({
  locale,
  shown,
  total,
  query,
  action,
}: {
  readonly locale: string
  readonly shown: number
  readonly total: number
  readonly query: string
  readonly action: string
}) {
  if (!query && total <= shown) return null
  const en = locale === 'en'
  const count = (n: number) => n.toLocaleString(en ? 'en-US' : 'zh-CN')
  return (
    <search className="mb-3 block space-y-2" data-list-cap>
      <p className="text-sm text-ink-muted" role="status">
        {query
          ? en
            ? `${count(total)} records match. Showing ${count(shown)}.`
            : `共 ${count(total)} 条匹配记录，显示 ${count(shown)} 条。`
          : en
            ? `Showing the newest ${count(shown)} of ${count(total)}. Search to find older records.`
            : `仅显示最新的 ${count(shown)} 条，共 ${count(total)} 条。更早的记录请用搜索查找。`}
      </p>
      <form action={action} method="get" className="flex flex-wrap gap-2">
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
          <a href={action} className="ui-interactive inline-flex min-h-11 items-center px-3 text-sm font-medium text-brand underline">
            {en ? 'Clear' : '清除'}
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
