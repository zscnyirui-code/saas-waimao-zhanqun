// C3-01: an insertion contributes every block in its registered slots to a single locale page.
import type { AuditEntry, TenantContext } from '@platform/core'
import { createStaticSiteRenderer } from '@platform/renderer'
import { type ComponentData, type PageData, validatePageData, walkBlocks } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorCommand } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3010000-0000-4000-8000-000000000017',
  userId: 'fixture-editor',
  membershipId: 'fixture-author',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-insert',
  ip: '192.0.2.25',
  country: 'SG',
}
const registry = createStaticSiteRenderer().fullBlockRegistry
function block(type: string, id: string, overrides: Record<string, unknown> = {}): ComponentData {
  const def = registry.get(type)
  if (!def) throw new Error('Required fixture block is absent: ' + type)
  return { type, props: { ...structuredClone(def.defaults), ...overrides, id, _v: def.version } }
}
const spacer = (id: string) => block('Spacer', id)
const section = (id: string, ...children: ComponentData[]) => block('Section', id, { children })
const grid = (id: string, ...items: ComponentData[]) => block('Grid', id, { items })
const columns = (first: ComponentData[], second: ComponentData[], third: ComponentData[]) =>
  block('Columns', 'columns', { ratio: '1:1:1', first, second, third })
const insert = (source: ComponentData, locale: 'en' | 'zh-CN' | 'zh-TW' = 'en', index = 1): EditorCommand => ({
  kind: 'INSERT_BLOCK',
  locale,
  index,
  block: source,
})
function ids(data: PageData | undefined) {
  if (!data) throw new Error('Missing locale')
  expect(validatePageData(data, registry).ok).toBe(true)
  const ordered: string[] = []
  walkBlocks(
    data,
    (type) => registry.get(type)?.slots ?? [],
    ({ block }) => ordered.push(block.props.id),
  )
  return ordered
}
function fixture() {
  const audit: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(event) {
        audit.push(event)
      },
    },
    now: () => new Date('2026-12-13T11:00:00Z'),
  })
  const data = (leaf: string): PageData => ({
    root: { props: { title: 'Sample' } },
    content: [section('base', spacer(leaf)), block('Hero', 'title', { subheadline: 'Fixture detail' })],
  })
  const initialData = data('original')
  expect(ids(initialData)).toStrictEqual(['base', 'original', 'title'])
  const { pageId, draftVersion } = engine.createPage(editor, {
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData,
    requiredBlockIds: ['title'],
    factBindings: [{ blockId: 'title', propKey: 'subheadline', factId: 'c3010000-0000-4000-8000-000000000019' }],
  })
  expect(engine.autosaveDraft(editor, { pageId, locale: 'zh-CN', pendingData: data('translated'), expectedVersion: draftVersion }).saved).toBe(true)
  const snapshot = () => structuredClone({ page: engine.getPage(editor, pageId), history: engine.listVersions(editor, pageId), audit })
  const run = (command: EditorCommand, ctx = editor) => engine.applyCommand(ctx, { pageId, viewportMode: 'DESKTOP', command })
  const undo = () => engine.undo(editor, pageId)
  const redo = () => engine.redo(editor, pageId)
  return { run, snapshot, undo, redo, engine, pageId }
}
const invalid = expect.objectContaining({ name: 'AppError', code: 'invalid_input' })
it.each([
  ['existing root', spacer('base')],
  ['existing nested ID', spacer('original')],
  ['child and existing root', section('new', spacer('title'))],
  ['deep child and existing child', columns([], [], [grid('grid', spacer('original'))])],
  ['child and its new parent', section('new', spacer('new'))],
  ['siblings', grid('grid', spacer('shared'), spacer('shared'))],
  ['separate slots', columns([spacer('shared')], [section('inner', spacer('shared'))], [])],
] as const)('rejects repeated IDs between %s without changing the page, versions, audit or undo/redo', (_, candidate) => {
  const { run, snapshot, undo, redo } = fixture()
  const original = snapshot().page
  const changed = run({ kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'title', propKey: 'headline', nextValue: 'Lamp' })
  undo()
  const before = snapshot()
  expect(() => run(insert(candidate))).toThrow(invalid)
  expect(snapshot()).toStrictEqual(before)
  expect(redo().locales).toStrictEqual(changed.locales)
  expect(undo().locales).toStrictEqual(original.locales)
})

it('accepts a distinct tree with empty slots and ordinary list data as one reversible edit', () => {
  const { run, snapshot, undo, redo, pageId } = fixture()
  const before = snapshot()
  const tree = columns([section('empty')], [block('Faq', 'faq')], [grid('grid', block('DataTable', 'table'), spacer('leaf'))])
  const result = run(insert(tree))
  expect(ids(result.locales.en)).toStrictEqual(['base', 'original', 'columns', 'empty', 'faq', 'grid', 'table', 'leaf', 'title'])
  expect(result.locales.en?.content[1]).toStrictEqual(tree)
  expect(result.locales['zh-CN']).toStrictEqual(before.page.locales['zh-CN'])
  expect(result.staleLocales).toEqual(['zh-CN'])
  expect(result.factBindings).toStrictEqual(before.page.factBindings)
  expect(result.requiredBlockIds).toStrictEqual(before.page.requiredBlockIds)
  expect(result.draftVersion).toBe(before.page.draftVersion + 1)
  const after = snapshot()
  expect(after.history).toHaveLength(before.history.length + 1)
  expect(after.audit.slice(before.audit.length)).toMatchObject([
    { action: 'page.command_applied', targetId: pageId, metadata: { kind: 'INSERT_BLOCK', version: result.draftVersion } },
  ])
  expect(undo().locales).toStrictEqual(before.page.locales)
  expect(redo().locales).toStrictEqual(result.locales)
})

it('checks the edited locale, not every language on the page', () => {
  const { run, snapshot } = fixture()
  const before = snapshot()
  expect(() => run(insert(section('new', spacer('translated')), 'zh-CN'))).toThrow(invalid)
  expect(snapshot()).toStrictEqual(before)
  const result = run(insert(section('new', spacer('original')), 'zh-CN'))
  expect(ids(result.locales['zh-CN'])).toStrictEqual(['base', 'translated', 'new', 'original', 'title'])
  expect(result.locales.en).toStrictEqual(before.page.locales.en)
})

it('checks the inherited default-language content before creating a new translation', () => {
  const { run, snapshot } = fixture()
  const before = snapshot()
  expect(before.page.locales['zh-TW']).toBeUndefined()
  expect(() => run(insert(grid('new', spacer('original')), 'zh-TW'))).toThrow(invalid)
  expect(snapshot()).toStrictEqual(before)
  const result = run(insert(grid('new', spacer('fresh')), 'zh-TW'))
  expect(ids(result.locales['zh-TW'])).toStrictEqual(['base', 'original', 'new', 'fresh', 'title'])
  expect(result.locales.en).toStrictEqual(before.page.locales.en)
})

it('keeps the existing position, member access, and page-lock checks', () => {
  const { run, snapshot, engine, pageId } = fixture()
  expect(engine.acquirePageLock(editor, { pageId, displayName: 'Fixture' }).granted).toBe(true)
  const before = snapshot(),
    tree = section('new', spacer('fresh'))
  expect(() => run(insert(tree, 'en', 3))).toThrow(invalid)
  expect(() => run(insert(tree), { ...editor, role: 'VIEWER' })).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() => run(insert(tree), { ...editor, userId: 'fixture-other', membershipId: 'fixture-other-member' })).toThrow(
    expect.objectContaining({ code: 'conflict' }),
  )
  expect(snapshot()).toStrictEqual(before)
})
