'use client'
// The two colours picked in the easy editor. They go to the site by the same way as the advanced panel's (themeEditAction,
// then saveThemeAction with the site and its stamp): once per drag, and at once before a preview, a publish or leaving.
// The stamp covers every site setting, so it is read right before saving; what must not have changed is the look the person
// was shown.
import { contrastRatio, type ThemeOverrides, type ThemeTokens } from '@platform/sitespec'
import { useCallback, useEffect, useRef, useState } from 'react'
import { applyThemeEdit, followPaper, themePreview } from '@/editor/theme-edit'
import { deepEqual } from '@/editor/tree'
import { loadThemeAction, saveThemeAction, themeEditAction } from './actions'

export type ColourKey = 'primary' | 'accent'
export type ColourStatus = 'idle' | 'saving' | 'saved' | 'contrast' | 'conflict' | 'failed'
export type SavedColours = { overrides: ThemeOverrides; updatedAt: string }

/** How long after the last change the colour is stored */
const SAVE_AFTER_MS = 800

/** A colour that was not taken because the text on it could not be read, and which way to go from it */
export type HardColour = { key: ColourKey; darker: boolean }

function hardToRead(base: ThemeTokens, key: ColourKey, hex: string): HardColour {
  const on = key === 'primary' ? base.color.onPrimary : base.color.onAccent
  // away from the colour of the text on it
  return { key, darker: contrastRatio(on, '#000000') > contrastRatio(hex, '#000000') }
}

type Look = { themeId: string; overrides: ThemeOverrides }
type Read = Look & { siteId: string; updatedAt: string; canEdit: boolean }
type Pending = Partial<Record<ColourKey, string | null>>

const keyOf = (themeId: string, overrides: ThemeOverrides) => JSON.stringify([themeId, overrides])

/** `current` with these colours as given (null: the colour of the look) */
function withColours(base: ThemeTokens, current: ThemeOverrides, colour: Pending): ThemeOverrides | null {
  const edited = applyThemeEdit(current, { color: colour })
  return edited.ok ? followPaper(base, current, edited.overrides) : null
}

async function readTheme(): Promise<Read | null> {
  const read = await loadThemeAction()
  if (!read.ok || !read.persisted || !read.siteId || !read.updatedAt) return null
  const { siteId, themeId, overrides, updatedAt, canEdit } = read
  return { siteId, themeId, overrides, updatedAt, canEdit }
}

export function useSiteColours(options: {
  siteId: string | null
  themeId: string
  base: ThemeTokens
  overrides: ThemeOverrides
  onChange: (overrides: ThemeOverrides) => void
}) {
  const latest = useRef(options)
  latest.current = options
  const [status, setStatusState] = useState<ColourStatus>('idle')
  const said = useRef<ColourStatus>('idle')
  const setStatus = useCallback((next: ColourStatus) => {
    said.current = next
    setStatusState(next)
  }, [])
  const [hard, setHard] = useState<HardColour | null>(null)
  /** counts the picks and the saves: what was asked of the site before one of them says nothing about it */
  const changes = useRef(0)
  const [canEdit, setCanEdit] = useState(true)
  const [saved, setSaved] = useState<SavedColours | null>(null)
  /** the stored look the person has been shown */
  const seen = useRef<Look | null>(null)
  const opened = useRef(false)
  const pending = useRef<Pending>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  const waiting = useRef(0)
  /** the look on the canvas as this hook knows it: any other one was chosen elsewhere */
  const expected = useRef(keyOf(options.themeId, options.overrides))

  const show = useCallback((overrides: ThemeOverrides) => {
    expected.current = keyOf(latest.current.themeId, overrides)
    latest.current = { ...latest.current, overrides }
    latest.current.onChange(overrides)
  }, [])

  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    pending.current = {}
  }, [])

  /** false while a colour is still on its way to the site */
  const settled = useCallback(() => waiting.current === 0 && Object.keys(pending.current).length === 0, [])

  /** Taken before asking the site; says afterwards whether the answer is still how things are */
  const mark = useCallback(() => {
    const at = changes.current
    const quiet = settled()
    return () => quiet && changes.current === at && settled()
  }, [settled])

  const load = useCallback(async (): Promise<Read | null> => {
    const fresh = mark()
    const read = await readTheme().catch(() => null)
    if (!read) return null
    setCanEdit(read.canEdit)
    seen.current ??= { themeId: read.themeId, overrides: read.overrides }
    if (fresh() && Object.keys(latest.current.overrides).length === 0 && Object.keys(read.overrides).length > 0) show(read.overrides)
    return read
  }, [mark, show])

  /** Called when the colours are shown */
  const open = useCallback(() => {
    opened.current = true
    if (latest.current.siteId) void load()
  }, [load])

  const save = useCallback(async (): Promise<boolean> => {
    const batch = pending.current
    cancel()
    const keys = Object.keys(batch) as ColourKey[]
    if (keys.length === 0) return true
    const { base, siteId } = latest.current
    /** the canvas goes back to what is stored for the colours that were not */
    const undo = (stored: ThemeOverrides) => {
      const back = Object.fromEntries(keys.filter((key) => !(key in pending.current)).map((key) => [key, stored.color?.[key] ?? null]))
      const next = withColours(base, latest.current.overrides, back)
      if (next) show(next)
    }
    const refuse = (why: ColourStatus, stored: ThemeOverrides) => {
      undo(stored)
      setStatus(why)
      return false
    }
    let stored = seen.current?.overrides ?? {}
    try {
      // the stamp may move between the read and the save (another panel): one more go with a fresh one
      for (let attempt = 0; attempt < 2; attempt++) {
        const shown = seen.current
        const now = await readTheme()
        if (!now || now.siteId !== siteId) return refuse('failed', stored)
        stored = now.overrides
        if (shown && (shown.themeId !== now.themeId || !deepEqual(shown.overrides, now.overrides))) return refuse('conflict', shown.overrides)
        const edit = await themeEditAction(now.overrides, { color: batch })
        if (!edit.ok) return refuse('failed', stored)
        const [key, hex] = Object.entries(batch).find(([, value]) => value !== null) ?? []
        if (edit.contrast.length > 0) {
          setHard(key && hex ? hardToRead(base, key as ColourKey, hex) : null)
          return refuse('contrast', stored)
        }
        const result = await saveThemeAction(now.siteId, edit.overrides, now.updatedAt)
        if (result.ok) {
          changes.current += 1
          seen.current = { themeId: now.themeId, overrides: result.overrides }
          // the canvas shows what is stored, with what still waits on top of it
          const next = withColours(base, result.overrides, pending.current)
          if (next && !deepEqual(next, latest.current.overrides)) show(next)
          setSaved({ overrides: result.overrides, updatedAt: result.updatedAt })
          // a warning about a colour that was not taken stays beside the one that was stored
          if (Object.keys(pending.current).length === 0 && said.current !== 'contrast') setStatus('saved')
          return true
        }
        if (!('conflict' in result)) return refuse('failed', stored)
      }
      return refuse('conflict', stored)
    } catch {
      return refuse('failed', stored)
    }
  }, [cancel, show, setStatus])

  /** Stores what is still waiting; false when it could not be stored */
  const flush = useCallback((): Promise<boolean> => {
    const empty = Object.keys(pending.current).length === 0
    if (empty && waiting.current === 0) return Promise.resolve(true)
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    waiting.current += 1
    queue.current = queue.current.then(async (previous) => {
      const result = Object.keys(pending.current).length === 0 ? previous : await save()
      waiting.current -= 1
      return result
    })
    return queue.current
  }, [save])

  const choose = useCallback(
    (key: ColourKey, hex: string | null) => {
      const { base, siteId, overrides } = latest.current
      const next = withColours(base, overrides, { [key]: hex })
      if (!next) return
      if (hex !== null && themePreview(base, next).contrast.length > 0) {
        // the canvas keeps the last readable colour, and that one is still stored
        setHard(hardToRead(base, key, hex))
        setStatus('contrast')
        return
      }
      changes.current += 1
      show(next)
      // a page of no site has nowhere to keep them
      if (!siteId) return setStatus('idle')
      pending.current[key] = hex
      setStatus('saving')
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => void flush(), SAVE_AFTER_MS)
    },
    [show, flush, setStatus],
  )

  const reload = useCallback(async () => {
    cancel()
    const read = await readTheme().catch(() => null)
    if (!read) return setStatus('failed')
    seen.current = { themeId: read.themeId, overrides: read.overrides }
    show(read.overrides)
    setSaved({ overrides: read.overrides, updatedAt: read.updatedAt })
    setStatus('idle')
  }, [cancel, show, setStatus])

  // a ready-made look or the advanced panel changed the colours: what waited to be stored belongs to the look before
  const now = keyOf(options.themeId, options.overrides)
  useEffect(() => {
    if (now === expected.current) return
    expected.current = now
    cancel()
    seen.current = null
    setStatus('idle')
    if (opened.current && latest.current.siteId) void load()
  }, [now, cancel, load, setStatus])

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (settled()) return
      event.preventDefault()
      void flush()
    }
    window.addEventListener('beforeunload', guard)
    return () => {
      window.removeEventListener('beforeunload', guard)
      void flush()
    }
  }, [flush, settled])

  const { base, overrides } = options
  return {
    colours: { primary: overrides.color?.primary ?? base.color.primary, accent: overrides.color?.accent ?? base.color.accent },
    own: (key: ColourKey) => overrides.color?.[key] !== undefined,
    status,
    canEdit,
    persisted: Boolean(options.siteId),
    saved,
    hard,
    mark,
    /** what the canvas has now; after a refused save this is no longer what a caller was drawn with */
    current: () => latest.current.overrides,
    /** true when the last colour asked for did not reach the site */
    refused: () => said.current === 'contrast' || said.current === 'conflict' || said.current === 'failed',
    open,
    choose,
    reload,
    flush,
    settled,
  }
}

export type SiteColours = ReturnType<typeof useSiteColours>
