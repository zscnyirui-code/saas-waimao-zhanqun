// C3-06,08,15: every accepted autosave has a version; only real edits should consume undo steps.
import type { AuditEntry, TenantContext } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3080000-0000-4000-8000-000000000010',
  userId: 'fixture-author',
  membershipId: 'fixture-author-membership',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-save',
  ip: '192.0.2.14',
  country: 'SG',
}
function data(headline: string, reorderKeys = false): PageData {
  const props = reorderKeys ? { headline, id: 'title' } : { id: 'title', headline }
  return { root: { props: { title: 'Fixture' } }, content: [{ type: 'Hero', props: { ...props, media: { kind: 'none' }, align: 'start' } }] }
}
function fixture() {
  const events: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(event) {
        events.push(event)
      },
    },
    now: () => new Date('2026-12-13T07:00:00Z'),
  })
  const { pageId } = engine.createPage(editor, { pageType: 'HOME', route: '/', sourceMode: 'TEMPLATE', initialData: data('Lamp'), locale: 'en' })
  const current = () => engine.getPage(editor, pageId)
  const history = () => engine.listVersions(editor, pageId)
  const edit = () =>
    engine.applyCommand(editor, {
      pageId,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'UPDATE_TEXT_FIELD',
        locale: 'en',
        blockId: 'title',
        propKey: 'headline',
        nextValue: 'Reading lamp',
      },
    })
  const save = (pendingData: PageData, locale: 'en' | 'zh-CN' = 'en') => {
    const expectedVersion = current().draftVersion
    const count = history().length,
      previous = events.length
    const result = engine.autosaveDraft(editor, { pageId, locale, pendingData, expectedVersion })
    if (!result.saved) throw new Error('expected current version to save')
    const version = expectedVersion + 1
    expect(result.page.draftVersion).toBe(version)
    expect(current()).toStrictEqual(result.page)
    expect(history()).toHaveLength(count + 1)
    expect(history().find((item) => item.version === version)).toMatchObject({ savedByUserId: editor.userId, locales: result.page.locales })
    expect(events.slice(previous)).toMatchObject([{ action: 'page.autosaved', targetId: pageId, metadata: { locale, version } }])
    return result.page
  }
  const undo = () => engine.undo(editor, pageId)
  const redo = () => engine.redo(editor, pageId)
  expect(save(data('台灯'), 'zh-CN').staleLocales).toEqual([])
  return { engine, pageId, current, history, edit, save, undo, redo, events }
}

it('undoes the title change in one step after repeated equivalent draft saves', () => {
  const { current, edit, save, undo } = fixture()
  const original = current()
  const changed = edit()
  expect(changed.staleLocales).toEqual(['zh-CN'])
  expect(changed.locales.en).toStrictEqual(data('Reading lamp'))
  for (const reordered of [false, true, true]) {
    const saved = save(data('Reading lamp', reordered))
    expect(saved.locales).toStrictEqual(changed.locales)
    expect(saved.staleLocales).toEqual(['zh-CN'])
  }
  const reverted = undo()
  expect(reverted.locales).toStrictEqual(original.locales)
  expect(reverted.staleLocales).toEqual([])
})

it('retains redo across unchanged translated and source autosaves, including nested object key order', () => {
  const { edit, save, undo, redo } = fixture()
  const changed = edit()
  const reverted = undo()
  expect(reverted.locales.en).toStrictEqual(data('Lamp', true))
  expect(JSON.stringify(reverted.locales.en)).not.toBe(JSON.stringify(data('Lamp', true)))
  expect(save(data('台灯'), 'zh-CN').staleLocales).toEqual([])
  expect(save(data('Lamp', true)).staleLocales).toEqual([])
  const restored = redo()
  expect(restored.locales).toStrictEqual(changed.locales)
  expect(restored.staleLocales).toEqual(['zh-CN'])
})

it('discards the old redo branch on a meaningful autosave and supports undo and redo of the new content', () => {
  const { edit, save, undo, redo } = fixture()
  edit()
  const before = undo()
  const saved = save(data('Wall lamp'))
  expect(saved.staleLocales).toEqual(['zh-CN'])
  expect(() => redo()).toThrow(expect.objectContaining({ code: 'invalid_state' }))
  expect(undo().locales).toStrictEqual(before.locales)
  expect(redo().locales).toStrictEqual(saved.locales)
})

it('checks the expected version and permissions before accepting any unchanged save', () => {
  const { engine, pageId, edit, undo, redo, current, history, events } = fixture()
  const changed = edit()
  const before = undo(),
    versions = history(),
    previous = events.slice()
  const input = { pageId, pendingData: data('Lamp'), locale: 'en', expectedVersion: before.draftVersion } as const
  expect(engine.autosaveDraft(editor, { ...input, expectedVersion: changed.draftVersion })).toMatchObject({
    saved: false,
    conflict: true,
    serverVersion: before.draftVersion,
  })
  expect(() => engine.autosaveDraft({ ...editor, role: 'VIEWER' }, input)).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(current()).toStrictEqual(before)
  expect(history()).toStrictEqual(versions)
  expect(events).toStrictEqual(previous)
  expect(redo().locales).toStrictEqual(changed.locales)
})
