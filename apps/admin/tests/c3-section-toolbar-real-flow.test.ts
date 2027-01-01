// @vitest-environment happy-dom
// What the bar on a section does reaches the stored draft and the page buyers get: copied sections above all, with what is
// inside them. Real Puck in its frame, real save, real database (PGlite with row level security), real preview.
import { randomUUID } from 'node:crypto'
import { FULL_BLOCK_REGISTRY } from '@platform/renderer/extended-blocks'
import { type Data, Puck, type PuckAction } from '@puckeditor/core'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))

import { previewAction, saveDraftAction } from '@/app/editor/actions'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { createEditorOverrides } from '@/editor/editor-overrides'
import { EditorWindowProvider } from '@/editor/editor-window-context'
import { buildPuckConfig } from '@/editor/puck-config'
import { toPuckData } from '@/editor/puck-data'
import { SectionToolbar } from '@/editor/section-toolbar'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let host: HTMLDivElement
let root: Root
const settle = (ms = 200) => act(() => new Promise((done) => setTimeout(done, ms)))

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(async () => {
  await tdb?.close()
})

it('a copied, moved and restyled section is in the draft after a reload, and in the page', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const shop = { tenantId: randomUUID(), userId: randomUUID() }
  await tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
       VALUES ($1, 'section-bar', 'Section Bar Lighting', 'Section Bar Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
      [shop.tenantId],
    )
    await tx.query("INSERT INTO user_account (id, email, display_name) VALUES ($1, 'owner@section-bar.test', 'Owner')", [shop.userId])
    await tx.query("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [shop.tenantId, shop.userId])
    await tx.query('INSERT INTO company_profile (tenant_id) VALUES ($1)', [shop.tenantId])
  })
  env.session = shop
  await generateOnboardingDraft(db, shop, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  const loaded = await loadHomeDraft(db, shop, 'en')
  if (loaded.status !== 'ok' || !loaded.page) throw new Error('no draft')
  const required = requiredBlockIdsOf(loaded.page)

  // a section that holds another one, which holds words and a list
  const part = (type: string, id: string, extra: Record<string, unknown>) => ({
    type,
    props: { ...(structuredClone(FULL_BLOCK_REGISTRY.get(type)?.defaults) as Record<string, unknown>), id, _v: 1, ...extra },
  })
  const faq = part('Faq', 'faq', {
    title: 'Before you order',
    items: [{ question: 'Can I send a drawing?', answer: { blocks: [{ type: 'p', children: [{ text: 'Yes, send it with your inquiry.' }] }] } }],
  })
  const start = toPuckData(loaded.page)
  start.content.splice(1, 0, part('Section', 'area', { children: [part('Columns', 'cols', { first: [faq], second: [], third: [] })] }) as never)

  let now: Data = start
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const state = { uiLocale: 'en', contentLocale: 'en', canEdit: true, requiredBlockIds: required, device: 'desktop', notify: () => {}, openLibraryAt: () => {} }
  await act(async () =>
    root.render(
      h(
        EditorWindowProvider,
        { value: state } as never,
        h(Puck, {
          config: buildPuckConfig(FULL_BLOCK_REGISTRY, { locale: 'en', contentLocale: 'en', requiredBlockIds: required }),
          data: start,
          onChange: (data: Data) => {
            now = data
          },
          overrides: {
            ...createEditorOverrides({ locale: 'en', requiredBlockIds: required, registry: FULL_BLOCK_REGISTRY }),
            actionBar: SectionToolbar,
          },
          dnd: { enableDragHandle: true },
        } as never),
      ),
    ),
  )
  await settle(400)
  const frame = host.querySelector('iframe')?.contentDocument
  if (!frame) throw new Error('no canvas')
  const { dispatch } = (
    window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => { dispatch: (a: PuckAction) => void } } } }
  ).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
  const press = async (selector: string, text?: string) => {
    const found = [...frame.querySelectorAll<HTMLElement>(`[data-section-toolbar] ${selector}`)].find((b) => text === undefined || b.textContent === text)
    if (!found) throw new Error(`no ${selector} ${text ?? ''}`)
    await act(async () => found.click())
    await settle()
  }
  await act(async () => dispatch({ type: 'setUi', ui: { itemSelector: { index: 1, zone: 'root:default-zone' } } }))
  await settle()

  await press('[data-section-tool="copy"]')
  // the copy is selected now
  await press('[data-section-tool="up"]')
  await press('[data-section-tool="look"]')
  await press('[data-look-option="primary"]')
  await press('[data-section-tool="space"]')
  await press('[data-section-panel] button', 'Large')

  const wanted = now.content.map((block) => block.props.id)
  expect(wanted).toHaveLength(loaded.page.content.length + 2)
  expect(wanted[1]).toMatch(/^Section-/)
  expect(wanted[2]).toBe('area')

  const saved = await saveDraftAction(loaded.pageId as string, 'en', loaded.draftVersion as number, now)
  expect(saved).toMatchObject({ ok: true })
  await act(async () => root.unmount())
  host.remove()

  const again = await loadHomeDraft(db, shop, 'en')
  if (again.status !== 'ok' || !again.page) throw new Error('no draft after saving')
  expect(again.page.content.map((block) => block.props.id)).toEqual(wanted)
  expect(again.page.content[1]?.props).toMatchObject({ background: 'primary', padding: 'spacious' })
  const inner = JSON.stringify(again.page.content[1])
  expect(inner).toContain('Can I send a drawing?')
  // the copy has ids of its own all the way in
  for (const id of ['"area"', '"cols"', '"faq"']) expect(inner).not.toContain(id)

  const preview = await previewAction(toPuckData(again.page), 'en')
  const html = JSON.stringify(preview)
  expect(html.match(/Can I send a drawing\?/g)?.length).toBeGreaterThanOrEqual(2)
  expect(html).toContain('bg-primary width-container pad-spacious')
  vi.unstubAllGlobals()
}, 120_000)
