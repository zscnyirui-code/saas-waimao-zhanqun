'use client'
// The previewed page inside the dialog: which saved version it is, the pages behind its links with a way back, and a notice
// when the page was changed since. The dialog itself, with its title and Close button, belongs to editor-client.tsx.
import type { ThemeOverrides } from '@platform/sitespec'
import { useEffect, useMemo, useRef, useState } from 'react'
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
  /** a newer version than this one has been stored */
  older?: boolean
  /** the page was changed after this preview was asked for */
  stale: boolean
  refreshing: boolean
  onRefresh: () => void
  onClose: () => void
}

type Note = keyof Pick<
  Copy,
  'opening' | 'outside' | 'form' | 'chat' | 'filter' | 'search' | 'lookup' | 'file' | 'noPage' | 'linkFailed' | 'practiceLink' | 'stopped'
>
// between the frame's load event and the page's own word that it has loaded: either may come first
const GRACE_MS = 1000
// after so many redraws of a page that keeps leaving, it is not drawn again
const REDRAWS = 2
interface Opened {
  html: string
  hash: string
}

type PreviewDevice = 'desktop' | 'tablet' | 'phone'
const PREVIEW_WIDTH: Record<PreviewDevice, string> = { desktop: '100%', tablet: '820px', phone: '390px' }

export function PreviewFrame({ zh, title, html, source, older, stale, refreshing, onRefresh, onClose }: PreviewFrameProps) {
  const copy = previewCopy(zh)
  const [device, setDevice] = useState<PreviewDevice>('desktop')
  // the previewed page first, then the pages opened from it
  const [pages, setPages] = useState<readonly Opened[]>([{ html, hash: '' }])
  const [note, setNote] = useState<Note | null>(null)
  // drawn again when something took the frame somewhere else after all
  const [again, setAgain] = useState(0)
  const frame = useRef<HTMLIFrameElement>(null)
  // whether the page in the frame has said that it is there, and how many loads it has not answered
  const alive = useRef(false)
  const unanswered = useRef(0)
  const redraws = useRef(0)
  const [stopped, setStopped] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  // the frame or the page in it changes: the keyboard is put somewhere sensible afterwards
  const moved = useRef(false)
  const asked = useRef(0)
  const shown = pages[pages.length - 1] as Opened

  // a secret for each frame that is drawn, and the same while it stays: another srcDoc would load the page anew
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new one exactly when the frame is drawn anew
  const token = useMemo(() => crypto.randomUUID(), [shown, again, stopped])

  const fresh = (): void => {
    alive.current = false
    unanswered.current = 0
    moved.current = true
  }
  const show = (next: readonly Opened[]): void => {
    fresh()
    redraws.current = 0
    setStopped(false)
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
    const message = readPreviewMessage(event, frame.current?.contentWindow, token)
    if (message?.kind === 'link') void follow(message.href)
    else if (message?.kind === 'close') onClose()
    else if (message?.kind === 'ready') alive.current = true
    else if (message?.kind === 'loaded') unanswered.current--
    else if (message) setNote(message.kind)
  }
  useEffect(() => {
    const listen = (event: MessageEvent) => heard.current(event)
    window.addEventListener('message', listen)
    return () => window.removeEventListener('message', listen)
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs after each change of what the frame shows
  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    ;(bar.current?.querySelector<HTMLElement>('[data-preview-back]') ?? frame.current)?.focus()
  }, [pages, again, stopped])

  /** A load that the page does not answer is another document in its place */
  const judge = (loaded: HTMLIFrameElement): void => {
    unanswered.current++
    setTimeout(() => {
      if (frame.current !== loaded || !alive.current || unanswered.current <= 0) return
      fresh()
      if (redraws.current >= REDRAWS) {
        setStopped(true)
        setNote('stopped')
        return
      }
      redraws.current++
      setAgain((n) => n + 1)
      setNote('outside')
    }, GRACE_MS)
  }

  const version = String(source?.version ?? '')
  return (
    <>
      <div ref={bar} className="flex min-h-11 flex-wrap items-center gap-3 text-sm text-ink-muted">
        {pages.length > 1 || stopped ? (
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            data-preview-back=""
            onClick={() => {
              asked.current++
              show(pages.length > 1 ? pages.slice(0, -1) : [...pages])
            }}
          >
            {copy.back}
          </Button>
        ) : null}
        <p data-preview-version={version}>{source ? (older ? copy.older : copy.version).replace('{version}', version) : copy.practice}</p>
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
      {stopped ? null : (
        <iframe
          // a frame of its own for each page: a changed srcDoc would add steps to the browser's history
          key={`${pages.length}:${again}`}
          ref={frame}
          title={title}
          sandbox="allow-scripts allow-forms"
          srcDoc={withPreviewBridge(shown.html, shown.hash, token)}
          onLoad={({ currentTarget }) => judge(currentTarget)}
          style={{ width: PREVIEW_WIDTH[device], maxWidth: '100%' }}
          className="mx-auto min-h-0 flex-1 rounded-[var(--radius-control)] border border-line bg-white transition-[width] duration-200"
        />
      )}
    </>
  )
}
