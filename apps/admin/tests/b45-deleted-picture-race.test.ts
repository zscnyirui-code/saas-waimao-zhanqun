// Delete against a page draft save that names the same picture, both orders, with a second workspace working meanwhile.
// Needs a real PostgreSQL: the in-process database runs one transaction at a time.
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb, testEngine } from '../../../packages/db/src/testing'

/** A transaction stops here, holding its locks, until the test lets it go. */
const gate = vi.hoisted(() => {
  const waiting = new Map<string, { reached: () => void; release: Promise<void> }>()
  return {
    async pass(point: string) {
      const stop = waiting.get(point)
      if (!stop) return
      waiting.delete(point)
      stop.reached()
      await stop.release
    },
    at(point: string) {
      let reached = () => {}
      let release = () => {}
      const arrived = new Promise<void>((done) => {
        reached = done
      })
      waiting.set(point, {
        reached,
        release: new Promise<void>((done) => {
          release = done
        }),
      })
      return { arrived, release: () => release() }
    },
  }
})
vi.mock('@/server/asset-uses', async (original) => {
  const real = await original<typeof import('@/server/asset-uses')>()
  return {
    ...real,
    // only calls that name something: a save that adds no picture does not stop
    namesDeletedPicture: async (...args: Parameters<typeof real.namesDeletedPicture>) => {
      const result = await real.namesDeletedPicture(...args)
      if (args[2].length > 0) await gate.pass(`save:${args[1]}`)
      return result
    },
    findAssetUses: async (...args: Parameters<typeof real.findAssetUses>) => {
      const result = await real.findAssetUses(...args)
      await gate.pass(`delete:${args[1].assets[0]?.id}`)
      return result
    },
  }
})

import { storeUpload } from '@/server/asset-upload'
import { AssetInUse } from '@/server/asset-uses'
import { deleteLibraryAsset } from '@/server/library-delete'
import { createHomeDraft, loadHomeDraft, saveDraft } from '@/server/pages'

interface Workspace {
  readonly session: { tenantId: string; userId: string }
  readonly editor: { tenantId: string; userId: string }
}

let tdb: TestDb
let root = ''
let seed = 0
let A: Workspace
let B: Workspace
const db = () => createEntryDb(tdb.appDriver, 'admin')
const platform = <T = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  tdb.admin.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE app_platform')
    return (await tx.query<T>(sql, params)).rows
  })

const home = (assetId?: string) => ({
  root: { props: { title: 'Cedar Lighting', description: 'Commercial luminaires.' } },
  content: [
    {
      type: 'Hero',
      props: { id: 'hero', _v: 1, headline: 'Cedar', media: assetId ? { kind: 'image', image: { assetId, alt: 'Lamp' } } : { kind: 'none' }, align: 'start' },
    },
    {
      type: 'InquiryForm',
      props: { id: 'inquiry', _v: 1, title: 'Ask', extraFields: ['company'], submitLabel: 'Send', consentText: 'Used to reply.', successMessage: 'Thanks.' },
    },
  ],
})

async function workspace(slug: string): Promise<Workspace> {
  const [tenantId, userId, editorId, siteId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()]
  await platform(
    `INSERT INTO tenant(id, slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
     VALUES ($1, $2, $2, $2, 'MY', 'lighting', '1.0', 'ACTIVE')`,
    [tenantId, slug],
  )
  for (const [user, role] of [
    [userId, 'OWNER'],
    [editorId, 'EDITOR'],
  ]) {
    await platform('INSERT INTO user_account(id, email, display_name) VALUES ($1, $2, $2)', [user, `${role}@${slug}.test`])
    await platform("INSERT INTO membership(tenant_id, user_id, role, status) VALUES ($1, $2, $3, 'ACTIVE')", [tenantId, user, role])
  }
  await platform("INSERT INTO site(id, tenant_id, default_locale, locales) VALUES ($1, $2, 'en', ARRAY['en']::text[])", [siteId, tenantId])
  const session = { tenantId, userId }
  await createHomeDraft(db(), session, siteId, 'en', home())
  return { session, editor: { tenantId, userId: editorId } }
}

async function picture(w: Workspace): Promise<string> {
  const bytes = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16, ++seed)])
  await storeUpload(
    db(),
    w.session as never,
    root,
    { fileName: `p${seed}.png`, mimeType: 'image/png', sizeBytes: bytes.byteLength, group: 'product', originKind: 'uploaded' },
    bytes,
  )
  const rows = await platform<{ id: string }>('SELECT id FROM asset WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1', [w.session.tenantId])
  return String(rows[0]?.id)
}

async function place(w: Workspace, assetId: string) {
  const cur = await loadHomeDraft(db(), w.editor, 'en')
  if (cur.status !== 'ok') throw new Error('no home draft')
  return saveDraft(db(), w.editor, {
    pageId: cur.pageId,
    locale: 'en',
    baseVersion: cur.draftVersion,
    data: home(assetId),
    requiredBlockIds: [],
    uiLocale: 'en',
  })
}
const drop = (w: Workspace, assetId: string) =>
  deleteLibraryAsset(db(), w.session as never, assetId).then(
    () => 'deleted' as const,
    (error: unknown) => {
      if (error instanceof AssetInUse) return error.uses.map((use) => use.kind).join()
      throw error
    },
  )
const settled = async (work: Promise<unknown>) => Promise.race([work.then(() => true), new Promise<boolean>((done) => setTimeout(done, 700, false))])
/** the second workspace places its own picture and deletes another one while the first is in the middle of something */
async function otherWorkspaceWorks() {
  const [used, spare] = [await picture(B), await picture(B)]
  const work = Promise.all([place(B, used), drop(B, spare)])
  expect(await settled(work)).toBe(true)
  expect(await work).toMatchObject([{ ok: true }, 'deleted'])
}

describe.runIf(testEngine() === 'real')('delete against a draft save', () => {
  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'picture-race-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    A = await workspace('race-a')
    B = await workspace('race-b')
  }, 180_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('delete first: the save waits and then answers that the picture was deleted', async () => {
    const assetId = await picture(A)
    const stop = gate.at(`delete:${assetId}`)
    const deleting = drop(A, assetId)
    await stop.arrived
    const saving = place(A, assetId)
    expect(await settled(saving)).toBe(false)
    await otherWorkspaceWorks()
    stop.release()
    expect(await deleting).toBe('deleted')
    expect(await saving).toEqual({ ok: false, issues: ['This picture was deleted. Choose another picture, then save.'] })
  })

  it('save first: the delete waits and is then refused with the page', async () => {
    const assetId = await picture(A)
    const stop = gate.at(`save:${A.session.tenantId}`)
    const saving = place(A, assetId)
    await stop.arrived
    const deleting = drop(A, assetId)
    expect(await settled(deleting)).toBe(false)
    await otherWorkspaceWorks()
    stop.release()
    expect(await saving).toMatchObject({ ok: true })
    expect(await deleting).toBe('page_draft')
  })

  it('a save held open in one workspace holds no delete elsewhere, and only its own picture at home', async () => {
    const [placed, unrelated] = [await picture(A), await picture(A)]
    const stop = gate.at(`save:${A.session.tenantId}`)
    const saving = place(A, placed)
    await stop.arrived
    const work = drop(A, unrelated)
    expect(await settled(work)).toBe(true)
    expect(await work).toBe('deleted')
    await otherWorkspaceWorks()
    stop.release()
    expect(await saving).toMatchObject({ ok: true })
  })

  it('entry 876: both pressed at once, ten times', async () => {
    for (let round = 0; round < 10; round++) {
      const assetId = await picture(A)
      const [saved, deleted] = await Promise.all([place(A, assetId), drop(A, assetId)])
      // never both: a delete that won leaves the save refused, a save that won leaves the delete refused
      if (deleted === 'deleted') expect(saved).toMatchObject({ ok: false })
      else expect([saved.ok, deleted]).toEqual([true, 'page_draft'])
    }
  }, 60_000)
})
