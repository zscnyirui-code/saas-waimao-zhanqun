// Puck's own plugins, set for this editor. Puck 0.24 mounts its Fields panel twice at every width: in the right side bar and
// in a phone tab that CSS hides, so each field's input id stands in the document twice. Here only the copy in use is mounted.
import { createUsePuck, fieldsPlugin, type Plugin } from '@puckeditor/core'
import { type ReactElement, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { EditorLocale } from './fields.tsx'
import { PUCK_DICTIONARY_ZH } from './puck-dictionary.ts'

// the width at which Puck itself swaps the phone tab for the right side bar
const WIDE = '(min-width: 638px)'

function onWidthChange(changed: () => void): () => void {
  const query = window.matchMedia(WIDE)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}

const isWide = () => window.matchMedia(WIDE).matches
const wideOnServer = () => true

function PuckFieldsTab(): ReactElement | null {
  const [plugin] = useState(() => fieldsPlugin())
  return plugin.render?.() ?? null
}

const PuckFieldsIcon = () => <>{fieldsPlugin().icon}</>

/** On a wide screen the right side bar holds the fields, so a phone turned on its side with the tab open moves there. */
function LeaveFieldsTab(): null {
  const [usePuck] = useState(() => createUsePuck())
  const open = usePuck((s) => s.appState.ui.plugin?.current === 'fields')
  const dispatch = usePuck((s) => s.dispatch)
  useEffect(() => {
    if (open) dispatch({ type: 'setUi', ui: { plugin: { current: 'blocks' }, rightSideBarVisible: true } })
  }, [open, dispatch])
  return null
}

export function useEditorPlugins(locale: EditorLocale): Plugin[] {
  const wide = useSyncExternalStore(onWidthChange, isWide, wideOnServer)
  return useMemo(
    () => [
      {
        name: 'fields',
        label: locale === 'zh-CN' ? PUCK_DICTIONARY_ZH['plugin-fields'] : 'Fields',
        icon: <PuckFieldsIcon />,
        render: () => (wide ? <LeaveFieldsTab /> : <PuckFieldsTab />),
        // false tells Puck that this tab is the only fields panel, so it leaves the right side bar out
        mobileOnly: wide,
      },
    ],
    [locale, wide],
  )
}
