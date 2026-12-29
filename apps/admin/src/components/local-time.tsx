'use client'

import { useSyncExternalStore } from 'react'
import { localTime } from '@/lib/local-time'

const unchanging = () => () => {}

/** A moment in the reader's time zone. The server does not know it, so its markup says UTC until the browser takes over. */
export function LocalTime({ iso, className }: { readonly iso: string; readonly className?: string }) {
  const text = useSyncExternalStore(
    unchanging,
    () => localTime(iso),
    () => localTime(iso, 'UTC'),
  )
  return (
    <time dateTime={iso} className={className}>
      {text}
    </time>
  )
}
