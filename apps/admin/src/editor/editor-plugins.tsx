// The panels this editor adds to Puck's left side bar, through Puck's `plugins` option.
// Fields: Puck 0.24 mounts its Fields panel twice at every width: in the right side bar and
// in a phone tab that CSS hides, so each field's input id stands in the document twice. Here only the copy in use is mounted.
// Combinations: blocks saved together on one page and put on any other page of the site, as a copy with ids of its own.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import type { BlockRegistry, PageData } from '@platform/sitespec'
import { type ComponentData, type Config, createUsePuck, type Data, fieldsPlugin, type Plugin, walkTree } from '@puckeditor/core'
import { type FormEvent, lazy, type ReactElement, Suspense, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { type CombinationsResult, deleteCombinationAction, listCombinationsAction, saveCombinationAction } from '@/app/editor/saved-combinations-action'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { MAX_NESTING_DEPTH, MAX_TOTAL_BLOCKS, measurePageTree, validateCanvasTransition } from './dnd-guards.ts'
import { useEditorWindow } from './editor-window-context.tsx'
import type { EditorLocale } from './fields.tsx'
import { FIRST_READY, PRESET_COMBINATIONS, presetBlocks, presetNote } from './preset-combinations.ts'
import { PUCK_DICTIONARY_ZH } from './puck-dictionary.ts'
import type { ThumbnailBlock } from './section-thumbnail.tsx'
import { findBlockById, isBlockLike } from './tree.ts'

// the drawing of sections, which this panel needs only once it is open
const SectionThumbnail = lazy(async () => ({ default: (await import('./section-thumbnail.tsx')).SectionThumbnail }))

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

const COPY = {
  en: {
    title: 'Combinations',
    intro: 'Save blocks together, then add them to any page of this site. A combination is a copy: changing it on one page changes no other page.',
    pick: 'Blocks to save',
    inside: 'Inside another block',
    chosen: (count: number) => (count === 0 ? 'Nothing chosen yet' : `${count} chosen`),
    kept: (count: number) => (count === 1 ? 'It holds 1 block.' : `It holds all ${count} blocks you chose.`),
    lost: (stored: number, count: number) =>
      `Only ${stored} of the ${count} blocks you chose were saved. Delete this combination below, then choose the blocks and save again.`,
    empty: 'This page has no blocks yet.',
    name: 'Name',
    nameHint: 'For example: Product intro with inquiry',
    save: 'Save combination',
    saving: 'Saving',
    saved: (name: string) => `Saved “${name}”.`,
    ready: 'Ready-made combinations',
    showAll: `Show all ${PRESET_COMBINATIONS.length}`,
    list: 'Saved combinations',
    none: 'Nothing saved yet.',
    loading: 'Loading',
    retry: 'Try again',
    blocks: (count: number, inside: number) => `${count === 1 ? '1 block' : `${count} blocks`}${inside > 0 ? `, with ${inside} more inside` : ''}`,
    add: 'Add to page',
    added: (name: string) => `Added “${name}” to this page.`,
    remove: 'Delete',
    removeTitle: (name: string) => `Delete “${name}”?`,
    removeNote: 'It leaves this list for the whole site. Pages that already use it keep their blocks.',
    removed: (name: string) => `Deleted “${name}”.`,
    tooMany: `Not added: a page holds at most ${MAX_TOTAL_BLOCKS} blocks, nested at most ${MAX_NESTING_DEPTH} deep.`,
    invalid: 'Not saved: one of these blocks is not finished. Complete its fields, then save again.',
    full: 'Not saved: there is no room for another combination. Delete one you no longer use, or save fewer blocks.',
    forbidden: 'You can look at this page now, but not change it.',
    failed: 'That did not work. Check your connection and try again.',
  },
  'zh-CN': {
    title: '组合',
    intro: '把几个区块存在一起，再加到本站任何页面。组合是一份拷贝：在一个页面上改动，不影响其他页面。',
    pick: '要保存的区块',
    inside: '在其他区块里面的',
    chosen: (count: number) => (count === 0 ? '还没有选择' : `已选 ${count} 个`),
    kept: (count: number) => `里面有您选的全部 ${count} 个区块。`,
    lost: (stored: number, count: number) => `您选了 ${count} 个区块，只存下了 ${stored} 个。请在下面删除这个组合，重新选择后再保存。`,
    empty: '这个页面还没有区块。',
    name: '名称',
    nameHint: '例如：产品介绍加询盘',
    save: '保存组合',
    saving: '正在保存',
    saved: (name: string) => `已保存“${name}”。`,
    ready: '现成组合',
    showAll: `查看全部 ${PRESET_COMBINATIONS.length} 个`,
    list: '已保存的组合',
    none: '还没有保存过组合。',
    loading: '正在读取',
    retry: '重试',
    blocks: (count: number, inside: number) => `${count} 个区块${inside > 0 ? `，里面还有 ${inside} 个` : ''}`,
    add: '加到页面',
    added: (name: string) => `已把“${name}”加到这个页面。`,
    remove: '删除',
    removeTitle: (name: string) => `删除“${name}”？`,
    removeNote: '整个站点的列表里都不再有它。已经用了它的页面，区块保持不变。',
    removed: (name: string) => `已删除“${name}”。`,
    tooMany: `没有添加：一个页面最多 ${MAX_TOTAL_BLOCKS} 个区块，嵌套最多 ${MAX_NESTING_DEPTH} 层。`,
    invalid: '没有保存：其中有区块还没填完。请填好后再保存。',
    full: '没有保存：已经存不下更多组合。请删掉不用的组合，或少选几个区块。',
    forbidden: '你现在只能查看这个页面，不能修改。',
    failed: '没有成功。请检查网络后重试。',
  },
}

type Saved = Extract<CombinationsResult, { ok: true }>['combinations'][number]

export interface CombinationsOptions {
  siteId: string
  canEdit: boolean
  registry: BlockRegistry
  requiredBlockIds: readonly string[]
  /** told the site's stamp before and after a save or delete here */
  onSiteChange: (revision: NonNullable<Extract<CombinationsResult, { ok: true }>['revision']>) => void
}

/** The same blocks with new ids, inside containers too, so a page can hold one combination twice. */
export function withNewIds(blocks: readonly ComponentData[], config: Config): ComponentData[] {
  const page = { root: { props: {} }, content: structuredClone(blocks) as ComponentData[] }
  return walkTree(page, config, (content) => content.map((block) => ({ ...block, props: { ...block.props, id: `${block.type}-${crypto.randomUUID()}` } })))
    .content
}

const holds = (block: ComponentData, id: string) => findBlockById({ content: [block] } as unknown as PageData, id) !== undefined
const textOf = (block: ComponentData) => [block.props.headline, block.props.title].find((text) => typeof text === 'string' && text.trim() !== '')

/** The page with a copy of these blocks at `at`, and the index of the last one; null when the page has no room for them */
export function withCombination(
  data: Data,
  blocks: readonly ComponentData[],
  at: number,
  config: Config,
  requiredBlockIds: readonly string[],
  registry: BlockRegistry = FULL_BLOCK_REGISTRY,
): { data: Data; last: number } | null {
  const next = { ...data, content: [...data.content.slice(0, at), ...withNewIds(blocks, config), ...data.content.slice(at)] }
  const check = validateCanvasTransition(data as unknown as PageData, next, registry, { requiredBlockIds })
  if (!check.ok && (check.reason === 'max_blocks' || check.reason === 'max_depth')) return null
  return { data: next, last: at + blocks.length - 1 }
}

/** Every block in the list, those inside containers too */
const countAll = (blocks: readonly unknown[]) => measurePageTree({ content: blocks }).totalBlocks

/** What has been ticked and typed. It outlives the panel, which Puck mounts again whenever its plugins change. */
interface Draft {
  /** null: nothing chosen by hand yet, so the selected block is the one to save */
  ticked: string[] | null
  name: string
}

function CombinationsPanel({
  locale,
  siteId,
  canEdit,
  registry,
  requiredBlockIds,
  onSiteChange,
  memory,
}: CombinationsOptions & { locale: EditorLocale; memory: Draft }) {
  const c = COPY[locale]
  const [usePuck] = useState(() => createUsePuck())
  const open = usePuck((s) => s.appState.ui.plugin?.current === 'combinations')
  const data = usePuck((s) => s.appState.data)
  const selected = usePuck((s) => s.selectedItem)
  const config = usePuck((s) => s.config)
  const dispatch = usePuck((s) => s.dispatch)
  const [saved, setSaved] = useState<Saved[] | null>(null)
  const [{ ticked, name }, setDraft] = useState<Draft>({ ...memory })
  const keep = (change: Partial<Draft>) => {
    Object.assign(memory, change)
    setDraft({ ...memory })
  }
  const contentLocale = useEditorWindow()?.contentLocale ?? locale
  const [askedForAll, setAskedForAll] = useState(false)
  // someone who may only look finds nothing here to press
  const allReady = askedForAll || !canEdit
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState<Saved | null>(null)
  const [notice, setNotice] = useState<{ bad: boolean; text: string; count?: string } | null>(null)

  const take = useCallback(
    (result: CombinationsResult): boolean => {
      if (result.ok) {
        setSaved(result.combinations)
        if (result.revision) onSiteChange(result.revision)
      } else setNotice({ bad: true, text: c[result.reason] })
      return result.ok
    },
    [c, onSiteChange],
  )
  const load = useCallback(async () => {
    setNotice(null)
    take(await listCombinationsAction(siteId).catch(() => ({ ok: false as const, reason: 'failed' as const })))
  }, [siteId, take])
  // read when the panel is opened, not with every visit to the editor
  useEffect(() => {
    if (open) void load()
  }, [open, load])

  const chosenIds = ticked ?? (selected ? [String(selected.props.id)] : [])
  const isChosen = (block: ComponentData) => chosenIds.includes(String(block.props.id))
  // The blocks of the page from top to bottom, always in the same rows. A block selected or chosen inside a container is
  // offered on its own as well, below them, so that selecting it moves no row under the pointer.
  const inner = [...new Set([...chosenIds, ...(selected ? [String(selected.props.id)] : [])])]
    .filter((id) => !data.content.some((block) => block.props.id === id))
    .flatMap((id) => (findBlockById(data as unknown as PageData, id) as ComponentData | undefined) ?? [])
  // in the order of the page; an inner block goes along inside a chosen container and is not saved a second time
  const chosenIn = (blocks: readonly unknown[]): ComponentData[] =>
    blocks.flatMap((raw) => {
      if (!isBlockLike(raw)) return []
      const block = raw as ComponentData
      if (isChosen(block)) return [block]
      return Object.values(block.props).flatMap((value) => (Array.isArray(value) ? chosenIn(value) : []))
    })
  const chosen = chosenIn(data.content)
  const toggle = (id: string, on: boolean) => {
    // ticked for the merchant, not by them: the first click on it is a yes to it
    const agreed = memory.ticked === null && !on
    const others = (memory.ticked ?? chosenIds).filter((other) => other !== id)
    keep({ ticked: on || agreed ? [...others, id] : others })
  }
  const labelOf = (block: ComponentData) => {
    const text = textOf(block)
    const type = config.components[block.type]?.label ?? block.type
    return text ? `${type}: ${text}` : type
  }

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || chosen.length === 0 || name.trim() === '') return
    setBusy(true)
    setNotice(null)
    const result = await saveCombinationAction(siteId, { name, blocks: chosen }).catch(() => ({ ok: false as const, reason: 'failed' as const }))
    setBusy(false)
    if (!take(result)) return
    keep({ name: '', ticked: null })
    // the newest is last; what came back is what the server stored
    const stored = result.ok ? (result.combinations.at(-1)?.blocks ?? []) : []
    if (countAll(stored) !== countAll(chosen)) {
      setNotice({ bad: true, text: c.lost(stored.length, chosen.length) })
      return
    }
    setNotice({ bad: false, text: c.saved(name.trim()), count: c.kept(stored.length) })
  }

  const add = (item: { name: string; blocks: readonly unknown[] }) => {
    const after = selected ? data.content.findIndex((block) => holds(block, selected.props.id)) : -1
    const next = withCombination(data, item.blocks as ComponentData[], after < 0 ? data.content.length : after + 1, config, requiredBlockIds, registry)
    if (!next) {
      setNotice({ bad: true, text: c.tooMany })
      return
    }
    dispatch({ type: 'setData', data: next.data, recordHistory: true })
    // the last block added is selected, so adding again goes after this copy and not into it
    dispatch({ type: 'setUi', ui: { itemSelector: { index: next.last, zone: 'root:default-zone' } } })
    setNotice({ bad: false, text: c.added(item.name) })
  }

  const row = (block: ComponentData) => {
    const id = String(block.props.id)
    return (
      <Checkbox
        key={id}
        label={labelOf(block)}
        // the whole row takes the click, not only the words
        wrapperClassName="[&>label]:flex [&>label]:w-full"
        checked={isChosen(block)}
        disabled={busy}
        onCheckedChange={(on) => toggle(id, on === true)}
      />
    )
  }

  return (
    <div data-combinations="" className="flex flex-col gap-4 overflow-y-auto p-4 text-sm">
      <p className="text-ink-muted">{c.intro}</p>
      <p role={notice?.bad ? 'alert' : 'status'} className={notice?.bad ? 'text-danger' : 'text-ok'}>
        {notice?.text}
      </p>
      {notice?.count ? <p data-stored-count="">{notice.count}</p> : null}
      {canEdit ? (
        <form onSubmit={(event) => void save(event)} className="flex flex-col gap-3">
          <fieldset className="min-w-0">
            <legend className="type-body-strong">{c.pick}</legend>
            {data.content.length === 0 ? <p className="text-ink-muted">{c.empty}</p> : null}
            {data.content.map(row)}
            {inner.length > 0 ? (
              <div className="mt-2 border-line border-t pt-2">
                <p className="text-ink-muted">{c.inside}</p>
                {inner.map(row)}
              </div>
            ) : null}
          </fieldset>
          <Input label={c.name} hint={c.nameHint} value={name} maxLength={60} autoComplete="off" onChange={(event) => keep({ name: event.target.value })} />
          <p data-chosen-count="" className="type-body-strong">
            {c.chosen(chosen.length)}
          </p>
          <Button type="submit" disabled={busy || chosen.length === 0 || name.trim() === ''} aria-busy={busy || undefined} className="min-h-11">
            {busy ? c.saving : c.save}
          </Button>
        </form>
      ) : (
        <p className="text-ink-muted">{c.forbidden}</p>
      )}
      <section aria-label={c.ready} data-ready-made-list="">
        <h3 className="type-body-strong">{c.ready}</h3>
        <ul className="mt-2 flex flex-col gap-2">
          {(allReady ? PRESET_COMBINATIONS : PRESET_COMBINATIONS.slice(0, FIRST_READY)).map((item) => {
            const blocks = presetBlocks(item, config)
            return (
              <li key={item.id} data-ready-made={item.id} className="rounded-[var(--radius-control)] border border-line p-3">
                {open ? (
                  <Suspense fallback={null}>
                    <SectionThumbnail type="ready-made" contentLocale={contentLocale} blocks={blocks as readonly ThumbnailBlock[]} maxHeight={240} />
                  </Suspense>
                ) : null}
                <p className="mt-2 font-medium">{item.name[locale]}</p>
                <p className="text-ink-muted">{presetNote(item, locale)}</p>
                <p className="text-ink-muted">{c.blocks(blocks.length, 0)}</p>
                {canEdit ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="mt-2 min-h-11"
                    aria-label={`${c.add}: ${item.name[locale]}`}
                    onClick={() => add({ name: item.name[locale], blocks })}
                  >
                    {c.add}
                  </Button>
                ) : null}
              </li>
            )
          })}
        </ul>
        {allReady ? null : (
          <Button type="button" variant="outline" className="mt-2 min-h-11" onClick={() => setAskedForAll(true)}>
            {c.showAll}
          </Button>
        )}
      </section>
      <section aria-label={c.list}>
        <h3 className="type-body-strong">{c.list}</h3>
        {saved === null && notice?.bad ? (
          <Button type="button" variant="outline" className="mt-2 min-h-11" onClick={() => void load()}>
            {c.retry}
          </Button>
        ) : saved === null ? (
          <p className="text-ink-muted">{c.loading}</p>
        ) : saved.length === 0 ? (
          <p className="text-ink-muted">{c.none}</p>
        ) : (
          <ul className="mt-2 flex flex-col gap-2">
            {saved.map((item) => (
              <li key={item.id} data-combination={item.id} className="rounded-[var(--radius-control)] border border-line p-3">
                <p className="font-medium [overflow-wrap:anywhere]">{item.name}</p>
                <p className="text-ink-muted">{c.blocks(item.blocks.length, countAll(item.blocks) - item.blocks.length)}</p>
                {canEdit ? (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button type="button" variant="outline" className="min-h-11" aria-label={`${c.add}: ${item.name}`} onClick={() => add(item)}>
                      {c.add}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      aria-label={`${c.remove}: ${item.name}`}
                      onClick={() => {
                        setNotice(null)
                        setDeleting(item)
                      }}
                    >
                      {c.remove}
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
      {canEdit ? (
        <ConfirmDialog
          open={deleting !== null}
          onOpenChange={(next) => {
            if (!next) setDeleting(null)
          }}
          tone="danger"
          locale={locale}
          title={c.removeTitle(deleting?.name ?? '')}
          description={c.removeNote}
          confirmLabel={c.remove}
          onConfirm={async () => {
            if (!deleting) return
            const result = await deleteCombinationAction(siteId, deleting.id).catch(() => ({ ok: false as const, reason: 'failed' as const }))
            if (!result.ok) throw new Error(c[result.reason])
            take(result)
            setNotice({ bad: false, text: c.removed(deleting.name) })
          }}
        />
      ) : null}
    </div>
  )
}

export function useEditorPlugins(locale: EditorLocale, options: CombinationsOptions | null): Plugin[] {
  const wide = useSyncExternalStore(onWidthChange, isWide, wideOnServer)
  const { siteId, canEdit, registry, requiredBlockIds, onSiteChange } = options ?? {}
  const [memory] = useState<Draft>(() => ({ ticked: null, name: '' }))
  // Puck takes a new `plugins` value as new overrides and mounts every input again, so this keeps its identity while typing
  return useMemo(() => {
    const fields = {
      name: 'fields',
      label: locale === 'zh-CN' ? PUCK_DICTIONARY_ZH['plugin-fields'] : 'Fields',
      icon: <PuckFieldsIcon />,
      render: () => (wide ? <LeaveFieldsTab /> : <PuckFieldsTab />),
      // false tells Puck that this tab is the only fields panel, so it leaves the right side bar out
      mobileOnly: wide,
    }
    if (!siteId || !registry || !requiredBlockIds || !onSiteChange) return [fields]
    const panel = { locale, siteId, canEdit: canEdit === true, registry, requiredBlockIds, onSiteChange, memory }
    return [{ name: 'combinations', label: COPY[locale].title, render: () => <CombinationsPanel {...panel} /> }, fields]
  }, [locale, wide, siteId, canEdit, registry, requiredBlockIds, onSiteChange, memory])
}
