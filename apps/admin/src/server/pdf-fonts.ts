// The fonts of the stored-document PDFs. Western text is Helvetica, which every reader has. Everything else is drawn with a
// font put inside the file, cut down to the characters used (both Apache-2.0, see assets/fonts/NOTICE). Character codes in
// the page stream are the Unicode code units, so CIDToGIDMap points them at the glyphs of the cut-down font.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { create, type Font } from 'fontkit'

export type FontId = 'F1' | 'F2' | 'F3'

// Helvetica's standard widths (AFM, 0x20–0x7E)
const HELVETICA = (
  '278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 ' +
  '1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 ' +
  '333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584'
)
  .split(' ')
  .map(Number)

/** Characters WinAnsiEncoding keeps in 0x80–0x9F: their byte and Helvetica width. */
const WIN_ANSI: Readonly<Record<string, readonly [byte: number, width: number]>> = {
  '€': [0x80, 556],
  '…': [0x85, 1000],
  '‘': [0x91, 222],
  '’': [0x92, 222],
  '“': [0x93, 333],
  '”': [0x94, 333],
  '•': [0x95, 350],
  '–': [0x96, 556],
  '—': [0x97, 1000],
  '™': [0x99, 1000],
}

const EMBEDDED = { F2: 'DroidSansFallbackFull.ttf', F3: 'Roboto-Regular.ttf' } as const
type EmbeddedId = keyof typeof EMBEDDED
const loaded = new Map<EmbeddedId, Font>()

function font(id: EmbeddedId): Font {
  let found = loaded.get(id)
  if (!found) {
    // the admin app runs in apps/admin; a test run may start at the repository root
    const file = ['assets/fonts', 'apps/admin/assets/fonts'].map((d) => path.join(/* turbopackIgnore: true */ process.cwd(), d, EMBEDDED[id])).find(existsSync)
    if (!file) throw new Error(`PDF font file is missing: ${EMBEDDED[id]}`)
    found = create(readFileSync(file)) as Font
    loaded.set(id, found)
  }
  return found
}

const isWinAnsi = (ch: string) => {
  const code = ch.codePointAt(0) ?? 0
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || ch in WIN_ANSI
}

/** Drawn when no font here has the character, so that it is never silently missing. */
const MISSING = '\uFFFD'

function fontOf(ch: string): { readonly id: FontId; readonly ch: string } {
  if (isWinAnsi(ch)) return { id: 'F1', ch }
  const code = ch.codePointAt(0) ?? 0
  // character codes are two bytes
  if (code <= 0xffff) {
    if (font('F3').hasGlyphForCodePoint(code)) return { id: 'F3', ch }
    if (font('F2').hasGlyphForCodePoint(code)) return { id: 'F2', ch }
  }
  return { id: 'F3', ch: MISSING }
}

/** Composed letters, and nothing that is invisible by design (joiners, direction marks, emoji variation selectors). */
export const printable = (text: string) => text.normalize('NFC').replace(/\p{Cf}|\p{Variation_Selector}/gu, '')

function charWidth(ch: string): number {
  const used = fontOf(ch)
  if (used.id === 'F1') return WIN_ANSI[ch]?.[1] ?? HELVETICA[(ch.codePointAt(0) ?? 0) - 0x20] ?? 556
  const face = font(used.id)
  return (face.glyphForCodePoint(used.ch.codePointAt(0) ?? 0).advanceWidth * 1000) / face.unitsPerEm
}

export const textWidth = (text: string, size: number) => (Array.from(text).reduce((sum, ch) => sum + charWidth(ch), 0) * size) / 1000

/** Characters of one document that an embedded font draws. */
export type UsedChars = Record<EmbeddedId, Set<number>>
export const usedChars = (): UsedChars => ({ F2: new Set(), F3: new Set() })

const hex = (code: number) => code.toString(16).padStart(4, '0').toUpperCase()

/** One line of text, in runs by font; `used` collects what has to be embedded. */
export function drawText(used: UsedChars, x: number, y: number, size: number, text: string): string {
  const runs: { id: FontId; text: string }[] = []
  for (const raw of text) {
    const { id, ch } = fontOf(raw)
    const last = runs.at(-1)
    if (last?.id === id) last.text += ch
    else runs.push({ id, text: ch })
  }
  const shows = runs.map((run) => {
    if (run.id === 'F1') {
      const bytes = Array.from(run.text, (ch) => (ch in WIN_ANSI ? String.fromCharCode(WIN_ANSI[ch]?.[0] ?? 0) : ch)).join('')
      return `/F1 ${size} Tf (${bytes.replace(/[\\()]/g, '\\$&')}) Tj`
    }
    let codes = ''
    for (const ch of run.text) {
      used[run.id].add(ch.codePointAt(0) ?? 0)
      codes += hex(ch.codePointAt(0) ?? 0)
    }
    return `/${run.id} ${size} Tf <${codes}> Tj`
  })
  return `BT ${x.toFixed(2)} ${y.toFixed(2)} Td ${shows.join(' ')} ET`
}

function stream(data: Uint8Array, extra = ''): string {
  const packed = deflateSync(data)
  return `<< /Length ${packed.length} /Filter /FlateDecode${extra} >>\nstream\n${packed.toString('latin1')}\nendstream`
}

/** The five objects of one embedded font, numbered from `first`; the first is the font the pages name. */
export function embeddedFontObjects(id: EmbeddedId, chars: ReadonlySet<number>, first: number): string[] {
  const face = font(id)
  const subset = face.createSubset()
  const codes = [...chars].sort((a, b) => a - b)
  const gids = new Uint8Array(((codes.at(-1) ?? 0) + 1) * 2)
  const widths: string[] = []
  const scale = (units: number) => Math.round((units * 1000) / face.unitsPerEm)
  for (const code of codes) {
    const glyph = face.glyphForCodePoint(code)
    const gid = subset.includeGlyph(glyph) as unknown as number
    gids[code * 2] = gid >> 8
    gids[code * 2 + 1] = gid & 0xff
    widths.push(`${code} [${scale(glyph.advanceWidth)}]`)
  }
  const program = subset.encode()
  const name = `QUOTE${id === 'F2' ? 'C' : 'L'}+${face.postscriptName}`
  const toUnicode = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def',
    '1 begincodespacerange <0000> <FFFF> endcodespacerange',
    ...Array.from({ length: Math.ceil(codes.length / 100) }, (_, i) => {
      const part = codes.slice(i * 100, i * 100 + 100)
      return `${part.length} beginbfchar\n${part.map((c) => `<${hex(c)}> <${hex(c)}>`).join('\n')}\nendbfchar`
    }),
    'endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n')
  const box = [face.bbox.minX, face.bbox.minY, face.bbox.maxX, face.bbox.maxY].map(scale).join(' ')
  return [
    `<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${first + 1} 0 R] /ToUnicode ${first + 4} 0 R >>`,
    `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${first + 2} 0 R /W [${widths.join(' ')}] /CIDToGIDMap ${first + 5} 0 R >>`,
    `<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${box}] /ItalicAngle 0 /Ascent ${scale(face.ascent)} /Descent ${scale(face.descent)} /CapHeight ${scale(face.capHeight || face.ascent)} /StemV 80 /FontFile2 ${first + 3} 0 R >>`,
    stream(program, ` /Length1 ${program.length}`),
    stream(Buffer.from(toUnicode, 'latin1')),
    stream(gids),
  ]
}
