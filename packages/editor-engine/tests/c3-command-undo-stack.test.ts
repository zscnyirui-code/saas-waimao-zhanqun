// C3-08/15: an accepted command still has a version and audit entry even if the page is unchanged.
import type { AuditEntry, TenantContext } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorCommand } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3080000-0000-4000-8000-000000000018',
  userId: 'fixture-editor',
  membershipId: 'fixture-author',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-command',
  ip: '192.0.2.20',
  country: 'SG',
}
const title = (nextValue: string, locale: 'en' | 'zh-CN' = 'en'): EditorCommand => ({
  kind: 'UPDATE_TEXT_FIELD',
  locale,
  blockId: 'title',
  propKey: 'headline',
  nextValue,
})
const move = (toIndex: number): EditorCommand => ({ kind: 'REORDER_BLOCK_DRAG', locale: 'en', fromIndex: 0, toIndex })
const data = (headline: string): PageData => ({
  root: { props: { title: 'Fixture' } },
  content: [
    { type: 'Hero', props: { id: 'title', headline, media: { kind: 'none' }, align: 'start' } },
    { type: 'Spacer', props: { id: 'end', size: 'sm', divider: false } },
  ],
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
  const { pageId, draftVersion } = engine.createPage(editor, { pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', locale: 'en', initialData: data('Lamp') })
  expect(engine.autosaveDraft(editor, { pageId, locale: 'zh-CN', pendingData: data('台灯'), expectedVersion: draftVersion }).saved).toBe(true)
  const current = () => engine.getPage(editor, pageId)
  const versions = () => engine.listVersions(editor, pageId)
  const run = (command: EditorCommand, ctx = editor) => engine.applyCommand(ctx, { pageId, viewportMode: 'DESKTOP', command })
  const apply = (command: EditorCommand) => {
    const version = current().draftVersion + 1,
      count = versions().length,
      start = audit.length
    const result = run(command)
    expect(result.draftVersion).toBe(version)
    expect(versions()).toHaveLength(count + 1)
    expect(versions().find((item) => item.version === version)).toMatchObject({ savedByUserId: editor.userId, locales: result.locales })
    expect(audit.slice(start)).toMatchObject([{ action: 'page.command_applied', targetId: pageId, metadata: { kind: command.kind, version } }])
    return result
  }
  const undo = () => engine.undo(editor, pageId)
  const redo = () => engine.redo(editor, pageId)
  return { current, versions, apply, run, undo, redo, engine, pageId, audit }
}

it.each([title('Reading lamp'), title('台灯', 'zh-CN'), move(0)])('a repeated $kind in $locale leaves the last real edit one undo away', (command) => {
  const { current, apply, undo } = fixture()
  const before = current()
  const changed = apply(title('Reading lamp'))
  expect(changed.staleLocales).toEqual(['zh-CN'])
  const same = apply(command)
  expect(same.locales).toStrictEqual(changed.locales)
  expect(same.staleLocales).toEqual(['zh-CN'])
  const reverted = undo()
  expect(reverted.locales).toStrictEqual(before.locales)
  expect(reverted.staleLocales).toEqual([])
})

it.each([title('Lamp'), move(0)])('keeps redo available after an unchanged $kind', (command) => {
  const { apply, undo, redo } = fixture()
  const changed = apply(title('Reading lamp'))
  const before = undo()
  expect(apply(command).locales).toStrictEqual(before.locales)
  const restored = redo()
  expect(restored.locales).toStrictEqual(changed.locales)
  expect(restored.staleLocales).toEqual(['zh-CN'])
})

it('a real block reorder after undo replaces the redo branch and is itself reversible', () => {
  const { apply, undo, redo } = fixture()
  apply(title('Reading lamp'))
  const before = undo()
  const changed = apply(move(1))
  expect(changed.locales.en?.content.map((block) => block.props.id)).toStrictEqual(['end', 'title'])
  expect(() => redo()).toThrow(expect.objectContaining({ code: 'invalid_state' }))
  expect(undo().locales).toStrictEqual(before.locales)
  expect(redo().locales).toStrictEqual(changed.locales)
})

it('rejects invalid, read-only and conflicting commands before consuming redo or recording success', () => {
  const { current, versions, apply, run, undo, redo, engine, pageId, audit } = fixture()
  const changed = apply(title('Reading lamp'))
  const before = undo()
  expect(engine.acquirePageLock(editor, { pageId, displayName: 'Fixture' }).granted).toBe(true)
  const history = versions(),
    events = audit.slice()
  expect(() => run(move(10))).toThrow(expect.objectContaining({ code: 'invalid_input' }))
  expect(() => run(title('Lamp'), { ...editor, role: 'VIEWER' })).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() => run(move(0), { ...editor, userId: 'fixture-other', membershipId: 'fixture-second' })).toThrow(expect.objectContaining({ code: 'conflict' }))
  expect(current()).toStrictEqual(before)
  expect(versions()).toStrictEqual(history)
  expect(audit).toStrictEqual(events)
  expect(redo().locales).toStrictEqual(changed.locales)
})
