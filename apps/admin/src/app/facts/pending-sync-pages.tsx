'use client'

import { useLocale } from 'next-intl'
import { useEffect, useRef, useState } from 'react'
import { z } from 'zod'
import { Icon } from '@/components/icons'
import { Button } from '@/components/ui/button'

const copy = {
  'zh-CN': {
    title: '待同步的页面',
    detail: '这里列出仍在使用企业档案旧数据的草稿，请逐页核对。',
    version: '草稿版本',
    loading: '加载中…',
    more: '还有草稿尚未检查。',
    next: '继续检查',
    empty: '暂无待同步的页面',
    done: '已检查全部草稿。',
    login: '登录已失效，请重新登录。',
    signIn: '重新登录',
    forbidden: '无权限查看此清单。请联系管理员确认企业档案和页面的查看权限。',
    failure: '未能加载草稿清单，请重试。',
    retry: '重新加载',
  },
  en: {
    title: 'Pages pending sync',
    detail: 'Review drafts that still use earlier figures from your company profile.',
    version: 'Draft version',
    loading: 'Loading…',
    more: 'There are more drafts to check.',
    next: 'Check more',
    empty: 'No pages pending sync',
    done: 'All drafts checked.',
    login: 'Your session has expired. Sign in again.',
    signIn: 'Sign in again',
    forbidden: 'You don’t have permission to view this list. Ask an admin for access to company facts and pages.',
    failure: 'Couldn’t load the drafts. Please try again.',
    retry: 'Reload',
  },
}

const batchSchema = z.object({
  pages: z.array(z.object({ pageId: z.guid(), route: z.string().startsWith('/'), draftVersion: z.int().nonnegative() })),
  nextCursor: z.guid().nullable(),
})
type View = z.infer<typeof batchSchema> & { phase: 'initial' | 'loading' | 'ready' | 'failure' | 'login' | 'forbidden' }
const initial: View = { pages: [], nextCursor: null, phase: 'initial' }

export function PendingSyncPages() {
  const t = copy[useLocale() === 'en' ? 'en' : 'zh-CN']
  const [view, setView] = useState(initial)
  const { phase, pages, nextCursor } = view
  const loading = phase === 'initial' || phase === 'loading'
  const action = useRef<HTMLButtonElement>(null)
  const feedback = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!loading) return
    // 请求中保留原按钮，后续还能用键盘继续；仅当按钮将消失且用户没有移开焦点时转到结果。
    function finish() {
      if (action.current && action.current === document.activeElement) feedback.current?.focus()
    }
    const controller = new AbortController()
    const { signal } = controller
    // 每批共用一个等待期限，收到响应头后不重新计时。超时只允许手动重试原批次。
    const timeout = window.setTimeout(() => {
      controller.abort()
      setView({ phase: 'failure', pages, nextCursor })
    }, 30_000)
    async function read() {
      try {
        const search = nextCursor ? `?after=${encodeURIComponent(nextCursor)}` : ''
        const response = await fetch(`/api/company/pending-sync-pages${search}`, {
          method: 'GET',
          mode: 'same-origin',
          cache: 'no-store',
          signal,
        })
        if (signal.aborted) return
        if (response.status === 401 || response.status === 403) {
          // 翻页期间权限可能已变化，清除已加载的草稿。
          finish()
          setView({ ...initial, phase: response.status === 401 ? 'login' : 'forbidden' })
          return
        }
        if (!response.ok) throw new Error('unavailable')
        const payload = await response.json()
        if (signal.aborted) return
        const batch = batchSchema.parse(payload)
        // #222 按扫描过的草稿推进，空批不代表结束。同一游标不能原地反复翻页。
        if (batch.nextCursor && batch.nextCursor === nextCursor) throw new Error('invalid cursor')
        if (!batch.nextCursor) finish()
        setView({ phase: 'ready', pages: [...pages, ...batch.pages], nextCursor: batch.nextCursor })
      } catch {
        if (!signal.aborted) setView({ phase: 'failure', pages, nextCursor })
      } finally {
        window.clearTimeout(timeout)
      }
    }
    void read()
    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [loading, pages, nextCursor])

  const error = phase === 'failure' || phase === 'login' || phase === 'forbidden'
  const empty = phase === 'ready' && !nextCursor && pages.length === 0
  return (
    <section aria-labelledby="pending-sync-title" className="md:mt-6">
      <h2 id="pending-sync-title" className="text-xl font-bold">
        {t.title}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{t.detail}</p>
      {pages.length > 0 && (
        <ul className="mt-4 divide-y divide-line rounded-[var(--radius-card)] border border-line bg-surface shadow-[var(--shadow-card)]">
          {pages.map(({ pageId, route, draftVersion }) => (
            <li key={pageId} className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-4">
              <bdi className="min-w-0 font-medium [overflow-wrap:anywhere]">{route}</bdi>
              <span className="shrink-0 text-ink-muted">
                {t.version} {draftVersion}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div ref={feedback} tabIndex={-1} className="mt-4">
        <div role="status" className="text-sm text-ink-muted">
          {loading && t.loading}
          {phase === 'ready' && (nextCursor ? t.more : !empty && t.done)}
          {empty && (
            <div className="flex flex-col items-center gap-3 rounded-[var(--radius-card)] border border-line bg-surface px-4 py-10 text-ink">
              <Icon name="check" size={20} />
              <p className="font-medium">{t.empty}</p>
            </div>
          )}
        </div>
        {error && (
          <p role="alert" className="flex items-start gap-2 rounded-[var(--radius-control)] bg-danger-soft p-3 text-sm">
            <Icon name="alertTriangle" className="mt-0.5 shrink-0 text-danger" />
            {t[phase]}
          </p>
        )}
      </div>
      {phase === 'login' && (
        <Button asChild className="mt-3 min-h-11">
          <a href="/login">{t.signIn}</a>
        </Button>
      )}
      {(phase === 'loading' || phase === 'failure' || (phase === 'ready' && nextCursor)) && (
        <Button
          ref={action}
          type="button"
          variant="outline"
          className="mt-3 min-h-11"
          aria-disabled={loading}
          onClick={() => {
            if (!loading) setView({ ...view, phase: 'loading' })
          }}
        >
          {loading ? t.loading : phase === 'failure' ? t.retry : t.next}
        </Button>
      )}
    </section>
  )
}
