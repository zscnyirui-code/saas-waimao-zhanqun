// C3-01 / C3-02: editor positions identify exact blocks, not rounded or coerced offsets.
import type { AuditEntry, TenantContext } from '@platform/core'
import { expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorCommand } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3010000-0000-4000-8000-000000000001',
  userId: 'fixture-author',
  membershipId: 'fixture-member',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-blocks',
  ip: '192.0.2.35',
  country: 'SG',
}
const block = (id: string) => ({ type: 'Spacer', props: { id, size: 'sm', divider: false } }) as const
const insert = (index: number): EditorCommand => ({ kind: 'INSERT_BLOCK', locale: 'en', index, block: block('another') })
const drag = (fromIndex: number, toIndex: number): EditorCommand => ({ kind: 'REORDER_BLOCK_DRAG', locale: 'en', fromIndex, toIndex })
const step = (blockId: string, direction: 'UP' | 'DOWN'): EditorCommand => ({ kind: 'MOVE_BLOCK_STEP', locale: 'en', blockId, direction })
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
  const { pageId } = engine.createPage(editor, {
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData: {
      root: { props: { title: 'Fixture' } },
      content: [block('first'), block('middle'), block('last')],
    },
  })
  const snapshot = () => structuredClone({ page: engine.getPage(editor, pageId), versions: engine.listVersions(editor, pageId), audit })
  const run = (command: EditorCommand, ctx = editor) =>
    engine.applyCommand(ctx, { pageId, viewportMode: command.kind === 'MOVE_BLOCK_STEP' ? 'MOBILE_SIMPLIFIED' : 'DESKTOP', command })
  const ids = () => engine.getPage(editor, pageId).locales.en?.content.map((b) => b.props.id)
  const undo = () => engine.undo(editor, pageId)
  const redo = () => engine.redo(editor, pageId)
  return { snapshot, run, ids, undo, redo, engine, pageId }
}

function expectRejection(input: unknown) {
  const { snapshot, run, undo, redo } = fixture()
  const moved = run(drag(0, 2))
  undo()
  const before = snapshot()
  expect(() => run(input as EditorCommand)).toThrow(expect.objectContaining({ name: 'AppError', code: 'invalid_input' }))
  expect(snapshot()).toStrictEqual(before)
  expect(redo().locales).toStrictEqual(moved.locales)
}

it.each([
  ['insert', insert(1.25)],
  ['drag source', drag(1.5, 0)],
  ['drag target', drag(0, 1.5)],
  ['mobile step', { ...step('middle', 'UP'), direction: 'LEFT' }],
] as const)('ordinary %s: rejects a fractional position or unknown direction before recording a change', (_, cmd) => {
  expectRejection(cmd)
})

it.each([
  ['insert', 'index', insert(1)],
  ['source', 'fromIndex', drag(1, 2)],
  ['target', 'toIndex', drag(2, 1)],
  ['direction', 'direction', step('middle', 'DOWN')],
] as const)('shape %s: a string number, null or missing input does not select a position or step', (_, field, cmd) => {
  const missing: Record<string, unknown> = { ...cmd }
  delete missing[field]
  for (const input of [{ ...cmd, [field]: '1' }, { ...cmd, [field]: null }, missing]) expectRejection(input)
})

it('control: allows insertion at either edge, including after the final block', () => {
  for (const index of [0, 3]) {
    const { run, ids } = fixture()
    run(insert(index))
    expect(ids()).toStrictEqual(index === 0 ? ['another', 'first', 'middle', 'last'] : ['first', 'middle', 'last', 'another'])
  }
})

it('control: desktop drag accepts both endpoints, and an original-position drop keeps redo available', () => {
  const { run, undo, redo, ids } = fixture()
  const changed = run(drag(2, 0))
  expect(ids()).toStrictEqual(['last', 'first', 'middle'])
  const original = undo()
  const noop = run(drag(2, 2))
  expect(noop.draftVersion).toBe(original.draftVersion + 1)
  expect(noop.locales).toStrictEqual(original.locales)
  expect(redo().locales).toStrictEqual(changed.locales)
})

it('control: a mobile step moves by one place, never past the first or last block', () => {
  const { run, ids } = fixture()
  run(step('middle', 'UP'))
  expect(ids()).toStrictEqual(['middle', 'first', 'last'])
  run(step('middle', 'DOWN'))
  expect(ids()).toStrictEqual(['first', 'middle', 'last'])
  for (const cmd of [step('first', 'UP'), step('last', 'DOWN'), insert(-1), insert(4), drag(-1, 0), drag(0, 3)]) expectRejection(cmd)
})

it('control: retains normal read-only and page-lock conflicts for valid positions', () => {
  const { run, engine, pageId, snapshot } = fixture()
  expect(engine.acquirePageLock(editor, { pageId, displayName: 'Fixture' }).granted).toBe(true)
  const before = snapshot()
  expect(() => run(drag(1, 0), { ...editor, role: 'VIEWER' })).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() => run(insert(3), { ...editor, userId: 'fixture-other', membershipId: 'fixture-second' })).toThrow(expect.objectContaining({ code: 'conflict' }))
  expect(snapshot()).toStrictEqual(before)
})
