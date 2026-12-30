'use client'
// The library of the full-window editor: every section with its real look, added with one click or dragged onto the page,
// and the plus button that opens it for one place. What a section is called and starts with is in section-catalog.ts.
import type { PageData } from '@platform/sitespec'
import { type ComponentData, Drawer, useGetPuck } from '@puckeditor/core'
import { createContext, type PointerEvent, type ReactElement, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { type CombinationsResult, listCombinationsAction } from '@/app/editor/saved-combinations-action'
import { changeSiteLook } from '@/app/editor/site-look'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { defaultBaseTheme } from './block-preview.tsx'
import { MAX_TOTAL_BLOCKS, measurePageTree } from './dnd-guards.ts'
import { withCombination } from './editor-plugins.tsx'
import { type EditorPlaceProps, type InsertPlace, useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { FIRST_READY, PRESET_COMBINATIONS, type PresetCombination, presetBlocks, presetLook, presetNote } from './preset-combinations.ts'
import { NEEDS_NOTE, SECTION_CATEGORIES, SECTION_TYPES, type SectionCategory, sectionCategory, sectionName, sectionNeeds } from './section-catalog.ts'
import { SectionThumbnail, type ThumbnailBlock } from './section-thumbnail.tsx'
import { findBlockById } from './tree.ts'

const COPY = {
  en: {
    hint: 'Click a section to add it, or drag it onto the page.',
    all: 'All',
    ready: 'Ready-made combinations',
    readyHint: 'Several sections that go together, added in one click. Your colors and letters stay as they are.',
    showAll: `Show all ${PRESET_COMBINATIONS.length}`,
    useLook: 'Use its colors and letters',
    lookOf: (name: string) => `Use the colors and letters of ${name}`,
    askLook: (name: string) => `Use the colors and letters of “${name}”?`,
    askLookNote: 'They change on every page of your site. Your words, pictures and sections stay. You can go back under Style.',
    yesLook: 'Use them',
    lookDone: (name: string) => `Your site now has the colors and letters of ${name}. Buyers see them after you press Publish.`,
    lookFailed: {
      conflict: 'The look was just changed somewhere else. Try again to change it.',
      forbidden: 'You don’t have access to change this site.',
      failed: 'That didn’t work. Your look is unchanged. Check your connection and try again.',
    },
    saved: 'Saved by you',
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
  },
  'zh-CN': {
    hint: '点一下即可加入，也可以拖到页面上。',
    all: '全部',
    ready: '现成组合',
    readyHint: '几个搭配好的内容，一次加入。您的颜色和字体不变。',
    showAll: `查看全部 ${PRESET_COMBINATIONS.length} 个`,
    useLook: '使用它的颜色和字体',
    lookOf: (name: string) => `使用“${name}”的颜色和字体`,
    askLook: (name: string) => `使用“${name}”的颜色和字体？`,
    askLookNote: '全站每个页面的颜色和字体都会改变。文字、图片和各部分内容不变。可以在“样式”里换回来。',
    yesLook: '使用',
    lookDone: (name: string) => `全站已换成“${name}”的颜色和字体。点“发布”后买家才会看到。`,
    lookFailed: {
      conflict: '样式刚刚在别处改过。请再试一次。',
      forbidden: '您没有修改这个网站的权限。',
      failed: '没有成功，样式没有改变。请检查网络后重试。',
    },
    saved: '我保存的',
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

/** The same for a whole ready-made combination, which starts like a page of its own: it never lands inside another one */
export function placeForSet(content: readonly Block[], place: InsertPlace, selectedId?: string): number {
  if (place !== 'sensible') return placeFor(content, '', place, selectedId)
  const selected = selectedId ? content.findIndex((block) => holds(block, selectedId)) : -1
  return selected >= 0 && !LAST.has(content[selected]?.type ?? '') ? selected + 1 : 0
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
}
const LibraryContext = createContext<LibraryState | null>(null)

/** Further than this, the pointer was dragging */
const CLICK_PX = 5

interface CardProps {
  label: string
  name: string
  note?: string
  onAdd?: () => void
  children: ReactElement
}

function Card({ label, name, note, onAdd, children }: CardProps): ReactElement {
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
      className={`${box} cursor-grab hover:border-brand focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand`}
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
function DrawerCard({ name: type }: { name: string }): ReactElement {
  const library = useContext(LibraryContext)
  const ref = useRef<HTMLDivElement>(null)
  const [real, setReal] = useState(false)
  // before dnd-kit looks at the element
  useLayoutEffect(() => {
    const dragged = ref.current?.closest('[data-testid^="drawer-item:"]')
    dragged?.setAttribute('role', 'group')
    dragged?.setAttribute('tabindex', '-1')
    setReal(Boolean(dragged))
  }, [])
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

interface ReadyMadeProps {
  item: PresetCombination
  onAdd: (blocks: ComponentData[]) => void
  onLook?: () => void
}

/** A ready-made combination, drawn in the shop's own colors because that is how it arrives, and the look it was made with */
function ReadyMade({ item, onAdd, onLook }: ReadyMadeProps): ReactElement {
  const { uiLocale, contentLocale, canEdit } = useContext(LibraryContext) as LibraryState
  const { config } = useGetPuck()()
  const c = COPY[uiLocale]
  const name = item.name[uiLocale]
  const blocks = useMemo(() => presetBlocks(item, config), [item, config])
  const look = presetLook(item)
  const { background, primary } = defaultBaseTheme(look.themeId).tokens.color
  return (
    <div data-ready-made={item.id} className="flex flex-col gap-2">
      <Card name={name} label={c.add(name)} note={presetNote(item, uiLocale)} onAdd={canEdit ? () => onAdd(blocks) : undefined}>
        <SectionThumbnail type="ready-made" contentLocale={contentLocale} blocks={blocks as readonly ThumbnailBlock[]} maxHeight={320} />
      </Card>
      {canEdit && onLook ? (
        <Button type="button" variant="outline" className="min-h-11 w-full whitespace-normal" aria-label={c.lookOf(name)} onClick={onLook}>
          <span aria-hidden="true" className="inline-flex shrink-0 overflow-hidden rounded-full border border-line">
            {[background, primary, look.overrides.color?.accent].map((color, n) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: always the same three, in this order
              <span key={n} className="block size-4" style={{ background: color }} />
            ))}
          </span>
          {c.useLook}
        </Button>
      ) : null}
    </div>
  )
}

// ---------------------------------------------------------------- the panel

type Saved = Extract<CombinationsResult, { ok: true }>['combinations'][number]
type Shown = SectionCategory | 'all' | 'ready' | 'saved'

export function SectionLibrary({ uiLocale, contentLocale, canEdit, siteId, requiredBlockIds }: EditorPlaceProps): ReactElement {
  const c = COPY[uiLocale]
  const editor = useEditorWindow()
  const getPuck = useGetPuck()
  const place = editor?.insertPlace ?? 'sensible'
  const [shown, setShown] = useState<Shown>('all')
  const [saved, setSaved] = useState<Saved[] | 'failed' | null>(null)
  const [asking, setAsking] = useState<PresetCombination | null>(null)
  const list = useRef<HTMLDivElement>(null)

  const readSaved = async (site: string): Promise<void> => {
    const result = await listCombinationsAction(site).catch(() => null)
    setSaved(result?.ok ? result.combinations : 'failed')
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once for each site, when the library opens
  useEffect(() => {
    if (siteId) void readSaved(siteId)
  }, [siteId])

  const done = (name: string, id: string, from = id): void => {
    // what is added next goes after this one, not between it and the place before it
    if (place !== 'sensible') editor?.openLibraryAt({ afterId: id })
    editor?.notify(c.added(name), 'success')
    reveal(from)
  }

  const add = (type: string): void => {
    const { appState, config, dispatch, selectedItem, resolveDataById } = getPuck()
    const { data } = appState
    const starts = { content: [{ type, props: config.components[type]?.defaultProps ?? {} }] }
    if (measurePageTree(data).totalBlocks + measurePageTree(starts).totalBlocks > MAX_TOTAL_BLOCKS) {
      editor?.notify(c.full, 'danger')
      return
    }
    const id = `${type}-${crypto.randomUUID()}`
    const at = placeFor(data.content, type, place, selectedItem?.props.id)
    // the same steps Puck takes when an item is dropped on the page
    dispatch({ type: 'insert', componentType: type, destinationIndex: at, destinationZone: ZONE, id, recordHistory: true })
    dispatch({ type: 'setUi', ui: { itemSelector: { index: at, zone: ZONE } } })
    resolveDataById(id, 'insert')
    done(sectionName(type, uiLocale), id)
  }

  const addTogether = (name: string, blocks: readonly ComponentData[], kind: 'ready' | 'saved'): void => {
    const { appState, config, dispatch, selectedItem } = getPuck()
    const { data } = appState
    const selected = selectedItem?.props.id
    const at = kind === 'ready' ? placeForSet(data.content, place, selected) : placeFor(data.content, blocks[0]?.type ?? '', place, selected)
    const next = withCombination(data, blocks, at, config, requiredBlockIds)
    if (!next) {
      editor?.notify(c.full, 'danger')
      return
    }
    dispatch({ type: 'setData', data: next.data, recordHistory: true })
    dispatch({ type: 'setUi', ui: { itemSelector: { index: next.last, zone: ZONE } } })
    const idAt = (index: number) => String(next.data.content[index]?.props.id)
    // a long set is shown from its top
    done(name, idAt(next.last), idAt(kind === 'ready' ? at : next.last))
  }

  const changeLook = async (): Promise<void> => {
    if (!asking) return
    const result = await changeSiteLook(presetLook(asking))
    if (!result.ok) throw new Error(c.lookFailed[result.reason])
    editor?.notify(c.lookDone(asking.name[uiLocale]), 'success')
  }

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
    types: SECTION_TYPES.filter((type) => sectionCategory(type) === id && known[type]),
  }))
  const combinations = Array.isArray(saved) ? saved : []
  const chips: readonly (readonly [Shown, string])[] = [
    ['all', c.all],
    ['ready', c.ready],
    ...(combinations.length > 0 ? [['saved', c.saved] as const] : []),
    ...groups.map(({ id, title }) => [id, title] as const),
  ]
  const show = (next: Shown): void => {
    setShown(next)
    list.current?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <LibraryContext.Provider value={{ uiLocale, contentLocale, canEdit, add }}>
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
        <div ref={list} className="flex flex-col gap-6">
          {saved === 'failed' && siteId ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger">
              <span>{c.savedFailed}</span>
              <Button type="button" variant="outline" className="min-h-11" onClick={() => void readSaved(siteId)}>
                {c.retry}
              </Button>
            </div>
          ) : null}
          {shown === 'all' || shown === 'ready' ? (
            <section aria-label={c.ready} className="flex flex-col gap-3">
              <h3 className="type-body-strong">{c.ready}</h3>
              <p className="text-sm text-ink-muted">{c.readyHint}</p>
              {(shown === 'ready' ? PRESET_COMBINATIONS : PRESET_COMBINATIONS.slice(0, FIRST_READY)).map((item) => (
                <ReadyMade
                  key={item.id}
                  item={item}
                  onAdd={(blocks) => addTogether(item.name[uiLocale], blocks, 'ready')}
                  onLook={siteId ? () => setAsking(item) : undefined}
                />
              ))}
              {shown === 'ready' ? null : (
                <Button type="button" variant="outline" className="min-h-11" onClick={() => show('ready')}>
                  {c.showAll}
                </Button>
              )}
            </section>
          ) : null}
          {combinations.length > 0 && (shown === 'all' || shown === 'saved') ? (
            <section aria-label={c.saved} className="flex flex-col gap-3">
              <h3 className="type-body-strong">{c.saved}</h3>
              {combinations.map((item) => (
                <div key={item.id} data-saved-combination={item.id}>
                  <Card
                    name={item.name}
                    label={c.add(item.name)}
                    onAdd={canEdit ? () => addTogether(item.name, item.blocks as ComponentData[], 'saved') : undefined}
                  >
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
          {groups
            .filter(({ id, types }) => types.length > 0 && (shown === 'all' || shown === id))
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
        <ConfirmDialog
          open={asking !== null}
          onOpenChange={(next) => {
            if (!next) setAsking(null)
          }}
          locale={uiLocale}
          title={c.askLook(asking?.name[uiLocale] ?? '')}
          description={c.askLookNote}
          confirmLabel={c.yesLook}
          onConfirm={changeLook}
        />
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
