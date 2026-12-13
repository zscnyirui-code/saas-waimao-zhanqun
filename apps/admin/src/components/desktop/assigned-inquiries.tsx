import { useRef, useState } from 'react'
import type { AssignedResult, readAssignedAction } from '@/app/inquiries/assigned-action'
import { Button } from '@/components/ui/button'

type View = AssignedResult | { kind: 'loading' }

// 每次显式操作只读一页。关闭即丢弃游标、快照与在途结果，不跨视图缓存。
export function useAssignedInquiries(read: typeof readAssignedAction | undefined) {
  const [view, setView] = useState<View | null>(null)
  const current = useRef<symbol | null>(null)

  function close() {
    current.current = null
    setView(null)
  }

  async function load(after?: string) {
    if (!read || current.current) return
    const request = Symbol()
    current.current = request
    setView({ kind: 'loading' })
    let result: AssignedResult
    try {
      result = after === undefined ? await read() : await read(after)
    } catch {
      result = { kind: 'unavailable' }
    }
    if (current.current !== request) return
    current.current = null
    setView(result)
  }

  return { view, load, close }
}

const zh = {
  title: '分配给我的询盘',
  note: '只读摘要，每页最多 20 条。刷新将返回第一页。',
  refresh: '刷新',
  next: '下一页',
  loading: '正在读取询盘…',
  empty: '本页没有分配给你的询盘。',
  signedOut: '登录已失效，请重新登录。',
  forbidden: '你没有权限查看这些询盘。',
  cursor: '分页位置已失效，请刷新后重新查看。',
  unavailable: '暂时无法读取询盘，请稍后刷新。',
  headings: ['询盘编号', '状态', '渠道', '收件时间 (UTC)'],
  statuses: { NEW: '新询盘', IN_PROGRESS: '处理中', QUOTED: '已报价', NEGOTIATING: '洽谈中', WON: '成交', LOST: '流失' },
  channels: {
    WEB_FORM: '网站表单',
    WEB_CHAT: '网站聊天',
    EMAIL: '邮件',
    WHATSAPP: 'WhatsApp',
    TELEGRAM: 'Telegram',
    ZALO: 'Zalo',
    TRADE_SHOW: '展会',
    MANUAL: '手动录入',
  },
}
const en = {
  title: 'Inquiries assigned to me',
  note: 'Read-only summaries, up to 20 per page. Refresh returns to the first page.',
  refresh: 'Refresh',
  next: 'Next page',
  loading: 'Loading inquiries…',
  empty: 'No inquiries assigned to you on this page.',
  signedOut: 'Your session has expired. Please sign in again.',
  forbidden: 'You do not have permission to view these inquiries.',
  cursor: 'The page position is invalid. Refresh to start again.',
  unavailable: 'Inquiries are unavailable. Try refreshing later.',
  headings: ['Inquiry ID', 'Status', 'Channel', 'Received (UTC)'],
  statuses: { NEW: 'New', IN_PROGRESS: 'In progress', QUOTED: 'Quoted', NEGOTIATING: 'Negotiating', WON: 'Won', LOST: 'Lost' },
  channels: {
    WEB_FORM: 'Web form',
    WEB_CHAT: 'Web chat',
    EMAIL: 'Email',
    WHATSAPP: 'WhatsApp',
    TELEGRAM: 'Telegram',
    ZALO: 'Zalo',
    TRADE_SHOW: 'Trade show',
    MANUAL: 'Manual entry',
  },
} satisfies typeof zh

export function AssignedInquiries({ locale, view, load }: { locale: string; view: View; load: (after?: string) => void }) {
  const t = locale === 'en' ? en : zh
  const title = useRef<HTMLHeadingElement>(null)
  const after = view.kind === 'page' ? view.nextCursor : null
  return (
    <div className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] xl:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 ref={title} tabIndex={-1} className="type-h3 text-ink">
          {t.title}
        </h2>
        <Button type="button" variant="outline" aria-disabled={view.kind === 'loading'} onClick={() => load()}>
          {t.refresh}
        </Button>
      </div>
      <p className="type-caption text-ink-muted">{t.note}</p>
      {view.kind === 'loading' ? (
        <p role="status">{t.loading}</p>
      ) : view.kind !== 'page' ? (
        <p role="alert" className="text-danger">
          {t[view.kind]}
        </p>
      ) : view.items.length === 0 ? (
        <p role="status">{t.empty}</p>
      ) : (
        <table className="type-body w-full table-fixed text-left text-ink [overflow-wrap:anywhere]">
          <caption className="sr-only">{t.title}</caption>
          <thead>
            <tr>
              {t.headings.map((label) => (
                <th className="type-caption py-2 pr-3 text-ink-muted" scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.items.map(({ id, status, channel, receivedAtIso }) => (
              <tr key={id} className="border-t border-line align-top">
                <th scope="row" className="py-3 pr-3 font-normal">
                  {id}{' '}
                </th>
                <td className="py-3 pr-3">{t.statuses[status]} </td>
                <td className="py-3 pr-3">{Object.hasOwn(t.channels, channel) ? t.channels[channel as keyof typeof t.channels] : '—'} </td>
                <td className="py-3 tabular-nums">
                  <time dateTime={receivedAtIso}>{receivedAtIso.slice(0, 19).replace('T', ' ')}</time>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {after ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            title.current?.focus()
            load(after)
          }}
        >
          {t.next}
        </Button>
      ) : null}
    </div>
  )
}
