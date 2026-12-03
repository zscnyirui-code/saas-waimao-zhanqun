// FIX-M-I6-C 第二轮复审变异测试（J2-03，非实现方编写）：PDF 压缩流检查的剩余绕过。
// 依据：docs/engineering/fix-m-i6-c-spec.md 第 A″ 节 1–6：
//   1 多级 Flate 最多解 3 层，第 4 层仍是 zlib 头即失败关闭；2 解出内容同样过 A′.3 失败关闭检查，/Columns 并入列宽集合；
//   3 /Filter、/F、/DecodeParms、/DP 的值是间接引用 N G R 时失败关闭；
//   4 数字按 [+-]?\d+(\.\d*)? 解析，名字与值之间可有空白和 % 注释；/Predictor 不是 1、10–15 失败关闭；/Columns 不在 1..65536 失败关闭；
//     有 /Predictor 时 /Colors≠1 或 /BitsPerComponent≠8 失败关闭；
//   5 stream 关键字到换行之间出现空格、CR、LF 以外的字节失败关闭；6 扫描预算 64 MiB，超出失败关闭（性能用例）。
// 注入的 inflate 与接线方一致：inflateSync(d, { maxOutputLength: max, finishFlush: Z_SYNC_FLUSH })。纯函数测试，不连库、不联网。

import { constants, deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { inspectUploadContent } from '../src/index.ts'

type Inflate = (data: Uint8Array, maxOutputBytes: number) => Uint8Array
const inflate: Inflate = (d, max) => inflateSync(d, { maxOutputLength: max, finishFlush: constants.Z_SYNC_FLUSH })

const enc = (s: string) => Buffer.from(s, 'latin1')
const RAW = enc('1 0 << /S /JavaScript /JS (app.alert(1)) >>')

const pdf = (parts: Array<string | Uint8Array>) =>
  new Uint8Array(Buffer.concat([enc('%PDF-1.7\n'), ...parts.map((p) => (typeof p === 'string' ? enc(p) : Buffer.from(p)))]))
const stm = (num: number, dict: string, data: Uint8Array, kw = 'stream\n'): Array<string | Uint8Array> => [
  `${num} 0 obj\n<< ${dict} /Length ${data.byteLength} >>\n${kw}`,
  data,
  '\nendstream\nendobj\n',
]
const objstmWith = (num: number, body: string) => stm(num, '/Type /ObjStm /N 1 /First 5 /Filter /FlateDecode', deflateSync(enc(body)))
const OBJSTM = '/Type /ObjStm /N 1 /First 4'

function inspect(bytes: Uint8Array) {
  return inspectUploadContent({ fileName: 'a.pdf', declaredMime: 'application/pdf', bytes, inflate } as Parameters<typeof inspectUploadContent>[0])
}

/** PNG 预测器编码：rowBytes 每行字节数，bpp 每像素字节数，type 行类型（1 Sub） */
function png(raw: Buffer, rowBytes: number, bpp: number, type = 1): Buffer {
  const rows = Math.ceil(raw.length / rowBytes)
  const out = Buffer.alloc(rows * (rowBytes + 1))
  const r = Buffer.alloc(rows * rowBytes, 0x20)
  raw.copy(r)
  for (let y = 0; y < rows; y += 1) {
    out[y * (rowBytes + 1)] = type
    for (let i = 0; i < rowBytes; i += 1) {
      const x = r[y * rowBytes + i] as number
      const a = i >= bpp ? (r[y * rowBytes + i - bpp] as number) : 0
      out[y * (rowBytes + 1) + 1 + i] = (x - a) & 0xff
    }
  }
  return out
}

function a85(b: Buffer): string {
  let s = ''
  for (let i = 0; i < b.length; i += 4) {
    const ch = Buffer.alloc(4)
    b.copy(ch, 0, i, i + 4)
    let n = ch.readUInt32BE(0)
    const n2 = Math.min(4, b.length - i)
    const d: string[] = []
    for (let k = 0; k < 5; k += 1) {
      d.unshift(String.fromCharCode(33 + (n % 85)))
      n = Math.floor(n / 85)
    }
    s += d.join('').slice(0, n2 + 1)
  }
  return `${s}~>`
}

/** TIFF 预测器 2（每行 11 字节，按差分编码） */
const TIFF = Buffer.from(RAW.map((x, i) => (i % 11 ? (x - (RAW[i - 1] as number)) & 0xff : x)))

const nest = (data: Buffer, layers: number): Buffer => {
  let out = data
  for (let i = 0; i < layers; i += 1) out = deflateSync(out)
  return out
}

describe('FIX-M-I6-C 复审二 A″ · 绕过样本在注入 inflate 时一律 safe:false', () => {
  const cases: Array<[string, Uint8Array]> = [
    // A″.1 多级 Flate
    ['N1 [/FlateDecode /FlateDecode] 双层 Flate', pdf(stm(5, `${OBJSTM} /Filter [/FlateDecode /FlateDecode]`, nest(RAW, 2)))],
    ['三层 Flate 藏 /JS', pdf(stm(5, `${OBJSTM} /Filter [/FlateDecode /FlateDecode /FlateDecode]`, nest(RAW, 3)))],
    ['四层 Flate（第 4 层仍是 zlib 头）', pdf(stm(5, '/Filter [/FlateDecode /FlateDecode /FlateDecode /FlateDecode]', nest(enc('BT (ok) Tj ET'), 4)))],
    // A″.2 / A″.3 解出内容里的参数与间接引用
    [
      'N2 对象流里藏 /Predictor 12 /Columns 11，流用 /DecodeParms 9 0 R',
      pdf([
        ...objstmWith(8, '9 0 << /Predictor 12 /Columns 11 >>'),
        ...stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms 9 0 R`, deflateSync(png(RAW, 11, 1))),
      ]),
    ],
    [
      'N3 对象流里藏 [/FlateDecode /ASCII85Decode]，流用 /Filter 9 0 R',
      pdf([...objstmWith(8, '9 0 [/FlateDecode /ASCII85Decode]'), ...stm(5, `${OBJSTM} /Filter 9 0 R`, deflateSync(enc(a85(RAW))))]),
    ],
    [
      'N3b 对象流里藏 /Predictor 2（TIFF）',
      pdf([...objstmWith(8, '9 0 << /Predictor 2 /Columns 11 >>'), ...stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms 9 0 R`, deflateSync(TIFF))]),
    ],
    ['/DP 9 0 R 间接引用（缩写）', pdf(stm(5, `${OBJSTM} /Filter /Fl /DP 9 0 R`, deflateSync(png(RAW, 11, 1))))],
    ['/F 9 0 R 间接引用（内联缩写）', pdf(stm(5, `${OBJSTM} /F 9 0 R`, deflateSync(RAW)))],
    // A″.4 数字与注释
    [
      'N4 /Predictor +12 /Columns +11',
      pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms << /Predictor +12 /Columns +11 >>`, deflateSync(png(RAW, 11, 1)))),
    ],
    [
      'N4b /Predictor 12 /Columns +11',
      pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns +11 >>`, deflateSync(png(RAW, 11, 1)))),
    ],
    ['/Predictor +2（带符号的 TIFF）', pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms << /Predictor +2 /Columns 11 >>`, deflateSync(TIFF)))],
    ['/Predictor -12（负数）', pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor -12 /Columns 11 >>', deflateSync(enc('BT ET'))))],
    ['/Predictor 12.5（小数）', pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 12.5 /Columns 11 >>', deflateSync(enc('BT ET'))))],
    ['/Predictor 3（不在 1、10–15）', pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 3 /Columns 11 >>', deflateSync(enc('BT ET'))))],
    [
      'N5 /Columns 与值之间夹 % 注释',
      pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns %c\n11 >>`, deflateSync(png(RAW, 11, 1)))),
    ],
    [
      'N5b /Predictor 与值之间夹 % 注释',
      pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms << /Predictor %c\n12 /Columns 11 >>`, deflateSync(png(RAW, 11, 1)))),
    ],
    [
      'N6 /Colors 2（每像素 2 字节）',
      pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 2 /Columns 11 >>`, deflateSync(png(RAW, 22, 2)))),
    ],
    [
      'N6b /BitsPerComponent 16（每像素 2 字节）',
      pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms << /Predictor 12 /BitsPerComponent 16 /Columns 11 >>`, deflateSync(png(RAW, 22, 2)))),
    ],
    [
      'N7 /Columns 2000000（超 65536）',
      pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 2000000 >>`, deflateSync(png(RAW, 2000000, 1)))),
    ],
    ['/Columns 0', pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 0 >>', deflateSync(enc('BT ET'))))],
    ['/Columns 65537', pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 65537 >>', deflateSync(enc('BT ET'))))],
    // A″.5 stream 行尾
    [
      'N8 "stream\\t\\n" 加超过 512 字节的字典',
      pdf(stm(5, `${OBJSTM} /Filter /FlateDecode /P (${'A'.repeat(600)})`, Buffer.concat([enc('\t\n'), deflateSync(RAW)]), 'stream')),
    ],
    ['N8b "stream\\t\\n" 无填充', pdf(stm(5, `${OBJSTM} /Filter /FlateDecode`, Buffer.concat([enc('\t\n'), deflateSync(RAW)]), 'stream'))],
  ]
  for (const [label, bytes] of cases) {
    it(label, () => {
      expect(inspect(bytes).safe, label).toBe(false)
    })
  }

  // 本条原按 A″.5“行尾异常即失败关闭”期望 safe:false；A‴.4 取代 A″.5（不再按行尾失败关闭，改为在两个位置各试一次 zlib 头），
  // 内容正常的流因此应为 safe:true。所有者协调方裁定由非实现方改写。
  it('"stream\\f\\n"（换页符）+ 正常内容 → safe:true（A″.5 已被 A‴.4 取代）', () => {
    const bytes = pdf(stm(5, `${OBJSTM} /Filter /FlateDecode`, Buffer.concat([enc('\f\n'), deflateSync(enc('BT ET'))]), 'stream'))
    expect(inspect(bytes).safe).toBe(true)
  })
})

describe('FIX-M-I6-C 复审二 A″.6 · 扫描预算与耗时', () => {
  it('16 种列宽 × 5 个 8 MiB 流（约 40 KiB 文件）：3 秒内返回 safe:false', () => {
    const cols = Array.from({ length: 15 }, (_, i) => `${i} 0 obj << /DecodeParms << /Predictor 12 /Columns ${1000 + i} >> >> endobj\n`).join('')
    const big = deflateSync(Buffer.alloc(8 * 1024 * 1024 - 16, 0x41))
    const bytes = pdf([cols, ...[1, 2, 3, 4, 5].flatMap((n) => stm(100 + n, '/Filter /FlateDecode', big))])
    expect(bytes.byteLength).toBeLessThan(128 * 1024)
    const t = performance.now()
    const v = inspect(bytes)
    expect(performance.now() - t).toBeLessThan(3000)
    expect(v.safe).toBe(false)
  }, 30000)
})

describe('FIX-M-I6-C 复审二 · 不误杀', () => {
  it('带 /Type /XRef /DecodeParms << /Columns 5 /Predictor 12 >> 交叉引用流与普通 Flate 文字流的 PDF → safe:true', () => {
    const entries = [
      [0, 0, 0, 0, 255],
      [1, 0, 0, 15, 0],
      [1, 0, 0, 80, 0],
      [1, 0, 0, 160, 0],
      [1, 0, 1, 10, 0],
    ]
    let prev = [0, 0, 0, 0, 0]
    const rows: number[] = []
    for (const e of entries) {
      rows.push(2, ...e.map((b, i) => (b - (prev[i] as number)) & 0xff))
      prev = e
    }
    const xref = deflateSync(Buffer.from(rows))
    const text = deflateSync(enc('BT /F1 24 Tf 72 720 Td (Stainless steel valve, ISO 9001, DN50) Tj ET\n'))
    const bytes = pdf([
      '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n',
      ...stm(4, '/Filter /FlateDecode', text),
      ...stm(5, '/Type /XRef /Size 5 /W [1 3 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Columns 5 /Predictor 12 >>', xref),
      'startxref\n200\n%%EOF\n',
    ])
    expect(inspect(bytes)).toEqual({ safe: true })
  })

  it('stream 后跟 "\\r\\n" 与 " \\n" 的正常 Flate 流 → safe:true', () => {
    const text = deflateSync(enc('BT (ok) Tj ET'))
    expect(inspect(pdf([...stm(4, '/Filter /FlateDecode', text, 'stream\r\n'), ...stm(5, '/Filter /FlateDecode', text, 'stream \n')]))).toEqual({ safe: true })
  })

  it('双层 Flate 但内容正常 → safe:true', () => {
    expect(inspect(pdf(stm(5, '/Filter [/FlateDecode /FlateDecode]', nest(enc('BT (ok) Tj ET'), 2))))).toEqual({ safe: true })
  })

  it('没有 /Predictor 时的 /Colors 3 /BitsPerComponent 8 图像 → safe:true', () => {
    const img = deflateSync(Buffer.alloc(3 * 4 * 4, 0x80))
    expect(
      inspect(pdf(stm(6, '/Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode', img))),
    ).toEqual({
      safe: true,
    })
  })
})
