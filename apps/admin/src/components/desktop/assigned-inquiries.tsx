import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { AssignedResult, AssignedStatus, readAssignedAction } from '@/app/inquiries/assigned-action'
import type { MessageResult, readMessageAction } from '@/app/inquiries/message-action'
import { Button } from '@/components/ui/button'
import { SegmentedControl, SegmentedControlItem } from '@/components/ui/segmented-control'

type View = (AssignedResult | { kind: 'loading' }) & { filter?: AssignedStatus }

// 每次显式操作只读一页。关闭即丢弃游标、快照与在途结果，不跨视图缓存。
export function useAssignedInquiries(read: typeof readAssignedAction | undefined) {
  const [view, setView] = useState<View | null>(null)
  const current = useRef<{ filter?: AssignedStatus } | null>(null)

  useEffect(
    () => () => {
      current.current = null
    },
    [],
  )

  function close() {
    current.current = null
    setView(null)
  }

  async function load(after?: string, filter?: AssignedStatus) {
    // 同一筛选不重复读取；换态立即取代在途请求，切回原状态也不接纳旧响应。
    if (!read || (current.current && current.current.filter === filter)) return
    const request = { filter }
    current.current = request
    setView({ kind: 'loading', filter })
    let result: AssignedResult
    try {
      if (filter !== undefined) result = await read(after, filter)
      else result = after === undefined ? await read() : await read(after)
    } catch {
      result = { kind: 'unavailable' }
    }
    if (current.current !== request) return
    current.current = null
    setView({ ...result, filter })
  }

  return { view, load, close }
}

const zh = {
  message: {
    heading: '原文',
    open: '查看原文',
    close: '收起原文',
    loading: '正在读取询盘原文…',
    ready: '已加载询盘原文。',
    forbidden: '你没有权限查看询盘原文。',
    missing: '这条询盘不在你的分单范围内。',
    unavailable: '暂时无法读取询盘原文，请稍后重新打开。',
  },
  title: '分配给我的询盘',
  all: '全部',
  filterLabel: '按状态筛选分配给我的询盘',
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
  message: {
    heading: 'Message',
    open: 'View message',
    close: 'Close message',
    loading: 'Loading message…',
    ready: 'Original message loaded.',
    forbidden: 'You don’t have permission to read this message.',
    missing: 'This inquiry is not assigned to you.',
    unavailable: 'Could not load the message. Please reopen it later.',
  },
  title: 'Inquiries assigned to me',
  all: 'All',
  filterLabel: 'Filter my assigned inquiries by status',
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

const statusKeys = Object.keys(zh.statuses) as AssignedStatus[]
type ReadMessage = typeof readMessageAction
type Detail = { id: string; result: MessageResult | { kind: 'loading' } }

function useOriginalMessage(read: ReadMessage | undefined) {
  const [detail, setDetail] = useState<Detail | null>(null)
  const current = useRef<{ id: string } | null>(null)

  useEffect(
    () => () => {
      current.current = null
    },
    [],
  )

  function close() {
    current.current = null
    setDetail(null)
  }

  async function toggle(id: string) {
    if (!read) return
    if (current.current?.id === id) return close()
    // 同一条关闭后再打开也要重新读取，只接纳本次操作的返回。
    const request = { id }
    current.current = request
    setDetail({ id, result: { kind: 'loading' } })
    let result: MessageResult
    try {
      result = await read(id)
    } catch {
      result = { kind: 'unavailable' }
    }
    if (current.current === request) setDetail({ id, result })
  }

  return { detail, toggle, close }
}

export function AssignedInquiries({
  locale,
  view,
  load,
  readMessageAction,
}: {
  locale: string
  view: View
  load: (after?: string, filter?: AssignedStatus) => void
  readMessageAction?: ReadMessage
}) {
  const message = useOriginalMessage(readMessageAction)
  const panel = useId()
  function changePage(after?: string) {
    message.close()
    load(after, view.filter)
  }
  function changeFilter(value: string) {
    const filter = statusKeys.find((key) => key === value)
    if (value !== 'all' && !filter) return
    message.close()
    load(undefined, filter)
  }
  const t = locale === 'en' ? en : zh
  const title = useRef<HTMLHeadingElement>(null)
  const after = view.kind === 'page' ? view.nextCursor : null
  return (
    <div className="min-w-0 space-y-4 rounded-[var(--radius-card)] border border-line bg-surface p-5 shadow-[var(--shadow-card)] xl:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 ref={title} tabIndex={-1} className="type-h3 text-ink">
          {t.title}
        </h2>
        <Button type="button" variant="outline" aria-disabled={view.kind === 'loading'} onClick={() => changePage()}>
          {t.refresh}
        </Button>
      </div>
      <SegmentedControl aria-label={t.filterLabel} value={view.filter ?? 'all'} onValueChange={changeFilter} className="max-w-full flex-wrap">
        <SegmentedControlItem value="all">{t.all}</SegmentedControlItem>
        {statusKeys.map((status) => (
          <SegmentedControlItem key={status} value={status} className="whitespace-nowrap">
            {t.statuses[status]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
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
              {(readMessageAction ? [...t.headings, t.message.heading] : t.headings).map((label) => (
                <th className="type-caption py-2 pr-3 text-ink-muted" scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.items.map(({ id, status, channel, receivedAtIso }, index) => {
              const result = message.detail?.id === id ? message.detail.result : null
              const label = `${panel}-row-${index}`
              return (
                <Fragment key={id}>
                  <tr className="border-t border-line align-top">
                    <th id={label} scope="row" className="py-3 pr-3 font-normal">
                      {id}{' '}
                    </th>
                    <td className="py-3 pr-3">{t.statuses[status]} </td>
                    <td className="py-3 pr-3">{Object.hasOwn(t.channels, channel) ? t.channels[channel as keyof typeof t.channels] : '—'} </td>
                    <td className="py-3 tabular-nums">
                      <time dateTime={receivedAtIso}>{receivedAtIso.slice(0, 19).replace('T', ' ')}</time>
                    </td>
                    {readMessageAction && (
                      <td className="py-2 pl-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-11 max-w-full whitespace-normal"
                          aria-describedby={label}
                          aria-expanded={!!result}
                          aria-controls={result ? panel : undefined}
                          onClick={() => void message.toggle(id)}
                        >
                          {result ? t.message.close : t.message.open}
                        </Button>
                      </td>
                    )}
                  </tr>
                  {result && (
                    <tr>
                      <td colSpan={5} id={panel} className="rounded-[var(--radius-control)] bg-canvas p-4">
                        {result.kind === 'ready' ? (
                          <>
                            <span role="status" className="sr-only">
                              {t.message.ready}
                            </span>
                            <bdi dir="auto" translate="no" className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                              {result.text}
                            </bdi>
                          </>
                        ) : result.kind === 'loading' ? (
                          <p role="status">{t.message.loading}</p>
                        ) : (
                          <p role="alert" className="text-danger">
                            {result.kind === 'signedOut' ? t.signedOut : t.message[result.kind]}
                          </p>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      )}
      {after ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            title.current?.focus()
            changePage(after)
          }}
        >
          {t.next}
        </Button>
      ) : null}
    </div>
  )
}
