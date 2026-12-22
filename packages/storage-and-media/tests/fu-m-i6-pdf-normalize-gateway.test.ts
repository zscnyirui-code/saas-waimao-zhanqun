// FU-M-I6-PDF-NORMALIZE 独立锁定验收测试（J2-03 测试先行 · storage-and-media 预签名上传网关）：
// 验证 executePresignedUpload 经异步 PDF 规范化拦截多级过滤器 + TIFF 对象流隐藏 /JS、放行合规大 PDF 且不阻塞事件循环。
import { deflateSync } from 'node:zlib'
import { createAdapterSuite, type ObjectStorageAdapter } from '@platform/adapters'
import { AppError, type AuditSink } from '@platform/core'
import { describe, expect, it } from 'vitest'
import { createTenantStorageAndMediaGateway } from '../src/index.ts'

const enc = (s: string) => Buffer.from(s, 'latin1')

function ascii85(buf: Uint8Array): Buffer {
  let out = ''
  for (let i = 0; i < buf.byteLength; i += 4) {
    const rem = Math.min(4, buf.byteLength - i)
    const block = Buffer.alloc(4, 0)
    Buffer.from(buf.subarray(i, i + rem)).copy(block)
    let val = block.readUInt32BE(0)
    const chars = new Array<string>(5)
    for (let k = 4; k >= 0; k -= 1) {
      chars[k] = String.fromCharCode(33 + (val % 85))
      val = Math.floor(val / 85)
    }
    out += chars.slice(0, rem + 1).join('')
  }
  return enc(`${out}~>`)
}

function tiff2(raw: Uint8Array, columns: number): Buffer {
  const rows = Math.ceil(raw.byteLength / columns)
  const padded = Buffer.alloc(rows * columns, 0x20)
  Buffer.from(raw).copy(padded)
  const out = Buffer.alloc(padded.length)
  for (let r = 0; r < rows; r += 1) {
    const base = r * columns
    for (let i = 0; i < columns; i += 1) {
      out[base + i] = ((padded[base + i] as number) - (i > 0 ? (padded[base + i - 1] as number) : 0)) & 0xff
    }
  }
  return out
}

function buildMultiFilterObjStmPdf(innerObjBody: string): Uint8Array {
  const raw = enc(`15 0 ${innerObjBody}`)
  const streamBytes = ascii85(deflateSync(tiff2(raw, 10)))
  return new Uint8Array(
    Buffer.concat([
      enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n'),
      enc('8 0 obj\n[/ASCII85Decode /FlateDecode]\nendobj\n'),
      enc('9 0 obj\n[null << /Predictor 2 /Columns 10 >>]\nendobj\n'),
      enc(`5 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter 8 0 R /DecodeParms 9 0 R /Length ${streamBytes.length} >>\nstream\n`),
      streamBytes,
      enc('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n'),
    ]),
  )
}

describe('FU-M-I6-PDF-NORMALIZE · storage-and-media 预签名上传网关异步 PDF 规范化验收', () => {
  it('拦截多过滤器 + TIFF 对象流隐藏 /JS、放行合规无害大 PDF，且异步上传不阻塞事件循环', async () => {
    const suite = createAdapterSuite({ profile: 'local' })
    const putCalls: string[] = []
    const storage: ObjectStorageAdapter = {
      ...suite.storage,
      async putObject(input) {
        putCalls.push(input.path)
        return suite.storage.putObject(input)
      },
    }
    const audit: AuditSink = { async record() {} }
    const gateway = createTenantStorageAndMediaGateway({
      storage,
      audit,
      signingKeyMaterial: ['fu', 'm', 'i6', 'pdf', 'normalize', 'seed'].join('-'),
    })

    const evilPdf = buildMultiFilterObjStmPdf('<< /S /JavaScript /J#53 (1) >>')
    const badGrant = gateway.createPresignedUpload({
      tenantId: 'tenant-pdf-norm',
      category: 'intake',
      fileName: 'malicious.pdf',
      contentType: 'application/pdf',
      maxBytes: 4 * 1024 * 1024,
    })
    await expect(gateway.executePresignedUpload({ url: badGrant.url, contentType: 'application/pdf', body: evilPdf })).rejects.toBeInstanceOf(AppError)
    expect(putCalls).toHaveLength(0)

    const chunk = deflateSync(Buffer.alloc(8192, 0x42))
    const parts: Buffer[] = [enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n'), Buffer.from(buildMultiFilterObjStmPdf('<< /Type /Page >>').subarray(9))]
    for (let i = 0; i < 180; i += 1) {
      parts.push(enc(`${50 + i} 0 obj\n<< /Filter /FlateDecode /Length ${chunk.length} >>\nstream\n`), chunk, enc('\nendstream\nendobj\n'))
    }
    parts.push(enc('%%EOF\n'))
    const largeCleanPdf = new Uint8Array(Buffer.concat(parts))

    let ticks = 0
    let active = true
    const spin = () => {
      if (!active) return
      ticks += 1
      setImmediate(spin)
    }
    setImmediate(spin)

    const goodGrant = gateway.createPresignedUpload({
      tenantId: 'tenant-pdf-norm',
      category: 'intake',
      fileName: 'clean-handbook.pdf',
      contentType: 'application/pdf',
      maxBytes: 8 * 1024 * 1024,
    })
    const stored = await gateway.executePresignedUpload({
      url: goodGrant.url,
      contentType: 'application/pdf',
      body: largeCleanPdf,
    })
    active = false

    expect(stored.sizeBytes).toBe(largeCleanPdf.byteLength)
    expect(putCalls).toHaveLength(1)
    expect(ticks).toBeGreaterThanOrEqual(2)
  })
})
