// @vitest-environment happy-dom
// Lane "large pages", L6: typing in one block redraws only that block.
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { buildPuckConfig } from '@/editor/puck-config'
import { typesOfBlocks } from '@/editor/puck-data'
import { largePage } from '../../renderer/tests/w2-large-page.ts'
import { closeEditor, content, dispatch, loadParts, openEditor, ROOT_ZONE, select, settle, until } from './c3-pr2299-window.ts'
import { everywhere } from './w2-canvas-box.ts'

const server = vi.hoisted(() => ({ saveDraftAction: vi.fn() }))
const drawnAgain = vi.hoisted(() => [] as string[])
vi.mock('@platform/renderer/block-html', async (original) => {
  const real = await original<typeof import('@platform/renderer/block-html')>()
  return {
    ...real,
    renderBlock: (...args: Parameters<typeof real.renderBlock>) => {
      drawnAgain.push(String((args[0].props as { id?: unknown }).id))
      return real.renderBlock(...args)
    },
  }
})
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/actions', () => ({ ...server, previewAction: vi.fn(), publishAction: vi.fn() }))
vi.mock('@/app/editor/publish-action', () => ({ publishReleaseAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

beforeAll(loadParts, 60_000)
beforeEach(() => {
  server.saveDraftAction.mockReset().mockResolvedValue({ ok: true, draftVersion: 8 })
})
afterEach(async () => {
  await closeEditor()
  vi.unstubAllGlobals()
})

const PAGE = largePage()
const drawn = () => everywhere('[data-puck-component]')

it('typing in one block, and selecting one, redraws no other block', async () => {
  await openEditor({ page: PAGE })
  await until(() => drawn().length >= 500, 'putting every part on the canvas', 60_000)
  await settle(1500)
  const at = PAGE.content.findLastIndex((block) => block.type === 'RichText')
  const id = String(PAGE.content[at]?.props.id)

  drawnAgain.length = 0
  await select(at)
  await settle(300)
  console.log('select', drawnAgain.length, new Set(drawnAgain).size)
  expect([...new Set(drawnAgain)].filter((other) => other !== id)).toEqual([])

  drawnAgain.length = 0
  const item = content()[at]
  await dispatch({
    type: 'replace',
    destinationIndex: at,
    destinationZone: ROOT_ZONE,
    data: { ...item, props: { ...item?.props, title: 'A new heading' } },
  })
  await settle(300)
  console.log('type', drawnAgain.length, new Set(drawnAgain).size)
  expect([...new Set(drawnAgain)]).toEqual([id])
}, 180_000)

it('only blocks that may be locked are asked for permissions after a change, and the locked one stays locked', () => {
  const ids = [String(PAGE.content.find((block) => block.type === 'Hero')?.props.id)]
  const requiredTypes = typesOfBlocks(PAGE, ids)
  expect(requiredTypes && [...requiredTypes]).toEqual(['Hero'])
  expect(typesOfBlocks(PAGE, ['gone'])).toBeUndefined()
  const { components } = buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', requiredBlockIds: ids, requiredTypes })
  expect(components.RichText?.resolvePermissions).toBeUndefined()
  expect(components.Hero?.resolvePermissions?.({ props: { id: ids[0] } } as never, {} as never)).toEqual({ delete: false, duplicate: false })
})
