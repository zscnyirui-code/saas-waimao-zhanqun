'use client'

// What the next publish will say or refuse, shown before the click wherever a publish is started or scheduled. The words
// come from the server (the same answer the launch checklist reads). Nothing here stops a button.

import { useEffect, useState } from 'react'
import { FixPlaceLink, type PublishNoticeView, publishNoticesOf } from './publish-notices'

export type DraftNotices = { readonly failed: true } | { readonly failed: false; readonly notices: readonly PublishNoticeView[] }

/** `version` changes read the list again. */
export function useDraftNotices(locale: string, { enabled = true, version = 0 } = {}): DraftNotices | null {
  const ui = locale === 'en' ? 'en' : 'zh-CN'
  const [state, setState] = useState<DraftNotices | null>(null)
  useEffect(() => {
    void version
    if (!enabled) return
    let gone = false
    void (async () => {
      try {
        const res = await fetch(`/api/releases?draftChecks=${ui}`, { cache: 'no-store', mode: 'same-origin' })
        const body = res.ok ? ((await res.json()) as { draftLeftOut?: unknown; draftFindings?: unknown }) : null
        if (gone) return
        if (!body) return setState({ failed: true })
        const findings = (Array.isArray(body.draftFindings) ? body.draftFindings : []) as { message?: unknown; fixUrl?: unknown; severity?: unknown }[]
        // what would stop the publish comes first
        const said = (blocking: boolean) => findings.filter((f) => (f.severity === 'BLOCKER') === blocking).map((f) => ({ text: f.message, href: f.fixUrl }))
        setState({
          failed: false,
          notices: publishNoticesOf([...said(true), ...publishNoticesOf(body.draftLeftOut), ...said(false)]),
        })
      } catch {
        if (!gone) setState({ failed: true })
      }
    })()
    return () => {
      gone = true
    }
  }, [ui, enabled, version])
  return state
}

export function DraftNoticeList({ locale, state }: { readonly locale: string; readonly state: DraftNotices | null }) {
  const en = locale === 'en'
  const items = state && !state.failed ? state.notices : []
  return (
    <div aria-live="polite" data-draft-notices="" className="min-w-0 space-y-2">
      {state?.failed ? (
        <p className="rounded-[var(--radius-control)] border border-line bg-surface-muted px-3 py-2 text-sm text-ink">
          {en ? 'The notices about your next publish could not be loaded. You can still publish.' : '下次发布的提醒没有读到。仍然可以发布。'}
        </p>
      ) : null}
      {items.map((notice) => (
        <p
          key={`${notice.href} ${notice.text}`}
          data-draft-notice=""
          className="rounded-[var(--radius-control)] border border-warn/30 bg-warn-soft px-3 py-2 text-sm text-ink [overflow-wrap:anywhere]"
        >
          {notice.text}
          {notice.href ? <FixPlaceLink href={notice.href} locale={locale} /> : null}
        </p>
      ))}
    </div>
  )
}
