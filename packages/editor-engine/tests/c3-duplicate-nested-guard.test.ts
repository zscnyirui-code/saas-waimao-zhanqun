// C3-05: the desktop command supplies one new ID, not a set of child identifiers.
// Use the renderer registry for both layout slots and ordinary list-valued fields.
import type { AuditEntry, TenantContext } from '@platform/core'
import { createStaticSiteRenderer } from '@platform/renderer'
import { type ComponentData, type PageData, validatePageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorCommand } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3050000-0000-4000-8000-000000000005',
  userId: 'fixture-editor',
  membershipId: 'fixture-author',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-copy',
  ip: '192.0.2.25',
  country: 'SG',
}
const registry = createStaticSiteRenderer().fullBlockRegistry
function block(type: string, id: string, overrides: Record<string, unknown> = {}): ComponentData {
  const definition = registry.get(type)
  if (!definition) throw new Error('Missing registered fixture block: ' + type)
  return { type, props: { ...structuredClone(definition.defaults), ...overrides, id, _v: definition.version } }
}
const duplicate = (blockId = 'source', newBlockId = 'copy'): EditorCommand => ({ kind: 'DUPLICATE_BLOCK', locale: 'en', blockId, newBlockId })

function fixture(source: ComponentData) {
  const audit: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(event) {
        audit.push(event)
      },
    },
    now: () => new Date('2026-12-13T10:00:00Z'),
  })
  const data = (headline: string): PageData => ({
    root: { props: { title: 'Fixture' } },
    content: [source, block('Hero', 'title', { headline, subheadline: 'Fixture detail' })],
  })
  const initialData = data('Lamp')
  expect(validatePageData(initialData, registry).ok).toBe(true)
  const { pageId, draftVersion } = engine.createPage(editor, {
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData,
    requiredBlockIds: ['title'],
    factBindings: [{ blockId: 'title', propKey: 'subheadline', factId: 'c3050000-0000-4000-8000-000000000006' }],
  })
  expect(engine.autosaveDraft(editor, { pageId, locale: 'zh-CN', pendingData: data('台灯'), expectedVersion: draftVersion }).saved).toBe(true)
  const snapshot = () => structuredClone({ page: engine.getPage(editor, pageId), history: engine.listVersions(editor, pageId), audit })
  const run = (command: EditorCommand, ctx = editor) => engine.applyCommand(ctx, { pageId, viewportMode: 'DESKTOP', command })
  const undo = () => engine.undo(editor, pageId)
  const redo = () => engine.redo(editor, pageId)
  return { run, snapshot, undo, redo, engine, pageId }
}

it.each([
  ['Section', 'children'],
  ['Columns', 'first'],
  ['Columns', 'second'],
  ['Columns', 'third'],
  ['Grid', 'items'],
] as const)('refuses a copy of a populated %s.%s without disturbing the editable page or its redo branch', (type, slot) => {
  const source = block(type, 'source', { ...(type === 'Columns' ? { ratio: '1:1:1' } : {}), [slot]: [block('Spacer', 'child')] })
  const { run, snapshot, undo, redo } = fixture(source)
  const initial = snapshot().page
  const changed = run({ kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'title', propKey: 'headline', nextValue: 'Reading lamp' })
  undo()
  const before = snapshot()
  expect(() => run(duplicate())).toThrow(expect.objectContaining({ name: 'AppError', code: 'invalid_input' }))
  expect(snapshot()).toStrictEqual(before)
  expect(redo().locales).toStrictEqual(changed.locales)
  expect(undo().locales).toStrictEqual(initial.locales)
})

it.each(['Spacer', 'Section', 'Columns', 'Grid', 'Faq', 'DataTable'])('still duplicates %s with no child blocks, preserving its ordinary fields', (type) => {
  const source = block(type, 'source')
  const { run, snapshot, undo, redo, pageId } = fixture(source)
  const before = snapshot()
  const result = run(duplicate())
  expect(result.draftVersion).toBe(before.page.draftVersion + 1)
  const data = result.locales.en
  expect(validatePageData(data, registry).ok).toBe(true)
  expect(data?.content).toStrictEqual([source, { type, props: { ...source.props, id: 'copy' } }, before.page.locales.en?.content[1]])
  expect(result.locales['zh-CN']).toStrictEqual(before.page.locales['zh-CN'])
  expect(result.staleLocales).toEqual(['zh-CN'])
  expect(result.factBindings).toStrictEqual(before.page.factBindings)
  expect(result.requiredBlockIds).toStrictEqual(before.page.requiredBlockIds)
  const after = snapshot()
  expect(after.history).toHaveLength(before.history.length + 1)
  expect(after.audit.slice(before.audit.length)).toMatchObject([
    { action: 'page.command_applied', targetId: pageId, metadata: { kind: 'DUPLICATE_BLOCK', version: result.draftVersion } },
  ])
  expect(undo().locales).toStrictEqual(before.page.locales)
  expect(redo().locales).toStrictEqual(result.locales)
})

it('keeps ordinary access and page locks ahead of the layout decision', () => {
  const { run, snapshot, engine, pageId } = fixture(block('Section', 'source', { children: [block('Spacer', 'child')] }))
  expect(engine.acquirePageLock(editor, { pageId, displayName: 'Fixture' }).granted).toBe(true)
  const before = snapshot()
  expect(() => run(duplicate(), { ...editor, role: 'VIEWER' })).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() => run(duplicate(), { ...editor, userId: 'fixture-other', membershipId: 'fixture-other-member' })).toThrow(
    expect.objectContaining({ code: 'conflict' }),
  )
  expect(snapshot()).toStrictEqual(before)
})

it('retains required-block, source lookup and existing destination checks', () => {
  const { run, snapshot } = fixture(block('Spacer', 'source'))
  const before = snapshot()
  expect(() => run(duplicate('title'))).toThrow(expect.objectContaining({ code: 'invalid_input' }))
  expect(() => run(duplicate('absent', 'title'))).toThrow(expect.objectContaining({ code: 'not_found' }))
  expect(() => run(duplicate('source', 'title'))).toThrow(expect.objectContaining({ code: 'invalid_input' }))
  expect(snapshot()).toStrictEqual(before)
})
