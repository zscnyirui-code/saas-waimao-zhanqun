// B1-03 background scan step: stored uploads with scan_status PENDING of every workspace are read, checked against their
// row, scanned and written as CLEAN or REJECTED. Real migrations (PGlite), the worker database entry, files on disk stored by
// the real upload code. The scanner is a FAKE object that answers what each test tells it to; no virus engine runs here.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileScanner, FileScanResult } from '../../../packages/adapters/src/file-scan-clamd.ts'
import { createEntryDb } from '../../../packages/db/src/connect.ts'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

vi.mock('@/server/db', () => ({ getDb: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: vi.fn(), requireSession: vi.fn() }))

import { storeUpload } from '@/server/asset-upload'
import { MAX_RUN_MS, runUploadScan, scanPendingUploads } from '@/server/file-scan'
import { writeStorefrontObjectToDisk } from '@/server/merchant-site-compile'
import { createImportSource } from '@/server/onboarding-sources'

const EICAR = ['X5O!P%@AP[4', '\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-', 'ANTIVIRUS-TEST-', 'FILE!$H+H*'].join('')
const T0 = new Date('2026-12-25T08:00:00Z')
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)
const HOUR = 60
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const png = (label: string) => {
  const head = Buffer.from('89504e470d0a1a0a0000000d494844520000001000000010', 'hex')
  return new Uint8Array(Buffer.concat([head, Buffer.alloc(16), Buffer.from(label, 'latin1')]))
}
const text = (value: string) => new Uint8Array(Buffer.from(value, 'latin1'))

/** A stored (uncompressed) zip: enough for the existing spreadsheet reader. */
function zip(files: Record<string, string>): Uint8Array {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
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
const WORKBOOK = {
  'xl/workbook.xml': '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData></sheetData></worksheet>',
}
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

type Who = { tenantId: string; userId: string }
type Row = Record<string, unknown> & { id: string; scan_status: string; scan_reason: string | null }

/** FAKE scanner: "clean" unless the bytes hold the test string or `answer` says otherwise. Records what it was given. */
function fakeScanner(answer?: (bytes: Uint8Array, call: number) => FileScanResult | undefined | Promise<FileScanResult | undefined>) {
  const seen: string[] = []
  const scanner: FileScanner = {
    async scan(bytes) {
      seen.push(sha(bytes))
      const own = await answer?.(bytes, seen.length)
      if (own) return own
      return Buffer.from(bytes).includes(EICAR, 0, 'latin1') ? { status: 'infected', signature: 'Eicar-Test-Signature' } : { status: 'clean' }
    },
  }
  return { scanner, seen, count: (bytes: Uint8Array) => seen.filter((s) => s === sha(bytes)).length }
}

describe('B1-03 scan step', () => {
  let tdb: TestDb
  let root = ''
  let admin: ReturnType<typeof createEntryDb>
  let worker: ReturnType<typeof createEntryDb>
  let acme: Who
  let bolt: Who

  const sql = <T = Row>(query: string, params: unknown[] = []) =>
    tdb.admin.transaction(async (tx) => {
      await tx.query('SET LOCAL ROLE app_platform')
      return (await tx.query<T & Record<string, unknown>>(query, params)).rows
    })
  const run = (scanner: FileScanner, now = T0, batchSize = 50) => scanPendingUploads(worker, { scanner, storageRoot: root, now, batchSize })
  const file = async (who: Who, name: string) =>
    (await sql('SELECT * FROM source_file WHERE tenant_id = $1 AND file_name = $2', [who.tenantId, name]))[0] as Row
  const state = async (who: Who, name: string) => {
    const row = await file(who, name)
    return { status: row.scan_status, reason: row.scan_reason }
  }
  const PENDING = { status: 'PENDING', reason: null }
  const CLEAN = { status: 'CLEAN', reason: null }
  const diskPath = (key: unknown) => path.join(root, 'objects', String(key))

  /** a photo or PDF through the real library upload */
  const upload = async (who: Who, fileName: string, body: Uint8Array) => {
    const mimeType = fileName.endsWith('.pdf') ? 'application/pdf' : 'image/png'
    const stored = await storeUpload(
      admin,
      who as never,
      root,
      { fileName, mimeType, sizeBytes: body.byteLength, group: 'product', originKind: 'uploaded' },
      body,
    )
    expect(stored).toEqual({ duplicate: false })
  }
  /** a file of a kind the library upload does not take, stored the way the onboarding upload stores it */
  const intake = async (who: Who, fileName: string, kind: string, mimeType: string, body: Uint8Array, key?: string) => {
    const storageKey = key ?? `intake/${who.tenantId}/${sha(body)}.${fileName.split('.').pop()}`
    if (!key) await writeStorefrontObjectToDisk(root, { tenantId: who.tenantId, path: storageKey, body, contentType: mimeType })
    await admin.asTenant({ ...who, actor: 'MEMBER' }, (tx) =>
      tx.query(
        `INSERT INTO source_file (tenant_id, kind, file_name, mime_type, size_bytes, sha256, storage_key, uploaded_by)
         VALUES (app_tenant_id(), $1, $2, $3, $4, $5, $6, app_user_id())`,
        [kind, fileName, mimeType, body.byteLength, sha(body), storageKey],
      ),
    )
  }

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'file-scan-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    admin = createEntryDb(tdb.appDriver, 'admin')
    worker = createEntryDb(tdb.appDriver, 'worker')
    const workspace = async (slug: string, status: string): Promise<Who> => {
      const [t] = await sql(
        `INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status)
         VALUES ($1, $1, $1, 'MY', 'lighting', '1.0', $2) RETURNING id`,
        [slug, status],
      )
      const [u] = await sql('INSERT INTO user_account (email, display_name) VALUES ($1, $1) RETURNING id', [`owner@${slug}.test`])
      await sql("INSERT INTO membership (tenant_id, user_id, role, status) VALUES ($1, $2, 'OWNER', 'ACTIVE')", [t?.id, u?.id])
      return { tenantId: String(t?.id), userId: String(u?.id) }
    }
    acme = await workspace('acme', 'ACTIVE')
    bolt = await workspace('bolt', 'ONBOARDING')
  }, 120_000)

  beforeEach(async () => {
    await sql('DELETE FROM asset')
    await sql('DELETE FROM source_file')
  })
  afterAll(async () => {
    vi.unstubAllEnvs()
    await tdb?.close()
    rmSync(root, { recursive: true, force: true })
  })

  it('scans the waiting photos of all workspaces, keeps every other column, and does not scan a finished file again', async () => {
    await upload(acme, 'lamp.png', png('acme lamp'))
    await upload(acme, 'virus.png', png(`acme ${EICAR}`))
    await upload(bolt, 'panel.png', png('bolt panel'))
    const before = await sql('SELECT * FROM source_file ORDER BY id')
    const assets = await sql('SELECT * FROM asset ORDER BY id')
    const fake = fakeScanner()

    expect(await run(fake.scanner)).toMatchObject({ configured: true, clean: 2, rejected: 1, scannerErrors: 0, missing: 0, mismatched: 0, unsupported: 0 })
    expect(await state(acme, 'lamp.png')).toEqual(CLEAN)
    expect(await state(bolt, 'panel.png')).toEqual(CLEAN)
    const refused = await state(acme, 'virus.png')
    expect(refused).toEqual({ status: 'REJECTED', reason: 'virus found: Eicar-Test-Signature' })

    const after = await sql('SELECT * FROM source_file ORDER BY id')
    // columns the step may add for its own queue (scan_…) are its business; everything the upload wrote stays
    const own = (key: string) => key.startsWith('scan_') || key === 'updated_at'
    const kept = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([key]) => !own(key)))
    expect(after.map(kept)).toEqual(before.map(kept))
    expect(await sql('SELECT * FROM asset ORDER BY id')).toEqual(assets)

    expect(await run(fake.scanner, at(48 * HOUR))).toMatchObject({ clean: 0, rejected: 0 })
    expect(fake.seen).toHaveLength(3)
  })

  it('writes nothing without a scanner and scans at once when one is there', async () => {
    await upload(acme, 'lamp.png', png('no scanner'))
    const none = fakeScanner(() => ({ status: 'not_configured' }))
    expect(await run(none.scanner)).toMatchObject({ configured: false, clean: 0, rejected: 0 })
    expect(await state(acme, 'lamp.png')).toEqual(PENDING)
    const fake = fakeScanner()
    expect(await run(fake.scanner)).toMatchObject({ configured: true, clean: 1 })
    expect(await state(acme, 'lamp.png')).toEqual(CLEAN)
  })

  it.each<[string, () => FileScanResult]>([
    ['down', () => ({ status: 'error', reason: 'unavailable' })],
    ['too slow', () => ({ status: 'error', reason: 'timeout' })],
    ['answering nonsense', () => ({ status: 'error', reason: 'bad_reply' })],
    ['misconfigured', () => ({ status: 'error', reason: 'misconfigured' })],
    [
      'crashing',
      () => {
        throw new Error('fake scanner crash')
      },
    ],
  ])('leaves the file waiting when the scanner is %s, tries once per run, not again at once, and again an hour later', async (_name, broken) => {
    const photo = png(`retry ${_name}`)
    await upload(acme, 'lamp.png', photo)
    let up = false
    const fake = fakeScanner(() => (up ? undefined : broken()))
    expect(await run(fake.scanner)).toMatchObject({ clean: 0, rejected: 0, scannerErrors: 1 })
    expect(await state(acme, 'lamp.png')).toEqual(PENDING)
    expect(fake.count(photo)).toBe(1)
    await run(fake.scanner)
    expect(fake.count(photo)).toBe(1)
    up = true
    expect(await run(fake.scanner, at(HOUR))).toMatchObject({ clean: 1 })
    expect(await state(acme, 'lamp.png')).toEqual(CLEAN)
  })

  it('does not let files that never finish keep back a newer file of another workspace', async () => {
    const stuck: Uint8Array[] = []
    for (let i = 0; i < 4; i += 1) {
      stuck.push(png(`stuck ${i}`))
      await upload(acme, `stuck-${i}.png`, stuck[i] as Uint8Array)
      await intake(acme, `doc-${i}.zip`, 'ARCHIVE', 'application/zip', zip({ 'a.txt': String(i) }))
      await upload(acme, `gone-${i}.png`, png(`gone ${i}`))
      rmSync(diskPath((await file(acme, `gone-${i}.png`)).storage_key))
    }
    await sql("UPDATE source_file SET created_at = created_at - interval '1 day'")
    await upload(bolt, 'panel.png', png('waits its turn'))
    const poison = new Set(stuck.map(sha))
    const fake = fakeScanner((bytes) => (poison.has(sha(bytes)) ? { status: 'error', reason: 'timeout' } : undefined))
    // 13 files, 2 per batch: the queue is through after 7 runs even though each run is late enough to retry the stuck ones
    for (let i = 0; i < 7; i += 1) await run(fake.scanner, at(i * 3 * HOUR), 2)
    expect(await state(bolt, 'panel.png')).toEqual(CLEAN)
    expect(await state(acme, 'stuck-0.png')).toEqual(PENDING)
    expect(await state(acme, 'gone-0.png')).toEqual(PENDING)
  })

  it('counts missing bytes and bytes that no longer match the row, and never scans or passes them', async () => {
    await upload(acme, 'gone.png', png('gone'))
    rmSync(diskPath((await file(acme, 'gone.png')).storage_key))
    await upload(acme, 'swapped.png', png('as uploaded'))
    writeFileSync(diskPath((await file(acme, 'swapped.png')).storage_key), png('something!!'))
    await upload(acme, 'longer.png', png('longer'))
    await sql("UPDATE source_file SET size_bytes = size_bytes + 1 WHERE file_name = 'longer.png'")
    const fake = fakeScanner()
    expect(await run(fake.scanner)).toMatchObject({ clean: 0, rejected: 0, missing: 1, mismatched: 2 })
    expect(fake.seen).toEqual([])
    for (const name of ['gone.png', 'swapped.png', 'longer.png']) expect(await state(acme, name), name).toEqual(PENDING)
  })

  it("does not read another workspace's file or a file outside the storage", async () => {
    const photo = png('belongs to acme')
    await upload(acme, 'lamp.png', photo)
    // same content and hash, but the row of bolt points at the object of acme
    await intake(bolt, 'borrowed.png', 'IMAGE', 'image/png', photo, String((await file(acme, 'lamp.png')).storage_key))
    const outside = png('outside')
    writeFileSync(path.join(root, 'outside.png'), outside)
    const meta = { key: 'outside.png', tenantId: bolt.tenantId, sizeBytes: outside.byteLength, sha256: sha(outside), contentType: 'image/png' }
    writeFileSync(path.join(root, 'outside.png.__meta__.json'), JSON.stringify(meta))
    await intake(bolt, 'outside.png', 'IMAGE', 'image/png', outside, '../outside.png')
    const fake = fakeScanner()
    expect(await run(fake.scanner)).toMatchObject({ clean: 1, missing: 2 })
    expect(await state(acme, 'lamp.png')).toEqual(CLEAN)
    expect(await state(bolt, 'borrowed.png')).toEqual(PENDING)
    expect(await state(bolt, 'outside.png')).toEqual(PENDING)
    expect(fake.count(outside)).toBe(0)
  })

  it('passes a real PDF and a workbook without macros, and keeps every type it can not check fully waiting', async () => {
    const checked: [string, string, string, Uint8Array][] = [
      ['catalog.pdf', 'PDF', 'application/pdf', text('%PDF-1.4\nclean')],
      ['prices.xlsx', 'SPREADSHEET', XLSX_MIME, zip(WORKBOOK)],
    ]
    const unchecked: [string, string, string, Uint8Array][] = [
      ['damaged.xlsx', 'SPREADSHEET', XLSX_MIME, text('PK\x03\x04 the directory is missing')],
      ['old.xls', 'SPREADSHEET', 'application/vnd.ms-excel', text('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1 old sheet')],
      ['old.doc', 'DOCUMENT', 'application/msword', text('\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1 old letter')],
      ['letter.docx', 'DOCUMENT', 'application/octet-stream', zip({ '[Content_Types].xml': '<t/>', 'word/document.xml': '<w/>' })],
      ['photos.zip', 'ARCHIVE', 'application/zip', zip({ 'a.txt': 'a' })],
      ['export.json', 'OTHER', 'application/json', text('{}')],
    ]
    for (const [name, kind, mime, body] of [...checked, ...unchecked]) await intake(acme, name, kind, mime, body)
    const fake = fakeScanner()
    expect(await run(fake.scanner)).toMatchObject({ clean: 2, rejected: 0, unsupported: unchecked.length })
    for (const [name] of checked) expect(await state(acme, name), name).toEqual(CLEAN)
    for (const [name] of unchecked) expect(await state(acme, name), name).toEqual(PENDING)
    const scans = fake.seen.length
    await run(fake.scanner)
    expect(fake.seen).toHaveLength(scans)
  })

  it('refuses a virus in any type, a workbook with macros and a file that is not what it claims to be', async () => {
    await intake(acme, 'bad.pdf', 'PDF', 'application/pdf', text(`%PDF-1.4\n${EICAR}`))
    await intake(acme, 'bad.docx', 'DOCUMENT', 'application/octet-stream', zip({ '[Content_Types].xml': '<t/>', 'word/document.xml': EICAR }))
    await intake(acme, 'bad.xls', 'SPREADSHEET', 'application/vnd.ms-excel', text(`\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1 ${EICAR}`))
    await intake(acme, 'bad.zip', 'ARCHIVE', 'application/zip', zip({ 'a.txt': EICAR }))
    await intake(acme, 'text.pdf', 'PDF', 'application/pdf', text('no PDF header here'))
    await intake(acme, 'macro.xlsx', 'SPREADSHEET', XLSX_MIME, zip({ ...WORKBOOK, 'xl/vbaProject.bin': 'macro' }))
    await intake(acme, 'page.png', 'IMAGE', 'image/png', text('<html><script>alert(1)</script></html> padded to a fair length'))
    await intake(acme, 'really-png.jpg', 'IMAGE', 'image/jpeg', png('declared as jpeg'))
    expect(await run(fakeScanner().scanner)).toMatchObject({ clean: 0, rejected: 8 })
    for (const name of ['bad.pdf', 'bad.docx', 'bad.xls', 'bad.zip']) {
      expect(await state(acme, name), name).toEqual({ status: 'REJECTED', reason: 'virus found: Eicar-Test-Signature' })
    }
    // the words the existing checks already write
    expect(await state(acme, 'macro.xlsx')).toEqual({ status: 'REJECTED', reason: 'the spreadsheet contains macros' })
    for (const name of ['page.png', 'really-png.jpg', 'text.pdf']) {
      expect(await state(acme, name), name).toEqual({ status: 'REJECTED', reason: 'the content does not match the file extension' })
    }
  })

  it('two runs at once finish and scan each file once', async () => {
    const photos = Array.from({ length: 6 }, (_, i) => png(`parallel ${i}`))
    for (const [i, photo] of photos.entries()) await upload(i % 2 ? acme : bolt, `p${i}.png`, photo)
    const fake = fakeScanner(async () => {
      await new Promise((r) => setTimeout(r, 40))
      return undefined
    })
    const [a, b] = await Promise.all([run(fake.scanner, T0, 6), run(fake.scanner, T0, 6)])
    expect(a.clean + b.clean).toBe(6)
    for (const photo of photos) expect(fake.count(photo)).toBe(1)
    expect(await sql("SELECT id FROM source_file WHERE scan_status = 'CLEAN'")).toHaveLength(6)
  })

  it('holds no transaction and no row lock while the scanner works', async () => {
    await upload(acme, 'lamp.png', png('unlocked'))
    let wrote = false
    const fake = fakeScanner(async () => {
      // PGlite has one connection: this write can only finish when the step has no transaction open
      const write = sql("UPDATE source_file SET category = 'PRODUCT_SCENE' WHERE file_name = 'lamp.png' RETURNING id").then((rows) => {
        wrote = rows.length === 1
      })
      await Promise.race([write, new Promise((r) => setTimeout(r, 3000))])
      expect(wrote).toBe(true)
      return undefined
    })
    expect(await run(fake.scanner)).toMatchObject({ clean: 1, scannerErrors: 0 })
    expect(wrote).toBe(true)
    expect((await file(acme, 'lamp.png')).category).toBe('PRODUCT_SCENE')
  })

  it('does not give the result of the old file to a file that was replaced, deleted or refused during the scan', async () => {
    const old = png('old bytes')
    const next = png(`new bytes ${EICAR}`)
    await upload(acme, 'replaced.png', old)
    await upload(acme, 'deleted.png', png('deleted'))
    await upload(acme, 'refused.png', png('refused'))
    await upload(acme, 'plain.png', png('plain'))
    const nextKey = `assets/${acme.tenantId}/${sha(next)}.png`
    await writeStorefrontObjectToDisk(root, { tenantId: acme.tenantId, path: nextKey, body: next, contentType: 'image/png' })
    const during: Record<string, () => Promise<unknown>> = {
      [sha(old)]: () =>
        sql("UPDATE source_file SET sha256 = $1, size_bytes = $2, storage_key = $3 WHERE file_name = 'replaced.png'", [sha(next), next.byteLength, nextKey]),
      [sha(png('deleted'))]: () => sql("DELETE FROM source_file WHERE file_name = 'deleted.png'"),
      [sha(png('refused'))]: () => sql("UPDATE source_file SET scan_status = 'REJECTED', scan_reason = 'by another check' WHERE file_name = 'refused.png'"),
    }
    const fake = fakeScanner(async (bytes) => {
      await during[sha(bytes)]?.()
      return undefined
    })
    expect(await run(fake.scanner)).toMatchObject({ clean: 1, rejected: 0 })
    expect(await state(acme, 'replaced.png')).toEqual(PENDING)
    expect(await file(acme, 'deleted.png')).toBeUndefined()
    expect(await state(acme, 'refused.png')).toEqual({ status: 'REJECTED', reason: 'by another check' })
    expect(await state(acme, 'plain.png')).toEqual(CLEAN)
    await run(fake.scanner, at(24 * HOUR))
    expect((await state(acme, 'replaced.png')).status).toBe('REJECTED')
  })

  it('picks up a file whose run died, and ignores the late answer of that run', async () => {
    await upload(acme, 'lamp.png', png('abandoned'))
    let answerLate: (result: FileScanResult) => void = () => {}
    let started: () => void = () => {}
    const scanning = new Promise<void>((r) => {
      started = r
    })
    const stuckRun = run({
      scan: () => {
        started()
        return new Promise<FileScanResult>((r) => {
          answerLate = r
        })
      },
    })
    await scanning
    const infected = fakeScanner(() => ({ status: 'infected', signature: 'Found-Later' }))
    await run(infected.scanner, at(24 * HOUR))
    expect(await state(acme, 'lamp.png')).toEqual({ status: 'REJECTED', reason: 'virus found: Found-Later' })
    answerLate({ status: 'clean' })
    expect(await stuckRun).toMatchObject({ clean: 0 })
    expect(await state(acme, 'lamp.png')).toEqual({ status: 'REJECTED', reason: 'virus found: Found-Later' })
  })

  it('picks up files that were waiting long before there was a scanner', async () => {
    await upload(acme, 'old.png', png('uploaded last year'))
    await sql("UPDATE source_file SET created_at = '2025-01-05T00:00:00Z'")
    expect(await run(fakeScanner().scanner)).toMatchObject({ clean: 1 })
  })

  describe('one run ends by itself', () => {
    const limited = (scanner: FileScanner, maxRunMs: number, now = T0) =>
      scanPendingUploads(worker, { scanner, storageRoot: root, now, batchSize: 50, maxRunMs })

    it('has a default limit below the five minutes between two runs', () => {
      expect(MAX_RUN_MS).toBeGreaterThan(30_000)
      expect(MAX_RUN_MS).toBeLessThanOrEqual(4 * 60_000)
    })

    it('stops at its limit, keeps what is done, and the next run goes on at once with the files not reached', async () => {
      for (let i = 0; i < 12; i += 1) await upload(i % 2 ? acme : bolt, `p${i}.png`, png(`slow ${i}`))
      const slow = fakeScanner(async () => {
        await new Promise((r) => setTimeout(r, 200))
        return undefined
      })
      const started = Date.now()
      const first = await limited(slow.scanner, 500)
      expect(Date.now() - started).toBeLessThan(2200)
      expect(first.clean).toBeGreaterThan(0)
      expect(first.clean).toBeLessThan(12)
      const rest = fakeScanner()
      // five minutes later, the files this run never reached must not wait for a retry pause (one or two were cut off in the middle)
      await run(rest.scanner, at(5))
      expect((await sql("SELECT id FROM source_file WHERE scan_status = 'PENDING'")).length).toBeLessThanOrEqual(2)
    })

    it('does not wait for a scanner that never answers', async () => {
      await upload(acme, 'lamp.png', png('never answered'))
      const result = await Promise.race([
        limited({ scan: () => new Promise<FileScanResult>(() => {}) }, 300),
        new Promise<'still running'>((r) => setTimeout(() => r('still running'), 5000)),
      ])
      expect(result).toMatchObject({ clean: 0, rejected: 0 })
      expect(await state(acme, 'lamp.png')).toEqual(PENDING)
    })
  })

  describe('what the script prints and how it ends', () => {
    const script = async (scanner: FileScanner, now = T0) => {
      const printed: string[] = []
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
        vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
          printed.push(args.map((a) => (a instanceof Error ? `${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
        }),
      )
      try {
        const status = await runUploadScan(worker, { scanner, storageRoot: root, now })
        return { status, printed }
      } finally {
        for (const spy of spies) spy.mockRestore()
      }
    }

    it('prints one line with the four counts and nothing that names a file, a workspace or a virus', async () => {
      await upload(acme, 'secret-lamp.png', png('one'))
      await upload(bolt, 'secret-panel.png', png('two'))
      await upload(acme, 'secret-virus.png', png(EICAR))
      await intake(acme, 'secret.zip', 'ARCHIVE', 'application/zip', zip({ 'a.txt': 'a' }))
      const ids = (await sql('SELECT id FROM source_file')).map((r) => r.id)
      const { status, printed } = await script(fakeScanner().scanner)
      expect(status).toBe(0)
      expect(printed).toEqual(['file scan: 4 scanned, 2 clean, 1 rejected, 1 still pending'])
      for (const secret of ['secret', 'Eicar', acme.tenantId, bolt.tenantId, ...ids]) expect(printed.join()).not.toContain(secret)
    })

    it('says so and ends with 0 when no scanner is configured', async () => {
      await upload(acme, 'lamp.png', png('waiting'))
      const { status, printed } = await script(fakeScanner(() => ({ status: 'not_configured' })).scanner)
      expect(status).toBe(0)
      expect(printed).toEqual(['file scan: no scanner is configured, 0 scanned, 0 clean, 0 rejected, 1 still pending'])
      expect(await state(acme, 'lamp.png')).toEqual(PENDING)
      // also when there is nothing to scan, so that the operator sees the missing setting at once
      await sql('DELETE FROM asset')
      await sql('DELETE FROM source_file')
      expect((await script(fakeScanner(() => ({ status: 'not_configured' })).scanner)).status).toBe(0)
    })

    it.each(['unavailable', 'misconfigured'] as const)('ends with an error status when the scanner is %s, without naming the file', async (reason) => {
      await upload(acme, 'secret-lamp.png', png(reason))
      const { status, printed } = await script(fakeScanner(() => ({ status: 'error', reason })).scanner)
      expect(status).toBe(1)
      expect(printed).toEqual(['file scan: the scanner can not be reached, 0 scanned, 0 clean, 0 rejected, 1 still pending'])
      expect(await state(acme, 'secret-lamp.png')).toEqual(PENDING)
    })

    it('does not leak the file or the workspace when the scanner crashes', async () => {
      await upload(acme, 'secret-lamp.png', png('crash'))
      const key = String((await file(acme, 'secret-lamp.png')).storage_key)
      const { printed } = await script(
        fakeScanner(() => {
          throw new Error(`cannot scan ${key}`)
        }).scanner,
      )
      expect(printed).toEqual(['file scan: 0 scanned, 0 clean, 0 rejected, 1 still pending'])
    })
  })

  describe('a photo first sent under a wrong name, then uploaded correctly to the library', () => {
    const WRONG_NAME = 'the content does not match the file extension'
    const send = (who: Who, fileName: string, body: Uint8Array) =>
      storeUpload(admin, who as never, root, { fileName, mimeType: 'image/png', sizeBytes: body.byteLength, group: 'product', originKind: 'uploaded' }, body)
    const rows = (who: Who, body: Uint8Array) => sql('SELECT * FROM source_file WHERE tenant_id = $1 AND sha256 = $2', [who.tenantId, sha(body)])
    /** the row the onboarding check leaves for a PNG that is called lamp.jpg */
    const refusedInOnboarding = async (who: Who, body: Uint8Array) => {
      await intake(who, 'lamp.jpg', 'IMAGE', 'image/jpeg', body)
      await sql(
        `UPDATE source_file SET scan_status = 'REJECTED', scan_reason = $3, parse_status = 'FAILED', parse_error = 'WRONG_FORMAT'
          WHERE tenant_id = $1 AND sha256 = $2`,
        [who.tenantId, sha(body), WRONG_NAME],
      )
    }
    const linkedAsset = (body: Uint8Array) =>
      sql('SELECT s.id FROM asset a JOIN source_file s ON s.tenant_id = a.tenant_id AND s.id = a.source_file_id WHERE a.sha256 = $1', [sha(body)])

    it('is waiting again after the correct upload, is scanned and passes; the same file of another workspace is not touched', async () => {
      const photo = png('renamed lamp')
      await refusedInOnboarding(acme, photo)
      await refusedInOnboarding(bolt, photo)
      expect(await send(acme, 'lamp.png', photo)).toEqual({ duplicate: false })
      expect(await rows(acme, photo)).toEqual([
        expect.objectContaining({ file_name: 'lamp.png', kind: 'IMAGE', mime_type: 'image/png', scan_status: 'PENDING', scan_reason: null, parse_error: null }),
      ])
      const fake = fakeScanner()
      expect(await run(fake.scanner)).toMatchObject({ clean: 1, rejected: 0 })
      expect(fake.count(photo)).toBe(1)
      const [row] = await rows(acme, photo)
      expect(row).toMatchObject({ scan_status: 'CLEAN', scan_reason: null })
      expect(await linkedAsset(photo)).toEqual([{ id: row?.id }])
      expect(await rows(bolt, photo)).toEqual([expect.objectContaining({ file_name: 'lamp.jpg', scan_status: 'REJECTED', scan_reason: WRONG_NAME })])
    })

    it('also passes when the scan step itself refused the wrong name', async () => {
      const photo = png('refused by the step')
      await intake(acme, 'lamp.jpg', 'IMAGE', 'image/jpeg', photo)
      const fake = fakeScanner()
      expect(await run(fake.scanner)).toMatchObject({ clean: 0, rejected: 1 })
      await send(acme, 'lamp.png', photo)
      expect(await run(fake.scanner, at(2 * HOUR))).toMatchObject({ clean: 1 })
      expect(await rows(acme, photo)).toEqual([expect.objectContaining({ scan_status: 'CLEAN', scan_reason: null })])
    })

    it('repairs a library photo that is already tied to the refused row when it is uploaded once more', async () => {
      const photo = png('tied to a refused row')
      await send(acme, 'lamp.png', photo)
      await sql(
        "UPDATE source_file SET file_name = 'lamp.jpg', mime_type = 'image/jpeg', scan_status = 'REJECTED', scan_reason = $1, parse_error = 'WRONG_FORMAT'",
        [WRONG_NAME],
      )
      expect(await send(acme, 'lamp.png', photo)).toMatchObject({ duplicate: true })
      expect(await run(fakeScanner().scanner)).toMatchObject({ clean: 1 })
      expect(await rows(acme, photo)).toEqual([expect.objectContaining({ scan_status: 'CLEAN', scan_reason: null })])
    })

    it('stays refused once the scanner found a virus, however often and wherever the bytes are sent again', async () => {
      const bad = png(`renamed ${EICAR}`)
      await refusedInOnboarding(acme, bad)
      await send(acme, 'lamp.png', bad)
      const fake = fakeScanner()
      expect(await run(fake.scanner)).toMatchObject({ clean: 0, rejected: 1 })
      const refused = { scan_status: 'REJECTED', scan_reason: 'virus found: Eicar-Test-Signature' }
      expect(await rows(acme, bad)).toEqual([expect.objectContaining(refused)])
      for (const name of ['lamp.png', 'lamp.png', 'other-name.png']) {
        await send(acme, name, bad)
        await createImportSource(admin, acme as never, {
          kind: 'file',
          fileName: name,
          fileSizeBytes: bad.byteLength,
          mimeType: 'image/png',
          contentBase64: Buffer.from(bad).toString('base64'),
        })
        expect(await rows(acme, bad), name).toEqual([expect.objectContaining(refused)])
      }
      // a scanner that would now call it clean is not even asked
      const lenient = fakeScanner(() => ({ status: 'clean' }))
      expect(await run(lenient.scanner, at(48 * HOUR))).toMatchObject({ clean: 0 })
      expect(lenient.seen).toEqual([])
      expect(await rows(acme, bad)).toEqual([expect.objectContaining(refused)])
    })
  })

  it('offers merchants and buyers no database function that writes a scan result', async () => {
    const open = await tdb.admin.query<{ name: string }>(
      `SELECT r.role || ' ' || p.oid::regprocedure::text AS name
         FROM pg_proc p CROSS JOIN (VALUES ('app_user'), ('app_public'), ('app_auth')) r(role)
        WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.prorettype <> 'trigger'::regtype
          AND p.prosrc ~* 'scan_status' AND p.prosrc ~* 'source_file' AND has_function_privilege(r.role, p.oid, 'EXECUTE')`,
    )
    expect(open.rows).toEqual([])
  })

  it("a merchant can not change the scan result of another workspace's file", async () => {
    await upload(bolt, 'panel.png', png('not yours'))
    const id = (await file(bolt, 'panel.png')).id
    const touched = await admin.asTenant({ ...acme, actor: 'MEMBER' }, (tx) =>
      tx.query("UPDATE source_file SET scan_status = 'CLEAN' WHERE id = $1 RETURNING id", [id]),
    )
    expect(touched.rows).toEqual([])
    expect(await state(bolt, 'panel.png')).toEqual(PENDING)
  })
})

describe('runner script', () => {
  const script = path.resolve(import.meta.dirname, '../scripts/scan-uploads.ts')
  it('starts under plain node: every module it needs loads, and without a database it fails visibly', async () => {
    expect(existsSync(script)).toBe(true)
    const { spawnSync } = await import('node:child_process')
    const result = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        PATH: process.env.PATH ?? '',
        NODE_ENV: 'test',
        DATABASE_URL: `postgres://nobody:${randomUUID()}@127.0.0.1:1/none`,
        STOREFRONT_STATIC_ROOT: path.join(tmpdir(), 'file-scan-no-such-root'),
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).not.toMatch(/ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED|ERR_IMPORT|SyntaxError|ERR_PACKAGE_PATH/)
  })
})
