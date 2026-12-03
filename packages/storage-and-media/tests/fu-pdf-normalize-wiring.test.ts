// FU-M-I6-PDF-NORMALIZE 独立验收测试（J2-03，非实现方编写）：预签名上传接入 PDF 语义扫描器。
// 依据：docs/engineering/fu-m-i6-pdf-normalize-spec.md B.1、B.3。
// 约定：inspectUploadContent 通过后，声明 application/pdf 的上传再调用注入的 pdfScanner；
// safe:false → AppError('invalid_input')，不写存储、不计配额；safe:true 正常写入；非 PDF 不调扫描器；
// 启发式已判 safe:false 的 PDF 不调扫描器；不注入时默认使用 createPdfjsActiveContentScanner()。
// 合成夹具，内存对象存储，不连数据库。

import { deflateSync } from 'node:zlib'
import { createAdapterSuite, type ObjectStorageAdapter, type PdfActiveContentScanner, type PdfScanVerdict } from '@platform/adapters'
import { AppError, type AuditSink } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway, type StorageCategory } from '../src/index.ts'

const SIGNING = ['fu', 'pdf', 'normalize', 'storage', 'signing', 'material'].join('-')
const TENANT_A = 'tenant-fu-pdf-a'
const TENANT_B = 'tenant-fu-pdf-b'

// ---------- 最小 PDF 构造（带正确 xref 偏移，可选交叉引用流）----------

const latin1 = (s: string): Buffer => Buffer.from(s, 'latin1')
type Part = string | Uint8Array

function buildPdf(objects: Array<{ num: number; body: Part[] }>, xrefStream: { type2: Record<number, [number, number]> } | null): Uint8Array {
  const chunks: Buffer[] = []
  let pos = 0
  const push = (p: Part) => {
    const b = typeof p === 'string' ? latin1(p) : Buffer.from(p)
    chunks.push(b)
    pos += b.length
  }
  push('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')
  const offsets = new Map<number, number>()
  for (const o of objects) {
    offsets.set(o.num, pos)
    push(`${o.num} 0 obj\n`)
    for (const p of o.body) push(p)
    push('\nendobj\n')
  }
  const type2 = new Map(Object.entries(xrefStream?.type2 ?? {}).map(([k, v]) => [Number(k), v] as const))
  const size = Math.max(...offsets.keys(), ...type2.keys()) + 1 + (xrefStream ? 1 : 0)
  const xrefPos = pos
  if (!xrefStream) {
    let t = `xref\n0 ${size}\n0000000000 65535 f \n`
    for (let n = 1; n < size; n += 1) {
      const off = offsets.get(n)
      t += off !== undefined ? `${String(off).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n'
    }
    push(`${t}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`)
  } else {
    const xnum = size - 1
    offsets.set(xnum, xrefPos)
    const rows: Buffer[] = []
    for (let n = 0; n < size; n += 1) {
      const r = Buffer.alloc(7)
      const off = offsets.get(n)
      const t2 = type2.get(n)
      if (off !== undefined) {
        r[0] = 1
        r.writeUInt32BE(off, 1)
      } else if (t2) {
        r[0] = 2
        r.writeUInt32BE(t2[0], 1)
        r.writeUInt16BE(t2[1], 5)
      } else {
        r.writeUInt16BE(0xffff, 5)
      }
      rows.push(r)
    }
    const z = deflateSync(Buffer.concat(rows))
    push(`${xnum} 0 obj\n<< /Type /XRef /Size ${size} /W [1 4 2] /Root 1 0 R /Filter /FlateDecode /Length ${z.length} >>\nstream\n`)
    push(z)
    push(`\nendstream\nendobj\nstartxref\n${xrefPos}\n%%EOF\n`)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

function skeleton(catalogExtra: string): Array<{ num: number; body: Part[] }> {
  const text = 'BT /F1 12 Tf 20 100 Td (Valve catalog) Tj ET'
  return [
    { num: 1, body: [`<< /Type /Catalog /Pages 2 0 R ${catalogExtra} >>`] },
    { num: 2, body: ['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'] },
    { num: 3, body: ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'] },
    { num: 4, body: [`<< /Length ${text.length} >>\nstream\n${text}\nendstream`] },
    { num: 5, body: ['<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'] },
  ]
}

/** 只有文字的正常 PDF */
const CLEAN_PDF = buildPdf(skeleton(''), null)
/** 明文写着 OpenAction JavaScript，启发式检查就会拦下 */
const VISIBLE_JS_PDF = buildPdf([...skeleton('/OpenAction 10 0 R'), { num: 10, body: ['<< /S /JavaScript /JS (app.alert\\(1\\)) >>'] }], null)
/** r4-E：对象流 "stream%" 后 300 字节注释再换行，OpenAction JavaScript 藏在对象流里，启发式查不出 */
function r4E(after: string): Uint8Array {
  const z = deflateSync(latin1('10 0 << /S /JavaScript /JS (app.alert(1)) >>'))
  return buildPdf(
    [
      ...skeleton('/OpenAction 10 0 R'),
      { num: 50, body: [`<< /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${z.length} >>\nstream${after}`, z, '\nendstream'] },
    ],
    { type2: { 10: [50, 0] } },
  )
}
const HIDDEN_E_PDF = r4E(`%${'x'.repeat(300)}\n`)
const HIDDEN_E2_PDF = r4E(` ${'x'.repeat(300)}\n`)

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])

// ---------- 网关与假扫描器 ----------

function fakeScanner(verdict: PdfScanVerdict) {
  const calls: Uint8Array[] = []
  const scanner: PdfActiveContentScanner = {
    async scan(bytes) {
      calls.push(Uint8Array.from(bytes))
      return verdict
    },
  }
  return { scanner, calls }
}

const UNSAFE_VERDICT: PdfScanVerdict = { safe: false, reason: 'fake: javascript', findings: [{ kind: 'javascript', where: 'catalog' }] }
const SAFE_VERDICT: PdfScanVerdict = { safe: true, pages: 1 }

function harness(pdfScanner?: PdfActiveContentScanner) {
  const suite = createAdapterSuite({ profile: 'local' })
  const putCalls: Array<{ tenantId: string; path: string }> = []
  const storage: ObjectStorageAdapter = {
    ...suite.storage,
    async putObject(input) {
      putCalls.push({ tenantId: input.tenantId, path: input.path })
      return suite.storage.putObject(input)
    },
  }
  const audit: AuditSink = { async record() {} }
  const gateway = createTenantStorageAndMediaGateway({
    storage,
    audit,
    signingKeyMaterial: SIGNING,
    now: () => new Date('2026-12-03T08:00:00.000Z'),
    ...(pdfScanner ? { pdfScanner } : {}),
  } as Parameters<typeof createTenantStorageAndMediaGateway>[0])
  return { gateway, putCalls }
}

async function upload(h: ReturnType<typeof harness>, tenantId: string, category: StorageCategory, fileName: string, contentType: string, body: Uint8Array) {
  const grant = h.gateway.createPresignedUpload({ tenantId, category, fileName, contentType, maxBytes: 1024 * 1024 })
  return h.gateway.executePresignedUpload({ url: grant.url, contentType, body })
}

async function expectInvalidInput(p: Promise<unknown>, label: string) {
  let caught: unknown
  try {
    await p
  } catch (err) {
    caught = err
  }
  expect(caught, label).toBeInstanceOf(AppError)
  expect((caught as AppError).code, label).toBe('invalid_input')
}

const T = 60_000

describe('FU-M-I6-PDF-NORMALIZE · 网关注入假扫描器', () => {
  it('扫描器判 safe:false：PDF 上传抛 invalid_input，不写存储，配额为 0，扫描器拿到的是上传字节', async () => {
    const fake = fakeScanner(UNSAFE_VERDICT)
    const h = harness(fake.scanner)
    await expectInvalidInput(upload(h, TENANT_A, 'assets', 'catalog.pdf', 'application/pdf', CLEAN_PDF), '扫描器拒绝')
    expect(fake.calls).toHaveLength(1)
    expect(Buffer.from(fake.calls[0] as Uint8Array).equals(Buffer.from(CLEAN_PDF))).toBe(true)
    expect(h.putCalls).toHaveLength(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
  })

  for (const category of ['assets', 'intake', 'kyb_private'] as const) {
    it(`扫描器判 safe:false：${category} 目录同样拒绝且不写存储`, async () => {
      const fake = fakeScanner(UNSAFE_VERDICT)
      const h = harness(fake.scanner)
      await expectInvalidInput(upload(h, TENANT_A, category, 'doc.pdf', 'application/pdf', CLEAN_PDF), category)
      expect(h.putCalls).toHaveLength(0)
      expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
    })
  }

  it('声明 "application/pdf; charset=binary" 也走扫描器并被拒', async () => {
    const fake = fakeScanner(UNSAFE_VERDICT)
    const h = harness(fake.scanner)
    await expectInvalidInput(upload(h, TENANT_A, 'assets', 'catalog.pdf', 'application/pdf; charset=binary', CLEAN_PDF), '带参数的 PDF 类型')
    expect(fake.calls).toHaveLength(1)
    expect(h.putCalls).toHaveLength(0)
  })

  it('同一 PDF 重放上传 3 次：每次都拒，存储与配额始终为零', async () => {
    const fake = fakeScanner(UNSAFE_VERDICT)
    const h = harness(fake.scanner)
    for (let i = 0; i < 3; i += 1) await expectInvalidInput(upload(h, TENANT_A, 'assets', 'catalog.pdf', 'application/pdf', CLEAN_PDF), `第 ${i + 1} 次`)
    expect(h.putCalls).toHaveLength(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
  })

  it('扫描器判 safe:true：PDF 正常写入并计入配额', async () => {
    const fake = fakeScanner(SAFE_VERDICT)
    const h = harness(fake.scanner)
    await upload(h, TENANT_A, 'assets', 'catalog.pdf', 'application/pdf', CLEAN_PDF)
    expect(fake.calls).toHaveLength(1)
    expect(h.putCalls).toHaveLength(1)
    expect(h.putCalls[0]?.tenantId).toBe(TENANT_A)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(CLEAN_PDF.byteLength)
  })

  it('非 PDF（image/png）上传不调用扫描器，照常写入', async () => {
    const fake = fakeScanner(UNSAFE_VERDICT)
    const h = harness(fake.scanner)
    await upload(h, TENANT_A, 'assets', 'logo.png', 'image/png', PNG_BYTES)
    expect(fake.calls).toHaveLength(0)
    expect(h.putCalls).toHaveLength(1)
  })

  it('启发式已判 safe:false 的 PDF：抛 invalid_input，扫描器一次都不调用', async () => {
    const fake = fakeScanner(SAFE_VERDICT)
    const h = harness(fake.scanner)
    await expectInvalidInput(upload(h, TENANT_A, 'assets', 'catalog.pdf', 'application/pdf', VISIBLE_JS_PDF), '启发式拦截')
    expect(fake.calls).toHaveLength(0)
    expect(h.putCalls).toHaveLength(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
  })

  it('租户 A 被扫描器拒绝不影响租户 B（各自网关依赖相同），B 的对象只记在 B 名下', async () => {
    const verdicts: PdfScanVerdict[] = [UNSAFE_VERDICT, SAFE_VERDICT]
    let i = 0
    const scanner: PdfActiveContentScanner = { scan: async () => verdicts[i++] as PdfScanVerdict }
    const h = harness(scanner)
    await expectInvalidInput(upload(h, TENANT_A, 'assets', 'catalog.pdf', 'application/pdf', CLEAN_PDF), '租户 A')
    await upload(h, TENANT_B, 'assets', 'catalog.pdf', 'application/pdf', CLEAN_PDF)
    expect(h.putCalls).toEqual([{ tenantId: TENANT_B, path: expect.any(String) }])
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
    expect(h.gateway.getTenantQuotaSnapshot(TENANT_B).usedBytes).toBe(CLEAN_PDF.byteLength)
  })
})

describe('FU-M-I6-PDF-NORMALIZE · 不注入时默认使用 pdf.js 扫描器', () => {
  it(
    'r4-E 型 PDF（启发式放行）被默认扫描器拦下：invalid_input，不写存储',
    async () => {
      const h = harness()
      await expectInvalidInput(upload(h, TENANT_A, 'assets', 'catalog.pdf', 'application/pdf', HIDDEN_E_PDF), 'r4-E')
      expect(h.putCalls).toHaveLength(0)
      expect(h.gateway.getTenantQuotaSnapshot(TENANT_A).usedBytes).toBe(0)
    },
    T,
  )

  it(
    'r4-E2 型 PDF 被默认扫描器拦下',
    async () => {
      const h = harness()
      await expectInvalidInput(upload(h, TENANT_B, 'intake', 'catalog.pdf', 'application/pdf', HIDDEN_E2_PDF), 'r4-E2')
      expect(h.putCalls).toHaveLength(0)
    },
    T,
  )

  it(
    '正常 PDF 经默认扫描器后照常写入',
    async () => {
      const h = harness()
      await upload(h, TENANT_A, 'assets', 'catalog.pdf', 'application/pdf', CLEAN_PDF)
      expect(h.putCalls).toHaveLength(1)
    },
    T,
  )
})
