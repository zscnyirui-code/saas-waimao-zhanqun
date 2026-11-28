// 二进制图像 EXIF / GPS / IPTC / 文本注释无损隐私剥离器（JPEG 与 PNG）。

export interface ImageScrubResult {
  readonly cleanedBytes: Uint8Array
  readonly exifScrubbed: boolean
  readonly removedSegments: number
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const
const PNG_PRIVACY_CHUNK_TYPES = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'])

/** JPEG 需要剥离的隐私段：APP1 (EXIF/XMP)、APP13 (IPTC/Photoshop)、COM (注释) */
const JPEG_PRIVACY_MARKERS = new Set([0xe1, 0xed, 0xfe])

function concatUint8Arrays(parts: readonly Uint8Array[]): Uint8Array {
  let totalLength = 0
  for (const part of parts) {
    totalLength += part.byteLength
  }
  const merged = new Uint8Array(totalLength)
  let offset = 0
  for (const part of parts) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}

function hasJpegMagic(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8
}

function hasPngMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.length) {
    return false
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return false
    }
  }
  return true
}

/**
 * 在 JPEG SOS 熵编码数据中向后扫描下一个真实 marker 起点：
 * - `FF 00` 为字节填充（熵数据本身）
 * - `FF D0..D7` 为 RST 重同步标记（熵数据内部）
 * - `FF FF ...` 为连续填充字节
 */
function findNextJpegMarkerAfterEntropyScan(bytes: Uint8Array, startOffset: number): number {
  let pos = startOffset
  while (pos < bytes.byteLength) {
    if (bytes[pos] !== 0xff) {
      pos += 1
      continue
    }
    const markerStart = pos
    while (pos < bytes.byteLength && bytes[pos] === 0xff) {
      pos += 1
    }
    if (pos >= bytes.byteLength) {
      return bytes.byteLength
    }
    const code = bytes[pos] ?? 0
    if (code === 0x00 || (code >= 0xd0 && code <= 0xd7)) {
      pos += 1
      continue
    }
    return markerStart
  }
  return bytes.byteLength
}

function scrubJpegBytes(bytes: Uint8Array): ImageScrubResult {
  const keptChunks: Uint8Array[] = [bytes.subarray(0, 2)]
  let removedSegments = 0
  let offset = 2

  while (offset < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      keptChunks.push(bytes.subarray(offset))
      break
    }

    const markerStart = offset
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1
    }
    if (offset >= bytes.byteLength) {
      keptChunks.push(bytes.subarray(markerStart))
      break
    }

    const marker = bytes[offset] ?? 0
    offset += 1

    // EOI 结束标记
    if (marker === 0xd9) {
      keptChunks.push(Uint8Array.from([0xff, 0xd9]))
      break
    }

    // 无长度字段的独立标记（SOI / TEM / RST0..RST7 / 填充 0x00）
    if (marker === 0xd8 || marker === 0x01 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      keptChunks.push(bytes.subarray(markerStart, offset))
      continue
    }

    if (offset + 2 > bytes.byteLength) {
      keptChunks.push(bytes.subarray(markerStart))
      break
    }

    const segLength = ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)
    const segEnd = offset + segLength
    if (segLength < 2 || segEnd > bytes.byteLength) {
      keptChunks.push(bytes.subarray(markerStart))
      break
    }

    // SOS 扫描段：包含段头及后续压缩扫描帧数据直到下一个真实 marker（通常为 FF D9 EOI）
    if (marker === 0xda) {
      const nextMarkerPos = findNextJpegMarkerAfterEntropyScan(bytes, segEnd)
      keptChunks.push(bytes.subarray(markerStart, nextMarkerPos))
      offset = nextMarkerPos
      continue
    }

    if (JPEG_PRIVACY_MARKERS.has(marker)) {
      removedSegments += 1
      offset = segEnd
      continue
    }

    keptChunks.push(bytes.subarray(markerStart, segEnd))
    offset = segEnd
  }

  return {
    cleanedBytes: removedSegments > 0 ? concatUint8Arrays(keptChunks) : new Uint8Array(bytes),
    exifScrubbed: true,
    removedSegments,
  }
}

function scrubPngBytes(bytes: Uint8Array): ImageScrubResult {
  const keptChunks: Uint8Array[] = [bytes.subarray(0, 8)]
  let removedSegments = 0
  let offset = 8

  while (offset < bytes.byteLength) {
    if (offset + 12 > bytes.byteLength) {
      keptChunks.push(bytes.subarray(offset))
      break
    }

    const dataLength =
      ((((bytes[offset] ?? 0) << 24) >>> 0) +
        (((bytes[offset + 1] ?? 0) << 16) >>> 0) +
        (((bytes[offset + 2] ?? 0) << 8) >>> 0) +
        ((bytes[offset + 3] ?? 0) >>> 0)) >>>
      0

    const chunkEnd = offset + 12 + dataLength
    if (chunkEnd > bytes.byteLength) {
      keptChunks.push(bytes.subarray(offset))
      break
    }

    const chunkType = String.fromCharCode(
      bytes[offset + 4] ?? 0,
      bytes[offset + 5] ?? 0,
      bytes[offset + 6] ?? 0,
      bytes[offset + 7] ?? 0,
    )

    if (PNG_PRIVACY_CHUNK_TYPES.has(chunkType)) {
      removedSegments += 1
    } else {
      keptChunks.push(bytes.subarray(offset, chunkEnd))
    }

    offset = chunkEnd
    if (chunkType === 'IEND') {
      break
    }
  }

  return {
    cleanedBytes: removedSegments > 0 ? concatUint8Arrays(keptChunks) : new Uint8Array(bytes),
    exifScrubbed: true,
    removedSegments,
  }
}

export function scrubBinaryImagePrivacyMetadata(bytes: Uint8Array, contentType: string): ImageScrubResult {
  const normalizedMime = contentType.split(';')[0]?.trim().toLowerCase() ?? ''

  if ((normalizedMime === 'image/jpeg' || normalizedMime === 'image/jpg') && hasJpegMagic(bytes)) {
    return scrubJpegBytes(bytes)
  }

  if (normalizedMime === 'image/png' && hasPngMagic(bytes)) {
    return scrubPngBytes(bytes)
  }

  return {
    cleanedBytes: new Uint8Array(bytes),
    exifScrubbed: false,
    removedSegments: 0,
  }
}
