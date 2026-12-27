'use client'

import { type ReactNode, useEffect, useState } from 'react'
import type { InquiryThreadEntry } from '@/lib/inquiry-thread-entry'
import { InquiryThread } from './inquiry-thread'

/** The thread of the inquiry selected in the desktop inbox; `fallback` shows until it is read. */
export function LiveInquiryThread({
  inquiryId,
  locale,
  editorOpen,
  preview = false,
  fallback,
}: {
  inquiryId: string
  locale: string
  editorOpen: boolean
  /** The list picked this row itself: showing it does not count as opening the inquiry. */
  preview?: boolean
  fallback: ReactNode
}) {
  const [loaded, setLoaded] = useState<{ id: string; entries: readonly InquiryThreadEntry[] } | null>(null)
  useEffect(() => {
    // closing the reply editor reads again, so a reply just sent appears
    if (editorOpen) return
    let live = true
    void (async () => {
      try {
        const res = await fetch(`/api/merchant/inquiries/${inquiryId}`, {
          mode: 'same-origin',
          cache: 'no-store',
          // the server's PREVIEW_HEADER
          ...(preview ? { headers: { 'x-inquiry-preview': '1' } } : {}),
        })
        const data = res.ok ? ((await res.json()) as { thread?: InquiryThreadEntry[] }) : null
        if (live && data?.thread) setLoaded({ id: inquiryId, entries: data.thread })
      } catch {
        // the fallback stays
      }
    })()
    return () => {
      live = false
    }
  }, [inquiryId, editorOpen, preview])
  return loaded?.id === inquiryId ? <InquiryThread entries={loaded.entries} locale={locale} /> : fallback
}
