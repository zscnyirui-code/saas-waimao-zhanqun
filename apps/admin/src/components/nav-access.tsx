'use client'

import { createContext, type ReactNode, useContext, useMemo } from 'react'

const Hidden = createContext<ReadonlySet<string>>(new Set())

export function NavAccessProvider({ hidden, children }: { hidden: readonly string[]; children?: ReactNode }) {
  const set = useMemo(() => new Set(hidden), [hidden])
  return <Hidden.Provider value={set}>{children}</Hidden.Provider>
}

type Entry = { href: string; children?: readonly { href: string }[] }

/** Navigation entries of this member: nothing the role cannot open (server/nav-access.ts decides which) */
export function useVisibleNav<T extends Entry>(items: readonly T[]): T[] {
  const hidden = useContext(Hidden)
  return useMemo(
    () =>
      items
        .filter((item) => !hidden.has(item.href))
        .map((item) => (item.children ? { ...item, children: item.children.filter((child) => !hidden.has(child.href)) } : item)),
    [items, hidden],
  )
}

/** For a single link written out in a server component */
export function NavGate({ href, children }: { href: string; children?: ReactNode }) {
  return useContext(Hidden).has(href) ? null : children
}
