'use client'
// The library of the full-window editor: every section with its real look, added with one click or dragged onto the page,
// and the plus button that opens it for one place. What a section is called and starts with is in section-catalog.ts.
import { BUILTIN_COMBINATIONS, type BuiltinCombination, COMBINATION_GROUPS } from '@platform/renderer/builtin-combinations'
import type { PageData } from '@platform/sitespec'
import { type ComponentData, createUsePuck, type Data, Drawer, useGetPuck } from '@puckeditor/core'
import { createContext, type PointerEvent, type ReactElement, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type CombinationsResult, listCombinationsAction } from '@/app/editor/saved-combinations-action'
import { Button } from '@/components/ui/button'
import { MAX_TOTAL_BLOCKS, measurePageTree } from './dnd-guards.ts'
import { withCombination } from './editor-plugins.tsx'
import { type EditorPlaceProps, type InsertPlace, useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { addedToGrid, afterSelectedTile, insertSection } from './grid-tiles.tsx'
import { shownBlocks } from './puck-data.ts'
import { QuickAdd } from './quick-add.tsx'
import { findDeep, isBuyerForm, readyBlocks, readyName, readyOf, withoutBlock } from './ready-combinations.tsx'
import { NEEDS_NOTE, SECTION_CATEGORIES, SECTION_TYPES, type SectionCategory, sectionCategory, sectionName, sectionNeeds } from './section-catalog.ts'
import { matches, searchWords, sectionMatches } from './section-search.ts'
import { SectionThumbnail, type ThumbnailBlock, thumbnailBlock } from './section-thumbnail.tsx'
import { findBlockById } from './tree.ts'

const COPY = {
  en: {
    hint: 'Click a section to add it, or drag it onto the page.',
    all: 'All',
    saved: 'Saved by you',
    ready: 'Ready-made',
    formLeft: 'The page already has an inquiry form, so a second one was left out.',
    choose: 'Kinds of sections',
    add: (name: string) => `Add ${name}`,
    after: (name: string) => `It goes right after: ${name}`,
    atTop: 'It goes at the top of the page.',
    anywhere: 'Put it where it fits best',
    added: (name: string) => `Added: ${name}`,
    full: `This page is full: it holds at most ${MAX_TOTAL_BLOCKS} parts. Delete some first.`,
    readOnly: 'You can look at this page, but not change it.',
    savedFailed: 'Your saved sections could not be read.',
    retry: 'Try again',
    plus: 'Add a section here',
    search: 'Search sections',
    noMatch: 'Nothing found. Try another word.',
  },
  'zh-CN': {
    hint: '点一下即可加入，也可以拖到页面上。',
    all: '全部',
    saved: '我保存的',
    ready: '现成组合',
    formLeft: '页面已经有询盘表单，所以没有再加一个。',
    choose: '内容种类',
    add: (name: string) => `加入${name}`,
    after: (name: string) => `将放在“${name}”后面`,
    atTop: '将放在页面最上面。',
    anywhere: '放到最合适的位置',
    added: (name: string) => `已加入：${name}`,
    full: `页面已满：最多 ${MAX_TOTAL_BLOCKS} 个部分。请先删除一些。`,
    readOnly: '您可以查看这个页面，但不能修改。',
    savedFailed: '没能读取您保存的内容。',
    retry: '重试',
    plus: '在这里加内容',
    search: '搜索内容',
    noMatch: '没有找到，换个词试试。',
  },
} as const

const ZONE = 'root:default-zone'

// ---------------------------------------------------------------- where a new section goes

/** Stay at the very top, in this order */
const OPENING = ['Header', 'Announcement', 'Breadcrumb', 'Hero', 'PageHeader']
/** Close a page: what a buyer does after reading. New content goes above them. */
const CLOSING = new Set(['InquiryForm', 'ContactForm', 'InquiryBar', 'InquiryCart', 'ChatLauncher', 'Footer', 'CookieNotice'])
const LAST = new Set(['InquiryBar', 'ChatLauncher', 'Footer', 'CookieNotice'])

type Block = { type: string; props: Record<string, unknown> }
const holds = (block: Block, id: string) => findBlockById({ content: [block] } as unknown as PageData, id) !== undefined

/** The index in the page a new section of this type takes. A place the merchant pointed at always wins. */
export function placeFor(content: readonly Block[], type: string, place: InsertPlace, selectedId?: string): number {
  if (place === 'top') return 0
  if (place !== 'sensible') {
    const at = content.findIndex((block) => holds(block, place.afterId))
    if (at >= 0) return at + 1
  }
  const rank = OPENING.indexOf(type)
  if (rank >= 0) {
    const next = content.findIndex((block) => {
      const other = OPENING.indexOf(block.type)
      return other < 0 || other > rank
    })
    return next < 0 ? content.length : next
  }
  if (LAST.has(type)) return content.length
  const selected = selectedId ? content.findIndex((block) => holds(block, selectedId)) : -1
  if (selected >= 0 && !CLOSING.has(content[selected]?.type ?? '')) return selected + 1
  let end = content.length
  const above = CLOSING.has(type) ? LAST : CLOSING
  while (end > 0 && above.has(content[end - 1]?.type ?? '')) end -= 1
  return end
}

/** Brings a section of the canvas into view once Puck has drawn it */
function reveal(id: string): void {
  setTimeout(() => {
    for (const frame of document.querySelectorAll('iframe')) {
      const element = frame.contentDocument?.querySelector(`[data-puck-component="${CSS.escape(id)}"]`)
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      element?.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' })
    }
  }, 120)
}

// ---------------------------------------------------------------- one section in the list

interface LibraryState {
  uiLocale: EditorLocale
  contentLocale: EditorLocale
  canEdit: boolean
  add: (type: string) => void
  addReady: (combination: BuiltinCombination) => void
  /** ids of the ready-made combinations the page has no room for */
  noRoom: ReadonlySet<string>
}
const LibraryContext = createContext<LibraryState | null>(null)
const usePuck = createUsePuck()

/** Further than this, the pointer was dragging */
const CLICK_PX = 5

interface CardProps {
  label: string
  name: string
  note?: string
  onAdd?: () => void
  children: ReactElement
  /** no room on the page: a click says so, and there is nothing to grab */
  full?: boolean
}

function Card({ label, name, note, full, onAdd, children }: CardProps): ReactElement {
  const from = useRef<{ x: number; y: number } | null>(null)
  const picture = (
    <>
      <div className="overflow-hidden rounded-[var(--radius-control)] border border-line">{children}</div>
      <p className="mt-2 text-sm font-medium text-ink [overflow-wrap:anywhere]">{name}</p>
      {note ? <p className="text-xs text-ink-muted">{note}</p> : null}
    </>
  )
  const box = 'block w-full rounded-[var(--radius-card)] border border-line bg-surface p-2 text-start'
  if (!onAdd) return <div className={box}>{picture}</div>
  return (
    // biome-ignore lint/a11y/useSemanticElements: dnd-kit starts no drag from inside a button, and this one is dragged too
    <div
      role="button"
      tabIndex={0}
      aria-label={note ? `${label}. ${note}` : label}
      className={`${box} ${full ? 'cursor-default' : 'cursor-grab'} hover:border-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand`}
      onPointerDown={(event: PointerEvent) => {
        from.current = { x: event.clientX, y: event.clientY }
      }}
      // A slow press already counts as the start of a drag, and dnd-kit then cancels the click. If the pointer has not
      // moved, it was a click all the same.
      onClick={(event) => {
        const start = from.current
        from.current = null
        if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_PX) return
        onAdd()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        if (!event.repeat) onAdd()
      }}
    >
      {picture}
    </div>
  )
}

/**
 * Puck draws each item of its Drawer twice: the one that is dragged, and a copy that stays in the list meanwhile. Only the
 * first is a button, and the only one: dnd-kit makes one of the element it drags unless that has a role already.
 */
function useDragged() {
  const ref = useRef<HTMLDivElement>(null)
  const [real, setReal] = useState(false)
  // before dnd-kit looks at the element
  useLayoutEffect(() => {
    const dragged = ref.current?.closest('[data-testid^="drawer-item:"]')
    dragged?.setAttribute('role', 'group')
    dragged?.setAttribute('tabindex', '-1')
    setReal(Boolean(dragged))
  }, [])
  return { ref, real }
}

function DrawerCard({ name: type }: { name: string }): ReactElement {
  const library = useContext(LibraryContext)
  const { ref, real } = useDragged()
  const { uiLocale, contentLocale, canEdit, add } = library as LibraryState
  const name = sectionName(type, uiLocale)
  const needs = sectionNeeds(type)
  return (
    <div ref={ref} data-section-card={real ? type : undefined} aria-hidden={real ? undefined : true}>
      <Card
        name={name}
        label={COPY[uiLocale].add(name)}
        note={needs ? NEEDS_NOTE[needs][uiLocale] : undefined}
        onAdd={real && canEdit ? () => add(type) : undefined}
      >
        <SectionThumbnail type={type} contentLocale={contentLocale} />
      </Card>
    </div>
  )
}

function ReadyCard({ name: item }: { name: string }): ReactElement {
  const { uiLocale, contentLocale, canEdit, addReady, noRoom } = useContext(LibraryContext) as LibraryState
  const { ref, real } = useDragged()
  const config = usePuck((s) => s.config)
  const combination = readyOf(item)
  // the same parts a click adds, filled where a picture would stay empty
  const blocks = useMemo(
    () => (combination ? readyBlocks(combination, config).flatMap((block) => thumbnailBlock(block.type, contentLocale, { content: block.props }) ?? []) : []),
    [combination, config, contentLocale],
  )
  if (!combination) return <div />
  const name = combination.name[uiLocale]
  // the same words as on the card of each section; examples to replace say more than example pictures do
  const needs = new Set(combination.blocks.flatMap(({ type }) => sectionNeeds(type) ?? []))
  if (needs.size > 1) needs.delete('pictures')
  // with no room, the card says what a click on it says
  const note = noRoom.has(combination.id) ? COPY[uiLocale].full : [...needs].map((need) => NEEDS_NOTE[need][uiLocale]).join(uiLocale === 'en' ? '. ' : '；')
  return (
    <div ref={ref} data-ready-combination={real ? combination.id : undefined} aria-hidden={real ? undefined : true}>
      <Card
        name={name}
        label={COPY[uiLocale].add(name)}
        note={note || undefined}
        full={noRoom.has(combination.id)}
        onAdd={real && canEdit ? () => addReady(combination) : undefined}
      >
        <SectionThumbnail type={blocks[0]?.type ?? ''} contentLocale={contentLocale} blocks={blocks as readonly ThumbnailBlock[]} maxHeight={240} />
      </Card>
    </div>
  )
}

// ---------------------------------------------------------------- adding one

/** What a click in the library does, also for the strip above it: the chosen place, the limit, one step of undo. */
function useAddSection(uiLocale: EditorLocale) {
  const c = COPY[uiLocale]
  const editor = useEditorWindow()
  const getPuck = useGetPuck()
  const place = editor?.insertPlace ?? 'sensible'

  const done = (said: string, id: string): void => {
    // what is added next goes after this one, not between it and the place before it
    if (place !== 'sensible') editor?.openLibraryAt({ afterId: id })
    editor?.notify(said, 'success')
    reveal(id)
  }

  const add = (type: string): void => {
    const { appState, config, selectedItem } = getPuck()
    const { data } = appState
    const starts = { content: [{ type, props: config.components[type]?.defaultProps ?? {} }] }
    if (measurePageTree(data).totalBlocks + measurePageTree(starts).totalBlocks > MAX_TOTAL_BLOCKS) {
      editor?.notify(c.full, 'danger')
      return
    }
    // a place the merchant pointed at wins
    const tile = place === 'sensible' ? afterSelectedTile(getPuck, type) : null
    const id = insertSection(getPuck, type, tile?.zone ?? ZONE, tile?.index ?? placeFor(data.content, type, place, selectedItem?.props.id))
    done(tile ? addedToGrid(type, uiLocale) : c.added(sectionName(type, uiLocale)), id)
  }
  return { add, done }
}

/** A form that some buyers cannot see is not the form of the page */
const takesNoForm = (data: Data): boolean => shownBlocks(data.content).some((block) => isBuyerForm(block.type))
const withoutForms = (blocks: readonly ComponentData[]) => blocks.filter((block) => !isBuyerForm(block.type))
const countParts = (content: readonly unknown[]) => measurePageTree({ content }).totalBlocks

/** Several blocks at once, for a saved or a ready-made combination: one step of undo, all of them or none. */
function useAddGroup(uiLocale: EditorLocale, requiredBlockIds: readonly string[]) {
  const c = COPY[uiLocale]
  const editor = useEditorWindow()
  const getPuck = useGetPuck()
  const place = editor?.insertPlace ?? 'sensible'
  const { done } = useAddSection(uiLocale)

  const addBlocks = (name: string, blocks: readonly ComponentData[], data = getPuck().appState.data, at?: number, also?: string): boolean => {
    const { config, dispatch, selectedItem } = getPuck()
    const index = at ?? placeFor(data.content, blocks[0]?.type ?? '', place, selectedItem?.props.id)
    const next = withCombination(data, blocks, index, config, requiredBlockIds)
    if (!next) {
      editor?.notify(c.full, 'danger')
      return false
    }
    dispatch({ type: 'setData', data: next.data, recordHistory: true })
    dispatch({ type: 'setUi', ui: { itemSelector: { index: next.last, zone: ZONE } } })
    const said = also ? `${c.added(name)}${uiLocale === 'en' ? '. ' : '。'}${also}` : c.added(name)
    done(said, String(next.data.content[next.last]?.props.id))
    return true
  }

  /** `dropped`: the stand-in a dragged card left on the page, which the combination takes the place of */
  const addReady = (combination: BuiltinCombination, dropped?: string): void => {
    const { appState, config } = getPuck()
    let { data } = appState
    let at: number | undefined
    if (dropped) {
      // dropped into a container, it goes right after that section: these are sections of the page
      const holder = data.content.findIndex((block) => holds(block, dropped))
      at = data.content[holder]?.props.id === dropped ? holder : holder + 1
      data = { ...data, content: withoutBlock(data.content, dropped) }
    }
    const all = readyBlocks(combination, config)
    const blocks = takesNoForm(data) ? withoutForms(all) : all
    const added = addBlocks(combination.name[uiLocale], blocks, data, at, blocks.length < all.length ? c.formLeft : undefined)
    // a card with no room is not draggable, so this is only if the page filled up under a drag
    // taken out with Puck's own removal, which also forgets it in the steps
    const left = added || !dropped ? undefined : getPuck().getSelectorForId(dropped)
    if (left) getPuck().dispatch({ type: 'remove', index: left.index, zone: left.zone ?? ZONE, recordHistory: true })
  }
  return { addBlocks, addReady }
}

/** The "Add" panel of the window: the popular sections in a strip, then the whole library */
export function SectionAddPanel(props: EditorPlaceProps): ReactElement {
  const { add } = useAddSection(props.uiLocale)
  const known = useGetPuck()().config.components
  return (
    <>
      {props.canEdit ? (
        <div className="px-4 pt-4">
          <QuickAdd uiLocale={props.uiLocale} has={(type) => Boolean(known[type])} add={add} />
        </div>
      ) : null}
      <SectionLibrary {...props} />
    </>
  )
}

// ---------------------------------------------------------------- the panel

type Saved = Extract<CombinationsResult, { ok: true }>['combinations'][number]
type Shown = SectionCategory | 'all' | 'saved' | 'ready'

export function SectionLibrary({ uiLocale, contentLocale, canEdit, siteId, requiredBlockIds }: EditorPlaceProps): ReactElement {
  const c = COPY[uiLocale]
  const editor = useEditorWindow()
  const getPuck = useGetPuck()
  const place = editor?.insertPlace ?? 'sensible'
  const [shown, setShown] = useState<Shown>('all')
  const [saved, setSaved] = useState<Saved[] | 'failed' | null>(null)
  const list = useRef<HTMLDivElement>(null)
  const [typed, setTyped] = useState('')
  // what is searched for: Chinese that is still being composed is not yet a word
  const [sought, setSought] = useState('')
  const words = searchWords(sought)
  // a search looks in the whole library; the kind that was chosen comes back when it is cleared
  const kind: Shown = words ? 'all' : shown

  const readSaved = async (site: string): Promise<void> => {
    const result = await listCombinationsAction(site).catch(() => null)
    setSaved(result?.ok ? result.combinations : 'failed')
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for each site, when the library opens
  useEffect(() => {
    if (siteId) void readSaved(siteId)
  }, [siteId])

  const { add } = useAddSection(uiLocale)
  const { addBlocks, addReady } = useAddGroup(uiLocale, requiredBlockIds)

  // the cards with no room on the page as it is now, said before anything is dragged. How many parts a combination has is
  // counted once; every change of the page then only has the page to count
  const config = usePuck((s) => s.config)
  const sizes = useMemo(
    () =>
      kind === 'ready' || words
        ? BUILTIN_COMBINATIONS.map((item) => {
            const blocks = readyBlocks(item, config)
            return { id: item.id, all: countParts(blocks), noForm: countParts(withoutForms(blocks)) }
          })
        : [],
    [kind, words, config],
  )
  const full = usePuck((s) => {
    if (sizes.length === 0) return ''
    const room = MAX_TOTAL_BLOCKS - measurePageTree(s.appState.data).totalBlocks
    const formLeft = takesNoForm(s.appState.data)
    return sizes
      .filter((size) => (formLeft ? size.noForm : size.all) > room)
      .map((size) => size.id)
      .join()
  })
  const noRoom = new Set(full.split(','))

  // Before the next paint, and before a sheet on a phone closes over the library
  const dropped = usePuck((s) => findDeep(s.appState.data.content, (block) => readyOf(block.type) !== undefined)?.props.id)
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each drop
  useLayoutEffect(() => {
    const standIn = dropped ? findDeep(getPuck().appState.data.content, (block) => block.props.id === dropped) : undefined
    const combination = standIn ? readyOf(standIn.type) : undefined
    if (combination) addReady(combination, String(dropped))
  }, [dropped])

  const placeNote = (): string | null => {
    if (place === 'top') return c.atTop
    if (place === 'sensible') return null
    const block = findBlockById(getPuck().appState.data as unknown as PageData, place.afterId)
    return block ? c.after(sectionName(block.type, uiLocale)) : null
  }
  const note = placeNote()

  const known = getPuck().config.components
  const groups = SECTION_CATEGORIES.map(([id, en, zh]) => ({
    id,
    title: uiLocale === 'zh-CN' ? zh : en,
    types: SECTION_TYPES.filter((type) => sectionCategory(type) === id && known[type] && (!words || sectionMatches(type, words))),
  }))
  const allSaved = Array.isArray(saved) ? saved : []
  const combinations = words ? allSaved.filter((item) => matches(words, item.name)) : allSaved
  const ready =
    kind === 'ready' || words
      ? BUILTIN_COMBINATIONS.filter((item) => item.blocks.every(({ type }) => known[type]) && (!words || matches(words, item.name.en, item.name['zh-CN'])))
      : []
  const nothing = words && typed === sought && ready.length === 0 && combinations.length === 0 && groups.every(({ types }) => types.length === 0)
  const chips: readonly (readonly [Shown, string])[] = [
    ['all', c.all],
    ...(allSaved.length > 0 ? [['saved', c.saved] as const] : []),
    ['ready', c.ready],
    ...groups.map(({ id, title }) => [id, title] as const),
  ]
  const show = (next: Shown): void => {
    setShown(next)
    list.current?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <LibraryContext.Provider value={{ uiLocale, contentLocale, canEdit, add, addReady, noRoom }}>
      <div data-section-library="" className="flex flex-col gap-4 p-4">
        <p className="text-sm text-ink-muted">{canEdit ? c.hint : c.readOnly}</p>
        {canEdit && note ? (
          <div className="flex flex-col items-start gap-2 rounded-[var(--radius-control)] bg-brand-soft p-3 text-sm text-ink">
            <p data-insert-place="">{note}</p>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => editor?.openLibraryAt('sensible')}>
              {c.anywhere}
            </Button>
          </div>
        ) : null}
        <input
          type="search"
          aria-label={c.search}
          placeholder={c.search}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value)
            if (!(event.nativeEvent as InputEvent).isComposing) setSought(event.target.value)
          }}
          onCompositionEnd={(event) => {
            setTyped(event.currentTarget.value)
            setSought(event.currentTarget.value)
          }}
          // Delete and Backspace in here correct the words, and must not reach the selected section
          onKeyDown={(event) => event.stopPropagation()}
          className="min-h-11 w-full rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        />
        {words ? null : (
          <fieldset className="flex flex-wrap gap-2">
            <legend className="sr-only">{c.choose}</legend>
            {chips.map(([id, title]) => (
              <button
                key={id}
                type="button"
                aria-pressed={shown === id}
                data-section-category={id}
                onClick={() => show(id)}
                className="min-h-11 rounded-full border border-line bg-surface px-4 text-sm text-ink hover:border-brand aria-pressed:border-brand aria-pressed:bg-brand-soft aria-pressed:font-medium"
              >
                {title}
              </button>
            ))}
          </fieldset>
        )}
        <div ref={list} className="flex flex-col gap-6">
          <p role="status" className={nothing ? 'py-6 text-center text-sm text-ink-muted' : 'sr-only'}>
            {nothing ? c.noMatch : ''}
          </p>
          {saved === 'failed' && siteId ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
              <span>{c.savedFailed}</span>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void readSaved(siteId)}>
                {c.retry}
              </Button>
            </div>
          ) : null}
          {combinations.length > 0 && (kind === 'all' || kind === 'saved') ? (
            <section aria-label={c.saved} className="flex flex-col gap-3">
              <h3 className="type-body-strong">{c.saved}</h3>
              {combinations.map((item) => (
                <div key={item.id} data-saved-combination={item.id}>
                  <Card name={item.name} label={c.add(item.name)} onAdd={canEdit ? () => addBlocks(item.name, item.blocks as ComponentData[]) : undefined}>
                    <SectionThumbnail
                      type={item.blocks[0]?.type ?? ''}
                      contentLocale={contentLocale}
                      blocks={item.blocks as readonly ThumbnailBlock[]}
                      maxHeight={240}
                    />
                  </Card>
                </div>
              ))}
            </section>
          ) : null}
          {ready.length > 0
            ? COMBINATION_GROUPS.map((group) => {
                const here = ready.filter((item) => item.group === group.id)
                return here.length > 0 ? (
                  <section key={group.id} aria-label={group.name[uiLocale]} className="flex flex-col gap-3">
                    <h3 className="type-body-strong">{group.name[uiLocale]}</h3>
                    <Drawer>
                      {here.map((item) => (
                        <Drawer.Item key={item.id} name={readyName(item)} isDragDisabled={!canEdit || noRoom.has(item.id)}>
                          {ReadyCard}
                        </Drawer.Item>
                      ))}
                    </Drawer>
                  </section>
                ) : null
              })
            : null}
          {groups
            .filter(({ id, types }) => types.length > 0 && (kind === 'all' || kind === id))
            .map(({ id, title, types }) => (
              <section key={id} aria-label={title} className="flex flex-col gap-3">
                <h3 className="type-body-strong">{title}</h3>
                <Drawer>
                  {types.map((type) => (
                    <Drawer.Item key={type} name={type} isDragDisabled={!canEdit}>
                      {DrawerCard}
                    </Drawer.Item>
                  ))}
                </Drawer>
              </section>
            ))}
        </div>
      </div>
    </LibraryContext.Provider>
  )
}

// ---------------------------------------------------------------- the plus button

/** Drawn on the lower edge of a section in the canvas: opens the library for the place right after it. */
export function SectionPlus({ sectionId }: { sectionId: string }): ReactElement | null {
  const editor = useEditorWindow()
  if (!editor?.canEdit) return null
  return (
    <button
      type="button"
      data-section-plus={sectionId}
      aria-label={COPY[editor.uiLocale].plus}
      title={COPY[editor.uiLocale].plus}
      // Puck's overlay lets the pointer through to the section below it, which would select it instead
      style={{ pointerEvents: 'auto' }}
      className="inline-flex size-11 items-center justify-center rounded-full border-2 border-surface bg-brand text-on-brand shadow-[var(--shadow-floating)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      onClick={(event) => {
        event.stopPropagation()
        editor.openLibraryAt({ afterId: sectionId })
      }}
    >
      <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
        <path d="M12 5v14M5 12h14" />
      </svg>
    </button>
  )
}
