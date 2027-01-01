'use client'
// The buttons of the full editor (Puck) in its header. On a phone only Publish stays beside Puck's Undo and Redo; the rest
// is in a menu. The function given to `renderHeaderActions` must stay the same function: Puck makes a new component type
// for each new one, so an open menu and the focus would be lost whenever the editor draws again.
import type { Data } from '@puckeditor/core'
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react'
import { JumpInside } from '@/editor/save-problem'
import './editor-phone.css'

/** Below this width Puck keeps its buttons in a menu that is closed, and takes the header away while a panel is open */
const PHONE_QUERY = '(max-width: 637.98px)'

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
