'use client'

import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'

// Receipts this document has already moved away from. Back and forward, also after signing out, bring a page out of the
// Next.js router cache with its old content; a reload asks the server, which no longer has the receipt.
const left = new Set<string>()

export function ShownOnce({ receipt, children }: { readonly receipt: string; readonly children: ReactNode }) {
  const [gone, setGone] = useState(() => left.has(receipt))
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined)
  useLayoutEffect(() => {
    // Cleared when the effect is only run again in place (React strict mode)
    clearTimeout(leaving.current)
    if (left.has(receipt)) setGone(true)
    return () => {
      leaving.current = setTimeout(() => left.add(receipt))
    }
  }, [receipt])
  return gone ? null : children
}
