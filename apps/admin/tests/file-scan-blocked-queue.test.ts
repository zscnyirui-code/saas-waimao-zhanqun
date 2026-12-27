// B1-03: one slow or hanging file must not keep the files of other workspaces from being scanned. Real migrations (PGlite),
// the worker database entry, files stored by the real upload code. The scanner is a FAKE object; no virus engine runs here.
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as zlib from 'node:zlib'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileScanner, FileScanResult } from '../../../packages/adapters/src/file-scan-clamd.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('@/server/db', () => ({ getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: vi.fn(), requireSession: vi.fn() }))
// the real zlib, only watched: the scan step must not unpack anything
vi.mock('node:zlib', async (original) => {
  const real = await original<typeof import('node:zlib')>()
  return { ...real, inflateRawSync: vi.fn(real.inflateRawSync), inflateSync: vi.fn(real.inflateSync) }
})

import { storeUpload } from '@/server/asset-upload'
import { scanPendingUploads } from '@/server/file-scan'
import { writeStorefrontObjectToDisk } from '@/server/merchant-site-compile'

const T0 = new Date('2026-12-25T08:00:00Z')
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const png = (label: string) =>
  new Uint8Array(Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex'), Buffer.alloc(16), Buffer.from(label, 'latin1')]))

/** A zip with deflated entries, as Excel writes them. */
function zip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = zlib.deflateRawSync(Buffer.from(content))
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(8, 8)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(content.length, 22)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(content.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(head, Buffer.from(name), data)
    central.push(entry, Buffer.from(name))
    offset += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, ...central, end]))
}
const workbook = (sheet: string) => ({
  '[Content_Types].xml': '<Types/>',
  'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': sheet,
})

type Who = { tenantId: string; userId: string }

describe('B1-03 one bad file and the files behind it', () => {
  let tdb: TestDb
  let root = ''
  let admin: ReturnType<typeof createEntryDb>
  let worker: ReturnType<typeof createEntryDb>
  let acme: Who
  let bolt: Who

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(query, params)).rows
    })
  const status = async (name: string) =>
    (await sql<{ scan_status: string }>('SELECT scan_status FROM source_file WHERE file_name = $1', [name]))[0]?.scan_status
  const upload = async (who: Who, fileName: string, body: Uint8Array) =>
    expect(
      await storeUpload(
        admin,
        who as never,
        root,
        { fileName, mimeType: 'image/png', sizeBytes: body.byteLength, group: 'product', originKind: 'uploaded' },
        body,
      ),
    ).toEqual({ duplicate: false })
  /** a workbook, stored the way the onboarding upload stores it */
  const uploadWorkbook = async (who: Who, fileName: string, body: Uint8Array) => {
    const key = `intake/${who.tenantId}/${sha(body)}.xlsx`
    const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    await writeStorefrontObjectToDisk(root, { tenantId: who.tenantId, path: key, body, contentType: mime })
    await admin.asTenant({ ...who, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
         VALUES (app_tenant_id(), 'SPREADSHEET', $1, $2, $3, $4, $5, app_user_id())`,
        [fileName, mime, body.byteLength, sha(body), key],
      ),
    )
  }
  /** everything stored so far was uploaded a day before what comes next */
  const olderThanTheRest = () => sql("UPDATE source_file SET created_at = created_at - interval '1 day'")
  const clean: FileScanner = { scan: async () => ({ status: 'clean' }) }

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'file-scan-queue-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    admin = createEntryDb(tdb.appDriver, 'admin')
    worker = createEntryDb(tdb.appDriver, 'worker')
    const workspace = async (slug: string): Promise<Who> => {
      const [t] = await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', 'ACTIVE') RETURNING id`,
        [slug],
      )
      const [u] = await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
      return { tenantId: String(t?.id), userId: String(u?.id) }
    }
    acme = await workspace('acme')
    bolt = await workspace('bolt')
  }, 120_000)

  beforeEach(async () => {
    await sql('DELETE FROM asset')
    await sql('DELETE FROM source_file')
    vi.mocked(zlib.inflateRawSync).mockClear()
    vi.mocked(zlib.inflateSync).mockClear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('looks only at the names inside a workbook, so an odd small one does not use up the run', async () => {
    // a few kilobytes on disk; reading its rows takes many seconds
    const odd = zip(workbook(`<worksheet><sheetData>${'<row>'.repeat(90_000)}</sheetData></worksheet>`))
    expect(odd.byteLength).toBeLessThan(3000)
    await uploadWorkbook(acme, 'odd.xlsx', odd)
    await olderThanTheRest()
    await upload(bolt, 'panel.png', png('behind the odd workbook'))

    const counts = await scanPendingUploads(worker, { scanner: clean, storageRoot: root, now: T0, maxRunMs: 3000 })
    expect(await status('panel.png')).toBe('CLEAN')
    expect(await status('odd.xlsx')).toBe('CLEAN')
    expect(counts).toMatchObject({ clean: 2, unsupported: 0 })
    expect(zlib.inflateRawSync).not.toHaveBeenCalled()
    expect(zlib.inflateSync).not.toHaveBeenCalled()
  }, 90_000)

  it('still finds macros by name, and does not pass a zip that is no workbook', async () => {
    await uploadWorkbook(acme, 'macro.xlsx', zip({ ...workbook('<worksheet/>'), 'xl/vbaProject.bin': 'macro' }))
    await uploadWorkbook(bolt, 'no-workbook.xlsx', zip({ 'readme.txt': 'just a zip' }))
    expect(await scanPendingUploads(worker, { scanner: clean, storageRoot: root, now: T0 })).toMatchObject({ clean: 0, rejected: 1, unsupported: 1 })
    expect(await sql("SELECT scan_status, scan_reason FROM source_file WHERE file_name = 'macro.xlsx'")).toEqual([
      { scan_status: 'REJECTED', scan_reason: 'the spreadsheet contains macros' },
    ])
    expect(await status('no-workbook.xlsx')).toBe('PENDING')
  })

  it('goes on to the next workspace in the same run when files of one workspace never get an answer', async () => {
    const hanging = [png('hangs 1'), png('hangs 2'), png('hangs 3')]
    for (const [i, body] of hanging.entries()) await upload(acme, `hangs-${i}.png`, body)
    await olderThanTheRest()
    await upload(bolt, 'panel.png', png('behind the hanging files'))
    const never = new Set(hanging.map(sha))
    const scanner: FileScanner = {
      scan: (bytes) => (never.has(sha(bytes)) ? new Promise<FileScanResult>(() => {}) : Promise.resolve({ status: 'clean' })),
    }

    // the run has its normal limits; only its clock is moved on, and only while it waits for an answer (a timer is set)
    const realTimeout = setTimeout
    const pause = () => new Promise<void>((r) => realTimeout(r, 10))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let ended = false
    const running = scanPendingUploads(worker, { scanner, storageRoot: root, now: T0 }).finally(() => {
      ended = true
    })
    for (let turn = 0; !ended && turn < 2000; turn += 1) {
      await pause()
      if (vi.getTimerCount() > 0) await vi.advanceTimersByTimeAsync(1000)
    }
    vi.useRealTimers()
    expect(ended).toBe(true)
    expect(await running).toMatchObject({ clean: 1, rejected: 0 })
    expect(await status('panel.png')).toBe('CLEAN')
    for (const i of [0, 1, 2]) expect(await status(`hangs-${i}.png`)).toBe('PENDING')
  })

  it('reaches the files behind one that kills every run, and tries that one again too', async () => {
    const poison = png('kills the run')
    await upload(acme, 'poison.png', poison)
    await olderThanTheRest()
    for (const i of [0, 1, 2]) await upload(bolt, `panel-${i}.png`, png(`behind the killer ${i}`))

    let poisonTries = 0
    /** One run whose process dies as soon as the poison file is scanned: from then on it neither scans nor writes. */
    const killedRun = async (now: Date) => {
      let dead = false
      let die: () => void = () => {}
      const death = new Promise<void>((r) => {
        die = r
      })
      const forever = new Promise<never>(() => {})
      const db = { ...worker, asSystem: ((ctx, work) => (dead ? forever : worker.asSystem(ctx, work))) as typeof worker.asSystem }
      const scanner: FileScanner = {
        scan: (bytes) => {
          if (dead) return forever
          if (sha(bytes) !== sha(poison)) return Promise.resolve({ status: 'clean' })
          poisonTries += 1
          dead = true
          die()
          return forever
        },
      }
      await Promise.race([death, scanPendingUploads(db, { scanner, storageRoot: root, now, maxRunMs: 2000 })])
    }

    // two hours apart, so that every pause between two tries is over
    for (let i = 0; i < 6; i += 1) await killedRun(at(i * 120))
    for (const i of [0, 1, 2]) expect(await status(`panel-${i}.png`), `panel-${i}.png`).toBe('CLEAN')
    expect(await status('poison.png')).toBe('PENDING')
    expect(poisonTries).toBeGreaterThan(1)

    // once the cause is gone the file passes like any other
    expect(await scanPendingUploads(worker, { scanner: clean, storageRoot: root, now: at(24 * 60) })).toMatchObject({ clean: 1 })
    expect(await status('poison.png')).toBe('CLEAN')
  })
})
