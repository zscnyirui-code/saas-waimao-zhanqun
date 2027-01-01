'use client'
// The site's real header and footer menus (site settings, not the page's Header and Footer blocks), edited beside the canvas.
import { DragDropProvider } from '@dnd-kit/react'
import { isSortable, useSortable } from '@dnd-kit/react/sortable'
import type { SiteLocale } from '@platform/core'
import { isSafeUrl, type Link as MenuLink } from '@platform/sitespec'
import Link from 'next/link'
import { type ComponentProps, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useUnsavedLeaveGuard } from '@/components/ui/use-unsaved-leave-guard'
import type { MenuPage, MenuText, SaveMenusResult, SiteMenus } from '@/server/site-menus'
import { loadMenusAction, saveMenusAction } from './menu-actions'
import en from './menu-panel/en.json'
import zhCN from './menu-panel/zh-CN.json'

const FIELD = 'ui-interactive min-h-11 w-full min-w-0 rounded-[var(--radius-control)] border border-line bg-surface px-3 text-sm'
const MAX_HEADER = 8
const MAX_COLUMNS = 5
const MAX_COLUMN_LINKS = 10

type HeaderItem = SiteMenus['header'][number]
type Entry = { key: number; label: MenuText; link?: MenuLink | undefined; children?: HeaderItem['children'] }
type Column = { key: number; title: MenuText; links: Entry[] }
type Draft = { header: Entry[]; footer: Column[] }
type Copy = typeof en

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (all, name: string) => String(values[name] ?? all))
const reordered = <T,>(list: readonly T[], from: number, to: number): T[] => {
  const next = [...list]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}
/** Empty texts are not stored: that language then shows the default one. */
const stored = (text: MenuText): MenuText =>
  Object.fromEntries(Object.entries(text).flatMap(([l, value]) => (value.trim() ? [[l, value.trim()]] : []))) as MenuText

export function MenuPanel({ locale }: { locale: string }) {
  const uiLocale = locale === 'en' ? 'en' : 'zh-CN'
  const copy: Copy = uiLocale === 'en' ? en : zhCN
  const [status, setStatus] = useState<'idle' | 'loading' | 'failed' | 'ready'>('idle')
  const [menus, setMenus] = useState<SiteMenus | null>(null)
  const [draft, setDraft] = useState<Draft>({ header: [], footer: [] })
  const [language, setLanguage] = useState<SiteLocale>('en')
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [checked, setChecked] = useState(0)
  const root = useRef<HTMLDetailsElement>(null)
  const keys = useRef(0)
  const nextKey = () => ++keys.current
  const languageName = (l: SiteLocale) => new Intl.DisplayNames([uiLocale], { type: 'language' }).of(l) ?? l

  useUnsavedLeaveGuard({ dirty })

  // After a refused save the first field to put right gets the focus
  useEffect(() => {
    if (checked === 0) return
    const fields = [...(root.current?.querySelectorAll<HTMLInputElement>('input') ?? [])]
    fields.find((field) => (field.required && !field.value.trim()) || field.getAttribute('aria-invalid') === 'true')?.focus()
  }, [checked])

  const load = async (): Promise<void> => {
    setStatus('loading')
    setError(null)
    setSaved(false)
    const result = await loadMenusAction().catch(() => ({ ok: false as const }))
    if (!result.ok) return setStatus('failed')
    if (result.menus) {
      const { menus: loaded } = result
      setDraft({
        header: loaded.header.map((item) => ({ key: nextKey(), ...item })),
        footer: loaded.footer.map((column) => ({ key: nextKey(), title: column.title, links: column.links.map((item) => ({ key: nextKey(), ...item })) })),
      })
      setLanguage((current) => (menus && loaded.locales.includes(current) ? current : loaded.defaultLocale))
    }
    setMenus(result.menus)
    setDirty(false)
    setStatus('ready')
  }

  const change = (next: Draft): void => {
    setDraft(next)
    setDirty(true)
    setSaved(false)
    setError(null)
  }

  const problem = (site: SiteMenus): string | null => {
    const entries = [...draft.header, ...draft.footer.flatMap((column) => column.links)]
    if (draft.header.length === 0) return copy.problems.headerEmpty
    if (draft.footer.some((column) => column.links.length === 0)) return copy.problems.columnEmpty
    if ([...entries.map((entry) => entry.label), ...draft.footer.map((column) => column.title)].some((text) => !text[site.defaultLocale]?.trim()))
      return fill(copy.problems.labelMissing, { language: languageName(site.defaultLocale) })
    if (entries.some(({ link }) => link?.kind === 'url' && !isSafeUrl(link.href))) return copy.problems.addressWrong
    return null
  }

  const save = async (site: SiteMenus): Promise<void> => {
    const found = problem(site)
    setError(found)
    if (found) {
      // a missing text is missing in the default language
      setLanguage(site.defaultLocale)
      setChecked((n) => n + 1)
      return
    }
    setSaving(true)
    const strip = ({ key: _key, label, ...rest }: Entry) => ({ ...rest, label: stored(label) })
    const result: SaveMenusResult | { ok: false; reason: 'failed' } = await saveMenusAction({
      siteId: site.siteId,
      revision: site.revision,
      header: draft.header.map(strip),
      footer: draft.footer.map((column) => ({ title: stored(column.title), links: column.links.map(strip) })),
    }).catch(() => ({ ok: false as const, reason: 'failed' as const }))
    setSaving(false)
    if (!result.ok) {
      // a page deleted meanwhile is no longer offered, and the link that names it says so
      if (result.reason === 'page_gone') setMenus({ ...site, pages: site.pages.filter((page) => !result.pageIds.includes(page.id)) })
      return setError(copy.errors[result.reason])
    }
    setMenus({ ...site, revision: result.revision })
    setDirty(false)
    setSaved(true)
  }

  const locked = saving || !menus?.canEdit
  const columnName = (column: Column, index: number) =>
    column.title[language] || (menus && column.title[menus.defaultLocale]) || fill(copy.column, { n: index + 1 })

  const newEntry = (site: SiteMenus, others: readonly Entry[]): Entry => {
    const used = new Set(others.flatMap(({ link }) => (link?.kind === 'page' ? [link.pageId] : [])))
    const page = site.pages.find((p) => !used.has(p.id)) ?? site.pages[0]
    return page
      ? { key: nextKey(), label: titleOf(page), link: { kind: 'page', pageId: page.id } }
      : { key: nextKey(), label: {}, link: { kind: 'url', href: '' } }
  }

  return (
    <details
      ref={root}
      data-menu-panel=""
      className="mt-3 rounded-[var(--radius-card)] border border-line bg-surface p-3"
      onToggle={(event) => {
        if (event.currentTarget.open && status === 'idle') void load()
      }}
    >
      <summary className="ui-interactive cursor-pointer text-sm font-semibold">{copy.title}</summary>
      <p className="mt-2 text-sm text-ink-muted">{copy.intro}</p>
      <p className="mt-1 text-sm text-ink-muted">{copy.styleNote}</p>
      <p className="mt-1 text-sm text-ink-muted">{copy.blocksNote}</p>
      {status === 'loading' ? (
        <p role="status" className="mt-3 text-sm text-ink-muted">
          {copy.loading}
        </p>
      ) : null}
      {status === 'failed' ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-danger">
            {copy.loadFailed}
          </p>
          <Button type="button" variant="outline" onClick={() => void load()}>
            {copy.retry}
          </Button>
        </div>
      ) : null}
      {status === 'ready' && !menus ? <p className="mt-3 text-sm text-ink-muted">{copy.noSite}</p> : null}
      {status === 'ready' && menus && menus.locales.length > 1 ? (
        <div className="max-w-md space-y-1">
          <LanguageSelect label={copy.language} value={language} locales={menus.locales} nameOf={languageName} onChange={setLanguage} />
          <p className="text-xs text-ink-muted">{fill(copy.languageNote, { language: languageName(menus.defaultLocale) })}</p>
        </div>
      ) : null}
      {status === 'ready' && menus ? (
        <fieldset disabled={locked} className="mt-3 min-w-0 space-y-5">
          <legend className="sr-only">{copy.title}</legend>
          {menus.canEdit ? null : <p className="text-sm text-ink-muted">{copy.readOnly}</p>}

          <section aria-label={copy.header} className="space-y-2">
            <h3 className="text-sm font-semibold text-ink">{copy.header}</h3>
            <p className="text-xs text-ink-muted">{copy.headerNote}</p>
            <Entries
              copy={copy}
              entries={draft.header}
              pages={menus.pages}
              language={language}
              defaultLocale={menus.defaultLocale}
              locked={locked}
              onNotice={setNotice}
              onChange={(header) => change({ ...draft, header })}
            />
            {draft.header.length < MAX_HEADER ? (
              <Button
                type="button"
                variant="outline"
                data-menu-add="header"
                onClick={() => change({ ...draft, header: [...draft.header, newEntry(menus, draft.header)] })}
              >
                {copy.addLink}
              </Button>
            ) : null}
          </section>

          <section aria-label={copy.footer} className="space-y-3">
            <h3 className="text-sm font-semibold text-ink">{copy.footer}</h3>
            <p className="text-xs text-ink-muted">{copy.footerNote}</p>
            {draft.footer.length === 0 ? <p className="text-sm text-ink-muted">{copy.footerEmpty}</p> : null}
            <SortableList
              copy={copy}
              names={draft.footer.map(columnName)}
              onMove={(from, to) => change({ ...draft, footer: reordered(draft.footer, from, to) })}
            >
              {draft.footer.map((column, index) => {
                const put = (next: Column) => change({ ...draft, footer: draft.footer.map((c) => (c.key === column.key ? next : c)) })
                const name = columnName(column, index)
                return (
                  <ColumnBox
                    key={column.key}
                    copy={copy}
                    id={column.key}
                    index={index}
                    name={name}
                    locked={locked}
                    title={
                      <TextInput
                        label={copy.columnTitle}
                        text={column.title}
                        language={language}
                        defaultLocale={menus.defaultLocale}
                        onChange={(title) => put({ ...column, title })}
                      />
                    }
                    onRemove={() => {
                      change({ ...draft, footer: draft.footer.filter((c) => c.key !== column.key) })
                      setNotice(fill(copy.removed, { name }))
                    }}
                  >
                    <Entries
                      copy={copy}
                      entries={column.links}
                      pages={menus.pages}
                      language={language}
                      defaultLocale={menus.defaultLocale}
                      locked={locked}
                      onNotice={setNotice}
                      onChange={(links) => put({ ...column, links })}
                    />
                    {column.links.length < MAX_COLUMN_LINKS ? (
                      <Button
                        type="button"
                        variant="outline"
                        data-menu-add={`column-${index}`}
                        onClick={() => put({ ...column, links: [...column.links, newEntry(menus, column.links)] })}
                      >
                        {copy.addLink}
                      </Button>
                    ) : null}
                  </ColumnBox>
                )
              })}
            </SortableList>
            {draft.footer.length < MAX_COLUMNS ? (
              <Button
                type="button"
                variant="outline"
                data-menu-add="column"
                onClick={() => change({ ...draft, footer: [...draft.footer, { key: nextKey(), title: {}, links: [newEntry(menus, [])] }] })}
              >
                {copy.addColumn}
              </Button>
            ) : null}
          </section>

          {menus.canEdit ? (
            <Button type="button" data-menu-save="" aria-busy={saving} disabled={!dirty} onClick={() => void save(menus)}>
              {saving ? copy.saving : copy.save}
            </Button>
          ) : null}
        </fieldset>
      ) : null}
      {error ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
          {error === copy.errors.conflict ? (
            <Button type="button" variant="outline" onClick={() => void load()}>
              {copy.reload}
            </Button>
          ) : null}
        </div>
      ) : null}
      {dirty && !error && !saving ? <p className="mt-3 text-sm text-ink-muted">{copy.unsaved}</p> : null}
      {saved ? (
        <p role="status" className="mt-3 text-sm font-medium text-ok">
          {copy.saved}{' '}
          <Link href="/site/releases" className="underline">
            {copy.publish}
          </Link>
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {notice}
      </p>
    </details>
  )
}

const titleOf = (page: MenuPage): MenuText => Object.fromEntries(Object.entries(page.title).map(([l, text]) => [l, text.slice(0, 40).trim()]))

function LanguageSelect({
  label,
  value,
  locales,
  nameOf,
  onChange,
}: {
  label: string
  value: SiteLocale
  locales: readonly SiteLocale[]
  nameOf: (l: SiteLocale) => string
  onChange: (l: SiteLocale) => void
}) {
  return (
    <label className="block text-sm text-ink">
      {label}
      <select className={`${FIELD} mt-1`} data-menu-language="" value={value} onChange={(event) => onChange(event.target.value as SiteLocale)}>
        {locales.map((l) => (
          <option key={l} value={l}>
            {nameOf(l)}
          </option>
        ))}
      </select>
    </label>
  )
}

function TextInput({
  label,
  text,
  language,
  defaultLocale,
  onChange,
}: {
  label: string
  text: MenuText
  language: SiteLocale
  defaultLocale: SiteLocale
  onChange: (text: MenuText) => void
}) {
  return (
    <label className="min-w-40 flex-1 text-xs text-ink-muted">
      {label}
      <input
        type="text"
        maxLength={40}
        lang={language}
        dir="auto"
        className={`${FIELD} mt-1 text-ink`}
        value={text[language] ?? ''}
        placeholder={text[defaultLocale]}
        required={language === defaultLocale}
        onChange={(event) => onChange({ ...text, [language]: event.target.value })}
      />
    </label>
  )
}

/** The row with this button goes away: its neighbour's remove button takes the focus, else the button that adds a row. */
function focusBeside(button: HTMLElement): void {
  const row = button.closest('[data-menu-entry], [data-menu-column]')
  const beside = [row?.nextElementSibling, row?.previousElementSibling].map((el) => el?.querySelector<HTMLElement>('[data-menu-remove]')).find(Boolean)
  const list = row?.closest('ol') ?? row
  ;(beside ?? list?.parentElement?.querySelector<HTMLElement>(':scope > [data-menu-add]'))?.focus()
}

/** One list the merchant can put in order: dnd-kit's sortable, by pointer or keyboard, with its announcements in the panel's language. */
function SortableList({
  copy,
  names,
  onMove,
  children,
}: {
  copy: Copy
  names: readonly string[]
  onMove: (from: number, to: number) => void
  children: ReactNode
}) {
  const latest = useRef(names)
  latest.current = names
  const plugins = useMemo((): NonNullable<ComponentProps<typeof DragDropProvider>['plugins']> => {
    const nameOf = (item: unknown) => (isSortableItem(item) ? (latest.current[item.initialIndex] ?? '') : '')
    // the first default plugin is the one that speaks to screen readers; the package does not export it by name
    return ([speech, ...rest]) => [
      {
        plugin: speech && 'plugin' in speech ? speech.plugin : speech,
        options: {
          screenReaderInstructions: { draggable: copy.reorderHelp },
          announcements: {
            dragstart: ({ operation }: Dragging) => fill(copy.picked, { name: nameOf(operation.source) }),
            dragover: ({ operation: { source, target } }: Dragging) =>
              isSortableItem(source) && isSortableItem(target) && source.id !== target.id
                ? fill(copy.moved, { name: nameOf(source), n: target.index + 1 })
                : undefined,
            dragend: ({ operation, canceled }: Dragging) =>
              isSortableItem(operation.source)
                ? fill(canceled ? copy.putBack : copy.dropped, {
                    name: nameOf(operation.source),
                    n: (canceled ? operation.source.initialIndex : operation.source.index) + 1,
                  })
                : undefined,
          },
        },
      } as never,
      ...rest,
    ]
  }, [copy])
  return (
    <DragDropProvider
      plugins={plugins}
      onDragEnd={({ operation: { source }, canceled }) => {
        if (!canceled && isSortable(source) && source.initialIndex !== source.index) onMove(source.initialIndex, source.index)
      }}
    >
      {children}
    </DragDropProvider>
  )
}

type SortableItem = { id: unknown; index: number; initialIndex: number }
type Dragging = { operation: { source: unknown; target: unknown }; canceled?: boolean }
const isSortableItem = (item: unknown): item is SortableItem =>
  typeof item === 'object' && item !== null && 'index' in item && 'initialIndex' in item && 'id' in item

function RowButtons({ copy, name, handleRef, onRemove }: { copy: Copy; name: string; handleRef: (element: Element | null) => void; onRemove: () => void }) {
  return (
    <div className="flex gap-1">
      <Button
        ref={handleRef}
        type="button"
        variant="outline"
        size="icon"
        className="cursor-grab touch-none"
        data-menu-move=""
        aria-label={fill(copy.move, { name })}
        aria-roledescription={copy.sortable}
      >
        <span aria-hidden="true">⠿</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon"
        data-menu-remove=""
        aria-label={fill(copy.remove, { name })}
        onClick={(event) => {
          focusBeside(event.currentTarget)
          onRemove()
        }}
      >
        <span aria-hidden="true">×</span>
      </Button>
    </div>
  )
}

type RowProps = { copy: Copy; id: number; index: number; name: string; locked: boolean; onRemove: () => void; children: ReactNode }

function ColumnBox({ copy, id, index, name, locked, title, onRemove, children }: RowProps & { title: ReactNode }) {
  const { ref, handleRef } = useSortable({ id, index, disabled: locked })
  return (
    <fieldset ref={ref} data-menu-column={index} className="min-w-0 space-y-2 rounded-[var(--radius-control)] border border-line bg-surface p-3">
      <legend className="px-1 text-xs font-medium text-ink-muted">{fill(copy.column, { n: index + 1 })}</legend>
      <div className="flex flex-wrap items-end gap-2">
        {title}
        <RowButtons copy={copy} name={name} handleRef={handleRef} onRemove={onRemove} />
      </div>
      {children}
    </fieldset>
  )
}

function EntryRow({ copy, id, index, name, locked, onRemove, children }: RowProps) {
  const { ref, handleRef } = useSortable({ id, index, disabled: locked })
  return (
    <li ref={ref} data-menu-entry={index} className="flex flex-wrap items-end gap-2 bg-surface">
      {children}
      <RowButtons copy={copy} name={name} handleRef={handleRef} onRemove={onRemove} />
    </li>
  )
}

function Entries({
  copy,
  entries,
  pages,
  language,
  defaultLocale,
  locked,
  onNotice,
  onChange,
}: {
  copy: Copy
  entries: Entry[]
  pages: readonly MenuPage[]
  language: SiteLocale
  defaultLocale: SiteLocale
  locked: boolean
  onNotice: (text: string) => void
  onChange: (entries: Entry[]) => void
}) {
  const hint = useId()
  const nameOf = (entry: Entry, index: number) => entry.label[language] || entry.label[defaultLocale] || fill(copy.item, { n: index + 1 })
  return (
    <ol className="space-y-2">
      <SortableList copy={copy} names={entries.map(nameOf)} onMove={(from, to) => onChange(reordered(entries, from, to))}>
        {entries.map((entry, index) => {
          const { link } = entry
          const name = nameOf(entry, index)
          const put = (next: Entry) => onChange(entries.map((e) => (e.key === entry.key ? next : e)))
          const value = link?.kind === 'page' ? link.pageId : link?.kind === 'url' ? 'url' : 'keep'
          const choose = (to: string) => {
            if (to === 'url') return put({ ...entry, link: { kind: 'url', href: '' } })
            const page = pages.find((p) => p.id === to)
            if (!page) return
            // a text the merchant did not write follows the page it names
            const before = pages.find((p) => link?.kind === 'page' && p.id === link.pageId)
            const untouched = !entry.label[defaultLocale]?.trim() || (before && entry.label[defaultLocale] === titleOf(before)[defaultLocale])
            put({ ...entry, link: { kind: 'page', pageId: page.id }, ...(untouched ? { label: titleOf(page) } : {}) })
          }
          return (
            <EntryRow
              key={entry.key}
              copy={copy}
              id={entry.key}
              index={index}
              name={name}
              locked={locked}
              onRemove={() => {
                onChange(entries.filter((e) => e.key !== entry.key))
                onNotice(fill(copy.removed, { name }))
              }}
            >
              <TextInput
                label={copy.label}
                text={entry.label}
                language={language}
                defaultLocale={defaultLocale}
                onChange={(label) => put({ ...entry, label })}
              />
              <label className="min-w-40 flex-1 text-xs text-ink-muted">
                {copy.link}
                <select className={`${FIELD} mt-1 text-ink`} data-menu-link="" value={value} onChange={(event) => choose(event.target.value)}>
                  {value === 'keep' ? <option value="keep">{copy.keepLink}</option> : null}
                  {link?.kind === 'page' && !pages.some((p) => p.id === link.pageId) ? <option value={link.pageId}>{copy.pageGone}</option> : null}
                  {pages.map((page) => (
                    <option key={page.id} value={page.id}>
                      {`${page.title[language] ?? page.title[defaultLocale] ?? page.route} (${page.route})`}
                    </option>
                  ))}
                  <option value="url">{copy.webAddress}</option>
                </select>
              </label>
              {link?.kind === 'url' ? (
                <label className="min-w-40 flex-1 text-xs text-ink-muted">
                  {copy.address}
                  <input
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    className={`${FIELD} mt-1 text-ink`}
                    value={link.href}
                    required
                    aria-describedby={`${hint}-${entry.key}`}
                    aria-invalid={link.href !== '' && !isSafeUrl(link.href)}
                    onChange={(event) => put({ ...entry, link: { ...link, href: event.target.value.trim() } })}
                  />
                  <span id={`${hint}-${entry.key}`}>{copy.addressHint}</span>
                </label>
              ) : null}
            </EntryRow>
          )
        })}
      </SortableList>
    </ol>
  )
}
