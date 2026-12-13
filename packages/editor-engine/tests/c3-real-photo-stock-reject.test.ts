// C3-04 / B5-01: exercise the declared origin on the public command, not file provenance.
import type { AuditEntry, TenantContext } from '@platform/core'
import { expect, it } from 'vitest'
import { createVisualEditorEngine, type EditorAssetOrigin, type EditorAssetSlotKind } from '../src/index.ts'

const editor: TenantContext = {
  tenantId: 'c3040000-0000-4000-8000-000000000010',
  userId: 'fixture-editor',
  membershipId: 'fixture-membership',
  role: 'EDITOR',
  grants: [],
  trustLevel: 'T1',
  locale: 'en',
  timeZone: 'UTC',
  requestId: 'fixture-select',
  ip: '192.0.2.14',
  country: 'SG',
}
const replacement = 'c3040000-0000-4000-8000-000000000002'

function fixture() {
  const events: AuditEntry[] = []
  const engine = createVisualEditorEngine({
    audit: {
      async record(event) {
        events.push(event)
      },
    },
    now: () => new Date('2026-12-13T06:00:00Z'),
  })
  const { pageId } = engine.createPage(editor, {
    pageType: 'HOME',
    route: '/',
    sourceMode: 'TEMPLATE',
    locale: 'en',
    initialData: {
      root: { props: { title: 'Fixture' } },
      content: [
        { type: 'Hero', props: { id: 'heading', headline: 'Fixture', media: { kind: 'none' }, align: 'start' } },
        { type: 'Image', props: { id: 'photo', image: { assetId: 'c3040000-0000-4000-8000-000000000001', alt: 'Original' }, aspect: '16:9' } },
      ],
    },
  })
  const snapshot = () => structuredClone({ page: engine.getPage(editor, pageId), history: engine.listVersions(editor, pageId), events })
  const select = (origin: EditorAssetOrigin, slotKind: EditorAssetSlotKind) =>
    engine.applyCommand(editor, {
      pageId,
      viewportMode: 'DESKTOP',
      command: {
        kind: 'SELECT_ASSET_FOR_SLOT',
        locale: 'en',
        blockId: 'photo',
        propKey: 'image',
        slotKind,
        asset: {
          origin,
          assetId: replacement,
          publicPath: '/assets/fixture.jpg',
          width: 960,
          height: 540,
          contentSha256: 'c'.repeat(64),
          altText: 'Replacement',
        },
      },
    })
  return { snapshot, select }
}

it.each(['STOCK_LICENSED', 'AI_GENERATED'] as const)('rejects %s for a real product photo without changing the draft, history or audit', (origin) => {
  const { snapshot, select } = fixture()
  const before = snapshot()
  expect.soft(() => select(origin, 'REAL_PRODUCT_PHOTO')).toThrow(expect.objectContaining({ name: 'AppError', code: 'invalid_input' }))
  expect(snapshot()).toStrictEqual(before)
})

it.each([
  ['MERCHANT_UPLOAD', 'REAL_PRODUCT_PHOTO'],
  ['STOCK_LICENSED', 'DECORATIVE_BANNER'],
  ['STOCK_LICENSED', 'GENERAL_MEDIA'],
] as const)('still accepts %s in %s', (origin, slot) => {
  const { snapshot, select } = fixture()
  const before = snapshot()
  const changed = select(origin, slot)
  const after = snapshot()
  expect(changed.draftVersion).toBe(before.page.draftVersion + 1)
  expect(after.page).toStrictEqual(changed)
  expect(after.page.locales.en?.content.find((block) => block.props.id === 'photo')?.props).toMatchObject({
    image: { assetId: replacement, alt: 'Replacement' },
  })
  expect(after.history).toHaveLength(before.history.length + 1)
  expect(after.events.slice(before.events.length)).toMatchObject([
    { action: 'page.command_applied', targetId: changed.pageId, metadata: { kind: 'SELECT_ASSET_FOR_SLOT' } },
  ])
})
