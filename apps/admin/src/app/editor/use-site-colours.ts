'use client'
// The theme writes of the easy editor: the two colours, their reset, a ready-made look and the way back from it. They go to
// the site one after the other, in the order they were chosen, and each starts from what the site holds after the one before;
// the canvas shows the last choice at once. A colour goes by the same way as the advanced panel's (themeEditAction, then
// saveThemeAction with the site and its stamp): once per drag, and at once before a preview, a publish or leaving. The stamp
// covers every site setting, so it is read right before saving; what must not have changed is the look the person was shown.
import { contrastRatio, type ThemeOverrides, type ThemeTokens } from '@platform/sitespec'
import { useCallback, useEffect, useRef, useState } from 'react'
import { defaultBaseTheme } from '@/editor/block-preview'
import { applyThemeEdit, followPaper, themePreview } from '@/editor/theme-edit'
import { deepEqual } from '@/editor/tree'
import { loadThemeAction, saveThemeAction, themeEditAction } from './actions'
import { readSiteLook, type SiteLook, saveSiteLook } from './site-look'

export type ColourKey = 'primary' | 'accent'
export type ColourStatus = 'idle' | 'saving' | 'saved' | 'contrast' | 'conflict' | 'failed'
export type LookNews = { key: 'done' | 'restored' | 'conflict' | 'forbidden' | 'failed'; themeId: string }
export type Refusal = { of: 'colour'; why: 'conflict' | 'failed' } | { of: 'look'; why: 'conflict' | 'forbidden' | 'failed' }

/** How long after the last change the colour is stored */
const SAVE_AFTER_MS = 800
/** A write with no answer by now counts as failed and leaves the queue. A server action that never answers still holds back
 * the server actions after it: Next runs them one at a time. */
const ANSWER_WITHIN_MS = 30_000

/** A colour that was not taken because the text on it could not be read: which way to go from it, or that it was a reset */
export type HardColour = { key: ColourKey; darker: boolean; reset?: boolean }

function hardToRead(base: ThemeTokens, key: ColourKey): HardColour {
  const on = key === 'primary' ? base.color.onPrimary : base.color.onAccent
  // towards the end of the scale on which this text can be read, wherever the refused colour stands
  return { key, darker: contrastRatio(on, '#000000') > contrastRatio(on, '#ffffff') }
}

export type Look = { themeId: string; overrides: ThemeOverrides }
type Read = Look & { siteId: string; updatedAt: string; canEdit: boolean }
type Pending = Partial<Record<ColourKey, string | null>>

const keyOf = (themeId: string, overrides: ThemeOverrides) => JSON.stringify([themeId, overrides])
const sameLook = (a: Look, b: Look) => a.themeId === b.themeId && deepEqual(a.overrides, b.overrides)
const baseOf = (themeId: string) => defaultBaseTheme(themeId).tokens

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

/** A choice that is on its way to the site */
type Step = { of: 'colour' | 'look'; apply: (look: Look) => Look }

export function useSiteColours(options: {
  siteId: string | null
  themeId: string
  base: ThemeTokens
  overrides: ThemeOverrides
  onChange: (overrides: ThemeOverrides) => void
  onThemeChange: (themeId: string) => void
  /** the site has taken another ready-made look */
  onThemeStored?: () => void
  /** a choice the site did not take; said wherever the merchant is, also with the panel closed */
  onRefused: (refusal: Refusal) => void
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
  /** counts the choices and the saves: what was asked of the site before one of them says nothing about it */
  const changes = useRef(0)
  /** counts what the merchant chose */
  const chosen = useRef(0)
  const [canEdit, setCanEdit] = useState(true)
  const [news, setNews] = useState<LookNews | null>(null)
  /** the look that the last ready-made one replaced */
  const [previous, setPrevious] = useState<Look | null>(null)
  /** the ready-made look that is being stored */
  const [busy, setBusy] = useState<string | null>(null)
  /** the stored look the person has been shown */
  const seen = useRef<Look | null>(null)
  /** what the canvas had before a choice, for as long as the site has not been read */
  const before = useRef<Look | null>(null)
  const opened = useRef(false)
  const pending = useRef<Pending>({})
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const queue = useRef<Promise<boolean>>(Promise.resolve(true))
  /** the choices in the queue, in order */
  const steps = useRef<Step[]>([])
  /** the look on the canvas as this hook knows it: any other one was chosen elsewhere */
  const expected = useRef(keyOf(options.themeId, options.overrides))

  const show = useCallback(({ themeId, overrides }: Look) => {
    expected.current = keyOf(themeId, overrides)
    const changed = themeId !== latest.current.themeId
    latest.current = { ...latest.current, themeId, base: changed ? baseOf(themeId) : latest.current.base, overrides }
    if (changed) latest.current.onThemeChange(themeId)
    latest.current.onChange(overrides)
  }, [])

  const cancel = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    pending.current = {}
  }, [])

  /** false while a choice is still on its way to the site */
  const settled = useCallback(() => steps.current.length === 0 && Object.keys(pending.current).length === 0, [])

  /** Taken before asking the site; says afterwards whether the answer is still how things are */
  const mark = useCallback(() => {
    const at = changes.current
    const quiet = settled()
    return () => quiet && changes.current === at && settled()
  }, [settled])

  /** The canvas: what the site holds, with the choices that are still on their way on top of it */
  const repaint = useCallback(() => {
    const held = seen.current ?? before.current
    if (!held) return
    const colour = (look: Look, batch: Pending): Look => ({ ...look, overrides: withColours(baseOf(look.themeId), look.overrides, batch) ?? look.overrides })
    const next = colour(
      steps.current.reduce((look, step) => step.apply(look), held),
      pending.current,
    )
    if (!sameLook(next, latest.current)) show(next)
  }, [show])

  /** Puts a write behind the ones before it. `run` is told when nobody waits for its answer any more. */
  const enqueue = useCallback(
    (step: Step, run: (late: () => boolean) => Promise<boolean>, timedOut: () => void): void => {
      steps.current.push(step)
      queue.current = queue.current.then(async () => {
        let late = false
        let limit: ReturnType<typeof setTimeout> | undefined
        const ok = await Promise.race([
          run(() => late).catch(() => false),
          new Promise<null>((resolve) => {
            limit = setTimeout(() => resolve(null), ANSWER_WITHIN_MS)
          }),
        ])
        clearTimeout(limit)
        if (ok === null) {
          late = true
          timedOut()
        }
        steps.current.splice(steps.current.indexOf(step), 1)
        if (!steps.current.some((each) => each.of === 'look')) setBusy(null)
        repaint()
        return ok === true
      })
    },
    [repaint],
  )

  const refuseColour = useCallback(
    (why: ColourStatus): false => {
      setStatus(why)
      if (why === 'conflict' || why === 'failed') latest.current.onRefused({ of: 'colour', why })
      return false
    },
    [setStatus],
  )

  const saveColours = useCallback(
    async (batch: Pending, late: () => boolean): Promise<boolean> => {
      const { siteId } = latest.current
      try {
        // the stamp may move between the read and the save (another panel): one more go with a fresh one
        for (let attempt = 0; attempt < 2; attempt++) {
          const shown = seen.current
          const now = await readTheme()
          if (late()) return false
          if (!now || now.siteId !== siteId) return refuseColour('failed')
          const held = { themeId: now.themeId, overrides: now.overrides }
          // the canvas keeps to what was shown, with the way to read the site again beside it
          if (shown && !sameLook(shown, held)) return refuseColour('conflict')
          seen.current = held
          const edit = await themeEditAction(now.overrides, { color: batch })
          if (late()) return false
          if (!edit.ok) return refuseColour('failed')
          const [key, hex] = Object.entries(batch).find(([, value]) => value !== null) ?? Object.entries(batch)[0] ?? []
          if (edit.contrast.length > 0) {
            const base = baseOf(now.themeId)
            setHard(!key ? null : hex ? hardToRead(base, key as ColourKey) : { key: key as ColourKey, darker: false, reset: true })
            return refuseColour('contrast')
          }
          const result = await saveThemeAction(now.siteId, edit.overrides, now.updatedAt)
          if (late()) return false
          if (result.ok) {
            changes.current += 1
            seen.current = { themeId: now.themeId, overrides: result.overrides }
            // a warning about a colour that was not taken stays beside the one that was stored
            const more = steps.current.filter((step) => step.of === 'colour').length > 1 || Object.keys(pending.current).length > 0
            if (!more && said.current !== 'contrast') setStatus('saved')
            return true
          }
          if (!('conflict' in result)) return refuseColour('failed')
        }
        return refuseColour('conflict')
      } catch {
        return late() ? false : refuseColour('failed')
      }
    },
    [refuseColour, setStatus],
  )

  /** Puts the colours that wait for the pause into the queue */
  const commit = useCallback(() => {
    const batch = pending.current
    cancel()
    if (Object.keys(batch).length === 0) return
    const apply = (look: Look): Look => ({ ...look, overrides: withColours(baseOf(look.themeId), look.overrides, batch) ?? look.overrides })
    enqueue(
      { of: 'colour', apply },
      (late) => saveColours(batch, late),
      () => refuseColour('failed'),
    )
  }, [cancel, enqueue, saveColours, refuseColour])

  /** Stores what is still waiting; false when the last of it could not be stored */
  const flush = useCallback((): Promise<boolean> => {
    commit()
    return steps.current.length === 0 ? Promise.resolve(true) : queue.current
  }, [commit])

  /** Before a choice that has to reach the site */
  const remember = useCallback(() => {
    if (settled()) before.current = { themeId: latest.current.themeId, overrides: latest.current.overrides }
    changes.current += 1
    chosen.current += 1
    setPrevious(null)
    // what was refused stays said
    setNews((now) => (now?.key === 'done' || now?.key === 'restored' ? null : now))
  }, [settled])

  const choose = useCallback(
    (key: ColourKey, hex: string | null) => {
      const { base, siteId, themeId, overrides } = latest.current
      const next = withColours(base, overrides, { [key]: hex })
      if (!next) return
      if (hex !== null && themePreview(base, next).contrast.length > 0) {
        // the canvas keeps the last readable colour, and that one is still stored
        setHard(hardToRead(base, key))
        setStatus('contrast')
        return
      }
      remember()
      show({ themeId, overrides: next })
      // a page of no site has nowhere to keep them
      if (!siteId) return setStatus('idle')
      pending.current[key] = hex
      setStatus('saving')
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(commit, SAVE_AFTER_MS)
    },
    [show, commit, remember, setStatus],
  )

  /** A ready-made look, or the one before it: it replaces the colours, those chosen before it included */
  const chooseLook = useCallback(
    (to: Look, done: 'done' | 'restored') => {
      commit()
      remember()
      const at = chosen.current
      const refuse = (why: 'conflict' | 'forbidden' | 'failed'): false => {
        setNews({ key: why, themeId: to.themeId })
        latest.current.onRefused({ of: 'look', why })
        return false
      }
      const run = async (late: () => boolean): Promise<boolean> => {
        const read = await readSiteLook()
        if (late()) return false
        if (!read) return refuse('failed')
        const shown = seen.current
        seen.current = { themeId: read.themeId, overrides: read.overrides }
        // somebody else changed the look since it was shown: theirs is shown now
        if (shown && !sameLook(shown, read)) return refuse('conflict')
        const saved = await saveSiteLook(read, { ...to, rearrangeBlocks: false })
        if (late()) return false
        if (!saved.ok) {
          const again = saved.reason === 'conflict' ? await readSiteLook() : null
          if (again) seen.current = { themeId: again.themeId, overrides: again.overrides }
          return refuse(saved.reason)
        }
        changes.current += 1
        seen.current = { themeId: saved.themeId, overrides: saved.overrides }
        if (saved.themeId !== read.themeId) latest.current.onThemeStored?.()
        // nothing was chosen since: this is the last word, and the look before is one tap away
        if (chosen.current === at) {
          setPrevious(done === 'done' ? { themeId: read.themeId, overrides: read.overrides } : null)
          setNews({ key: done, themeId: saved.themeId })
        }
        return true
      }
      setNews(null)
      setBusy(to.themeId)
      // what was said about an earlier colour, a refusal too, is over with another look; a colour still on its way is not
      if (said.current !== 'saving') setStatus('idle')
      enqueue({ of: 'look', apply: () => to }, run, () => refuse('failed'))
      show(to)
    },
    [commit, remember, enqueue, show, setStatus],
  )

  /** A read of the site made for the panel, with no choice made since it was asked for: this is what the merchant sees */
  const adopt = useCallback(
    (read: SiteLook) => {
      seen.current = { themeId: read.themeId, overrides: read.overrides }
      setCanEdit(read.canEdit)
      show(seen.current)
    },
    [show],
  )

  const load = useCallback(async (): Promise<void> => {
    const fresh = mark()
    const read = await readTheme().catch(() => null)
    if (!read) return
    setCanEdit(read.canEdit)
    seen.current ??= { themeId: read.themeId, overrides: read.overrides }
    if (fresh() && Object.keys(latest.current.overrides).length === 0 && Object.keys(read.overrides).length > 0)
      show({ themeId: read.themeId, overrides: read.overrides })
  }, [mark, show])

  /** Called when the colours are shown */
  const open = useCallback(() => {
    opened.current = true
    if (latest.current.siteId) void load()
  }, [load])

  const reload = useCallback(async () => {
    cancel()
    const read = await readTheme().catch(() => null)
    if (!read) return setStatus('failed')
    seen.current = { themeId: read.themeId, overrides: read.overrides }
    show({ themeId: read.themeId, overrides: read.overrides })
    setStatus('idle')
  }, [cancel, show, setStatus])

  // the advanced panel or a template changed the theme: what waited to be stored belongs to the look before
  const now = keyOf(options.themeId, options.overrides)
  useEffect(() => {
    if (now === expected.current) return
    expected.current = now
    cancel()
    seen.current = null
    before.current = null
    setPrevious(null)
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

  const { base, themeId, overrides } = options
  return {
    theme: { themeId, overrides },
    colours: { primary: overrides.color?.primary ?? base.color.primary, accent: overrides.color?.accent ?? base.color.accent },
    own: (key: ColourKey) => overrides.color?.[key] !== undefined,
    status,
    canEdit,
    persisted: Boolean(options.siteId),
    hard,
    looks: { news, previous, busy },
    chooseLook,
    adopt,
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
