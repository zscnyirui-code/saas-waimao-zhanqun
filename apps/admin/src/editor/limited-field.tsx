'use client'
// The one text field with a limit: typing stops at it, a paste is cut with a word about it, and the count shows near it.
// The field holds its own text: the page answers later, and showing its old text meanwhile would throw the cursor to the end.
// The browser's `maxlength` is not used: it cuts without saying so and may halve an emoji.
import { type ClipboardEvent, type ComponentProps, type CompositionEvent, type FormEvent, type ReactElement, useEffect, useId, useRef, useState } from 'react'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { countNote, cutNote, keepWithin } from './text-limit.ts'

type Box = HTMLInputElement | HTMLTextAreaElement

export interface LimitedFieldProps {
  value: string
  limit: number | undefined
  locale: 'zh-CN' | 'en'
  multiline?: boolean
  /** the count as figures only, where the words beside it already say what is wrong */
  figures?: boolean
  /** may answer with the text as the page will give it back, when that is not the text as written, or with why it is not taken */
  onChange: (value: string) => unknown
  /** everything else goes to the input or textarea as it is */
  box?: Omit<ComponentProps<'input'> & ComponentProps<'textarea'>, 'value' | 'onChange' | 'ref'>
}

interface Held {
  /** the page's text as last seen, and what the page has yet to give back */
  seen: string
  sent: readonly string[]
  text: string
  note: 'cut' | { refused: string } | null
}

/** A new text from the page: one that was sent from here changes nothing; any other (undo, AI, another section) is shown */
function follow(held: Held, value: string): Held {
  const at = held.sent.indexOf(value)
  return at < 0 ? { seen: value, sent: [], text: value, note: null } : { ...held, seen: value, sent: held.sent.slice(at + 1) }
}

const isRefusal = (answer: unknown): answer is { refused: string } => typeof answer === 'object' && answer !== null && 'refused' in answer

export function LimitedField({ value, limit, locale, multiline, figures, onChange, box }: LimitedFieldProps): ReactElement {
  const countId = useId()
  const ref = useRef<Box>(null)
  /** the field just before a change: its own text, which may show line breaks otherwise than the page stores them */
  const was = useRef<{ before: string; start: number | undefined } | null>(null)
  const how = useRef('')
  /** the same, while a keyboard for Chinese writes */
  const composing = useRef<{ before: string; start: number | undefined } | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [held, setHeld] = useState<Held>({ seen: value, sent: [], text: value, note: null })
  if (value !== held.seen) setHeld(follow(held, value))
  const shown = draft ?? held.text

  useEffect(() => {
    const field = ref.current
    const note = (event: Event): void => {
      if (composing.current || !field) return
      was.current = { before: field.value, start: field.selectionStart ?? undefined }
      how.current = (event as InputEvent).inputType ?? ''
    }
    field?.addEventListener('beforeinput', note)
    return () => field?.removeEventListener('beforeinput', note)
  }, [])

  const take = (field: Box, from: { before: string; start: number | undefined } | null, composed: boolean): void => {
    let next = field.value
    let cut = false
    if (limit !== undefined) {
      const kept = keepWithin(from?.before ?? held.text, next, limit, from?.start, field.selectionEnd ?? undefined)
      if (kept.cut) {
        next = kept.value
        field.value = next
        field.setSelectionRange?.(kept.caret, kept.caret)
        // a single key that does nothing needs no words
        cut = composed || how.current !== 'insertText' || [...kept.inserted].length > 1
      }
    }
    was.current = null
    how.current = ''
    if (next === held.text) {
      if (cut) setHeld((now) => ({ ...now, note: 'cut' }))
      return
    }
    const answer = onChange(next)
    if (isRefusal(answer)) {
      setHeld((now) => ({ ...now, note: answer }))
      return
    }
    const back = typeof answer === 'string' ? answer : next
    setHeld((now) => ({ ...now, text: next, sent: [...now.sent, back], note: cut ? 'cut' : null }))
  }

  /** Where the browser has `maxlength` it would cut a paste without a word: a paste that does not fit is put in here */
  const paste = (event: ClipboardEvent<Box>): void => {
    const field = event.currentTarget
    const words = event.clipboardData.getData('text/plain').replace(/[\r\n]+/g, ' ')
    const before = field.value
    const [from, to] = [field.selectionStart ?? before.length, field.selectionEnd ?? before.length]
    if (limit === undefined || before.length - (to - from) + words.length <= limit) return
    event.preventDefault()
    field.value = before.slice(0, from) + words + before.slice(to)
    field.setSelectionRange?.(from + words.length, from + words.length)
    how.current = 'insertFromPaste'
    take(field, { before, start: from }, false)
  }

  const props = {
    ...box,
    ...(box?.maxLength === undefined ? {} : { onPaste: paste }),
    ref: ref as never,
    value: shown,
    'aria-describedby': [box?.['aria-describedby'], limit === undefined ? undefined : countId].filter(Boolean).join(' ') || undefined,
    onChange: (event: { currentTarget: Box }) => {
      if (composing.current) setDraft(event.currentTarget.value)
      else take(event.currentTarget, was.current, false)
    },
    onCompositionStart: (event: CompositionEvent<Box>) => {
      composing.current = { before: event.currentTarget.value, start: event.currentTarget.selectionStart ?? undefined }
      // or the browser would cut the words as they are picked, unsaid
      event.currentTarget.removeAttribute('maxlength')
    },
    onCompositionEnd: (event: FormEvent<Box>) => {
      const from = composing.current
      composing.current = null
      setDraft(null)
      if (box?.maxLength !== undefined) event.currentTarget.setAttribute('maxlength', String(box.maxLength))
      if (from) take(event.currentTarget, from, true)
    },
  }
  const words = limit === undefined ? '' : countNote(shown.length, limit, locale)
  const count = figures && words ? `${shown.length}/${limit}` : words
  const over = limit !== undefined && shown.length > limit
  const { note } = held

  return (
    <div className="min-w-0">
      {multiline ? <Textarea {...(props as ComponentProps<typeof Textarea>)} /> : <Input type="text" {...(props as ComponentProps<typeof Input>)} />}
      {limit === undefined ? null : (
        // the line is there before the count is, so nothing below moves when it shows
        <div className="min-h-[1.125rem] text-right text-xs leading-[1.125rem]">
          <span id={countId} data-text-count={count ? '' : undefined} className={`tabular-nums ${over ? 'text-ink font-medium' : 'text-ink-muted'}`}>
            {count}
          </span>
        </div>
      )}
      {/* the words float over what follows, which therefore stays where it is */}
      <div aria-live="polite" className="relative">
        {note === null ? null : (
          <p
            role="status"
            className="absolute inset-x-0 top-0 z-10 rounded-[var(--radius-control)] border border-line bg-surface px-2 py-1 text-xs font-medium text-ink shadow-[var(--shadow-card)]"
          >
            {note === 'cut' ? cutNote(limit as number, locale) : note.refused}
          </p>
        )}
      </div>
    </div>
  )
}
