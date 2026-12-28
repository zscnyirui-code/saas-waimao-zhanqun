// Batch 33 lane T: a bank slip sent on the normal top-up route is stored and Ops can open it.
// Real route handlers on PGlite with the real migrations; files on a temporary static root.

import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { type AddressInfo, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createTestDb, type TestDb } from '../../../packages/db/src/testing'

const mocks = vi.hoisted(() => ({ session: vi.fn(), db: vi.fn() }))
vi.mock('@/server/session', () => ({ currentSession: () => mocks.session() }))
vi.mock('@/server/db', () => ({ getDb: () => mocks.db() }))

import { POST as postSlip } from '@/app/api/wallet/transfer-slips/route'
import { POST as postTransfer } from '@/app/api/wallet/transfers/route'
import { openTopupSlipInDb } from '../../ops/src/server/ops-topup-slip'

const STAFF = '00000000-0000-4000-8000-000000000000'
const ORIGIN = 'https://merchant.example.test'
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8')
const PDF_SHA = createHash('sha256').update(PDF).digest('hex')

type Actor = { tenantId: string; userId: string }

function req(pathname: string, body: unknown): Request {
  return new Request(ORIGIN + pathname, { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) })
}

const transfer = (ref: string, extra: Record<string, unknown> = {}) => ({
  currency: 'USD',
  amountMinor: '5000',
  remittanceRef: ref,
  payerAccountName: 'QA Payer',
  ...extra,
})
const file = (bytes: Buffer = PDF) => ({
  slipFileName: 'wire.pdf',
  slipMimeType: 'application/pdf',
  slipSizeBytes: bytes.byteLength,
  fileContentBase64: bytes.toString('base64'),
})

describe('b33 bank slip on the normal top-up route', () => {
  let tdb: TestDb
  let root: string
  let a: Actor
  let b: Actor
  let viewer: Actor

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'b33-slip-'))
    vi.stubEnv('STOREFRONT_STATIC_ROOT', root)
    tdb = await createTestDb()
    ;[a, b, viewer] = await tdb.db.asPlatform({ staffId: STAFF, reason: 'b33 slip fixtures' }, async (tx) => {
      const pack = (await tx.query<{ pack_code: string; version: string }>('SELECT pack_code, version FROM pack_version LIMIT 1')).rows[0]
      const user = async (slug: string) =>
        (
          await tx.query<{ id: string }>('INSERT INTO user_account (email, display_name) VALUES ($1,$2) RETURNING id::text AS id', [
            `${slug}@example.test`,
            slug,
          ])
        ).rows[0]!.id
      const result: Actor[] = []
      for (const slug of ['b33-a', 'b33-b']) {
        const tenantId = (
          await tx.query<{ id: string }>(
            "INSERT INTO tenant (slug, legal_name, display_name_zh, country, industry_pack, industry_pack_version, status) VALUES ($1,$1,$1,'SG',$2,$3,'ACTIVE') RETURNING id::text AS id",
            [slug, pack!.pack_code, pack!.version],
          )
        ).rows[0]!.id
        const userId = await user(slug)
        await tx.query("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'OWNER','ACTIVE')", [tenantId, userId])
        result.push({ tenantId, userId })
      }
      const viewerId = await user('b33-viewer')
      await tx.query("INSERT INTO membership (tenant_id,user_id,role,status) VALUES ($1::uuid,$2::uuid,'VIEWER','ACTIVE')", [result[0]!.tenantId, viewerId])
      return [...result, { tenantId: result[0]!.tenantId, userId: viewerId }] as [Actor, Actor, Actor]
    })
    mocks.db.mockResolvedValue(tdb.db)
  }, 180_000)

  afterAll(async () => {
    await tdb?.close()
    vi.unstubAllEnvs()
    if (root) await rm(root, { recursive: true, force: true })
  })

  const rows = (tenantId: string, ref: string) =>
    tdb.db.asPlatform(
      { staffId: STAFF, reason: 'b33 read back' },
      async (tx) =>
        (
          await tx.query<{ id: string; status: string; slip_storage_key: string | null; amount_minor: string }>(
            "SELECT id::text AS id, status, slip_storage_key, amount_minor::text AS amount_minor FROM topup WHERE tenant_id=$1::uuid AND split_part(note,' | ',1)=$2",
            [tenantId, ref],
          )
        ).rows,
    )
  const opsOpens = (topupId: string) => openTopupSlipInDb(tdb.db, { staffId: STAFF, topupId })

  it('stores the file of POST /api/wallet/transfers and Ops opens the same bytes', async () => {
    mocks.session.mockResolvedValue(a)
    const res = await postTransfer(req('/api/wallet/transfers', transfer('B33-ONE', file())))
    expect(res.status).toBe(201)
    const json = await res.json()
    expect(json.transfer.attachmentState).toBe('STORAGE_REFERENCE_RECORDED')
    expect(json.wallet.remittanceCode).toMatch(/^[A-Z0-9]{6,16}$/)
    const [row] = await rows(a.tenantId, 'B33-ONE')
    expect(row!.slip_storage_key).toBe(`wallets/${a.tenantId}/transfer-slips/${PDF_SHA}.pdf`)
    expect(Buffer.compare((await opsOpens(row!.id)).bytes, PDF)).toBe(0)
  })

  it('adds the file to the same pending transfer sent before without one, on both submit routes', async () => {
    mocks.session.mockResolvedValue(a)
    for (const ref of ['B33-LATE', 'B33-SLIPS']) {
      expect((await postTransfer(req('/api/wallet/transfers', transfer(ref)))).status).toBe(201)
      expect((await rows(a.tenantId, ref))[0]!.slip_storage_key).toBeNull()
    }
    const again = await postTransfer(req('/api/wallet/transfers', transfer('B33-LATE', file())))
    expect(again.status).toBe(200)
    expect((await again.json()).transfer.attachmentState).toBe('STORAGE_REFERENCE_RECORDED')
    const viaSlips = await postSlip(
      req('/api/wallet/transfer-slips', {
        currency: 'USD',
        amountMinor: '5000',
        slipReferenceNo: 'B33-SLIPS',
        fileName: 'wire.pdf',
        fileMimeType: 'application/pdf',
        fileContentBase64: PDF.toString('base64'),
      }),
    )
    expect(await viaSlips.json()).toMatchObject({ status: 'duplicate', attachmentStored: true })
    for (const ref of ['B33-LATE', 'B33-SLIPS']) {
      const found = await rows(a.tenantId, ref)
      expect(found).toHaveLength(1)
      expect(Buffer.compare((await opsOpens(found[0]!.id)).bytes, PDF)).toBe(0)
    }
  })

  it('refuses a disguised file and records nothing', async () => {
    mocks.session.mockResolvedValue(a)
    const res = await postTransfer(req('/api/wallet/transfers', transfer('B33-SVG', file(Buffer.from('<svg xmlns="x"><script/></svg>')))))
    expect(res.status).toBe(400)
    expect(await rows(a.tenantId, 'B33-SVG')).toHaveLength(0)
  })

  it('refuses a role without wallet rights and keeps other workspaces out', async () => {
    mocks.session.mockResolvedValue(viewer)
    expect((await postTransfer(req('/api/wallet/transfers', transfer('B33-VIEW', file())))).status).toBe(403)
    expect(await rows(a.tenantId, 'B33-VIEW')).toHaveLength(0)

    mocks.session.mockResolvedValue(a)
    await postTransfer(req('/api/wallet/transfers', transfer('B33-ISO')))
    const [mine] = await rows(a.tenantId, 'B33-ISO')
    mocks.session.mockResolvedValue(b)
    expect((await postTransfer(req('/api/wallet/transfers', transfer('B33-ISO', file())))).status).toBe(201)
    expect((await rows(a.tenantId, 'B33-ISO'))[0]!.slip_storage_key).toBeNull()
    const foreign = await tdb.db.asTenant({ ...b, actor: 'MEMBER' }, async (tx) =>
      tx.query('UPDATE topup SET slip_storage_key = $2 WHERE id = $1::uuid RETURNING id', [mine!.id, 'x']),
    )
    expect(foreign.rows).toHaveLength(0)
    await expect(opsOpens(mine!.id)).rejects.toThrow('transfer slip not found')
  })

  it('lets the merchant role neither replace a stored slip nor change money or status', async () => {
    const [row] = await rows(a.tenantId, 'B33-ONE')
    const run = (sql: string) => tdb.db.asTenant({ ...a, actor: 'MEMBER' }, (tx) => tx.query(sql, [row!.id]))
    expect((await run("UPDATE topup SET slip_storage_key = 'other' WHERE id = $1::uuid RETURNING id")).rows).toHaveLength(0)
    await expect(run('UPDATE topup SET amount_minor = 1 WHERE id = $1::uuid')).rejects.toThrow()
    await expect(run("UPDATE topup SET status = 'CREDITED' WHERE id = $1::uuid")).rejects.toThrow()
    expect((await rows(a.tenantId, 'B33-ONE'))[0]).toEqual(row)
  })

  const slips = (body: Record<string, unknown>) =>
    postSlip(req('/api/wallet/transfer-slips', { currency: 'USD', amountMinor: '5000', fileName: 'wire.pdf', fileMimeType: 'application/pdf', ...body }))
  const onDisk = () => readdir(path.join(root, 'objects', 'wallets', a.tenantId, 'transfer-slips'))
  const OTHER = Buffer.from('%PDF-1.7\n% the corrected slip\n%%EOF\n', 'utf8')

  it('takes a slip of the full 10 MB on both routes', async () => {
    mocks.session.mockResolvedValue(a)
    const big = Buffer.alloc(10 * 1024 * 1024)
    PDF.copy(big)
    const res = await postTransfer(req('/api/wallet/transfers', transfer('B33-BIG', file(big))))
    expect(res.status).toBe(201)
    const viaSlips = await slips({ slipReferenceNo: 'B33-BIG2', fileContentBase64: big.toString('base64') })
    expect(viaSlips.status).toBe(201)
    const [row] = await rows(a.tenantId, 'B33-BIG')
    expect((await opsOpens(row!.id)).bytes.byteLength).toBe(big.byteLength)
  })

  it('keeps the first slip, says so and stores no second file', async () => {
    mocks.session.mockResolvedValue(a)
    await postTransfer(req('/api/wallet/transfers', transfer('B33-TWICE', file())))
    const before = await onDisk()
    const second = await (await postTransfer(req('/api/wallet/transfers', transfer('B33-TWICE', file(OTHER))))).json()
    expect(second.slipKeptFirst).toBe(true)
    const viaSlips = await (await slips({ slipReferenceNo: 'B33-TWICE', fileContentBase64: OTHER.toString('base64') })).json()
    expect(viaSlips).toMatchObject({ status: 'duplicate', attachmentStored: false, slipKeptFirst: true })
    expect((await rows(a.tenantId, 'B33-TWICE'))[0]!.slip_storage_key).toContain(PDF_SHA)
    expect(await onDisk()).toEqual(before)
    const same = await (await postTransfer(req('/api/wallet/transfers', transfer('B33-TWICE', file())))).json()
    expect(same.slipKeptFirst).toBeUndefined()
  })

  it('says that the amount differs from the first submission and attaches nothing', async () => {
    mocks.session.mockResolvedValue(a)
    await postTransfer(req('/api/wallet/transfers', transfer('B33-AMOUNT')))
    const res = await (await slips({ slipReferenceNo: 'B33-AMOUNT', amountMinor: '7000', fileContentBase64: PDF.toString('base64') })).json()
    expect(res).toMatchObject({ status: 'duplicate', amountDiffers: true, originalAmountMinor: '5000', attachmentStored: false })
    expect((await rows(a.tenantId, 'B33-AMOUNT'))[0]!.slip_storage_key).toBeNull()
  })

  it('takes only real PDF, PNG and JPEG content matching the declared type', async () => {
    mocks.session.mockResolvedValue(a)
    const bad: Record<string, Buffer> = {
      zip: Buffer.from('504b0304140000000800', 'hex'),
      text: Buffer.from('just some text'),
      html: Buffer.from('<!-- hi --><html><body>x</body></html>'),
      svg: Buffer.from(`${' '.repeat(300)}<svg xmlns="http://www.w3.org/2000/svg"/>`),
      eicar: Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'),
      png: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    }
    for (const [name, bytes] of Object.entries(bad)) {
      const res = await postTransfer(req('/api/wallet/transfers', transfer(`B33-BAD-${name}`, file(bytes))))
      expect(res.status, name).toBe(400)
      expect(await rows(a.tenantId, `B33-BAD-${name}`), name).toHaveLength(0)
    }
  })

  it('refuses what the virus scanner finds, on both routes, and names the reason', async () => {
    mocks.session.mockResolvedValue(a)
    const clamd = createServer((socket) => socket.once('data', () => socket.end('stream: Test-Signature FOUND\0')))
    await new Promise<void>((resolve) => clamd.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('CLAMD_ADDRESS', `127.0.0.1:${(clamd.address() as AddressInfo).port}`)
    try {
      for (const res of [
        await postTransfer(req('/api/wallet/transfers', transfer('B33-VIRUS', file()))),
        await slips({ slipReferenceNo: 'B33-VIRUS', fileContentBase64: PDF.toString('base64') }),
      ]) {
        expect(res.status).toBe(422)
        expect(await res.json()).toMatchObject({ reason: 'virus_found' })
      }
      expect(await rows(a.tenantId, 'B33-VIRUS')).toHaveLength(0)
    } finally {
      vi.stubEnv('CLAMD_ADDRESS', '')
      clamd.close()
    }
  })

  it('ignores a storage key made up by the caller', async () => {
    mocks.session.mockResolvedValue(a)
    const res = await slips({ slipReferenceNo: 'B33-KEY', slipStorageKey: 'wallets/x/made-up.pdf' })
    expect(await res.json()).toMatchObject({ status: 'pending_review', attachmentStored: false })
    expect((await rows(a.tenantId, 'B33-KEY'))[0]!.slip_storage_key).toBeNull()
    expect(await (await slips({ slipReferenceNo: 'B33-KEY', fileContentBase64: PDF.toString('base64') })).json()).toMatchObject({ attachmentStored: true })
  })
})
