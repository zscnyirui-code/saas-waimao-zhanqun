// FIX-M-I6-C 第三轮复审变异测试（J2-03，非实现方编写）：正则回溯拒绝服务、误拦与仍须拦截的写法。
// 依据：docs/engineering/fix-m-i6-c-spec.md 第 A‴ 节：
//   1 注释先线性替换为空白，正则不得回溯；任何 PDF 参数检查在 100ms 量级完成（本测试用 500ms 宽松阈值）；
//   2 /Colors、/BitsPerComponent 只在 /DecodeParms 或 /DP 字典内判断，bpp = ceil(Colors×BPC/8)，支持 Colors 1–4、BPC 8/16，
//     其他组合（BPC 1、2、4）与预测器同时出现失败关闭；图像字典自身的 /BitsPerComponent 不参与判断；
//   3 列宽种数上限 64；4 不按行尾失败关闭，每个 stream 关键字在“跳过空白后”和“其后第一个换行之后”各试一次 zlib 头；
//   5 缩写过滤器名在内联图像 BI … ID 段内不算，其他位置仍失败关闭。
// 回溯用例在子进程里跑并设硬超时：灾难性回溯是同步死循环，vitest 的用例超时打断不了。
// 注入的 inflate：inflateSync(d, { maxOutputLength: max, finishFlush: Z_SYNC_FLUSH })。纯函数测试，不连库、不联网。

import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { constants, deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { inspectUploadContent } from '../src/index.ts'

type Inflate = (data: Uint8Array, maxOutputBytes: number) => Uint8Array
const inflate: Inflate = (d, max) => inflateSync(d, { maxOutputLength: max, finishFlush: constants.Z_SYNC_FLUSH })

const enc = (s: string) => Buffer.from(s, 'latin1')
const RAW = enc('1 0 << /S /JavaScript /JS (app.alert(1)) >>')

const pdf = (parts: Array<string | Uint8Array>) =>
  new Uint8Array(Buffer.concat([enc('%PDF-1.7\n'), ...parts.map((p) => (typeof p === 'string' ? enc(p) : Buffer.from(p)))]))
const stm = (n: number, dict: string, data: Uint8Array, kw = 'stream\n'): Array<string | Uint8Array> => [
  `${n} 0 obj\n<< ${dict} /Length ${data.byteLength} >>\n${kw}`,
  data,
  '\nendstream\nendobj\n',
]

function inspect(bytes: Uint8Array, withInflate = true) {
  const input: Record<string, unknown> = { fileName: 'a.pdf', declaredMime: 'application/pdf', bytes }
  if (withInflate) input.inflate = inflate
  return inspectUploadContent(input as Parameters<typeof inspectUploadContent>[0])
}

/** PNG Sub 预测器编码：rowBytes 每行字节数，bpp 每像素字节数 */
function pngSub(raw: Buffer, rowBytes: number, bpp: number): Buffer {
  const rows = Math.ceil(raw.length / rowBytes)
  const r = Buffer.alloc(rows * rowBytes, 0x20)
  raw.copy(r)
  const out = Buffer.alloc(rows * (rowBytes + 1))
  for (let y = 0; y < rows; y += 1) {
    out[y * (rowBytes + 1)] = 1
    for (let i = 0; i < rowBytes; i += 1) {
      const x = r[y * rowBytes + i] as number
      const a = i >= bpp ? (r[y * rowBytes + i - bpp] as number) : 0
      out[y * (rowBytes + 1) + 1 + i] = (x - a) & 0xff
    }
  }
  return out
}

const XREF = stm(20, '/Type /XRef /W [1 3 1] /Filter /FlateDecode /DecodeParms << /Columns 5 /Predictor 12 >>', deflateSync(Buffer.alloc(60)))

describe('FIX-M-I6-C 复审三 A‴.1 · 正则不回溯（子进程硬超时）', () => {
  const PCT = '%'.repeat(64)
  const samples: Array<[string, string]> = [
    ['/F + 64 个 %', `1 0 obj << /F ${PCT}x >> endobj\n`],
    ['/Predictor 12 + 64 个 %', `1 0 obj << /Predictor 12 ${PCT}x >> endobj\n`],
    ['/Columns + 64 个 %', `1 0 obj << /Columns ${PCT}x >> endobj\n`],
    ['/F 1 + 64 个 %', `1 0 obj << /F 1 ${PCT}x >> endobj\n`],
    ['/DecodeParms + 64 个 %', `1 0 obj << /DecodeParms ${PCT}x >> endobj\n`],
    ['/Filter + 64 个 %', `1 0 obj << /Filter ${PCT}x >> endobj\n`],
  ]
  const modPath = fileURLToPath(new URL('../src/net-safety.ts', import.meta.url))
  const script = `
import { inflateSync, constants } from 'node:zlib'
import { inspectUploadContent } from ${JSON.stringify(modPath)}
const inflate = (d, m) => inflateSync(d, { maxOutputLength: m, finishFlush: constants.Z_SYNC_FLUSH })
const samples = JSON.parse(process.argv[1])
const run = (body) => inspectUploadContent({ fileName: 'a.pdf', declaredMime: 'application/pdf', bytes: new Uint8Array(Buffer.from(body, 'latin1')), inflate })
run('%PDF-1.7\\n1 0 obj << /Type /Catalog >> endobj\\n')
const out = []
for (const [label, body] of samples) {
  const t = performance.now()
  run('%PDF-1.7\\n' + body)
  out.push({ label, ms: performance.now() - t })
  process.stdout.write(JSON.stringify(out[out.length - 1]) + '\\n')
}
`

  it('每个样本注入 inflate 时 < 500ms；整体 20 秒内必须结束', () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script, JSON.stringify(samples)], { encoding: 'utf8', timeout: 20000 })
    const done = r.stdout
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as { label: string; ms: number })
    expect(r.signal, `子进程被超时杀掉，已完成：${JSON.stringify(done)}；stderr：${r.stderr.slice(0, 500)}`).toBeNull()
    expect(r.status, r.stderr.slice(0, 500)).toBe(0)
    expect(done.map((d) => d.label)).toEqual(samples.map(([l]) => l))
    for (const d of done) expect(d.ms, d.label).toBeLessThan(500)
  }, 30000)
})

describe('FIX-M-I6-C 复审三 · 不误拦（safe:true）', () => {
  const cases: Array<[string, Uint8Array]> = [
    ['FP1 只有 xref 流（/Predictor 12）', pdf(XREF)],
    [
      'FP2 PNG 彩色图 /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns 4',
      pdf(
        stm(
          6,
          '/Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns 4 >>',
          deflateSync(Buffer.alloc(52)),
        ),
      ),
    ],
    [
      'FP3 xref 流 /Predictor 12 + /BitsPerComponent 1 蒙版图像',
      pdf([
        ...stm(7, '/Type /XObject /Subtype /Image /Width 8 /Height 8 /ImageMask true /BitsPerComponent 1 /Filter /FlateDecode', deflateSync(Buffer.alloc(8))),
        ...XREF,
      ]),
    ],
    [
      'FP3b xref 流 /Predictor 12 + 16 位灰度图像（图像字典 /BitsPerComponent 16）',
      pdf([
        ...stm(
          8,
          '/Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceGray /BitsPerComponent 16 /Filter /FlateDecode',
          deflateSync(Buffer.alloc(32)),
        ),
        ...XREF,
      ]),
    ],
    [
      'FP3c 16 位图像带预测器（/DecodeParms 内 /BitsPerComponent 16，Colors 1）',
      pdf(
        stm(
          8,
          '/Subtype /Image /Width 4 /Height 2 /BitsPerComponent 16 /Filter /FlateDecode /DecodeParms << /Predictor 15 /BitsPerComponent 16 /Columns 4 >>',
          deflateSync(Buffer.alloc(18)),
        ),
      ),
    ],
    ['FP4 /Title (Live stream guide)', pdf(['1 0 obj << /Title (Live stream guide) >> endobj\n'])],
    ['FP5 内容流里的内联图像 BI … /F /AHx ID … EI', pdf(stm(4, '/Filter /FlateDecode', deflateSync(enc('q BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 00> EI Q'))))],
    [
      'FP7 未压缩 XMP 里 "data stream for"',
      pdf(stm(9, '/Type /Metadata /Subtype /XML', enc('<x:xmpmeta><dc:description>data stream for</dc:description></x:xmpmeta>'))),
    ],
  ]
  for (const n of [17, 64]) {
    const imgs = Array.from({ length: n }, (_, i) =>
      stm(
        30 + i,
        `/Subtype /Image /Width ${100 + i} /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode /DecodeParms << /Predictor 15 /Columns ${100 + i} >>`,
        deflateSync(Buffer.alloc(101 + i)),
      ),
    ).flat()
    cases.push([`FP6 ${n} 张不同宽度带预测器的灰度图`, pdf(imgs)])
  }
  for (const [label, bytes] of cases) {
    it(label, () => {
      const v = inspect(bytes)
      expect(v.safe, `${label}：${v.reason ?? ''}`).toBe(true)
    })
  }
  // 本条原期望 safe:true（A‴.5 的 BI … ID 豁免）；A⁗.2 规定豁免只用于解出的内容、原文里不豁免，
  // 未压缩内容流里的内联图像缩写过滤器因此被拦，作为已知误拦记录在规格 A⁗.3。协调方裁定由非实现方改写。
  it('FP5b 未压缩内容流里的内联图像 /F /A85 → safe:false（A⁗.2 取代，已知误拦）', () => {
    expect(inspect(pdf(stm(4, '', enc('q BI /W 1 /H 1 /BPC 8 /CS /G /F /A85 ID !!~> EI Q')))).safe).toBe(false)
  })
})

describe('FIX-M-I6-C 复审三 · 仍要拦（safe:false）', () => {
  const cols3 = 15 // Colors 3：每行 45 字节，bpp 3
  const colsBpc16 = 22 // BPC 16：每行 44 字节，bpp 2
  const hidden: Array<[string, Uint8Array]> = [
    [
      '/Colors 3 /BitsPerComponent 8 PNG 预测器（bpp=3）还原后藏 /JS',
      pdf(
        stm(
          5,
          `/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 3 /BitsPerComponent 8 /Columns ${cols3} >>`,
          deflateSync(pngSub(RAW, cols3 * 3, 3)),
        ),
      ),
    ],
    [
      '/BitsPerComponent 16 /Colors 1 预测器（bpp=2）还原后藏 /JS',
      pdf(
        stm(
          5,
          `/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /DecodeParms << /Predictor 12 /BitsPerComponent 16 /Columns ${colsBpc16} >>`,
          deflateSync(pngSub(RAW, colsBpc16 * 2, 2)),
        ),
      ),
    ],
    ['"stream%c\\n" + zlib 藏 /JS', pdf(stm(5, '/Filter /FlateDecode', deflateSync(RAW), 'stream%c\n'))],
    ['"stream\\f\\n" + zlib 藏 /JS', pdf(stm(5, '/Filter /FlateDecode', deflateSync(RAW), 'stream\f\n'))],
    ['"stream\\t\\n" + zlib 藏 /JS', pdf(stm(5, '/Filter /FlateDecode', deflateSync(RAW), 'stream\t\n'))],
    ['">>stream\\n" 无空白 + zlib 藏 /JS', pdf(['5 0 obj\n<</Filter/FlateDecode>>stream\n', deflateSync(RAW), '\nendstream\nendobj\n'])],
    ['"stream\\r" 只有 CR + zlib 藏 /JS', pdf(['5 0 obj\n<</Filter/FlateDecode>>stream\r', deflateSync(RAW), '\nendstream\nendobj\n'])],
    ['">>\\0stream\\n" + zlib 藏 /JS', pdf(['5 0 obj\n<</Filter/FlateDecode>>\0stream\n', deflateSync(RAW), '\nendstream\nendobj\n'])],
    ['普通流 /Filter /AHx 藏 /JS（不在 BI … ID 内）', pdf(stm(5, '/Filter /AHx', enc(`${RAW.toString('hex')}>`)))],
  ]
  for (const [label, bytes] of hidden) {
    it(label, () => {
      expect(inspect(bytes, false).safe, `${label}：不传 inflate 时原文看不出（夹具自检）`).toBe(true)
      expect(inspect(bytes).safe, label).toBe(false)
    })
  }

  for (const bpc of [1, 2, 4]) {
    it(`带预测器的 /BitsPerComponent ${bpc}（解码参数字典内）→ 失败关闭`, () => {
      const bytes = pdf(stm(5, `/Filter /FlateDecode /DecodeParms << /Predictor 12 /BitsPerComponent ${bpc} /Columns 8 >>`, deflateSync(Buffer.alloc(18))))
      expect(inspect(bytes).safe).toBe(false)
    })
  }

  it('带预测器的 /Colors 5（超出 1–4）→ 失败关闭', () => {
    const bytes = pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Colors 5 /Columns 8 >>', deflateSync(Buffer.alloc(41))))
    expect(inspect(bytes).safe).toBe(false)
  })

  it('列宽种数超过 64（65 种）→ 失败关闭', () => {
    const parts = Array.from({ length: 65 }, (_, i) =>
      stm(30 + i, `/Filter /FlateDecode /DecodeParms << /Predictor 15 /Columns ${100 + i} >>`, deflateSync(Buffer.alloc(101 + i))),
    ).flat()
    expect(inspect(pdf(parts)).safe).toBe(false)
  })
})
