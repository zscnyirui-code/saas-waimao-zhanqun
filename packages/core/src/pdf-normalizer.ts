// FU-M-I6-PDF-NORMALIZE：沙箱 PDF 全结构规范化器与可插拔适配器端口（纯 TypeScript，不依赖 Node 内置模块）。
// 解开间接对象图（含间接 /Length、/Filter、/DecodeParms）、/Type /ObjStm 对象流、多级过滤器链
// （FlateDecode/Fl、ASCIIHexDecode/AHx、ASCII85Decode/A85、LZWDecode/LZW、RunLengthDecode/RL）
// 与 TIFF Predictor 2 / PNG Predictors 10–15，输出规范化明文对象流供主动内容扫描，并支持异步分块让出事件循环。

import { AppError } from './errors.ts'
import type { PdfInflate } from './net-safety.ts'

export interface PdfNormalizedDocument {
  readonly normalizedBytes: Uint8Array
  readonly objectCount: number
  readonly unpackedObjStmCount: number
  readonly decodedStreamCount: number
  readonly encrypted: boolean
  readonly engine: 'qpdf' | 'builtin-structural' | 'custom'
}

export interface PdfSandboxNormalizerAdapter {
  normalizeSync?(pdfBytes: Uint8Array, opts?: { readonly maxOutputBytes?: number }): PdfNormalizedDocument
  normalize(pdfBytes: Uint8Array, opts?: { readonly maxOutputBytes?: number; readonly yieldEveryObjects?: number }): Promise<PdfNormalizedDocument>
}

export interface StructuralPdfNormalizerDeps {
  readonly inflate: PdfInflate
  readonly yieldToEventLoop?: () => Promise<void>
  readonly maxStreamBytes?: number
  readonly maxTotalOutputBytes?: number
  readonly maxFilterDepth?: number
}

const DEFAULT_MAX_STREAM_BYTES = 8 * 1024 * 1024
const DEFAULT_MAX_TOTAL_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_FILTER_DEPTH = 8

const PASSTHROUGH_IMAGE_FILTERS = new Set(['dctdecode', 'dct', 'jpxdecode', 'ccittfaxdecode', 'ccf', 'jbig2decode'])

interface RawParsedObject {
  readonly objNum: number
  readonly genNum: number
  readonly bodyText: string
  readonly streamRawBytes: Uint8Array | null
  readonly streamStartInPdf: number
  readonly streamMaxAvailable: number
}

interface PredictorParams {
  readonly predictor: number
  readonly colors: number
  readonly bpc: number
  readonly columns: number
  readonly earlyChange: number
}

function isPdfWs(c: number): boolean {
  return c === 0x00 || c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20
}

function isPdfDelim(c: number): boolean {
  return (
    c === 0x28 || // (
    c === 0x29 || // )
    c === 0x3c || // <
    c === 0x3e || // >
    c === 0x5b || // [
    c === 0x5d || // ]
    c === 0x7b || // {
    c === 0x7d || // }
    c === 0x2f || // /
    c === 0x25 // %
  )
}

function bytesToLatin1(bytes: Uint8Array): string {
  let out = ''
  const CHUNK = 8192
  for (let i = 0; i < bytes.byteLength; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return out
}

function latin1ToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i += 1) {
    out[i] = text.charCodeAt(i) & 0xff
  }
  return out
}

function concatUint8Arrays(chunks: readonly Uint8Array[], maxTotal: number): Uint8Array {
  let total = 0
  for (const c of chunks) {
    total += c.byteLength
    if (total > maxTotal) {
      throw new AppError('invalid_input', `PDF 规范化累计输出超过上限 ${maxTotal} 字节，已拦截（失败关闭）`)
    }
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

function unescapePdfNameLiteral(rawName: string): string {
  return rawName.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
}

function stripCommentsPreservingStrings(text: string): string {
  const out: string[] = []
  let strDepth = 0
  let last = 0
  const n = text.length
  for (let i = 0; i < n; i += 1) {
    const c = text.charCodeAt(i)
    if (strDepth > 0) {
      if (c === 0x5c) i += 1
      else if (c === 0x28) strDepth += 1
      else if (c === 0x29) strDepth -= 1
    } else if (c === 0x28) {
      strDepth = 1
    } else if (c === 0x25) {
      let e = i
      while (e < n && text.charCodeAt(e) !== 0x0a && text.charCodeAt(e) !== 0x0d) e += 1
      out.push(text.slice(last, i), ' '.repeat(e - i))
      last = e
      i = e - 1
    }
  }
  if (last === 0) return text
  out.push(text.slice(last))
  return out.join('')
}

function hasUnquotedEncryptName(text: string): boolean {
  const stripped = stripCommentsPreservingStrings(text)
  let strDepth = 0
  let strippedNoStr = ''
  let last = 0
  for (let i = 0; i < stripped.length; i += 1) {
    const c = stripped.charCodeAt(i)
    if (strDepth > 0) {
      if (c === 0x5c) i += 1
      else if (c === 0x28) strDepth += 1
      else if (c === 0x29) {
        strDepth -= 1
        if (strDepth === 0) last = i + 1
      }
    } else if (c === 0x28) {
      strippedNoStr += `${stripped.slice(last, i)} `
      strDepth = 1
    }
  }
  if (strDepth === 0) strippedNoStr += stripped.slice(last)
  const unescaped = unescapePdfNameLiteral(strippedNoStr).toLowerCase()
  return /\/encrypt(?=[\s\0()<>[\]{}/%]|$)/.test(unescaped)
}

function decodeAsciiHex(input: Uint8Array, maxBytes: number): Uint8Array {
  const out: number[] = []
  let hi = -1
  for (let i = 0; i < input.byteLength; i += 1) {
    const c = input[i] as number
    if (isPdfWs(c)) continue
    if (c === 0x3e) break // '>' EOD
    const digit = c >= 0x30 && c <= 0x39 ? c - 0x30 : c >= 0x41 && c <= 0x46 ? c - 0x37 : c >= 0x61 && c <= 0x66 ? c - 0x57 : -1
    if (digit < 0) {
      throw new AppError('invalid_input', 'PDF ASCIIHexDecode 含非法十六进制字节，已拦截（失败关闭）')
    }
    if (hi < 0) {
      hi = digit
    } else {
      out.push((hi << 4) | digit)
      hi = -1
      if (out.length > maxBytes) {
        throw new AppError('invalid_input', 'PDF ASCIIHexDecode 解码超出单流上限')
      }
    }
  }
  if (hi >= 0) {
    out.push(hi << 4)
    if (out.length > maxBytes) {
      throw new AppError('invalid_input', 'PDF ASCIIHexDecode 解码超出单流上限')
    }
  }
  return Uint8Array.from(out)
}

function decodeAscii85(input: Uint8Array, maxBytes: number): Uint8Array {
  const out: number[] = []
  const tuple: number[] = []
  let sawEod = false
  for (let i = 0; i < input.byteLength; i += 1) {
    const c = input[i] as number
    if (isPdfWs(c)) continue
    if (c === 0x7e) {
      // '~>'
      let j = i + 1
      while (j < input.byteLength && isPdfWs(input[j] as number)) j += 1
      if (input[j] === 0x3e) {
        sawEod = true
        break
      }
      throw new AppError('invalid_input', 'PDF ASCII85Decode 结束符损坏')
    }
    if (c === 0x7a) {
      // 'z' => 4 zero bytes, valid only at tuple boundary
      if (tuple.length !== 0) {
        throw new AppError('invalid_input', 'PDF ASCII85Decode 中 z 出现在元组内部')
      }
      out.push(0, 0, 0, 0)
      if (out.length > maxBytes) throw new AppError('invalid_input', 'PDF ASCII85Decode 解码超出单流上限')
      continue
    }
    if (c < 0x21 || c > 0x75) {
      throw new AppError('invalid_input', 'PDF ASCII85Decode 含越界字符')
    }
    tuple.push(c - 0x21)
    if (tuple.length === 5) {
      const val =
        (tuple[0] as number) * 52_200_625 + (tuple[1] as number) * 614_125 + (tuple[2] as number) * 7_225 + (tuple[3] as number) * 85 + (tuple[4] as number)
      if (val > 0xffffffff) {
        throw new AppError('invalid_input', 'PDF ASCII85Decode 32 位整数溢出')
      }
      out.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff)
      tuple.length = 0
      if (out.length > maxBytes) throw new AppError('invalid_input', 'PDF ASCII85Decode 解码超出单流上限')
    }
  }
  if (tuple.length === 1) {
    throw new AppError('invalid_input', 'PDF ASCII85Decode 尾元组仅有 1 字节，格式非法')
  }
  if (tuple.length >= 2) {
    const count = tuple.length - 1
    while (tuple.length < 5) tuple.push(84) // pad with 'u'
    const val =
      (tuple[0] as number) * 52_200_625 + (tuple[1] as number) * 614_125 + (tuple[2] as number) * 7_225 + (tuple[3] as number) * 85 + (tuple[4] as number)
    if (val > 0xffffffff) {
      throw new AppError('invalid_input', 'PDF ASCII85Decode 尾元组溢出')
    }
    const bytes = [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff]
    for (let k = 0; k < count; k += 1) out.push(bytes[k] as number)
    if (out.length > maxBytes) throw new AppError('invalid_input', 'PDF ASCII85Decode 解码超出单流上限')
  }
  void sawEod
  return Uint8Array.from(out)
}

function decodeRunLength(input: Uint8Array, maxBytes: number): Uint8Array {
  const out: number[] = []
  let i = 0
  while (i < input.byteLength) {
    const len = input[i] as number
    i += 1
    if (len === 128) break // EOD
    if (len <= 127) {
      const count = len + 1
      if (i + count > input.byteLength) {
        throw new AppError('invalid_input', 'PDF RunLengthDecode 字面段截断')
      }
      if (out.length + count > maxBytes) {
        throw new AppError('invalid_input', 'PDF RunLengthDecode 超出单流上限')
      }
      for (let k = 0; k < count; k += 1) out.push(input[i + k] as number)
      i += count
    } else {
      if (i >= input.byteLength) {
        throw new AppError('invalid_input', 'PDF RunLengthDecode 重复段缺少目标字节')
      }
      const repeatCount = 257 - len
      const val = input[i] as number
      i += 1
      if (out.length + repeatCount > maxBytes) {
        throw new AppError('invalid_input', 'PDF RunLengthDecode 超出单流上限')
      }
      for (let k = 0; k < repeatCount; k += 1) out.push(val)
    }
  }
  return Uint8Array.from(out)
}

function decodePdfLzw(input: Uint8Array, maxBytes: number, earlyChange = 1): Uint8Array {
  const out: number[] = []
  let bitPos = 0
  const totalBits = input.byteLength * 8

  const readCode = (bits: number): number | null => {
    if (bitPos + bits > totalBits) return null
    let code = 0
    for (let b = 0; b < bits; b += 1) {
      const byteIdx = (bitPos + b) >> 3
      const bitIdx = 7 - ((bitPos + b) & 7)
      code = (code << 1) | (((input[byteIdx] as number) >> bitIdx) & 1)
    }
    bitPos += bits
    return code
  }

  let table: Uint8Array[] = []
  const resetTable = () => {
    table = new Array<Uint8Array>(258)
    for (let c = 0; c < 256; c += 1) table[c] = Uint8Array.of(c)
    table[256] = new Uint8Array(0) // CLEAR
    table[257] = new Uint8Array(0) // EOD
  }
  resetTable()

  let codeSize = 9
  let prevSeq: Uint8Array | null = null
  const bumpDelta = earlyChange === 0 ? 0 : 1

  for (;;) {
    const code = readCode(codeSize)
    if (code === null || code === 257) break
    if (code === 256) {
      resetTable()
      codeSize = 9
      prevSeq = null
      continue
    }

    let entry: Uint8Array
    if (code < table.length) {
      entry = table[code] as Uint8Array
    } else if (code === table.length && prevSeq !== null && prevSeq.byteLength > 0) {
      entry = new Uint8Array(prevSeq.byteLength + 1)
      entry.set(prevSeq, 0)
      entry[prevSeq.byteLength] = prevSeq[0] as number
    } else {
      throw new AppError('invalid_input', 'PDF LZWDecode 字典索引损坏，已拦截（失败关闭）')
    }

    if (out.length + entry.byteLength > maxBytes) {
      throw new AppError('invalid_input', 'PDF LZWDecode 解码超出单流上限')
    }
    for (let k = 0; k < entry.byteLength; k += 1) out.push(entry[k] as number)

    if (prevSeq !== null && prevSeq.byteLength > 0 && table.length < 4096) {
      const nextSeq = new Uint8Array(prevSeq.byteLength + 1)
      nextSeq.set(prevSeq, 0)
      nextSeq[prevSeq.byteLength] = entry[0] as number
      table.push(nextSeq)

      const limit = (1 << codeSize) - bumpDelta
      if (table.length >= limit && codeSize < 12) {
        codeSize += 1
      }
    }
    prevSeq = entry
  }

  return Uint8Array.from(out)
}

function applyTiffPredictor2(data: Uint8Array, params: PredictorParams): Uint8Array {
  const { colors, bpc, columns } = params
  if (bpc !== 8 && bpc !== 16) {
    throw new AppError('invalid_input', `不支持的 TIFF Predictor 2 位深 BitsPerComponent=${bpc}`)
  }
  const bytesPerSample = bpc / 8
  const bpp = colors * bytesPerSample
  const rowBytes = columns * bpp
  if (rowBytes <= 0) throw new AppError('invalid_input', 'PDF TIFF Predictor 2 列宽非法')

  const out = new Uint8Array(data.byteLength)
  for (let rowStart = 0; rowStart < data.byteLength; rowStart += rowBytes) {
    const rowEnd = Math.min(data.byteLength, rowStart + rowBytes)
    if (bpc === 8) {
      for (let i = rowStart; i < rowEnd; i += 1) {
        const prev = i - rowStart >= bpp ? (out[i - bpp] as number) : 0
        out[i] = ((data[i] as number) + prev) & 0xff
      }
    } else {
      for (let i = rowStart; i + 1 < rowEnd; i += 2) {
        const cur = ((data[i] as number) << 8) | (data[i + 1] as number)
        const prev = i - rowStart >= bpp ? ((out[i - bpp] as number) << 8) | (out[i - bpp + 1] as number) : 0
        const sum = (cur + prev) & 0xffff
        out[i] = (sum >>> 8) & 0xff
        out[i + 1] = sum & 0xff
      }
    }
  }
  return out
}

function applyPngPredictor(data: Uint8Array, params: PredictorParams): Uint8Array {
  const { colors, bpc, columns } = params
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8))
  const rowBytes = Math.max(1, Math.ceil((colors * bpc * columns) / 8))
  const stride = rowBytes + 1
  const fullRows = Math.floor(data.byteLength / stride)
  const rem = data.byteLength - fullRows * stride
  const partialBytes = rem > 1 ? rem - 1 : 0
  const out = new Uint8Array(fullRows * rowBytes + partialBytes)
  const totalRows = fullRows + (partialBytes > 0 ? 1 : 0)

  for (let r = 0; r < totalRows; r += 1) {
    const filterType = data[r * stride] as number
    const src = r * stride + 1
    const dst = r * rowBytes
    const limit = r < fullRows ? rowBytes : partialBytes
    for (let i = 0; i < limit; i += 1) {
      const x = data[src + i] as number
      const a = i >= bpp ? (out[dst + i - bpp] as number) : 0
      const b = r > 0 ? (out[dst - rowBytes + i] as number) : 0
      const c = r > 0 && i >= bpp ? (out[dst - rowBytes + i - bpp] as number) : 0
      let v = x
      if (filterType === 1) v = x + a
      else if (filterType === 2) v = x + b
      else if (filterType === 3) v = x + ((a + b) >> 1)
      else if (filterType === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
      }
      out[dst + i] = v & 0xff
    }
  }
  return out
}

function applyPdfPredictor(data: Uint8Array, params: PredictorParams): Uint8Array {
  if (params.predictor === 1) return data
  if (params.colors < 1 || params.colors > 4 || params.columns < 1 || params.columns > 65_536) {
    throw new AppError('invalid_input', 'PDF Predictor 参数越界，已拦截（失败关闭）')
  }
  if (params.bpc !== 1 && params.bpc !== 2 && params.bpc !== 4 && params.bpc !== 8 && params.bpc !== 16) {
    throw new AppError('invalid_input', 'PDF Predictor BitsPerComponent 非法')
  }
  if (params.predictor === 2) return applyTiffPredictor2(data, params)
  if (params.predictor >= 10 && params.predictor <= 15) return applyPngPredictor(data, params)
  throw new AppError('invalid_input', `不支持的 PDF Predictor=${params.predictor}，已拦截（失败关闭）`)
}

function extractBalancedContainer(text: string, start: number): { content: string; nextIndex: number } | null {
  let i = start
  while (i < text.length && isPdfWs(text.charCodeAt(i))) i += 1
  if (i >= text.length) return null

  if (text.charCodeAt(i) === 0x3c && text.charCodeAt(i + 1) === 0x3c) {
    let depth = 1
    let strDepth = 0
    let j = i + 2
    while (j < text.length && depth > 0) {
      const ch = text.charCodeAt(j)
      if (strDepth > 0) {
        if (ch === 0x5c) j += 2
        else {
          if (ch === 0x28) strDepth += 1
          else if (ch === 0x29) strDepth -= 1
          j += 1
        }
        continue
      }
      if (ch === 0x28) {
        strDepth = 1
        j += 1
      } else if (ch === 0x3c && text.charCodeAt(j + 1) === 0x3c) {
        depth += 1
        j += 2
      } else if (ch === 0x3e && text.charCodeAt(j + 1) === 0x3e) {
        depth -= 1
        j += 2
      } else {
        j += 1
      }
    }
    if (depth !== 0) return null
    return { content: text.slice(i, j), nextIndex: j }
  }

  if (text.charCodeAt(i) === 0x5b) {
    let depth = 1
    let strDepth = 0
    let j = i + 1
    while (j < text.length && depth > 0) {
      const ch = text.charCodeAt(j)
      if (strDepth > 0) {
        if (ch === 0x5c) j += 2
        else {
          if (ch === 0x28) strDepth += 1
          else if (ch === 0x29) strDepth -= 1
          j += 1
        }
        continue
      }
      if (ch === 0x28) {
        strDepth = 1
        j += 1
      } else if (ch === 0x5b) {
        depth += 1
        j += 1
      } else if (ch === 0x5d) {
        depth -= 1
        j += 1
      } else {
        j += 1
      }
    }
    if (depth !== 0) return null
    return { content: text.slice(i, j), nextIndex: j }
  }

  return null
}

function readDictValueRaw(dictText: string, keyNames: readonly string[]): string | null {
  const clean = unescapePdfNameLiteral(stripCommentsPreservingStrings(dictText))
  const lower = clean.toLowerCase()
  for (const key of keyNames) {
    const re = new RegExp(String.raw`/${key}(?=[\s\0()<>[\]{}/%]|$)`, 'gi')
    for (const m of lower.matchAll(re)) {
      const after = (m.index as number) + m[0].length
      let p = after
      while (p < clean.length && isPdfWs(clean.charCodeAt(p))) p += 1
      if (p >= clean.length) continue
      const c0 = clean.charCodeAt(p)
      const c1 = clean.charCodeAt(p + 1)
      if ((c0 === 0x3c && c1 === 0x3c) || c0 === 0x5b) {
        const box = extractBalancedContainer(clean, p)
        if (!box) throw new AppError('invalid_input', `PDF 字典键 /${key} 容器未闭合`)
        return box.content
      }
      if (c0 === 0x2f) {
        let e = p + 1
        while (e < clean.length && !isPdfWs(clean.charCodeAt(e)) && !isPdfDelim(clean.charCodeAt(e))) e += 1
        return clean.slice(p, e)
      }
      const refMatch = /^([+-]?\d+)\s+(\d+)\s+R(?=[\s\0()<>[\]{}/%]|$)/i.exec(clean.slice(p))
      if (refMatch) {
        return `${refMatch[1]} ${refMatch[2]} R`
      }
      let e = p
      while (e < clean.length && !isPdfWs(clean.charCodeAt(e)) && !isPdfDelim(clean.charCodeAt(e))) e += 1
      return clean.slice(p, e)
    }
  }
  return null
}

function resolveIndirectValue(rawVal: string | null, objectMap: ReadonlyMap<number, string>, visited = new Set<number>()): string | null {
  if (rawVal === null) return null
  const trimmed = stripCommentsPreservingStrings(rawVal).trim()
  const refMatch = /^(\d+)\s+(\d+)\s+R$/i.exec(trimmed)
  if (!refMatch) return unescapePdfNameLiteral(trimmed)
  const objId = Number(refMatch[1])
  if (visited.has(objId)) {
    throw new AppError('invalid_input', 'PDF 间接对象引用存在环，已拦截（失败关闭）')
  }
  const target = objectMap.get(objId)
  if (target === undefined) {
    throw new AppError('invalid_input', `PDF 间接引用对象 ${objId} 0 R 不存在，已拦截（失败关闭）`)
  }
  visited.add(objId)
  return resolveIndirectValue(target, objectMap, visited)
}

function parseResolvedInt(dictText: string, key: string, objectMap: ReadonlyMap<number, string>, fallback: number): number {
  const raw = readDictValueRaw(dictText, [key])
  if (raw === null) return fallback
  const resolved = resolveIndirectValue(raw, objectMap)?.trim() ?? ''
  if (!/^[+-]?\d+$/.test(resolved)) {
    throw new AppError('invalid_input', `PDF 参数 /${key} 不是合法整数: ${resolved}`)
  }
  return Number(resolved)
}

function parseFilterList(dictText: string, objectMap: ReadonlyMap<number, string>): readonly string[] {
  const raw = readDictValueRaw(dictText, ['filter', 'f'])
  if (raw === null) return []
  const resolved = resolveIndirectValue(raw, objectMap)?.trim() ?? ''
  if (!resolved || resolved.toLowerCase() === 'null') return []
  if (resolved.startsWith('/')) {
    return [unescapePdfNameLiteral(resolved.slice(1)).toLowerCase()]
  }
  if (resolved.startsWith('[') && resolved.endsWith(']')) {
    const inner = resolved.slice(1, -1)
    const names: string[] = []
    let i = 0
    while (i < inner.length) {
      while (i < inner.length && isPdfWs(inner.charCodeAt(i))) i += 1
      if (i >= inner.length) break
      if (inner.charCodeAt(i) === 0x2f) {
        let e = i + 1
        while (e < inner.length && !isPdfWs(inner.charCodeAt(e)) && !isPdfDelim(inner.charCodeAt(e))) e += 1
        names.push(unescapePdfNameLiteral(inner.slice(i + 1, e)).toLowerCase())
        i = e
      } else {
        const refMatch = /^(\d+)\s+(\d+)\s+R(?=[\s\0()<>[\]{}/%]|$)/i.exec(inner.slice(i))
        if (!refMatch) throw new AppError('invalid_input', 'PDF /Filter 数组含非法元素')
        const sub = resolveIndirectValue(`${refMatch[1]} ${refMatch[2]} R`, objectMap)?.trim() ?? ''
        if (!sub.startsWith('/')) throw new AppError('invalid_input', 'PDF /Filter 间接元素不是名字对象')
        names.push(unescapePdfNameLiteral(sub.slice(1)).toLowerCase())
        i += refMatch[0].length
      }
    }
    return names
  }
  throw new AppError('invalid_input', 'PDF /Filter 结构不合法')
}

function parseDecodeParmsList(dictText: string, filterCount: number, objectMap: ReadonlyMap<number, string>): readonly PredictorParams[] {
  const defaultParam: PredictorParams = { predictor: 1, colors: 1, bpc: 8, columns: 1, earlyChange: 1 }
  const raw = readDictValueRaw(dictText, ['decodeparms', 'dp'])
  if (raw === null) return Array.from({ length: Math.max(1, filterCount) }, () => defaultParam)
  const resolved = resolveIndirectValue(raw, objectMap)?.trim() ?? ''
  if (!resolved || resolved.toLowerCase() === 'null') {
    return Array.from({ length: Math.max(1, filterCount) }, () => defaultParam)
  }

  const parseOneDict = (dText: string): PredictorParams => ({
    predictor: parseResolvedInt(dText, 'predictor', objectMap, 1),
    colors: parseResolvedInt(dText, 'colors', objectMap, 1),
    bpc: parseResolvedInt(dText, 'bitspercomponent', objectMap, 8),
    columns: parseResolvedInt(dText, 'columns', objectMap, 1),
    earlyChange: parseResolvedInt(dText, 'earlychange', objectMap, 1),
  })

  if (resolved.startsWith('<<') && resolved.endsWith('>>')) {
    const one = parseOneDict(resolved)
    return Array.from({ length: Math.max(1, filterCount) }, () => one)
  }

  if (resolved.startsWith('[') && resolved.endsWith(']')) {
    const inner = resolved.slice(1, -1)
    const items: PredictorParams[] = []
    let i = 0
    while (i < inner.length) {
      while (i < inner.length && isPdfWs(inner.charCodeAt(i))) i += 1
      if (i >= inner.length) break
      if (inner.startsWith('<<', i)) {
        const box = extractBalancedContainer(inner, i)
        if (!box) throw new AppError('invalid_input', 'PDF /DecodeParms 数组内子字典未闭合')
        items.push(parseOneDict(box.content))
        i = box.nextIndex
      } else if (/^null(?=[\s\0()<>[\]{}/%]|$)/i.test(inner.slice(i))) {
        items.push(defaultParam)
        i += 4
      } else {
        const refMatch = /^(\d+)\s+(\d+)\s+R(?=[\s\0()<>[\]{}/%]|$)/i.exec(inner.slice(i))
        if (!refMatch) throw new AppError('invalid_input', 'PDF /DecodeParms 数组含非法项')
        const sub = resolveIndirectValue(`${refMatch[1]} ${refMatch[2]} R`, objectMap)?.trim() ?? ''
        if (!sub || sub.toLowerCase() === 'null') items.push(defaultParam)
        else if (sub.startsWith('<<')) items.push(parseOneDict(sub))
        else throw new AppError('invalid_input', 'PDF /DecodeParms 间接元素不是字典')
        i += refMatch[0].length
      }
    }
    while (items.length < filterCount) items.push(defaultParam)
    return items
  }

  throw new AppError('invalid_input', 'PDF /DecodeParms 结构不合法')
}

function findStreamDataStart(pdfText: string, streamKwPos: number): number {
  let p = streamKwPos + 6
  const n = pdfText.length
  while (p < n && (pdfText.charCodeAt(p) === 0x20 || pdfText.charCodeAt(p) === 0x09)) p += 1
  if (p < n && pdfText.charCodeAt(p) === 0x25) {
    while (p < n && pdfText.charCodeAt(p) !== 0x0a && pdfText.charCodeAt(p) !== 0x0d) p += 1
  }
  if (p < n && pdfText.charCodeAt(p) === 0x0d) {
    return pdfText.charCodeAt(p + 1) === 0x0a ? p + 2 : p + 1
  }
  if (p < n && pdfText.charCodeAt(p) === 0x0a) {
    return p + 1
  }
  while (p < n && isPdfWs(pdfText.charCodeAt(p))) p += 1
  return p
}

function parseTopLevelObjects(
  pdfBytes: Uint8Array,
  pdfText: string,
): {
  readonly objects: readonly RawParsedObject[]
  readonly nonStreamResidue: string
} {
  const objects: RawParsedObject[] = []
  const residueParts: string[] = []
  const objHeaderRe = /(?:^|[\s\0>\]])(\d+)\s+(\d+)\s+obj(?=[\s\0</[(%])/g
  let cursor = 0

  for (;;) {
    objHeaderRe.lastIndex = cursor
    const m = objHeaderRe.exec(pdfText)
    if (!m) {
      residueParts.push(pdfText.slice(cursor))
      break
    }
    const leadCharLen = m[0].length - `${m[1]} ${m[2]} obj`.length
    const headerStart = m.index + Math.max(0, leadCharLen)
    if (headerStart > cursor) {
      residueParts.push(pdfText.slice(cursor, headerStart))
    }
    const objNum = Number(m[1])
    const genNum = Number(m[2])
    const bodyStart = m.index + m[0].length

    // Find next endobj or stream keyword before endobj
    const nextEndObj = pdfText.indexOf('endobj', bodyStart)
    const searchEnd = nextEndObj >= 0 ? nextEndObj : pdfText.length
    const candidateHead = pdfText.slice(bodyStart, searchEnd)

    let streamPosInBody = -1
    let dictBoxEnd = 0
    const trimmedStart = candidateHead.search(/\S/)
    if (trimmedStart >= 0 && candidateHead.startsWith('<<', trimmedStart)) {
      const box = extractBalancedContainer(candidateHead, trimmedStart)
      if (box) {
        dictBoxEnd = box.nextIndex
        const afterDict = dictBoxEnd
        const strippedTail = stripCommentsPreservingStrings(candidateHead.slice(afterDict))
        const wsMatch = /^[\s\0]*stream(?=[\s\0%])/i.exec(strippedTail)
        if (wsMatch) {
          const relKw = strippedTail.toLowerCase().indexOf('stream')
          streamPosInBody = afterDict + relKw
        }
      }
    }

    if (streamPosInBody < 0) {
      const bodyText = candidateHead.trim()
      objects.push({
        objNum,
        genNum,
        bodyText,
        streamRawBytes: null,
        streamStartInPdf: -1,
        streamMaxAvailable: 0,
      })
      cursor = nextEndObj >= 0 ? nextEndObj + 6 : pdfText.length
      continue
    }

    const dictText = candidateHead.slice(0, streamPosInBody).trim()
    const absStreamKw = bodyStart + streamPosInBody
    const dataStart = findStreamDataStart(pdfText, absStreamKw)

    // Direct /Length optimization if available, else locate endstream
    const rawLen = readDictValueRaw(dictText, ['length'])
    let streamEnd = -1
    if (rawLen !== null && /^\d+$/.test(rawLen.trim())) {
      const directLen = Number(rawLen.trim())
      if (dataStart + directLen <= pdfBytes.byteLength) {
        const afterData = pdfText.indexOf('endstream', dataStart + directLen)
        if (afterData >= 0 && afterData - (dataStart + directLen) <= 32) {
          streamEnd = dataStart + directLen
          const endObjAfter = pdfText.indexOf('endobj', afterData + 9)
          cursor = endObjAfter >= 0 ? endObjAfter + 6 : afterData + 9
        }
      }
    }

    if (streamEnd < 0) {
      const endStreamIdx = pdfText.indexOf('endstream', dataStart)
      if (endStreamIdx < 0) {
        throw new AppError('invalid_input', 'PDF stream 缺少 endstream 结束标记，已拦截（失败关闭）')
      }
      let trimEnd = endStreamIdx
      if (pdfBytes[trimEnd - 2] === 0x0d && pdfBytes[trimEnd - 1] === 0x0a) trimEnd -= 2
      else if (pdfBytes[trimEnd - 1] === 0x0a || pdfBytes[trimEnd - 1] === 0x0d) trimEnd -= 1
      streamEnd = Math.max(dataStart, trimEnd)
      const endObjAfter = pdfText.indexOf('endobj', endStreamIdx + 9)
      cursor = endObjAfter >= 0 ? endObjAfter + 6 : endStreamIdx + 9
    }

    objects.push({
      objNum,
      genNum,
      bodyText: dictText,
      streamRawBytes: pdfBytes.subarray(dataStart, streamEnd),
      streamStartInPdf: dataStart,
      streamMaxAvailable: streamEnd - dataStart,
    })
  }

  return { objects, nonStreamResidue: residueParts.join('\n') }
}

function decodeSingleFilterStage(filterName: string, stageInput: Uint8Array, param: PredictorParams, inflate: PdfInflate, maxStreamBytes: number): Uint8Array {
  if (PASSTHROUGH_IMAGE_FILTERS.has(filterName)) {
    return stageInput
  }
  if (filterName === 'crypt') {
    throw new AppError('invalid_input', 'PDF 含 /Crypt 加密流过滤器，已拦截（失败关闭）')
  }
  let decoded: Uint8Array
  if (filterName === 'flatedecode' || filterName === 'fl') {
    try {
      decoded = inflate(stageInput, maxStreamBytes)
    } catch {
      throw new AppError('invalid_input', 'PDF FlateDecode 压缩流损坏或超出单流上限，已拦截（失败关闭）')
    }
    if (decoded.byteLength > maxStreamBytes) {
      throw new AppError('invalid_input', 'PDF FlateDecode 解压后超出单流上限')
    }
    return param.predictor > 1 ? applyPdfPredictor(decoded, param) : decoded
  }
  if (filterName === 'lzwdecode' || filterName === 'lzw') {
    decoded = decodePdfLzw(stageInput, maxStreamBytes, param.earlyChange)
    return param.predictor > 1 ? applyPdfPredictor(decoded, param) : decoded
  }
  if (filterName === 'asciihexdecode' || filterName === 'ahx') {
    return decodeAsciiHex(stageInput, maxStreamBytes)
  }
  if (filterName === 'ascii85decode' || filterName === 'a85') {
    return decodeAscii85(stageInput, maxStreamBytes)
  }
  if (filterName === 'runlengthdecode' || filterName === 'rl') {
    return decodeRunLength(stageInput, maxStreamBytes)
  }
  throw new AppError('invalid_input', `不支持的 PDF 过滤器 /${filterName}，已拦截（失败关闭）`)
}

function decodePdfStreamObject(
  pdfBytes: Uint8Array,
  obj: RawParsedObject,
  objectMap: ReadonlyMap<number, string>,
  inflate: PdfInflate,
  maxStreamBytes: number,
  maxFilterDepth: number,
): Uint8Array {
  let rawSlice = obj.streamRawBytes ?? new Uint8Array(0)
  const lenRaw = readDictValueRaw(obj.bodyText, ['length'])
  if (lenRaw !== null) {
    const resolvedLen = resolveIndirectValue(lenRaw, objectMap)?.trim() ?? ''
    if (!/^\d+$/.test(resolvedLen)) {
      throw new AppError('invalid_input', 'PDF 流 /Length 不是非负整数')
    }
    const exactLen = Number(resolvedLen)
    if (exactLen > pdfBytes.byteLength - obj.streamStartInPdf) {
      throw new AppError('invalid_input', 'PDF 流 /Length 超出文件边界')
    }
    if (exactLen <= obj.streamMaxAvailable + 2) {
      rawSlice = pdfBytes.subarray(obj.streamStartInPdf, obj.streamStartInPdf + exactLen)
    }
  }

  const filters = parseFilterList(obj.bodyText, objectMap)
  if (filters.length > maxFilterDepth) {
    throw new AppError('invalid_input', `PDF 过滤器链层数超过上限 ${maxFilterDepth}`)
  }
  if (filters.length === 0) {
    // 若未声明 /Filter 但紧接合法 RFC 1950 zlib 头，也按防御纵深尝试解压一份拼入扫描
    const b0 = rawSlice[0]
    const b1 = rawSlice[1]
    if (b0 !== undefined && b1 !== undefined && (b0 & 0x0f) === 8 && (b0 * 256 + b1) % 31 === 0) {
      try {
        const opportunistic = inflate(rawSlice, maxStreamBytes)
        return concatUint8Arrays([rawSlice, latin1ToBytes('\n'), opportunistic], maxStreamBytes * 2)
      } catch {
        return rawSlice
      }
    }
    return rawSlice
  }

  const decodeParms = parseDecodeParmsList(obj.bodyText, filters.length, objectMap)
  let current = rawSlice
  for (let idx = 0; idx < filters.length; idx += 1) {
    const fName = filters[idx] as string
    const param = decodeParms[idx] ?? { predictor: 1, colors: 1, bpc: 8, columns: 1, earlyChange: 1 }
    current = decodeSingleFilterStage(fName, current, param, inflate, maxStreamBytes)
  }
  return current
}

function unpackObjStmEntries(dictText: string, decodedBytes: Uint8Array, objectMap: Map<number, string>): readonly { objNum: number; body: string }[] {
  const count = parseResolvedInt(dictText, 'n', objectMap, -1)
  const firstOffset = parseResolvedInt(dictText, 'first', objectMap, -1)
  if (count < 0 || count > 50_000 || firstOffset < 0 || firstOffset > decodedBytes.byteLength) {
    throw new AppError('invalid_input', 'PDF /ObjStm 的 /N 或 /First 参数非法')
  }
  const text = bytesToLatin1(decodedBytes)
  const headerParts = stripCommentsPreservingStrings(text.slice(0, firstOffset))
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0)

  if (headerParts.length < count * 2) {
    throw new AppError('invalid_input', 'PDF /ObjStm 头部偏移对数量不足')
  }

  const pairs: Array<{ objNum: number; absOffset: number }> = []
  for (let k = 0; k < count; k += 1) {
    const idPart = headerParts[k * 2] ?? ''
    const offPart = headerParts[k * 2 + 1] ?? ''
    if (!/^\d+$/.test(idPart) || !/^\d+$/.test(offPart)) {
      throw new AppError('invalid_input', 'PDF /ObjStm 头部包含非整数编号或偏移')
    }
    const absOffset = firstOffset + Number(offPart)
    if (absOffset > text.length) {
      throw new AppError('invalid_input', 'PDF /ObjStm 对象偏移越界')
    }
    pairs.push({ objNum: Number(idPart), absOffset })
  }

  const extracted: Array<{ objNum: number; body: string }> = []
  for (let k = 0; k < pairs.length; k += 1) {
    const cur = pairs[k] as { objNum: number; absOffset: number }
    const nextStart = k + 1 < pairs.length ? (pairs[k + 1] as { absOffset: number }).absOffset : text.length
    if (nextStart < cur.absOffset) {
      throw new AppError('invalid_input', 'PDF /ObjStm 对象偏移非单调递增')
    }
    const body = text.slice(cur.absOffset, nextStart).trim()
    objectMap.set(cur.objNum, body)
    extracted.push({ objNum: cur.objNum, body })
  }
  return extracted
}

function isObjStmDict(dictText: string): boolean {
  const unescaped = unescapePdfNameLiteral(stripCommentsPreservingStrings(dictText)).toLowerCase()
  return /\/type[\s\0]*\/objstm(?=[\s\0()<>[\]{}/%]|$)/.test(unescaped)
}

export function createStructuralPdfNormalizerAdapter(deps: StructuralPdfNormalizerDeps): PdfSandboxNormalizerAdapter {
  const maxStreamBytes = deps.maxStreamBytes ?? DEFAULT_MAX_STREAM_BYTES
  const defaultMaxTotal = deps.maxTotalOutputBytes ?? DEFAULT_MAX_TOTAL_BYTES
  const maxFilterDepth = deps.maxFilterDepth ?? DEFAULT_MAX_FILTER_DEPTH

  function runSync(pdfBytes: Uint8Array, maxTotal: number): PdfNormalizedDocument {
    const pdfText = bytesToLatin1(pdfBytes)
    if (hasUnquotedEncryptName(pdfText)) {
      return {
        normalizedBytes: new Uint8Array(0),
        objectCount: 0,
        unpackedObjStmCount: 0,
        decodedStreamCount: 0,
        encrypted: true,
        engine: 'builtin-structural',
      }
    }

    const { objects, nonStreamResidue } = parseTopLevelObjects(pdfBytes, pdfText)
    if (hasUnquotedEncryptName(nonStreamResidue)) {
      return {
        normalizedBytes: new Uint8Array(0),
        objectCount: objects.length,
        unpackedObjStmCount: 0,
        decodedStreamCount: 0,
        encrypted: true,
        engine: 'builtin-structural',
      }
    }

    const objectMap = new Map<number, string>()
    for (const obj of objects) {
      objectMap.set(obj.objNum, obj.bodyText)
    }

    const outChunks: Uint8Array[] = [latin1ToBytes(`%PDF-1.7\n${unescapePdfNameLiteral(nonStreamResidue)}\n`)]
    let totalDecodedBytes = 0
    let unpackedObjStmCount = 0
    let decodedStreamCount = 0

    // Pass 1: unpack /Type /ObjStm streams (up to 3 rounds so chained indirect parameters in earlier ObjStms resolve)
    const objStmDecodedIds = new Set<number>()
    const objStmCandidates = objects.filter((o) => o.streamRawBytes !== null && isObjStmDict(o.bodyText))
    for (let round = 0; round < 3 && objStmDecodedIds.size < objStmCandidates.length; round += 1) {
      let progressed = false
      for (const obj of objStmCandidates) {
        if (objStmDecodedIds.has(obj.objNum)) continue
        try {
          const decoded = decodePdfStreamObject(pdfBytes, obj, objectMap, deps.inflate, maxStreamBytes, maxFilterDepth)
          totalDecodedBytes += decoded.byteLength
          if (totalDecodedBytes > maxTotal) {
            throw new AppError('invalid_input', 'PDF 规范化累计流体积超出预算')
          }
          const entries = unpackObjStmEntries(obj.bodyText, decoded, objectMap)
          for (const entry of entries) {
            if (hasUnquotedEncryptName(entry.body)) {
              return {
                normalizedBytes: new Uint8Array(0),
                objectCount: objects.length + entries.length,
                unpackedObjStmCount,
                decodedStreamCount,
                encrypted: true,
                engine: 'builtin-structural',
              }
            }
            outChunks.push(latin1ToBytes(`\n${entry.objNum} 0 obj\n${unescapePdfNameLiteral(entry.body)}\nendobj\n`))
          }
          outChunks.push(decoded)
          objStmDecodedIds.add(obj.objNum)
          unpackedObjStmCount += 1
          decodedStreamCount += 1
          progressed = true
        } catch (err) {
          if (round === 2) throw err
        }
      }
      if (!progressed && round < 2) {
      }
    }
    if (objStmDecodedIds.size < objStmCandidates.length) {
      // Force final attempt to surface exact fail-closed error
      for (const obj of objStmCandidates) {
        if (!objStmDecodedIds.has(obj.objNum)) {
          decodePdfStreamObject(pdfBytes, obj, objectMap, deps.inflate, maxStreamBytes, maxFilterDepth)
        }
      }
    }

    // Pass 2: emit all regular objects and decode non-ObjStm streams
    for (const obj of objects) {
      if (hasUnquotedEncryptName(obj.bodyText)) {
        return {
          normalizedBytes: new Uint8Array(0),
          objectCount: objects.length,
          unpackedObjStmCount,
          decodedStreamCount,
          encrypted: true,
          engine: 'builtin-structural',
        }
      }
      outChunks.push(latin1ToBytes(`\n${obj.objNum} ${obj.genNum} obj\n${unescapePdfNameLiteral(obj.bodyText)}\n`))
      if (obj.streamRawBytes !== null && !objStmDecodedIds.has(obj.objNum)) {
        const decoded = decodePdfStreamObject(pdfBytes, obj, objectMap, deps.inflate, maxStreamBytes, maxFilterDepth)
        totalDecodedBytes += decoded.byteLength
        if (totalDecodedBytes > maxTotal) {
          throw new AppError('invalid_input', 'PDF 规范化累计流体积超出上限，已拦截（失败关闭）')
        }
        decodedStreamCount += 1
        outChunks.push(latin1ToBytes('stream\n'), decoded, latin1ToBytes('\nendstream\n'))
      }
      outChunks.push(latin1ToBytes('endobj\n'))
    }

    return {
      normalizedBytes: concatUint8Arrays(outChunks, maxTotal + pdfBytes.byteLength + 4 * 1024 * 1024),
      objectCount: objectMap.size,
      unpackedObjStmCount,
      decodedStreamCount,
      encrypted: false,
      engine: 'builtin-structural',
    }
  }

  return {
    normalizeSync(pdfBytes, opts) {
      return runSync(pdfBytes, opts?.maxOutputBytes ?? defaultMaxTotal)
    },

    async normalize(pdfBytes, opts) {
      const maxTotal = opts?.maxOutputBytes ?? defaultMaxTotal
      const yieldEvery = Math.max(1, opts?.yieldEveryObjects ?? 16)
      const maybeYield = deps.yieldToEventLoop

      if (maybeYield) await maybeYield()
      const pdfText = bytesToLatin1(pdfBytes)
      if (hasUnquotedEncryptName(pdfText)) {
        return {
          normalizedBytes: new Uint8Array(0),
          objectCount: 0,
          unpackedObjStmCount: 0,
          decodedStreamCount: 0,
          encrypted: true,
          engine: 'builtin-structural',
        }
      }

      const { objects, nonStreamResidue } = parseTopLevelObjects(pdfBytes, pdfText)
      if (maybeYield) await maybeYield()
      if (hasUnquotedEncryptName(nonStreamResidue)) {
        return {
          normalizedBytes: new Uint8Array(0),
          objectCount: objects.length,
          unpackedObjStmCount: 0,
          decodedStreamCount: 0,
          encrypted: true,
          engine: 'builtin-structural',
        }
      }

      const objectMap = new Map<number, string>()
      for (const obj of objects) {
        objectMap.set(obj.objNum, obj.bodyText)
      }

      const outChunks: Uint8Array[] = [latin1ToBytes(`%PDF-1.7\n${unescapePdfNameLiteral(nonStreamResidue)}\n`)]
      let totalDecodedBytes = 0
      let unpackedObjStmCount = 0
      let decodedStreamCount = 0
      let opsSinceYield = 0

      const tickYield = async () => {
        opsSinceYield += 1
        if (maybeYield && opsSinceYield >= yieldEvery) {
          opsSinceYield = 0
          await maybeYield()
        }
      }

      const objStmDecodedIds = new Set<number>()
      const objStmCandidates = objects.filter((o) => o.streamRawBytes !== null && isObjStmDict(o.bodyText))
      for (let round = 0; round < 3 && objStmDecodedIds.size < objStmCandidates.length; round += 1) {
        for (const obj of objStmCandidates) {
          if (objStmDecodedIds.has(obj.objNum)) continue
          await tickYield()
          try {
            const decoded = decodePdfStreamObject(pdfBytes, obj, objectMap, deps.inflate, maxStreamBytes, maxFilterDepth)
            totalDecodedBytes += decoded.byteLength
            if (totalDecodedBytes > maxTotal) {
              throw new AppError('invalid_input', 'PDF 规范化累计流体积超出预算')
            }
            const entries = unpackObjStmEntries(obj.bodyText, decoded, objectMap)
            for (const entry of entries) {
              if (hasUnquotedEncryptName(entry.body)) {
                return {
                  normalizedBytes: new Uint8Array(0),
                  objectCount: objects.length + entries.length,
                  unpackedObjStmCount,
                  decodedStreamCount,
                  encrypted: true,
                  engine: 'builtin-structural',
                }
              }
              outChunks.push(latin1ToBytes(`\n${entry.objNum} 0 obj\n${unescapePdfNameLiteral(entry.body)}\nendobj\n`))
            }
            outChunks.push(decoded)
            objStmDecodedIds.add(obj.objNum)
            unpackedObjStmCount += 1
            decodedStreamCount += 1
          } catch (err) {
            if (round === 2) throw err
          }
        }
      }
      if (objStmDecodedIds.size < objStmCandidates.length) {
        for (const obj of objStmCandidates) {
          if (!objStmDecodedIds.has(obj.objNum)) {
            decodePdfStreamObject(pdfBytes, obj, objectMap, deps.inflate, maxStreamBytes, maxFilterDepth)
          }
        }
      }

      for (const obj of objects) {
        await tickYield()
        if (hasUnquotedEncryptName(obj.bodyText)) {
          return {
            normalizedBytes: new Uint8Array(0),
            objectCount: objects.length,
            unpackedObjStmCount,
            decodedStreamCount,
            encrypted: true,
            engine: 'builtin-structural',
          }
        }
        outChunks.push(latin1ToBytes(`\n${obj.objNum} ${obj.genNum} obj\n${unescapePdfNameLiteral(obj.bodyText)}\n`))
        if (obj.streamRawBytes !== null && !objStmDecodedIds.has(obj.objNum)) {
          const decoded = decodePdfStreamObject(pdfBytes, obj, objectMap, deps.inflate, maxStreamBytes, maxFilterDepth)
          totalDecodedBytes += decoded.byteLength
          if (totalDecodedBytes > maxTotal) {
            throw new AppError('invalid_input', 'PDF 规范化累计流体积超出上限，已拦截（失败关闭）')
          }
          decodedStreamCount += 1
          outChunks.push(latin1ToBytes('stream\n'), decoded, latin1ToBytes('\nendstream\n'))
        }
        outChunks.push(latin1ToBytes('endobj\n'))
      }

      if (maybeYield) await maybeYield()
      return {
        normalizedBytes: concatUint8Arrays(outChunks, maxTotal + pdfBytes.byteLength + 4 * 1024 * 1024),
        objectCount: objectMap.size,
        unpackedObjStmCount,
        decodedStreamCount,
        encrypted: false,
        engine: 'builtin-structural',
      }
    },
  }
}
