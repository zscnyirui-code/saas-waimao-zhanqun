// C3-15 / C5-05: successfully applying a command is distinct from changing locale content.
import type { AuditEntry, SiteLocale, TenantContext } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorCommand } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3150000-0000-4000-8000-000000000010',
  userId: 'fixture-author',
  membershipId: 'fixture-author-membership',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-command',
  ip: '192.0.2.14',
  country: 'SG',
}
const text = (locale: SiteLocale, nextValue: string): EditorCommand => ({
  kind: 'UPDATE_TEXT_FIELD',
  locale,
  blockId: 'heading',
  propKey: 'headline',
  nextValue,
})
const drag = (locale: SiteLocale, toIndex: number): EditorCommand => ({ kind: 'REORDER_BLOCK_DRAG', locale, fromIndex: 0, toIndex })
const data = (headline: string): PageData => ({
  root: { props: { title: 'Fixture' } },
  content: [
    { type: 'Hero', props: { id: 'heading', headline, subheadline: 'Fixture', media: { kind: 'none' }, align: 'start' } },
    { type: 'Spacer', props: { id: 'divider', size: 'sm', divider: false } },
  ],
})
const stale = ['zh-CN', 'zh-TW']

function fixture() {
  const audit: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(entry) {
        audit.push(entry)
      },
    },
    now: () => new Date('2026-12-13T06:00:00Z'),
  })
  const { pageId } = engine.createPage(editor, { pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', initialData: data('Lamp'), locale: 'en' })
  const current = () => engine.getPage(editor, pageId)
  const history = () => engine.listVersions(editor, pageId)
  for (const [locale, title] of [
    ['zh-CN', '台灯'],
    ['zh-TW', '檯燈'],
  ] as const) {
    expect(engine.autosaveDraft(editor, { pageId, locale, pendingData: data(title), expectedVersion: current().draftVersion }).saved).toBe(true)
  }
  expect(current().staleLocales).toEqual([])
  const run = (command: EditorCommand, ctx = editor) => engine.applyCommand(ctx, { pageId, viewportMode: 'DESKTOP', command })
  const apply = (command: EditorCommand) => {
    const version = current().draftVersion + 1
    const count = history().length,
      events = audit.length
    const result = run(command)
    expect(result.draftVersion).toBe(version)
    expect(history()).toHaveLength(count + 1)
    expect(history().find((item) => item.version === version)).toMatchObject({ savedByUserId: editor.userId, locales: result.locales })
    expect(audit.slice(events)).toMatchObject([{ action: 'page.command_applied', targetId: pageId, metadata: { kind: command.kind, version } }])
    expect(current()).toStrictEqual(result)
    return result
  }
  return { engine, pageId, current, history, run, apply, audit }
}

it.each([text('en', 'Lamp'), drag('en', 0)])('keeps fresh translations fresh on a source $kind with the same result', (command) => {
  const { current, apply } = fixture()
  const before = current()
  const after = apply(command)
  expect(after.locales).toStrictEqual(before.locales)
  expect(after.staleLocales).toEqual([])
})

it.each([text('zh-CN', '台灯'), drag('zh-CN', 0)])('does not clear an old translation on a $kind without a change', (command) => {
  const { apply } = fixture()
  const before = apply(text('en', 'Reading lamp'))
  expect([...before.staleLocales].sort()).toEqual(stale)
  const after = apply(command)
  expect(after.locales).toStrictEqual(before.locales)
  expect([...after.staleLocales].sort()).toEqual(stale)
})

it('marks translations after a real source reordering; editing just one language clears only that language', () => {
  const { engine, pageId, apply } = fixture()
  const reordered = apply(drag('en', 1))
  expect(reordered.locales.en?.content.map((block) => block.props.id)).toStrictEqual(['divider', 'heading'])
  expect([...reordered.staleLocales].sort()).toEqual(stale)
  const changed = apply(text('zh-TW', '閱讀燈'))
  expect(changed.staleLocales).toEqual(['zh-CN'])
  expect([...engine.undo(editor, pageId).staleLocales].sort()).toEqual(stale)
  const redone = engine.redo(editor, pageId)
  expect(redone.locales).toStrictEqual(changed.locales)
  expect(redone.staleLocales).toEqual(['zh-CN'])
})

it('does not change the page, version history or audit when a command is rejected', () => {
  const { engine, pageId, current, history, run, audit } = fixture()
  const other = { ...editor, userId: 'fixture-second', membershipId: 'fixture-second-membership' }
  expect(engine.acquirePageLock(editor, { pageId, displayName: 'Fixture' }).granted).toBe(true)
  const before = current(),
    versions = history(),
    events = audit.slice()
  expect(() => run(drag('en', 20))).toThrow(expect.objectContaining({ code: 'invalid_input' }))
  expect(() => run(text('en', 'Lamp'), { ...editor, role: 'VIEWER' })).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() => run(text('en', 'Lamp'), other)).toThrow(expect.objectContaining({ code: 'conflict' }))
  expect(current()).toStrictEqual(before)
  expect(history()).toStrictEqual(versions)
  expect(audit).toStrictEqual(events)
})
