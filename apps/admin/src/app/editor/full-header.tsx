'use client'
// The buttons of the full editor (Puck) in its header, with a narrower set for a phone. The function given to `renderHeaderActions` must stay the same function: Puck makes a new component type
// for each new one, so an open menu and the focus would be lost whenever the editor draws again.
import type { Data } from '@puckeditor/core'
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react'
import { JumpInside } from '@/editor/save-problem'
import './editor-phone.css'

/**
 * Below this width the header is the one row of a phone (the same number as in editor-phone.css): below 638px Puck keeps its
 * buttons in a closed menu, and up to about 700px its wide header cuts Publish off
 */
const PHONE_QUERY = '(max-width: 699.98px)'

export function usePhoneHeader(): boolean {
  const [phone, setPhone] = useState(false)
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY)
    setPhone(query.matches)
    const onChange = (event: MediaQueryListEvent) => setPhone(event.matches)
    query.addEventListener?.('change', onChange)
    return () => query.removeEventListener?.('change', onChange)
  }, [])
  return phone
}

export const HeaderActionsContext = createContext<(data: Data) => ReactNode>(() => null)

function HeaderActions({ data }: { data: Data }) {
  const actions = useContext(HeaderActionsContext)
  return (
    <div className="flex items-center gap-2">
      <JumpInside />
      {actions(data)}
    </div>
  )
}

export const renderHeaderActions = ({ state }: { state: { data: Data } }) => <HeaderActions data={state.data} />
