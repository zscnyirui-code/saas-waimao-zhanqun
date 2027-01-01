// @vitest-environment happy-dom
// Edit, Preview, "Save draft", in the easy editor and in the advanced one: the merchant pressed Save, so what was saved has to
// stay, although Preview had stored it already. Real EditorClient, real Puck, the real save and preview actions on PGlite.
import { randomUUID } from 'node:crypto'
import { MESSAGES } from '@platform/i18n'
import type { PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const env = vi.hoisted(() => ({ session: { tenantId: '', userId: '' }, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: env.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => env.session, requireSession: async () => env.session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/app/editor/saved-combinations-action', () => ({ listCombinationsAction: async () => ({ ok: true, combinations: [] }) }))
vi.mock('@/app/editor/catalog-choices-action', () => ({ loadCatalogChoicesAction: async () => null }))
vi.mock('@/app/editor/canvas-site-action', () => ({ canvasSiteAction: async () => null }))
vi.mock('@/app/editor/photo-actions', () => ({ editorPhotosAction: async () => [] }))
vi.mock('@/app/editor/template-start-action', () => ({ templateChoicesAction: async () => ({ ok: false }) }))
vi.mock('@/app/editor/motion-actions', () => ({ loadMotionAction: async () => ({ ok: true, state: null }), saveMotionAction: vi.fn() }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))
vi.mock('@/app/editor/lifecycle-panel', () => ({ LifecyclePanel: () => null }))
vi.mock('@/app/editor/lifecycle-actions', () => ({
  acquireLockAction: async () => ({ ok: true, acquired: true, holderUserId: 'u', holderName: 'Me', expiresAt: '2099-01-01T00:00:00Z' }),
  releaseLockAction: async () => ({ ok: true }),
  renewLockAction: async () => ({ ok: true }),
  lockStatusAction: async () => ({ ok: true, status: { locked: false } }),
  listPagesAction: async () => ({ ok: true, pages: [] }),
  versionHistoryAction: async () => ({ ok: true, versions: [] }),
}))

import { EditorClient } from '@/app/editor/editor-client'
import { EditorFrame } from '@/app/editor/editor-frame'
import { ToastProvider } from '@/components/ui/toast-viewport'
import { generateOnboardingDraft } from '@/server/onboarding-generate'
import { loadHomeDraft } from '@/server/pages'

let tdb: TestDb
let db: ReturnType<typeof createEntryDb>
let host: HTMLDivElement
let root: Root | null = null

beforeAll(async () => {
  tdb = await createTestDb()
  db = createEntryDb(tdb.appDriver, 'admin')
  env.getDb.mockResolvedValue(db)
}, 120_000)
afterAll(() => tdb?.close())
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host = document.createElement('div')
  document.body.append(host)
})
const leave = async () => {
  await act(async () => root?.unmount())
  root = null
}
afterEach(async () => {
  await leave()
  host.remove()
  vi.unstubAllGlobals()
  window.history.replaceState(null, '', '/')
})

const platform = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

async function openShop(slug: string) {
  const session = { tenantId: randomUUID(), userId: randomUUID() }
  await platform(
    `INSERT INTO tenant (id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, 'Draft Lighting', 'Draft Lighting', 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [session.tenantId, slug],
  )
  await platform("INSERT INTO user_account (id, email, display_name) VALUES ($1, $2, 'Owner')", [session.userId, `owner@${slug}.test`])
  await platform("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [session.tenantId, session.userId])
  await platform('INSERT INTO company_profile (tenant_id) VALUES ($1)', [session.tenantId])
  env.session = session
  await generateOnboardingDraft(db, session, { scheme: 'A', theme: 'technical', builtinThemeId: 'lighting-industrial', locale: 'en' })
  return session
}

const settle = (ms = 60) => act(async () => new Promise((done) => setTimeout(done, ms)))
const button = (name: string) => {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
  if (!found) throw new Error(`no button: ${name}`)
  return found
}
/** Presses it and waits until the editor lets go of its buttons again */
const press = async (name: string) => {
  await act(async () => button(name).click())
  await settle()
  await act(async () => vi.waitFor(() => expect(button('Save draft').disabled).toBe(false), { timeout: 20_000, interval: 50 }))
  await settle()
}
type Store = { dispatch: (action: unknown) => void; state: { data: { content: { type: string; props: Record<string, unknown> }[] } } }
const store = () =>
  (window as unknown as { __PUCK_INTERNAL_DO_NOT_USE: { appStore: { getState: () => Store } } }).__PUCK_INTERNAL_DO_NOT_USE.appStore.getState()
const change = (headline: string) =>
  act(async () => {
    const content = store().state.data.content
    const at = content.findIndex((block) => block.type === 'Hero')
    const hero = content[at]
    if (!hero) throw new Error('no hero on the page')
    store().dispatch({
      type: 'replace',
      destinationIndex: at,
      destinationZone: 'root:default-zone',
      data: { type: 'Hero', props: { ...hero.props, headline } },
    })
  })

async function openEditor(session: { tenantId: string; userId: string }, view: 'easy' | 'advanced') {
  ;(window as unknown as { happyDOM: { setViewport: (size: object) => void } }).happyDOM.setViewport({ width: 1440, height: 900 })
  const loaded = await loadHomeDraft(db, session, 'en')
  if (loaded.status !== 'ok' || !loaded.page) throw new Error('no draft')
  const [site] = await platform<{ id: string }>('SELECT id FROM site WHERE tenant_id = $1', [session.tenantId])
  const { pageId } = loaded
  root = createRoot(host)
  await act(async () =>
    root?.render(
      h(
        NextIntlClientProvider,
        { locale: 'en', messages: MESSAGES.en, timeZone: 'UTC' } as never,
        h(
          ToastProvider,
          { locale: 'en' } as never,
          h(
            EditorFrame,
            { initialView: view, hasCanvas: true, closeLabel: 'Close' } as never,
            h(EditorClient, {
              initialPage: loaded.page as PageData,
              locale: 'en',
              requiredBlockIds: [],
              persisted: { siteId: site?.id as string, pageId, draftVersion: loaded.draftVersion },
              initialPages: [{ pageId, route: '/', pageType: 'HOME' }] as never,
            }),
          ),
        ),
      ),
    ),
  )
  await settle(150)
  const rows = async () =>
    (
      await platform<{ version: number; p: boolean; headline: string | null }>(
        `SELECT version, for_preview AS p, jsonb_path_query_first(data, '$.locales.en.content[*] ? (@.type == "Hero").props.headline') #>> '{}' AS headline
           FROM page_version WHERE page_id = $1 ORDER BY version`,
        [pageId],
      )
    ).map((row) => ({ kind: row.p ? 'preview' : 'ordinary', headline: row.headline }))
  return { pageId, rows, before: (await rows()).length }
}

it.each(['easy', 'advanced'] as const)(
  'the %s editor: Save draft after a preview stores an ordinary version, once',
  async (view) => {
    const session = await openShop(`save-draft-${view}`)
    const editor = await openEditor(session, view)
    const added = async () => (await editor.rows()).slice(editor.before)

    await change('Lamps that the merchant saved')
    await press('Preview')
    expect(host.querySelector('dialog [data-preview-version]'), host.querySelector('dialog')?.textContent ?? '').not.toBeNull()
    expect(await added()).toEqual([{ kind: 'preview', headline: 'Lamps that the merchant saved' }])
    // looking at it once more stores nothing
    await press('Preview')
    expect(await added()).toHaveLength(1)

    const wanted = [
      { kind: 'preview', headline: 'Lamps that the merchant saved' },
      { kind: 'ordinary', headline: 'Lamps that the merchant saved' },
    ]
    await press('Save draft')
    expect(await added()).toEqual(wanted)
    await press('Save draft')
    await press('Save draft')
    await press('Preview')
    await press('Save draft')
    expect(await added()).toEqual(wanted)

    // seven later previews push the preview copy out, never the saved one
    for (let n = 1; n <= 7; n++) {
      await change(`Later look ${n}`)
      await press('Preview')
    }
    const left = await added()
    expect(left.filter((row) => row.headline === 'Lamps that the merchant saved')).toEqual([wanted[1]])
    expect(left).toHaveLength(6)

    // and the draft that the last save built on is not taken for somebody else's
    await change('Changed after all that')
    await press('Save draft')
    expect((await added()).at(-1)).toEqual({ kind: 'ordinary', headline: 'Changed after all that' })
    expect(host.querySelector('[data-autosave-status="conflict"]')).toBeNull()
  },
  120_000,
)

it.each(['easy', 'advanced'] as const)(
  'the %s editor, opened again on a draft that only Preview stored: Save draft keeps it',
  async (view) => {
    const session = await openShop(`save-draft-again-${view}`)
    const first = await openEditor(session, view)
    await change('Lamps from yesterday')
    await press('Preview')
    await leave()

    const editor = await openEditor(session, view)
    await press('Save draft')
    await press('Save draft')
    expect((await editor.rows()).slice(first.before)).toEqual([
      { kind: 'preview', headline: 'Lamps from yesterday' },
      { kind: 'ordinary', headline: 'Lamps from yesterday' },
    ])
  },
  120_000,
)
