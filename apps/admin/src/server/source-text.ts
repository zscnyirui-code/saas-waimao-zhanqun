// #30 / B1-06, B1-09: turn an uploaded XLSX or text PDF into rows / lines. No third-party reader is in
// the lockfile, so only what these formats state plainly is read; anything else is reported as unreadable.
import { runInNewContext } from 'node:vm'
import { inflateRawSync, inflateSync } from 'node:zlib'
import { AppError } from '@platform/core'

const MAX_INFLATED_BYTES = 30 * 1024 * 1024

export class UnreadableSource extends AppError {
  constructor(
    readonly readCode: 'UNREADABLE' | 'NO_TEXT' | 'MACRO' | 'WRONG_FORMAT' | 'NOT_UTF8',
    message: string,
  ) {
    super('invalid_input', message)
  }
}

/** Reads with a time limit: after `ms` the file is given up as unreadable. */
export function withinTime<T>(ms: number, read: () => T): T {
  try {
    return runInNewContext('read()', { read }, { timeout: ms }) as T
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw error
    throw new UnreadableSource('UNREADABLE', 'the file takes too long to read; split it into smaller files')
  }
}

const broken = (what: string) => new UnreadableSource('UNREADABLE', `the ${what} is damaged or uses an unsupported layout`)

function zipEntries(bytes: Buffer): Map<string, () => string> {
  let end = bytes.length - 22
  // the end record is followed by at most a 65535 byte comment
  const stop = Math.max(0, bytes.length - 22 - 0xffff)
  while (end >= stop && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1
  if (end < stop) throw broken('spreadsheet')
  const entries = new Map<string, () => string>()
  let pos = bytes.readUInt32LE(end + 16)
  let budget = MAX_INFLATED_BYTES
  for (let i = bytes.readUInt16LE(end + 10); i > 0; i -= 1) {
    if (bytes.readUInt32LE(pos) !== 0x02014b50) throw broken('spreadsheet')
    const method = bytes.readUInt16LE(pos + 10)
    const size = bytes.readUInt32LE(pos + 20)
    const nameLength = bytes.readUInt16LE(pos + 28)
    const local = bytes.readUInt32LE(pos + 42)
    const name = bytes.toString('utf8', pos + 46, pos + 46 + nameLength)
    entries.set(name, () => {
      const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
      const raw = bytes.subarray(start, start + size)
      const out = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: budget })
      budget -= out.length
      return out.toString('utf8')
    })
    pos += 46 + nameLength + bytes.readUInt16LE(pos + 30) + bytes.readUInt16LE(pos + 32)
  }
  return entries
}

/** The file names a zip declares in its directory; nothing is unpacked. */
export function zipNames(bytes: Buffer): string[] {
  try {
    return [...zipEntries(bytes).keys()]
  } catch {
    throw broken('file')
  }
}

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescapeXml = (s: string) =>
  s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, name: string) =>
    name.startsWith('#') ? String.fromCodePoint(Number(name[1] === 'x' ? `0${name.slice(1)}` : name.slice(1))) : (ENTITIES[name] ?? all),
  )

/** Each <tag> in order, up to the first one that is not closed. One pass over the text. */
function elements(xml: string, tag: string): { readonly attrs: string; readonly inner: string; readonly from: number; readonly to: number }[] {
  const found = []
  const open = `<${tag}`
  const close = `</${tag}>`
  for (let from = xml.indexOf(open); from >= 0; ) {
    const name = from + open.length
    if (!/[\s/>]/.test(xml[name] ?? '')) {
      from = xml.indexOf(open, name)
      continue
    }
    const gt = xml.indexOf('>', name)
    if (gt < 0) break
    const empty = xml[gt - 1] === '/'
    const end = empty ? gt + 1 : xml.indexOf(close, gt)
    if (end < 0) break
    const to = empty ? end : end + close.length
    found.push({ attrs: xml.slice(name, empty ? gt - 1 : gt), inner: empty ? '' : xml.slice(gt + 1, end), from, to })
    from = xml.indexOf(open, to)
  }
  return found
}

function xmlText(xml: string): string {
  let text = ''
  let at = 0
  // rPh holds the pronunciation of the text, not text of its own
  for (const { from, to } of elements(xml, 'rPh')) {
    text += xml.slice(at, from)
    at = to
  }
  return unescapeXml(
    elements(text + xml.slice(at), 't')
      .map((t) => t.inner)
      .join(''),
  )
}

export interface SheetRows {
  readonly sheet: string
  readonly headers: readonly string[]
  readonly rows: readonly { readonly line: number; readonly row: Readonly<Record<string, string>> }[]
}

function sheetRows(sheet: string, xml: string, shared: readonly string[]): SheetRows | null {
  const table: { line: number; cells: string[] }[] = []
  for (const row of elements(xml, 'row')) {
    const line = Number(/\br="(\d+)"/.exec(row.attrs)?.[1] ?? table.length + 1)
    const cells: string[] = []
    for (const { attrs, inner } of elements(row.inner, 'c')) {
      const letters = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1]
      const column = letters ? [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : cells.length
      if (column > 200) continue
      const type = /\bt="(\w+)"/.exec(attrs)?.[1]
      const value = elements(inner, 'v')[0]?.inner ?? ''
      let text = unescapeXml(value)
      if (type === 's') text = shared[Number(value)] ?? ''
      else if (type === 'inlineStr') text = xmlText(inner)
      else if (!type && value && Number.isFinite(Number(value))) text = String(Number(Number(value).toPrecision(12)))
      cells[column] = text.trim()
    }
    if (cells.some(Boolean)) table.push({ line, cells })
  }
  const [head, ...body] = table
  if (!head) return null
  const headers = [...head.cells].map((h) => h ?? '')
  return {
    sheet,
    headers: headers.filter(Boolean),
    rows: body.map(({ line, cells }) => ({ line, row: Object.fromEntries(headers.flatMap((h, i) => (h ? [[h, cells[i] ?? '']] : []))) })),
  }
}

export function readXlsx(bytes: Buffer): SheetRows[] {
  const zip = zipEntries(bytes)
  if ([...zip.keys()].some((name) => name.toLowerCase().endsWith('vbaproject.bin'))) throw new UnreadableSource('MACRO', 'the spreadsheet contains macros')
  const workbook = zip.get('xl/workbook.xml')?.()
  if (!workbook) throw broken('spreadsheet')
  const shared = elements(zip.get('xl/sharedStrings.xml')?.() ?? '', 'si').map((si) => xmlText(si.inner))
  const targets = new Map(
    [...(zip.get('xl/_rels/workbook.xml.rels')?.() ?? '').matchAll(/<Relationship\b[^>]*>/g)].map((m) => [
      /\bId="([^"]+)"/.exec(m[0])?.[1],
      /\bTarget="([^"]+)"/.exec(m[0])?.[1],
    ]),
  )
  return [...workbook.matchAll(/<sheet\b[^>]*>/g)].flatMap((m) => {
    const target = targets.get(/\br:id="([^"]+)"/.exec(m[0])?.[1])
    const xml = target && zip.get(target.startsWith('/') ? target.slice(1) : `xl/${target}`)?.()
    const parsed = xml ? sheetRows(unescapeXml(/\bname="([^"]*)"/.exec(m[0])?.[1] ?? ''), xml, shared) : null
    return parsed ? [parsed] : []
  })
}

// ---- PDF -------------------------------------------------------------

interface PdfObject {
  readonly body: string
  readonly stream?: string
}

/** ReportLab's default wrapping of a compressed stream. */
function ascii85(data: Buffer): Buffer {
  const out: number[] = []
  let value = 0
  let count = 0
  const flush = (bytes: number) => {
    for (let i = 0; i < bytes; i += 1) out.push(Math.floor(value / 256 ** (3 - i)) % 256)
    value = 0
    count = 0
  }
  for (const ch of data.toString('latin1').replace(/^\s*<~/, '')) {
    if (ch === '~') break
    if (ch === 'z' && count === 0) out.push(0, 0, 0, 0)
    else if (ch >= '!' && ch <= 'u') {
      value = value * 85 + ch.charCodeAt(0) - 33
      if (++count === 5) flush(4)
    }
  }
  if (count > 1) {
    const bytes = count - 1
    for (let i = count; i < 5; i += 1) value = value * 85 + 84
    flush(bytes)
  }
  return Buffer.from(out)
}

function pdfObjects(bytes: Buffer): Map<number, PdfObject> {
  const text = bytes.toString('latin1')
  if (!text.startsWith('%PDF-')) throw broken('PDF')
  if (/\/Encrypt\s/.test(text)) throw new UnreadableSource('UNREADABLE', 'the PDF is password protected')
  const objects = new Map<number, PdfObject>()
  let budget = MAX_INFLATED_BYTES
  const starts = /(\d+)\s+\d+\s+obj\b/g
  for (let m = starts.exec(text); m; m = starts.exec(text)) {
    let end = text.indexOf('endobj', starts.lastIndex)
    const open = /stream\r?\n/g
    open.lastIndex = starts.lastIndex
    const s = open.exec(text)
    if (!s || (end >= 0 && s.index > end)) {
      objects.set(Number(m[1]), { body: text.slice(starts.lastIndex, end < 0 ? text.length : end) })
      continue
    }
    const close = text.indexOf('endstream', open.lastIndex)
    if (close < 0) throw broken('PDF')
    const body = text.slice(starts.lastIndex, s.index)
    let stream: string | undefined
    const a85 = /\/ASCII85Decode/.test(body)
    if (/\/FlateDecode/.test(body)) {
      const raw = bytes.subarray(open.lastIndex, close)
      const out = inflateSync(a85 ? ascii85(raw) : raw, { maxOutputLength: budget, finishFlush: 2 })
      budget -= out.length
      stream = out.toString('latin1')
    } else if (a85) {
      const out = ascii85(bytes.subarray(open.lastIndex, close))
      budget -= out.length
      stream = out.toString('latin1')
    } else if (!/\/Filter/.test(body)) stream = text.slice(open.lastIndex, close)
    objects.set(Number(m[1]), stream === undefined ? { body } : { body, stream })
    end = text.indexOf('endobj', close)
    starts.lastIndex = end < 0 ? text.length : end
  }
  // fonts and pages of newer PDFs sit inside object streams
  for (const { body, stream } of [...objects.values()]) {
    if (!stream || !/\/Type\s*\/ObjStm/.test(body)) continue
    const first = Number(/\/First\s+(\d+)/.exec(body)?.[1])
    const index = stream.slice(0, first).trim().split(/\s+/).map(Number)
    for (let i = 0; i + 1 < index.length; i += 2) {
      objects.set(index[i] as number, {
        body: stream.slice(first + (index[i + 1] as number), i + 3 < index.length ? first + (index[i + 3] as number) : undefined),
      })
    }
  }
  return objects
}

/** The dictionary stored under /key, whether written inline or as a reference. */
function dictAt(objects: Map<number, PdfObject>, dict: string, key: string): string {
  const m = new RegExp(`/${key}\\s*(?:(\\d+)\\s+\\d+\\s+R|<<)`).exec(dict)
  if (!m) return ''
  if (m[1]) return objects.get(Number(m[1]))?.body ?? ''
  const start = m.index + m[0].length - 2
  const marks = /<<|>>/g
  marks.lastIndex = start
  let depth = 0
  for (let t = marks.exec(dict); t; t = marks.exec(dict)) {
    depth += t[0] === '<<' ? 1 : -1
    if (depth === 0) return dict.slice(start, marks.lastIndex)
  }
  return ''
}

interface PdfFont {
  readonly width: number
  readonly map: Map<number, string> | null
  /** glyph advance in thousandths of the font size */
  readonly advance: (code: number) => number
}

/** A font that states no widths (the 14 standard ones) is taken to be half a font size per character. */
const plainFont: PdfFont = { width: 1, map: null, advance: () => 500 }

/** The array under /key, whether written inline or as a reference; nested arrays included. */
function arrayAt(objects: Map<number, PdfObject>, dict: string, key: string): string {
  const m = new RegExp(`/${key}\\s*(?:(\\d+)\\s+\\d+\\s+R|\\[)`).exec(dict)
  if (!m) return ''
  if (m[1]) return objects.get(Number(m[1]))?.body ?? ''
  const start = m.index + m[0].length - 1
  const marks = /\[|\]/g
  marks.lastIndex = start
  let depth = 0
  for (let t = marks.exec(dict); t; t = marks.exec(dict)) {
    depth += t[0] === '[' ? 1 : -1
    if (depth === 0) return dict.slice(start, marks.lastIndex)
  }
  return ''
}

function advancesOf(objects: Map<number, PdfObject>, body: string): (code: number) => number {
  const widths = new Map<number, number>()
  if (!/\/Subtype\s*\/Type0/.test(body)) {
    const first = Number(/\/FirstChar\s+(\d+)/.exec(body)?.[1] ?? 0)
    for (const [i, w] of (arrayAt(objects, body, 'Widths').match(/[\d.]+/g) ?? []).entries()) widths.set(first + i, Number(w))
    return (code) => widths.get(code) || 500
  }
  const child = objects.get(Number(/(\d+)\s+\d+\s+R/.exec(arrayAt(objects, body, 'DescendantFonts'))?.[1]))?.body ?? ''
  const fallback = Number(/\/DW\s+([\d.]+)/.exec(child)?.[1] ?? 1000)
  // /W is "first [w w w]" or "first last w"
  const tokens =
    arrayAt(objects, child, 'W')
      .slice(1, -1)
      .match(/\[|\]|[\d.]+/g) ?? []
  for (let i = 0; i + 1 < tokens.length; ) {
    const from = Number(tokens[i])
    if (tokens[i + 1] === '[') {
      let code = from
      for (i += 2; i < tokens.length && tokens[i] !== ']'; i += 1) widths.set(code++, Number(tokens[i]))
      i += 1
    } else {
      for (let code = from; code <= Math.min(Number(tokens[i + 1]), from + 65535); code += 1) widths.set(code, Number(tokens[i + 2]))
      i += 3
    }
  }
  return (code) => widths.get(code) ?? fallback
}

const utf16 = (hex: string) => String.fromCharCode(...(hex.match(/.{4}/g) ?? []).map((h) => Number.parseInt(h, 16)))

function fontOf(objects: Map<number, PdfObject>, body: string): PdfFont | null {
  const cmap = objects.get(Number(/\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(body)?.[1]))?.stream
  const advance = advancesOf(objects, body)
  if (!cmap) return /\/Subtype\s*\/Type0/.test(body) ? null : { width: 1, map: null, advance }
  const map = new Map<number, string>()
  let width = /\/Subtype\s*\/Type0/.test(body) ? 2 : 1
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, from = '', to = ''] of (block[1] ?? '').matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>/gi)) {
      width = from.length / 2
      map.set(Number.parseInt(from, 16), utf16(to))
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, lo = '', hi = '', to = ''] of (block[1] ?? '').matchAll(/<([0-9a-f]+)>\s*<([0-9a-f]+)>\s*(<[0-9a-f]+>|\[[^\]]*\])/gi)) {
      width = lo.length / 2
      const list = to.startsWith('[') ? [...to.matchAll(/<([0-9a-f]+)>/gi)].map((x) => utf16(x[1] as string)) : null
      const base = list ? '' : utf16(to.slice(1, -1))
      for (let code = Number.parseInt(lo, 16), i = 0; code <= Number.parseInt(hi, 16) && i < 65536; code += 1, i += 1) {
        map.set(code, list ? (list[i] ?? '') : base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + i))
      }
    }
  }
  return { width, map, advance }
}

const TOKEN = /\((?:\\[\s\S]|[^\\()]|\((?:\\[\s\S]|[^\\()])*\))*\)|<<|>>|<[0-9a-fA-F\s]*>|\[|\]|\/[^\s/<>[\]()]*|[+-]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"*]+/g
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }

function pdfString(token: string): string {
  if (token.startsWith('<')) {
    const hex = token.slice(1, -1).replace(/\s/g, '')
    return String.fromCharCode(...(hex.padEnd(hex.length + (hex.length % 2), '0').match(/.{2}/g) ?? []).map((h) => Number.parseInt(h, 16)))
  }
  return token.slice(1, -1).replace(/\\(\r?\n|[0-7]{1,3}|[\s\S])/g, (_, e: string) => {
    if (/^[0-7]/.test(e)) return String.fromCharCode(Number.parseInt(e, 8))
    return /^\r?\n/.test(e) ? '' : (ESCAPES[e] ?? e)
  })
}

/** A piece of a line that stands apart from its neighbours, with where it starts and ends across the page. */
export interface PdfCell {
  readonly x: number
  readonly end: number
  readonly text: string
}

export interface PdfLine {
  readonly text: string
  readonly y: number
  /** the font size on the page */
  readonly em: number
  readonly cells: readonly PdfCell[]
}

interface Run extends PdfCell {
  readonly em: number
}

/** Runs closer than a wide space belong to one cell. */
function cellsOf(runs: readonly Run[]): PdfCell[] {
  const cells: { x: number; end: number; text: string }[] = []
  for (const run of [...runs].sort((a, b) => a.x - b.x)) {
    const last = cells.at(-1)
    if (last && run.x - last.end <= run.em * 0.35) {
      last.text += `${run.x - last.end > run.em * 0.2 ? ' ' : ''}${run.text}`
      last.end = Math.max(last.end, run.end)
    } else cells.push({ x: run.x, end: run.end, text: run.text })
  }
  return cells.map((c) => ({ ...c, text: c.text.replace(/\s+/g, ' ').trim() })).filter((c) => c.text)
}

function pageLines(content: string, fonts: Map<string, PdfFont | null>): PdfLine[] {
  const lines: PdfLine[] = []
  let line = ''
  let runs: Run[] = []
  let lineY: number | null = null
  let y = 0
  let scale = 1
  let leading = 0
  let moved = false
  let font: PdfFont | null = plainFont
  let size = 1
  // across the page: only the scale and shift of the matrices matter, not rotation
  let ctm = { a: 1, e: 0 }
  const saved: (typeof ctm)[] = []
  let a = 1
  let lineX = 0
  let x = 0
  let stack: string[] = []
  const endLine = () => {
    const text = line.replace(/\s+/g, ' ').trim()
    if (text) lines.push({ text, y: lineY ?? 0, em: Math.max(0, ...runs.map((r) => r.em)), cells: cellsOf(runs) })
    line = ''
    runs = []
  }
  const show = (parts: readonly string[]) => {
    let text = ''
    const shown: Run[] = []
    let run = ''
    let from = x
    const em = () => Math.abs(size * a * ctm.a)
    const endRun = () => {
      if (run) shown.push({ x: ctm.e + ctm.a * from, end: ctm.e + ctm.a * x, em: em(), text: run })
      run = ''
    }
    for (const part of parts) {
      if (part.startsWith('(') || part.startsWith('<')) {
        if (!font) continue
        const raw = pdfString(part)
        for (let i = 0; i < raw.length; i += font.width) {
          const code = font.width === 2 ? raw.charCodeAt(i) * 256 + raw.charCodeAt(i + 1) : raw.charCodeAt(i)
          const ch = (font.map ? font.map.get(code) : raw[i]) ?? ''
          if (!run) from = x
          text += ch
          run += ch
          x += (font.advance(code) / 1000) * size * a
        }
      } else if (part !== '[' && part !== ']') {
        const kern = Number(part)
        if (kern < -200) {
          text += ' '
          run += ' '
        }
        // a jump this wide is a gap between cells, not a space
        if (kern < -350) endRun()
        x -= (kern / 1000) * size * a
      }
    }
    endRun()
    if (!text) return
    if (lineY !== null && Math.abs(y - lineY) > 2) endLine()
    else if (moved && line) line += ' '
    line += text
    runs.push(...shown.filter((r) => r.text.trim()))
    lineY = y
    moved = false
  }
  for (const [token] of content.matchAll(TOKEN)) {
    if (!/^[A-Za-z'"*]/.test(token)) {
      stack.push(token)
      continue
    }
    const nums = stack.map(Number)
    if (token === 'q') saved.push(ctm)
    else if (token === 'Q') ctm = saved.pop() ?? ctm
    else if (token === 'cm') ctm = { a: (nums.at(-6) ?? 1) * ctm.a, e: (nums.at(-2) ?? 0) * ctm.a + ctm.e }
    else if (token === 'BT') {
      y = 0
      scale = 1
      a = 1
      lineX = 0
      x = 0
      moved = true
    } else if (token === 'Tf') {
      font = fonts.has((stack.at(-2) ?? '').slice(1)) ? (fonts.get((stack.at(-2) ?? '').slice(1)) ?? null) : plainFont
      size = nums.at(-1) ?? 1
    } else if (token === 'TL') leading = nums.at(-1) ?? 0
    else if (token === 'Td' || token === 'TD') {
      y += (nums.at(-1) ?? 0) * scale
      lineX += (nums.at(-2) ?? 0) * a
      x = lineX
      if (token === 'TD') leading = -(nums.at(-1) ?? 0)
    } else if (token === 'Tm') {
      scale = Math.abs(nums.at(-3) ?? 1) || 1
      y = nums.at(-1) ?? 0
      a = Math.abs(nums.at(-6) ?? 1) || 1
      lineX = nums.at(-2) ?? 0
      x = lineX
      moved = true
    } else if (token === 'T*') {
      y -= leading * scale
      x = lineX
    } else if (token === 'Tj' || token === 'TJ') show(stack)
    else if (token === "'" || token === '"') {
      y -= leading * scale
      x = lineX
      show(stack.slice(-1))
    }
    stack = []
  }
  endLine()
  return lines
}

/** Text of each page, as lines. */
export function readPdf(bytes: Buffer): PdfLine[][] {
  let objects: Map<number, PdfObject>
  try {
    objects = pdfObjects(bytes)
  } catch (error) {
    throw error instanceof UnreadableSource ? error : broken('PDF')
  }
  const pages: [string, string][] = []
  const walk = (id: number, inherited: string, depth: number) => {
    const body = objects.get(id)?.body
    if (body === undefined || depth > 20 || pages.length >= 200) return
    const resources = dictAt(objects, body, 'Resources') || inherited
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(body)?.[1]
    if (kids === undefined) pages.push([body, resources])
    else for (const kid of kids.matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(kid[1]), resources, depth + 1)
  }
  for (const [id, object] of objects) if (/\/Type\s*\/Pages\b/.test(object.body) && !/\/Parent\s/.test(object.body)) walk(id, '', 0)
  if (pages.length === 0) throw broken('PDF')
  const result = pages.map(([body, resources]) => {
    const fonts = new Map<string, PdfFont | null>()
    for (const [, name = '', ref] of dictAt(objects, resources, 'Font').matchAll(/\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
      fonts.set(name, fontOf(objects, objects.get(Number(ref))?.body ?? ''))
    }
    const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(body)?.[1] ?? ''
    const refs = [...contents.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]))
    return pageLines(refs.map((ref) => objects.get(ref)?.stream ?? '').join('\n'), fonts)
  })
  if (result.every((lines) => lines.length === 0)) throw new UnreadableSource('NO_TEXT', 'the PDF has no selectable text (a scan or pictures only)')
  return result
}
