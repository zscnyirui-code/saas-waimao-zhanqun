'use client'
// The one text field with a limit: typing stops at it, a paste is cut with a word about it, and the count shows near it.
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
  onChange: (value: string) => void
  /** everything else goes to the input or textarea as it is */
  box?: Omit<ComponentProps<'input'> & ComponentProps<'textarea'>, 'value' | 'onChange' | 'ref'>
}

export function LimitedField({ value, limit, locale, multiline, onChange, box }: LimitedFieldProps): ReactElement {
  const countId = useId()
  const ref = useRef<Box>(null)
  /** where the selection began before the change */
  const start = useRef<number | undefined>(undefined)
  const how = useRef('')
  /** the text as it was when a keyboard for Chinese began to write */
  const composing = useRef<{ before: string; start: number | undefined } | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [cut, setCut] = useState<string | null>(null)
  const shown = draft ?? value
  // said until the text changes again; the new text arrives a render later than the cut
  useEffect(() => setCut((was) => (was === value ? was : null)), [value])

  useEffect(() => {
    const field = ref.current
    const note = (event: Event): void => {
      if (composing.current) return
      start.current = field?.selectionStart ?? undefined
      how.current = (event as InputEvent).inputType ?? ''
    }
    field?.addEventListener('beforeinput', note)
    return () => field?.removeEventListener('beforeinput', note)
  }, [])

  const take = (field: Box, before: string, from: number | undefined, composed: boolean): void => {
    let next = field.value
    if (limit !== undefined) {
      const kept = keepWithin(before, next, limit, from, field.selectionEnd ?? undefined)
      if (kept.cut) {
        next = kept.value
        field.value = next
        field.setSelectionRange?.(kept.caret, kept.caret)
        // a single key that does nothing needs no words
        if (composed || how.current !== 'insertText' || [...kept.inserted].length > 1) setCut(next)
      }
    }
    start.current = undefined
    how.current = ''
    if (next !== value) onChange(next)
  }

  /** Where the browser has `maxlength` it would cut a paste without a word: a paste that does not fit is put in here */
  const paste = (event: ClipboardEvent<Box>): void => {
    const field = event.currentTarget
    const words = event.clipboardData.getData('text/plain').replace(/[\r\n]+/g, ' ')
    const [from, to] = [field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length]
    if (limit === undefined || field.value.length - (to - from) + words.length <= limit) return
    event.preventDefault()
    field.value = field.value.slice(0, from) + words + field.value.slice(to)
    field.setSelectionRange?.(from + words.length, from + words.length)
    how.current = 'insertFromPaste'
    take(field, value, from, false)
  }

  const props = {
    ...box,
    ...(box?.maxLength === undefined ? {} : { onPaste: paste }),
    ref: ref as never,
    value: shown,
    'aria-describedby': [box?.['aria-describedby'], limit === undefined ? undefined : countId].filter(Boolean).join(' ') || undefined,
    onChange: (event: { currentTarget: Box }) => {
      if (composing.current) setDraft(event.currentTarget.value)
      else take(event.currentTarget, value, start.current, false)
    },
    onCompositionStart: (event: CompositionEvent<Box>) => {
      composing.current = { before: value, start: event.currentTarget.selectionStart ?? undefined }
      // or the browser would cut the words as they are picked, unsaid
      event.currentTarget.removeAttribute('maxlength')
    },
    onCompositionEnd: (event: FormEvent<Box>) => {
      const was = composing.current
      composing.current = null
      setDraft(null)
      if (box?.maxLength !== undefined) event.currentTarget.setAttribute('maxlength', String(box.maxLength))
      if (was) take(event.currentTarget, was.before, was.start, true)
    },
  }
  const count = limit === undefined ? '' : countNote(shown.length, limit, locale)
  const over = limit !== undefined && shown.length > limit

  return (
    <div className="min-w-0">
      {multiline ? <Textarea {...(props as ComponentProps<typeof Textarea>)} /> : <Input type="text" {...(props as ComponentProps<typeof Input>)} />}
      {limit === undefined ? null : (
        // the line is there before the count is, so nothing below moves when it shows
        <div className="min-h-[1.125rem] text-right text-xs leading-[1.125rem]">
          <span id={countId} data-text-count={count ? '' : undefined} className={`tabular-nums ${over ? 'text-danger' : 'text-ink-muted'}`}>
            {count}
          </span>
        </div>
      )}
      {limit === undefined ? null : (
        <div aria-live="polite">
          {cut !== null && cut === value ? (
            <p role="status" className="text-xs font-medium text-ink">
              {cutNote(limit, locale)}
            </p>
          ) : null}
        </div>
      )}
    </div>
  )
}
