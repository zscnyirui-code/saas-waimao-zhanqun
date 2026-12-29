'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { readerTime } from '@/lib/local-time'

const unchanging = () => () => {}

/** The reader's time zone; UTC on the server and in the first client render, which must agree. */
function useReaderZone(): string {
  return useSyncExternalStore(
    unchanging,
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => 'UTC',
  )
}

/** For places that need a string. */
export function useReaderTime(): (value: string) => string {
  const zone = useReaderZone()
  return useCallback((value: string) => readerTime(value, zone), [zone])
}

/** An ISO moment or a text with UTC moments in it, shown in the reader's zone. */
export function ReaderTime({ value }: { readonly value: string | null | undefined }) {
  const at = useReaderTime()
  return value ? at(value) : null
}

export function LocalTime({ iso, className }: { readonly iso: string; readonly className?: string }) {
  return (
    <time dateTime={iso} className={className}>
      <ReaderTime value={iso} />
    </time>
  )
}
