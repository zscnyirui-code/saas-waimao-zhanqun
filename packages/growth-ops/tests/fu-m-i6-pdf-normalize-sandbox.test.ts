// FU-M-I6-PDF-NORMALIZE & FIX-M-I6-C 独立锁定验收测试（J2-03 测试先行 · growth-ops 沙箱检查）：
// 验证 @platform/growth-ops（inspectUntrustedUploadInSandbox / inspectUntrustedUploadInSandboxAsync）
// 经可插拔 PdfSandboxNormalizerAdapter 接入沙箱 PDF 规范化。
import { deflateSync } from 'node:zlib'
import type { PdfSandboxNormalizerAdapter } from '@platform/core'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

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

describe('FU-M-I6-PDF-NORMALIZE · growth-ops 沙箱检查规范化适配器接线验收', () => {
  it('1. growth-ops 默认沙箱规范化器检出间接参数 + ASCII85 + Flate + TIFF Predictor 2 对象流里的 /JS 与 /Launch，并放行合规无害同结构 PDF', async () => {
    const sec = createSecurityAndObservabilityService({ db: {} as unknown as Db })

    const evilJs = buildMultiFilterObjStmPdf('<< /Type /Action /S /JavaScript /JS (app.alert(1)) >>')
    const evilLaunch = buildMultiFilterObjStmPdf('<< /Type /Action /S /Launch /F (sh) >>')
    const clean = buildMultiFilterObjStmPdf('<< /Type /Page /MediaBox [0 0 595 842] /JSON (spec) >>')

    expect(sec.inspectUntrustedUploadInSandbox({ fileName: 'evil-js.pdf', declaredMime: 'application/pdf', bytes: evilJs }).safe).toBe(false)
    expect((await sec.inspectUntrustedUploadInSandboxAsync({ fileName: 'evil-launch.pdf', declaredMime: 'application/pdf', bytes: evilLaunch })).safe).toBe(
      false,
    )
    expect((await sec.inspectUntrustedUploadInSandboxAsync({ fileName: 'sneaky.bin', declaredMime: 'application/octet-stream', bytes: evilJs })).safe).toBe(
      false,
    )

    expect(sec.inspectUntrustedUploadInSandbox({ fileName: 'clean.pdf', declaredMime: 'application/pdf', bytes: clean })).toEqual({ safe: true })
    expect(await sec.inspectUntrustedUploadInSandboxAsync({ fileName: 'clean.pdf', declaredMime: 'application/pdf', bytes: clean })).toEqual({
      safe: true,
    })
  })

  it('2. 支持通过适配器注入自定义 PDF 沙箱规范化器（如外部 qpdf 进程适配器），调用链严格走注入适配器', async () => {
    let adapterCalls = 0
    const fakeQpdfAdapter: PdfSandboxNormalizerAdapter = {
      normalizeSync(bytes: Uint8Array) {
        adapterCalls += 1
        return {
          normalizedBytes: bytes,
          objectCount: 2,
          unpackedObjStmCount: 1,
          decodedStreamCount: 1,
          encrypted: false,
          engine: 'qpdf',
        }
      },
      async normalize(_bytes: Uint8Array) {
        adapterCalls += 1
        return {
          normalizedBytes: new Uint8Array(enc('%PDF-1.7\n15 0 obj\n<< /S /Launch /F (calc.exe) >>\nendobj\n%%EOF')),
          objectCount: 2,
          unpackedObjStmCount: 1,
          decodedStreamCount: 1,
          encrypted: false,
          engine: 'qpdf',
        }
      },
    }

    const sec = createSecurityAndObservabilityService({
      db: {} as unknown as Db,
      pdfNormalizer: fakeQpdfAdapter,
    })
    const benignRaw = new Uint8Array(enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF'))
    const verdict = await sec.inspectUntrustedUploadInSandboxAsync({
      fileName: 'via-qpdf.pdf',
      declaredMime: 'application/pdf',
      bytes: benignRaw,
    })
    expect(adapterCalls).toBe(1)
    expect(verdict.safe).toBe(false)
  })
})
