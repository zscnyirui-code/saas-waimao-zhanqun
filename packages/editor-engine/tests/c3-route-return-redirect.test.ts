// C3-10 / C7-03: a page returning to its former route must be reachable there.
// Check the editor's own rules, not a hand-built publisher map.
import type { AuditEntry, TenantContext } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3100000-0000-4000-8000-000000000011',
  userId: 'fixture-editor',
  membershipId: 'fixture-author',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-route',
  ip: '192.0.2.21',
  country: 'SG',
}
const other: TenantContext = { ...editor, tenantId: 'c3100000-0000-4000-8000-000000000012', membershipId: 'other-author' }
const a = '/lighting-guide',
  b = '/lamp-guide'
function page(title: string): PageData {
  return {
    root: { props: { title } },
    content: [{ type: 'RichText', props: { id: 'copy', width: 'normal', content: { blocks: [{ type: 'p', children: [{ text: title }] }] } } }],
  }
}
function fixture() {
  const audit: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(event) {
        audit.push(event)
      },
    },
    now: () => new Date('2026-12-13T14:00:00Z'),
  })
  const create = (route: string, ctx = editor) =>
    engine.createPage(ctx, { pageType: 'CUSTOM', route, sourceMode: 'TEMPLATE', locale: 'en', initialData: page('Lighting guide') }).pageId
  const id = create(a)
  expect(engine.autosaveDraft(editor, { pageId: id, locale: 'zh-CN', pendingData: page('灯具指南'), expectedVersion: 1 }).saved).toBe(true)
  const related = create('/notes')
  const rule = engine.renamePageRoute(editor, related, '/field-notes').redirectRule
  const state = () => structuredClone({ guide: engine.getPage(editor, id), notes: engine.getPage(editor, related), rules: engine.listRedirects(editor), audit })
  return { engine, id, create, rule, state }
}

it('keeps only the prior address pointing at the returning page, retaining unrelated rules, languages and tenant-local history', () => {
  const { engine, id, create, rule, state } = fixture()
  const foreignId = create(a, other)
  engine.renamePageRoute(other, foreignId, b)
  const foreign = () => ({ page: engine.getPage(other, foreignId), rules: engine.listRedirects(other) })
  const foreignState = structuredClone(foreign())
  const initial = state()
  engine.markPagePublished(editor, id)
  engine.setPageToDraft(editor, id)
  const moved = engine.renamePageRoute(editor, id, b)
  expect(moved.redirectRule).toMatchObject({ fromRoute: a, toRoute: b, statusCode: 301 })
  expect(engine.listRedirects(editor)).toContainEqual(moved.redirectRule)
  engine.markPagePublished(editor, id)
  engine.setPageToDraft(editor, id)
  const returned = engine.renamePageRoute(editor, id, a)
  expect(returned.page).toMatchObject({ pageId: id, route: a, status: 'DRAFT' })
  expect(returned.redirectRule).toMatchObject({ fromRoute: b, toRoute: a, statusCode: 301 })
  const after = state()
  expect(after.guide.locales).toStrictEqual(initial.guide.locales)
  expect(after.notes).toStrictEqual(initial.notes)
  expect(after.rules.filter((r) => r.fromRoute === a)).toEqual([])
  expect(after.rules.filter((r) => r.fromRoute === b)).toStrictEqual([returned.redirectRule])
  expect(after.rules).toContainEqual(rule)
  expect(after.rules).toHaveLength(2)
  expect(foreign()).toStrictEqual(foreignState)
})

it('does not change the current address or its 301 rules on a rejected rename', () => {
  const { engine, id, state } = fixture()
  engine.renamePageRoute(editor, id, b)
  const before = state()
  expect(() => engine.renamePageRoute({ ...editor, role: 'VIEWER' }, id, a)).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(() => engine.renamePageRoute(editor, id, '/field-notes')).toThrow(expect.objectContaining({ code: 'conflict' }))
  expect(state()).toStrictEqual(before)
})
