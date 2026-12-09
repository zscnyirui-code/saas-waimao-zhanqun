// FIX-M-I6-C-R2 独立验收测试（J2-03，非实现方编写）：PDF 压缩流检查 F1–F5 修复验收。
// 依据：docs/engineering/reviews/FIX-M-I6-C-cross-review.md 发现清单 F1–F5：
//   - F1（高）：PDF_SCAN_BUDGET_BYTES（64 MiB）预算检查必须前置，逐个扫描即释放，禁止先全量分配所有 pngUnpredict 变体导致 OOM/阻塞；
//   - F2（高）：pngUnpredict 必须还原末尾不满一整行 stride 的残行（包括 rows = 0 的纯残行与完整行后的尾随半行）；
//   - F3（高）：/Predictor、/Columns、/DecodeParms 参数提取在去注释前后均需覆盖，防前一流末尾 `%` 跨对象吞噬；
//   - F4（中）：/DecodeParms 边界支持嵌套字典 <<>>、字符串 (>>)、数组 [<<>> <<...>>] 及超 512 字节空白；未闭合且含 /Predictor 时失败关闭；
//   - F5（中）：/Filter /Fl 缩写声明搭配无 RFC 1950 头的 raw deflate 必须失败关闭。
// 纯函数测试，不连库、不联网。

import { constants, deflateRawSync, deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { inspectUploadContent } from '../src/index.ts'

type Inflate = (data: Uint8Array, maxOutputBytes: number) => Uint8Array
const inflate: Inflate = (d, max) => inflateSync(d, { maxOutputLength: max, finishFlush: constants.Z_SYNC_FLUSH })

const enc = (s: string) => Buffer.from(s, 'latin1')
const RAW_JS = enc('1 0 << /S /JavaScript /JS (app.alert(1)) >>')

const pdf = (parts: Array<string | Uint8Array>) =>
  new Uint8Array(Buffer.concat([enc('%PDF-1.7\n'), ...parts.map((p) => (typeof p === 'string' ? enc(p) : Buffer.from(p)))]))

const stm = (n: number, dict: string, data: Uint8Array): Array<string | Uint8Array> => [
  `${n} 0 obj\n<< ${dict} /Length ${data.byteLength} >>\nstream\n`,
  data,
  '\nendstream\nendobj\n',
]

function inspect(bytes: Uint8Array) {
  return inspectUploadContent({
    fileName: 'a.pdf',
    declaredMime: 'application/pdf',
    bytes,
    inflate,
  } as Parameters<typeof inspectUploadContent>[0])
}

/** 完整行 PNG Sub 编码：rowBytes 每行字节数，bpp 每像素字节数 */
function pngSubFull(raw: Buffer, rowBytes: number, bpp: number): Buffer {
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

/** 仅编码单行（可短于 rowBytes 的纯残行）PNG Sub（行类型 1） */
function pngSubPartialRow(raw: Buffer, bpp: number): Buffer {
  const out = Buffer.alloc(raw.length + 1)
  out[0] = 1
  for (let i = 0; i < raw.length; i += 1) {
    const x = raw[i] as number
    const a = i >= bpp ? (raw[i - bpp] as number) : 0
    out[1 + i] = (x - a) & 0xff
  }
  return out
}

/** 完整首行（无害数据）+ 尾随不满一整行的半行 PNG Up（行类型 2）差分编码 */
function pngUpWithTrailingPartialRow(firstRow: Buffer, partialPayload: Buffer): Buffer {
  const rowBytes = firstRow.length
  if (partialPayload.length >= rowBytes) throw new Error('partialPayload 必须短于 rowBytes')
  const out = Buffer.alloc(1 + rowBytes + 1 + partialPayload.length)
  // 第 0 行：PNG None（type = 0），存放无害参考字节
  out[0] = 0
  firstRow.copy(out, 1)
  // 第 1 行（残行）：PNG Up（type = 2），每字节与上一行同列做差
  out[1 + rowBytes] = 2
  for (let i = 0; i < partialPayload.length; i += 1) {
    out[1 + rowBytes + 1 + i] = ((partialPayload[i] as number) - (firstRow[i] as number)) & 0xff
  }
  return out
}

/** 完整首行（无害数据）+ 尾随不满一整行的半行 PNG Sub（行类型 1）差分编码 */
function pngSubWithTrailingPartialRow(firstRow: Buffer, partialPayload: Buffer, bpp = 1): Buffer {
  const rowBytes = firstRow.length
  if (partialPayload.length >= rowBytes) throw new Error('partialPayload 必须短于 rowBytes')
  const partial = pngSubPartialRow(partialPayload, bpp)
  const out = Buffer.alloc(1 + rowBytes + partial.length)
  out[0] = 0
  firstRow.copy(out, 1)
  partial.copy(out, 1 + rowBytes)
  return out
}

describe('FIX-M-I6-C-R2 · F1 扫描预算前置防 OOM 与主线程阻塞', () => {
  it('单流 2 MiB × 多种列宽与多种像素格式超过 64 MiB 预算：1500ms 内失败关闭且内存不爆炸', () => {
    // 构造 8 种合法像素格式（Colors 1..4 × BPC 8/16）与 40 种列宽（总计 8×41=328 变体 ≈ 656 MiB，远超 64 MiB 预算）
    const metaParts: string[] = []
    let objId = 10
    for (const colors of [1, 2, 3, 4]) {
      for (const bpc of [8, 16]) {
        metaParts.push(`${objId} 0 obj\n<< /DecodeParms << /Predictor 12 /Colors ${colors} /BitsPerComponent ${bpc} /Columns ${10 + objId} >> >>\nendobj\n`)
        objId += 1
      }
    }
    for (let i = 0; i < 32; i += 1) {
      metaParts.push(`${objId + i} 0 obj\n<< /DecodeParms << /Predictor 12 /Columns ${100 + i} >> >>\nendobj\n`)
    }
    const bigZero = Buffer.alloc(2 * 1024 * 1024)
    const compressed = deflateSync(bigZero)
    const bytes = pdf([...metaParts, ...stm(1, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 64 >>', compressed)])

    const beforeMem = process.memoryUsage()
    const start = performance.now()
    const verdict = inspect(bytes)
    const elapsedMs = performance.now() - start
    const afterMem = process.memoryUsage()

    const memGrowthBytes = afterMem.arrayBuffers - beforeMem.arrayBuffers + Math.max(0, afterMem.heapUsed - beforeMem.heapUsed)
    expect(verdict.safe).toBe(false)
    expect(elapsedMs, `耗时 ${elapsedMs.toFixed(1)}ms 超过 1500ms，疑似未前置预算提前中止`).toBeLessThan(1500)
    expect(memGrowthBytes, `内存增长 ${(memGrowthBytes / (1024 * 1024)).toFixed(1)} MiB 过高，疑似预分配全部变体`).toBeLessThan(200 * 1024 * 1024)
  })

  it('对照：正常小型预测器 PDF 仍返回 safe:true', () => {
    const harmless = deflateSync(Buffer.alloc(110))
    const bytes = pdf(stm(1, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 10 >>', harmless))
    expect(inspect(bytes)).toEqual({ safe: true })
  })
})

describe('FIX-M-I6-C-R2 · F2 pngUnpredict 残行还原（rows=0 与尾随半行）', () => {
  it('(a) /Predictor 12 /Columns 200 纯残行（rows=0，1 字节行类型 + 短于 200 字节差分编码 /JS）必须拦截', () => {
    // 使用 PNG Sub 差分编码，确保未还原的原流中不含明文 /JS，只能靠残行还原命中
    const partial = pngSubPartialRow(RAW_JS, 1)
    expect(partial.includes(enc('/JS'))).toBe(false)
    expect(partial.length).toBeLessThan(201)
    const bytes = pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 200 >>', deflateSync(partial)))
    expect(inspect(bytes).safe).toBe(false)
  })

  it('(a2) /Predictor 12 /Columns 200 纯残行 PNG Up（0x02）+ 短于 200 字节十六进制差分 /JS 载荷必须拦截', () => {
    // 验证 type=0x02 的纯残行同样被还原（用 PNG Up 首行 + 1 字节类型头构成 < 201 字节残行；此处构造 0x02 开头短流）
    const payload = enc('<2f4a5320286170702e616c65727428312929>')
    const partial = Buffer.concat([Buffer.from([0x02]), payload])
    expect(partial.length).toBeLessThan(201)
    const bytes = pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 200 >>', deflateSync(partial)))
    expect(inspect(bytes).safe).toBe(false)
  })

  it('(b1) /Predictor 12 /Columns 16 完整首行无害数据 + 尾随不满 17 字节半行 PNG Up（0x02）差分 /JS 必须拦截', () => {
    const firstRow = Buffer.from([0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x4b, 0x4c, 0x4d, 0x4e, 0x4f, 0x50])
    const partialJs = enc('<< /JS (1) >>') // 13 字节 < 16 字节
    const streamData = pngUpWithTrailingPartialRow(firstRow, partialJs)
    expect(streamData.includes(enc('/JS'))).toBe(false)
    const bytes = pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 16 >>', deflateSync(streamData)))
    expect(inspect(bytes).safe).toBe(false)
  })

  it('(b2) /Predictor 12 /Columns 16 完整首行无害数据 + 尾随不满 17 字节半行 PNG Sub（0x01）差分 /JavaScript 必须拦截', () => {
    const firstRow = Buffer.alloc(16, 0x20)
    const partialJs = enc('/JavaScript (1)') // 15 字节 < 16 字节
    const streamData = pngSubWithTrailingPartialRow(firstRow, partialJs, 1)
    expect(streamData.includes(enc('/JavaScript'))).toBe(false)
    const bytes = pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 16 >>', deflateSync(streamData)))
    expect(inspect(bytes).safe).toBe(false)
  })
})

describe('FIX-M-I6-C-R2 · F3 前一流末尾 % 跨对象吞噬防护', () => {
  it('(a) 前一流末尾紧跟 % 不换行接 /Predictor 2 对象：必须触发失败关闭', () => {
    const harmless = deflateSync(Buffer.alloc(24))
    const bytes = pdf([
      `4 0 obj\n<< /Length 1 >>\nstream\n%endstream endobj 5 0 obj << /Filter /FlateDecode /DecodeParms << /Predictor 2 /Columns 11 >> /Length ${harmless.length} >> stream\n`,
      harmless,
      '\nendstream\nendobj\n',
    ])
    expect(inspect(bytes).safe).toBe(false)
  })

  it('(b) 前一流末尾紧跟 % 不换行接 /Predictor 12 /Columns 11 且流内藏 PNG Sub 编码 /JS：必须拦截', () => {
    const encoded = pngSubFull(RAW_JS, 11, 1)
    expect(encoded.includes(enc('/JS'))).toBe(false)
    const z = deflateSync(encoded)
    const bytes = pdf([
      `4 0 obj\n<< /Length 1 >>\nstream\n%endstream endobj 5 0 obj << /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 11 >> /Length ${z.length} >> stream\n`,
      z,
      '\nendstream\nendobj\n',
    ])
    expect(inspect(bytes).safe).toBe(false)
  })
})

describe('FIX-M-I6-C-R2 · F4 /DecodeParms 字典边界与数组', () => {
  // Colors=3, BPC=8, Columns=10 => bpp=3, rowBytes=30
  const bpp3Js = pngSubFull(RAW_JS, 30, 3)
  const bpp3Zip = deflateSync(bpp3Js)

  it('前提断言：bpp=3 PNG Sub 原流不含明文 /JS', () => {
    expect(bpp3Js.includes(enc('/JS'))).toBe(false)
  })

  it('(a) 嵌套空子字典 /DecodeParms << /K <<>> /Predictor 12 /Colors 3 /Columns 10 >> 必须拦截 bpp=3 /JS', () => {
    const bytes = pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /K <<>> /Predictor 12 /Colors 3 /Columns 10 >>', bpp3Zip))
    expect(inspect(bytes).safe).toBe(false)
  })

  it('(b) 含括号字符串 /DecodeParms << /K (>>) /Predictor 12 /Colors 3 /Columns 10 >> 必须拦截 bpp=3 /JS', () => {
    const bytes = pdf(stm(5, '/Filter /FlateDecode /DecodeParms << /K (>>) /Predictor 12 /Colors 3 /Columns 10 >>', bpp3Zip))
    expect(inspect(bytes).safe).toBe(false)
  })

  it('(c) 数组形式 /DecodeParms [<<>> << /Predictor 12 /Colors 3 /Columns 10 >>] 必须拦截 bpp=3 /JS', () => {
    const bytes = pdf(stm(5, '/Filter /FlateDecode /DecodeParms [<<>> << /Predictor 12 /Colors 3 /Columns 10 >>]', bpp3Zip))
    expect(inspect(bytes).safe).toBe(false)
  })

  it('(d1) /DecodeParms << 未闭合且含 /Predictor 12 时必须失败关闭', () => {
    const harmless = deflateSync(Buffer.alloc(31))
    const pad = ' '.repeat(600)
    const bytes = pdf([
      `5 0 obj\n<< /Filter /FlateDecode /DecodeParms << /Predictor 12 ${pad}/Colors 3 /Columns 10 /Length ${harmless.length} >>\nstream\n`,
      harmless,
      '\nendstream\nendobj\n',
    ])
    expect(inspect(bytes).safe).toBe(false)
  })

  it('(d2) /DecodeParms << 内超过 512 字节空白后带 /Colors 3 必须正确提取并拦截 bpp=3 /JS', () => {
    const pad = ' '.repeat(600)
    const bytes = pdf(stm(5, `/Filter /FlateDecode /DecodeParms << /Predictor 12 ${pad}/Colors 3 /Columns 10 >>`, bpp3Zip))
    expect(inspect(bytes).safe).toBe(false)
  })
})

describe('FIX-M-I6-C-R2 · F5 /Filter /Fl 缩写 raw deflate 失败关闭', () => {
  it('声明 /Filter /Fl 且载荷为无 RFC 1950 头的 raw deflate 时必须失败关闭', () => {
    const rawDeflate = deflateRawSync(RAW_JS)
    // 确认前两字节不是合法 RFC 1950 zlib 头，避免误走 flateHeader 分支
    const b0 = rawDeflate[0] as number
    const b1 = rawDeflate[1] as number
    const looksLikeZlib = (b0 & 0x0f) === 8 && b0 >> 4 <= 7 && ((b0 << 8) | b1) % 31 === 0
    expect(looksLikeZlib).toBe(false)

    const bytes = pdf(stm(5, '/Filter /Fl', rawDeflate))
    expect(inspect(bytes).safe).toBe(false)
  })
})
