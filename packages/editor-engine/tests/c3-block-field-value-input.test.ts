// C3-02 / 03 / 08 / 15: the simplified editor changes a visible field only with the declared value type.
import type { AuditEntry, TenantContext } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorCommand } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3020000-0000-4000-8000-000000000002',
  userId: 'fixture-editor',
  membershipId: 'fixture-author',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-fields',
  ip: '192.0.2.20',
  country: 'SG',
}
const text = { kind: 'UPDATE_TEXT_FIELD', locale: 'en', blockId: 'title', propKey: 'headline' } as const
const toggle = { kind: 'TOGGLE_BLOCK_HIDDEN', locale: 'en', blockId: 'title' } as const
const data = (headline: string): PageData => ({
  root: { props: { title: 'Fixture' } },
  content: [{ type: 'Hero', props: { id: 'title', headline, subheadline: 'Sample', media: { kind: 'none' }, align: 'start' } }],
})
function fixture() {
  const audit: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(event) {
        audit.push(event)
      },
    },
    now: () => new Date('2026-12-13T08:00:00Z'),
  })
  const { pageId, draftVersion } = engine.createPage(editor, {
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData: data('Lamp'),
    factBindings: [{ blockId: 'title', propKey: 'subheadline', factId: 'fixture-fact' }],
  })
  expect(engine.autosaveDraft(editor, { pageId, locale: 'zh-CN', pendingData: data('台灯'), expectedVersion: draftVersion }).saved).toBe(true)
  const snapshot = () => structuredClone({ page: engine.getPage(editor, pageId), history: engine.listVersions(editor, pageId), audit })
  const run = (command: EditorCommand, ctx = editor) => engine.applyCommand(ctx, { pageId, viewportMode: 'MOBILE_SIMPLIFIED', command })
  const undo = () => engine.undo(editor, pageId)
  const redo = () => engine.redo(editor, pageId)
  return { run, undo, redo, snapshot, engine, pageId }
}

function reject(input: unknown) {
  const { run, snapshot, undo, redo } = fixture()
  const original = snapshot().page
  const changed = run({ ...text, nextValue: 'Reading lamp' })
  const hidden = run({ ...toggle, hidden: true })
  undo()
  const before = snapshot()
  expect(() => run(input as EditorCommand)).toThrow(expect.objectContaining({ name: 'AppError', code: 'invalid_input' }))
  expect(snapshot()).toStrictEqual(before)
  expect(redo().locales).toStrictEqual(hidden.locales)
  expect(undo().locales).toStrictEqual(changed.locales)
  expect(undo().locales).toStrictEqual(original.locales)
}

it('ordinary hidden: a string is not a visibility choice', () => reject({ ...toggle, hidden: 'false' }))
it('ordinary nextValue: a numeric value is not a text edit', () => reject({ ...text, nextValue: 123 }))

it.each([
  ['hidden', toggle],
  ['nextValue', text],
] as const)('shape: omitted, null or structured %s is not a field value', (key, command) => {
  for (const input of [command, { ...command, [key]: null }, { ...command, [key]: [] }, { ...command, [key]: {} }]) reject(input)
})

it('control: true and false are preserved, as are empty and untrimmed text', () => {
  const { run } = fixture()
  for (const hidden of [true, false]) {
    const page = run({ ...toggle, hidden })
    expect(page.locales.en?.content[0]?.props).toMatchObject({ headline: 'Lamp', hidden })
    expect(page.staleLocales).toEqual(['zh-CN'])
  }
  for (const nextValue of ['', '  123  ']) {
    const page = run({ ...text, nextValue })
    expect(page.locales.en?.content[0]?.props).toMatchObject({ headline: nextValue, hidden: false })
    expect(page.locales['zh-CN']).toStrictEqual(data('台灯'))
  }
})

it('control: an accepted same-value edit is recorded but does not consume redo or mark translations stale', () => {
  const { run, snapshot, undo, redo } = fixture()
  const moved = run({ ...text, nextValue: 'Reading lamp' })
  undo()
  const before = snapshot()
  const same = run({ ...text, nextValue: 'Lamp' })
  expect(same.locales).toStrictEqual(before.page.locales)
  expect(same.staleLocales).toStrictEqual(before.page.staleLocales)
  expect(same.draftVersion).toBe(before.page.draftVersion + 1)
  const after = snapshot()
  expect(after.history).toHaveLength(before.history.length + 1)
  expect(after.audit.slice(before.audit.length)).toMatchObject([{ action: 'page.command_applied' }])
  expect(redo().locales).toStrictEqual(moved.locales)
})

it('control: honors ordinary binding, read-only and page-lock checks', () => {
  const { run, engine, pageId, snapshot } = fixture()
  expect(engine.acquirePageLock(editor, { pageId, displayName: 'Fixture' }).granted).toBe(true)
  const before = snapshot()
  expect(() => run({ ...text, propKey: 'subheadline', nextValue: 'New' })).toThrow(expect.objectContaining({ code: 'invalid_input' }))
  expect(() => run({ ...text, nextValue: 'New' }, { ...editor, role: 'VIEWER' })).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() => run({ ...toggle, hidden: true }, { ...editor, userId: 'fixture-other', membershipId: 'fixture-other-member' })).toThrow(
    expect.objectContaining({ code: 'conflict' }),
  )
  expect(snapshot()).toStrictEqual(before)
})

it('shape: reports a missing block before evaluating its field value', () => {
  const { run, snapshot } = fixture()
  const before = snapshot()
  for (const command of [text, toggle])
    expect(() => run({ ...command, blockId: 'missing' } as EditorCommand)).toThrow(expect.objectContaining({ code: 'not_found' }))
  expect(snapshot()).toStrictEqual(before)
})
