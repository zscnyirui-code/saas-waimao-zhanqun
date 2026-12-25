'use client'

import { createContext, type ReactNode, useContext, useMemo } from 'react'
import type { NavItem } from './nav'

const WalletHidden = createContext(false)

export function WalletAccessProvider({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  return <WalletHidden.Provider value={hidden}>{children}</WalletHidden.Provider>
}

export const useWalletHidden = (): boolean => useContext(WalletHidden)

/** Navigation entries of this member: no wallet link for a role that cannot see the wallet */
export function useVisibleNav<T extends Pick<NavItem, 'href'>>(items: readonly T[]): T[] {
  const hidden = useWalletHidden()
  return useMemo(() => items.filter((item) => !hidden || item.href !== '/wallet'), [items, hidden])
}
