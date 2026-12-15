// @vitest-environment happy-dom
// C3-02/06/08. Real mobile React input, debounce, saveDraftAction and page_version.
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
import { AUTOSAVE_DEBOUNCE_MS } from '@/editor/autosave'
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

const initial = 'Reading lights'
const final = 'Reading lights for quiet spaces'
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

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
  if (!hero || !contact) throw Error('Missing required fixture blocks')
  const page: PageData = {
    root: { props: { title: 'Lamp studio' } },
    content: [
      { type: 'Hero', props: { ...structuredClone(hero.defaults), id: 'banner', headline: initial } },
      { type: 'InquiryForm', props: { ...structuredClone(contact.defaults), id: 'contact', title: 'Contact our studio' } },
    ],
  }
  const db = createEntryDb(fixture.appDriver, 'admin')
  getDb.mockResolvedValue(db)
  session.mockResolvedValue(owner)
  const { pageId } = await createHomeDraft(db, owner, siteId, 'en', page)
  return { owner, db, pageId }
}

it('keeps focus while the final mobile headline is saved once and reads that revision back on remount', async () => {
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
  const mount = async (version: number) => {
    const page = await read(version)
    const children = h(EditorClient, {
      locale: 'en',
      initialPage: page,
      requiredBlockIds: requiredBlockIdsOf(page),
      persisted: { pageId, draftVersion: version },
    })
    const count = history.mock.calls.length
    const view = createRoot(host)
    root = view
    await act(async () => view.render(h(NextIntlClientProvider, { locale: 'en', timeZone: 'UTC', messages: MESSAGES.en, children })))
    await act(async () => {
      await vi.waitFor(() => expect(history.mock.calls.length).toBeGreaterThan(count), { timeout: 5000 })
      await history.mock.results[count]?.value
    })
    expect(await lifecycle.lockStatusAction(pageId)).toMatchObject({ ok: true, status: { heldByMe: true } })
    const open = host.querySelector<HTMLButtonElement>('button[aria-controls="edit-banner"]')
    if (!open) throw Error('Missing mobile hero editor')
    await act(async () => open.click())
    const input = host.querySelector('#f-banner-headline')
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) throw Error('Missing headline field')
    return input
  }
  const close = async () => {
    const n = release.mock.calls.length
    await act(async () => root?.unmount())
    root = undefined
    expect(release).toHaveBeenCalledTimes(n + 1)
    expect(await release.mock.results[n]?.value).toMatchObject({ ok: true, released: true })
  }
  const input = await mount(1)
  expect(input.value).toBe(initial)
  expect(input.disabled || input.readOnly).toBe(false)
  input.focus()
  const blur = vi.fn()
  input.addEventListener('blur', blur)
  const edit = async (text: string) => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set
    if (!setter) throw Error('Missing native setter')
    await act(async () => {
      setter.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(input.value).toBe(text)
    expect(document.activeElement).toBe(input)
    expect(host.querySelector('[data-autosave-status="dirty"]')).not.toBeNull()
  }
  expect(AUTOSAVE_DEBOUNCE_MS).toBe(2000)
  await edit('Reading lights for')
  await pause(1000)
  await edit(final)
  expect(save).not.toHaveBeenCalled()
  expect(await read(1)).toMatchObject({ content: [{ props: { headline: initial } }, { props: { id: 'contact' } }] })
  // Use the real timer. Check across the first input's deadline, before the second is due.
  await act(async () => {
    await pause(1200)
  })
  expect(save).not.toHaveBeenCalled()
  await act(async () => {
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(1), { timeout: 10000 })
    expect(await save.mock.results[0]?.value).toEqual({ ok: true, draftVersion: 2 })
  })
  expect(save).toHaveBeenCalledWith(
    pageId,
    'en',
    1,
    expect.objectContaining({ content: [expect.objectContaining({ props: expect.objectContaining({ headline: final }) }), expect.anything()] }),
  )
  expect(host.querySelector('[data-mobile-save-state="saved"]')).not.toBeNull()
  expect(host.querySelector('[data-autosave-status="saved"]')).not.toBeNull()
  expect(document.activeElement).toBe(input)
  expect(blur).not.toHaveBeenCalled()
  expect(input.value).toBe(final)
  await close()
  const reopened = await mount(2)
  expect(reopened).not.toBe(input)
  expect(reopened.value).toBe(final)
  const versions = await lifecycle.versionHistoryAction(pageId)
  if (!versions.ok) throw Error('Version history unavailable')
  expect(versions.currentDraftVersion).toBe(2)
  expect(versions.versions.map((v) => v.version)).toEqual([2, 1])
  expect(await lifecycle.versionDiffAction(pageId, 1, 2, 'en', 'en')).toMatchObject({
    ok: true,
    diff: {
      changedBlocks: ['banner'],
      addedBlocks: [],
      removedBlocks: [],
      rootChanged: false,
      summaryLines: [expect.stringContaining('(banner) fields: headline')],
    },
  })
  await close()
  await db.asTenant({ ...owner, actor: 'MEMBER', readOnly: true }, async (tx) => {
    const rows = await tx.query(
      `SELECT version, author_id, data->'locales'->'en'->'content'->0->'props'->>'headline' AS heading
       FROM page_version WHERE tenant_id=$1 AND page_id=$2 ORDER BY version`,
      [owner.tenantId, pageId],
    )
    expect(rows.rows).toEqual([
      { version: 1, author_id: owner.userId, heading: initial },
      { version: 2, author_id: owner.userId, heading: final },
    ])
    expect((await tx.query('SELECT id FROM site_release WHERE tenant_id=$1', [owner.tenantId])).rows).toEqual([])
  })
  expect(save).toHaveBeenCalledTimes(1)
  expect(external).not.toHaveBeenCalled()
}, 30_000)
