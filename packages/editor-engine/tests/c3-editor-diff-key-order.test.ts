// C3-06/08: the two public summaries must explain the same server versions,
// independent of JSON object insertion order. Array order still carries meaning.
import type { AuditEntry, TenantContext } from '@platform/core'
import type { PageData } from '@platform/sitespec'
import { expect, it } from 'vitest'
import { createVisualEditorEngine } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3080000-0000-4000-8000-000000000029',
  userId: 'fixture-editor',
  membershipId: 'fixture-membership',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-diff',
  ip: '192.0.2.19',
  country: 'SG',
}
type Change = 'same' | 'root order' | 'prop order' | 'nested order' | 'paragraph order' | 'new heading' | 'new metadata'
function page(change: Change): PageData {
  const title = change === 'new metadata' ? 'New title' : 'Fixture'
  const description = 'Draft'
  const id = 'title',
    headline = change === 'new heading' ? 'Revised' : 'Original'
  const blocks = ['One', 'Two'].map((text) => {
    const children = [{ text }]
    return change === 'nested order' ? { children, type: 'p' } : { type: 'p', children }
  })
  if (change === 'paragraph order') blocks.reverse()
  return {
    root: { props: change === 'root order' ? { description, title } : { title, description } },
    content: [
      { type: 'Hero', props: { ...(change === 'prop order' ? { headline, id } : { id, headline }), media: { kind: 'none' }, align: 'start' } },
      { type: 'RichText', props: { id: 'body', content: { blocks }, width: 'normal' } },
    ],
  }
}
function compare(change: Change) {
  const audit: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(entry) {
        audit.push(entry)
      },
    },
    now: () => new Date('2026-12-13T09:00:00Z'),
  })
  const initialData = page('same')
  const { pageId, draftVersion: fromVersion } = engine.createPage(editor, { pageType: 'HOME', route: '/', locale: 'en', sourceMode: 'TEMPLATE', initialData })
  const pendingData = page(change)
  if (change.endsWith(' order') && change !== 'paragraph order') {
    expect(pendingData).toStrictEqual(initialData)
    expect(JSON.stringify(pendingData)).not.toBe(JSON.stringify(initialData))
  }
  const saved = engine.autosaveDraft(editor, { pageId, locale: 'en', expectedVersion: fromVersion, pendingData })
  if (!saved.saved) throw new Error('current version must save')
  const toVersion = saved.page.draftVersion
  expect(toVersion).toBe(fromVersion + 1)
  const inspect = () => structuredClone({ page: engine.getPage(editor, pageId), versions: engine.listVersions(editor, pageId), audit })
  const before = inspect()
  const diff = engine.diffVersions(editor, pageId, fromVersion, toVersion, 'en')
  const input = { pageId, locale: 'en', expectedVersion: fromVersion, pendingData: page('new heading') } as const
  const conflict = engine.autosaveDraft(editor, input)
  expect(conflict).toMatchObject({ saved: false, conflict: true, serverVersion: toVersion, diff })
  expect(() => engine.autosaveDraft({ ...editor, role: 'VIEWER' }, input)).toThrow(expect.objectContaining({ code: 'forbidden' }))
  expect(inspect()).toStrictEqual(before)
  return diff
}

it.each(['root order', 'prop order', 'nested order'] as const)('treats %s changes like an unchanged save in both summaries', (change) => {
  const reference = compare('same')
  expect(reference.modifiedBlockIds).toEqual([])
  expect(compare(change)).toStrictEqual(reference)
})

it.each([
  ['paragraph order', 'body'],
  ['new heading', 'title'],
] as const)('reports %s only in the affected block', (change, id) => {
  const diff = compare(change)
  expect(diff).toMatchObject({ addedBlockIds: [], removedBlockIds: [], modifiedBlockIds: [id] })
  expect(diff.humanReadableEn).toContain(id)
  expect(diff.humanReadableZh).toContain(id)
})

it('distinguishes an actual metadata change from an unchanged root', () => {
  const before = compare('same')
  const changed = compare('new metadata')
  expect(changed).toMatchObject({ addedBlockIds: [], removedBlockIds: [], modifiedBlockIds: [] })
  expect(changed.humanReadableEn).not.toBe(before.humanReadableEn)
  expect(changed.humanReadableZh).not.toBe(before.humanReadableZh)
})
