// C3-05/08: deleting a layout removes its registered descendants together.
// Required IDs belong to the stored page. Only descendants in the edited locale count.
import type { AuditEntry, TenantContext } from '@platform/core'
import { createStaticSiteRenderer } from '@platform/renderer'
import { type ComponentData, type PageData, validatePageData, walkBlocks } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorCommand } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3050000-0000-4000-8000-000000000051',
  userId: 'fixture-editor',
  membershipId: 'fixture-author',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-delete',
  ip: '192.0.2.25',
  country: 'SG',
}
const registry = createStaticSiteRenderer().fullBlockRegistry
function block(type: string, id: string, props: Record<string, unknown> = {}): ComponentData {
  const def = registry.get(type)
  if (!def) throw new Error('Missing registered fixture: ' + type)
  return { type, props: { ...structuredClone(def.defaults), ...props, id, _v: def.version } }
}
const spacer = (id: string) => block('Spacer', id)
const section = (id: string, ...children: ComponentData[]) => block('Section', id, { children })
const remove = (locale: 'en' | 'zh-CN' | 'zh-TW' = 'en', blockId = 'layout'): EditorCommand => ({ kind: 'DELETE_BLOCK', locale, blockId })
function ids(data: PageData | undefined) {
  if (!data) throw new Error('Missing fixture locale')
  expect(validatePageData(data, registry).ok).toBe(true)
  const ordered: string[] = []
  walkBlocks(
    data,
    (type) => registry.get(type)?.slots ?? [],
    ({ block }) => ordered.push(block.props.id),
  )
  return ordered
}
function fixture(source: ComponentData, translated = source, protect = true) {
  const audit: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(event) {
        audit.push(event)
      },
    },
    now: () => new Date('2026-12-13T12:00:00Z'),
  })
  const data = (layout: ComponentData, headline: string): PageData => ({
    root: { props: { title: 'Sample' } },
    content: [layout, block('Hero', 'title', { headline, subheadline: 'Fixture detail' })],
  })
  const initialData = data(source, 'Lamp')
  const pendingData = data(translated, '台灯')
  const requiredBlockIds = protect ? ['title', 'required'] : ['title']
  for (const page of [initialData, pendingData]) expect(ids(page)).toEqual(expect.arrayContaining(requiredBlockIds))
  const { pageId, draftVersion } = engine.createPage(editor, {
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData,
    requiredBlockIds,
    factBindings: [{ blockId: 'title', propKey: 'subheadline', factId: 'c3050000-0000-4000-8000-000000000052' }],
  })
  expect(engine.autosaveDraft(editor, { pageId, locale: 'zh-CN', pendingData, expectedVersion: draftVersion }).saved).toBe(true)
  const snapshot = () => structuredClone({ page: engine.getPage(editor, pageId), history: engine.listVersions(editor, pageId), audit })
  const run = (command: EditorCommand, ctx = editor) => engine.applyCommand(ctx, { pageId, viewportMode: 'DESKTOP', command })
  const undo = () => engine.undo(editor, pageId)
  const redo = () => engine.redo(editor, pageId)
  return { run, snapshot, undo, redo, engine, pageId }
}
const invalid = expect.objectContaining({ name: 'AppError', code: 'invalid_input' })
it.each([
  ['Section', 'children'],
  ['Columns', 'first'],
  ['Columns', 'second'],
  ['Columns', 'third'],
  ['Grid', 'items'],
] as const)('preserves a required block in %s.%s and the redo branch', (type, slot) => {
  const layout = block(type, 'layout', { ...(type === 'Columns' ? { ratio: '1:1:1' } : {}), [slot]: [spacer('optional'), spacer('required')] })
  const { run, snapshot, undo, redo } = fixture(layout)
  const original = snapshot().page
  const changed = run({ kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'title', propKey: 'headline', nextValue: 'Reading lamp' })
  undo()
  const before = snapshot()
  expect(() => run(remove())).toThrow(invalid)
  expect(snapshot()).toStrictEqual(before)
  expect(redo().locales).toStrictEqual(changed.locales)
  expect(undo().locales).toStrictEqual(original.locales)
})

it('keeps a multi-level required descendant when editing a translation or inheriting default content', () => {
  const layout = section('layout', block('Grid', 'grid', { items: [section('nested', spacer('required'))] }))
  const { run, snapshot } = fixture(layout)
  const before = snapshot()
  expect(before.page.locales['zh-TW']).toBeUndefined()
  for (const locale of ['zh-CN', 'zh-TW'] as const) {
    expect(() => run(remove(locale))).toThrow(invalid)
    expect(snapshot()).toStrictEqual(before)
  }
})

it.each([section('layout', spacer('optional')), section('layout'), block('Grid', 'layout'), block('Faq', 'layout'), block('DataTable', 'layout')])(
  'accepts a reversible deletion of an optional block (case %#) without altering the other language',
  (source) => {
    const { run, snapshot, undo, redo, pageId } = fixture(source, source, false)
    const before = snapshot()
    const result = run(remove())
    expect(ids(result.locales.en)).toStrictEqual(['title'])
    expect(result.locales['zh-CN']).toStrictEqual(before.page.locales['zh-CN'])
    expect(result.staleLocales).toEqual(['zh-CN'])
    expect(result.requiredBlockIds).toStrictEqual(before.page.requiredBlockIds)
    expect(result.factBindings).toStrictEqual(before.page.factBindings)
    expect(result.draftVersion).toBe(before.page.draftVersion + 1)
    const after = snapshot()
    expect(after.history).toHaveLength(before.history.length + 1)
    expect(after.audit.slice(before.audit.length)).toMatchObject([
      { action: 'page.command_applied', targetId: pageId, metadata: { kind: 'DELETE_BLOCK', version: result.draftVersion } },
    ])
    expect(undo().locales).toStrictEqual(before.page.locales)
    expect(redo().locales).toStrictEqual(result.locales)
  },
)

it('checks the selected locale only and uses each page’s own required IDs', () => {
  const layout = section('layout', spacer('required'))
  const { engine, pageId, run, snapshot } = fixture(layout)
  const initialData: PageData = { root: { props: { title: 'Fixture' } }, content: [layout, spacer('other')] }
  expect(ids(initialData)).toStrictEqual(['layout', 'required', 'other'])
  const other = engine.createPage(editor, {
    pageType: 'ABOUT',
    route: '/about',
    sourceMode: 'TEMPLATE',
    initialData,
    locale: 'en',
    requiredBlockIds: ['other'],
  })
  const before = engine.getPage(editor, pageId)
  const edited = engine.applyCommand(editor, { pageId: other.pageId, viewportMode: 'DESKTOP', command: remove() })
  expect(ids(edited.locales.en)).toStrictEqual(['other'])
  expect(engine.getPage(editor, pageId)).toStrictEqual(before)

  const pendingData: PageData = {
    root: { props: { title: '示例' } },
    content: [
      section('layout', spacer('optional')),
      section('kept', spacer('required')),
      block('Hero', 'title', { headline: '台灯', subheadline: 'Fixture detail' }),
    ],
  }
  expect(ids(pendingData)).toStrictEqual(['layout', 'optional', 'kept', 'required', 'title'])
  expect(engine.autosaveDraft(editor, { pageId, locale: 'zh-CN', pendingData, expectedVersion: before.draftVersion }).saved).toBe(true)
  const saved = snapshot()
  expect(() => run(remove('en'))).toThrow(invalid)
  expect(snapshot()).toStrictEqual(saved)
  const changed = run(remove('zh-CN'))
  expect(ids(changed.locales['zh-CN'])).toStrictEqual(['kept', 'required', 'title'])
  expect(changed.locales.en).toStrictEqual(before.locales.en)
  expect(engine.getPage(editor, other.pageId)).toStrictEqual(edited)
})

it('retains role, lock, required root and missing target handling', () => {
  const { run, snapshot, engine, pageId } = fixture(section('layout', spacer('required')))
  expect(engine.acquirePageLock(editor, { pageId, displayName: 'Fixture' }).granted).toBe(true)
  const before = snapshot()
  expect(() => run(remove(), { ...editor, role: 'VIEWER' })).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() => run(remove(), { ...editor, userId: 'fixture-other', membershipId: 'fixture-second' })).toThrow(expect.objectContaining({ code: 'conflict' }))
  expect(() => run(remove('en', 'title'))).toThrow(invalid)
  expect(() => run(remove('en', 'absent'))).toThrow(expect.objectContaining({ code: 'not_found' }))
  expect(snapshot()).toStrictEqual(before)
})
