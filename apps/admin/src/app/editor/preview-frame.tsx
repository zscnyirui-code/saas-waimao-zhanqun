'use client'
// The previewed page inside the dialog: which saved version it is, the pages behind its links with a way back, and a notice
// when the page was changed since. The dialog itself, with its title and Close button, belongs to editor-client.tsx.
import type { ThemeOverrides } from '@platform/sitespec'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { addressOf, placeOf, readPreviewMessage, withPreviewBridge } from '@/editor/preview-bridge'
import type { EditorLocale } from './demo-page'
import { previewLinkAction } from './preview-actions'
import en from './preview-messages/en.json'
import zhCN from './preview-messages/zh-CN.json'

type Copy = typeof en
export const previewCopy = (zh: boolean): Copy => (zh ? zhCN : en)

/** The stored version that is shown; null on the practice page, which stores nothing */
export type PreviewSource = { pageId: string; version: number; locale: EditorLocale; overrides: ThemeOverrides } | null

export interface PreviewFrameProps {
  zh: boolean
  title: string
  html: string
  source: PreviewSource
  /** the page was changed after this preview was asked for */
  stale: boolean
  refreshing: boolean
  onRefresh: () => void
  onClose: () => void
}

type Note = keyof Pick<Copy, 'opening' | 'outside' | 'form' | 'chat' | 'filter' | 'search' | 'lookup' | 'file' | 'noPage' | 'linkFailed' | 'practiceLink'>
const SILENCE_MS = 1000
interface Opened {
  html: string
  hash: string
}

type PreviewDevice = 'desktop' | 'tablet' | 'phone'
const PREVIEW_WIDTH: Record<PreviewDevice, string> = { desktop: '100%', tablet: '820px', phone: '390px' }

export function PreviewFrame({ zh, title, html, source, stale, refreshing, onRefresh, onClose }: PreviewFrameProps) {
  const copy = previewCopy(zh)
  const [device, setDevice] = useState<PreviewDevice>('desktop')
  // the previewed page first, then the pages opened from it
  const [pages, setPages] = useState<readonly Opened[]>([{ html, hash: '' }])
  const [note, setNote] = useState<Note | null>(null)
  // drawn again when something took the frame somewhere else after all
  const [again, setAgain] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  // when the page last said that it is there; null until it has
  const alive = useRef<number | null>(null)
  const asked = useRef(0)
  const shown = pages[pages.length - 1] as Opened

  const show = (next: readonly Opened[]): void => {
    alive.current = null
    setPages(next)
    setNote(null)
  }

  const follow = async (href: string): Promise<void> => {
    const from = addressOf(shown.html)
    const place = placeOf(href, from)
    if (!place) return setNote('outside')
    if (!source) return setNote('practiceLink')
    const ask = ++asked.current
    setNote('opening')
    // the basket page is asked for with the product of its "add" link
    const add = new URL(href, from ?? 'https://preview.invalid').searchParams.get('add')
    const result = await previewLinkAction({ ...source, address: place.address, ...(add ? { add } : {}) }).catch(() => ({
      ok: false as const,
      reason: 'failed' as const,
    }))
    // of several clicks the last one counts, and none after Back
    if (ask !== asked.current) return
    if (result.ok) show([...pages, { html: result.html, hash: place.hash }])
    else setNote(result.reason === 'no_page' ? 'noPage' : 'linkFailed')
  }

  const heard = useRef<(event: MessageEvent) => void>(() => {})
  heard.current = (event) => {
    const message = readPreviewMessage(event, frame.current?.contentWindow)
    if (message?.kind === 'link') void follow(message.href)
    else if (message?.kind === 'close') onClose()
    else if (message?.kind === 'ready') alive.current = Date.now()
    else if (message) setNote(message.kind)
  }
  useEffect(() => {
    const listen = (event: MessageEvent) => heard.current(event)
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [])

  const version = String(source?.version ?? '')
  return (
    <>
      <div className="flex min-h-11 flex-wrap items-center gap-3 text-sm text-ink-muted">
        {pages.length > 1 ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            data-preview-back=""
            onClick={() => {
              asked.current++
              show(pages.slice(0, -1))
            }}
          >
            {copy.back}
          </Button>
        ) : null}
        <p data-preview-version={version}>{source ? copy.version.replace('{version}', version) : copy.practice}</p>
        <fieldset className="ml-auto inline-flex rounded-[var(--radius-control)] border border-line bg-canvas p-0.5">
          <legend className="sr-only">{copy.device}</legend>
          {(['desktop', 'tablet', 'phone'] as const).map((kind) => (
            <button
              key={kind}
              type="button"
              data-preview-device={kind}
              aria-pressed={device === kind}
              onClick={() => setDevice(kind)}
              className="ui-interactive min-h-11 rounded-[var(--radius-control)] px-2.5 text-xs font-medium text-ink-muted hover:text-ink aria-pressed:bg-surface aria-pressed:text-brand aria-pressed:shadow-[var(--shadow-card)]"
            >
              {copy[kind]}
            </button>
          ))}
        </fieldset>
      </div>
      {stale || refreshing ? (
        <div
          role="status"
          data-preview-stale=""
          className="flex flex-wrap items-center gap-3 rounded-[var(--radius-control)] bg-warn-soft p-3 text-sm text-warn"
        >
          <p className="min-w-0 flex-1">{refreshing ? copy.refreshing : source ? copy.changed.replace('{version}', version) : copy.changedPractice}</p>
          {refreshing ? null : (
            <Button type="button" variant="outline" className="min-h-11" onClick={onRefresh}>
              {copy.refresh}
            </Button>
          )}
        </div>
      ) : null}
      {note ? (
        <p role="status" data-preview-note={note} className="rounded-[var(--radius-control)] bg-info-soft p-3 text-sm text-info">
          {copy[note]}
        </p>
      ) : null}
      {/* 给 allow-scripts allow-forms 以便触发原生表单校验与预览拦截事件，绝不给 allow-same-origin：预览页脚本拿不到后台的 Cookie 与存储 */}
      <iframe
        // a frame of its own for each page: a changed srcDoc would add steps to the browser's history
        key={`${pages.length}:${again}`}
        ref={frame}
        title={title}
        sandbox="allow-scripts allow-forms"
        srcDoc={withPreviewBridge(shown.html, shown.hash)}
        // a page of ours says so while it loads; another one, which a script opened, does not
        onLoad={({ currentTarget }) =>
          setTimeout(() => {
            if (frame.current !== currentTarget || alive.current === null || Date.now() - alive.current < 2 * SILENCE_MS) return
            alive.current = null
            setAgain((n) => n + 1)
            setNote('outside')
          }, SILENCE_MS)
        }
        style={{ width: PREVIEW_WIDTH[device], maxWidth: '100%' }}
        className="mx-auto min-h-0 flex-1 rounded-[var(--radius-control)] border border-line bg-white transition-[width] duration-200"
      />
    </>
  )
}
