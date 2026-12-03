// FU-M-I6-PDF-NORMALIZE 独立验收测试（J2-03，非实现方编写）：inspectUntrustedUploadInSandboxAsync。
// 依据：docs/engineering/fu-m-i6-pdf-normalize-spec.md B.2、B.3。
// 约定：同步 inspectUntrustedUploadInSandbox 接口与行为不变（直接返回对象，不是 Promise）；
// 新增异步版本在同步结果为 safe 且是 PDF 时追加 pdf.js 扫描器检查。
// r4 的 E/E2 写法（stream 后跟超过 256 字节杂字节再换行，OpenAction JavaScript 藏在对象流里）启发式查不出，异步版本必须拦下。
// 纯函数测试，不连数据库。

import { deflateSync } from 'node:zlib'
import type { Db } from '@platform/db'
import { describe, expect, it } from 'vitest'
import { createSecurityAndObservabilityService } from '../src/index.ts'

function svc() {
  return createSecurityAndObservabilityService({ db: {} as unknown as Db })
}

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

const CLEAN_PDF = buildPdf(skeleton(''), null)
const VISIBLE_JS_PDF = buildPdf([...skeleton('/OpenAction 10 0 R'), { num: 10, body: ['<< /S /JavaScript /JS (app.alert\\(1\\)) >>'] }], null)
function r4(after: string): Uint8Array {
  const z = deflateSync(latin1('10 0 << /S /JavaScript /JS (app.alert(1)) >>'))
  return buildPdf(
    [
      ...skeleton('/OpenAction 10 0 R'),
      { num: 50, body: [`<< /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${z.length} >>\nstream${after}`, z, '\nendstream'] },
    ],
    { type2: { 10: [50, 0] } },
  )
}
const E_PDF = r4(`%${'x'.repeat(300)}\n`)
const E2_PDF = r4(` ${'x'.repeat(300)}\n`)
/** 链接注释 URI 为 javascript:，启发式不管 URI，语义扫描应拦 */
const URI_JS_PDF = (() => {
  const objs = skeleton('')
  objs[2] = {
    num: 3,
    body: ['<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [12 0 R] >>'],
  }
  return buildPdf([...objs, { num: 12, body: ['<< /Type /Annot /Subtype /Link /Rect [0 0 100 100] /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>'] }], null)
})()
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52])

const T = 60_000
const pdfInput = (bytes: Uint8Array) => ({ fileName: 'catalog.pdf', declaredMime: 'application/pdf', bytes })

describe('FU-M-I6-PDF-NORMALIZE · inspectUntrustedUploadInSandboxAsync', () => {
  it(
    '服务导出异步方法，返回 Promise',
    () => {
      const s = svc()
      expect(typeof s.inspectUntrustedUploadInSandboxAsync).toBe('function')
      const p = s.inspectUntrustedUploadInSandboxAsync(pdfInput(CLEAN_PDF))
      expect(p).toBeInstanceOf(Promise)
      return p
    },
    T,
  )

  for (const [label, bytes] of [
    ['r4-E（"stream%" + 300 字节注释）', E_PDF],
    ['r4-E2（"stream " + 300 字节杂字节）', E2_PDF],
    ['链接注释 URI 为 javascript:', URI_JS_PDF],
  ] as const) {
    it(
      `${label} 的 PDF → safe:false 且给出 reason`,
      async () => {
        const v = await svc().inspectUntrustedUploadInSandboxAsync(pdfInput(bytes))
        expect(v.safe, label).toBe(false)
        expect(typeof v.reason).toBe('string')
        expect((v.reason ?? '').length).toBeGreaterThan(0)
      },
      T,
    )
  }

  it(
    '同一 r4-E PDF 连续检查 3 次，每次都 safe:false',
    async () => {
      const s = svc()
      for (let i = 0; i < 3; i += 1) expect((await s.inspectUntrustedUploadInSandboxAsync(pdfInput(E_PDF))).safe, `第 ${i + 1} 次`).toBe(false)
    },
    T,
  )

  it(
    '正常 PDF → safe:true',
    async () => {
      const v = await svc().inspectUntrustedUploadInSandboxAsync(pdfInput(CLEAN_PDF))
      expect(v.safe).toBe(true)
    },
    T,
  )

  it(
    '启发式已拦的 PDF（明文 OpenAction JavaScript）→ 异步版本同样 safe:false',
    async () => {
      const v = await svc().inspectUntrustedUploadInSandboxAsync(pdfInput(VISIBLE_JS_PDF))
      expect(v.safe).toBe(false)
    },
    T,
  )

  it(
    '非 PDF（PNG）→ 与同步结果一致',
    async () => {
      const s = svc()
      const input = { fileName: 'logo.png', declaredMime: 'image/png', bytes: PNG_BYTES }
      expect(await s.inspectUntrustedUploadInSandboxAsync(input)).toEqual(s.inspectUntrustedUploadInSandbox(input))
    },
    T,
  )

  it(
    '同步结果已不安全的非 PDF（声明 PNG 实为 HTML）→ 异步也 safe:false',
    async () => {
      const s = svc()
      const input = { fileName: 'logo.png', declaredMime: 'image/png', bytes: new Uint8Array(Buffer.from('<html><script>alert(1)</script></html>')) }
      expect(s.inspectUntrustedUploadInSandbox(input).safe).toBe(false)
      expect((await s.inspectUntrustedUploadInSandboxAsync(input)).safe).toBe(false)
    },
    T,
  )
})

describe('FU-M-I6-PDF-NORMALIZE · 同步 inspectUntrustedUploadInSandbox 不变', () => {
  it('同步版本直接返回结果对象，不是 Promise', () => {
    const v = svc().inspectUntrustedUploadInSandbox(pdfInput(CLEAN_PDF))
    expect(v).not.toBeInstanceOf(Promise)
    expect(v.safe).toBe(true)
  })

  it('同步版本仍拦明文 OpenAction JavaScript 的 PDF', () => {
    const v = svc().inspectUntrustedUploadInSandbox(pdfInput(VISIBLE_JS_PDF))
    expect(v).not.toBeInstanceOf(Promise)
    expect(v.safe).toBe(false)
  })
})
