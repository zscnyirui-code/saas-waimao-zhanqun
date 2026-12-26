// Copies of PNG, JPEG and WebP images without EXIF, XMP, comments or trailing data. Pixels are not re-encoded;
// only the JPEG orientation flag is kept, so a phone photo does not turn sideways. Null when the file is damaged.

export interface StrippedImage {
  readonly bytes: Buffer
  /** The orientation flag swaps width and height on screen. */
  readonly turned: boolean
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT'])

function png(b: Buffer): StrippedImage | null {
  const out = [b.subarray(0, 8)]
  for (let at = 8; at + 12 <= b.length; ) {
    const end = at + 12 + b.readUInt32BE(at)
    const type = b.toString('latin1', at + 4, at + 8)
    if (end > b.length) return null
    if (PNG_KEEP.has(type)) out.push(b.subarray(at, end))
    if (type === 'IEND') return { bytes: Buffer.concat(out), turned: false }
    at = end
  }
  return null
}

function exifOrientation(segment: Buffer): number {
  if (segment.toString('latin1', 4, 10) !== 'Exif\0\0') return 1
  const tiff = segment.subarray(10)
  const le = tiff.toString('latin1', 0, 2) === 'II'
  const u16 = (at: number) => (at + 2 > tiff.length ? 0 : le ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at))
  const ifd = tiff.length < 8 ? 0 : le ? tiff.readUInt32LE(4) : tiff.readUInt32BE(4)
  for (let i = 0; i < u16(ifd); i += 1) {
    const entry = ifd + 2 + i * 12
    if (u16(entry) === 0x0112) return u16(entry + 8) || 1
  }
  return 1
}

/** An EXIF block that holds the orientation and nothing else. */
const orientationOnly = (value: number) =>
  Buffer.from([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0])

function jpeg(b: Buffer): StrippedImage | null {
  const kept: Buffer[] = []
  let orientation = 1
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff; ) {
    const marker = b[at + 1] as number
    if (marker === 0xda) {
      const end = b.indexOf(Buffer.from([0xff, 0xd9]), at)
      if (end < 0) return null
      const turn = orientation > 1 && orientation <= 8 ? [orientationOnly(orientation)] : []
      return { bytes: Buffer.concat([b.subarray(0, 2), ...turn, ...kept, b.subarray(at, end + 2)]), turned: orientation >= 5 && orientation <= 8 }
    }
    const end = at + 2 + b.readUInt16BE(at + 2)
    if (end > b.length) return null
    const segment = b.subarray(at, end)
    if (marker === 0xe1) orientation = orientation === 1 ? exifOrientation(segment) : orientation
    // APP0, APP2 (colour profile) and APP14 change how pixels look; other application blocks and comments do not
    else if (!((marker >= 0xe3 && marker <= 0xed) || marker === 0xef || marker === 0xfe)) kept.push(segment)
    at = end
  }
  return null
}

function webp(b: Buffer): StrippedImage | null {
  const out: Buffer[] = []
  for (let at = 12; at + 8 <= b.length; ) {
    const size = b.readUInt32LE(at + 4)
    const end = at + 8 + size + (size % 2)
    const type = b.toString('latin1', at, at + 4)
    if (at + 8 + size > b.length) return null
    if (type !== 'EXIF' && type !== 'XMP ') {
      const chunk = Buffer.from(b.subarray(at, Math.min(end, b.length)))
      if (type === 'VP8X') chunk[8] = (chunk[8] as number) & ~0x0c
      out.push(chunk)
    }
    at = end
  }
  if (out.length === 0) return null
  const body = Buffer.concat([Buffer.from('WEBP'), ...out])
  const head = Buffer.alloc(8, 'RIFF')
  head.writeUInt32LE(body.length, 4)
  return { bytes: Buffer.concat([head, body]), turned: false }
}

export function stripImageMetadata(bytes: Buffer, mime: string): StrippedImage | null {
  if (mime === 'image/png') return png(bytes)
  if (mime === 'image/jpeg') return jpeg(bytes)
  return mime === 'image/webp' ? webp(bytes) : null
}
