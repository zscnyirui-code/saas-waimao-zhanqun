// FU-M-I6-PDF-NORMALIZE 独立锁定验收测试（J2-03 测试先行）：
// 验收标准：
//   1. 对象流（/Type /ObjStm，含多对象与 /Extends）、间接解码参数（/Filter N G R、/DecodeParms N G R、/Length N G R）、
//      多级过滤器链（FlateDecode、ASCIIHexDecode、ASCII85Decode、LZWDecode、RunLengthDecode 及其缩写）、
//      预测器（TIFF Predictor 2 与 PNG Predictor 10–15）以及 stream 后超长注释等合规写法里藏的 /JS、/JavaScript、/Launch（含 #xx 转义）均被检出；
//   2. 合规无害的上述高级编码 PDF 在经规范化适配器检查后不再被启发式误杀（返回 safe:true）；加密 /Encrypt、损坏流与解压炸弹仍失败关闭；
//   3. 经 PdfSandboxNormalizerAdapter 适配器接入；大文件异步规范化检查分块让出事件循环，不阻塞定时器回调。
import { constants, deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { createStructuralPdfNormalizerAdapter, inspectUploadContent, inspectUploadContentAsync, type PdfInflate } from '../src/index.ts'

const inflate: PdfInflate = (d, max) => inflateSync(d, { maxOutputLength: max, finishFlush: constants.Z_SYNC_FLUSH })
const enc = (s: string) => Buffer.from(s, 'latin1')

function encodeAscii85(buf: Uint8Array): Buffer {
  let out = ''
  for (let i = 0; i < buf.byteLength; i += 4) {
    const rem = Math.min(4, buf.byteLength - i)
    const block = Buffer.alloc(4, 0)
    Buffer.from(buf.subarray(i, i + rem)).copy(block)
    if (rem === 4 && block.readUInt32BE(0) === 0) {
      out += 'z'
      continue
    }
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

function encodeAsciiHex(buf: Uint8Array): Buffer {
  return enc(`${Buffer.from(buf).toString('hex')}>`)
}

function encodeRunLength(buf: Uint8Array): Buffer {
  const chunks: number[] = []
  for (let i = 0; i < buf.byteLength; i += 64) {
    const slice = buf.subarray(i, Math.min(buf.byteLength, i + 64))
    chunks.push(slice.byteLength - 1, ...slice)
  }
  chunks.push(128) // EOD
  return Buffer.from(chunks)
}

/** PDF LZW 编码器（MSB-first，9-bit 起始，256 CLEAR，257 EOD，单字节直发确保任意阅读器与规范化器 100% 确定性解码） */
function encodePdfLzwLiteral(buf: Uint8Array): Buffer {
  const codes: Array<{ code: number; bits: number }> = [{ code: 256, bits: 9 }]
  let nextEntry = 258
  let codeSize = 9
  for (let i = 0; i < buf.byteLength; i += 1) {
    codes.push({ code: buf[i] as number, bits: codeSize })
    nextEntry += 1
    // EarlyChange = 1 default in PDF: code size bumps when table reaches 2^codeSize - 1
    if (nextEntry === 511) codeSize = 10
    else if (nextEntry === 1023) codeSize = 11
    else if (nextEntry === 2047) codeSize = 12
    else if (nextEntry >= 4094) {
      codes.push({ code: 256, bits: codeSize })
      nextEntry = 258
      codeSize = 9
    }
  }
  codes.push({ code: 257, bits: codeSize })

  const bytes: number[] = []
  let bitBuf = 0
  let bitCount = 0
  for (const { code, bits } of codes) {
    bitBuf = (bitBuf << bits) | code
    bitCount += bits
    while (bitCount >= 8) {
      bitCount -= 8
      bytes.push((bitBuf >> bitCount) & 0xff)
      bitBuf &= (1 << bitCount) - 1
    }
  }
  if (bitCount > 0) {
    bytes.push((bitBuf << (8 - bitCount)) & 0xff)
  }
  return Buffer.from(bytes)
}

/** TIFF Predictor 2 水平差分编码（8-bit 样本，每像素 bpp 字节） */
function encodeTiffPredictor2(raw: Uint8Array, columns: number, colors = 1): Buffer {
  const bpp = colors
  const rowBytes = columns * bpp
  const rows = Math.ceil(raw.byteLength / rowBytes)
  const padded = Buffer.alloc(rows * rowBytes, 0x20)
  Buffer.from(raw).copy(padded)
  const out = Buffer.alloc(padded.length)
  for (let r = 0; r < rows; r += 1) {
    const base = r * rowBytes
    for (let i = 0; i < rowBytes; i += 1) {
      const cur = padded[base + i] as number
      const prev = i >= bpp ? (padded[base + i - bpp] as number) : 0
      out[base + i] = (cur - prev) & 0xff
    }
  }
  return out
}

/** PNG Paeth（行类型 4）预测器编码 */
function encodePngPaeth(raw: Uint8Array, columns: number, colors = 1): Buffer {
  const bpp = colors
  const rowBytes = columns * bpp
  const rows = Math.ceil(raw.byteLength / rowBytes)
  const padded = Buffer.alloc(rows * rowBytes, 0x20)
  Buffer.from(raw).copy(padded)
  const out = Buffer.alloc(rows * (rowBytes + 1))
  for (let r = 0; r < rows; r += 1) {
    const srcRow = r * rowBytes
    const dstRow = r * (rowBytes + 1)
    out[dstRow] = 4 // Paeth
    for (let i = 0; i < rowBytes; i += 1) {
      const x = padded[srcRow + i] as number
      const a = i >= bpp ? (padded[srcRow + i - bpp] as number) : 0
      const b = r > 0 ? (padded[srcRow - rowBytes + i] as number) : 0
      const c = r > 0 && i >= bpp ? (padded[srcRow - rowBytes + i - bpp] as number) : 0
      const p = a + b - c
      const pa = Math.abs(p - a)
      const pb = Math.abs(p - b)
      const pc = Math.abs(p - c)
      const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      out[dstRow + 1 + i] = (x - pr) & 0xff
    }
  }
  return out
}

const pdf = (parts: Array<string | Uint8Array>) =>
  new Uint8Array(
    Buffer.concat([
      enc('%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
      ...parts.map((p) => (typeof p === 'string' ? enc(p) : Buffer.from(p))),
      enc('trailer\n<< /Root 1 0 R >>\n%%EOF\n'),
    ]),
  )

describe('FU-M-I6-PDF-NORMALIZE · PDF 结构规范化（解对象流、间接解码参数、全部过滤器与预测器）主动内容检查', () => {
  const normalizer = createStructuralPdfNormalizerAdapter({
    inflate,
    yieldToEventLoop: () => new Promise((resolve) => setImmediate(resolve)),
  })

  it('1. 检出多级过滤器链 [/ASCII85Decode /FlateDecode]、[/ASCIIHexDecode /LZWDecode]、[/RunLengthDecode /FlateDecode] 内藏的 /JS 与 /Launch', async () => {
    const jsObj = enc('10 0 << /Type /Action /S /JavaScript /JS (app.alert("owned")) >>')
    const launchObj = enc('11 0 << /Type /Action /S /L#61unch /F (cmd.exe) >>')

    const a85Flate = encodeAscii85(deflateSync(jsObj))
    const pdfA85Flate = pdf([
      `5 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter [/ASCII85Decode /FlateDecode] /Length ${a85Flate.length} >>\nstream\n`,
      a85Flate,
      '\nendstream\nendobj\n',
    ])

    const ahxLzw = encodeAsciiHex(encodePdfLzwLiteral(launchObj))
    const pdfAhxLzw = pdf([
      `6 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter [/AHx /LZWDecode] /Length ${ahxLzw.length} >>\nstream\n`,
      ahxLzw,
      '\nendstream\nendobj\n',
    ])

    const flateRl = deflateSync(encodeRunLength(jsObj))
    const pdfFlateRl = pdf([
      `7 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter [/Fl /RL] /Length ${flateRl.length} >>\nstream\n`,
      flateRl,
      '\nendstream\nendobj\n',
    ])

    for (const [label, sample] of [
      ['ASCII85 + Flate ObjStm /JS', pdfA85Flate],
      ['AHx + LZW ObjStm /Launch', pdfAhxLzw],
      ['Flate + RunLength ObjStm /JS', pdfFlateRl],
    ] as const) {
      // 原文不含明文 /JS 或 /Launch
      expect(inspectUploadContent({ fileName: 'x.pdf', declaredMime: 'application/pdf', bytes: sample }).safe, label).toBe(true)
      const syncVerdict = inspectUploadContent({ fileName: 'x.pdf', declaredMime: 'application/pdf', bytes: sample, pdfNormalizer: normalizer })
      expect(syncVerdict.safe, `${label} sync`).toBe(false)
      const asyncVerdict = await inspectUploadContentAsync({
        fileName: 'x.pdf',
        declaredMime: 'application/pdf',
        bytes: sample,
        pdfNormalizer: normalizer,
      })
      expect(asyncVerdict.safe, `${label} async`).toBe(false)
    }
  })

  it('2. 检出间接 /Filter N G R、间接 /DecodeParms N G R、间接 /Length N G R（本身存放在另一 ObjStm 中）+ TIFF Predictor 2 与 PNG Paeth 预测器藏的 /JS 与 /Launch', async () => {
    const rawJs = enc('20 0 << /Names << /#4a#61vaScript 21 0 R >> >> 21 0 << /JS (this.exportDataObject()) >>')
    const tiffEncoded = deflateSync(encodeTiffPredictor2(rawJs, 12, 3))
    // 把 9 0 obj（Filter）和 10 0 obj（DecodeParms）先放进第一个 ObjStm，主载荷流用间接引用指向它们！
    const headerEntries = '9 0 10 28 '
    const bodyEntries = '[/FlateDecode]              << /Predictor 2 /Colors 3 /Columns 12 >>'
    const paramObjStm = deflateSync(enc(`${headerEntries}${bodyEntries}`))

    const indirectTiffPdf = pdf([
      `3 0 obj\n<< /Type /ObjStm /N 2 /First ${headerEntries.length} /Filter /FlateDecode /Length ${paramObjStm.length} >>\nstream\n`,
      paramObjStm,
      '\nendstream\nendobj\n',
      `4 0 obj\n${tiffEncoded.length}\nendobj\n`,
      // stream 后故意带 400 字节注释再换行（旧启发式 256 字节窗口外的残余写法）
      `5 0 obj\n<< /Type /ObjStm /N 2 /First 5 /Filter 9 0 R /DecodeParms 10 0 R /Length 4 0 R >>\nstream%${'x'.repeat(400)}\n`,
      tiffEncoded,
      '\nendstream\nendobj\n',
    ])

    expect(inspectUploadContent({ fileName: 'indirect.pdf', declaredMime: 'application/pdf', bytes: indirectTiffPdf }).safe).toBe(true)
    const res1 = await inspectUploadContentAsync({
      fileName: 'indirect.pdf',
      declaredMime: 'application/pdf',
      bytes: indirectTiffPdf,
      pdfNormalizer: normalizer,
    })
    expect(res1.safe).toBe(false)

    // PNG Paeth (Predictor 14) + indirect /DecodeParms
    const rawLaunch = enc('30 0 << /Type /Action /S /Launch /Win << /F (powershell.exe) >> >>')
    const paethStream = encodeAscii85(deflateSync(encodePngPaeth(rawLaunch, 10, 2)))
    const indirectPaethPdf = pdf([
      '8 0 obj\n[/ASCII85Decode /FlateDecode]\nendobj\n',
      '9 0 obj\n[null << /Predictor 14 /Colors 2 /BitsPerComponent 8 /Columns 10 >>]\nendobj\n',
      `12 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter 8 0 R /DecodeParms 9 0 R /Length ${paethStream.length} >>\nstream\n`,
      paethStream,
      '\nendstream\nendobj\n',
    ])
    const res2 = await inspectUploadContentAsync({
      fileName: 'paeth.pdf',
      declaredMime: 'application/pdf',
      bytes: indirectPaethPdf,
      pdfNormalizer: normalizer,
    })
    expect(res2.safe).toBe(false)
  })

  it('3. 消除旧启发式误拦：使用 /ASCII85Decode、/LZWDecode、/RunLengthDecode、TIFF /Predictor 2、间接 /Filter 与 >1000 个无害流的合规产品画册 PDF 均返回 safe:true', async () => {
    const cleanText = enc('BT /F1 14 Tf 72 720 Td (Industrial LED Highbay 150W - IP66 Datasheet, JSON spec v2) Tj ET')
    const s1 = encodeAscii85(cleanText)
    const s2 = encodePdfLzwLiteral(cleanText)
    const s3 = encodeRunLength(cleanText)
    const s4 = deflateSync(encodeTiffPredictor2(cleanText, 16, 1))
    const cleanObjStm = deflateSync(enc('40 0 << /Type /Page /MediaBox [0 0 612 792] /JSON (benign) >>'))

    const manyCleanStreams: Array<string | Uint8Array> = []
    const miniFlate = deflateSync(enc('BT (item) Tj ET'))
    for (let i = 0; i < 1050; i += 1) {
      manyCleanStreams.push(`${100 + i} 0 obj\n<< /Filter /FlateDecode /Length ${miniFlate.length} >>\nstream\n`, miniFlate, '\nendstream\nendobj\n')
    }

    const compliantCatalog = pdf([
      '2 0 obj\n/ASCII85Decode\nendobj\n',
      '3 0 obj\n<< /Predictor 2 /Columns 16 >>\nendobj\n',
      `10 0 obj\n<< /Filter 2 0 R /Length ${s1.length} >>\nstream\n`,
      s1,
      '\nendstream\nendobj\n',
      `11 0 obj\n<< /Filter /LZWDecode /Length ${s2.length} >>\nstream\n`,
      s2,
      '\nendstream\nendobj\n',
      `12 0 obj\n<< /Filter /RunLengthDecode /Length ${s3.length} >>\nstream\n`,
      s3,
      '\nendstream\nendobj\n',
      `13 0 obj\n<< /Filter /FlateDecode /DecodeParms 3 0 R /Length ${s4.length} >>\nstream\n`,
      s4,
      '\nendstream\nendobj\n',
      `14 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${cleanObjStm.length} >>\nstream\n`,
      cleanObjStm,
      '\nendstream\nendobj\n',
      ...manyCleanStreams,
    ])

    // 旧启发式（仅传 inflate）会因 /ASCII85Decode、/Predictor 2、间接 /Filter 与 >1000 流而误拦
    expect(inspectUploadContent({ fileName: 'catalog.pdf', declaredMime: 'application/pdf', bytes: compliantCatalog, inflate }).safe).toBe(false)

    // 经沙箱 PDF 规范化适配器解码全部对象流与过滤器后确认无主动内容 → safe:true
    const verdict = await inspectUploadContentAsync({
      fileName: 'catalog.pdf',
      declaredMime: 'application/pdf',
      bytes: compliantCatalog,
      pdfNormalizer: normalizer,
    })
    expect(verdict).toEqual({ safe: true })
  })

  it('4. 加密 PDF（/Encrypt）、损坏压缩流与解压炸弹仍严格失败关闭（safe:false）', async () => {
    const encryptedPdf = pdf(['9 0 obj\n<< /Filter /Standard /V 4 /Length 128 >>\nendobj\n', 'trailer\n<< /Root 1 0 R /Encrypt 9 0 R >>\n'])
    const corruptPdf = pdf(['5 0 obj\n<< /Filter /FlateDecode /Length 16 >>\nstream\nNOT_VALID_ZLIB!!\nendstream\nendobj\n'])
    const bombStream = deflateSync(Buffer.alloc(9 * 1024 * 1024, 0))
    const bombPdf = pdf([`5 0 obj\n<< /Filter /FlateDecode /Length ${bombStream.length} >>\nstream\n`, bombStream, '\nendstream\nendobj\n'])

    for (const [label, sample] of [
      ['encrypted', encryptedPdf],
      ['corrupt', corruptPdf],
      ['bomb', bombPdf],
    ] as const) {
      const v = await inspectUploadContentAsync({
        fileName: `${label}.pdf`,
        declaredMime: 'application/pdf',
        bytes: sample,
        pdfNormalizer: normalizer,
      })
      expect(v.safe, label).toBe(false)
    }
  })

  it('5. 大文件异步规范化与主动内容扫描分块让出事件循环，setImmediate/定时器回调在扫描期间正常触发', async () => {
    const parts: Array<string | Uint8Array> = []
    const chunkPayload = deflateSync(Buffer.alloc(16 * 1024, 0x41))
    for (let i = 0; i < 240; i += 1) {
      parts.push(`${10 + i} 0 obj\n<< /Filter /FlateDecode /Length ${chunkPayload.length} >>\nstream\n`, chunkPayload, '\nendstream\nendobj\n')
    }
    const largePdf = pdf(parts)

    let ticksDuringNormalize = 0
    let running = true
    const pump = () => {
      if (!running) return
      ticksDuringNormalize += 1
      setImmediate(pump)
    }
    setImmediate(pump)

    const verdict = await inspectUploadContentAsync({
      fileName: 'large-catalog.pdf',
      declaredMime: 'application/pdf',
      bytes: largePdf,
      pdfNormalizer: normalizer,
    })
    running = false

    expect(verdict).toEqual({ safe: true })
    expect(ticksDuringNormalize).toBeGreaterThanOrEqual(3)
  })
})
