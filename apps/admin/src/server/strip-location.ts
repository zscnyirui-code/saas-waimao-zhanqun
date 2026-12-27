// B1-03: location data is removed from a merchant photo (JPEG, PNG, WebP) before it is stored.
// Values are blanked in place, so the file keeps its length and its orientation tag, and AI provenance marks stay.
import { crc32 } from 'node:zlib'

// More than any camera writes; without limits a crafted file could keep the server busy for minutes
const MAX_BLOCKS = 64
const MAX_ENTRIES = 512

const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]

/** Empties the GPS directory of one EXIF (TIFF) block, coordinates included. */
function blankGps(tiff: Buffer, little: boolean): void {
  const u16 = (at: number) => (at + 2 > tiff.length ? 0 : little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at))
  const u32 = (at: number) => (at + 4 > tiff.length ? 0 : little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at))
  const first = u32(4)
  for (let n = 0; n < Math.min(u16(first), MAX_ENTRIES); n += 1) {
    const entry = first + 2 + 12 * n
    if (u16(entry) !== 0x8825) continue
    const gps = u32(entry + 8)
    if (gps < 8 || gps + 2 > tiff.length) continue
    for (let k = 0; k < Math.min(u16(gps), MAX_ENTRIES); k += 1) {
      const at = gps + 2 + 12 * k
      const size = (TYPE_BYTES[u16(at + 2)] ?? 0) * u32(at + 4)
      if (size > 4) tiff.fill(0, Math.min(u32(at + 8), tiff.length), Math.min(u32(at + 8) + size, tiff.length))
      tiff.fill(0, at, at + 12)
    }
    tiff.fill(0, gps, gps + 2)
  }
}

/** The same array when the file is not one of these images or holds no location. */
export function stripLocation(input: Uint8Array): Uint8Array {
  if (input.byteLength < 12) return input
  const out = Buffer.from(input)
  const png = out.toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n'
  if (!(png || out.readUInt16BE(0) === 0xffd8 || (out.toString('latin1', 0, 4) === 'RIFF' && out.toString('latin1', 8, 12) === 'WEBP'))) return input

  // every EXIF block, wherever it sits: the main picture, a second picture appended by a phone, a PNG or WebP chunk
  for (const [header, little] of [
    ['II*\0', true],
    ['MM\0*', false],
  ] as const) {
    let at = out.indexOf(header, 0, 'latin1')
    for (let n = 0; at >= 0 && n < MAX_BLOCKS; n += 1) {
      blankGps(out.subarray(at), little)
      at = out.indexOf(header, at + 4, 'latin1')
    }
  }
  // XMP writes the same coordinates as text
  const text = out.toString('latin1')
  for (const pattern of [/(gps\w{0,40}\s{0,9}=\s{0,9}["'])([^"'<>]{1,200})/gi, /(gps\w{0,40}>)([^<]{1,200})/gi]) {
    for (const match of text.matchAll(pattern)) {
      const at = match.index + (match[1] ?? '').length
      out.fill(' ', at, at + (match[2] ?? '').length)
    }
  }
  if (out.equals(input)) return input

  if (png) {
    for (let at = 8; at + 12 <= out.length; ) {
      const end = at + 8 + out.readUInt32BE(at)
      if (end + 4 > out.length) break
      if (!out.subarray(at, end).equals(input.subarray(at, end))) out.writeUInt32BE(crc32(out.subarray(at + 4, end)), end)
      at = end + 4
    }
  }
  return out
}
