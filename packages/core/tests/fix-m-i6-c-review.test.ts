// FIX-M-I6-C 安全预审后的变异测试（J2-03，非实现方编写）：PDF 压缩流检查的绕过手法。
// 依据：docs/engineering/fix-m-i6-c-spec.md 第 A′ 节（取代 A.3 按字典识别过滤器的做法）：
//   逐个 stream 关键字尝试解压（不跳到 endstream）；解出内容做原文检查，十六进制文本先解码，按 PNG 预测器还原后再查；
//   非图像过滤器（/ASCIIHexDecode、/AHx、/ASCII85Decode、/A85、/LZWDecode、/LZW、/RunLengthDecode、/RL、/Crypt）、/Encrypt、
//   /Predictor 2 或间接引用、/Columns 间接引用或超过 16 种取值、stream 关键字超过 1000 个 → safe:false，原因“不支持的 PDF 编码”；线性耗时。
// 注入的 inflate 与接线方一致：inflateSync(d, { maxOutputLength: max, finishFlush: Z_SYNC_FLUSH })。
// 纯函数测试，不连数据库，不访问网络。

import { constants, deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { inspectUploadContent } from '../src/index.ts'

type Inflate = (data: Uint8Array, maxOutputBytes: number) => Uint8Array
const inflate: Inflate = (d, max) => inflateSync(d, { maxOutputLength: max, finishFlush: constants.Z_SYNC_FLUSH })

const enc = (s: string) => Buffer.from(s, 'latin1')
const PAYLOAD = '1 0 << /S /JavaScript /JS (app.alert(1)) >>'
const Z = deflateSync(enc(PAYLOAD))
const UNSUPPORTED = /不支持的 PDF 编码/

const pdf = (parts: Array<string | Uint8Array>) =>
  new Uint8Array(Buffer.concat([enc('%PDF-1.7\n'), ...parts.map((p) => (typeof p === 'string' ? enc(p) : Buffer.from(p)))]))
const objstm = (dictExtra: string, data: Uint8Array = Z, kw = 'stream\n'): Array<string | Uint8Array> => [
  `5 0 obj\n<< /Type /ObjStm /N 1 /First 4 ${dictExtra} /Length ${data.byteLength} >>\n${kw}`,
  data,
  '\nendstream\nendobj\n',
]

function inspect(bytes: Uint8Array, withInflate = true) {
  const input: Record<string, unknown> = { fileName: 'a.pdf', declaredMime: 'application/pdf', bytes }
  if (withInflate) input.inflate = inflate
  return inspectUploadContent(input as Parameters<typeof inspectUploadContent>[0])
}

/** PNG Sub 预测器（类型 1）编码一行 */
function pngSubRow(raw: Buffer): Buffer {
  const row = Buffer.alloc(raw.length + 1)
  row[0] = 1
  for (let i = 0; i < raw.length; i += 1) row[i + 1] = ((raw[i] as number) - (i ? (raw[i - 1] as number) : 0)) & 0xff
  return row
}

describe('FIX-M-I6-C 复审 A′.1 · 结构混淆绕过：注入 inflate 时一律 safe:false', () => {
  const cases: Array<[string, Uint8Array]> = [
    ['基线：Flate ObjStm 藏 /JS', pdf(objstm('/Filter /FlateDecode'))],
    ['注释里的假 "% stream\\n" 吞掉后面的 ObjStm', pdf(['% stream\n', ...objstm('/Filter /FlateDecode')])],
    ['前一个对象字符串里的 "(stream\\n)"', pdf(['1 0 obj\n<< /T (stream\n) >>\nendobj\n', ...objstm('/Filter /FlateDecode')])],
    ['字典里 /X (obj) 写在 /FlateDecode 之后', pdf(objstm('/Filter /FlateDecode /X (obj)'))],
    ['字典里名字含 obj（/Fooobj）', pdf(objstm('/Filter /FlateDecode /Fooobj 1'))],
    ['/FlateDecode 后塞 9000 字节字符串', pdf(objstm(`/Filter /FlateDecode /P (${'A'.repeat(9000)})`))],
    ['/Filter 7 0 R 间接引用', pdf(['7 0 obj\n/FlateDecode\nendobj\n', ...objstm('/Filter 7 0 R')])],
    ['/Filter /Fl 缩写', pdf(objstm('/Filter /Fl'))],
    ['stream 后跟空格再换行', pdf(objstm('/Filter /FlateDecode', Z, 'stream \n'))],
    ['stream 后跟 \\r\\n', pdf(objstm('/Filter /FlateDecode', Z, 'stream\r\n'))],
    ['没有任何 /Filter 声明的 zlib 数据', pdf(objstm(''))],
  ]
  for (const [label, bytes] of cases) {
    it(label, () => {
      expect(inspect(bytes, false).safe, `${label}：不传 inflate 时原文看不出（夹具自检）`).toBe(true)
      expect(inspect(bytes).safe, label).toBe(false)
    })
  }

  it('截断的 zlib 流（缺 Adler 校验与结尾）也能按已解出部分拦截', () => {
    const truncated = Z.subarray(0, Z.byteLength - 4)
    const bytes = pdf(objstm('/Filter /FlateDecode', truncated))
    expect(inspect(bytes).safe).toBe(false)
  })
})

describe('FIX-M-I6-C 复审 A′.2 · 过滤器链与预测器', () => {
  it('[/FlateDecode /ASCIIHexDecode] 链：解出的十六进制文本里藏 /JS → safe:false', () => {
    const hex = deflateSync(enc(`${Buffer.from(PAYLOAD).toString('hex')}>`))
    expect(inspect(pdf(objstm('/Filter [/FlateDecode /ASCIIHexDecode]', hex))).safe).toBe(false)
  })

  it('PNG Sub 预测器 /DecodeParms << /Predictor 12 /Columns n >> 藏 /JS → safe:false', () => {
    const raw = enc(PAYLOAD)
    const bytes = pdf(objstm(`/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${raw.length} >>`, deflateSync(pngSubRow(raw))))
    expect(inspect(bytes, false).safe, '夹具自检').toBe(true)
    expect(inspect(bytes).safe).toBe(false)
  })

  it('PNG Sub 预测器 /Columns 8 多行藏 /JS → safe:false', () => {
    const raw = enc(PAYLOAD.padEnd(Math.ceil(PAYLOAD.length / 8) * 8, ' '))
    const rows: Buffer[] = []
    for (let i = 0; i < raw.length; i += 8) rows.push(pngSubRow(raw.subarray(i, i + 8)))
    const bytes = pdf(objstm('/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 8 >>', deflateSync(Buffer.concat(rows))))
    expect(inspect(bytes, false).safe, '夹具自检').toBe(true)
    expect(inspect(bytes).safe).toBe(false)
  })
})

describe('FIX-M-I6-C 复审 A′.3 · 不支持的编码失败关闭，原因含“不支持的 PDF 编码”', () => {
  const hexPayload = enc(`${Buffer.from(PAYLOAD).toString('hex')}>`)
  const benign = deflateSync(enc('1 0 << /Type /Page >>'))
  const cases: Array<[string, Uint8Array]> = [
    ['仅 /ASCIIHexDecode', pdf(objstm('/Filter /ASCIIHexDecode', hexPayload))],
    ['仅 /AHx', pdf(objstm('/Filter /AHx', hexPayload))],
    ['[/ASCIIHexDecode /FlateDecode]', pdf(objstm('/Filter [/ASCIIHexDecode /FlateDecode]', enc(`${Buffer.from(Z).toString('hex')}>`)))],
    ['仅 /ASCII85Decode', pdf(objstm('/Filter /ASCII85Decode', enc('9jqo^BlbD-BleB1DJ+*+F(f,q~>')))],
    ['仅 /A85', pdf(objstm('/Filter /A85', enc('9jqo^BlbD-BleB1DJ+*+F(f,q~>')))],
    ['仅 /LZWDecode', pdf(objstm('/Filter /LZWDecode', enc('\x80\x0b\x60\x50\x22\x0c\x0c\x85\x01')))],
    ['仅 /LZW', pdf(objstm('/Filter /LZW', enc('\x80\x0b\x60\x50\x22\x0c\x0c\x85\x01')))],
    ['仅 /RunLengthDecode', pdf(objstm('/Filter /RunLengthDecode', enc('\x05hello\x80')))],
    ['仅 /RL', pdf(objstm('/Filter /RL', enc('\x05hello\x80')))],
    ['/Crypt 过滤器', pdf(objstm('/Filter /Crypt', benign))],
    ['#xx 转义写法 /ASCIIHe#78Decode', pdf(objstm('/Filter /ASCIIHe#78Decode', hexPayload))],
    ['#xx 转义写法 /L#5aWDecode', pdf(objstm('/Filter /L#5aWDecode', enc('\x80\x0b\x60')))],
    ['trailer 里有 /Encrypt（加密 PDF）', pdf([...objstm('/Filter /FlateDecode', benign), 'trailer\n<< /Root 1 0 R /Encrypt 9 0 R >>\n%%EOF\n'])],
    ['/Predictor 2（TIFF 预测器）', pdf(objstm('/Filter /FlateDecode /DecodeParms << /Predictor 2 /Columns 8 >>', benign))],
    ['/Predictor 间接引用', pdf(objstm('/Filter /FlateDecode /DecodeParms << /Predictor 9 0 R /Columns 8 >>', benign))],
    ['/Columns 间接引用', pdf(objstm('/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 9 0 R >>', benign))],
  ]
  for (const [label, bytes] of cases) {
    it(label, () => {
      const v = inspect(bytes)
      expect(v.safe, label).toBe(false)
      expect(v.reason ?? '', label).toMatch(UNSUPPORTED)
    })
  }

  // 原为“超过 16 个（17 个）”；A‴.3 把列宽种数上限提到 64（按声明取值计数，默认 1 不占名额），改为 65 种取值。
  it('/Columns 不同取值超过 64 个（65 个） → safe:false（A‴.3）', () => {
    const parts: Array<string | Uint8Array> = []
    for (let c = 1; c <= 65; c += 1) {
      parts.push(
        `${c + 10} 0 obj\n<< /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${c} >> /Length ${benign.byteLength} >>\nstream\n`,
        benign,
        '\nendstream\nendobj\n',
      )
    }
    const v = inspect(pdf(parts))
    expect(v.safe).toBe(false)
    expect(v.reason ?? '').toMatch(UNSUPPORTED)
  })

  it('stream 关键字超过 1000 个（1001 个，非 Flate）→ safe:false', () => {
    const v = inspect(pdf(['stream\nBT (x) Tj ET\nendstream\n'.repeat(1001)]))
    expect(v.safe).toBe(false)
    expect(v.reason ?? '').toMatch(UNSUPPORTED)
  })

  it('对照：恰好 1000 个 stream 关键字（非 Flate、内容正常）→ safe:true', () => {
    expect(inspect(pdf(['stream\nBT (x) Tj ET\nendstream\n'.repeat(1000)])).safe).toBe(true)
  })
})

describe('FIX-M-I6-C 复审 A′.4 · 线性耗时', () => {
  const MiB = 1024 * 1024
  for (const prefix of ['', '1 0 obj\n']) {
    it(`2 MiB 重复 "stream\\nendstream\\n"${prefix ? '（前面有 obj）' : ''}：2 秒内返回且 safe:false`, () => {
      const unit = 'stream\nendstream\n'
      const body = `%PDF-1.7\n${prefix}${unit.repeat(Math.ceil((2 * MiB) / unit.length))}`
      const bytes = new Uint8Array(enc(body))
      const t = performance.now()
      const v = inspect(bytes)
      expect(performance.now() - t).toBeLessThan(2000)
      expect(v.safe).toBe(false)
    }, 20000)
  }

  it('2 MiB 内全是假 stream 关键字（不带 endstream，前面是注释）：2 秒内返回', () => {
    const bytes = new Uint8Array(enc(`%PDF-1.7\n${'% stream x\n'.repeat(Math.ceil((2 * MiB) / 11))}`))
    const t = performance.now()
    const v = inspect(bytes)
    expect(performance.now() - t).toBeLessThan(2000)
    expect(v.safe).toBe(false)
  }, 20000)
})

describe('FIX-M-I6-C 复审 · 不误杀', () => {
  it('带 /Type /XRef /DecodeParms << /Columns 5 /Predictor 12 >> 交叉引用流与普通 Flate 文字流的 PDF → safe:true', () => {
    // 交叉引用流：每行 5 字节（类型 1、偏移 3 字节、代号 1 字节），PNG Up 预测器（类型 2）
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
      `4 0 obj\n<< /Length ${text.byteLength} /Filter /FlateDecode >>\nstream\n`,
      text,
      '\nendstream\nendobj\n',
      `5 0 obj\n<< /Type /XRef /Size 5 /W [1 3 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Columns 5 /Predictor 12 >> /Length ${xref.byteLength} >>\nstream\n`,
      xref,
      '\nendstream\nendobj\nstartxref\n200\n%%EOF\n',
    ])
    expect(inspect(bytes)).toEqual({ safe: true })
  })

  it('正常 Flate ObjStm 与 /JSON 名字 → safe:true', () => {
    expect(inspect(pdf(objstm('/Filter /FlateDecode', deflateSync(enc('1 0 << /Type /Page /JSON (x) >>')))))).toEqual({ safe: true })
  })

  it('同一份绕过样本重复检查 3 次结果一致（无跨调用状态）', () => {
    const bytes = pdf(['% stream\n', ...objstm('/Filter /FlateDecode')])
    for (let i = 0; i < 3; i += 1) expect(inspect(bytes).safe).toBe(false)
  })
})
