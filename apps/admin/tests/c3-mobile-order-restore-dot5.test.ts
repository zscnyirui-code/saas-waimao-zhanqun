// @vitest-environment happy-dom
// C3-02/08: move a call to action, save manually, compare and restore in the real history panel.
// Synthetic owner and in-process database; no browser, model, publish or external requests.
import { randomUUID } from 'node:crypto'
import { createTestDb, type TestDb } from '@platform/db/testing'
import { MESSAGES } from '@platform/i18n'
import { coreRegistry, type PageData } from '@platform/sitespec'
import { NextIntlClientProvider } from 'next-intl'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import * as actions from '@/app/editor/actions'
import { requiredBlockIdsOf } from '@/app/editor/demo-page'
import { EditorClient } from '@/app/editor/editor-client'
import * as lifecycle from '@/app/editor/lifecycle-actions'
import { createHomeDraft, loadHomeDraft } from '@/server/pages'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { loadMigrations } from '../../../packages/db/src/migrations.ts'

const { getDb, session } = vi.hoisted(() => ({ getDb: vi.fn(), session: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb }))
vi.mock('@/server/session', () => ({ requireSession: session, currentSession: session }))
vi.mock('next-intl/server', () => ({ getLocale: async () => 'en' }))
// Omit the desktop canvas and unrelated panels; keep editor lifecycle actions intact.
vi.mock('@puckeditor/core', () => ({ Puck: () => null }))
vi.mock('@/app/editor/ai-panel', () => ({ AiPanel: () => null }))
vi.mock('@/app/editor/theme-panel', () => ({ ThemePanel: () => null }))
vi.mock('@/app/editor/locale-coverage', () => ({ LocaleCoverage: () => null }))

let fixture: TestDb
let root: Root | undefined
beforeAll(async () => {
  fixture = await createTestDb({ engine: 'pglite', files: loadMigrations(), cache: false })
}, 120_000)
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
afterAll(async () => {
  await fixture?.close()
})

function control(scope: ParentNode, label: string) {
  const button = Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.trim() === label)
  if (!button || button.disabled) throw Error('Unavailable control: ' + label)
  return button
}

async function seed() {
  const tenantId = randomUUID()
  const userId = randomUUID()
  const siteId = randomUUID()
  const owner = { tenantId, userId }
  await fixture.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    await tx.query(
      `INSERT INTO tenant(id,slug,legal_name,display_name_zh,country,industry_pack,industry_pack_version,status)
       VALUES ($1,$2,'Fixture Lamp Studio','灯具样例','VN','lighting','1.0','ACTIVE')`,
      [tenantId, 'lamps-' + tenantId.slice(0, 8)],
    )
    await tx.query(`INSERT INTO user_account(id,email,display_name) VALUES ($1,$2,'Fixture Owner')`, [userId, userId + '@example.test'])
    await tx.query(`INSERT INTO membership(tenant_id,user_id,role,status) VALUES ($1,$2,'OWNER','ACTIVE')`, [tenantId, userId])
    await tx.query(`INSERT INTO site(id,tenant_id,default_locale,locales) VALUES ($1,$2,'en',ARRAY['en'])`, [siteId, tenantId])
  })
  const hero = coreRegistry.get('Hero')
  const contact = coreRegistry.get('InquiryForm')
  const copy = coreRegistry.get('RichText')
  const cta = coreRegistry.get('CtaBanner')
  if (!hero || !contact || !copy || !cta) throw Error('Missing required fixture blocks')
  const page: PageData = {
    root: { props: { title: 'Lamp studio' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'banner', headline: 'Reading lights' } },
      {
        type: 'RichText',
        props: {
          ...structuredClone(copy.defaults),
          id: 'materials',
          content: { blocks: [{ type: 'p', children: [{ text: 'Compare the available finishes.' }] }] },
        },
      },
      { type: 'CtaBanner', props: { ...structuredClone(cta.defaults), id: 'samples', headline: 'Request a sample' } },
      { type: 'InquiryForm', props: { ...structuredClone(contact.defaults), id: 'contact', title: 'Contact our studio' } },
    ],
  }
  const db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  session.mockResolvedValue(owner)
  const { pageId } = await createHomeDraft(db, owner, siteId, 'en', page)
  return { owner, db, pageId }
}

it('restores the original section order as a new draft after an order-only mobile edit and comparison', async () => {
  const viewport = window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }
  viewport.happyDOM.setViewport({ width: 390, height: 844 })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const external = vi.fn(() => {
    throw Error('No requests expected')
  })
  vi.stubGlobal('fetch', external)
  const { db, owner, pageId } = await seed()
  // Call-through spies observe the actual actions; no hand-built save or lifecycle responses.
  const save = vi.spyOn(actions, 'saveDraftAction')
  const history = vi.spyOn(lifecycle, 'versionHistoryAction')
  const release = vi.spyOn(lifecycle, 'releaseLockAction')
  const host = document.body.appendChild(document.createElement('div'))
  const read = async (version: number) => {
    const draft = await loadHomeDraft(db, owner, 'en')
    if (draft.status !== 'ok' || !draft.page) throw Error('Home draft unavailable')
    expect(draft).toMatchObject({ pageId, draftVersion: version })
    return draft.page
  }
  const compare = vi.spyOn(lifecycle, 'versionDiffAction')
  const restore = vi.spyOn(lifecycle, 'restoreVersionAction')
  // Use the supported callback instead of leaving the synthetic DOM. Reload from storage separately.
  const onVersionRestored = vi.fn()
  const versions = async () =>
    db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
      const snapshots = await tx.query('SELECT id, version, author_id, data FROM page_version WHERE tenant_id=$1 AND page_id=$2 ORDER BY version', [
        owner.tenantId,
        pageId,
      ])
      return snapshots.rows
    })
  const uiOrder = () => Array.from(host.querySelectorAll<HTMLButtonElement>('ol [data-move$=":up"]'), (b) => b.dataset.move?.split(':')[0])
  const loaded = async (count: number) => {
    await vi.waitFor(() => expect(history.mock.calls.length).toBeGreaterThan(count), { timeout: 5000 })
    expect(await history.mock.results[count]?.value).toMatchObject({ ok: true })
  }
  async function mount(page: PageData, version: number) {
    const children = h(EditorClient, {
      locale: 'en',
      initialPage: page,
      requiredBlockIds: requiredBlockIdsOf(page),
      persisted: { pageId, draftVersion: version },
      onVersionRestored,
    })
    const count = history.mock.calls.length
    const view = createRoot(host)
    root = view
    await act(async () => view.render(h(NextIntlClientProvider, { locale: 'en', timeZone: 'UTC', messages: MESSAGES.en, children })))
    await act(async () => loaded(count))
    expect(await lifecycle.lockStatusAction(pageId)).toMatchObject({ ok: true, status: { heldByMe: true } })
  }
  async function close() {
    const count = release.mock.calls.length
    await act(async () => root?.unmount())
    root = undefined
    expect(await release.mock.results[count]?.value).toMatchObject({ ok: true, released: true })
  }
  const original = await read(1)
  const first = await versions()
  expect(first).toHaveLength(1)
  const before = ['banner', 'materials', 'samples', 'contact']
  const after = ['banner', 'samples', 'materials', 'contact']
  await mount(structuredClone(original), 1)
  expect(uiOrder()).toEqual(before)
  const up = host.querySelector<HTMLButtonElement>('button[data-move="samples:up"]')
  if (!up || up.disabled) throw Error('Missing mobile move control')
  await act(async () => up.click())
  expect(uiOrder()).toEqual(after)
  expect(save).not.toHaveBeenCalled()
  const toolbar = host.querySelector('[role="toolbar"]')
  if (!toolbar) throw Error('No mobile toolbar')
  await act(async () => {
    const count = history.mock.calls.length
    control(toolbar, 'Save draft').click()
    expect(save).toHaveBeenCalledWith(pageId, 'en', 1, expect.anything())
    expect(await save.mock.results[0]?.value).toEqual({ ok: true, draftVersion: 2 })
    await loaded(count)
  })
  const moved = await read(2)
  expect(moved).toEqual({ ...original, content: after.map((id) => original.content.find((b) => b.props.id === id)) })
  const saved = await versions()
  expect(saved).toHaveLength(2)
  expect(saved[0]).toEqual(first[0])
  expect(saved[1]).toMatchObject({ version: 2, author_id: owner.userId, data: { locales: { en: moved } } })
  const panel = Array.from(host.querySelectorAll('details')).find((d) => d.querySelector('summary')?.textContent?.startsWith('Version history'))
  if (!panel) throw Error('Missing version history')
  await act(async () => {
    const count = history.mock.calls.length
    panel.open = true
    await loaded(count)
  })
  expect(panel.open).toBe(true)
  const rows = () => Array.from(panel.querySelectorAll('ol > li'))
  const names = () => rows().map((row) => row.querySelector('span')?.textContent)
  expect(names()).toEqual(['Version 2', 'Version 1'])
  const older = rows()[1]
  if (!older) throw Error('Missing original revision')
  await act(async () => {
    control(older, 'Diff latest').click()
    expect(compare).toHaveBeenCalledWith(pageId, 1, 2, 'en', 'en')
    expect(await compare.mock.results[0]?.value).toMatchObject({
      ok: true,
      diff: {
        fromVersion: 1,
        toVersion: 2,
        addedBlocks: [],
        removedBlocks: [],
        changedBlocks: [],
        rootChanged: false,
        summaryLines: ['The order of top-level blocks changed'],
      },
    })
  })
  expect(panel.querySelector('[role="status"]')?.textContent).toContain('Diff v1 → v2:')
  expect(Array.from(panel.querySelectorAll('ul > li'), (item) => item.textContent)).toEqual(['The order of top-level blocks changed'])
  expect(await versions()).toEqual(saved)
  await act(async () => {
    const count = history.mock.calls.length
    control(older, 'Restore').click()
    expect(restore).toHaveBeenCalledWith(pageId, 1, 2, 'en')
    expect(await restore.mock.results[0]?.value).toEqual({ ok: true, draftVersion: 3, restoredFrom: 1 })
    await loaded(count)
  })
  expect(onVersionRestored).toHaveBeenCalledTimes(1)
  expect(onVersionRestored).toHaveBeenCalledWith({ pageId, draftVersion: 3, restoredFrom: 1 })
  expect(names()).toEqual(['Version 3', 'Version 2', 'Version 1'])
  expect(panel.textContent).not.toContain('Diff v1 → v2:')
  await close()
  const restored = await read(3)
  expect(restored).toEqual(original)
  await mount(restored, 3)
  expect(uiOrder()).toEqual(before)
  await close()
  const final = await versions()
  expect(final).toHaveLength(3)
  expect(final.slice(0, 2)).toEqual(saved)
  expect(final[2]).toMatchObject({ version: 3, author_id: owner.userId, data: first[0]?.data })
  await db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const audit = await tx.query("SELECT actor_id,metadata FROM audit_log WHERE tenant_id=$1 AND action='page.version_restored' AND target_id=$2", [
      owner.tenantId,
      pageId,
    ])
    expect(audit.rows).toEqual([{ actor_id: owner.userId, metadata: { restoredFrom: 1, draftVersion: 3 } }])
    expect((await tx.query('SELECT id FROM site_release WHERE tenant_id=$1', [owner.tenantId])).rows).toEqual([])
  })
  expect(save).toHaveBeenCalledTimes(1)
  expect(restore).toHaveBeenCalledTimes(1)
  expect(external).not.toHaveBeenCalled()
}, 30_000)
