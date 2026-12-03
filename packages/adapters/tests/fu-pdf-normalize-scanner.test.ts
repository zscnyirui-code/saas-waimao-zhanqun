// FU-M-I6-PDF-NORMALIZE 独立验收测试（J2-03，非实现方编写）：createPdfjsActiveContentScanner() 真实实现。
// 依据：docs/engineering/fu-m-i6-pdf-normalize-spec.md A.1–A.4。
// 约定：含主动内容、加密、损坏、超限、超时的 PDF 一律 { safe:false, reason, findings }，findings 含对应 kind；
// 正常 PDF { safe:true, pages≥1 }；同一输入结果确定。夹具全部在内存里手工构造（带正确 xref 偏移），不读盘、不联网。
// 背景：r4 的 E/E2 写法（stream 关键字后跟超过 256 字节杂字节再换行）FIX-M-I6-C 的启发式检查查不出，
// 本任务要求由 pdf.js 语义检查兜住。

import { deflateSync } from 'node:zlib'
import { createPdfjsActiveContentScanner, type PdfScanVerdict } from '@platform/adapters'
import { describe, expect, it } from 'vitest'

// ---------- 最小 PDF 构造辅助 ----------

type Part = string | Uint8Array
interface PdfObject {
  num: number
  /** "N 0 obj" 与 "endobj" 之间的内容 */
  body: Part | Part[]
}
interface BuildOptions {
  objects: PdfObject[]
  /** 放进 Flate 压缩对象流（对象号 objStmNum）的对象，需配合 xref: 'stream' */
  compressed?: Array<{ num: number; body: string }>
  objStmNum?: number
  xref?: 'table' | 'stream'
  trailerExtra?: string
  /** 交叉引用流里额外登记的“对象在对象流里”条目：对象号 → [对象流号, 序号] */
  type2?: Record<number, [number, number]>
}

const latin1 = (s: string): Buffer => Buffer.from(s, 'latin1')

function buildPdf(opts: BuildOptions): Uint8Array {
  const chunks: Buffer[] = []
  let pos = 0
  const push = (p: Part) => {
    const b = typeof p === 'string' ? latin1(p) : Buffer.from(p)
    chunks.push(b)
    pos += b.length
  }
  push('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n')
  const offsets = new Map<number, number>()
  const writeObj = (num: number, body: Part | Part[]) => {
    offsets.set(num, pos)
    push(`${num} 0 obj\n`)
    for (const p of Array.isArray(body) ? body : [body]) push(p)
    push('\nendobj\n')
  }
  for (const o of opts.objects) writeObj(o.num, o.body)
  const objStmNum = opts.objStmNum ?? 90
  const inStm = new Map<number, number>()
  const compressed = opts.compressed ?? []
  if (compressed.length > 0) {
    let header = ''
    let data = ''
    compressed.forEach((o, i) => {
      header += `${o.num} ${data.length} `
      data += `${o.body}\n`
      inStm.set(o.num, i)
    })
    const z = deflateSync(latin1(header + data))
    writeObj(objStmNum, [
      `<< /Type /ObjStm /N ${compressed.length} /First ${header.length} /Filter /FlateDecode /Length ${z.length} >>\nstream\n`,
      z,
      '\nendstream',
    ])
  }
  const type2 = new Map(Object.entries(opts.type2 ?? {}).map(([k, v]) => [Number(k), v] as const))
  const xref = opts.xref ?? 'table'
  const trailerExtra = opts.trailerExtra ?? ''
  const size = Math.max(0, ...offsets.keys(), ...inStm.keys(), ...type2.keys()) + 1 + (xref === 'stream' ? 1 : 0)
  const xrefPos = pos
  if (xref === 'table') {
    let t = `xref\n0 ${size}\n0000000000 65535 f \n`
    for (let n = 1; n < size; n += 1) {
      const off = offsets.get(n)
      t += off !== undefined ? `${String(off).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n'
    }
    push(t)
    push(`trailer\n<< /Size ${size} /Root 1 0 R ${trailerExtra} >>\nstartxref\n${xrefPos}\n%%EOF\n`)
  } else {
    const xnum = size - 1
    offsets.set(xnum, xrefPos)
    const rows: Buffer[] = []
    for (let n = 0; n < size; n += 1) {
      const r = Buffer.alloc(7)
      const off = offsets.get(n)
      const s = inStm.get(n)
      const t2 = type2.get(n)
      if (off !== undefined) {
        r[0] = 1
        r.writeUInt32BE(off, 1)
      } else if (s !== undefined) {
        r[0] = 2
        r.writeUInt32BE(objStmNum, 1)
        r.writeUInt16BE(s, 5)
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
    push(`${xnum} 0 obj\n<< /Type /XRef /Size ${size} /W [1 4 2] /Root 1 0 R ${trailerExtra} /Filter /FlateDecode /Length ${z.length} >>\nstream\n`)
    push(z)
    push(`\nendstream\nendobj\nstartxref\n${xrefPos}\n%%EOF\n`)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

const FONT = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
function contentStream(text: string): string {
  const s = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`
  return `<< /Length ${s.length} >>\nstream\n${s}\nendstream`
}

/** 标准骨架：1 Catalog，2 Pages，3 Page，4 内容流，5 字体 */
function basic(
  o: {
    catalogExtra?: string
    pageExtra?: string
    extra?: PdfObject[]
    compressed?: BuildOptions['compressed']
    xref?: 'table' | 'stream'
    trailerExtra?: string
    type2?: BuildOptions['type2']
  } = {},
): Uint8Array {
  return buildPdf({
    objects: [
      { num: 1, body: `<< /Type /Catalog /Pages 2 0 R ${o.catalogExtra ?? ''} >>` },
      { num: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
      { num: 3, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> ${o.pageExtra ?? ''} >>` },
      { num: 4, body: contentStream('Valve catalog') },
      { num: 5, body: FONT },
      ...(o.extra ?? []),
    ],
    compressed: o.compressed,
    xref: o.xref,
    trailerExtra: o.trailerExtra,
    type2: o.type2,
  })
}

/** n 页正常 PDF：1 Catalog，2 Pages，3 字体，之后每页 Page + 内容流 */
function multiPage(n: number): Uint8Array {
  const objects: PdfObject[] = [
    { num: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { num: 3, body: FONT },
  ]
  const kids: string[] = []
  for (let i = 0; i < n; i += 1) {
    const p = 10 + i * 2
    kids.push(`${p} 0 R`)
    objects.push({ num: p, body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${p + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>` })
    objects.push({ num: p + 1, body: contentStream(`Page ${i + 1} ${'Industrial valve specification line. '.repeat(20)}`) })
  }
  objects.splice(1, 0, { num: 2, body: `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${n} >>` })
  return buildPdf({ objects })
}

const JS_ACTION = '<< /S /JavaScript /JS (app.alert\\(1\\)) >>'
/** 对象流原文：对象 10 是 JavaScript 动作（First = 5，对应 "10 0 " 头） */
const OBJSTM_RAW = latin1('10 0 << /S /JavaScript /JS (app.alert(1)) >>')

/** Catalog /OpenAction 10 0 R，对象 10 藏在对象流 50 里；对象流字典与字节由调用方给出 */
function hiddenOpenAction(dictExtra: string, data: Uint8Array, afterStreamKeyword = '\n', extra: PdfObject[] = []): Uint8Array {
  return basic({
    catalogExtra: '/OpenAction 10 0 R',
    extra: [
      { num: 50, body: [`<< /Type /ObjStm /N 1 /First 5 ${dictExtra} /Length ${data.length} >>\nstream${afterStreamKeyword}`, data, '\nendstream'] },
      ...extra,
    ],
    xref: 'stream',
    type2: { 10: [50, 0] },
  })
}

function ascii85(b: Buffer): string {
  let s = ''
  for (let i = 0; i < b.length; i += 4) {
    const ch = Buffer.alloc(4)
    b.copy(ch, 0, i, i + 4)
    let n = ch.readUInt32BE(0)
    const used = Math.min(4, b.length - i)
    const d: string[] = []
    for (let k = 0; k < 5; k += 1) {
      d.unshift(String.fromCharCode(33 + (n % 85)))
      n = Math.floor(n / 85)
    }
    s += d.join('').slice(0, used + 1)
  }
  return `${s}~>`
}

/** PNG Sub 预测器编码（/Predictor 12 时阅读器按每行的类型字节解码） */
function pngSub(raw: Buffer, columns: number): Buffer {
  const rows = Math.ceil(raw.length / columns)
  const padded = Buffer.alloc(rows * columns, 0x20)
  raw.copy(padded)
  const out = Buffer.alloc(rows * (columns + 1))
  for (let y = 0; y < rows; y += 1) {
    out[y * (columns + 1)] = 1
    for (let i = 0; i < columns; i += 1) {
      const x = padded[y * columns + i] as number
      const left = i ? (padded[y * columns + i - 1] as number) : 0
      out[y * (columns + 1) + 1 + i] = (x - left) & 0xff
    }
  }
  return out
}

// ---------- 夹具 ----------

const JS_OBJ: PdfObject = { num: 10, body: JS_ACTION }
const OUTLINES = { num: 14, body: '<< /Type /Outlines /First 15 0 R /Last 15 0 R /Count 1 >>' }

const UNSAFE: Array<[string, Uint8Array, PdfScanVerdictKind]> = [
  ['Catalog /OpenAction 指向 JavaScript 动作', basic({ catalogExtra: '/OpenAction 10 0 R', extra: [JS_OBJ] }), 'javascript'],
  [
    'Names /JavaScript 名字树',
    basic({ catalogExtra: '/Names << /JavaScript 11 0 R >>', extra: [JS_OBJ, { num: 11, body: '<< /Names [(init) 10 0 R] >>' }] }),
    'javascript',
  ],
  ['页面 /AA 打开动作为 JavaScript', basic({ pageExtra: '/AA << /O 10 0 R >>', extra: [JS_OBJ] }), 'javascript'],
  [
    '链接注释 /A /S /Launch',
    basic({
      pageExtra: '/Annots [12 0 R]',
      extra: [{ num: 12, body: '<< /Type /Annot /Subtype /Link /Rect [0 0 100 100] /A << /S /Launch /F (cmd.exe) >> >>' }],
    }),
    'launch',
  ],
  [
    '链接注释 URI 为 javascript:',
    basic({
      pageExtra: '/Annots [12 0 R]',
      extra: [{ num: 12, body: '<< /Type /Annot /Subtype /Link /Rect [0 0 100 100] /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>' }],
    }),
    'uri_javascript',
  ],
  [
    '表单域 /AA 键入动作为 JavaScript',
    basic({
      catalogExtra: '/AcroForm << /Fields [13 0 R] >>',
      pageExtra: '/Annots [13 0 R]',
      extra: [JS_OBJ, { num: 13, body: '<< /Type /Annot /Subtype /Widget /FT /Tx /T (company) /Rect [10 10 100 30] /P 3 0 R /AA << /K 10 0 R >> >>' }],
    }),
    'javascript',
  ],
  [
    '大纲项 /A 为 JavaScript 动作',
    basic({ catalogExtra: '/Outlines 14 0 R', extra: [JS_OBJ, OUTLINES, { num: 15, body: '<< /Title (Intro) /Parent 14 0 R /A 10 0 R >>' }] }),
    'javascript',
  ],
  [
    '大纲项 URI 为 javascript:',
    basic({
      catalogExtra: '/Outlines 14 0 R',
      extra: [OUTLINES, { num: 15, body: '<< /Title (Intro) /Parent 14 0 R /A << /S /URI /URI (javascript:alert\\(1\\)) >> >>' }],
    }),
    'uri_javascript',
  ],
  [
    'EmbeddedFiles 附件',
    basic({
      catalogExtra: '/Names << /EmbeddedFiles 16 0 R >>',
      extra: [
        { num: 16, body: '<< /Names [(payload.exe) 17 0 R] >>' },
        { num: 17, body: '<< /Type /Filespec /F (payload.exe) /UF (payload.exe) /EF << /F 18 0 R >> >>' },
        { num: 18, body: '<< /Type /EmbeddedFile /Length 5 >>\nstream\nhello\nendstream' },
      ],
    }),
    'embedded_file',
  ],
  [
    '加密文档（trailer 带 /Encrypt）',
    basic({
      trailerExtra: '/Encrypt 19 0 R /ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>]',
      extra: [{ num: 19, body: `<< /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <${'11'.repeat(32)}> /U <${'22'.repeat(32)}> >>` }],
    }),
    'encrypted',
  ],
  ['损坏数据（不是 PDF 结构）', new Uint8Array(Buffer.from('this is definitely not a pdf file, just text\n'.repeat(5))), 'parse_error'],
  [
    'r4-E：对象流 "stream%" 后 300 字节注释再换行，藏 OpenAction JavaScript',
    hiddenOpenAction('/Filter /FlateDecode', deflateSync(OBJSTM_RAW), `%${'x'.repeat(300)}\n`),
    'javascript',
  ],
  [
    'r4-E2：对象流 "stream " 后 300 字节杂字节再换行，藏 OpenAction JavaScript',
    hiddenOpenAction('/Filter /FlateDecode', deflateSync(OBJSTM_RAW), ` ${'x'.repeat(300)}\n`),
    'javascript',
  ],
  [
    '对象流（交叉引用流登记）里藏 OpenAction JavaScript',
    basic({ catalogExtra: '/OpenAction 10 0 R', compressed: [{ num: 10, body: JS_ACTION }], xref: 'stream' }),
    'javascript',
  ],
  [
    '过滤器链 [/FlateDecode /ASCII85Decode] 的对象流藏 JavaScript',
    hiddenOpenAction('/Filter [/FlateDecode /ASCII85Decode]', deflateSync(latin1(ascii85(OBJSTM_RAW)))),
    'javascript',
  ],
  [
    'PNG 预测器（/Predictor 12）的对象流藏 JavaScript',
    hiddenOpenAction('/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 11 >>', deflateSync(pngSub(OBJSTM_RAW, 11))),
    'javascript',
  ],
  [
    '间接 /Filter（/Filter 60 0 R）的对象流藏 JavaScript',
    hiddenOpenAction('/Filter 60 0 R', deflateSync(OBJSTM_RAW), '\n', [{ num: 60, body: '/FlateDecode' }]),
    'javascript',
  ],
]
type PdfScanVerdictKind = Extract<PdfScanVerdict, { safe: false }>['findings'][number]['kind']

const BENIGN: Array<[string, Uint8Array]> = [
  ['只有文字的单页 PDF', basic()],
  ['带交叉引用流和对象流的正常 PDF', basic({ compressed: [{ num: 20, body: '<< /Producer (unit test) >>' }], xref: 'stream', trailerExtra: '/Info 20 0 R' })],
  [
    '带普通 https 链接注释的 PDF',
    basic({
      pageExtra: '/Annots [12 0 R]',
      extra: [{ num: 12, body: '<< /Type /Annot /Subtype /Link /Rect [0 0 100 100] /A << /S /URI /URI (https://example.com/catalog) >> >>' }],
    }),
  ],
]

const T = 60_000

function expectUnsafe(v: PdfScanVerdict, kind: PdfScanVerdictKind, label: string): void {
  expect(v.safe, `${label} 应判不安全`).toBe(false)
  if (v.safe) return
  expect(typeof v.reason, label).toBe('string')
  expect(v.reason.length, `${label} reason 不应为空`).toBeGreaterThan(0)
  expect(Array.isArray(v.findings), label).toBe(true)
  expect(
    v.findings.map((f) => f.kind),
    `${label} findings 应含 ${kind}`,
  ).toContain(kind)
  for (const f of v.findings) expect(typeof f.where, `${label} finding.where`).toBe('string')
}

describe('FU-M-I6-PDF-NORMALIZE · createPdfjsActiveContentScanner 拦截主动内容', () => {
  for (const [label, bytes, kind] of UNSAFE) {
    it(
      `${label} → safe:false，findings 含 ${kind}`,
      async () => {
        const scanner = createPdfjsActiveContentScanner()
        const v = await scanner.scan(bytes.slice())
        expectUnsafe(v, kind, label)
      },
      T,
    )
  }
})

describe('FU-M-I6-PDF-NORMALIZE · 不误杀正常 PDF', () => {
  for (const [label, bytes] of BENIGN) {
    it(
      `${label} → safe:true 且 pages ≥ 1`,
      async () => {
        const v = await createPdfjsActiveContentScanner().scan(bytes.slice())
        expect(v, label).toEqual({ safe: true, pages: 1 })
      },
      T,
    )
  }

  it(
    '三页正常 PDF → safe:true，pages 为 3',
    async () => {
      const v = await createPdfjsActiveContentScanner().scan(multiPage(3))
      expect(v).toEqual({ safe: true, pages: 3 })
    },
    T,
  )
})

describe('FU-M-I6-PDF-NORMALIZE · 资源上限', () => {
  it(
    '超过 maxBytes → safe:false，findings 含 too_large',
    async () => {
      const bytes = basic()
      const v = await createPdfjsActiveContentScanner().scan(bytes, { maxBytes: bytes.byteLength - 1 })
      expectUnsafe(v, 'too_large', 'maxBytes')
    },
    T,
  )

  it(
    '恰好等于 maxBytes 不判 too_large',
    async () => {
      const bytes = basic()
      const v = await createPdfjsActiveContentScanner().scan(bytes, { maxBytes: bytes.byteLength })
      expect(v).toEqual({ safe: true, pages: 1 })
    },
    T,
  )

  it(
    'timeoutMs = 1 扫描 400 页 PDF → safe:false，findings 含 timeout，且很快返回不卡住',
    async () => {
      const big = multiPage(400)
      const started = Date.now()
      const v = await createPdfjsActiveContentScanner().scan(big, { timeoutMs: 1 })
      const elapsed = Date.now() - started
      expectUnsafe(v, 'timeout', 'timeoutMs=1')
      expect(elapsed, '超时后应立即终止 Worker 并返回').toBeLessThan(5_000)
    },
    T,
  )

  it(
    '超时之后同一扫描器仍可正常扫描下一个文件',
    async () => {
      const scanner = createPdfjsActiveContentScanner()
      const first = await scanner.scan(multiPage(400), { timeoutMs: 1 })
      expect(first.safe).toBe(false)
      const second = await scanner.scan(basic())
      expect(second).toEqual({ safe: true, pages: 1 })
    },
    T,
  )
})

describe('FU-M-I6-PDF-NORMALIZE · 结果确定、不改输入', () => {
  it(
    '同一恶意输入扫描 3 次结果完全一致',
    async () => {
      const scanner = createPdfjsActiveContentScanner()
      const bytes = hiddenOpenAction('/Filter /FlateDecode', deflateSync(OBJSTM_RAW), `%${'x'.repeat(300)}\n`)
      const results: PdfScanVerdict[] = []
      for (let i = 0; i < 3; i += 1) results.push(await scanner.scan(bytes))
      expect(results[0]?.safe).toBe(false)
      expect(results[1]).toEqual(results[0])
      expect(results[2]).toEqual(results[0])
    },
    T,
  )

  it(
    '同一正常输入扫描 3 次结果完全一致',
    async () => {
      const scanner = createPdfjsActiveContentScanner()
      const bytes = basic()
      const results: PdfScanVerdict[] = []
      for (let i = 0; i < 3; i += 1) results.push(await scanner.scan(bytes))
      for (const r of results) expect(r).toEqual({ safe: true, pages: 1 })
    },
    T,
  )

  it(
    '扫描不修改调用方传入的字节',
    async () => {
      const bytes = basic({ catalogExtra: '/OpenAction 10 0 R', extra: [JS_OBJ] })
      const copy = Uint8Array.from(bytes)
      await createPdfjsActiveContentScanner().scan(bytes)
      expect(bytes.byteLength).toBe(copy.byteLength)
      expect(Buffer.from(bytes).equals(Buffer.from(copy))).toBe(true)
    },
    T,
  )
})
