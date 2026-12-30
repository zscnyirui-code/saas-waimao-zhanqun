'use client'
// The looks of a section as pictures of the section itself, drawn by the library's thumbnail: in the bar on the section
// and in its settings. Only in the full-window editor; the advanced editor keeps its diagrams (variant-picker.tsx).
import { createUsePuck } from '@puckeditor/core'
import { type ReactElement, useMemo, useState } from 'react'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { type Look, looksOf } from './section-choices.ts'
import { SectionThumbnail, type ThumbnailSite } from './section-thumbnail.tsx'
import { VariantPicker, type VariantPickerProps } from './variant-picker.tsx'

const usePuck = createUsePuck()
const useSite = (): ThumbnailSite | undefined => usePuck((s) => (s.config.root?.metadata as { site?: ThumbnailSite } | undefined)?.site)

const LOOK_COPY = {
  en: {
    group: 'Looks',
    look: (n: number, of: number) => `Look ${n} of ${of}`,
    now: 'In use',
    hides: 'Leaves out some of your text',
    more: (n: number) => `Show ${n} more`,
  },
  'zh-CN': {
    group: '样子',
    look: (n: number, of: number) => `第 ${n} 种样子，共 ${of} 种`,
    now: '正在使用',
    hides: '有些文字不会显示',
    more: (n: number) => `再看 ${n} 种`,
  },
} as const

/** This many looks are shown at first, the one in use among them */
const FIRST = 4

/** Whether a section has looks to choose from. It is asked for the kind of section, not again for every letter typed. */
export function useHasLooks(type: string, props: Record<string, unknown> | undefined): boolean {
  const site = useSite()
  // biome-ignore lint/correctness/useExhaustiveDependencies: which looks there are does not hang on the words in them
  return useMemo(() => props !== undefined && looksOf(type, props, 'en', site) !== null, [type, site, props === undefined])
}

/** The section in each of its looks. One click puts a look on the page; the words and pictures stay. */
export function LookPictures({
  type,
  props,
  uiLocale,
  contentLocale,
  onChoose,
  readOnly = false,
}: {
  type: string
  props: Record<string, unknown>
  uiLocale: EditorLocale
  contentLocale: EditorLocale
  onChoose: (look: Look) => void
  readOnly?: boolean
}): ReactElement | null {
  const c = LOOK_COPY[uiLocale]
  const site = useSite()
  const looks = useMemo(() => looksOf(type, props, contentLocale, site), [type, props, contentLocale, site])
  const [all, setAll] = useState(false)
  // a look from further on that was in use when the pictures came up. It keeps its place, so none moves under the pointer.
  const [kept, setKept] = useState<string | null>(null)
  if (!looks) return null
  const { options, current } = looks
  const place = options.findIndex((look) => look.id === kept)
  const few = place < FIRST ? options.slice(0, FIRST) : options.filter((_, n) => n < FIRST - 1 || n === place)
  // the look in use is always among them, also when it was chosen elsewhere
  if (options.some((look) => look.id === current) && !few.some((look) => look.id === current)) setKept(current)
  const shown = all ? options : few
  return (
    <fieldset data-look-pictures={type} className="flex flex-col gap-2">
      <legend className="sr-only">{c.group}</legend>
      <div className="grid grid-cols-2 gap-2">
        {shown.map((look) => {
          const used = look.id === current
          return (
            <button
              key={look.id}
              type="button"
              disabled={readOnly}
              aria-pressed={used}
              aria-label={[c.look(options.indexOf(look) + 1, options.length), look.hidesText ? c.hides : ''].filter(Boolean).join('. ')}
              data-look-option={look.id}
              onClick={() => onChoose(look)}
              className="flex min-h-11 min-w-0 cursor-pointer flex-col gap-1 rounded-[var(--radius-control)] border-2 border-line bg-surface p-1.5 text-start text-xs text-ink-muted hover:border-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand aria-pressed:border-brand aria-pressed:bg-brand-soft"
            >
              <SectionThumbnail type={type} contentLocale={contentLocale} look={look.look} content={look.content} maxHeight={120} />
              {used ? <span className="font-medium text-brand">{c.now}</span> : null}
              {look.hidesText ? <span>{c.hides}</span> : null}
            </button>
          )
        })}
      </div>
      {!all && options.length > FIRST ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="min-h-11 cursor-pointer rounded-[var(--radius-control)] border border-line bg-surface px-4 text-sm text-ink hover:border-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          {c.more(options.length - FIRST)}
        </button>
      ) : null}
    </fieldset>
  )
}

/** The same pictures as a field in the settings of the selected section */
export default function LookField(props: VariantPickerProps): ReactElement {
  const contentLocale = useEditorWindow()?.contentLocale ?? 'en'
  const item = usePuck((s) => s.selectedItem)
  if (item?.type !== props.blockType) return <VariantPicker {...props} />
  return (
    <LookPictures
      type={props.blockType}
      props={item.props}
      uiLocale={props.locale}
      contentLocale={contentLocale}
      onChoose={(look) => props.onChange(look.id)}
      readOnly={props.readOnly}
    />
  )
}
