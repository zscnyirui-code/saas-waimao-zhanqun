// Page items #7 (alt text saves, stored images show) and #8 /assets (library reads stored assets).
// Real route handlers, migrations, disk object storage and `admin` database entry; only the session is chosen by the test.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const who = vi.hoisted(() => ({ session: null as { tenantId: string; userId: string } | null, getDb: vi.fn() }))
vi.mock('@/server/db', () => ({ getDb: who.getDb }))
vi.mock('@/server/session', () => ({ currentSession: async () => who.session }))

import { GET as altText } from '@/app/api/merchant/assets/[assetId]/alt/[locale]/route'
import { GET as content } from '@/app/api/merchant/assets/[assetId]/content/route'
import { PUT as saveAlt } from '@/app/api/merchant/assets/[assetId]/route'
import { GET as catalog, PATCH as move, POST as startFolderUpload } from '@/app/api/merchant/assets/route'
import { PUT as putBytes } from '@/app/api/merchant/assets/uploads/route'
import { normalizeDirectCatalogAsset } from '@/app/assets/direct-upload/asset-direct-upload-model'
import { listLibraryAssets } from '@/server/merchant-assets'
import { getDefaultStorefrontPublishBundle } from '@/server/merchant-site-compile'

const ORIGIN = 'https://admin.neutral-host.test'
const BYTES = Buffer.from('stored image bytes')

describe('#7 / #8 stored assets', () => {
  let tdb: TestDb
  let root = ''
  let assetId = ''
  const people = {} as Record<'owner' | 'viewer' | 'other', { tenantId: string; userId: string }>
  const platform = <T>(sql: string, args: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T>(sql, args)).rows
    })
  const patch = (body: unknown) =>
    saveAlt(
      new Request(`${ORIGIN}/api/merchant/assets/${assetId}`, {
        method: 'PUT',
        headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-asset-alt-save': 'en' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ assetId }) },
    )

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'assets-'))
    vi.stubEnv('DATABASE_URL', 'postgres://configured')
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    who.getDb.mockResolvedValue(createEntryDb(tdb.appDriver, 'admin'))
    const tenant = async (slug: string) =>
      (
        await platform<{ id: string }>(
          `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
           VALUES ($1,'Co','甲','MY','lighting','1.0','ACTIVE') RETURNING id`,
          [slug],
        )
      )[0]?.id as string
    const member = async (tenantId: string, name: string, role: string) => {
      const userId = (
        await platform<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1,$2) RETURNING id', [`${name}@example.test`, name])
      )[0]?.id as string
      await platform(`INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1,$2,$3,'ACTIVE')`, [tenantId, userId, role])
      return { tenantId, userId }
    }
    const a = await tenant('acme')
    people.owner = await member(a, 'olive', 'OWNER')
    people.viewer = await member(a, 'vic', 'VIEWER')
    people.other = await member(await tenant('other-co'), 'bo', 'OWNER')
    // 按直传接口的存法放一张图：对象存储加一条素材记录
    const key = `assets/${a}/lamp.png`
    await getDefaultStorefrontPublishBundle()?.storage.putObject({ tenantId: a, path: key, body: BYTES, contentType: 'image/png' })
    const [row] = await platform<{ id: string }>(
      `INSERT INTO asset (tenant_id, kind, origin, storage_key, mime_type, size_bytes, sha256, tags)
       VALUES ($1,'IMAGE','UPLOADED',$2,'image/png',$3,repeat('a',64),ARRAY['factory']) RETURNING id`,
      [a, key, BYTES.byteLength],
    )
    assetId = row?.id as string
  }, 120_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
    await tdb?.close()
  })

  it('lists the stored image with a thumbnail address that serves it, only for its own workspace', async () => {
    const db = createEntryDb(tdb.appDriver, 'admin')
    who.session = people.owner
    const [asset] = await listLibraryAssets(db, people.owner)
    expect(asset).toMatchObject({ fileName: 'lamp.png', group: 'factory' })
    expect(asset?.folderName).toBeNull()
    await platform(`UPDATE asset SET tags = tags || 'folder:Expo 2026'::text WHERE id = $1`, [assetId])
    expect((await listLibraryAssets(db, people.owner))[0]?.folderName).toBe('Expo 2026')
    const shown = normalizeDirectCatalogAsset({ id: assetId, fileName: 'lamp.png', mimeType: 'image/png', sizeBytes: 18 })
    expect(shown?.thumbnailUrl).toBe(asset?.thumbnailUrl)
    const bare = assetId.replaceAll('-', '')
    const served = await content(new Request(`${ORIGIN}${asset?.thumbnailUrl}`), { params: Promise.resolve({ assetId: bare }) })
    expect(Buffer.from(await served.arrayBuffer())).toEqual(BYTES)
    who.session = people.other
    expect(await listLibraryAssets(db, people.other)).toEqual([])
    expect((await content(new Request(ORIGIN), { params: Promise.resolve({ assetId: bare }) })).status).toBe(404)
  })

  it('saves alt text that reads back, refused for viewers and other workspaces', async () => {
    const at = { params: Promise.resolve({ assetId, locale: 'en' }) }
    who.session = people.owner
    expect((await patch({ alt: 'LED lamp on a bench' })).status).toBe(200)
    expect(await (await altText(new Request(`${ORIGIN}/api/alt`), at)).json()).toEqual({ alt: 'LED lamp on a bench' })
    who.session = people.viewer
    expect((await patch({ alt: 'changed' })).status).toBe(403)
    who.session = people.other
    expect((await patch({ alt: 'mine' })).status).toBe(404)
  })

  it('#9 the folder page stores a file with its folder and source badge, and a move survives a reload', async () => {
    const send = (method: string, body: unknown) =>
      new Request(`${ORIGIN}/api/merchant/assets`, {
        method,
        headers: { origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const stored = async () =>
      ((await (await catalog()).json()) as { items: { fileName: string; folderName: string | null; fingerprint: string }[] }).items.find(
        (item) => item.fileName === 'cert.pdf',
      )
    const pdf = Buffer.from('%PDF-1.4\n')
    who.session = people.owner
    const meta = { fileName: 'cert.pdf', mimeType: 'application/pdf', sizeBytes: pdf.byteLength, folderName: 'Fair', provenanceTag: 'CERT_SCAN' }
    expect((await startFolderUpload(send('POST', { ...meta, mimeType: 'video/mp4', fileName: 'a.mp4' }))).status).toBe(415)
    const { uploadUrl, uploadHeaders } = (await (await startFolderUpload(send('POST', meta))).json()) as {
      uploadUrl: string
      uploadHeaders: Record<string, string>
    }
    const put = new Request(`${ORIGIN}${uploadUrl}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf', ...uploadHeaders, origin: ORIGIN },
      body: new Uint8Array(pdf),
    })
    expect((await putBytes(put)).status).toBe(201)
    const cert = await stored()
    expect(cert).toMatchObject({ folderName: 'Fair', provenanceTag: 'CERT_SCAN' })
    expect((await move(send('PATCH', { fingerprint: cert?.fingerprint, folderName: 'Archive' }))).status).toBe(200)
    expect((await stored())?.folderName).toBe('Archive')
    who.session = people.viewer
    expect((await startFolderUpload(send('POST', meta))).status).toBe(403)
    who.session = people.other
    expect((await move(send('PATCH', { fingerprint: cert?.fingerprint, folderName: 'Mine' }))).status).toBe(404)
  })
})
